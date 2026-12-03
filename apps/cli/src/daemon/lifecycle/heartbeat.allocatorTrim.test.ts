import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { configuration, reloadConfiguration } from '@/configuration';
import { startDaemonHeartbeatLoop } from './heartbeat';
import { createManagedActivityInventory, type LiveWorkItemV1 } from './managedActivity';

describe('daemon heartbeat allocator maintenance', () => {
  let home: string;
  let timer: NodeJS.Timeout | undefined;
  let tick: () => Promise<void>;
  let now: number;
  const inventories: Array<ReturnType<typeof createManagedActivityInventory>> = [];

  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), 'happier-heartbeat-trim-'));
    vi.stubEnv('HAPPIER_HOME_DIR', home);
    vi.stubEnv('HAPPIER_DAEMON_HEARTBEAT_INTERVAL', '30000');
    now = Date.now();
    vi.spyOn(Date, 'now').mockImplementation(() => now);
    reloadConfiguration();
  });

  afterEach(async () => {
    if (timer) clearInterval(timer);
    for (const inventory of inventories.splice(0)) inventory.dispose();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    reloadConfiguration();
    await rm(home, { recursive: true, force: true });
  });

  let ownerReads = 0;
  let pushOwnerEdge: () => void = () => {};
  async function start(trim: () => Promise<boolean>, items: () => readonly LiveWorkItemV1[] = () => [],
    coverage: () => 'complete' | 'unknown' = () => 'complete') {
    ownerReads = 0;
    // Like the real owners (one RPC per running Session for the Session owner), every read is
    // live work; owners push an edge after each change of their work.
    const listeners = new Set<() => void>();
    pushOwnerEdge = () => { for (const listener of listeners) listener(); };
    const activity = createManagedActivityInventory({
      producers: [{
        read: () => { ownerReads++; return { items: items(), coverage: coverage() }; },
        subscribe: (listener) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
      }],
    });
    inventories.push(activity);
    const intervals = vi.spyOn(globalThis, 'setInterval');
    timer = startDaemonHeartbeatLoop({
      trackedSessionsByKey: new Map(),
      spawnResourceCleanupByKey: new Map(),
      sessionAttachCleanupByKey: new Map(),
      getApiMachineForSessions: () => null,
      fileState: { pid: process.pid, httpPort: 8765, startedAt: Date.now(),
        startedWithCliVersion: configuration.currentCliVersion, daemonLogPath: join(home, 'daemon.log') },
      currentCliVersion: configuration.currentCliVersion,
      allocatorMaintenance: { activity, trim },
    });
    const callback = intervals.mock.calls.at(-1)?.[0];
    if (typeof callback !== 'function') throw new Error('heartbeat timer missing');
    clearInterval(timer);
    tick = async () => { await callback(); };
  }

  async function advance(ms: number) {
    for (let elapsed = 0; elapsed < ms; elapsed += 30_000) {
      now += 30_000;
      await tick();
    }
  }

  it('releases idle allocator memory on the first heartbeat and again after ten minutes', async () => {
    let releases = 0;
    await start(async () => { releases++; return true; });
    await advance(30_000);
    expect(releases).toBe(1);
    await advance(570_000);
    expect(releases).toBe(1);
    await advance(30_000);
    expect(releases).toBe(2);
  });

  it('defers maintenance while canonical work is active or unknown and resumes when it settles', async () => {
    let busy = true;
    let coverage: 'complete' | 'unknown' = 'complete';
    let releases = 0;
    await start(async () => { releases++; return true; }, () => busy
      ? [{ category: 'execution_run', ownerRef: 'run', attribution: { kind: 'unknown' }, state: 'active' }]
      : [], () => coverage);
    await advance(30_000);
    expect(releases).toBe(0);
    busy = false;
    coverage = 'unknown';
    pushOwnerEdge();
    await new Promise<void>(resolve => setImmediate(resolve));
    await advance(30_000);
    expect(releases).toBe(0);
    coverage = 'complete';
    pushOwnerEdge();
    await new Promise<void>(resolve => setImmediate(resolve));
    await advance(30_000);
    expect(releases).toBe(1);
  });

  it('does not re-read every live owner on each heartbeat while work stays active', async () => {
    let busy = true;
    let releases = 0;
    await start(async () => { releases++; return true; }, () => busy
      ? [{ category: 'session', ownerRef: 'session', attribution: { kind: 'unknown' }, state: 'active' }]
      : []);
    // Five busy minutes: the owners push no edge, so nothing about the decision can have changed.
    await advance(300_000);
    expect(ownerReads).toBe(1);
    expect(releases).toBe(0);
    // The owner settles and pushes its edge: the next heartbeat confirms idle and releases.
    busy = false;
    pushOwnerEdge();
    await new Promise<void>(resolve => setImmediate(resolve));
    const readsBeforeConfirmation = ownerReads;
    await advance(30_000);
    expect(releases).toBe(1);
    expect(ownerReads).toBe(readsBeforeConfirmation + 1);
  });

  it('still confirms every ten minutes when an owner stays unknown without a later edge', async () => {
    let releases = 0;
    let coverage: 'complete' | 'unknown' = 'unknown';
    await start(async () => { releases++; return true; }, () => [], () => coverage);
    await advance(30_000);
    expect(ownerReads).toBe(1);
    coverage = 'complete';
    await advance(570_000);
    expect(releases).toBe(0);
    expect(ownerReads).toBe(1);
    await advance(30_000);
    expect(releases).toBe(1);
  });

  it('keeps the heartbeat running after native failure and rate-limits the next attempt', async () => {
    let attempts = 0;
    await start(async () => { attempts++; throw new Error('native boundary failed'); });
    await advance(60_000);
    expect(attempts).toBe(1);
    await advance(570_000);
    expect(attempts).toBe(2);
  });
});
