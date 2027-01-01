import { once } from 'node:events';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { expect, it, vi } from 'vitest';

import { configuration } from '@/configuration';
import { inspectDaemonRunningStateAndCleanupStaleState } from '@/daemon/controlClientCore';
import { resolveDaemonStartupSourceFromEnv } from '@/daemon/ownership/daemonOwnershipMetadata';
import { withConfiguredDaemonTestHome } from '@/daemon/testkit/fakeDaemonLifecycle.testkit';
import type { ProcessCensusRow } from '@/processes/census/processCensus';
import { projectPath } from '@/projectPath';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { captureStdoutJsonOutput } from '@/testkit/logger/captureOutput';
import { spawnInlineNodeTestProcess } from '@/testkit/process/spawn';
import { handleDaemonCliCommand } from './daemon';

const boundary = vi.hoisted(() => ({
  census: vi.fn(),
  launch: vi.fn<typeof import('@/daemon/runtime/spawnDetachedDaemonStartSync').spawnDetachedDaemonStartSync>(),
  boot: vi.fn<typeof import('@/daemon/startDaemon').startDaemon>(),
}));

// Supply only the test's processes to the OS inventory. Real PID probes still address the child.
vi.mock('@/processes/census/processCensus', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/processes/census/processCensus')>(),
  readProcessCensus: boundary.census,
}));
vi.mock('@/daemon/runtime/spawnDetachedDaemonStartSync', () => ({ spawnDetachedDaemonStartSync: boundary.launch }));
vi.mock('@/daemon/startDaemon', () => ({ startDaemon: boundary.boot }));

class CliExit extends Error {
  constructor(readonly code: number) {
    super(`CLI exited with ${code}`);
  }
}

async function runDaemonCommand(...args: string[]): Promise<number> {
  try {
    await handleDaemonCliCommand({ args: ['daemon', ...args], rawArgv: args, terminalRuntime: null });
  } catch (error) {
    if (error instanceof CliExit) return error.code;
    throw error;
  }
  throw new Error('Expected the daemon command to exit');
}

async function startControlFixture(startupSource: 'manual' | 'background-service' | 'self-restart', holdExit: boolean) {
  const { daemonLockFile, daemonStateFile } = configuration;
  const controlToken = `test-${startupSource}`;
  const child = spawnInlineNodeTestProcess(`
    const { createServer } = require('node:http');
    const { unlinkSync } = require('node:fs');
    const server = createServer((req, res) => {
      if (req.headers['x-happier-daemon-token'] !== ${JSON.stringify(controlToken)}) {
        res.writeHead(401).end();
      } else if (req.url === '/ping') {
        res.end(JSON.stringify({ status: 'ok' }));
      } else if (req.url === '/stop') {
        let body = '';
        req.on('data', (chunk) => { body += chunk; });
        req.on('end', () => {
          res.end(JSON.stringify({ status: 'stopping' }), () => {
            server.close(() => {
              unlinkSync(${JSON.stringify(daemonStateFile)});
              unlinkSync(${JSON.stringify(daemonLockFile)});
              process.send({ request: JSON.parse(body) });
              if (!${holdExit}) process.exit(0);
            });
          });
        });
      } else {
        res.writeHead(404).end();
      }
    });
    server.listen(0, '127.0.0.1', () => process.send(server.address().port));
    process.on('message', () => process.exit(0));
  `, { stdio: ['ignore', 'ignore', 'inherit', 'ipc'] });
  const exited = once(child, 'exit');
  const pid = child.pid!;
  try {
    const [httpPort] = await once(child, 'message');
    await mkdir(dirname(daemonStateFile), { recursive: true });
    await writeFile(daemonLockFile, String(pid));
    await writeFile(daemonStateFile, JSON.stringify({
      pid, httpPort, controlToken, startupSource, startedAt: Date.now(), startedWithCliVersion: startupSource === 'self-restart' ? configuration.currentCliVersion : '0.2.29',
    }));
    return { child, pid, exited };
  } catch (error) {
    child.kill();
    await exited;
    throw error;
  }
}

it.each(['restart', 'start-sync', 'foreign-owner'] as const)('handles the %s ownership handoff', async (scenario) => {
  await withConfiguredDaemonTestHome({ prefix: 'daemon-restart-exit-', env: {
    HAPPIER_SERVER_URL: 'http://127.0.0.1:1',
    HAPPIER_DAEMON_PROCESS_INVENTORY_FALLBACK: '1',
    HAPPIER_DAEMON_STARTUP_SOURCE: undefined,
    HAPPIER_DAEMON_SERVICE_TARGET_MODE: undefined,
    HAPPIER_DAEMON_TAKEOVER: undefined,
    HAPPIER_DAEMON_STOP_WAIT_FOR_DEATH_TIMEOUT_MS: undefined,
    HAPPIER_DAEMON_RESTART_STABILITY_TIMEOUT_MS: '1',
  } }, async ({ homeDir }) => {
    const predecessor = await startControlFixture(scenario === 'foreign-owner' ? 'background-service' : 'manual', scenario === 'restart');
    let successor: Awaited<ReturnType<typeof startControlFixture>> | undefined;
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation((code) => { throw new CliExit(Number(code)); });
    const output = captureStdoutJsonOutput();
    const env = createEnvKeyScope(['HAPPIER_DAEMON_STARTUP_SOURCE', 'HAPPIER_DAEMON_TAKEOVER']);

    boundary.census.mockImplementation(async () => ({
      status: 'ok', capturedAtMs: Date.now(), logicalCpus: 1,
      rows: predecessor.child.exitCode === null && predecessor.child.signalCode === null ? [{
        pid: predecessor.pid, ppid: process.pid, name: 'node', start: { startTimeMs: 1 },
        argv: [process.execPath, join(projectPath(), 'src', 'index.ts'), 'daemon', 'start-sync'],
        principal: { kind: 'uid', value: '1000' }, memory: null, cpuTimeUs: null,
        ownershipEnvironment: {
          HAPPIER_HOME_DIR: homeDir,
          HAPPIER_ACTIVE_SERVER_ID: configuration.activeServerId, HAPPIER_SERVER_URL: configuration.serverUrl,
        },
      } satisfies ProcessCensusRow] : [],
    }));
    // Keep CLI startup admission and its stop request real. Stand in for a connected Home at boot.
    boundary.boot.mockImplementation(async (options) => {
      const { ensureDaemonStartupOwnership } = await import('@/daemon/startup/ensureDaemonStartupOwnership');
      await ensureDaemonStartupOwnership({
        takeoverRequested: options?.takeover === true,
        startupSource: resolveDaemonStartupSourceFromEnv(),
        runtimeId: 'test-replacement',
      });
      successor = await startControlFixture('self-restart', false);
    });
    boundary.launch.mockImplementation(async (options) => {
      env.patch({
        HAPPIER_DAEMON_STARTUP_SOURCE: options?.env?.HAPPIER_DAEMON_STARTUP_SOURCE ?? options?.startupSource,
        HAPPIER_DAEMON_TAKEOVER: options?.env?.HAPPIER_DAEMON_TAKEOVER,
      });
      const code = await runDaemonCommand('start-sync');
      if (code === 0 && successor) {
        return Object.assign(successor.child, { detachedDaemonPid: successor.pid });
      }
      const rejected = spawnInlineNodeTestProcess(`process.exit(${code})`);
      await once(rejected, 'exit');
      return Object.assign(rejected, { detachedDaemonPid: rejected.pid });
    });

    try {
      if (scenario === 'foreign-owner') {
        expect(await runDaemonCommand('restart', '--json', '--takeover')).toBe(1);
        expect(output.json()).toMatchObject({ ok: false, error: 'owner_conflict' });
        expect(await inspectDaemonRunningStateAndCleanupStaleState()).toMatchObject({
          status: 'running', state: { pid: predecessor.pid },
        });
        return;
      }

      if (scenario === 'start-sync') {
        env.patch({ HAPPIER_DAEMON_STARTUP_SOURCE: 'background-service', HAPPIER_DAEMON_TAKEOVER: '1' });
        expect(await runDaemonCommand('start-sync')).toBe(0);
      } else {
        const releaseAbort = new AbortController();
        const released = once(predecessor.child, 'message', { signal: releaseAbort.signal });
        const restart = runDaemonCommand('restart', '--json');
        // Keep the retired PID visible across several stop observations after the child closes control and unpublishes.
        const leave = released.then(async ([message]) => {
          expect(message).toEqual({ request: {} });
          await delay(400);
          predecessor.child.send('exit');
          await predecessor.exited;
        });
        try {
          await Promise.all([leave, restart.then((code) => {
            expect(output.json()).toMatchObject({ ok: true, status: 'restarted' });
            expect(code).toBe(0);
          })]);
        } finally {
          releaseAbort.abort();
        }
      }
      expect(await inspectDaemonRunningStateAndCleanupStaleState()).toMatchObject({
        status: 'running', state: { pid: successor?.pid },
      });
    } finally {
      env.restore();
      output.restore();
      exitSpy.mockRestore();
      for (const fixture of [successor, predecessor]) {
        if (fixture?.child.exitCode === null && fixture.child.signalCode === null) fixture.child.kill();
        await fixture?.exited;
      }
    }
  });
}, 30_000);
