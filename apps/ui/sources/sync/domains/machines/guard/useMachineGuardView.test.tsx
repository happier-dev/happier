import { act } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { MachineResourcesPolicyV1Schema } from '@happier-dev/protocol/machines/resources/machineResourcesPolicyV1';
import { RPC_ERROR_CODES, RpcError } from '@happier-dev/protocol/rpcErrors';
import { MachineGuardViewV1Schema } from '@happier-dev/protocol/machines/guard/guardRpcV1';

import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { renderHook } from '@/dev/testkit/hooks/renderHook';
import { createSessionListRenderableSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { createAnsweredMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { createMachineGuardViewFixture } from './guardViewFixtures';

installDisconnectedServerSocketBoundary();
const network = vi.hoisted(() => ({ rpc: vi.fn() }));
// Only the authenticated machine connection is replaced; Actions, credentials, hook and store stay real.
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', async () => {
    const { createServerScopedMachineRpcBoundaryMock } = await import('@/dev/testkit/mocks/serverScopedRpc');
    return createServerScopedMachineRpcBoundaryMock(network.rpc);
});
const home = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(home);
// Scoped HTTP transports must bind after their genuine Home boundaries are installed.
const { storage } = await import('@/sync/domains/state/storageStore');
const { machineGuardStore } = await import('./machineGuardStore');
const { useMachineGuardView, useMachineGuardActivity, useMachinesGuardActivity } = await import('./useMachineGuardView');
const guardRpc = await import('./machineGuardRpc');
const before = storage.getState();
beforeEach(async () => { await home.reset(); });
afterEach(async () => {
    standardCleanup(); machineGuardStore.reset(); network.rpc.mockReset(); storage.setState(before); await home.reset();
});

it('decodes the registered Guard Action answer without admitting an unknown result', async () => {
    const serverId = await home.addHome({ name: 'Guard contract', serverUrl: 'https://guard-contract.test',
        serverIdentityId: 'srv_guard_contract', accountId: 'owner', currentAccount: true });
    const input = { serverId, machineId: 'machine', expectedAccountId: 'owner' };
    const view = MachineGuardViewV1Schema.parse(createMachineGuardViewFixture());
    network.rpc.mockImplementation(async ({ method, accountId }: { method: string; accountId?: string }) => {
        expect({ method, accountId }).toEqual({ method: RPC_METHODS.MACHINES_GUARD_GET, accountId: 'owner' });
        return view;
    });
    expect(await guardRpc.fetchMachineGuardViewViaAction(input)).toEqual({ ok: true, value: view });
    network.rpc.mockResolvedValue({ ...view, policyRevision: 'unproven' });
    expect(await guardRpc.fetchMachineGuardViewViaAction(input)).toMatchObject({ ok: false, reason: 'invalid_response' });
});

it('streams Activity receipts through the consumed hook without acquiring a Guard view', async () => {
    const serverId = await home.addHome({ name: 'Activity only', serverUrl: 'https://activity-only.test',
        serverIdentityId: 'srv_activity_only', accountId: 'owner', currentAccount: true });
    home.answer(serverId, '/v2/account/settings', { body: { content: { t: 'plain', v: {} }, version: 1 } });
    storage.setState({ machines: {}, machineListByServerId: { [serverId]: [createAnsweredMachineFixture({
        id: 'machine', activeAt: Date.now(), storageMode: 'plain', isShared: false,
        metadata: { host: 'Activity machine', platform: 'linux', happyCliVersion: '0.3.0', happyHomeDir: '/home/test/.happier', homeDir: '/home/test' },
        access: { role: 'manage', custodian: { accountId: 'owner', displayName: 'Owner' }, resourceMode: 'plain', accessState: 'ready' },
    })] }, machineListStatusByServerId: { [serverId]: 'idle' } });
    const replies: Array<ReturnType<typeof createDeferred<unknown>>> = [];
    const list = { entries: [], counts: { stopped: 0, cleanedUp: 0, needsLook: 0, others: 0 }, asOf: 1000 };
    network.rpc.mockImplementation(async ({ method }: { method: string }) => {
        if (method === RPC_METHODS.MACHINES_GUARD_ACTIVITY_LIST) return list;
        if (method === RPC_METHODS.DAEMON_GUARD_ACTIVITY_WATCH) {
            const reply = createDeferred<unknown>(); replies.push(reply); return reply.promise;
        }
        throw new Error(`unexpected ${method}`);
    });
    const hook = await renderHook(() => useMachineGuardActivity({ serverId, machineId: 'machine', range: '7d', filter: 'all' }));
    await act(async () => { await vi.waitFor(() => expect(replies).toHaveLength(1)); });
    const entries = [{ v: 1, id: 'append', at: 2000, kind: 'housekeeping', rule: 'housekeeping', outcome: 'done', attribution: { kind: 'unknown' } }];
    await act(async () => { replies[0]!.resolve({ changed: true, since: 2, list: { entries,
        counts: { stopped: 0, cleanedUp: 1, needsLook: 0, others: 0 }, asOf: 2000 } }); });
    await act(async () => { await vi.waitFor(() => expect(hook.getCurrent().list?.entries).toEqual(entries)); });
    expect(network.rpc.mock.calls.map(([request]) => request.method)).toEqual([
        RPC_METHODS.DAEMON_GUARD_ACTIVITY_WATCH, RPC_METHODS.DAEMON_GUARD_ACTIVITY_WATCH,
    ]);
    await hook.unmount();
});

it('reopens a parked Today watch at local midnight without a journal change', async () => {
    const serverId = await home.addHome({ name: 'Guard viewer day', serverUrl: 'https://guard-viewer-day.test',
        serverIdentityId: 'srv_guard_viewer_day', accountId: 'owner', currentAccount: true });
    const query = { serverId, machineId: 'machine', expectedAccountId: 'owner', range: 'today', filter: 'all' } as const;
    const dayStartMs = new Date(2026, 11, 27).getTime();
    const midnight = new Date(2026, 11, 28).getTime();
    const list = { entries: [], counts: { stopped: 0, cleanedUp: 0, needsLook: 0, others: 0 }, asOf: midnight };
    const parked = createDeferred<void>();
    network.rpc.mockImplementation(async ({ method, payload, signal }: {
        method: string; payload: { dayStartMs?: number; since?: number }; signal?: AbortSignal;
    }) => {
        if (method === RPC_METHODS.MACHINES_GUARD_ACTIVITY_LIST) {
            expect(payload.dayStartMs).toBe(dayStartMs);
            return list;
        }
        expect(method).toBe(RPC_METHODS.DAEMON_GUARD_ACTIVITY_WATCH);
        if (payload.dayStartMs === undefined) return { changed: true, since: 2, list };
        if (payload.since === undefined) {
            expect(payload.dayStartMs).toBe(midnight);
            return { changed: true, since: 2, list };
        }
        expect(payload).toMatchObject({ dayStartMs, since: 2 });
        return new Promise((_resolve, reject) => {
            signal?.addEventListener('abort', () => reject(new Error('Watch cancelled')), { once: true });
            parked.resolve();
        });
    });
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    vi.setSystemTime(midnight - 1);
    try {
        const machine = createAnsweredMachineFixture({ id: 'machine', activeAt: Date.now(), isShared: false });
        const publish = (record: typeof machine) => storage.setState({
            machines: {}, machineListByServerId: { [serverId]: [record] }, machineListStatusByServerId: { [serverId]: 'idle' },
        });
        publish(machine);
        expect(await guardRpc.watchMachineGuardActivityViaMachineRpc(query)).toEqual({ ok: true, value: { changed: true, since: 2, list } });
        expect(network.rpc.mock.calls.at(-1)?.[0].payload).not.toHaveProperty('dayStartMs');
        publish({ ...machine, operationProtocolCapabilities: { guardActivityViewerDay: { protocolVersions: [1] } } });
        expect(await guardRpc.fetchMachineGuardActivityViaAction(query)).toEqual({ ok: true, value: list });
        const pending = guardRpc.watchMachineGuardActivityViaMachineRpc({ ...query, since: 2 });
        await parked.promise;
        await vi.advanceTimersByTimeAsync(1);
        expect(await pending).toEqual({ ok: true, value: { changed: true, since: 2, list } });
    } finally { vi.useRealTimers(); }
});

it('distinguishes unavailable transport from missing Guard operations across reads, watches and Keep running', async () => {
    const serverId = await home.addHome({ name: 'Guard predecessor', serverUrl: 'https://guard-predecessor.test',
        serverIdentityId: 'srv_guard_predecessor', accountId: 'owner', currentAccount: true });
    const input = { serverId, machineId: 'machine', expectedAccountId: 'owner' };
    for (const errorCode of [RPC_ERROR_CODES.METHOD_NOT_FOUND, RPC_ERROR_CODES.METHOD_NOT_AVAILABLE]) {
        network.rpc.mockRejectedValue(new RpcError('Unavailable operation', errorCode));
        const reason = errorCode === RPC_ERROR_CODES.METHOD_NOT_FOUND ? 'older_happier' : 'request_failed';
        expect(await guardRpc.fetchMachineGuardViewViaAction(input)).toMatchObject({ ok: false, reason });
        expect(await guardRpc.fetchMachineGuardActivityViaAction({ ...input, range: 'today', filter: 'all' }))
            .toMatchObject({ ok: false, reason });
        expect(await guardRpc.watchMachineGuardViaMachineRpc(input)).toMatchObject({ ok: false, reason });
        expect(await guardRpc.watchMachineGuardActivityViaMachineRpc({ ...input, range: '7d', filter: 'all' }))
            .toMatchObject({ ok: false, reason });
        expect(await guardRpc.keepMachineGuardWorkRunningViaAction({ ...input, terminalId: 'terminal' }))
            .toMatchObject({ ok: false, reason });
    }
    const failureCause = { phase: 'dispatch' as const, errorClass: 'RpcError' as const, errorCode: RPC_ERROR_CODES.FORBIDDEN, httpStatus: 403 };
    network.rpc.mockRejectedValue(new RpcError('Forbidden', RPC_ERROR_CODES.FORBIDDEN, failureCause));
    const failure = { ok: false, reason: 'request_failed', errorCode: RPC_ERROR_CODES.FORBIDDEN, failureCause };
    // The Action names its request, so a failure can be found again in the logs.
    expect(await guardRpc.fetchMachineGuardViewViaAction(input)).toEqual({ ...failure, requestId: expect.any(String) });
    expect(await guardRpc.watchMachineGuardViaMachineRpc(input)).toEqual(failure);
});

it('distinguishes an empty or held pending read, failure and offline without losing the last good answer', async () => {
    const serverId = await home.addHome({ name: 'Guard pending', serverUrl: 'https://guard-pending.test', serverIdentityId: 'srv_guard_pending', accountId: 'owner' });
    home.answer(serverId, '/v2/account/settings', { body: { content: { t: 'plain', v: {} }, version: 1 } });
    const machine = createAnsweredMachineFixture({
        id: 'machine', presenceProtocolVersion: 1, activeAt: Date.now(), storageMode: 'plain', isShared: false,
        metadata: { host: 'Guard machine', platform: 'linux', happyCliVersion: '0.3.0', happyHomeDir: '/home/test/.happier', homeDir: '/home/test' },
        access: { role: 'manage', custodian: { accountId: 'owner', displayName: 'Owner' }, resourceMode: 'plain', accessState: 'ready' },
    });
    await publishMachineInventoryForTest({ serverId, accountId: 'owner' }, [machine]);
    const replies: Array<ReturnType<typeof createDeferred<unknown>>> = [];
    network.rpc.mockImplementation(async ({ method, payload }: { method: string; payload: { since?: number } }) => {
        if (method === RPC_METHODS.DAEMON_GUARD_WATCH && payload.since !== undefined) return new Promise(() => {});
        if (method !== RPC_METHODS.DAEMON_GUARD_WATCH) throw new Error(`unexpected ${method}`);
        const reply = createDeferred<unknown>(); replies.push(reply);
        const view = await reply.promise;
        return { changed: true, since: 0, view };
    });
    const hook = await renderHook(({ online }: { online: boolean }) => useMachineGuardView({ serverId, machineId: 'machine', online }), { initialProps: { online: true } });
    await act(async () => { await vi.waitFor(() => expect({ reads: replies.length, status: hook.getCurrent().status }).toEqual({ reads: 1, status: 'loading' })); });
    expect(hook.getCurrent()).toMatchObject({ status: 'loading', pending: true, offline: false, view: null, receivedAtMs: null,
        on: null, settings: { policy: { guard: { memoryGuard: { enabled: false } } } } });
    const disabledGuard = MachineResourcesPolicyV1Schema.parse({ v: 1, guard: { idleSessions: { enabled: false } } }).guard;
    await act(async () => { replies[0]!.resolve(createMachineGuardViewFixture({ policy: disabledGuard })); });
    await act(async () => { await vi.waitFor(() => expect(hook.getCurrent().status).toBe('ready')); });
    const last = hook.getCurrent();
    expect(last.on).toBe(false);
    // A newer setting is intent, not proof that the retained daemon execution view applied it.
    const updatedMachine = { ...machine, metadataVersion: 2,
        metadata: { ...machine.metadata!, resourcesPolicyV1: MachineResourcesPolicyV1Schema.parse({ v: 1, guard: { memoryGuard: { enabled: true } } }) } };
    await act(async () => { await publishMachineInventoryForTest({ serverId, accountId: 'owner' }, [updatedMachine]); });
    expect(hook.getCurrent()).toMatchObject({ on: false, settings: { revision: 2, policy: { guard: { memoryGuard: { enabled: true } } } } });
    await act(async () => { last.retry(); });
    await act(async () => { await vi.waitFor(() => expect(replies).toHaveLength(2)); });
    expect(hook.getCurrent()).toMatchObject({ status: 'ready', pending: true, on: false, receivedAtMs: last.receivedAtMs });
    expect(hook.getCurrent().view).toBe(last.view);
    await act(async () => { replies[1]!.reject(new Error('Machine unavailable')); });
    await act(async () => { await vi.waitFor(() => expect(hook.getCurrent().status).toBe('error')); });
    expect(hook.getCurrent()).toMatchObject({ pending: false, on: false, receivedAtMs: last.receivedAtMs });
    expect(hook.getCurrent().view).toBe(last.view);
    await act(async () => { hook.getCurrent().retry(); });
    await act(async () => { await vi.waitFor(() => expect(replies).toHaveLength(3)); });
    await act(async () => { await publishMachineInventoryForTest({ serverId, accountId: 'owner' },
        [{ ...updatedMachine, active: false, activeAt: Date.now() + 1 }]); });
    await hook.rerender({ online: false });
    expect(hook.getCurrent()).toMatchObject({ offline: true, pending: false, on: false, receivedAtMs: last.receivedAtMs });
    expect(hook.getCurrent().view).toBe(last.view);
    await act(async () => { replies[2]!.resolve(createMachineGuardViewFixture({ policyRevision: 2 })); });
    expect(hook.getCurrent().view).toBe(last.view);
    await hook.unmount();
});

it('keeps a failed initial daemon view unknown even when the synced rule is enabled', async () => {
    const serverId = await home.addHome({ name: 'Guard failed', serverUrl: 'https://guard-failed.test', serverIdentityId: 'srv_guard_failed', accountId: 'owner' });
    home.answer(serverId, '/v2/account/settings', { body: { content: { t: 'plain', v: {} }, version: 1 } });
    storage.setState({ machines: {}, machineListByServerId: { [serverId]: [createAnsweredMachineFixture({
        id: 'machine', activeAt: Date.now(), storageMode: 'plain', isShared: false,
        metadata: { host: 'Guard machine', platform: 'linux', happyCliVersion: '0.3.0', happyHomeDir: '/home/test/.happier', homeDir: '/home/test',
            resourcesPolicyV1: MachineResourcesPolicyV1Schema.parse({ v: 1, guard: { memoryGuard: { enabled: true } } }) },
    })] }, machineListStatusByServerId: { [serverId]: 'idle' } });
    network.rpc.mockRejectedValue(new Error('Request failed'));
    const hook = await renderHook(() => useMachineGuardView({ serverId, machineId: 'machine' }));
    await act(async () => { await vi.waitFor(() => expect(hook.getCurrent().status).toBe('error')); });
    expect(hook.getCurrent()).toMatchObject({ view: null, on: null, pending: false, receivedAtMs: null,
        settings: { policy: { guard: { memoryGuard: { enabled: true } } } } });
    await hook.unmount();
});

it('keeps every other machine\'s Activity read and watch when one machine of the fleet goes offline', async () => {
    const serverId = await home.addHome({ name: 'Activity fleet', serverUrl: 'https://activity-fleet.test',
        serverIdentityId: 'srv_activity_fleet', accountId: 'owner', currentAccount: true });
    home.answer(serverId, '/v2/account/settings', { body: { content: { t: 'plain', v: {} }, version: 1 } });
    // Home-owned presence: a legacy row stays online for its heartbeat grace whatever its active flag says.
    const machine = (id: string) => createAnsweredMachineFixture({ id, presenceProtocolVersion: 1, activeAt: Date.now(), storageMode: 'plain', isShared: false,
        metadata: { host: id, platform: 'linux', happyCliVersion: '0.3.0', happyHomeDir: '/home/test/.happier', homeDir: '/home/test' },
        access: { role: 'manage', custodian: { accountId: 'owner', displayName: 'Owner' }, resourceMode: 'plain', accessState: 'ready' } });
    await publishMachineInventoryForTest({ serverId, accountId: 'owner' }, ['a', 'b', 'c'].map(machine));
    const list = { entries: [], counts: { stopped: 0, cleanedUp: 0, needsLook: 0, others: 0 }, asOf: 1000 };
    const reads: string[] = [];
    network.rpc.mockImplementation(async ({ method, machineId, payload }: { method: string; machineId?: string; payload: { since?: number } }) => {
        if (method === RPC_METHODS.MACHINES_GUARD_ACTIVITY_LIST) { reads.push(String(machineId)); return list; }
        if (method === RPC_METHODS.DAEMON_GUARD_ACTIVITY_WATCH && payload.since === undefined) {
            reads.push(String(machineId)); return { changed: true, since: 0, list };
        }
        if (method === RPC_METHODS.DAEMON_GUARD_ACTIVITY_WATCH) return new Promise(() => {});
        throw new Error(`unexpected ${method}`);
    });
    const hook = await renderHook(() => useMachinesGuardActivity({ serverId, machineIds: ['a', 'b', 'c'], range: '7d', filter: 'all' }));
    await act(async () => { await vi.waitFor(() => expect(hook.getCurrent().map(entry => entry.status)).toEqual(['ready', 'ready', 'ready'])); });
    const settled = hook.getCurrent();
    reads.length = 0;
    // Presence of one machine flips (a flapping or sleeping Machine). Its own read stops; a and b are untouched.
    await act(async () => { await publishMachineInventoryForTest({ serverId, accountId: 'owner' },
        [machine('a'), machine('b'), { ...machine('c'), active: false, activeAt: Date.now() + 1 }]); });
    await act(async () => { await vi.waitFor(() => expect(hook.getCurrent()[2]!.offline).toBe(true)); });
    expect({ reads, statuses: hook.getCurrent().map(entry => entry.status) }).toEqual({ reads: [], statuses: ['ready', 'ready', 'ready'] });
    expect(hook.getCurrent()[0]!.list).toBe(settled[0]!.list);
    await hook.unmount();
});

it('names a Session as the Session list does, and only one this device lists', async () => {
    const serverId = await home.addHome({ name: 'Guard names', serverUrl: 'https://guard-names.test', serverIdentityId: 'srv_guard_names',
        accountId: 'owner', currentAccount: true });
    home.answer(serverId, '/v2/account/settings', { body: { content: { t: 'plain', v: {} }, version: 1 } });
    await publishMachineInventoryForTest({ serverId, accountId: 'owner' }, [createAnsweredMachineFixture({
        id: 'machine', presenceProtocolVersion: 1, activeAt: Date.now(), storageMode: 'plain', isShared: false,
        metadata: { host: 'Guard machine', platform: 'linux', happyCliVersion: '0.3.0', happyHomeDir: '/home/test/.happier', homeDir: '/home/test' },
        access: { role: 'manage', custodian: { accountId: 'owner', displayName: 'Owner' }, resourceMode: 'plain', accessState: 'ready' },
    })]);
    storage.setState(state => ({ sessionListRowsByServerId: { ...state.sessionListRowsByServerId, [serverId]: {
        listed: createSessionListRenderableSessionFixture({ id: 'listed', serverId, metadata: { path: '/kitchen', host: 'h', name: 'Measure the long wall' } }),
    } } }));
    const stopped = (sessionId: string) => ({ v: 1 as const, id: `stop-${sessionId}`, at: 1, kind: 'stopped_session' as const, rule: 'idle_sessions' as const,
        outcome: 'done' as const, attribution: { kind: 'unknown' as const }, subject: { kind: 'session' as const, sessionId, title: null } });
    const base = createMachineGuardViewFixture();
    const candidate = (sessionId: string) => ({ ref: `process-${sessionId}`, kind: 'session' as const, label: null, sessionId, qualifier: 'idle', footprintBytes: 1 });
    const view = createMachineGuardViewFixture({
        ladder: { ...base.ladder, steps: base.ladder.steps.map(step => step.rung === 'idleSessions'
            ? { ...step, candidates: [candidate('listed'), candidate('elsewhere')] } : step) },
        idle: ['listed', 'elsewhere'].map(sessionRef => ({ sessionRef, title: null, agentId: 'claude', status: 'not_yet' as const, idleMs: 1 })),
        recentActivity: [stopped('listed'), stopped('elsewhere')],
    });
    const list = { entries: view.recentActivity, counts: { stopped: 2, cleanedUp: 0, needsLook: 0, others: 0 }, asOf: 2 };
    network.rpc.mockImplementation(async ({ method, payload }: { method: string; payload: { since?: number } }) => {
        if (payload.since !== undefined) return new Promise(() => {});
        return method === RPC_METHODS.DAEMON_GUARD_WATCH ? { changed: true, since: 1, view } : { changed: true, since: 1, list };
    });
    const query = { serverId, range: '7d', filter: 'all' } as const;
    const machineIds = ['machine'];
    const hook = await renderHook(() => ({
        view: useMachineGuardView({ serverId, machineId: 'machine' }).view,
        one: useMachineGuardActivity({ ...query, machineId: 'machine' }).list,
        fleet: useMachinesGuardActivity({ ...query, machineIds })[0]?.list,
    }));
    const titles = (entries: typeof view.recentActivity | undefined) => entries?.map(entry => entry.subject?.kind === 'session' ? entry.subject.title : undefined);
    const names = ['Measure the long wall', null];
    await act(async () => { await vi.waitFor(() => { const read = hook.getCurrent(); expect({
        ladder: read.view?.ladder.steps.find(step => step.rung === 'idleSessions')?.candidates.map(row => row.label),
        idle: read.view?.idle.map(row => row.title), recent: titles(read.view?.recentActivity),
        one: titles(read.one?.entries), fleet: titles(read.fleet?.entries),
    }).toEqual({ ladder: names, idle: names, recent: names, one: names, fleet: names }); }); });
    await hook.unmount();
});
