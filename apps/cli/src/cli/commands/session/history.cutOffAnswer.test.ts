import { spawnSync } from 'node:child_process';
import axios from 'axios';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { findCompiledActionCliCommand } from '@/cli/actions/compiledCommands';
import { parseActionCliCommandInput } from '@/cli/actions/parseCommandInput';
import { createAccountEncryptionCurrentnessFixture, createSessionListResponseFixture, createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';

const sessionId = 'c1234567890123456789012345';
const cutOffIssue = {
  v: 1, scope: 'primary_session', status: 'failed', code: 'session_host_lost', source: 'stream_error', occurredAt: 25,
};
const turns = [
  { v: 1, turnId: 'turn-1', status: 'failed', startedAt: 10, updatedAt: 25, terminalAt: 25,
    transcriptAnchors: { startUserMessageSeq: 1, userMessageSeqs: [1] }, lastRuntimeIssue: cutOffIssue },
  { v: 1, turnId: 'turn-2', status: 'completed', startedAt: 30, updatedAt: 40, terminalAt: 40,
    transcriptAnchors: { startUserMessageSeq: 3, userMessageSeqs: [3], finalAssistantMessageSeq: 4, endSeqInclusive: 4 } },
];

function row(seq: number, role: 'user' | 'agent', text: string) {
  return { id: `m${seq}`, seq, createdAt: seq * 10, messageRole: role,
    content: { t: 'plain', v: { role, content: { type: 'text', text } } } };
}

/** HTTP is the only substituted boundary. */
async function readHistory(messages: readonly unknown[], args: readonly string[] = [], options: Readonly<{
  readTurns?: () => unknown; signal?: AbortSignal; waiting?: readonly unknown[];
}> = {}): Promise<string[]> {
  vi.spyOn(axios, 'get').mockImplementation(async (url) => {
    const path = new URL(String(url)).pathname;
    if (path === '/v1/account/encryption/currentness') return { status: 200, data: createAccountEncryptionCurrentnessFixture() };
    const session = { ...createSessionRecordFixture({ id: sessionId, encryptionMode: 'plain' }),
      ...(options.waiting ? { pendingCount: options.waiting.length, pendingBlockedCount: 1 } : {}) };
    if (path === `/v2/sessions/${sessionId}/pending`) return { status: 200, data: { pending: options.waiting ?? [] } };
    if (path === '/v2/sessions') return { status: 200, data: createSessionListResponseFixture([session]) };
    if (path === `/v2/sessions/${sessionId}`) return { status: 200, data: { session } };
    if (path === `/v1/sessions/${sessionId}/messages`) {
      return { status: 200, data: { messages: [...messages].reverse(), hasMore: false, nextBeforeSeq: null, nextAfterSeq: null } };
    }
    if (path === `/v1/sessions/${sessionId}/turns`) {
      return options.readTurns?.() ?? { status: 200, data: { v: 1, sessionId, updatedAt: 40, turns } };
    }
    return { status: 404, data: {} };
  });
  vi.stubGlobal('fetch', async () => new Response(null, { status: 404 }));
  const lines: string[] = [];
  vi.spyOn(console, 'log').mockImplementation((line) => { lines.push(String(line)); });
  const { cmdSessionHistory } = await import('./history');
  await cmdSessionHistory(['history', sessionId, ...args], {
    readCredentialsFn: async () => ({ token: 'token', encryption: null }),
    ...(options.signal ? { signal: options.signal } : {}),
  });
  return lines;
}

describe('happier session history after the Session process died mid-answer', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('says below the half answer that it was cut off', async () => {
    const lines = await readHistory([
      row(1, 'user', 'Tell me a story'), row(2, 'agent', 'Once upon a'),
      row(3, 'user', 'Go on'), row(4, 'agent', 'time there was a fox.'),
    ]);

    expect(lines.slice(0, 5)).toEqual([
      'user: Tell me a story',
      'agent: Once upon a',
      'event: This answer was cut off because the session stopped unexpectedly.',
      'user: Go on',
      'agent: time there was a fox.',
    ]);
  });

  it('says the confirmed cloud turn continues after losing its publisher', async () => {
    const lines = await readHistory([row(1, 'user', 'Tell me a story')], [], {
      readTurns: () => ({ status: 200, data: { v: 1, sessionId, updatedAt: 25, turns: [{
        ...turns[0], status: 'cancelled', agentId: 'cursor',
        lastRuntimeIssue: { ...cutOffIssue, code: 'session_cloud_disconnected' },
      }] } }),
    });

    expect(lines[1]).toMatch(/only disconnected.*goes on at Cursor/i);
    expect(lines[1]).toMatch(/open this session again/i);
    expect(lines[1]).not.toMatch(/cancelled|cut off/i);
  });

  it.skipIf(process.platform === 'win32')('names the message that may have reached the Agent and what the person can choose', async () => {
    const uncertain = (localId: string, canSendAsNew: boolean) => ({ localId, status: 'queued', createdAt: 50, recovery: { canSendAsNew },
      deliveryStatus: { status: 'blocked', reason: 'delivery_outcome_uncertain' } });
    const lines = await readHistory([row(1, 'user', 'Tell me a story'), row(2, 'agent', 'Once upon a')], [], {
      waiting: [uncertain('phase 1', true), uncertain('phase 2', false), { localId: 'behind', status: 'queued', createdAt: 60 }] });

    const [first, second, ...others] = lines.filter(line => line.includes('--local-id'));
    expect(others).toEqual([]);
    const readCommands = (entry: string, localId: string) => entry.split('\n').filter(line => line.includes('--local-id')).map(line => {
      const command = line.slice(line.indexOf(':') + 1).trim();
      const shell = spawnSync('/bin/sh', ['-c', `happier() { printf '%s\\0' "$@"; }; ${command}`], { encoding: 'utf8' });
      expect(shell.status).toBe(0);
      const argv = shell.stdout.split('\0').slice(0, -1);
      const selected = findCompiledActionCliCommand(argv);
      if (!selected) throw new Error('The printed History command did not select a CLI command');
      expect(parseActionCliCommandInput(selected, argv)).toMatchObject({ ok: true, callerOverlay: { sessionId, localId } });
      return selected.path.at(-1);
    });
    expect(readCommands(first, 'phase 1')).toEqual(['send-as-new', 'mark-handled', 'dismiss']);
    expect(readCommands(second, 'phase 2')).toEqual(['mark-handled', 'dismiss']);
  });

  it('gives scripts the reason beside the words', async () => {
    const written: string[] = [];
    vi.spyOn(process.stdout, 'write').mockImplementation((...input: unknown[]) => {
      written.push(String(input[0]));
      const done = input.at(-1);
      if (typeof done === 'function') done();
      return true;
    });
    await readHistory([row(1, 'user', 'Tell me a story'), row(2, 'agent', 'Once upon a')], ['--json']);
    vi.restoreAllMocks();

    expect(JSON.parse(written.join('')).data.messages.at(-1)).toMatchObject({
      role: 'event', text: 'This answer was cut off because the session stopped unexpectedly.',
      runtimeIssueV1: { code: 'session_host_lost' },
    });
  });

  it.each([500, 403])('still shows the conversation when the Home refuses the reason (%i)', async (status) => {
    const lines = await readHistory([row(1, 'user', 'Tell me a story'), row(2, 'agent', 'Once upon a')], [], {
      readTurns: () => ({ status, data: {} }),
    });

    expect(lines.slice(0, 2)).toEqual(['user: Tell me a story', 'agent: Once upon a']);
    expect(lines.join('\n')).not.toContain('cut off');
  });

  it('ends the read when the caller cancels it', async () => {
    const controller = new AbortController();
    await expect(readHistory([row(1, 'user', 'Tell me a story')], [], {
      signal: controller.signal,
      readTurns: () => {
        controller.abort();
        throw new Error('canceled');
      },
    })).rejects.toThrow();
  });
});
