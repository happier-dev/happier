import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { RpcHandler, RpcHandlerRegistrar } from '@/api/rpc/types';
import { registerDaemonMachineGuardRpcHandlers } from './daemonMachineGuard';
import { createActivityLog } from '@/daemon/guard/activityLog';
import { watcherCount } from '@/daemon/lifecycle/parkWatch';
import { createMachineGuardStore } from '../../../../ui/sources/sync/domains/machines/guard/machineGuardStore';
import { publishHomeAccountChange } from '../../../../ui/sources/sync/runtime/orchestration/homeAccountChange';
import { projectMachineDaemonRpcFailure } from '../../../../ui/sources/sync/domains/machines/machineDaemonRpcErrors';
import { MachineGuardActivityListV1Schema, type MachineGuardActivityEntryV1 } from '@happier-dev/protocol/machines/guard/activityV1';
import { MachineGuardActivityWatchResultV1Schema } from '@happier-dev/protocol/machines/guard/guardRpcV1';
import { RPC_ERROR_CODES } from '@happier-dev/protocol/rpcErrors';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';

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

// Only RPC transport and native platform adapters are replaced. Journal persistence, projection, admission,
// watch parking, recovery and the shared UI store all run their production code.
describe('Guard Activity store through daemon routes', () => {
  it('uses the viewer midnight for both Today rows and counts on list and watch', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'guard-activity-day-'));
    const now = Date.UTC(2026, 11, 27, 4);
    try {
      const activity = await createActivityLog({ activeServerDir: directory, nowMs: () => now,
        resourceSummary: { reportAutomaticAction: () => {} } });
      const handlers = new Map<string, RpcHandler>();
      const target = { serverId: 'home', machineId: 'machine', installationId: 'install', custodianAccountId: 'owner' };
      registerDaemonMachineGuardRpcHandlers({ registerHandler: (method, handler) => { handlers.set(method, handler); } }, {
        target: () => target, activity,
        guard: { readView: async () => { throw new Error('Unexpected read'); }, watch: async () => { throw new Error('Unexpected watch'); },
          watchWarnings: async () => { throw new Error('Unexpected warning watch'); } },
        keepRunning: async () => ({ status: 'not_pending' }),
      });
      for (const [id, at] of [['previous', Date.UTC(2026, 11, 26, 22)], ['amsterdam', Date.UTC(2026, 11, 26, 23)], ['utc', Date.UTC(2026, 11, 27)]] as const) {
        await activity.append({ v: 1, id, at, kind: 'stopped_session', rule: 'memory_guard', outcome: 'done',
          attribution: { serverId: 'home', machineId: 'machine', accountId: 'owner', installationId: 'install' } });
      }
      const context = { signal: new AbortController().signal,
        machineAdmission: { machineId: 'machine', installationId: 'install', custodianAccountId: 'owner',
          actorAccountId: 'owner', role: 'manage' as const, encryptionMode: 'plain' as const },
        verifyMachineAdmissionCurrent: async () => true };
      for (const [dayStartMs, expected] of [
        [Date.UTC(2026, 11, 26, 8), ['utc', 'amsterdam', 'previous']],
        [Date.UTC(2026, 11, 26, 23), ['utc', 'amsterdam']],
      ] as const) {
        const request = { machineId: 'machine', serverId: 'home', range: 'today', dayStartMs };
        const list = MachineGuardActivityListV1Schema.parse(await handlers.get(RPC_METHODS.MACHINES_GUARD_ACTIVITY_LIST)!(request, context));
        expect(list.entries.map(row => row.id)).toEqual(expected);
        expect(list.counts.stopped).toBe(expected.length);
        const watch = MachineGuardActivityWatchResultV1Schema.parse(await handlers.get(RPC_METHODS.DAEMON_GUARD_ACTIVITY_WATCH)!(request, context));
        expect(watch).toMatchObject({ changed: true, list });
      }
    } finally { await rm(directory, { recursive: true, force: true }); }
  });

  it('materializes one cold list, shares demand, catches a capture/arm append and recovers with requester isolation', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'guard-activity-store-'));
    const now = Date.UTC(2026, 10, 30, 12);
    const activity = await createActivityLog({ activeServerDir: directory, nowMs: () => now,
      resourceSummary: { reportAutomaticAction: () => {} } });
    const materializations = vi.spyOn(activity, 'list'); // passthrough measurement, never a substituted owner
    const handlers = new Map<string, RpcHandler>();
    const target = { serverId: 'home', machineId: 'machine', installationId: 'install', custodianAccountId: 'owner' };
    registerDaemonMachineGuardRpcHandlers({ registerHandler: (method, handler) => { handlers.set(method, handler); } } satisfies RpcHandlerRegistrar, {
      target: () => target, activity,
      guard: { readView: async () => { throw new Error('Activity must not read Guard'); }, watch: async () => { throw new Error('Activity must not watch Guard'); },
        watchWarnings: async () => { throw new Error('Activity must not watch Guard warnings'); } },
      keepRunning: async () => ({ status: 'not_pending' }),
    });
    const row = (id: string, accountId: string): MachineGuardActivityEntryV1 => ({ v: 1, id, at: now,
      kind: 'stopped_session', rule: 'memory_guard', outcome: 'done',
      attribution: { serverId: 'home', accountId, machineId: 'machine', installationId: 'install' } });
    await activity.append(row('own', 'guest'));
    await activity.append(row('private', 'owner'));
    await activity.append({ ...row('cleanup', 'guest'), kind: 'housekeeping' });
    let appendBeforeReply = false;
    let refused = false;
    const invoke = async (method: string, input: { signal?: AbortSignal; expectedAccountId?: string | null } & Record<string, unknown>) => {
      const { signal, expectedAccountId, ...raw } = input;
      try {
        const value = await handlers.get(method)!(raw, { signal: signal ?? new AbortController().signal,
          machineAdmission: { machineId: refused ? 'other-machine' : 'machine', installationId: 'install', custodianAccountId: 'owner',
            actorAccountId: expectedAccountId ?? 'guest', role: 'use', encryptionMode: 'plain' },
          verifyMachineAdmissionCurrent: async () => true });
        if (appendBeforeReply && method === RPC_METHODS.DAEMON_GUARD_ACTIVITY_WATCH) {
          appendBeforeReply = false;
          await activity.append(row('between', 'guest'));
        }
        return { ok: true as const, value };
      } catch (error) { return projectMachineDaemonRpcFailure(error); }
    };
    const store = createMachineGuardStore({
      viewClient: async () => { throw new Error('Unexpected Guard read'); }, watchClient: async () => { throw new Error('Unexpected Guard watch'); },
      activityClient: async input => {
        const answer = await invoke(RPC_METHODS.MACHINES_GUARD_ACTIVITY_LIST, input);
        return answer.ok ? { ok: true, value: MachineGuardActivityListV1Schema.parse(answer.value) } : answer;
      },
      activityWatchClient: async input => {
        const answer = await invoke(RPC_METHODS.DAEMON_GUARD_ACTIVITY_WATCH, input);
        return answer.ok ? { ok: true, value: MachineGuardActivityWatchResultV1Schema.parse(answer.value) } : answer;
      },
    });
    const key = { ...target, expectedAccountId: 'guest', range: '7d' as const, filter: 'stopped' as const };
    // Transport payloads contain public inputs only, not the fixture's installation identity.
    const query = { machineId: key.machineId, serverId: key.serverId, expectedAccountId: key.expectedAccountId, range: key.range, filter: key.filter };
    const parkedBefore = watcherCount();
    const releases: Array<() => void> = [];
    try {
      const first = vi.fn(() => store.getActivity(query).list?.entries.map(entry => entry.id));
      const second = vi.fn(() => store.getActivity(query).list?.entries.map(entry => entry.id));
      releases.push(store.observeActivity(query, first), store.observeActivity(query, second));
      const releaseFirst = store.demandActivity(query); const releaseSecond = store.demandActivity(query);
      releases.push(releaseFirst, releaseSecond);
      await vi.waitFor(() => expect(watcherCount()).toBe(parkedBefore + 1));
      expect(materializations).toHaveBeenCalledTimes(1);
      expect(materializations.mock.calls[0]?.[0]).toMatchObject({ range: '7d', filter: 'stopped', requester: { accountId: 'guest' } });
      expect(store.getActivity(query).list).toMatchObject({ entries: [{ id: 'own' }], counts: { others: 1 } });
      expect(first.mock.results.at(-1)?.value).toEqual(['own']);
      expect(second.mock.results.at(-1)?.value).toEqual(['own']);
      releaseFirst();
      expect(watcherCount()).toBe(parkedBefore + 1);
      // Final release retires the park before a fresh demand.
      releaseSecond();
      await vi.waitFor(() => expect(watcherCount()).toBe(parkedBefore));
      appendBeforeReply = true;
      releases.push(store.demandActivity(query), store.demandActivity(query));
      await vi.waitFor(() => expect(store.getActivity(query).list?.entries.map(entry => entry.id)).toContain('between'));
      await vi.waitFor(() => expect(watcherCount()).toBe(parkedBefore + 1));
      expect(first.mock.results.at(-1)?.value).toContain('between');
      expect(second.mock.results.at(-1)?.value).toContain('between');
      const beforeReconnect = materializations.mock.calls.length;
      publishHomeAccountChange('home', undefined, { source: 'connected' });
      await vi.waitFor(() => expect(materializations.mock.calls.length).toBe(beforeReconnect + 1));
      await vi.waitFor(() => expect(store.getActivity(query).status).toBe('ready'));
      expect(store.getActivity(query).list?.entries.some(entry => entry.id === 'private')).toBe(false);
      refused = true;
      const other = { ...query, expectedAccountId: 'intruder' };
      releases.push(store.demandActivity(other));
      await vi.waitFor(() => expect(store.getActivity(other).status).toBe('error'));
      expect(store.getActivity(other).list).toBeNull();
      expect(store.getActivity(other).failure?.errorCode).toBe(RPC_ERROR_CODES.FORBIDDEN);
      refused = false;
      const finite = { ...query, range: '30d' as const };
      const before = materializations.mock.calls.length;
      await store.readActivityOnce(finite);
      expect(materializations.mock.calls.length - before).toBe(1);
      expect(store.getActivity(finite).list?.entries.map(entry => entry.id)).toContain('between');
    } finally {
      releases.reverse().forEach(release => release()); store.reset();
      await vi.waitFor(() => expect(watcherCount()).toBe(parkedBefore));
      materializations.mockRestore(); await rm(directory, { recursive: true, force: true });
    }
  });
});
