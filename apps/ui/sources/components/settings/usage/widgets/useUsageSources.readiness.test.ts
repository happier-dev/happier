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
const { useUsageSourcesController } = await import('./useUsageSources');

afterEach(async () => {
    machineAnswers = true;
    await standardCleanup();
    await account.reset();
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
