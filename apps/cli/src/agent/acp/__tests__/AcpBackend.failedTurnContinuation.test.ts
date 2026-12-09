import { describe, expect, it } from 'vitest';

import { AcpBackend } from '../AcpBackend';
import type { AcpTurnOutcome } from '../turn/outcome';
import { createAcpTestTransportHandler, writeAcpTestAgentScript } from '../testkit/subprocessHarness';
import { withTempDir } from '@/testkit/fs/tempDir';

const CONTINUATION = 'Continue where you left off';

/** Answers each prompt with a chunk naming it, then `end_turn`; a refused continuation answers with a JSON-RPC error. */
function writePromptEchoAgentScript(params: { dir: string; refuseSecondPrompt: boolean }): string {
  return writeAcpTestAgentScript({
    dir: params.dir,
    fileName: `fake-acp-agent-continuation-${params.refuseSecondPrompt ? 'refused' : 'answered'}.mjs`,
    source: `
      let buf = '';
      let prompts = 0;
      const send = (obj) => process.stdout.write(JSON.stringify(obj) + '\\n');
      process.stdin.on('data', (chunk) => {
        buf += chunk.toString();
        const lines = buf.split('\\n');
        buf = lines.pop() || '';
        for (const line of lines) {
          if (!line.trim()) continue;
          const req = JSON.parse(line);
          if (req.id === undefined || typeof req.method !== 'string') continue;
          if (req.method === 'initialize') { send({ jsonrpc: '2.0', id: req.id, result: { protocolVersion: 1, authMethods: [] } }); continue; }
          if (req.method === 'session/new') { send({ jsonrpc: '2.0', id: req.id, result: { sessionId: 'test-session' } }); continue; }
          if (req.method === 'session/prompt') {
            prompts += 1;
            if (prompts === 2 && ${JSON.stringify(params.refuseSecondPrompt)}) {
              send({ jsonrpc: '2.0', id: req.id, error: { code: -32600, message: 'Invalid request' } });
              continue;
            }
            const text = req.params?.prompt?.[0]?.text ?? '';
            send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'test-session',
              update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '[' + text + ']' } } } });
            setTimeout(() => send({ jsonrpc: '2.0', id: req.id, result: { stopReason: 'end_turn' } }), 20);
            continue;
          }
          send({ jsonrpc: '2.0', id: req.id, result: {} });
        }
      });
    `,
  });
}

async function runTurn(refuseSecondPrompt: boolean) {
  return await withTempDir('happier-acp-failed-turn-continuation-', async (dir) => {
    const backend = new AcpBackend({
      agentName: 'test',
      cwd: dir,
      command: process.execPath,
      args: [writePromptEchoAgentScript({ dir, refuseSecondPrompt })],
      transportHandler: createAcpTestTransportHandler({ idleTimeoutMs: 100 }),
    });
    try {
      const emitted: string[] = [];
      backend.onMessage((message) => {
        if (message.type === 'model-output' && typeof message.textDelta === 'string') emitted.push(message.textDelta);
      });
      const decisions: AcpTurnOutcome['kind'][] = [];
      backend.setFailedTurnContinuation(async ({ outcome }) => {
        decisions.push(outcome.kind);
        return decisions.length === 1 ? CONTINUATION : null;
      });
      const started = await backend.startSession();
      await backend.sendPrompt(started.sessionId, 'hello');
      await backend.waitForResponseComplete(5_000);
      return { emitted: emitted.join(''), decisions, outcome: backend.getLastTurnOutcome() };
    } finally {
      await backend.dispose().catch(() => {});
    }
  });
}

describe('AcpBackend failed-turn continuation', () => {
  it('keeps the turn open for the continuation the Session asks for and settles on its answer', async () => {
    const result = await runTurn(false);
    expect(result.emitted).toBe(`[hello][${CONTINUATION}]`);
    // The continuation's own answer is decided again; the Session declines a second continuation.
    expect(result.decisions).toEqual(['completed', 'completed']);
    expect(result.outcome).toMatchObject({ kind: 'completed', stopReason: 'end_turn' });
  }, 20_000);

  it('settles the turn on its original answer when the Agent refuses the continuation', async () => {
    const result = await runTurn(true);
    expect(result.emitted).toBe('[hello]');
    expect(result.decisions).toEqual(['completed']);
    expect(result.outcome).toMatchObject({ kind: 'completed', stopReason: 'end_turn' });
  }, 20_000);
});
