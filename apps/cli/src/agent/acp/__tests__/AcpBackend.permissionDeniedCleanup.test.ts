import { describe, expect, it } from 'vitest';

import { AcpBackend } from '../AcpBackend';
import { createAcpTestTransportHandler, writeAcpTestAgentScript } from '../testkit/subprocessHarness';
import { withTempDir } from '@/testkit/fs/tempDir';

async function readPromiseState(evidence: Promise<unknown>): Promise<'resolved' | 'pending'> {
  let resolved = false;
  void evidence.then(
    () => {
      resolved = true;
    },
    () => {
      resolved = true;
    },
  );
  await Promise.resolve();
  return resolved ? 'resolved' : 'pending';
}

function writeFakePermissionAgentScript(params: {
  dir: string;
  promptResponse?: Record<string, unknown>;
  deferPromptResponse?: boolean;
  completeAfterPermissionResponse?: boolean;
  emitAfterPermissionResponse?: boolean;
}): string {
  const promptResponse = JSON.stringify(params.promptResponse ?? {});
  const src = `
    const decoder = new TextDecoder();
    let buf = '';
    let permissionRequestId = null;
    let deferredPromptId = null;
    let cancelCount = 0;

    function send(obj) {
      process.stdout.write(JSON.stringify(obj) + '\\n');
    }

    function ok(id, result) {
      send({ jsonrpc: '2.0', id, result });
    }

    process.stdin.on('data', (chunk) => {
      buf += decoder.decode(chunk, { stream: true });
      const lines = buf.split('\\n');
      buf = lines.pop() || '';

      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        let msg;
        try { msg = JSON.parse(trimmed); } catch { continue; }
        if (!msg || typeof msg !== 'object') continue;

        const id = msg.id;
        const method = msg.method;

        if (method === 'initialize') {
          ok(id, { protocolVersion: 1, authMethods: [] });
          continue;
        }

        if (method === 'session/new') {
          ok(id, { sessionId: 'test-session' });
          continue;
        }

        if (method === 'session/cancel') {
          cancelCount += 1;
          continue;
        }

        if (method === 'session/prompt') {
          if (${params.completeAfterPermissionResponse === true}) {
            deferredPromptId = id;
          } else if (!${params.deferPromptResponse === true}) {
            ok(id, ${promptResponse});
          }
          send({
            jsonrpc: '2.0',
            method: 'session/update',
            params: {
              sessionId: 'test-session',
              update: {
                sessionUpdate: 'tool_call',
                toolCallId: 'tool_call_1',
                status: 'pending',
                kind: 'execute',
                title: 'Shell: echo PERM_DENY_SOCKET_LIFECYCLE',
                rawInput: { command: ['echo', 'PERM_DENY_SOCKET_LIFECYCLE'] },
              },
            },
          });
          permissionRequestId = 'req_perm_1';
          send({
            jsonrpc: '2.0',
            id: permissionRequestId,
            method: 'session/request_permission',
            params: {
              sessionId: 'test-session',
              toolCall: {
                toolCallId: 'tool_call_1',
                kind: 'execute',
              },
              options: [
                { optionId: 'allow_once', kind: 'allow_once', name: 'Yes' },
                { optionId: 'deny', kind: 'reject_once', name: 'Stop' },
              ],
            },
          });
          continue;
        }

        // Response to our session/request_permission request.
        if (!method && id === permissionRequestId) {
          // Intentionally emit no terminal tool updates. Backend must clear active tool call
          // on denied permission so waitForResponseComplete can resolve.
          if (${params.emitAfterPermissionResponse === true}) {
            setTimeout(() => {
              send({
                jsonrpc: '2.0',
                method: 'session/update',
                params: {
                  sessionId: 'test-session',
                  update: {
                    sessionUpdate: 'agent_message_chunk',
                    content: {
                      type: 'text',
                      text: JSON.stringify({ recovered: true, outcome: msg.result?.outcome ?? null, cancelCount }),
                    },
                  },
                },
              });
            }, 20);
          } else if (${params.completeAfterPermissionResponse === true} && deferredPromptId !== null) {
            const promptId = deferredPromptId;
            deferredPromptId = null;
            setTimeout(() => {
              send({
                jsonrpc: '2.0',
                method: 'session/update',
                params: {
                  sessionId: 'test-session',
                  update: {
                    sessionUpdate: 'agent_message_chunk',
                    content: {
                      type: 'text',
                      text: JSON.stringify({ outcome: msg.result?.outcome ?? null, cancelCount }),
                    },
                  },
                },
              });
              ok(promptId, { stopReason: 'end_turn' });
            }, 30);
          }
          continue;
        }

        if (id !== undefined && id !== null && typeof method === 'string') {
          ok(id, {});
        }
      }
    });
  `;

  return writeAcpTestAgentScript({
    dir: params.dir,
    fileName: 'fake-acp-permission-agent.mjs',
    source: src,
  });
}

describe('AcpBackend permission deny cleanup', () => {
  it('flushes pending permissions when a turn ends from an ACP stop reason', async () => {
    await withTempDir('happier-acp-perm-turn-end-', async (dir) => {
      const scriptPath = writeFakePermissionAgentScript({
        dir,
        promptResponse: { stopReason: 'end_turn' },
      });
      let backendForCleanup: AcpBackend | undefined;
      const flushReasons: string[] = [];

      try {
        const backend = new AcpBackend({
          agentName: 'test',
          cwd: dir,
          command: process.execPath,
          args: [scriptPath],
          permissionHandler: {
            handleToolCall: async () => new Promise(() => {}),
            abortPendingRequestsAndFlush: async (reason: string) => {
              flushReasons.push(reason);
            },
          },
          transportHandler: createAcpTestTransportHandler({
            initTimeoutMs: 1_000,
            idleTimeoutMs: 1,
          }),
        });
        backendForCleanup = backend;

        const started = await backend.startSession();
        await backend.sendPrompt(started.sessionId, 'please run bash with pending permission');
        await backend.waitForResponseComplete(250);
        await Promise.resolve();

        expect(flushReasons).toEqual(['ACP turn ended']);
      } finally {
        await backendForCleanup?.dispose().catch(() => {});
      }
    });
  });

  it('flushes pending permissions when response-wait timeout ends the turn', async () => {
    await withTempDir('happier-acp-perm-response-wait-timeout-', async (dir) => {
      const scriptPath = writeFakePermissionAgentScript({ dir });
      let backendForCleanup: AcpBackend | undefined;
      const flushReasons: string[] = [];

      try {
        const backend = new AcpBackend({
          agentName: 'test',
          cwd: dir,
          command: process.execPath,
          args: [scriptPath],
          permissionHandler: {
            handleToolCall: async () => new Promise(() => {}),
            abortPendingRequestsAndFlush: async (reason: string) => {
              flushReasons.push(reason);
            },
          },
          transportHandler: createAcpTestTransportHandler({
            initTimeoutMs: 1_000,
            idleTimeoutMs: 1,
          }),
        });
        backendForCleanup = backend;

        const started = await backend.startSession();
        await backend.sendPrompt(started.sessionId, 'please run bash with pending permission');
        await expect(backend.waitForResponseComplete(60)).rejects.toThrow(/Timeout waiting for response/i);
        await Promise.resolve();

        expect(flushReasons).toHaveLength(1);
        expect(flushReasons[0]?.toLowerCase()).toContain('timeout');
      } finally {
        await backendForCleanup?.dispose().catch(() => {});
      }
    });
  });

  it('aborts the in-flight prompt when permission is denied', async () => {
    await withTempDir('happier-acp-perm-deny-', async (dir) => {
      const scriptPath = writeFakePermissionAgentScript({ dir });
      let backendForCleanup: AcpBackend | undefined;

      try {
        const backend = new AcpBackend({
          agentName: 'test',
          cwd: dir,
          command: process.execPath,
          args: [scriptPath],
          permissionHandler: {
            handleToolCall: async () => ({ decision: 'denied' }),
          },
          transportHandler: createAcpTestTransportHandler({
            initTimeoutMs: 1_000,
            idleTimeoutMs: 1,
          }),
        });
        backendForCleanup = backend;

        const started = await backend.startSession();
        await backend.sendPrompt(started.sessionId, 'please run bash with permission');

        await expect(backend.waitForResponseComplete(250)).rejects.toMatchObject({ name: 'AbortError' });
      } finally {
        await backendForCleanup?.dispose().catch(() => {});
      }
    });
  });

  it('treats transport custody as accepted before denial cancels a pending prompt response', async () => {
    await withTempDir('happier-acp-perm-deny-provider-effect-', async (dir) => {
      const scriptPath = writeFakePermissionAgentScript({
        dir,
        deferPromptResponse: true,
      });
      let backendForCleanup: AcpBackend | undefined;

      try {
        const backend = new AcpBackend({
          agentName: 'test',
          cwd: dir,
          command: process.execPath,
          args: [scriptPath],
          permissionHandler: {
            handleToolCall: async () => ({ decision: 'denied' }),
          },
          transportHandler: createAcpTestTransportHandler({
            initTimeoutMs: 1_000,
            idleTimeoutMs: 1,
          }),
        });
        backendForCleanup = backend;

        const started = await backend.startSession();
        const evidence = await backend.sendPromptWithEvidence(
          started.sessionId,
          'please run bash with permission',
        );
        expect(evidence.kind).toBe('accepted_without_exact_final_response');

        await expect(backend.waitForResponseComplete(250)).rejects.toMatchObject({ name: 'AbortError' });
      } finally {
        await backendForCleanup?.dispose().catch(() => {});
      }
    });
  });

  it('returns the denial outcome without cancelling when cancelTurnOnPermissionDenied is false', async () => {
    await withTempDir('happier-acp-perm-deny-no-cancel-', async (dir) => {
      const scriptPath = writeFakePermissionAgentScript({
        dir,
        completeAfterPermissionResponse: true,
      });
      let backendForCleanup: AcpBackend | undefined;
      let assistantText = '';

      try {
        const backend = new AcpBackend({
          agentName: 'test',
          cwd: dir,
          command: process.execPath,
          args: [scriptPath],
          cancelTurnOnPermissionDenied: false,
          permissionHandler: {
            handleToolCall: async () => ({ decision: 'denied' }),
          },
          transportHandler: createAcpTestTransportHandler({
            initTimeoutMs: 1_000,
            idleTimeoutMs: 1,
          }),
        });
        backendForCleanup = backend;
        backend.onMessage((msg) => {
          if (msg.type === 'model-output' && typeof msg.textDelta === 'string') {
            assistantText += msg.textDelta;
          }
        });

        const started = await backend.startSession();
        await backend.sendPrompt(started.sessionId, 'please run bash with permission');

        const outcome: unknown = await backend.waitForResponseComplete(500);
        expect(outcome).toEqual({ kind: 'completed', stopReason: 'end_turn' });
        expect(JSON.parse(assistantText)).toEqual({
          outcome: { outcome: 'selected', optionId: 'deny' },
          cancelCount: 0,
        });
      } finally {
        await backendForCleanup?.dispose().catch(() => {});
      }
    });
  });

  it('still cancels the turn on explicit abort even when cancelTurnOnPermissionDenied is false', async () => {
    await withTempDir('happier-acp-perm-abort-no-cancel-', async (dir) => {
      const scriptPath = writeFakePermissionAgentScript({
        dir,
        completeAfterPermissionResponse: true,
      });
      let backendForCleanup: AcpBackend | undefined;

      try {
        const backend = new AcpBackend({
          agentName: 'test',
          cwd: dir,
          command: process.execPath,
          args: [scriptPath],
          cancelTurnOnPermissionDenied: false,
          permissionHandler: {
            handleToolCall: async () => ({ decision: 'abort' }),
          },
          transportHandler: createAcpTestTransportHandler({
            initTimeoutMs: 1_000,
            idleTimeoutMs: 1,
          }),
        });
        backendForCleanup = backend;

        const started = await backend.startSession();
        await backend.sendPrompt(started.sessionId, 'please run bash with permission');

        await expect(backend.waitForResponseComplete(250)).rejects.toMatchObject({ name: 'AbortError' });
      } finally {
        await backendForCleanup?.dispose().catch(() => {});
      }
    });
  });

  it('defers idle emission after permission denial so early-ACK recovery output is preserved when cancelTurnOnPermissionDenied is false', async () => {
    await withTempDir('happier-acp-perm-deny-early-ack-', async (dir) => {
      const scriptPath = writeFakePermissionAgentScript({
        dir,
        promptResponse: {},
        emitAfterPermissionResponse: true,
      });
      let backendForCleanup: AcpBackend | undefined;
      let assistantText = '';

      try {
        const backend = new AcpBackend({
          agentName: 'test',
          cwd: dir,
          command: process.execPath,
          args: [scriptPath],
          cancelTurnOnPermissionDenied: false,
          permissionHandler: {
            handleToolCall: async () => ({ decision: 'denied' }),
          },
          transportHandler: createAcpTestTransportHandler({
            initTimeoutMs: 1_000,
            idleTimeoutMs: 80,
          }),
        });
        backendForCleanup = backend;
        backend.onMessage((msg) => {
          if (msg.type === 'model-output' && typeof msg.textDelta === 'string') {
            assistantText += msg.textDelta;
          }
        });

        const started = await backend.startSession();
        await backend.sendPrompt(started.sessionId, 'please run bash with permission');
        await backend.waitForResponseComplete(1_000);

        expect(JSON.parse(assistantText)).toEqual({
          recovered: true,
          outcome: { outcome: 'selected', optionId: 'deny' },
          cancelCount: 0,
        });
      } finally {
        await backendForCleanup?.dispose().catch(() => {});
      }
    });
  });
});
