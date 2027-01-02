import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { dirname, join } from 'node:path';
import { mkdir, readFile, stat, unlink, utimes, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { readProcessInstanceFingerprintSync } from '@happier-dev/cli-common/processInstance';
import { readProcessIdentityByPid } from '@/daemon/processIdentity';
import { applyEnvValues, restoreEnvValues, snapshotEnvValues } from '@/testkit/env/envSnapshot';
import { createTempDir, removeTempDir } from '@/testkit/fs/tempDir';
import { reserveEphemeralPort, waitForHttpReady } from '@/testkit/http/portUtils';
import { spawnSleepyDetachedProcess, spawnStoppableHttpDaemon } from '@/daemon/testkit/fakeDaemonLifecycle.testkit';

async function denyCurrentProcessCommandRead(): Promise<void> {
  if (process.platform !== 'linux') {
    const custody = await import('@/subprocess/supervision/processCustody');
    const createInvoker = custody.createProcessCustodySamplingInvoker;
    // Preserve the real native identity response, withholding only command evidence.
    vi.spyOn(custody, 'createProcessCustodySamplingInvoker').mockImplementation((options) => {
      const invoke = createInvoker(options);
      return async (input) => {
        const result = await invoke(input);
        if (input.command !== 'process-census' || result.state !== 'ready') return result;
        const snapshot: unknown = JSON.parse(result.stdout);
        if (!snapshot || typeof snapshot !== 'object' || !('rows' in snapshot) || !Array.isArray(snapshot.rows)) return result;
        return { ...result, stdout: JSON.stringify({ ...snapshot, rows: snapshot.rows.map((row: unknown) => {
          if (!row || typeof row !== 'object' || !('pid' in row) || row.pid !== process.pid) return row;
          const { argv: _argv, commandLine: _commandLine, ...identity } = row as Record<string, unknown>;
          return identity;
        }) }) };
      };
    });
    return;
  }
  const procfs = await import('@/processes/census/linuxProcfs');
  const read = procfs.readLinuxProcFile;
  // Leave liveness and generation real; only the OS command-line read is denied.
  vi.spyOn(procfs, 'readLinuxProcFile').mockImplementation((path, encoding) => {
    if (path === `/proc/${process.pid}/cmdline`) {
      return Promise.reject(Object.assign(new Error('permission denied'), { code: 'EACCES' }));
    }
    return read(path, encoding);
  });
}

vi.unmock('@/daemon/doctor');

vi.unmock('@/daemon/processIdentity');

describe('acquireDaemonLock', () => {
  const envBackup = snapshotEnvValues(['HAPPIER_HOME_DIR']);
  let homeDir: string;

  beforeEach(async () => {
    homeDir = await createTempDir('happier-cli-daemon-lock-');
    applyEnvValues({ HAPPIER_HOME_DIR: homeDir });
    vi.resetModules();
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    restoreEnvValues(envBackup);
    vi.resetModules();
    await removeTempDir(homeDir);
  });

  it.each([200, 503])('preserves a published incumbent when its PID names an unrelated local process and ping returns %i', async (pingStatus) => {
    const { configuration } = await import('@/configuration');
    const { acquireDaemonLock, releaseDaemonLock, writeDaemonState } = await import('@/persistence');
    const httpPort = await reserveEphemeralPort();
    const controlToken = 'published-daemon-token';
    const unrelated = spawnSleepyDetachedProcess();
    const incumbent = spawnStoppableHttpDaemon(httpPort, 200, { controlToken, pingStatus });
    try {
      expect(await waitForHttpReady(httpPort)).toBe(true);
      await mkdir(dirname(configuration.daemonLockFile), { recursive: true });
      await writeFile(configuration.daemonLockFile, String(unrelated.pid));
      writeDaemonState({
        pid: unrelated.pid,
        httpPort,
        startedAt: Date.now(),
        startedWithCliVersion: configuration.currentCliVersion,
        controlToken,
      });

      const lock = await acquireDaemonLock(2, 1);
      try {
        expect(lock).toBeNull();
        expect(await readFile(configuration.daemonLockFile, 'utf8')).toBe(String(unrelated.pid));
      } finally {
        if (lock) await releaseDaemonLock(lock);
      }
    } finally {
      await incumbent.kill();
      await unrelated.kill();
    }
  });

  it.each(['unrelated', 'daemon-shaped'])('starts despite a live %s process born after the legacy lock was written', async (kind) => {
    const { configuration } = await import('@/configuration');
    const { acquireDaemonStartupLock } = await import('@/daemon/startup/acquireDaemonStartupLock');
    const { ensureDaemonStartupOwnership } = await import('@/daemon/startup/ensureDaemonStartupOwnership');
    const { stopDaemon } = await import('@/daemon/controlClient');
    const { readPublishedDaemonRunState } = await import('@/daemon/controlLiveness');
    const { readDaemonState, releaseDaemonLock, writeDaemonState } = await import('@/persistence');
    const httpPort = await reserveEphemeralPort();
    await mkdir(dirname(configuration.daemonLockFile), { recursive: true });
    await writeFile(configuration.daemonLockFile, '1234');
    const original = await stat(configuration.daemonLockFile);
    // Allow for a whole-second start timestamp and Linux's whole-second boot epoch.
    await delay(1_100);
    const unrelated = kind === 'unrelated'
      ? spawnSleepyDetachedProcess()
      : spawnStoppableHttpDaemon(await reserveEphemeralPort());
    try {
      // The OS assigns the PID at spawn. Substitute it while preserving the original write time.
      const writeLegacyLock = async () => {
        await writeFile(configuration.daemonLockFile, String(unrelated.pid));
        await utimes(configuration.daemonLockFile, original.atime, original.mtime);
      };
      await writeLegacyLock();
      // With no old state, startup itself has to reclaim the bare lock.
      if (kind === 'unrelated') {
        const lock = await acquireDaemonStartupLock();
        expect(lock).not.toBeNull();
        if (lock) await releaseDaemonLock(lock);
        await writeLegacyLock();
        await expect(stopDaemon()).resolves.toMatchObject({ status: 'not_running' });
        expect(existsSync(configuration.daemonLockFile)).toBe(false);
        await writeLegacyLock();
      }

      writeDaemonState({
        pid: unrelated.pid,
        httpPort,
        startedAt: Math.floor(original.mtimeMs),
        startedWithCliVersion: '0.2.30',
        controlToken: 'former-daemon-token',
      });

      const before = await readDaemonState();
      expect(before?.pid).toBe(unrelated.pid);
      await expect(readPublishedDaemonRunState(before, configuration.daemonLockFile)).resolves.toMatchObject({ running: false });
      await expect(ensureDaemonStartupOwnership({
        takeoverRequested: false, startupSource: 'background-service', runtimeId: 'legacy-lock-upgrade',
      }, (code) => { throw new Error(`Startup exited with code ${code}`); })).resolves.toEqual({ action: 'continue' });
      const lock = await acquireDaemonStartupLock();
      try {
        expect(lock).not.toBeNull();
        await expect(readDaemonState()).resolves.toBeNull();
        expect(JSON.parse(await readFile(configuration.daemonLockFile, 'utf8'))).toMatchObject({ pid: process.pid });
        expect(() => process.kill(unrelated.pid, 0)).not.toThrow();
      } finally {
        if (lock) await releaseDaemonLock(lock);
      }
    } finally {
      await unrelated.kill();
    }
  });

  it.skipIf(process.platform !== 'linux')('keeps a legacy lock when the process birth cannot be read', async () => {
    const child = spawnSleepyDetachedProcess();
    try {
      const procfs = await import('@/processes/census/linuxProcfs');
      const read = procfs.readLinuxProcFileSync;
      vi.spyOn(procfs, 'readLinuxProcFileSync').mockImplementation((path, encoding) => {
        if (path === `/proc/${child.pid}/stat`) {
          throw Object.assign(new Error('permission denied'), { code: 'EACCES' });
        }
        return read(path, encoding);
      });
      const { configuration } = await import('@/configuration');
      const { inspectDaemonLockOwner } = await import('@/persistence');
      await mkdir(dirname(configuration.daemonLockFile), { recursive: true });
      await writeFile(configuration.daemonLockFile, String(child.pid));
      const older = new Date(Date.now() - 120_000);
      await utimes(configuration.daemonLockFile, older, older);

      await expect(inspectDaemonLockOwner()).resolves.toEqual({
        status: 'starting', pid: child.pid, evidence: 'live-unclassified',
      });
      expect(await readFile(configuration.daemonLockFile, 'utf8')).toBe(String(child.pid));
    } finally {
      await child.kill();
    }
  });

  it('fails startup without disturbing a legacy lock whose owner cannot be verified', async () => {
    const { configuration } = await import('@/configuration');
    const { acquireDaemonStartupLock } = await import('@/daemon/startup/acquireDaemonStartupLock');
    const unrelated = spawnSleepyDetachedProcess();
    try {
      await mkdir(dirname(configuration.daemonLockFile), { recursive: true });
      await writeFile(configuration.daemonLockFile, String(unrelated.pid));
      await expect(acquireDaemonStartupLock()).rejects.toThrow('Unable to verify the existing daemon lock owner');
      expect(await readFile(configuration.daemonLockFile, 'utf8')).toBe(String(unrelated.pid));
      expect(() => process.kill(unrelated.pid, 0)).not.toThrow();
    } finally {
      await unrelated.kill();
    }
  });

  it('records the same Linux process generation used by the runner lock', async () => {
    const { configuration } = await import('@/configuration');
    const { acquireDaemonLock, readDaemonLockOwnerIdentity, releaseDaemonLock } = await import('@/persistence');
    const fileHandle = await acquireDaemonLock(1, 1);
    expect(fileHandle).not.toBeNull();
    try {
      const expected = readProcessInstanceFingerprintSync(process.pid, { platform: 'linux' });
      const numericWitness = (await readProcessIdentityByPid(process.pid))?.processStartTimeMs;
      expect(expected).toMatch(/^linux-proc:\d+$/u);
      expect(JSON.parse(await readFile(configuration.daemonLockFile, 'utf8'))).toMatchObject({
        t: 'happier_daemon_lock_v2',
        processStartedAtMs: numericWitness,
        processInstanceFingerprint: expected,
      });
      expect(readDaemonLockOwnerIdentity()).toMatchObject({
        processStartedAtMs: numericWitness,
        processInstanceFingerprint: expected,
      });
    } finally {
      if (fileHandle) await releaseDaemonLock(fileHandle);
    }
  });

  it('publishes the lock owner\'s process birth in every daemon state, so a recycled pid is provably not the daemon', async () => {
    const { captureProcessBirthWitness } = await import('@/daemon/processIdentity');
    const { acquireDaemonLock, readDaemonState, releaseDaemonLock, writeDaemonStateForLockOwner } = await import('@/persistence');
    const fileHandle = await acquireDaemonLock(1, 1);
    expect(fileHandle).not.toBeNull();
    try {
      const own = await captureProcessBirthWitness(process.pid);
      expect(own).not.toBeNull();
      const births = [];
      for (const httpPort of [4321, 4322]) {
        expect(writeDaemonStateForLockOwner(fileHandle!, { pid: process.pid, httpPort, startedAt: 1, startedWithCliVersion: 't' })).toBe(true);
        births.push((await readDaemonState())?.processBirth);
      }
      expect(births).toEqual([own, own]);
    } finally {
      if (fileHandle) await releaseDaemonLock(fileHandle);
    }
  });

  it('does not clear the lock file when daemon doctor import fails', async () => {
    vi.doMock('@/daemon/doctor', () => {
      throw new Error('doctor import failed');
    });

    const { configuration } = await import('@/configuration');
    await mkdir(dirname(configuration.daemonLockFile), { recursive: true });
    await writeFile(configuration.daemonLockFile, String(process.pid), 'utf8');

    const { acquireDaemonLock } = await import('@/persistence');

    await expect(acquireDaemonLock(1, 1)).rejects.toThrow();
    expect(existsSync(configuration.daemonLockFile)).toBe(true);
  }, 120_000);

  it('uses string lock flags for Bun-compatible Windows runtimes', async () => {
    vi.doMock('node:fs/promises', async () => {
      const actual = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');

      return {
        ...actual,
        open: async (...args: Parameters<typeof actual.open>) => {
          const [path, flags] = args;
          if (String(path).endsWith('.lock') && typeof flags === 'number') {
            const error = Object.assign(
              new Error(`ENOENT: no such file or directory, open '${String(path)}'`),
              { code: 'ENOENT' as const },
            );
            throw error;
          }
          return actual.open(...args);
        },
      };
    });
    vi.doMock('@/daemon/doctor', () => ({
      classifyDaemonLifecycleProcessByPid: async () => ({ kind: 'unknown' as const }),
    }));

    const { configuration } = await import('@/configuration');
    const { acquireDaemonLock, releaseDaemonLock } = await import('@/persistence');

    const fileHandle = await acquireDaemonLock(1, 1);

    expect(fileHandle).not.toBeNull();
    expect(existsSync(configuration.daemonLockFile)).toBe(true);
    if (fileHandle) await releaseDaemonLock(fileHandle);
  }, 120_000);

  it('opens Windows daemon locks with read/write access before fsync', async () => {
    const observedLockFlags: string[] = [];
    const platformSpy = vi.spyOn(process, 'platform', 'get').mockReturnValue('win32');
    vi.doMock('@/daemon/processIdentity', () => ({
      readProcessIdentityByPid: async (pid: number) => ({
        pid,
        processStartTimeMs: 1_000,
        command: 'happier daemon',
      }),
    }));
    vi.doMock('node:fs/promises', async () => {
      const actual = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');

      return {
        ...actual,
        open: async (...args: Parameters<typeof actual.open>) => {
          const [path, flags] = args;
          if (String(path).endsWith('.lock')) {
            observedLockFlags.push(String(flags));
          }
          return actual.open(...args);
        },
      };
    });
    vi.doMock('@/daemon/doctor', () => ({
      classifyDaemonLifecycleProcessByPid: async () => ({ kind: 'unknown' as const }),
    }));

    try {
      const { acquireDaemonLock, releaseDaemonLock } = await import('@/persistence');
      const fileHandle = await acquireDaemonLock(1, 1);

      expect(fileHandle).not.toBeNull();
      expect(observedLockFlags).toContain('wx+');
      if (fileHandle) await releaseDaemonLock(fileHandle);
    } finally {
      platformSpy.mockRestore();
      vi.doUnmock('@/daemon/processIdentity');
    }
  }, 120_000);

  it('does not replace a fresh live unclassified lock holder', async () => {
    await denyCurrentProcessCommandRead();

    const { configuration } = await import('@/configuration');
    await mkdir(dirname(configuration.daemonLockFile), { recursive: true });
    await writeFile(configuration.daemonLockFile, String(process.pid), 'utf8');

    const { acquireDaemonLock, readDaemonLockOwnerIdentity } = await import('@/persistence');

    await expect(acquireDaemonLock(1, 1)).resolves.toBeNull();
    expect(readDaemonLockOwnerIdentity()).toBeNull();
    expect(existsSync(configuration.daemonLockFile)).toBe(true);
  });

  it('detects PID reuse from a v2 process witness before treating a live PID as owner', async () => {
    vi.doMock('@/daemon/doctor', () => ({
      classifyDaemonLifecycleProcessByPid: async () => ({ kind: 'unknown' as const }),
    }));
    const { configuration } = await import('@/configuration');
    await mkdir(dirname(configuration.daemonLockFile), { recursive: true });
    await writeFile(configuration.daemonLockFile, JSON.stringify({
      t: 'happier_daemon_lock_v2',
      pid: process.pid,
      ownerToken: '00000000-0000-4000-8000-000000000001',
      processStartedAtMs: 1,
      createdAtMs: Date.now(),
    }));
    const { inspectDaemonLockOwner } = await import('@/persistence');
    await expect(inspectDaemonLockOwner()).resolves.toEqual({
      status: 'replaceable', pid: process.pid, reason: 'unrelated',
    });
  });

  it('keeps the bare lock a live legacy daemon writes after starting', async () => {
    const { configuration } = await import('@/configuration');
    const { acquireDaemonLock, clearReplaceableDaemonLock, inspectDaemonLockOwner } = await import('@/persistence');
    const httpPort = await reserveEphemeralPort();
    const daemon = spawnStoppableHttpDaemon(httpPort, 200, { lockFile: configuration.daemonLockFile });
    try {
      expect(await waitForHttpReady(httpPort)).toBe(true);
      await expect(inspectDaemonLockOwner()).resolves.toEqual({
        status: 'starting', pid: daemon.pid, evidence: 'live-unclassified',
      });
      // A file clock ahead of the observed birth still provides no evidence of reuse.
      const future = new Date(Date.now() + 60_000);
      await utimes(configuration.daemonLockFile, future, future);
      await clearReplaceableDaemonLock();
      await expect(acquireDaemonLock(1, 1)).resolves.toBeNull();
      expect(await readFile(configuration.daemonLockFile, 'utf8')).toBe(String(daemon.pid));
    } finally {
      await daemon.kill();
    }
  });

  it('does not replace a lock holder when PID liveness is denied with EPERM', async () => {
    vi.doMock('@/daemon/doctor', () => ({
      classifyDaemonLifecycleProcessByPid: async () => ({ kind: 'unknown' as const }),
    }));

    const { configuration } = await import('@/configuration');
    await mkdir(dirname(configuration.daemonLockFile), { recursive: true });
    await writeFile(configuration.daemonLockFile, String(process.pid), 'utf8');
    const killSpy = vi.spyOn(process, 'kill').mockImplementation(() => {
      throw Object.assign(new Error('operation not permitted'), { code: 'EPERM' });
    });

    try {
      const { acquireDaemonLock } = await import('@/persistence');
      await expect(acquireDaemonLock(1, 1)).resolves.toBeNull();
      expect(existsSync(configuration.daemonLockFile)).toBe(true);
    } finally {
      killSpy.mockRestore();
    }
  });

  it('can clear live daemon state without removing the held singleton lock', async () => {
    const { configuration } = await import('@/configuration');
    await mkdir(dirname(configuration.daemonStateFile), { recursive: true });
    await writeFile(configuration.daemonStateFile, '{}', 'utf8');
    await mkdir(dirname(configuration.daemonLockFile), { recursive: true });
    await writeFile(configuration.daemonLockFile, String(process.pid), 'utf8');

    const { clearDaemonStateForTestTeardown } = await import('@/persistence');

    await clearDaemonStateForTestTeardown({ includeLockFile: false });

    expect(existsSync(configuration.daemonStateFile)).toBe(false);
    expect(existsSync(configuration.daemonLockFile)).toBe(true);
  });

  it('default stale-state cleanup preserves a live unclassified singleton lock', async () => {
    await denyCurrentProcessCommandRead();

    const { configuration } = await import('@/configuration');
    await mkdir(dirname(configuration.daemonStateFile), { recursive: true });
    await writeFile(configuration.daemonStateFile, '{}', 'utf8');
    await mkdir(dirname(configuration.daemonLockFile), { recursive: true });
    await writeFile(configuration.daemonLockFile, String(process.pid), 'utf8');

    const { clearDaemonStateForTestTeardown } = await import('@/persistence');
    await clearDaemonStateForTestTeardown();

    expect(existsSync(configuration.daemonStateFile)).toBe(false);
    expect(existsSync(configuration.daemonLockFile)).toBe(true);
  });

  it('does not remove a successor-owned lock file when releasing an old lock handle', async () => {
    vi.doMock('@/daemon/doctor', () => ({
      classifyDaemonLifecycleProcessByPid: async () => ({ kind: 'unknown' as const }),
    }));

    const { configuration } = await import('@/configuration');
    const { acquireDaemonLock, releaseDaemonLock } = await import('@/persistence');

    const fileHandle = await acquireDaemonLock(1, 1);
    expect(fileHandle).not.toBeNull();
    await writeFile(configuration.daemonLockFile, '999999', 'utf8');

    await releaseDaemonLock(fileHandle!);

    expect(existsSync(configuration.daemonLockFile)).toBe(true);
  });

  it('does not remove a same-PID successor lock when releasing an old lock handle', async () => {
    vi.doMock('@/daemon/doctor', () => ({
      classifyDaemonLifecycleProcessByPid: async () => ({ kind: 'unknown' as const }),
    }));

    const { configuration } = await import('@/configuration');
    const { acquireDaemonLock, releaseDaemonLock } = await import('@/persistence');

    const oldHandle = await acquireDaemonLock(1, 1);
    expect(oldHandle).not.toBeNull();
    await unlink(configuration.daemonLockFile);
    const successorHandle = await acquireDaemonLock(1, 1);
    expect(successorHandle).not.toBeNull();

    await releaseDaemonLock(oldHandle!);

    expect(existsSync(configuration.daemonLockFile)).toBe(true);
    await releaseDaemonLock(successorHandle!);
  });
});
