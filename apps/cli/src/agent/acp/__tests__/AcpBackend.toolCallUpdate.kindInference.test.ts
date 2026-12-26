import { describe, expect, it } from 'vitest';

import { AcpBackend } from '../AcpBackend';
import { createAcpTestTransportHandler, writeAcpTestAgentScript } from '../testkit/subprocessHarness';
import { withTempDir } from '@/testkit/fs/tempDir';

function writeFakeAcpAgentScript(params: { dir: string }): string {
  const src = `
    const decoder = new TextDecoder();
    let buf = '';

    function send(obj) {
      process.stdout.write(JSON.stringify(obj) + '\\n');
    }

    function ok(id, result) {
      send({ jsonrpc: '2.0', id, result });
    }

    function sendCompletedToolUpdates() {
      const terminal = {
        sessionUpdate: 'tool_call_update', kind: 'execute', status: 'completed',
        meta: { terminal_output: { data: 'final chunk' } },
      };
      for (const update of [
        { ...terminal, toolCallId: 'terminal-complete-exec' },
        { ...terminal, toolCallId: 'explicit-exec', content: [], output: { stdout: 'explicit' } },
        { ...terminal, toolCallId: 'standard-meta', meta: undefined, _meta: terminal.meta, output: { stdout: 'explicit' } },
        { ...terminal, toolCallId: 'empty-envelope', _meta: { terminal_output: {} } },
        { ...terminal, toolCallId: 'input-exec', rawInput: [{ type: 'text', text: 'run this' }] },
      ]) {
        send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'test-session', update } });
      }

      send({
        jsonrpc: '2.0',
        method: 'session/update',
        params: {
          sessionId: 'test-session',
          update: {
            sessionUpdate: 'tool_call_update',
            toolCallId: 'call_deadbeef',
            status: 'completed',
            // Mimic providers that omit kind and embed the output payload in rawInput.
            output: '',
            rawInput: [
              {
                type: 'content',
                content: {
                  type: 'text',
                  text: 'Command: echo hi\\nDirectory: (root)\\nOutput: (empty)\\nError: (none)\\nExit Code: 0',
                },
              },
            ],
          },
        },
      });

      send({
        jsonrpc: '2.0',
        method: 'session/update',
        params: {
          sessionId: 'test-session',
          update: {
            sessionUpdate: 'agent_message_chunk',
            content: { type: 'text', text: 'done' },
          },
        },
      });
    }

    process.stdin.on('data', (chunk) => {
      buf += decoder.decode(chunk, { stream: true });
      const lines = buf.split('\\n');
      buf = lines.pop() || '';

      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        let req;
        try { req = JSON.parse(trimmed); } catch { continue; }
        if (!req || typeof req !== 'object') continue;

        const id = req.id;
        const method = req.method;
        if (id === undefined || id === null || typeof method !== 'string') continue;

        if (method === 'initialize') {
          ok(id, { protocolVersion: 1, authMethods: [] });
          continue;
        }

        if (method === 'session/new') {
          ok(id, { sessionId: 'test-session' });
          continue;
        }

        if (method === 'session/prompt') {
          ok(id, {});
          setTimeout(sendCompletedToolUpdates, 10);
          continue;
        }

        ok(id, {});
      }
    });
  `;

  return writeAcpTestAgentScript({
    dir: params.dir,
    fileName: 'fake-acp-agent.mjs',
    source: src,
  });
}

describe('AcpBackend tool_call_update kind inference', () => {
  it('preserves terminal metadata and explicit output through the SDK and infers execute from command-like rawInput', async () => {
    await withTempDir('happier-acp-kind-inference-', async (dir) => {
      const scriptPath = writeFakeAcpAgentScript({ dir });
      let backendForCleanup: AcpBackend | undefined;

      try {
        const backend = new AcpBackend({
          agentName: 'test',
          cwd: dir,
          command: process.execPath,
          args: [scriptPath],
          transportHandler: createAcpTestTransportHandler({
            initTimeoutMs: 1_000,
            idleTimeoutMs: 1,
          }),
        });
        backendForCleanup = backend;

        const toolResults: Array<{ toolName: string; result: unknown }> = [];
        backend.onMessage((msg) => {
          if (msg.type !== 'tool-result') return;
          toolResults.push(msg);
        });

        const started = await backend.startSession();
        await backend.sendPrompt(started.sessionId, 'hi');
        await backend.waitForResponseComplete(5_000);

        expect(toolResults).toMatchObject([
          { callId: 'terminal-complete-exec', toolName: 'execute', result: { stdout: 'final chunk' } },
          { callId: 'explicit-exec', toolName: 'execute', result: { stdout: 'explicit' } },
          { callId: 'standard-meta', toolName: 'execute', result: { stdout: 'explicit' } },
          { callId: 'empty-envelope', toolName: 'execute', result: { stdout: 'final chunk' } },
          { callId: 'input-exec', toolName: 'execute', result: { stdout: 'final chunk' } },
          { callId: 'call_deadbeef', toolName: 'execute', result: { output: expect.any(Array) } },
        ]);
      } finally {
        await backendForCleanup?.dispose().catch(() => {});
      }
    });
  }, 15_000);
});
