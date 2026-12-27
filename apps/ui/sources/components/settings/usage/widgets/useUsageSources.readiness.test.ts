import * as React from 'react';
import { AppState, Platform, type AppStateStatus } from 'react-native';
import { afterEach, expect, it, onTestFinished, vi } from 'vitest';
import { SOCKET_RPC_EVENTS } from '@happier-dev/protocol/socketRpc';
import { act, renderHook, standardCleanup } from '@/dev/testkit';
import { installRealActionExecutorModuleLoader } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { createProviderSettingsAccountHarness, createProviderSettingsHarness } from '@/dev/testkit/harness/providerSettingsHarness';
import { configureConnectedServerSocketBoundary, installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { publishHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';

// The system tells the App whether anybody can see it: tests hide and show it.
const appStateListeners = new Set<(state: AppStateStatus) => void>();
vi.spyOn(AppState, 'addEventListener').mockImplementation((_event, listener) => {
    appStateListeners.add(listener as (state: AppStateStatus) => void);
    return { remove: () => appStateListeners.delete(listener as (state: AppStateStatus) => void) } as never;
});
const appWindow = { show(shown: boolean) {
    const state = shown ? 'active' : 'background';
    Object.assign(AppState, { currentState: state });
    for (const listener of appStateListeners) listener(state);
} };

const account = createProviderSettingsAccountHarness();
let reads = 0;
let discoveryReads = 0;
let statusReads = 0;
let machineAnswers = true;
// Only the daemon Socket transport is replaced; mounted credential resolution,
// Action admission, scoped Machine RPC and source parsing all remain real.
installDisconnectedServerSocketBoundary(socket => {
    configureConnectedServerSocketBoundary(socket);
    socket.emitWithAck = vi.fn<typeof socket.emitWithAck>(async (event: string, payload: unknown) => {
        if (event !== SOCKET_RPC_EVENTS.CALL) return { v: 1, ok: true, admittedSessionIds: [] };
        if (!payload || typeof payload !== 'object' || !('method' in payload)
            || typeof payload.method !== 'string' || !('params' in payload)) throw new Error('Invalid Socket request');
        if (payload.method.endsWith(':usage.sources.discover')) discoveryReads++;
        else if (payload.method.endsWith(':usage.sources.get')) statusReads++;
        else throw new Error('Unexpected Machine RPC');
        reads++;
        if (!machineAnswers) throw new Error('Machine connection lost');
        return { ok: true, result: { sources: [] } };
    });
});
const { useChosenUsageMachines, useUsageSourcesController } = await import('./useUsageSources');

afterEach(async () => {
    machineAnswers = true;
    await standardCleanup();
    await account.reset();
});

it.each([2, 20])('keeps Sources current while shown and releases inventory readers while parked, with %i other computers', async count => {
    onTestFinished(await installRealActionExecutorModuleLoader());
    const { PluginSurfaceFocusEligibilityProvider } = await import('@/components/ui/presentation/PluginSurfaceFocusEligibility');
    const { getStorage } = await import('@/sync/domains/state/storage');
    const activity = await import('@/sync/domains/machines/machineActivity');
    const reachability = await import('@/sync/domains/machines/reachability/machineReachability');
    const { OS } = Platform;
    Object.assign(Platform, { OS: 'android' });
    onTestFinished(() => { appWindow.show(true); Object.assign(Platform, { OS }); });
    appWindow.show(true);
    const primary = createProviderSettingsHarness().state.machines[0]!;
    const others = Array.from({ length: count }, (_, index) => createMachineFixture({
        id: `other-${index}`, active: true, activeAt: Date.now(), metadataVersion: 1,
    }));
    await account.restore({ machines: [primary, ...others], currentAccount: true });
    const lifetime = captureActiveServerAccountScopeLifetime();
    if (!lifetime) throw new Error('Expected mounted usage Account');
    const { scope } = lifetime;

    const live = { activity: 0, reachability: 0 };
    function hold(key: keyof typeof live, stop: () => void) {
        live[key]++;
        return () => { live[key]--; stop(); };
    }
    const subscribeActivity = activity.subscribeMachineActivity;
    const subscribeReachability = reachability.subscribeMachineRequestReachability;
    const activitySpy = vi.spyOn(activity, 'subscribeMachineActivity').mockImplementation((...args) => hold('activity', subscribeActivity(...args)));
    const reachabilitySpy = vi.spyOn(reachability, 'subscribeMachineRequestReachability')
        .mockImplementation((...args) => hold('reachability', subscribeReachability(...args)));
    onTestFinished(() => { activitySpy.mockRestore(); reachabilitySpy.mockRestore(); });

    let active = true;
    let presentationActive = true;
    let redraws = 0;
    const allMachines: readonly string[] = [];
    const hook = await renderHook(() => {
        redraws++;
        const chosen = useChosenUsageMachines(scope, allMachines);
        const { snapshot } = useUsageSourcesController({ machineId: primary.id, lifetime, discoverWhileOnline: true });
        return { chosen, snapshot };
    }, { wrapper: ({ children }) => React.createElement(PluginSurfaceFocusEligibilityProvider, { active, presentationActive, children }) });
    await vi.waitFor(() => expect(hook.getCurrent().snapshot).toMatchObject({ loaded: true, pending: [] }));

    let revision = 1;
    const sweep = async (label: string) => {
        const atStart = { ...live };
        const start = { redraws, reads, activityStarts: activitySpy.mock.calls.length, reachabilityStarts: reachabilitySpy.mock.calls.length };
        revision++;
        for (const [index, row] of others.entries()) await act(async () => {
            others[index] = { ...row, metadataVersion: revision, metadata: { ...row.metadata!, displayName: `${label}-${index}` } };
            getStorage().getState().applyMachines([others[index]!], false, {
                sourceServerId: scope.serverId, sourceAccountId: scope.accountId,
            });
            const observe = revision % 2 === 0 ? reachability.recordMachineRequestFailed : reachability.recordMachineRequestSucceeded;
            observe({ ...scope, machineId: row.id });
        });
        return { atStart, redraws: redraws - start.redraws, requests: reads - start.reads,
            activityStarts: activitySpy.mock.calls.length - start.activityStarts,
            reachabilityStarts: reachabilitySpy.mock.calls.length - start.reachabilityStarts };
    };

    const visible = await sweep('visible');
    active = false;
    await hook.rerender();
    const unfocused = await sweep('unfocused');
    presentationActive = false;
    await hook.rerender();
    const hidden = await sweep('hidden');
    presentationActive = true;
    await hook.rerender();
    expect(hook.getCurrent().chosen.machines.find(row => row.id === others[0]!.id)?.metadata?.displayName).toBe('hidden-0');
    await act(async () => appWindow.show(false));
    const parked = await sweep('parked');
    const beforeConnect = reads;
    await act(async () => publishHomeAccountChange(scope.serverId, undefined, { source: 'connected', changesCatchUp: true }));
    const reconnect = reads - beforeConnect;
    await act(async () => appWindow.show(true));
    expect(hook.getCurrent().chosen.machines.find(row => row.id === others[0]!.id)?.metadata?.displayName).toBe('parked-0');
    await vi.waitFor(() => {
        expect(reads - beforeConnect).toBe(1);
        expect(hook.getCurrent().snapshot.pending).toEqual([]);
    });
    console.info('Usage Sources demand', JSON.stringify({ count, visible, unfocused, hidden, parked, reconnect, return: reads - beforeConnect }));
    expect(visible).toMatchObject({ atStart: { activity: count + 1, reachability: 1 }, requests: 0 });
    expect(unfocused).toMatchObject({ atStart: { activity: count + 1, reachability: 1 }, requests: 0 });
    expect(visible.redraws).toBeGreaterThanOrEqual(count);
    expect(unfocused.redraws).toBeGreaterThanOrEqual(count);
    const idle = { atStart: { activity: 0, reachability: 0 }, redraws: 0, requests: 0, activityStarts: 0, reachabilityStarts: 0 };
    expect.soft(hidden).toEqual(idle);
    expect(parked).toEqual(idle);
    expect(reconnect).toBe(0);
    await hook.unmount();
});

it('starts each Sources revisit only after mounted Account binding, without a false machine failure or extra read', async () => {
    onTestFinished(await installRealActionExecutorModuleLoader());
    const rpc = createProviderSettingsHarness();
    await account.restore({ machines: rpc.state.machines, currentAccount: true });
    const lifetime = captureActiveServerAccountScopeLifetime();
    expect(lifetime).not.toBeNull();
    reads = 0;
    const failures: string[] = [];
    let attempts = 0;
    for (let visit = 0; visit < 2; visit++) {
        const hook = await renderHook(() => {
            const result = useUsageSourcesController({ machineId: 'machine-a', lifetime });
            React.useEffect(() => {
                const controller = result.controller;
                if (!controller || !result.ready) return;
                const unsubscribe = controller.subscribe(() => {
                    const snapshot = controller.getSnapshot();
                    if (snapshot.machineReadError) failures.push(snapshot.machineReadError.errorCode);
                });
                attempts++;
                void controller.discover();
                return unsubscribe;
            }, [result.controller, result.ready]);
            if (result.snapshot.machineReadError) failures.push(result.snapshot.machineReadError.errorCode);
            return result;
        });
        await act(async () => {
            await vi.waitFor(() => expect(hook.getCurrent().snapshot.loaded).toBe(true));
            await vi.waitFor(() => expect(reads).toBe(visit + 1));
        });
        expect(failures).toEqual([]);
        expect(attempts, 'One admitted source read per arrival, including before credential binding settles').toBe(visit + 1);
        expect(hook.getCurrent().snapshot.error).toBeNull();
        await hook.unmount();
    }
    expect(reads).toBe(2);
});


it('shares one discovery and one published update across aligned placements until the last retires', async () => {
    onTestFinished(await installRealActionExecutorModuleLoader());
    const rpc = createProviderSettingsHarness();
    await account.restore({ machines: rpc.state.machines, currentAccount: true });
    const lifetime = captureActiveServerAccountScopeLifetime();
    expect(lifetime).not.toBeNull();
    discoveryReads = 0;
    statusReads = 0;
    const mount = () => renderHook(() => useUsageSourcesController({
        machineId: 'machine-a', lifetime, discoverWhileOnline: true,
    }));
    const first = await mount();
    const second = await mount();
    await vi.waitFor(() => {
        expect(first.getCurrent().snapshot.loaded).toBe(true);
        expect(second.getCurrent().snapshot.loaded).toBe(true);
    });
    const initial = discoveryReads;
    const publish = () => publishHomeAccountChange(lifetime!.scope.serverId, [], {
        usageSourcesMachineIds: ['machine-a'],
    });
    await act(async () => { publish(); });
    await vi.waitFor(() => {
        expect(statusReads).toBeGreaterThan(0);
        expect(first.getCurrent().snapshot.pending).toEqual([]);
        expect(second.getCurrent().snapshot.pending).toEqual([]);
    });
    const shared = statusReads;
    await first.unmount();
    await act(async () => { publish(); });
    await vi.waitFor(() => {
        expect(statusReads).toBeGreaterThan(shared);
        expect(second.getCurrent().snapshot.pending).toEqual([]);
    });
    const surviving = statusReads - shared;
    await second.unmount();
    await act(async () => { publish(); });
    expect({ initial, shared, surviving, retired: statusReads - shared - surviving }).toEqual({
        initial: 1, shared: 1, surviving: 1, retired: 0,
    });
});

it.each([{ os: Platform.OS, hidden: 0, back: 1 }, { os: 'ios', hidden: 3, back: 3 }])(
    'reads Sources $hidden times while the window is hidden, and $back in all once it is shown again ($os)', async expected => {
    onTestFinished(await installRealActionExecutorModuleLoader());
    const { OS } = Platform;
    onTestFinished(() => { appWindow.show(true); Object.assign(Platform, { OS }); });
    Object.assign(Platform, { OS: expected.os });
    const rpc = createProviderSettingsHarness();
    await account.restore({ machines: rpc.state.machines, currentAccount: true });
    const lifetime = captureActiveServerAccountScopeLifetime();
    const hook = await renderHook(() => useUsageSourcesController({ machineId: 'machine-a', lifetime, discoverWhileOnline: true }));
    await vi.waitFor(() => expect(hook.getCurrent().snapshot).toMatchObject({ loaded: true, pending: [] }));
    const shown = reads;
    await act(async () => { appWindow.show(false); });
    for (let change = 0; change < 3; change++) await act(async () => {
        publishHomeAccountChange(lifetime!.scope.serverId, [], { usageSourcesMachineIds: ['machine-a'] });
    });
    const hidden = reads - shown;
    await act(async () => { appWindow.show(true); });
    await vi.waitFor(() => expect(reads - shown).toBe(expected.back));
    await vi.waitFor(() => expect(hook.getCurrent().snapshot.pending).toEqual([]));
    expect({ hidden, back: reads - shown }).toEqual({ hidden: expected.hidden, back: expected.back });
    await hook.unmount();
});

it('reads a computer again once the Home connects when its first read failed, and only then', async () => {
    onTestFinished(await installRealActionExecutorModuleLoader());
    const rpc = createProviderSettingsHarness();
    await account.restore({ machines: rpc.state.machines, currentAccount: true });
    const lifetime = captureActiveServerAccountScopeLifetime();
    expect(lifetime).not.toBeNull();
    discoveryReads = 0;
    statusReads = 0;
    machineAnswers = false;
    const hook = await renderHook(() => useUsageSourcesController({
        machineId: 'machine-a', lifetime, discoverWhileOnline: true,
    }));
    await vi.waitFor(() => expect(hook.getCurrent().snapshot.machineReadError).not.toBeNull());
    const failed = discoveryReads;
    machineAnswers = true;
    // The page's first connection: nothing was missed while away, but this computer still has no answer.
    const connect = () => act(async () => { publishHomeAccountChange(lifetime!.scope.serverId, undefined,
        { source: 'connected', changesCatchUp: true, firstConnect: true }); });
    await connect();
    await vi.waitFor(() => expect(hook.getCurrent().snapshot).toMatchObject({ loaded: true, machineReadError: null, pending: [] }));
    await connect();
    expect({ retried: discoveryReads - failed, statusReads }).toEqual({ retried: 1, statusReads: 0 });
    await hook.unmount();
});

it('projects one chosen computer only when its own facts or displayed name change among 20 computers', async () => {
    const { getStorage } = await import('@/sync/domains/state/storage');
    const machines = Array.from({ length: 20 }, (_, index) => createMachineFixture({
        id: `source-machine-${index}`, metadataVersion: 1,
        metadata: { ...createProviderSettingsHarness().state.machines[0]!.metadata!, displayName: `Computer ${index}` },
    }));
    await account.restore({ machines, currentAccount: true });
    const scope = captureActiveServerAccountScopeLifetime()!.scope;
    const ids = [machines[0]!.id];
    let projections = 0;
    const hook = await renderHook(() => {
        const { machines: chosen, names } = useChosenUsageMachines(scope, ids);
        return React.useMemo(() => {
            projections++;
            return names.get(chosen[0]!.id);
        }, [chosen, names]);
    });
    const first = hook.getCurrent();
    expect(first).toBe('Computer 0');
    const settled = projections;
    const peer = machines[1]!;
    const apply = (metadata: typeof peer.metadata, metadataVersion: number) => act(async () => {
        getStorage().getState().applyMachines([{ ...peer, metadata, metadataVersion }], false,
            { sourceServerId: scope.serverId, sourceAccountId: scope.accountId });
    });
    await apply({ ...peer.metadata!, homeDir: '/different/home' }, 2);
    expect.soft(projections - settled).toBe(0);
    const beforeRename = projections;
    await apply({ ...peer.metadata!, displayName: 'Computer 0' }, 3);
    expect(hook.getCurrent()).not.toBe(first);
    expect(projections - beforeRename).toBe(1);
    await hook.unmount();
});
