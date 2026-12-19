import { spawn } from 'node:child_process';

import { afterEach, describe, expect, it } from 'vitest';

import { readProcessRunState } from './processRunState';

const spawnedPids: number[] = [];

function spawnSleeper(): number {
  const child = spawn('sleep', ['120'], { stdio: 'ignore' });
  if (typeof child.pid !== 'number') throw new Error('failed to spawn sleeper');
  spawnedPids.push(child.pid);
  return child.pid;
}

/**
 * The saturated-daemon condition, made deterministic. This daemon measures event-loop stalls with a
 * p50 of 21 s against a 5 s `ps` budget, so the stall below is the normal case here, not an extreme.
 */
function stallEventLoop(durationMs: number): void {
  const until = Date.now() + durationMs;
  while (Date.now() < until) {
    // Intentionally synchronous: nothing may be serviced while the loop is blocked.
  }
}

async function waitFor(predicate: () => Promise<boolean>, timeoutMs = 5_000): Promise<void> {
  const startedAt = Date.now();
  while (Date.now() - startedAt < timeoutMs) {
    if (await predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error('waitFor timed out');
}

afterEach(() => {
  for (const pid of spawnedPids.splice(0)) {
    try {
      process.kill(pid, 'SIGKILL');
    } catch {
      // already dead
    }
  }
});

describe.skipIf(process.platform === 'win32')('readProcessRunState (posix)', () => {
  it('reports a running process as servable', async () => {
    const pid = spawnSleeper();
    await expect(readProcessRunState(pid)).resolves.toBe('servable');
  });

  it('reports a SIGSTOPped process as stopped (alive but cannot serve)', async () => {
    const pid = spawnSleeper();
    process.kill(pid, 'SIGSTOP');
    await waitFor(async () => (await readProcessRunState(pid)) === 'stopped');
    await expect(readProcessRunState(pid)).resolves.toBe('stopped');
  });

  it('still reports a SIGSTOPped process as stopped when the event loop stalls past the previous ps budget', async () => {
    // The former per-PID ps probe could discard a completed row when its timer fired before poll
    // after a stall. Preserve this regression through the census owner: losing the state row
    // would fall back to alive -> servable and refuse a resume while the runner cannot serve.
    const pid = spawnSleeper();
    process.kill(pid, 'SIGSTOP');
    await waitFor(async () => (await readProcessRunState(pid)) === 'stopped');

    const pending = readProcessRunState(pid);
    stallEventLoop(5_500);

    await expect(pending).resolves.toBe('stopped');
  }, 30_000);

  it('reports a dead pid as dead', async () => {
    const pid = spawnSleeper();
    process.kill(pid, 'SIGKILL');
    await waitFor(async () => (await readProcessRunState(pid)) !== 'servable');
    const state = await readProcessRunState(pid);
    // Depending on reaping timing the pid is either fully gone or a transient zombie;
    // both are non-servable, which is the contract resume guards rely on.
    expect(['dead', 'zombie']).toContain(state);
  });

  it('reports an invalid pid as dead', async () => {
    await expect(readProcessRunState(-1)).resolves.toBe('dead');
    await expect(readProcessRunState(0)).resolves.toBe('dead');
  });
});

describe('readProcessRunState (win32 semantics)', () => {
  it('maps alive to servable and not-alive to dead', async () => {
    await expect(readProcessRunState(1234, { platform: 'win32', isPidAlive: () => true })).resolves.toBe('servable');
    await expect(readProcessRunState(1234, { platform: 'win32', isPidAlive: () => false })).resolves.toBe('dead');
  });
});

describe('readProcessRunState census states', () => {
  it('probes liveness once when the caller already established that its census has no row', async () => {
    let probes = 0;
    await expect(readProcessRunState(777, {
      observedProcess: null,
      isPidAlive: () => { probes++; return true; },
    })).resolves.toBe('servable');
    expect(probes).toBe(1);
  });

  it.each([['T', 'stopped'], ['Z', 'zombie'], ['S', 'servable']] as const)(
    'reads procfs %s through the census as %s even when the signal probe disagrees', async (state, expected) => {
      await expect(readProcessRunState(777, {
        platform: 'linux', isPidAlive: () => false,
        linuxBoundary: {
          readFile: async (path) => path.endsWith('/stat')
            ? `777 (runner) ${state} 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16 17 18 19 20 12345 22`
            : path.endsWith('/status') ? 'Uid: 1000 1000 1000 1000' : '',
          readdir: async () => [], readlink: async () => '/repo',
        },
      })).resolves.toBe(expected);
    },
  );

  it.each([['exits', 'dead'], ['stays alive', 'servable']] as const)(
    'probes liveness once after a failed census when the process %s',
    async (_scenario, expected) => {
      let alive = true;
      const probes: boolean[] = [];
      await expect(readProcessRunState(777, {
        platform: 'linux',
        isPidAlive: () => {
          probes.push(alive);
          return alive;
        },
        linuxBoundary: {
          readFile: async () => {
            alive = expected === 'servable';
            throw new Error('procfs unavailable');
          },
          readdir: async () => [], readlink: async () => { throw new Error('unavailable'); },
        },
      })).resolves.toBe(expected);
      expect(probes).toEqual([expected === 'servable']);
    },
  );
});
