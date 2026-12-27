import { describe, expect, it } from 'vitest';
import type { PromptRequest, PromptResponse } from '@agentclientprotocol/sdk';

import { AcpBackend } from '../AcpBackend';
import type { AcpTurnOutcome } from '../backend/turn/_types';
import { loadAcpSdk } from '../connection/acpSdk';
import { createAcpTestTransportHandler } from '../testkit/subprocessHarness';

const CONTINUATION = 'Continue where you left off';

function createBackendWithPeer(answer: (request: PromptRequest, index: number) => Promise<PromptResponse>) {
  const backend = new AcpBackend({
    agentName: 'test',
    cwd: process.cwd(),
    command: process.execPath,
    args: [],
    transportHandler: createAcpTestTransportHandler({ agentName: 'test', idleTimeoutMs: 1 }),
  });
  const prompts: string[] = [];
  const internals = backend as unknown as { connection: unknown; acpSessionId: string | null };
  internals.acpSessionId = 'test-session';
  internals.connection = {
    peer: {
      prompt: (request: PromptRequest) => {
        const text = request.prompt.map((block) => (block.type === 'text' ? block.text : '')).join('');
        prompts.push(text);
        return answer(request, prompts.length - 1);
      },
      cancel: async () => ({}),
    },
    close: () => {},
    closed: Promise.resolve(),
  };
  return { backend, prompts };
}

describe('AcpBackend failed-turn continuation', () => {
  it('keeps the turn open for the continuation the runtime asks for and settles on its answer', async () => {
    const { backend, prompts } = createBackendWithPeer(async () => ({ stopReason: 'end_turn' }));
    const decisions: AcpTurnOutcome[] = [];
    backend.setFailedTurnContinuation(async ({ outcome }) => {
      decisions.push(outcome);
      return decisions.length === 1 ? CONTINUATION : null;
    });
    try {
      await backend.sendPromptWithEvidence('test-session', 'hello');
      await expect(backend.waitForResponseComplete(1_000)).resolves.toEqual({ kind: 'completed', stopReason: 'end_turn' });
      expect(prompts).toEqual(['hello', CONTINUATION]);
      // The continuation's own answer is decided again; the runtime declines a second continuation.
      expect(decisions).toEqual([
        { kind: 'completed', stopReason: 'end_turn' },
        { kind: 'completed', stopReason: 'end_turn' },
      ]);
    } finally {
      await backend.dispose();
    }
  });

  it('ends the turn on the original answer when the provider rejects the continuation prompt before processing it', async () => {
    const { RequestError } = await loadAcpSdk();
    const { backend, prompts } = createBackendWithPeer(async (_request, index) => {
      if (index === 0) return { stopReason: 'end_turn' };
      throw RequestError.invalidRequest();
    });
    backend.setFailedTurnContinuation(async () => CONTINUATION);
    try {
      await backend.sendPromptWithEvidence('test-session', 'hello');
      await expect(backend.waitForResponseComplete(1_000)).resolves.toEqual({ kind: 'completed', stopReason: 'end_turn' });
      expect(prompts).toEqual(['hello', CONTINUATION]);
    } finally {
      await backend.dispose();
    }
  });

  it.each([
    { stopReason: 'refusal', kind: 'refused' },
    { stopReason: 'cancelled', kind: 'aborted' },
  ] as const)('settles an explicitly continued turn on its own $stopReason response', async ({ stopReason, kind }) => {
    const { backend } = createBackendWithPeer(async (_request, index) => ({
      stopReason: index === 0 ? 'end_turn' : stopReason,
    }));
    backend.setFailedTurnContinuation(async ({ outcome }) => outcome.kind === 'completed' ? CONTINUATION : null);
    try {
      await backend.sendPromptWithEvidence('test-session', 'hello');
      await expect(backend.waitForResponseComplete(1_000)).resolves.toEqual({ kind, stopReason });
    } finally {
      await backend.dispose();
    }
  });

  it('never asks about a cancelled turn', async () => {
    const { backend, prompts } = createBackendWithPeer(async () => ({ stopReason: 'cancelled' }));
    let asked = 0;
    backend.setFailedTurnContinuation(async () => { asked += 1; return CONTINUATION; });
    try {
      await backend.sendPromptWithEvidence('test-session', 'hello');
      await expect(backend.waitForResponseComplete(1_000)).resolves.toEqual({ kind: 'aborted', stopReason: 'cancelled' });
      expect(prompts).toEqual(['hello']);
      expect(asked).toBe(0);
    } finally {
      await backend.dispose();
    }
  });
});
