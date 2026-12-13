import { once } from 'node:events';
import { unlinkSync, writeFileSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it, onTestFailed, onTestFinished, vi } from 'vitest';

import { configuration, reloadConfiguration } from '@/configuration';
import * as persistence from '@/persistence';
import { clearDaemonStateForTestTeardown, writeDaemonState } from '@/persistence';
import { projectPath } from '@/projectPath';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { createTempDir, removeTempDir, withTempDir } from '@/testkit/fs/tempDir';
import { spawnTestProcess } from '@/testkit/process/spawn';
import * as undiciLoader from '@/utils/loadUndici';
import { resolveCliTsxTsconfigPath } from '@/utils/spawnHappyCLI';

import { buildDaemonControlHttpHeaders, daemonPost } from './controlHttp';

let envScope = createEnvKeyScope(['HAPPIER_HOME_DIR']);
let tmpHomeDir: string | null = null;

async function createIsolatedDaemonHome(): Promise<string> {
  const dir = await createTempDir('happier-w95b7-control-http-');
  tmpHomeDir = dir;
  envScope.patch({ HAPPIER_HOME_DIR: dir });
  reloadConfiguration();
  return dir;
}

afterEach(async () => {
  vi.restoreAllMocks();
  await clearDaemonStateForTestTeardown();
  envScope.restore();
  envScope = createEnvKeyScope(['HAPPIER_HOME_DIR']);
  reloadConfiguration();
  if (tmpHomeDir) {
    await removeTempDir(tmpHomeDir);
    tmpHomeDir = null;
  }
});

describe('W95B-7 daemon control HTTP pooling and stat-keyed state cache', () => {
  it('reuses 1 Undici Agent (defaults only), 1 loopback TCP socket, and 1 disk read across 20 sequential daemonPost calls', async () => {
    await createIsolatedDaemonHome();
    let tcpConnections = 0;
    let requestCount = 0;
    const remotePorts = new Set<number>();
    const observedConnectionHeaders: Array<string | undefined> = [];
    const observedTokens: Array<string | undefined> = [];

    const server = createServer((request, response) => {
      if (request.socket.remotePort !== undefined) {
        remotePorts.add(request.socket.remotePort);
      }
      observedConnectionHeaders.push(request.headers.connection);
      observedTokens.push(request.headers['x-happier-daemon-token'] as string | undefined);
      request.resume();
      request.on('end', () => {
        requestCount += 1;
        response.statusCode = 200;
        response.setHeader('content-type', 'application/json');
        response.end(JSON.stringify({ ok: true, seq: requestCount }));
      });
    });
    server.on('connection', () => {
      tcpConnections += 1;
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Missing server address');

    writeDaemonState({
      pid: process.pid,
      httpPort: address.port,
      startedAt: Date.now(),
      startedWithCliVersion: '0.3.0',
      controlToken: 'w95b7-token-1',
    });

    const actualUndici = await undiciLoader.loadUndici();
    const agentConstructorOptions: Array<Record<string, unknown> | undefined> = [];
    class CountingAgent extends actualUndici.Agent {
      constructor(...args: ConstructorParameters<typeof actualUndici.Agent>) {
        agentConstructorOptions.push(args[0] as Record<string, unknown> | undefined);
        super(...args);
      }
    }
    vi.spyOn(undiciLoader, 'loadUndici').mockResolvedValue({
      ...actualUndici,
      Agent: CountingAgent as unknown as typeof actualUndici.Agent,
    });
    const readDaemonStateSpy = vi.spyOn(persistence, 'readDaemonState');

    try {
      const results: Array<{ ok: boolean; seq: number }> = [];
      for (let i = 0; i < 20; i += 1) {
        results.push(await daemonPost('/w95b7-burst', { index: i }));
      }

      console.info(JSON.stringify({
        metric: 'w95b7_burst_20',
        agentConstructs: agentConstructorOptions.length,
        tcpConnections,
        uniqueRemotePorts: remotePorts.size,
        readDaemonStateCalls: readDaemonStateSpy.mock.calls.length,
        connectionHeaders: [...new Set(observedConnectionHeaders)],
      }));

      expect(buildDaemonControlHttpHeaders('w95b7-token-1')).toEqual({
        'Content-Type': 'application/json',
        'x-happier-daemon-token': 'w95b7-token-1',
      });

      expect(results).toHaveLength(20);
      expect(results[0]).toEqual({ ok: true, seq: 1 });
      expect(results[19]).toEqual({ ok: true, seq: 20 });
      expect(observedTokens.every((token) => token === 'w95b7-token-1')).toBe(true);
      expect(observedConnectionHeaders.every((header) => header?.toLowerCase() !== 'close')).toBe(true);

      // Pooled Undici Agent constructed once with Undici keep-alive defaults only.
      expect(agentConstructorOptions).toHaveLength(1);
      expect(agentConstructorOptions[0]).not.toHaveProperty('keepAliveTimeout');
      expect(agentConstructorOptions[0]).not.toHaveProperty('keepAliveMaxTimeout');
      expect(agentConstructorOptions[0]).not.toHaveProperty('keepAliveTimeoutThreshold');

      // Single loopback TCP connection reused across the 20-call burst.
      expect(tcpConnections).toBe(1);
      expect(remotePorts.size).toBe(1);

      // Daemon state file parsed from disk once while stat key is unchanged.
      expect(readDaemonStateSpy).toHaveBeenCalledTimes(1);
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('observes daemon.state.json atomic replacement, in-place rewrite, and deletion immediately on the next daemonPost call', async () => {
    await createIsolatedDaemonHome();
    const serverATokens: Array<string | undefined> = [];
    const serverBTokens: Array<string | undefined> = [];

    const serverA = createServer((request, response) => {
      serverATokens.push(request.headers['x-happier-daemon-token'] as string | undefined);
      request.resume();
      request.on('end', () => {
        response.setHeader('content-type', 'application/json');
        response.end(JSON.stringify({ server: 'A' }));
      });
    });
    const serverB = createServer((request, response) => {
      serverBTokens.push(request.headers['x-happier-daemon-token'] as string | undefined);
      request.resume();
      request.on('end', () => {
        response.setHeader('content-type', 'application/json');
        response.end(JSON.stringify({ server: 'B' }));
      });
    });
    serverA.listen(0, '127.0.0.1');
    serverB.listen(0, '127.0.0.1');
    await Promise.all([once(serverA, 'listening'), once(serverB, 'listening')]);
    const addrA = serverA.address();
    const addrB = serverB.address();
    if (!addrA || typeof addrA === 'string' || !addrB || typeof addrB === 'string') {
      throw new Error('Missing server address');
    }

    const readDaemonStateSpy = vi.spyOn(persistence, 'readDaemonState');

    try {
      const stateA = {
        pid: process.pid,
        httpPort: addrA.port,
        startedAt: Date.now(),
        startedWithCliVersion: '0.3.0',
        controlToken: 'token-a',
      };
      writeDaemonState(stateA);

      await expect(daemonPost('/ping')).resolves.toEqual({ server: 'A' });
      await expect(daemonPost('/ping')).resolves.toEqual({ server: 'A' });
      expect(readDaemonStateSpy).toHaveBeenCalledTimes(1);
      expect(serverATokens).toEqual(['token-a', 'token-a']);

      // Atomic replacement (new inode, port, token) invalidates immediately.
      const stateB = {
        pid: process.pid,
        httpPort: addrB.port,
        startedAt: Date.now(),
        startedWithCliVersion: '0.3.0',
        controlToken: 'token-b',
      };
      writeDaemonState(stateB);

      await expect(daemonPost('/ping')).resolves.toEqual({ server: 'B' });
      expect(readDaemonStateSpy).toHaveBeenCalledTimes(2);
      expect(serverBTokens).toEqual(['token-b']);

      // In-place rewrite (same path/inode, changed mtime/ctime/size) invalidates immediately.
      writeFileSync(
        configuration.daemonStateFile,
        JSON.stringify({ ...stateB, controlToken: 'token-b-rotated-inplace' }, null, 2),
        'utf8',
      );
      await expect(daemonPost('/ping')).resolves.toEqual({ server: 'B' });
      expect(readDaemonStateSpy).toHaveBeenCalledTimes(3);
      expect(serverBTokens).toEqual(['token-b', 'token-b-rotated-inplace']);

      // Deletion (ENOENT) clears cache immediately rather than serving stale state.
      unlinkSync(configuration.daemonStateFile);
      await expect(daemonPost('/ping', {}, { includeFailureDiagnostics: true })).resolves.toEqual({
        error: 'No daemon running, no state file found',
        errorCode: 'daemon_unavailable',
      });
      expect(readDaemonStateSpy).toHaveBeenCalledTimes(4);
    } finally {
      serverA.closeAllConnections();
      serverB.closeAllConnections();
      await Promise.all([
        new Promise<void>((resolve) => serverA.close(() => resolve())),
        new Promise<void>((resolve) => serverB.close(() => resolve())),
      ]);
    }
  });

  it('invalidates cached daemon state immediately on HTTP 401 and on connection error even when the stat key is unchanged', async () => {
    await createIsolatedDaemonHome();
    let mode: 'ok' | 'unauthorized' | 'destroy' = 'ok';

    const server = createServer((request, response) => {
      if (mode === 'destroy') {
        request.socket.destroy();
        return;
      }
      request.resume();
      request.on('end', () => {
        if (mode === 'unauthorized') {
          response.statusCode = 401;
          response.setHeader('content-type', 'application/json');
          response.end(JSON.stringify({ success: false, error: 'Unauthorized' }));
          return;
        }
        response.statusCode = 200;
        response.setHeader('content-type', 'application/json');
        response.end(JSON.stringify({ ok: true }));
      });
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Missing server address');

    writeDaemonState({
      pid: process.pid,
      httpPort: address.port,
      startedAt: Date.now(),
      startedWithCliVersion: '0.3.0',
      controlToken: 'token-1',
    });

    const readDaemonStateSpy = vi.spyOn(persistence, 'readDaemonState');

    try {
      // Initial read + cache hit.
      await expect(daemonPost('/ping')).resolves.toEqual({ ok: true });
      await expect(daemonPost('/ping')).resolves.toEqual({ ok: true });
      expect(readDaemonStateSpy).toHaveBeenCalledTimes(1);

      // HTTP 401 must immediately invalidate cache even though daemon.state.json is untouched.
      mode = 'unauthorized';
      await expect(daemonPost('/ping', {}, { includeFailureDiagnostics: true })).resolves.toEqual({
        success: false,
        error: 'Unauthorized',
        httpStatus: 401,
      });
      expect(readDaemonStateSpy).toHaveBeenCalledTimes(1);

      mode = 'ok';
      await expect(daemonPost('/ping')).resolves.toEqual({ ok: true });
      expect(readDaemonStateSpy).toHaveBeenCalledTimes(2);
      await expect(daemonPost('/ping')).resolves.toEqual({ ok: true });
      expect(readDaemonStateSpy).toHaveBeenCalledTimes(2);

      // Connection/transport error must immediately invalidate cache even though daemon.state.json is untouched.
      mode = 'destroy';
      const transportFailure = await daemonPost('/ping', {}, { includeFailureDiagnostics: true });
      expect(transportFailure).toMatchObject({ error: expect.stringContaining('Request failed: /ping') });
      expect(readDaemonStateSpy).toHaveBeenCalledTimes(2);

      mode = 'ok';
      await expect(daemonPost('/ping')).resolves.toEqual({ ok: true });
      expect(readDaemonStateSpy).toHaveBeenCalledTimes(3);
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('allows a short-lived CLI process to exit promptly with an idle pooled keep-alive socket', async () => {
    const cliRoot = projectPath();
    const repoRoot = join(cliRoot, '..', '..');
    const controlHttpUrl = pathToFileURL(join(cliRoot, 'src', 'daemon', 'controlHttp.ts')).href;
    const persistenceUrl = pathToFileURL(join(cliRoot, 'src', 'persistence.ts')).href;

    let serverConnections = 0;
    const server = createServer((request, response) => {
      request.resume();
      request.on('end', () => {
        response.statusCode = 200;
        response.setHeader('content-type', 'application/json');
        response.end(JSON.stringify({ ok: true }));
      });
    });
    // Keep server-side idle sockets open for 30s so only client-side unref/exit hygiene allows prompt exit.
    server.keepAliveTimeout = 30_000;
    server.on('connection', () => {
      serverConnections += 1;
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Missing server address');

    try {
      await withTempDir('happier-w95b7-clean-exit-', async (tempDir) => {
        const childHomeDir = join(tempDir, 'home');
        const probe = join(tempDir, 'clean-exit-probe.mjs');
        await writeFile(probe, [
          `import assert from 'node:assert/strict';`,
          `import { writeDaemonState } from ${JSON.stringify(persistenceUrl)};`,
          `import { daemonPost } from ${JSON.stringify(controlHttpUrl)};`,
          `writeDaemonState({ pid: process.pid, httpPort: ${address.port}, startedAt: Date.now(), startedWithCliVersion: '0.3.0', controlToken: 'clean-exit-token' });`,
          `for (let i = 0; i < 5; i += 1) {`,
          `  const res = await daemonPost('/clean-exit-ping', { i });`,
          `  assert.deepEqual(res, { ok: true });`,
          `}`,
          `process.stdout.write('CHILD_DONE:' + Date.now() + '\\n');`,
          `// Deliberately do NOT close dispatcher or call process.exit(): idle keep-alive socket must not hold event loop.`,
        ].join('\n'), 'utf8');

        const child = spawnTestProcess(
          process.execPath,
          ['--import', pathToFileURL(join(repoRoot, 'packages', 'cli-common', 'registerSourceRuntime.mjs')).href, probe],
          {
            cwd: cliRoot,
            env: {
              ...process.env,
              HAPPIER_HOME_DIR: childHomeDir,
              TSX_TSCONFIG_PATH: resolveCliTsxTsconfigPath(),
            },
            stdio: ['ignore', 'pipe', 'pipe'],
          },
        );

        const closed = once(child, 'close');
        const diagnostics: string[] = [];
        let childDoneAtMs: number | null = null;
        child.stdout?.on('data', (chunk) => {
          const text = String(chunk);
          diagnostics.push(text);
          const match = /CHILD_DONE:(\d+)/.exec(text);
          if (match) childDoneAtMs = Number(match[1]);
        });
        child.stderr?.on('data', (chunk) => diagnostics.push(String(chunk)));
        onTestFailed(() => console.error(diagnostics.join('')));
        onTestFinished(async () => {
          if (child.exitCode === null && child.signalCode === null) {
            child.kill();
            await closed;
          }
        });

        const [exitCode] = await closed;
        const exitAfterDoneMs = childDoneAtMs === null ? Number.POSITIVE_INFINITY : Date.now() - childDoneAtMs;
        console.info(JSON.stringify({
          metric: 'w95b7_clean_exit',
          exitCode,
          exitAfterDoneMs,
          serverConnections,
        }));

        expect(exitCode, diagnostics.join('')).toBe(0);
        expect(childDoneAtMs).not.toBeNull();
        // Must exit promptly (far below Undici's 4_000ms default keepAliveTimeout and server's 60_000ms keepAliveTimeout).
        expect(exitAfterDoneMs).toBeLessThan(2_000);
        expect(serverConnections).toBe(1);
      });
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
