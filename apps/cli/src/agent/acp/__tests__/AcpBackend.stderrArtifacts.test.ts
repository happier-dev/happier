import { describe, expect, it, vi } from 'vitest';

import { join } from 'node:path';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';

import { AcpBackend } from '../AcpBackend';
import {
  createAcpSubprocessEnvScope,
  createAcpTestTransportHandler,
  waitForAcpArtifactsFile,
  waitForFileToContain,
  writeAcpTestAgentScript,
} from '../testkit/subprocessHarness';
import { withTempDir } from '@/testkit/fs/tempDir';
import { waitForProcessExit } from '@/testkit/process/spawn';

function writeFakeAcpAgentScript(params: {
  dir: string;
  stderrAfterPromptText: string;
  stderrAfterRootExitReleasePath?: string;
}): string {
  const stderrAfterPromptText = JSON.stringify(params.stderrAfterPromptText);
  const trailingStderrScript = params.stderrAfterRootExitReleasePath
    ? writeAcpTestAgentScript({
      dir: params.dir,
      fileName: 'fake-acp-agent-trailing-stderr.mjs',
      source: `
        import { watch } from 'node:fs';
        const watcher = watch(${JSON.stringify(params.stderrAfterRootExitReleasePath)}, () => {
          watcher.close();
          process.stderr.write(String(${stderrAfterPromptText}) + '\\n', () => process.exit(0));
        });
        process.send('ready');
      `,
    })
    : null;
  const src = `
    import { spawn } from 'node:child_process';
    const decoder = new TextDecoder();
    let buf = '';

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
          ${trailingStderrScript ? `
          const diagnostic = spawn(process.execPath, [${JSON.stringify(trailingStderrScript)}], {
            stdio: ['ignore', 'ignore', 2, 'ipc'],
          });
          diagnostic.once('message', () => process.exit(17));
          continue;
          ` : ''}
          process.stderr.write(String(${stderrAfterPromptText}) + '\\n');
          send({
            jsonrpc: '2.0',
            method: 'session/update',
            params: {
              sessionId: 'test-session',
              update: {
                sessionUpdate: 'agent_message_chunk',
                content: { type: 'text', text: 'ok' },
              },
            },
          });
          continue;
        }

        ok(id, {});
      }
    });
  `;

  return writeAcpTestAgentScript({
    dir: params.dir,
    fileName: 'fake-acp-agent-stderr-artifacts.mjs',
    source: src,
  });
}

function writeFakeNeverInitializeAgentScript(params: { dir: string; stderrText: string }): string {
  const stderrText = JSON.stringify(params.stderrText);
  return writeAcpTestAgentScript({
    dir: params.dir,
    fileName: 'fake-acp-agent-never-initialize.mjs',
    source: `
      process.stderr.write(String(${stderrText}) + '\\n');
      process.stdin.resume();
    `,
  });
}

describe('AcpBackend subprocess stderr artifacts', () => {
  it.each([
    { lifecycle: 'root exit', retireOnExit: false },
    { lifecycle: 'retirement after root exit', retireOnExit: true },
  ])('retains stderr delivered during $lifecycle and before stdio closes', async ({ retireOnExit }) => {
    await withTempDir('happier-acp-stderr-after-exit-', async (dir) => {
      await withTempDir('happier-debug-artifacts-', async (artifactsRoot) => {
        const envScope = createAcpSubprocessEnvScope();
        envScope.patch({ HAPPIER_DEBUG_ARTIFACTS_DIR: artifactsRoot });
        const releasePath = join(dir, 'release-stderr');
        writeFileSync(releasePath, 'waiting');
        const diagnostic = 'final native error after root exit';
        const scriptPath = writeFakeAcpAgentScript({
          dir,
          stderrAfterPromptText: diagnostic,
          stderrAfterRootExitReleasePath: releasePath,
        });
        let observeExit!: (exit: { code: number | null; signal: NodeJS.Signals | null }) => void;
        const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve) => {
          observeExit = resolve;
        });
        const errors: string[] = [];
        let retirement = Promise.resolve();
        const backend = new AcpBackend({
          agentName: 'test',
          cwd: dir,
          command: process.execPath,
          args: [scriptPath],
          transportHandler: createAcpTestTransportHandler({ idleTimeoutMs: 1 }),
          onProcessExit: (exit) => {
            // Host retirement must finish without waiting for inherited stdio.
            // Only then can the descendant write and close the stderr pipe.
            retirement = (retireOnExit ? backend.dispose() : Promise.resolve()).then(() => {
              writeFileSync(releasePath, 'released');
            });
            observeExit(exit);
          },
        });
        backend.onMessage((message) => {
          if (message.type === 'status' && message.status === 'error' && message.detail) {
            errors.push(message.detail);
          }
        });

        try {
          const started = await backend.startSession();
          await backend.sendPrompt(started.sessionId, 'hi');
          expect(await exited).toEqual({ code: 17, signal: null });
          expect(errors).toContain('Exit code: 17');
          await retirement;
          const filePath = await waitForAcpArtifactsFile(join(artifactsRoot, 'subprocess', 'test'), { timeoutMs: 2_000 });
          await waitForFileToContain(filePath, diagnostic, { timeoutMs: 2_000 });
        } finally {
          // Also release the descendant if an assertion fails before root exit.
          writeFileSync(releasePath, 'released');
          await backend.dispose().catch(() => {});
          envScope.restore();
        }
      });
    });
  }, 20_000);

  it.skipIf(process.platform === 'win32')('reports startup exit and stderr while a background child still holds the pipe', async () => {
    await withTempDir('happier-acp-startup-stderr-', async (dir) => {
      const pidFile = join(dir, 'background.pid');
      const diagnostic = 'AFTERNOON-2 fixture exited deliberately';
      const backend = new AcpBackend({
        agentName: 'test',
        cwd: dir,
        command: '/bin/sh',
        args: ['-c', [
          'sleep 30 </dev/null >/dev/null &',
          'printf "%s\\n" "$!" > "$1"',
          'printf "%s\\n" "$2" >&2',
          'exit 23',
        ].join('\n'), 'acp-test', pidFile, diagnostic],
        transportHandler: createAcpTestTransportHandler(),
      });
      let failure: unknown;
      const startup = backend.startSession().catch(error => { failure = error; });
      const readBackgroundPid = () => Number(readFileSync(pidFile, 'utf8'));

      try {
        await expect.poll(() => failure, { timeout: 2_000 }).toMatchObject({
          code: 'agent_startup_transport_failed',
          failureCause: {
            providerErrorCode: 23,
            providerErrorMessage: expect.stringContaining(diagnostic),
          },
        });
        await expect(waitForProcessExit(readBackgroundPid(), { timeoutMs: 0 })).resolves.toBe(false);
      } finally {
        if (existsSync(pidFile)) {
          const pid = readBackgroundPid();
          if (pid > 0) {
            try { process.kill(pid, 'SIGKILL'); } catch { /* The child already exited. */ }
          }
        }
        await startup;
        await backend.dispose();
      }
    });
  });

  it('writes stderr to a bounded artifacts file', async () => {
    await withTempDir('happier-acp-stderr-artifacts-', async (dir) => {
      await withTempDir('happier-debug-artifacts-', async (artifactsRoot) => {
        const envScope = createAcpSubprocessEnvScope();
        envScope.patch({
          HAPPIER_DEBUG_ARTIFACTS_DIR: artifactsRoot,
          HAPPIER_SUBPROCESS_STDERR_MAX_BYTES: '10000',
        });

        const scriptPath = writeFakeAcpAgentScript({ dir, stderrAfterPromptText: 'boom on stderr' });

        const backend = new AcpBackend({
          agentName: 'test',
          cwd: dir,
          command: process.execPath,
          args: [scriptPath],
          transportHandler: createAcpTestTransportHandler({ idleTimeoutMs: 1 }),
        });

        try {
          const started = await backend.startSession();
          await backend.sendPrompt(started.sessionId, 'hi');

          const expectedDir = join(artifactsRoot, 'subprocess', 'test');
          const filePath = await waitForAcpArtifactsFile(expectedDir, { timeoutMs: 2_000 });
          await waitForFileToContain(filePath, 'boom on stderr', { timeoutMs: 2_000 });
        } finally {
          envScope.restore();
          await backend.dispose().catch(() => {});
        }
      });
    });
  }, 20_000);

  it('includes recent startup stderr in initialize timeout errors', async () => {
    await withTempDir('happier-acp-stderr-timeout-', async (dir) => {
      await withTempDir('happier-debug-artifacts-', async (artifactsRoot) => {
        const envScope = createAcpSubprocessEnvScope();
        envScope.patch({
          HAPPIER_DEBUG_ARTIFACTS_DIR: artifactsRoot,
          HAPPIER_SUBPROCESS_STDERR_MAX_BYTES: '10000',
        });

        const scriptPath = writeFakeNeverInitializeAgentScript({
          dir,
          stderrText: 'PermissionError: [Errno 1] Operation not permitted on fd 0',
        });

        let observeStderr!: () => void;
        const stderrReceived = new Promise<void>((resolve) => { observeStderr = resolve; });
        let observeInitialize!: () => void;
        const initializeStarted = new Promise<void>((resolve) => { observeInitialize = resolve; });
        const transport = createAcpTestTransportHandler({
          agentName: 'kimi',
          initTimeoutMs: 10,
          handleStderr: (text) => {
            if (text.includes('PermissionError: [Errno 1]')) observeStderr();
            return { message: null };
          },
        });

        const backend = new AcpBackend({
          agentName: 'kimi',
          cwd: dir,
          command: process.execPath,
          args: [scriptPath],
          transportHandler: {
            ...transport,
            getInitTimeout: () => {
              observeInitialize();
              return transport.getInitTimeout();
            },
          },
        });

        // Keep the real child/stdio/artifact path, but order the timeout after
        // startup stderr has arrived rather than racing OS boot against 10ms.
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        try {
          const startup = backend.startSession();
          const rejected = expect(startup).rejects.toThrow(/PermissionError: \[Errno 1\]/);
          await Promise.all([stderrReceived, initializeStarted]);
          // The owner retries initialize with its normal backoff; exhaust that
          // real lifecycle on the clock boundary, not just its first deadline.
          await vi.runAllTimersAsync();
          // Process cleanup crosses real I/O; run its supervision timers on
          // the real clock.
          vi.useRealTimers();
          await rejected;
        } finally {
          vi.useRealTimers();
          envScope.restore();
          await backend.dispose().catch(() => {});
        }
      });
    });
  }, 20_000);
});
