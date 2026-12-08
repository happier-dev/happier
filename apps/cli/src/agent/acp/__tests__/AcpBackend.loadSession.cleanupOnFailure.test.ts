import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { AcpBackend } from '../AcpBackend';
import { writeAcpTestAgentScript } from '../testkit/subprocessHarness';
import { withTempDir } from '@/testkit/fs/tempDir';
import { isAgentNativeSessionMissingError } from '@/session/agentTransition/agentNativeSessionMissing';

function writeFakeAcpAgentScript(params: { dir: string }): string {
  const src = `
    const decoder = new TextDecoder();
    let buf = '';
    let loadCount = 0;

    function send(obj) {
      process.stdout.write(JSON.stringify(obj) + '\\n');
    }

    function ok(id, result) {
      send({ jsonrpc: '2.0', id, result });
    }

    function err(id, message, details) {
      send({ jsonrpc: '2.0', id, error: { code: -32603, message, data: { details } } });
    }

    process.stdin.on('data', (chunk) => {
      buf += decoder.decode(chunk, { stream: true });
      const lines = buf.split('\\n');
      buf = lines.pop() || '';

      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        let req;
        try {
          req = JSON.parse(trimmed);
        } catch {
          continue;
        }
        if (!req || typeof req !== 'object') continue;

        const id = req.id;
        const method = req.method;
        const params = req.params;
        if (id === undefined || id === null || typeof method !== 'string') continue;

        if (method === 'initialize') {
          ok(id, { protocolVersion: 1, authMethods: [] });
          continue;
        }

        if (method === 'session/load') {
          loadCount += 1;
          if (loadCount <= 3) {
            err(id, 'Internal error', 'No previous sessions found for this project.');
            continue;
          }
          ok(id, { sessionId: params?.sessionId ?? 'loaded-session' });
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

describe('AcpBackend loadSession cleanup on failure', () => {
  it('rejects session/load when configured catalog policy is false', async () => {
    await withTempDir('happier-acp-load-static-false-', async (dir) => {
      const scriptPath = writeAcpTestAgentScript({
        dir,
        fileName: 'fake-acp-static-false.mjs',
        source: `
          import readline from 'node:readline';
          const rl = readline.createInterface({ input: process.stdin });
          const send = (value) => process.stdout.write(JSON.stringify(value) + '\\n');
          rl.on('line', (line) => {
            const request = JSON.parse(line);
            if (request.method === 'initialize') {
              send({ jsonrpc: '2.0', id: request.id, result: { protocolVersion: 1, authMethods: [], agentCapabilities: { loadSession: true } } });
              return;
            }
            send({ jsonrpc: '2.0', id: request.id, error: { code: -32603, message: 'session RPC must not be called' } });
          });
        `,
      });
      const backend = new AcpBackend({
        agentName: 'configured-test', cwd: dir, command: process.execPath, args: [scriptPath], declaredSessionLoadSupport: false,
      });
      try {
        await expect(backend.loadSession('resume-1')).rejects.toThrow(/does not support session\/load/);
      } finally {
        await backend.dispose();
      }
    });
  }, 20_000);

  it('requires configured catalog load support to be negotiated before session/load', async () => {
    await withTempDir('happier-acp-load-capability-', async (dir) => {
      const scriptPath = writeAcpTestAgentScript({
        dir,
        fileName: 'fake-acp-no-load-capability.mjs',
        source: `
          import readline from 'node:readline';
          const rl = readline.createInterface({ input: process.stdin });
          const send = (value) => process.stdout.write(JSON.stringify(value) + '\\n');
          rl.on('line', (line) => {
            const request = JSON.parse(line);
            if (request.method === 'initialize') {
              send({ jsonrpc: '2.0', id: request.id, result: { protocolVersion: 1, authMethods: [] } });
              return;
            }
            send({ jsonrpc: '2.0', id: request.id, error: { code: -32603, message: 'session RPC must not be called' } });
          });
        `,
      });
      const backend = new AcpBackend({
        agentName: 'configured-test',
        cwd: dir,
        command: process.execPath,
        args: [scriptPath],
        declaredSessionLoadSupport: true,
      });

      try {
        await expect(backend.loadSession('resume-1')).rejects.toThrow(/did not negotiate loadSession/);
      } finally {
        await backend.dispose();
      }
    });
  }, 20_000);

  it('loads exactly once when configured catalog and initialize both support session/load', async () => {
    await withTempDir('happier-acp-load-once-', async (dir) => {
      const scriptPath = writeAcpTestAgentScript({
        dir,
        fileName: 'fake-acp-load-capability.mjs',
        source: `
          import readline from 'node:readline';
          const rl = readline.createInterface({ input: process.stdin });
          const send = (value) => process.stdout.write(JSON.stringify(value) + '\\n');
          let loadCount = 0;
          rl.on('line', (line) => {
            const request = JSON.parse(line);
            if (request.method === 'initialize') {
              send({ jsonrpc: '2.0', id: request.id, result: { protocolVersion: 1, authMethods: [], agentCapabilities: { loadSession: true } } });
              return;
            }
            if (request.method === 'session/load') {
              loadCount += 1;
              send({
                jsonrpc: '2.0',
                id: request.id,
                result: {
                  sessionId: request.params.sessionId,
                  modes: {
                    currentModeId: String(loadCount),
                    availableModes: [{ id: String(loadCount), name: 'Loaded once' }],
                  },
                },
              });
              return;
            }
            send({ jsonrpc: '2.0', id: request.id, error: { code: -32603, message: 'session/new must not be called' } });
          });
        `,
      });
      const backend = new AcpBackend({
        agentName: 'configured-test',
        cwd: dir,
        command: process.execPath,
        args: [scriptPath],
        declaredSessionLoadSupport: true,
      });

      try {
        await expect(backend.loadSession('resume-1')).resolves.toEqual({ sessionId: 'resume-1' });
        expect(backend.getSessionModeState()?.currentModeId).toBe('1');
      } finally {
        await backend.dispose();
      }
    });
  }, 20_000);

  it('captures transcript replay notifications emitted during session/load before live generation filtering', async () => {
    await withTempDir('happier-acp-load-replay-', async (dir) => {
      const scriptPath = writeAcpTestAgentScript({
        dir,
        fileName: 'fake-acp-replay-agent.mjs',
        source: `
          import readline from 'node:readline';
          const rl = readline.createInterface({ input: process.stdin });
          const send = (value) => process.stdout.write(JSON.stringify(value) + '\\n');
          rl.on('line', (line) => {
            const request = JSON.parse(line);
            if (request.method === 'initialize') {
              send({ jsonrpc: '2.0', id: request.id, result: { protocolVersion: 1, authMethods: [] } });
              return;
            }
            if (request.method === 'session/load') {
              send({
                jsonrpc: '2.0',
                method: 'session/update',
                params: {
                  sessionId: request.params.sessionId,
                  update: {
                    sessionUpdate: 'agent_message_chunk',
                    content: { type: 'text', text: 'restored transcript' },
                  },
                },
              });
              send({ jsonrpc: '2.0', id: request.id, result: { sessionId: request.params.sessionId } });
              return;
            }
            send({ jsonrpc: '2.0', id: request.id, result: {} });
          });
        `,
      });
      const backend = new AcpBackend({
        agentName: 'test',
        cwd: dir,
        command: process.execPath,
        args: [scriptPath],
      });

      try {
        await expect(backend.loadSessionWithReplayCapture('resume-1')).resolves.toEqual({
          sessionId: 'resume-1',
          replay: [{ type: 'message', role: 'agent', text: 'restored transcript' }],
        });
      } finally {
        await backend.dispose();
      }
    });
  }, 20_000);

  it('allows a second loadSession attempt after an upstream load failure without staying initialized', async () => {
    await withTempDir('happier-acp-load-cleanup-', async (dir) => {
      const scriptPath = writeFakeAcpAgentScript({ dir });
      let backend: AcpBackend | null = null;

      try {
        backend = new AcpBackend({
          agentName: 'test',
          cwd: dir,
          command: process.execPath,
          args: [scriptPath],
        });

        await expect(backend.loadSession('resume-1')).rejects.toThrow(/No previous sessions found for this project/);
        await expect(backend.loadSession('resume-1')).rejects.toThrow(/No previous sessions found for this project/);
      } finally {
        try {
          await backend?.dispose();
        } catch {}
      }
    });
  }, 20_000);
});

function writeMissingSessionAgentScript(dir: string): string {
  return writeAcpTestAgentScript({
    dir,
    fileName: 'fake-acp-missing-session.mjs',
    source: `
      import readline from 'node:readline';
      import { appendFileSync } from 'node:fs';
      const rl = readline.createInterface({ input: process.stdin });
      const send = (value) => process.stdout.write(JSON.stringify(value) + '\\n');
      rl.on('line', (line) => {
        const request = JSON.parse(line);
        if (request.id === undefined) return;
        appendFileSync(${JSON.stringify(`${dir}/methods.log`)}, request.method + '\\n');
        if (request.method === 'initialize') {
          send({ jsonrpc: '2.0', id: request.id, result: { protocolVersion: 1, authMethods: [], agentCapabilities: { loadSession: true, sessionCapabilities: { list: {} } } } });
          return;
        }
        if (request.method === 'session/list') {
          send({ jsonrpc: '2.0', id: request.id, result: { sessions: [{ sessionId: 'other-session', cwd: request.params?.cwd ?? '/' }] } });
          return;
        }
        if (request.method === 'session/load') {
          send({ jsonrpc: '2.0', id: request.id, error: { code: -32002, message: 'Session not found: ' + request.params?.sessionId } });
          return;
        }
        send({ jsonrpc: '2.0', id: request.id, result: {} });
      });
    `,
  });
}

describe('AcpBackend loadSession when the native conversation is gone', () => {
  it('reports a missing native session once, without retrying, when session/load answers resource-not-found', async () => {
    await withTempDir('happier-acp-load-missing-', async (dir) => {
      const scriptPath = writeMissingSessionAgentScript(dir);
      const backend = new AcpBackend({
        agentName: 'missing-test', cwd: dir, command: process.execPath, args: [scriptPath], declaredSessionLoadSupport: true,
      });
      try {
        const error = await backend.loadSession('gone-session').catch((caught: unknown) => caught);
        expect(isAgentNativeSessionMissingError(error)).toBe(true);
        const methods = readFileSync(`${dir}/methods.log`, 'utf8').trim().split('\n');
        expect(methods.filter((method) => method === 'session/load')).toHaveLength(1);
      } finally {
        await backend.dispose();
      }
    });
  }, 20_000);

  it('reports a missing native session when a provider that must list the session does not', async () => {
    await withTempDir('happier-acp-load-unlisted-', async (dir) => {
      const scriptPath = writeMissingSessionAgentScript(dir);
      const backend = new AcpBackend({
        agentName: 'unlisted-test',
        cwd: dir,
        command: process.execPath,
        args: [scriptPath],
        declaredSessionLoadSupport: true,
        prepareProcessLaunch: async () => ({ requireListedSessionOnLoad: true }),
      });
      try {
        const error = await backend.loadSession('gone-session').catch((caught: unknown) => caught);
        expect(isAgentNativeSessionMissingError(error)).toBe(true);
        const methods = readFileSync(`${dir}/methods.log`, 'utf8').trim().split('\n');
        expect(methods).not.toContain('session/load');
      } finally {
        await backend.dispose();
      }
    });
  }, 20_000);
});
