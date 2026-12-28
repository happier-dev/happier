import { spawn, spawnSync } from 'node:child_process';
import { EventEmitter, on, once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it, onTestFinished } from 'vitest';

import { acquireSessionRunnerLock, releaseSessionRunnerLock, sessionRunnerLockPathForSessionId } from './sessionRunnerLock';

function startClaim(happyHomeDir: string, lockPath: string, pauseAt?: 'publication' | 'stale-removal') {
  const child = spawn(process.execPath, [
    '--conditions=happier-source',
    '--import', fileURLToPath(new URL('../../../../packages/cli-common/registerSourceRuntime.mjs', import.meta.url)),
    '-e', `
      const fs = require('node:fs/promises');
      const { once } = require('node:events');
      const [module, happyHomeDir, lockPath, pauseAt] = process.argv.slice(1);
      async function pause() {
        const resume = once(process, 'message');
        process.send('paused');
        await resume;
      }
      if (pauseAt === 'publication') {
        const { link, open, writeFile } = fs;
        fs.writeFile = async (path, data, options) => {
          if (path !== lockPath) return writeFile(path, data, options);
          const file = await open(path, options.flag);
          try {
            await pause();
            await file.writeFile(data, options);
          } finally {
            await file.close();
          }
        };
        fs.link = async (from, to) => {
          if (to === lockPath) await pause();
          return link(from, to);
        };
        require('node:module').syncBuiltinESMExports();
      }
      (async () => {
        const { acquireSessionRunnerLock } = await import(module);
        const result = await acquireSessionRunnerLock({
          happyHomeDir, sessionId: 'concurrent',
          ...(pauseAt === 'stale-removal' ? {
            readProcessRunState: async pid => {
              const { readProcessRunState } = await import(new URL('./processRunState.ts', module));
              const state = await readProcessRunState(pid);
              await pause();
              return state;
            }
          } : {}),
        });
        const finish = once(process, 'message');
        process.send(result.ok ? { ok: true, pid: result.pid } : result);
        await finish;
        if (result.ok) await result.release();
        process.disconnect();
      })().catch(error => { console.error(error); process.exitCode = 1; process.disconnect(); });
    `,
    new URL('./sessionRunnerLock.ts', import.meta.url).href, happyHomeDir, lockPath, pauseAt ?? '',
  ], { stdio: ['ignore', 'inherit', 'inherit', 'ipc'] });
  const messages = on(child, 'message');
  const exited = once(child, 'exit');
  return {
    pid: child.pid,
    read: () => Promise.race([
      messages.next().then(result => result.value?.[0]),
      exited.then(([code]) => { throw new Error(`Session runner ended before sending a result (${code})`); }),
    ]),
    resume: () => child.send('resume'),
    async stop() {
      if (child.exitCode === null && child.signalCode === null) child.kill();
      await exited;
      await messages.return?.();
    },
  };
}

describe('sessionRunnerLock', () => {
  it.each(['publication', 'stale-removal'] as const)(
    'leaves one live owner across concurrent claims during %s',
    async (pauseAt) => {
      const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-session-claims-'));
      onTestFinished(() => rm(happyHomeDir, { recursive: true, force: true }));
      const lockPath = sessionRunnerLockPathForSessionId({ happyHomeDir, sessionId: 'concurrent' })!;
      if (pauseAt === 'stale-removal') {
        const exitedOwner = spawnSync(process.execPath, ['-e', '']);
        expect(exitedOwner.status).toBe(0);
        await mkdir(dirname(lockPath), { recursive: true });
        await writeFile(lockPath, JSON.stringify({
          sessionId: 'concurrent', pid: exitedOwner.pid, acquiredAtMs: 1,
        }));
      }
      const first = startClaim(happyHomeDir, lockPath, pauseAt);
      onTestFinished(() => first.stop());
      expect(await first.read()).toBe('paused');

      const second = startClaim(happyHomeDir, lockPath);
      onTestFinished(() => second.stop());
      expect(await second.read()).toEqual({ ok: true, pid: second.pid });

      first.resume();
      expect(await first.read()).toEqual({ ok: false, reason: 'already_running', heldByPid: second.pid });
      expect(JSON.parse(await readFile(lockPath, 'utf8'))).toMatchObject({
        sessionId: 'concurrent', pid: second.pid,
      });
    },
    20_000,
  );

  it('persists command identity from the same canonical OS sample as its start witness', async () => {
    const { hashProcessCommand } = await import('./sessionRegistry');
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-session-runner-sample-'));
    const res = await acquireSessionRunnerLock({ happyHomeDir, sessionId: 'canonical-os-sample', pid: 54321,
      readProcessIdentityByPid: async () => ({ pid: 54321, processStartTimeMs: 1000, command: 'observed runner command' }) });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    try {
      const raw = await readFile(sessionRunnerLockPathForSessionId({ happyHomeDir, sessionId: 'canonical-os-sample' })!, 'utf8');
      expect(JSON.parse(raw)).toMatchObject({ processStartTimeMs: 1000, processCommandHash: hashProcessCommand('observed runner command') });
    } finally {
      await res.release();
    }
  });
  it('acquires and releases a new lock', async () => {
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-session-runner-lock-'));

    const res = await acquireSessionRunnerLock({
      happyHomeDir,
      sessionId: 'sess_1',
      pid: 123,
      nowMs: 10_000,
      getCurrentProcessCommandHash: async () => 'a'.repeat(64),
      readProcessRunState: async () => 'servable',
    });

    expect(res.ok).toBe(true);
    if (!res.ok) return;

    const lockPath = sessionRunnerLockPathForSessionId({ happyHomeDir, sessionId: 'sess_1' });
    expect(lockPath).not.toBeNull();
    if (!lockPath) return;

    const raw = await readFile(lockPath, 'utf8');
    const parsed = JSON.parse(raw);
    expect(parsed).toEqual(
      expect.objectContaining({
        sessionId: 'sess_1',
        pid: 123,
        acquiredAtMs: 10_000,
        processCommandHash: 'a'.repeat(64),
      }),
    );

    await res.release();
    await expect(readFile(lockPath, 'utf8')).rejects.toThrow();
  });

  it('releases its owned lock synchronously when the runner process exits', async () => {
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-session-runner-lock-'));
    const processExitEmitter = new EventEmitter();
    const res = await acquireSessionRunnerLock({
      happyHomeDir,
      sessionId: 'sess_process_exit',
      pid: process.pid,
      nowMs: 10_001,
      processExitEmitter,
      getCurrentProcessCommandHash: async () => 'a'.repeat(64),
      readProcessRunState: async () => 'servable',
    });

    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const lockPath = sessionRunnerLockPathForSessionId({ happyHomeDir, sessionId: 'sess_process_exit' });
    expect(lockPath).not.toBeNull();
    if (!lockPath) return;

    try {
      processExitEmitter.emit('exit', 0);
      await expect(readFile(lockPath, 'utf8')).rejects.toThrow();
    } finally {
      await res.release();
    }
  });

  it('uses a hashed lock filename when sessionId is too long', async () => {
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-session-runner-lock-'));

    const old = process.env.HAPPIER_SESSION_RUNNER_LOCK_MAX_BASENAME_CHARS;
    process.env.HAPPIER_SESSION_RUNNER_LOCK_MAX_BASENAME_CHARS = '10';
    try {
      const sessionId = 'sess_' + 'a'.repeat(100);
      const lockPath = sessionRunnerLockPathForSessionId({ happyHomeDir, sessionId });
      expect(lockPath).not.toBeNull();
      if (!lockPath) return;
      expect(basename(lockPath)).toMatch(/^sha-[a-f0-9]{64}\.json$/);
    } finally {
      if (old === undefined) {
        delete process.env.HAPPIER_SESSION_RUNNER_LOCK_MAX_BASENAME_CHARS;
      } else {
        process.env.HAPPIER_SESSION_RUNNER_LOCK_MAX_BASENAME_CHARS = old;
      }
    }
  });

  it('acquires and releases an existing long Session lock path', async () => {
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-session-runner-lock-'));
    onTestFinished(() => rm(happyHomeDir, { recursive: true, force: true }));
    const previousLimit = process.env.HAPPIER_SESSION_RUNNER_LOCK_MAX_BASENAME_CHARS;
    process.env.HAPPIER_SESSION_RUNNER_LOCK_MAX_BASENAME_CHARS = '240';
    try {
      const sessionId = 'a'.repeat(240);
      const lockPath = sessionRunnerLockPathForSessionId({ happyHomeDir, sessionId })!;
      expect(basename(lockPath)).toBe(sessionId + '.json');
      const exitedOwner = spawnSync(process.execPath, ['-e', '']);
      expect(exitedOwner.status).toBe(0);
      await mkdir(dirname(lockPath), { recursive: true });
      await writeFile(lockPath, JSON.stringify({
        sessionId, pid: exitedOwner.pid, acquiredAtMs: 1,
      }));

      const acquired = await acquireSessionRunnerLock({ happyHomeDir, sessionId });
      expect(acquired.ok).toBe(true);
      if (!acquired.ok) return;
      expect(JSON.parse(await readFile(lockPath, 'utf8'))).toMatchObject({
        sessionId, pid: process.pid,
      });
      await acquired.release();
      await expect(readFile(lockPath, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
    } finally {
      if (previousLimit === undefined) delete process.env.HAPPIER_SESSION_RUNNER_LOCK_MAX_BASENAME_CHARS;
      else process.env.HAPPIER_SESSION_RUNNER_LOCK_MAX_BASENAME_CHARS = previousLimit;
    }
  });

  it('denies acquisition when a live safe pid holds the lock', async () => {
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-session-runner-lock-'));
    const lockPath = sessionRunnerLockPathForSessionId({ happyHomeDir, sessionId: 'sess_2' });
    expect(lockPath).not.toBeNull();
    if (!lockPath) return;

    await mkdir(dirname(lockPath), { recursive: true });
    await writeFile(
      lockPath,
      JSON.stringify({ sessionId: 'sess_2', pid: 999, acquiredAtMs: 1, processCommandHash: 'a'.repeat(64) }, null, 2),
      'utf8',
    );

    const res = await acquireSessionRunnerLock({
      happyHomeDir,
      sessionId: 'sess_2',
      pid: 123,
      nowMs: 10_000,
      getCurrentProcessCommandHash: async (pid) => (pid === 999 ? 'a'.repeat(64) : 'b'.repeat(64)),
      readProcessRunState: async () => 'servable',
    });

    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.reason).toBe('already_running');
    if (res.reason !== 'already_running') {
      throw new Error(`Expected already_running, got ${res.reason}`);
    }
    expect(res.heldByPid).toBe(999);

    // Lock file should remain.
    const raw = await readFile(lockPath, 'utf8');
    expect(JSON.parse(raw).pid).toBe(999);
  });

  it('breaks a stale lock when pid is not alive', async () => {
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-session-runner-lock-'));
    const lockPath = sessionRunnerLockPathForSessionId({ happyHomeDir, sessionId: 'sess_3' });
    expect(lockPath).not.toBeNull();
    if (!lockPath) return;

    await mkdir(dirname(lockPath), { recursive: true });
    await writeFile(
      lockPath,
      JSON.stringify({ sessionId: 'sess_3', pid: 999, acquiredAtMs: 1, processCommandHash: 'a'.repeat(64) }, null, 2),
      'utf8',
    );

    const res = await acquireSessionRunnerLock({
      happyHomeDir,
      sessionId: 'sess_3',
      pid: 123,
      nowMs: 10_000,
      getCurrentProcessCommandHash: async () => 'b'.repeat(64),
      readProcessRunState: async () => 'dead',
    });

    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const raw = await readFile(lockPath, 'utf8');
    expect(JSON.parse(raw).pid).toBe(123);
  });

  it('does not treat command drift as PID reuse for a legacy live lock', async () => {
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-session-runner-lock-'));
    const lockPath = sessionRunnerLockPathForSessionId({ happyHomeDir, sessionId: 'sess_5' });
    expect(lockPath).not.toBeNull();
    if (!lockPath) return;

    await mkdir(dirname(lockPath), { recursive: true });
    await writeFile(
      lockPath,
      JSON.stringify({ sessionId: 'sess_5', pid: 999, acquiredAtMs: 1, processCommandHash: 'a'.repeat(64) }, null, 2),
      'utf8',
    );

    const res = await acquireSessionRunnerLock({
      happyHomeDir,
      sessionId: 'sess_5',
      pid: 123,
      nowMs: 10_000,
      getCurrentProcessCommandHash: async (pid) => (pid === 999 ? 'c'.repeat(64) : 'b'.repeat(64)),
      readProcessRunState: async () => 'servable',
    });

    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.reason).toBe('already_running');
    const raw = await readFile(lockPath, 'utf8');
    expect(JSON.parse(raw).pid).toBe(999);
  });

  it('breaks a live stale lock only when process generation proves PID reuse', async () => {
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-session-runner-lock-'));
    const lockPath = sessionRunnerLockPathForSessionId({ happyHomeDir, sessionId: 'sess_generation' });
    expect(lockPath).not.toBeNull();
    if (!lockPath) return;
    await mkdir(dirname(lockPath), { recursive: true });
    await writeFile(lockPath, JSON.stringify({
      sessionId: 'sess_generation', pid: 999, acquiredAtMs: 1,
      processCommandHash: 'a'.repeat(64), processStartTimeMs: 1_000,
    }, null, 2), 'utf8');

    const res = await acquireSessionRunnerLock({
      happyHomeDir, sessionId: 'sess_generation', pid: 123, nowMs: 10_000,
      getCurrentProcessCommandHash: async () => 'b'.repeat(64),
      readProcessRunState: async () => 'servable',
      readProcessIdentityByPid: async (pid) => ({ pid, processStartTimeMs: pid === 999 ? 2_000 : 3_000, command: 'changed' }),
    });

    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(JSON.parse(await readFile(lockPath, 'utf8')).pid).toBe(123);
  });

  it('breaks a predecessor lock when its process fingerprint proves PID reuse', async () => {
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-session-runner-lock-'));
    const lockPath = sessionRunnerLockPathForSessionId({ happyHomeDir, sessionId: 'sess_predecessor_generation' });
    expect(lockPath).not.toBeNull();
    if (!lockPath) return;
    await mkdir(dirname(lockPath), { recursive: true });
    await writeFile(lockPath, JSON.stringify({
      sessionId: 'sess_predecessor_generation',
      pid: 999,
      acquiredAtMs: 1,
      processCommandHash: 'a'.repeat(64),
      processInstanceFingerprint: 'darwin-ps:old',
    }, null, 2), 'utf8');

    const res = await acquireSessionRunnerLock({
      happyHomeDir,
      sessionId: 'sess_predecessor_generation',
      pid: 123,
      nowMs: 10_000,
      getCurrentProcessCommandHash: async () => 'b'.repeat(64),
      readProcessRunState: async () => 'servable',
      readProcessInstanceFingerprint: (_pid, expectedFingerprint) =>
        expectedFingerprint === 'darwin-ps:old' ? 'darwin-ps:new' : null,
    });

    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(JSON.parse(await readFile(lockPath, 'utf8')).pid).toBe(123);
  });

  it('does not break a lock held by a live pid when command hash cannot be inspected', async () => {
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-session-runner-lock-'));
    const lockPath = sessionRunnerLockPathForSessionId({ happyHomeDir, sessionId: 'sess_6' });
    expect(lockPath).not.toBeNull();
    if (!lockPath) return;

    await mkdir(dirname(lockPath), { recursive: true });
    await writeFile(
      lockPath,
      JSON.stringify({ sessionId: 'sess_6', pid: 999, acquiredAtMs: 1, processCommandHash: 'a'.repeat(64) }, null, 2),
      'utf8',
    );

    const res = await acquireSessionRunnerLock({
      happyHomeDir,
      sessionId: 'sess_6',
      pid: 123,
      nowMs: 10_000,
      getCurrentProcessCommandHash: async (pid) => (pid === 999 ? null : 'b'.repeat(64)),
      readProcessRunState: async () => 'servable',
    });

    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.reason).toBe('already_running');

    const raw = await readFile(lockPath, 'utf8');
    expect(JSON.parse(raw).pid).toBe(999);
  });

  it('denies acquisition when a live pid holds a lock file with a mismatched sessionId payload', async () => {
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-session-runner-lock-'));
    const lockPath = sessionRunnerLockPathForSessionId({ happyHomeDir, sessionId: 'sess_7' });
    expect(lockPath).not.toBeNull();
    if (!lockPath) return;

    await mkdir(dirname(lockPath), { recursive: true });
    await writeFile(lockPath, JSON.stringify({ sessionId: 'other', pid: 999, acquiredAtMs: 1 }, null, 2), 'utf8');

    const res = await acquireSessionRunnerLock({
      happyHomeDir,
      sessionId: 'sess_7',
      pid: 123,
      nowMs: 10_000,
      getCurrentProcessCommandHash: async () => 'b'.repeat(64),
      readProcessRunState: async () => 'servable',
    });

    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.reason).toBe('already_running');
    if (res.reason !== 'already_running') {
      throw new Error(`Expected already_running, got ${res.reason}`);
    }
    expect(res.heldByPid).toBe(999);

    const raw = await readFile(lockPath, 'utf8');
    expect(JSON.parse(raw).pid).toBe(999);
  });

  it('does not delete a lock on release if another pid owns it', async () => {
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-session-runner-lock-'));
    const lockPath = sessionRunnerLockPathForSessionId({ happyHomeDir, sessionId: 'sess_4' });
    expect(lockPath).not.toBeNull();
    if (!lockPath) return;

    await mkdir(dirname(lockPath), { recursive: true });
    await writeFile(lockPath, JSON.stringify({ sessionId: 'sess_4', pid: 999, acquiredAtMs: 1 }, null, 2), 'utf8');

    const released = await releaseSessionRunnerLock({
      happyHomeDir,
      sessionId: 'sess_4',
      pid: 123,
      acquiredAtMs: 10_000,
    });
    expect(released.ok).toBe(false);
    if (released.ok) return;
    expect(released.reason).toBe('not_owner');
  });

  it('breaks a lock held by a STOPPED pid with a matching process generation despite command drift', async () => {
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-session-runner-lock-'));
    const lockPath = sessionRunnerLockPathForSessionId({ happyHomeDir, sessionId: 'sess_8' });
    expect(lockPath).not.toBeNull();
    if (!lockPath) return;

    await mkdir(dirname(lockPath), { recursive: true });
    await writeFile(
      lockPath,
      JSON.stringify({ sessionId: 'sess_8', pid: 999, acquiredAtMs: 1, processCommandHash: 'a'.repeat(64), processStartTimeMs: 1_000 }, null, 2),
      'utf8',
    );

    const killedPids: number[] = [];
    const res = await acquireSessionRunnerLock({
      happyHomeDir,
      sessionId: 'sess_8',
      pid: 123,
      nowMs: 10_000,
      getCurrentProcessCommandHash: async (pid) => (pid === 999 ? 'a'.repeat(64) : 'b'.repeat(64)),
      readProcessIdentityByPid: async (pid) => ({ pid, processStartTimeMs: pid === 999 ? 1_000 : 2_000, command: 'drifted' }),
      readProcessRunState: async (pid) => (pid === 999 ? 'stopped' : 'servable'),
      killWedgedPid: (pid) => {
        killedPids.push(pid);
      },
    });

    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(killedPids).toEqual([999]);
    const raw = await readFile(lockPath, 'utf8');
    expect(JSON.parse(raw).pid).toBe(123);
  });

  it('does NOT break a lock held by a STOPPED pid when the command hash cannot prove identity', async () => {
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-session-runner-lock-'));
    const lockPath = sessionRunnerLockPathForSessionId({ happyHomeDir, sessionId: 'sess_9' });
    expect(lockPath).not.toBeNull();
    if (!lockPath) return;

    await mkdir(dirname(lockPath), { recursive: true });
    await writeFile(
      lockPath,
      JSON.stringify({ sessionId: 'sess_9', pid: 999, acquiredAtMs: 1, processCommandHash: 'a'.repeat(64) }, null, 2),
      'utf8',
    );

    const killedPids: number[] = [];
    const res = await acquireSessionRunnerLock({
      happyHomeDir,
      sessionId: 'sess_9',
      pid: 123,
      nowMs: 10_000,
      getCurrentProcessCommandHash: async (pid) => (pid === 999 ? null : 'b'.repeat(64)),
      readProcessRunState: async (pid) => (pid === 999 ? 'stopped' : 'servable'),
      killWedgedPid: (pid) => {
        killedPids.push(pid);
      },
    });

    expect(res.ok).toBe(false);
    if (res.ok) return;
    expect(res.reason).toBe('already_running');
    expect(killedPids).toEqual([]);
    const raw = await readFile(lockPath, 'utf8');
    expect(JSON.parse(raw).pid).toBe(999);
  });

  it('breaks a lock held by a ZOMBIE pid without requiring a kill', async () => {
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-session-runner-lock-'));
    const lockPath = sessionRunnerLockPathForSessionId({ happyHomeDir, sessionId: 'sess_10' });
    expect(lockPath).not.toBeNull();
    if (!lockPath) return;

    await mkdir(dirname(lockPath), { recursive: true });
    await writeFile(
      lockPath,
      JSON.stringify({ sessionId: 'sess_10', pid: 999, acquiredAtMs: 1 }, null, 2),
      'utf8',
    );

    const res = await acquireSessionRunnerLock({
      happyHomeDir,
      sessionId: 'sess_10',
      pid: 123,
      nowMs: 10_000,
      getCurrentProcessCommandHash: async () => 'b'.repeat(64),
      readProcessRunState: async (pid) => (pid === 999 ? 'zombie' : 'servable'),
    });

    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const raw = await readFile(lockPath, 'utf8');
    expect(JSON.parse(raw).pid).toBe(123);
  });
});
