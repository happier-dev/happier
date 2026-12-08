import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { RpcHandlerContext, RpcHandlerRegistrar } from '@/api/rpc/types';
import { registerDaemonMachineGuardRpcHandlers } from './daemonMachineGuard';
import { createActivityLog } from '@/daemon/guard/activityLog';
import { createMachineGuardStore } from '../../../../ui/sources/sync/domains/machines/guard/machineGuardStore';
import { publishHomeAccountChange } from '../../../../ui/sources/sync/runtime/orchestration/homeAccountChange';
import { projectMachineDaemonRpcFailure } from '../../../../ui/sources/sync/domains/machines/machineDaemonRpcErrors';
import { MachineGuardViewV1Schema, MachineGuardWatchResultV1Schema } from '@happier-dev/protocol/machines/guard/guardRpcV1';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';

import type { GuardOwnership } from '@/daemon/guard/guardPlanner';
import { createGuardRuntime } from '@/daemon/guard/guardRuntime';
import { createGuardWatch } from '@/daemon/guard/view/guardWatch';
import { createMachineResourceSummary } from '@/daemon/resources/machineResourceSummary';
import { createMachineResourcesPolicyRuntime } from '@/daemon/resources/machineResourcesPolicy';
import { createManagedActivityInventory } from '@/daemon/lifecycle/managedActivity';
import { createProcessOwnershipRuntime } from '@/daemon/processes/ownership/processOwnershipRuntime';
import { localServiceProcfsFixture } from '@/daemon/local/services/inventory/platform/censusFixture.testkit';
import { createMachineVitalsSampler } from '@/daemon/vitals/createMachineVitalsSampler';
import { createMinuteHistoryStore } from '@/daemon/vitals/history/minuteHistoryStore';

// Native platform adapters are outside this Node-hosted store/daemon composition.
await vi.hoisted(async () => {
  const { installVitestRnShim } = await import('../../../../ui/sources/dev/vitestRnShim');
  installVitestRnShim();
});
vi.mock('react-native-unistyles', async () => (await import(
  '../../../../ui/sources/dev/testkit/mocks/unistyles'
)).createUnistylesMock());
vi.mock('expo-updates', async () => (await import('../../../../ui/sources/dev/testkit/mocks/expoUpdates')).createExpoUpdatesMock());
vi.mock('expo-file-system', async () => (await import('../../../../ui/sources/dev/testkit/mocks/expoFileSystem')).createExpoFileSystemFileMock().module);
vi.mock('@shopify/react-native-skia', async () => (await import('../../../../ui/sources/dev/testkit/mocks/reactNativeSkia')).createReactNativeSkiaMock());
vi.mock('expo-image', () => ({ Image: 'Image' }));



describe('Guard view store through real daemon routes', () => {
  it('shares a watch-seeded baseline, catches capture/arm changes, reconnects and releases observation', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'guard-view-store-'));
    const now = Date.UTC(2026, 10, 30, 12);
    const cleanup: Array<() => void | Promise<void>> = [];
    cleanup.push(() => rm(directory, { recursive: true, force: true }));
    // Native reader and Account metadata transport are system boundaries; all owners beneath them are real.
    const sampler = createMachineVitalsSampler({ readers: { read: async () => ({ state: 'unavailable', reason: 'helper_missing' }) },
      historyStore: await createMinuteHistoryStore({ directory: join(directory, 'history') }) });
    await sampler.start(); cleanup.push(() => sampler.stop());
    const summary = createMachineResourceSummary({ sampler, readNearlyFull: () => null, nowMs: () => now, onError: error => { throw error; } });
    cleanup.push(() => summary.stop());
    const activityNow = now;
    const activity = await createActivityLog({ activeServerDir: directory, resourceSummary: summary, nowMs: () => activityNow });
    const policy = createMachineResourcesPolicyRuntime({ port: { read: async () => ({ status: 'ready', metadata: {}, metadataVersion: 1 }),
      compareAndSwap: async () => ({ status: 'unavailable' }) } });
    await policy.reload(); cleanup.push(() => policy.stop());
    const inventory = createManagedActivityInventory({ now: () => now, producers: [] }); cleanup.push(() => inventory.dispose());
    const procfs = localServiceProcfsFixture([]);
    const ownership = createProcessOwnershipRuntime({ daemonScopeKey: '123456789abc', platform: 'linux', listRoots: () => [],
      censusDependencies: { platform: 'linux', linuxBoundary: procfs } });
    const readFacts = async (owners?: GuardOwnership) => ({ ownership: owners ?? await ownership.readOwners({ freshness: 'fresh' }), inventory: await inventory.read(), targets: [] });
    const readPolicy = () => { const read = policy.read(); if (read.status !== 'ready') throw new Error('Policy unavailable'); return read.policy.guard; };
    const runtime = createGuardRuntime({ vitals: sampler, readPolicy, subscribePolicy: policy.subscribe, subscribe: inventory.subscribe,
      readFacts: () => readFacts(), activity, stop: async () => ({ status: 'failed', reason: 'no_process' }), notice: async () => false,
      notifyEpisode: async () => {}, nowMs: () => now, onError: error => { throw error; } });
    const currentTarget = { serverId: 'home', machineId: 'machine', installationId: 'install', custodianAccountId: 'owner' };
    const guard = createGuardWatch({ policy, sampler, ownership, readFacts, readTarget: () => currentTarget, activityLog: activity, sessionState: runtime,
      readState: () => ({ v: 1, capabilities: { memoryPressure: { status: 'available' }, ceiling: { status: 'unavailable', reason: 'no_user_manager' },
        keepAwake: { modes: ['off', 'on', 'on_power'] } }, keepAwakeHolding: false }),
      readLeftBehind: () => ({ count: 0, footprintBytes: 0 }), subscribe: runtime.subscribe, nowMs: () => now });
    cleanup.push(() => guard.dispose());

    const materializations = vi.spyOn(activity, 'list'); // passthrough count of real Guard view reads
    const handlers = new Map<string, (raw: unknown, context?: RpcHandlerContext) => unknown>();
    registerDaemonMachineGuardRpcHandlers({ registerHandler: (method, handler) => { handlers.set(method, handler); } } satisfies RpcHandlerRegistrar,
      { target: () => currentTarget, guard, activity, keepRunning: async () => ({ status: 'not_pending' }) });
    let appendBeforeReply = false;
    const methods: string[] = [];
    let pendingWatches = 0;
    const invoke = async (method: string, input: { signal?: AbortSignal; expectedAccountId?: string | null } & Record<string, unknown>) => {
      const { signal, expectedAccountId, ...raw } = input;
      methods.push(method);
      if (method === RPC_METHODS.DAEMON_GUARD_WATCH) pendingWatches++;
      try {
        const value = await handlers.get(method)!(raw, { signal: signal ?? new AbortController().signal,
          machineAdmission: { machineId: 'machine', installationId: 'install', custodianAccountId: 'owner',
            actorAccountId: expectedAccountId ?? 'guest', role: 'use', encryptionMode: 'plain' }, verifyMachineAdmissionCurrent: async () => true });
        if (appendBeforeReply && method === RPC_METHODS.DAEMON_GUARD_WATCH) {
          appendBeforeReply = false;
          await activity.append({ v: 1, id: 'between', at: now, kind: 'housekeeping', rule: 'housekeeping', outcome: 'done',
            attribution: { serverId: 'home', accountId: 'guest', machineId: 'machine', installationId: 'install' } });
        }
        return { ok: true as const, value };
      } catch (error) { return projectMachineDaemonRpcFailure(error); }
      finally { if (method === RPC_METHODS.DAEMON_GUARD_WATCH) pendingWatches--; }
    };
    const store = createMachineGuardStore({
      viewClient: async input => { const answer = await invoke(RPC_METHODS.MACHINES_GUARD_GET, input);
        return answer.ok ? { ok: true, value: MachineGuardViewV1Schema.parse(answer.value) } : answer; },
      watchClient: async input => { const answer = await invoke(RPC_METHODS.DAEMON_GUARD_WATCH, input);
        return answer.ok ? { ok: true, value: MachineGuardWatchResultV1Schema.parse(answer.value) } : answer; },
      activityClient: async () => { throw new Error('Unexpected Activity demand'); },
      activityWatchClient: async () => { throw new Error('Unexpected Activity watch'); },
    });
    const key = { machineId: 'machine', serverId: 'home', expectedAccountId: 'guest' };
    const parkedBefore = 0;
    const releases: Array<() => void> = [];
    try {
      const first = vi.fn(() => store.getView(key).view?.recentActivity.map(row => row.id));
      const second = vi.fn(() => store.getView(key).view?.recentActivity.map(row => row.id));
      releases.push(store.observeView(key, first), store.observeView(key, second));
      const releaseFirst = store.demandView(key); const releaseSecond = store.demandView(key);
      releases.push(releaseFirst, releaseSecond);
      await vi.waitFor(() => expect(store.getView(key)).toMatchObject({ status: 'ready' }));
      await vi.waitFor(() => expect(pendingWatches).toBe(parkedBefore + 1));
      // Baseline seeds observed so the immediately parked watch reuses it without a duplicate read.
      // The store must not add a finite read before those two watch calls.
      expect(methods).toEqual([RPC_METHODS.DAEMON_GUARD_WATCH, RPC_METHODS.DAEMON_GUARD_WATCH]);
      expect(materializations).toHaveBeenCalledTimes(1);
      releaseFirst(); expect(pendingWatches).toBe(parkedBefore + 1);
      releaseSecond(); await vi.waitFor(() => expect(pendingWatches).toBe(parkedBefore));
      appendBeforeReply = true;
      releases.push(store.demandView(key), store.demandView(key));
      await vi.waitFor(() => expect(store.getView(key).view?.recentActivity.map(row => row.id)).toContain('between'));
      expect(first.mock.results.at(-1)?.value).toContain('between');
      expect(second.mock.results.at(-1)?.value).toContain('between');
      await vi.waitFor(() => expect(pendingWatches).toBe(parkedBefore + 1));
      const beforeReconnect = methods.length;
      publishHomeAccountChange('home', undefined, { source: 'connected' });
      await vi.waitFor(() => expect(methods.length).toBe(beforeReconnect + 1));
      await vi.waitFor(() => expect(store.getView(key).pending).toBe(false));
      const beforeFinite = materializations.mock.calls.length;
      const finite = await invoke(RPC_METHODS.MACHINES_GUARD_GET, key);
      expect(finite.ok).toBe(true);
      expect(materializations.mock.calls.length - beforeFinite).toBe(1);
    } finally {
      releases.reverse().forEach(release => release()); store.reset(); materializations.mockRestore();
      await vi.waitFor(() => expect(pendingWatches).toBe(parkedBefore));
      for (const release of cleanup.reverse()) await release();
    }
  });
});
