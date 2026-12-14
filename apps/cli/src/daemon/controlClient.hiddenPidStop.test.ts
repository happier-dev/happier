import { beforeAll, describe, expect, it, vi } from 'vitest';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { resolveDaemonStateCandidatePaths } from './ownership/daemonOwnershipPaths';
import { configuration } from '@/configuration';
import { waitForProcessExit } from '@/testkit/process/spawn';
import { reserveEphemeralPort, waitForHttpReady } from '@/testkit/http/portUtils';
import { spawnSleepyDetachedProcess, spawnStoppableHttpDaemon, withConfiguredDaemonTestHome, writeDaemonStateFixture } from './testkit/fakeDaemonLifecycle.testkit';

let controlClient: typeof import('./controlClient');
let multiDaemon: typeof import('./multiDaemon');
let daemonCommand: typeof import('@/cli/commands/daemon');
beforeAll(async () => {
  [controlClient, multiDaemon, daemonCommand] = await Promise.all([import('./controlClient'), import('./multiDaemon'), import('@/cli/commands/daemon')]);
}, 300_000);

// The HTTP service and child are real. Only the caller's PID namespace is an OS boundary fixture.
describe('confirmed stop across a hidden daemon PID namespace', () => {

  it('keeps an authenticated daemon protected when its PID names an unrelated local process and Stop fails', async () => {
    await withConfiguredDaemonTestHome({ prefix: 'daemon-hidden-colliding-pid-' }, async ({ homeDir }) => {
      const port = await reserveEphemeralPort();
      const unrelated = spawnSleepyDetachedProcess();
      const daemon = spawnStoppableHttpDaemon(port, 503, { controlToken: 'owned-token' });
      try {
        expect(await waitForHttpReady(port)).toBe(true);
        const state = await writeDaemonStateFixture(homeDir, configuration.activeServerId, {
          pid: unrelated.pid, httpPort: port, controlToken: 'owned-token',
        });
        writeFileSync(configuration.daemonLockFile, String(unrelated.pid));
        await expect(controlClient.stopDaemon()).rejects.toMatchObject({
          code: 'daemon_stop_incomplete', reason: 'process_identity_unverified', pid: unrelated.pid,
        });
        expect(() => process.kill(unrelated.pid, 0)).not.toThrow();
        expect(existsSync(state)).toBe(true);
        expect(readFileSync(configuration.daemonLockFile, 'utf8')).toBe(String(unrelated.pid));
      } finally {
        await daemon.kill();
        await unrelated.kill();
      }
    });
  });

  it.each(['refused control', 'no publication'])('preserves a legacy lock for a colliding PID with %s', async (scenario) => {
    await withConfiguredDaemonTestHome({ prefix: 'daemon-ambiguous-legacy-lock-' }, async ({ homeDir }) => {
      const unrelated = spawnSleepyDetachedProcess();
      const { acquireDaemonLock, releaseDaemonLock } = await import('@/persistence');
      try {
        mkdirSync(dirname(configuration.daemonLockFile), { recursive: true });
        writeFileSync(configuration.daemonLockFile, String(unrelated.pid));
        if (scenario === 'refused control') {
          await writeDaemonStateFixture(homeDir, configuration.activeServerId, {
            pid: unrelated.pid, httpPort: await reserveEphemeralPort(), controlToken: 'owned-token',
          });
        }
        const acquired = await acquireDaemonLock(2, 1);
        if (acquired) await releaseDaemonLock(acquired);
        expect(acquired).toBeNull();
        expect(readFileSync(configuration.daemonLockFile, 'utf8')).toBe(String(unrelated.pid));
      } finally {
        await unrelated.kill();
      }
    });
  });

  it.each([200, 503])('preserves a published daemon lock for a colliding PID when /ping returns %i', async (pingStatus) => {
    await withConfiguredDaemonTestHome({ prefix: 'daemon-colliding-lock-' }, async ({ homeDir }) => {
      const port = await reserveEphemeralPort();
      const unrelated = spawnSleepyDetachedProcess();
      const daemon = spawnStoppableHttpDaemon(port, 503, { controlToken: 'owned-token', pingStatus });
      const { acquireDaemonLock, releaseDaemonLock } = await import('@/persistence');
      try {
        expect(await waitForHttpReady(port)).toBe(true);
        await writeDaemonStateFixture(homeDir, configuration.activeServerId, {
          pid: unrelated.pid, httpPort: port, controlToken: 'owned-token',
        });
        writeFileSync(configuration.daemonLockFile, String(unrelated.pid));
        const acquired = await acquireDaemonLock(2, 1);
        if (acquired) await releaseDaemonLock(acquired);
        expect(acquired).toBeNull();
        expect(readFileSync(configuration.daemonLockFile, 'utf8')).toBe(String(unrelated.pid));
      } finally {
        await daemon.kill();
        await unrelated.kill();
      }
    });
  });

  it('preserves another departed lock owner when force stop targets a different PID', async () => {
    await withConfiguredDaemonTestHome({ prefix: 'daemon-dead-other-lock-' }, async () => {
      const target = spawnSleepyDetachedProcess();
      const replacement = spawnSleepyDetachedProcess();
      expect(await target.kill()).toBe(true);
      expect(await replacement.kill()).toBe(true);
      mkdirSync(dirname(configuration.daemonLockFile), { recursive: true });
      const replacementRaw = String(replacement.pid);
      writeFileSync(configuration.daemonLockFile, replacementRaw);
      await controlClient.forceStopKnownDaemonPid(target.pid);
      expect(readFileSync(configuration.daemonLockFile, 'utf8')).toBe(replacementRaw);
    });
  });

  it.each(['single', 'all'] as const)('%s stop reclaims a dead lock without a state publication', async (mode) => {
    await withConfiguredDaemonTestHome({ prefix: 'daemon-dead-lock-' }, async () => {
      const child = spawnSleepyDetachedProcess();
      expect(await child.kill()).toBe(true);
      mkdirSync(dirname(configuration.daemonLockFile), { recursive: true });
      writeFileSync(configuration.daemonLockFile, String(child.pid));
      await expect(mode === 'single' ? controlClient.stopDaemon() : multiDaemon.stopAllDaemonsBestEffort()).resolves.toEqual({ status: 'not_running' });
      expect(existsSync(configuration.daemonLockFile)).toBe(false);
    });
  });

  it('preserves both publications when a successor replaces the lock with the same PID during Stop', async () => {
    await withConfiguredDaemonTestHome({ prefix: 'daemon-same-pid-successor-' }, async ({ homeDir }) => {
      const previous = spawnSleepyDetachedProcess();
      expect(await previous.kill()).toBe(true);
      await writeDaemonStateFixture(homeDir, configuration.activeServerId, {
        pid: previous.pid,
        httpPort: 43123,
        controlToken: 'old-token',
      });
      const lockPath = configuration.daemonLockFile;
      const successorPath = `${lockPath}.successor`;
      writeFileSync(lockPath, String(previous.pid));
      writeFileSync(successorPath, String(previous.pid));
      const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
        renameSync(successorPath, lockPath);
        throw Object.assign(new Error('control endpoint refused'), { cause: { code: 'ECONNREFUSED' } });
      });
      try {
        await expect(controlClient.stopDaemon()).resolves.toEqual({ status: 'not_running' });
        expect(readFileSync(lockPath, 'utf8')).toBe(String(previous.pid));
        expect(existsSync(configuration.daemonStateFile)).toBe(true);
      } finally {
        fetchSpy.mockRestore();
      }
    });
  });

  it.each(['state', 'lock'] as const)('preserves a replacement %s observed during a dead owner probe', async (changed) => {
    await withConfiguredDaemonTestHome({ prefix: 'daemon-dead-successor-' }, async ({ homeDir }) => {
      const child = spawnSleepyDetachedProcess();
      expect(await child.kill()).toBe(true);
      await writeDaemonStateFixture(homeDir, configuration.activeServerId, { pid: child.pid, httpPort: 43123, controlToken: 'old-token' });
      writeFileSync(configuration.daemonLockFile, String(child.pid));
      const oldState = readFileSync(configuration.daemonStateFile, 'utf8');
      const oldLock = readFileSync(configuration.daemonLockFile, 'utf8');
      const newState = JSON.stringify({ pid: process.pid, httpPort: 43124, startedAt: Date.now(), startedWithCliVersion: '0.0.0-test', controlToken: 'new-token' });
      const newLock = String(process.pid);
      // The network probe is the external boundary at which another daemon can publish.
      const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
        writeFileSync(changed === 'state' ? configuration.daemonStateFile : configuration.daemonLockFile, changed === 'state' ? newState : newLock);
        throw Object.assign(new Error('control endpoint refused'), { cause: { code: 'ECONNREFUSED' } });
      });
      try {
        await expect(controlClient.stopDaemon()).resolves.toEqual({ status: 'not_running' });
        expect(readFileSync(configuration.daemonStateFile, 'utf8')).toBe(changed === 'state' ? newState : oldState);
        expect(readFileSync(configuration.daemonLockFile, 'utf8')).toBe(changed === 'lock' ? newLock : oldLock);
      } finally {
        fetchSpy.mockRestore();
      }
    });
  });

  it.each(['state', 'lock'] as const)('reclaims a proven-dead %s sibling after a hidden owner stops', async (kind) => {
    await withConfiguredDaemonTestHome({ prefix: 'daemon-hidden-stale-sibling-' }, async ({ homeDir }) => {
      const exited = spawnSleepyDetachedProcess();
      expect(await exited.kill()).toBe(true);
      const legacyPath = resolveDaemonStateCandidatePaths({ serverDir: dirname(configuration.daemonStateFile), preferredRing: configuration.publicReleaseRing }).find(path => path !== configuration.daemonStateFile)!;
      if (kind === 'state') {
        await writeDaemonStateFixture(homeDir, configuration.activeServerId, { pid: exited.pid, httpPort: 43123 });
        renameSync(configuration.daemonStateFile, legacyPath);
      }
      writeFileSync(`${legacyPath}.lock`, String(exited.pid));
      const port = await reserveEphemeralPort();
      const child = spawnStoppableHttpDaemon(port, 200, { controlToken: 'owned-token', lockFile: configuration.daemonLockFile, stateFile: configuration.daemonStateFile });
      await writeDaemonStateFixture(homeDir, configuration.activeServerId, { pid: child.pid, httpPort: port, controlToken: 'owned-token' });
      const realKill = process.kill.bind(process);
      try {
        expect(await waitForHttpReady(port)).toBe(true);
        vi.spyOn(process, 'kill').mockImplementation((pid, signal) => {
          if (pid === child.pid) throw Object.assign(new Error('PID hidden from caller'), { code: 'ESRCH' });
          return realKill(pid, signal);
        });
        await expect(multiDaemon.stopAllDaemonsBestEffort()).resolves.toEqual({ status: 'stopped', stoppedCount: 1 });
        expect(existsSync(`${legacyPath}.lock`)).toBe(false);
        if (kind === 'state') expect(existsSync(legacyPath)).toBe(false);
      } finally {
        vi.restoreAllMocks();
        await child.kill();
      }
    });
  });

  it.each([
    ['single', false], ['single', true], ['all', false], ['all', true],
  ] as const)('%s stop reports a genuinely exited published owner absent (stale lock: %s)', async (mode, staleLock) => {
    await withConfiguredDaemonTestHome({ prefix: 'daemon-published-exited-' }, async ({ homeDir }) => {
      const port = await reserveEphemeralPort();
      const child = spawnStoppableHttpDaemon(port, 200, { controlToken: 'owned-token', ...(staleLock ? { lockFile: configuration.daemonLockFile } : {}) });
      const statePath = await writeDaemonStateFixture(homeDir, configuration.activeServerId, { pid: child.pid, httpPort: port, controlToken: 'owned-token' });
      try {
        expect(await waitForHttpReady(port)).toBe(true);
        expect(await child.kill()).toBe(true);
        await expect(mode === 'single' ? controlClient.stopDaemon() : multiDaemon.stopAllDaemonsBestEffort()).resolves.toEqual({ status: 'not_running' });
        expect(existsSync(statePath)).toBe(false);
        if (staleLock) expect(existsSync(configuration.daemonLockFile)).toBe(false);
      } finally {
        await child.kill();
      }
    });
  });
  it.each(['single', 'all'] as const)('%s stop cannot confirm hidden exit without an observed lifecycle lock', async (mode) => {
    await withConfiguredDaemonTestHome({ prefix: 'daemon-hidden-no-lock-', env: { HAPPIER_DAEMON_STOP_WAIT_FOR_DEATH_TIMEOUT_MS: '0' } }, async ({ homeDir }) => {
      const port = await reserveEphemeralPort();
      const child = spawnStoppableHttpDaemon(port, 200, { controlToken: 'owned-token' });
      await writeDaemonStateFixture(homeDir, configuration.activeServerId, { pid: child.pid, httpPort: port, controlToken: 'owned-token' });
      const realKill = process.kill.bind(process);
      try {
        expect(await waitForHttpReady(port)).toBe(true);
        vi.spyOn(process, 'kill').mockImplementation((pid, signal) => {
          if (pid === child.pid) throw Object.assign(new Error('PID hidden from caller'), { code: 'ESRCH' });
          return realKill(pid, signal);
        });
        await expect(mode === 'single' ? controlClient.stopDaemon() : multiDaemon.stopAllDaemonsBestEffort()).rejects.toMatchObject({ code: 'daemon_stop_incomplete', pid: child.pid });
      } finally {
        vi.restoreAllMocks();
        await child.kill();
      }
    });
  });

  it('keeps a successor startup lock fail-closed in the observed hidden publication scope', async () => {
    await withConfiguredDaemonTestHome({ prefix: 'daemon-hidden-successor-' }, async ({ homeDir }) => {
      const port = await reserveEphemeralPort();
      const successor = spawnSleepyDetachedProcess(['/repo/dist/index.mjs', 'daemon', 'start-sync']);
      const child = spawnStoppableHttpDaemon(port, 200, { controlToken: 'owned-token', lockFile: configuration.daemonLockFile, stateFile: configuration.daemonStateFile, successorLockPid: successor.pid });
      await writeDaemonStateFixture(homeDir, configuration.activeServerId, { pid: child.pid, httpPort: port, controlToken: 'owned-token' });
      const realKill = process.kill.bind(process);
      try {
        expect(await waitForHttpReady(port)).toBe(true);
        vi.spyOn(process, 'kill').mockImplementation((pid, signal) => {
          if (pid === child.pid || pid === successor.pid) throw Object.assign(new Error('PID hidden from caller'), { code: 'ESRCH' });
          return realKill(pid, signal);
        });
        await expect(multiDaemon.stopAllDaemonsBestEffort()).rejects.toMatchObject({ code: 'daemon_stop_incomplete', pid: successor.pid });
        expect(readFileSync(configuration.daemonLockFile, 'utf8')).toBe(String(successor.pid));
        expect(realKill(successor.pid, 0)).toBe(true);
      } finally {
        vi.restoreAllMocks();
        await child.kill();
        await successor.kill();
      }
    });
  });
  it.each(['single', 'all'] as const)('%s stop keeps unreadable authenticated liveness incomplete', async (mode) => {
    await withConfiguredDaemonTestHome({ prefix: 'daemon-hidden-ping-failure-' }, async ({ homeDir }) => {
      const port = await reserveEphemeralPort();
      const child = spawnStoppableHttpDaemon(port, 500, { controlToken: 'owned-token', pingStatus: 500, lockFile: configuration.daemonLockFile });
      const statePath = await writeDaemonStateFixture(homeDir, configuration.activeServerId, { pid: child.pid, httpPort: port, controlToken: 'owned-token' });
      const realKill = process.kill.bind(process);
      try {
        expect(await waitForHttpReady(port)).toBe(true);
        vi.spyOn(process, 'kill').mockImplementation((pid, signal) => {
          if (pid === child.pid) throw Object.assign(new Error('PID hidden from caller'), { code: 'ESRCH' });
          return realKill(pid, signal);
        });
        expect(await controlClient.inspectDaemonRunningStateAndCleanupStaleState()).toMatchObject({ status: 'starting', state: { pid: child.pid } });
        if (mode === 'single') {
          expect(await multiDaemon.readDaemonStateForServerId(configuration.activeServerId)).toMatchObject({ presence: 'unverified' });
          expect((await multiDaemon.listDaemonStatusesForAllKnownServers()).find(entry => entry.serverId === configuration.activeServerId)?.daemon).toMatchObject({ presence: 'unverified', staleStateFile: false });
        }
        if (mode === 'single') {
          const lines: string[] = [];
          const print = vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => { lines.push(args.map(String).join(' ')); });
          const exit = vi.spyOn(process, 'exit').mockImplementation((code) => { throw new Error(`exit:${code}`); });
          try {
            await expect(daemonCommand.handleDaemonCliCommand({ args: ['daemon', 'status', '--all'], rawArgv: [], terminalRuntime: null })).rejects.toThrow('exit:0');
            expect(lines.some(line => line.includes('Daemon: unverified'))).toBe(true);
          } finally {
            print.mockRestore();
            exit.mockRestore();
          }
        }
        await expect(mode === 'single' ? controlClient.stopDaemon() : multiDaemon.stopAllDaemonsBestEffort()).rejects.toMatchObject({ code: 'daemon_stop_incomplete', pid: child.pid });
        expect(existsSync(statePath)).toBe(true);
        expect(realKill(child.pid, 0)).toBe(true);
      } finally {
        vi.restoreAllMocks();
        await child.kill();
      }
    });
  });

  it.each([['single', 200], ['all', 200], ['single', 500], ['all', 500]] as const)('%s stop waits for lifecycle lock release after control closes (ping %s)', async (mode, pingStatus) => {
    await withConfiguredDaemonTestHome({ prefix: 'daemon-hidden-lock-retained-', env: { HAPPIER_DAEMON_STOP_WAIT_FOR_DEATH_TIMEOUT_MS: '250' } }, async ({ homeDir }) => {
      const port = await reserveEphemeralPort();
      const child = spawnStoppableHttpDaemon(port, 200, { controlToken: 'owned-token', lockFile: configuration.daemonLockFile, stateFile: configuration.daemonStateFile, retainLockAfterControlClose: true, pingStatus });
      await writeDaemonStateFixture(homeDir, configuration.activeServerId, { pid: child.pid, httpPort: port, controlToken: 'owned-token' });
      const realKill = process.kill.bind(process);
      try {
        expect(await waitForHttpReady(port)).toBe(true);
        vi.spyOn(process, 'kill').mockImplementation((pid, signal) => {
          if (pid === child.pid) throw Object.assign(new Error('PID hidden from caller'), { code: 'ESRCH' });
          return realKill(pid, signal);
        });
        await expect(mode === 'single' ? controlClient.stopDaemon() : multiDaemon.stopAllDaemonsBestEffort()).rejects.toMatchObject({ code: 'daemon_stop_incomplete', pid: child.pid });
        expect(existsSync(configuration.daemonLockFile)).toBe(true);
        expect(realKill(child.pid, 0)).toBe(true);
      } finally {
        vi.restoreAllMocks();
        await child.kill();
      }
    });
  });

  it.each(['single', 'all'] as const)('%s stop refuses to report absence when authenticated control refuses shutdown', async (mode) => {
    await withConfiguredDaemonTestHome({ prefix: 'daemon-hidden-refusal-' }, async ({ homeDir }) => {
      const port = await reserveEphemeralPort();
      const child = spawnStoppableHttpDaemon(port, 500, { controlToken: 'owned-token', lockFile: configuration.daemonLockFile, stateFile: configuration.daemonStateFile });
      const statePath = await writeDaemonStateFixture(homeDir, configuration.activeServerId, { pid: child.pid, httpPort: port, controlToken: 'owned-token' });
      const originalState = readFileSync(statePath, 'utf8');
      const realKill = process.kill.bind(process);
      try {
        expect(await waitForHttpReady(port)).toBe(true);
        vi.spyOn(process, 'kill').mockImplementation((pid, signal) => {
          if (pid === child.pid) throw Object.assign(new Error('PID hidden from caller'), { code: 'ESRCH' });
          return realKill(pid, signal);
        });
        if (mode === 'single') {
          expect(await multiDaemon.readDaemonStateForServerId(configuration.activeServerId)).toMatchObject({ running: true, state: { pid: child.pid } });
          expect((await multiDaemon.listDaemonStatusesForAllKnownServers()).find((entry) => entry.daemon.pid === child.pid)?.daemon.running).toBe(true);
        }
        const stop = mode === 'single' ? controlClient.stopDaemon() : multiDaemon.stopAllDaemonsBestEffort();
        await expect(stop).rejects.toMatchObject({ code: 'daemon_stop_incomplete', pid: child.pid });
        expect(readFileSync(statePath, 'utf8')).toBe(originalState);
        expect(realKill(child.pid, 0)).toBe(true);
      } finally {
        vi.restoreAllMocks();
        await child.kill();
      }
    });
  });

  it.each(['single', 'all'] as const)('%s stop verifies authenticated control ceased after accepted shutdown', async (mode) => {
    await withConfiguredDaemonTestHome({ prefix: 'daemon-hidden-accepted-' }, async ({ homeDir }) => {
      const port = await reserveEphemeralPort();
      const child = spawnStoppableHttpDaemon(port, 200, { controlToken: 'owned-token', lockFile: configuration.daemonLockFile, stateFile: configuration.daemonStateFile });
      await writeDaemonStateFixture(homeDir, configuration.activeServerId, { pid: child.pid, httpPort: port, controlToken: 'owned-token' });
      const realKill = process.kill.bind(process);
      try {
        expect(await waitForHttpReady(port)).toBe(true);
        vi.spyOn(process, 'kill').mockImplementation((pid, signal) => {
          if (pid === child.pid) throw Object.assign(new Error('PID hidden from caller'), { code: 'ESRCH' });
          return realKill(pid, signal);
        });
        const stop = mode === 'single' ? controlClient.stopDaemon() : multiDaemon.stopAllDaemonsBestEffort();
        await expect(stop).resolves.toEqual(mode === 'single' ? { status: 'stopped', method: 'graceful' } : { status: 'stopped', stoppedCount: 1 });
        vi.restoreAllMocks();
        expect(await waitForProcessExit(child.pid, { timeoutMs: 2_000 })).toBe(true);
      } finally {
        vi.restoreAllMocks();
        await child.kill();
      }
    });
  });

  it.each(['single', 'all'] as const)('%s stop fails when an accepted shutdown keeps authenticated control live', async (mode) => {
    await withConfiguredDaemonTestHome({ prefix: 'daemon-hidden-unconfirmed-', env: { HAPPIER_DAEMON_STOP_WAIT_FOR_DEATH_TIMEOUT_MS: '0' } }, async ({ homeDir }) => {
      const port = await reserveEphemeralPort();
      const child = spawnStoppableHttpDaemon(port, 200, { controlToken: 'owned-token', exitOnStop: false, lockFile: configuration.daemonLockFile });
      const statePath = await writeDaemonStateFixture(homeDir, configuration.activeServerId, { pid: child.pid, httpPort: port, controlToken: 'owned-token' });
      const realKill = process.kill.bind(process);
      try {
        expect(await waitForHttpReady(port)).toBe(true);
        vi.spyOn(process, 'kill').mockImplementation((pid, signal) => {
          if (pid === child.pid) throw Object.assign(new Error('PID hidden from caller'), { code: 'ESRCH' });
          return realKill(pid, signal);
        });
        const stop = mode === 'single' ? controlClient.stopDaemon() : multiDaemon.stopAllDaemonsBestEffort();
        await expect(stop).rejects.toMatchObject({ code: 'daemon_stop_incomplete', pid: child.pid });
        expect(existsSync(statePath)).toBe(true);
        expect(realKill(child.pid, 0)).toBe(true);
      } finally {
        vi.restoreAllMocks();
        await child.kill();
      }
    });
  });
});
