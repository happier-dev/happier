import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDeferred, flushHookEffects, renderHook } from '@/dev/testkit';
import type { createReactNativeAppStateEmitter } from '@/dev/testkit/mocks/reactNative';
import { RPC_ERROR_CODES, RpcError } from '@happier-dev/protocol/rpcErrors';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { formatHappierDataBytes } from '@happier-dev/plugin-ui/presentation';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { configureConnectedServerSocketBoundary, installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';

const boundary = vi.hoisted(() => ({
    rpc: vi.fn<(input: { method: string; payload: unknown; serverId?: string | null; machineId?: string; signal?: AbortSignal; onDispatched?: () => void }) => Promise<unknown>>(),
    appState: null as ReturnType<typeof createReactNativeAppStateEmitter> | null,
    focused: true,
    presented: true,
    visibility: 'visible',
}));
const documentBoundary = new EventTarget();
Object.defineProperty(documentBoundary, 'visibilityState', { get: () => boundary.visibility });
// Visibility is the DOM boundary under test; this native harness has no mounted web root.
Object.defineProperty(documentBoundary, 'getElementById', { value: () => null });
vi.mock('react-native', async () => {
    const { createReactNativeAppStateEmitter, createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    boundary.appState = createReactNativeAppStateEmitter('active');
    return createReactNativeWebMock({ AppState: boundary.appState.appState });
});
// The recycler is a native layout boundary; this renderer has no browser DOM.
vi.mock('@legendapp/list/react-native', async () => {
    const { createLegendListModuleMock } = await import('@/dev/testkit/mocks/legendList');
    return createLegendListModuleMock({ renderItems: true, memoizeItems: true });
});
// The real encrypted/scoped RPC transport is the external boundary; all subscription logic stays real.
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', () => ({
    machineRpcWithServerScope: (input: Parameters<typeof boundary.rpc>[0]) => {
        // Exercise the real stream-to-watch compatibility decision for an older daemon.
        if (input.method === RPC_METHODS.DAEMON_MACHINE_LIVE_STREAM_SOURCE_ADMIT) {
            return Promise.resolve({ protocolVersion: 1, result: { ok: false, reasonCode: 'stream_unsupported' } });
        }
        const reply = boundary.rpc(input);
        input.onDispatched?.();
        return reply;
    },
}));
vi.mock('expo-router/build/react-navigation/native/index', async () => {
    const { createReactNavigationNativeMock } = await import('@/dev/testkit/mocks/reactNavigation');
    return { ...createReactNavigationNativeMock(), useIsFocused: () => boundary.focused };
});

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
installDisconnectedServerSocketBoundary(socket => {
    socket.id = 'resource-hooks-viewer';
    configureConnectedServerSocketBoundary(socket);
});
// Cold app-entry registration belongs to collection, after installing physical boundaries.
// Per-case setup below still restores the real singleton after each Home reset.
await loadSyncSingletonForTests();
let homeA = '';
let homeB = '';

describe('machine resource visibility and demand', () => {
    beforeEach(async () => {
        await homes.reset();
        await loadSyncSingletonForTests();
        homeA = await homes.addHome({ name: 'Home A', serverUrl: 'https://resource-home-a.test', accountId: 'owner', currentAccount: true });
        homeB = await homes.addHome({ name: 'Home B', serverUrl: 'https://resource-home-b.test', accountId: 'owner-b', currentAccount: true });
        boundary.visibility = 'visible';
        boundary.presented = true;
        vi.stubGlobal('document', documentBoundary);
        await import('./machineRpc');
        boundary.appState?.emit('active');
    });
    afterEach(async () => {
        const { machineResourceStore } = await import('./machineResourceStore');
        machineResourceStore.reset();
        boundary.rpc.mockReset();
        boundary.appState?.emit('active');
        boundary.focused = true;
        const { storage } = await import('@/sync/domains/state/storageStore');
        storage.setState({ machines: {}, machineListByServerId: {}, machineListStatusByServerId: {} });
        await homes.reset();
        vi.unstubAllGlobals();
    });


    it('bounds mounted row demand through the physical viewport and withdraws it when scrolled away', async () => {
        const { MachineResourceLiveDemand } = await import('./useMachineResourceLiveDemand');
        const { renderScreen } = await import('@/dev/testkit/render/renderScreen');
        const { PluginUiScrollActivityProvider } = await import('@happier-dev/plugin-ui/advanced');
        const { createNearViewportTracker } = await import('@/components/widgets/nearViewport');
        const root = { getBoundingClientRect: () => ({ x: 0, y: 0, left: 0, top: 0, width: 400, height: 100 }) };
        const row = { current: { getBoundingClientRect: () => ({ x: 0, y: 500, left: 0, top: 500, width: 400, height: 40 }) } };
        const tracker = createNearViewportTracker({ quantum: 40, initialViewportHeight: 100, readContentNode: () => root });
        const pending = createDeferred<unknown>();
        let watchSignal: AbortSignal | undefined;
        boundary.rpc.mockImplementation(async input => {
            if (input.method === 'daemon.vitals.watch') { watchSignal = input.signal; return pending.promise; }
            return { state: 'reporting', sample: null, series5m: { cpu: [], memory: [], networkRx: [], networkTx: [] } };
        });
        const screen = await renderScreen(React.createElement(PluginUiScrollActivityProvider, { tracker },
            React.createElement(MachineResourceLiveDemand, {
                machineKeys: [{ serverId: homeA, machineId: 'machine-a' }], detail: 'summary', viewportRef: row,
            })));
        try {
            await flushHookEffects({ cycles: 20 });
            expect(boundary.rpc).not.toHaveBeenCalled();
            // The DOM boundary fixture supplies only the scroll fields this native event adapter reads.
            await act(async () => tracker.onScroll({ nativeEvent: { contentOffset: { x: 0, y: 480 } } } as never));
            await waitForHomeGovernance(() => expect(watchSignal).toBeDefined());
            expect(boundary.rpc.mock.calls.filter(([input]) => input.method === 'machines.vitals.get')).toHaveLength(1);
            await act(async () => tracker.onScroll({ nativeEvent: { contentOffset: { x: 0, y: 0 } } } as never));
            expect(watchSignal?.aborted).toBe(true);
            const count = boundary.rpc.mock.calls.length;
            await flushHookEffects({ cycles: 20 });
            expect(boundary.rpc).toHaveBeenCalledTimes(count);
        } finally { pending.resolve({ changed: false }); await screen.unmount(); }
    });

    it('measures a retained meter mark only while demand is enabled and withdraws it when offscreen', async () => {
        const { MachineResourceLiveDemand } = await import('./useMachineResourceLiveDemand');
        const { renderScreen } = await import('@/dev/testkit/render/renderScreen');
        const { PluginUiScrollActivityProvider } = await import('@happier-dev/plugin-ui/advanced');
        const { createNearViewportTracker } = await import('@/components/widgets/nearViewport');
        const { createAnsweredMachineFixture } = await import('@/dev/testkit/fixtures/machineFixtures');
        await publishMachineInventoryForTest({ serverId: homeA, accountId: 'owner' }, [
            createAnsweredMachineFixture({ id: 'machine-a', active: true, activeAt: Date.now(), daemonStateVersion: 1 }),
        ]);
        let shellReads = 0;
        const root = { getBoundingClientRect: () => {
            shellReads++;
            return { left: 0, top: 0, width: 400, height: 500 };
        } };
        let markReads = 0;
        const mark = { current: { getBoundingClientRect: () => {
            markReads++;
            return { left: 0, top: 0, width: 20, height: 20 };
        } } };
        const tracker = createNearViewportTracker({ quantum: 40, initialViewportHeight: 100, readContentNode: () => root });
        const pending = createDeferred<unknown>();
        let read: AbortSignal | undefined;
        let onLayout = () => {};
        boundary.rpc.mockImplementation(async input => {
            if (input.method === 'machines.vitals.get') { read = input.signal; return pending.promise; }
            return { state: 'reporting', sample: null, series5m: { cpu: [], memory: [], networkRx: [], networkTx: [] } };
        });
        const body = (enabled: boolean) => <PluginUiScrollActivityProvider tracker={tracker}>
            <MachineResourceLiveDemand machineKeys={[{ serverId: homeA, machineId: 'machine-a' }]} detail="summary" enabled={enabled} viewportRef={mark}>
                {measure => { onLayout = measure; return 'retained mark'; }}
            </MachineResourceLiveDemand>
        </PluginUiScrollActivityProvider>;
        const screen = await renderScreen(body(false));
        try {
            const attach = markReads;
            await act(async () => { tracker.invalidateLayout(); await tracker.measureSpan(root); onLayout(); });
            expect({ attach, layout: markReads - attach, shell: shellReads }).toEqual({ attach: 0, layout: 0, shell: 2 });
            expect(boundary.rpc).not.toHaveBeenCalled();
            await screen.update(body(true));
            await waitForHomeGovernance(() => expect(read).toBeDefined());
            expect(markReads).toBeGreaterThan(0);
            await act(async () => tracker.onScroll({ nativeEvent: { contentOffset: { x: 0, y: 480 } } } as never));
            expect(read?.aborted).toBe(true);
        } finally { pending.resolve({ changed: false }); await screen.unmount(); }
    });

    it('remeasures a live meter when its row moves without changing the scroll extent', async () => {
        const { MachineResourceLiveDemand } = await import('./useMachineResourceLiveDemand');
        const { renderScreen } = await import('@/dev/testkit/render/renderScreen');
        const { PluginUiScrollActivityProvider } = await import('@happier-dev/plugin-ui/advanced');
        const { createNearViewportTracker } = await import('@/components/widgets/nearViewport');
        let top = 0;
        const root = { getBoundingClientRect: () => ({ left: 0, top: 0, width: 400, height: 100 }) };
        const row = { current: { getBoundingClientRect: () => ({ left: 0, top, width: 400, height: 40 }) } };
        const tracker = createNearViewportTracker({ quantum: 40, initialViewportHeight: 100, readContentNode: () => root });
        const pending = createDeferred<unknown>();
        let watchSignal: AbortSignal | undefined;
        let onLayout = () => {};
        boundary.rpc.mockImplementation(async input => {
            if (input.method === 'daemon.vitals.watch') { watchSignal = input.signal; return pending.promise; }
            return { state: 'reporting', sample: null, series5m: { cpu: [], memory: [], networkRx: [], networkTx: [] } };
        });
        const screen = await renderScreen(<PluginUiScrollActivityProvider tracker={tracker}>
            <MachineResourceLiveDemand machineKeys={[{ serverId: homeA, machineId: 'machine-a' }]} detail="summary" viewportRef={row}>
                {measure => { onLayout = measure; return null; }}
            </MachineResourceLiveDemand>
        </PluginUiScrollActivityProvider>);
        try {
            await waitForHomeGovernance(() => expect(watchSignal).toBeDefined());
            await act(async () => { top = 500; onLayout(); });
            expect(watchSignal?.aborted).toBe(true);
            const count = boundary.rpc.mock.calls.length;
            await flushHookEffects({ cycles: 20 });
            expect(boundary.rpc).toHaveBeenCalledTimes(count);
        } finally { pending.resolve({ changed: false }); await screen.unmount(); }
    });

    it('shares one live summary for the session chooser columns and releases it on close', async () => {
        const { NewSessionMachineSelectionContent } = await import('@/components/sessions/new/components/NewSessionMachineSelectionContent');
        const { renderScreen } = await import('@/dev/testkit/render/renderScreen');
        const { createAnsweredMachineFixture } = await import('@/dev/testkit/fixtures/machineFixtures');
        const { storage } = await import('@/sync/domains/state/storageStore');
        const machine = { ...createAnsweredMachineFixture({ id: 'chooser-machine', active: true, activeAt: Date.now() }),
            serverId: homeA, serverName: 'Home A' };
        storage.setState({ machineListByServerId: { [homeA]: [machine] }, machineListStatusByServerId: { [homeA]: 'idle' } });
        const pending = createDeferred<unknown>();
        let watchSignal: AbortSignal | undefined;
        boundary.rpc.mockImplementation(async input => {
            if (input.method === 'daemon.vitals.watch') {
                watchSignal = input.signal;
                input.signal?.addEventListener('abort', () => pending.resolve({ changed: false }), { once: true });
                return pending.promise;
            }
            return { state: 'reporting', sample: null, series5m: { cpu: [], memory: [], networkRx: [], networkTx: [] } };
        });
        const body = () => <NewSessionMachineSelectionContent
            groups={[{ serverId: homeA, serverName: 'Home A', loading: false, signedOut: false, machines: [machine] }]}
            selectedMachine={machine} selectedServerId={homeA} recentMachines={[]} favoriteMachines={[]}
            onSelectMachine={() => {}} onSelectScopedMachine={() => {}} serverId={homeA} onToggleFavorite={() => {}}
            showCliGlyphs={false} autoDetectCliGlyphs={false} showSearch={false} />;
        const screen = await renderScreen(body());
        try {
            // machine-pick-1204 (e1dd9186ff2) made the visible chooser columns live.
            await waitForHomeGovernance(() => expect(watchSignal).toBeDefined());
            expect(boundary.rpc.mock.calls.map(([input]) => input.method)).toEqual([
                'machines.vitals.get', 'daemon.vitals.watch',
            ]);
            await screen.update(body());
            await flushHookEffects({ cycles: 20 });
            expect(boundary.rpc).toHaveBeenCalledTimes(2);
        } finally { await screen.unmount(); pending.resolve({ changed: false }); }
        expect(watchSignal?.aborted).toBe(true);
    });

    it('reads ceiling Room from the captured Home only while the approval fields are open', async () => {
        const { ActionApprovalFieldsCard } = await import('@/components/approvals/ActionApprovalFieldsCard');
        const { describeApprovalActionFields } = await import('@/components/approvals/approvalFieldValues');
        const { ApprovalRequestV2Schema } = await import('@happier-dev/protocol/approvals/approvalRequestV1');
        const { renderScreen } = await import('@/dev/testkit/render/renderScreen');
        const { storage } = await import('@/sync/domains/state/storageStore');
        const { createAnsweredMachineFixture } = await import('@/dev/testkit/fixtures/machineFixtures');
        const sampledAt = Date.now();
        const machine = createAnsweredMachineFixture({ id: 'machine-a', active: true, activeAt: sampledAt });
        storage.setState({ machineListByServerId: { [homeA]: [machine] }, machineListStatusByServerId: { [homeA]: 'idle' } });
        const aborted: string[] = [];
        boundary.rpc.mockImplementation(async input => {
            if (input.method === 'daemon.vitals.watch') {
                const answer = createDeferred<unknown>();
                input.signal?.addEventListener('abort', () => {
                    aborted.push(input.method);
                    answer.resolve({ changed: false });
                }, { once: true });
                return answer.promise;
            }
            return { state: 'reporting', sample: { v: 1, sampledAt, intervalMs: 15_000,
                cpu: { reported: true, busyPct: 20 },
                memory: { reported: true, totalBytes: 2 ** 33, availableBytes: 2 ** 31, usedBytes: 6 * 2 ** 30,
                    pressure: { level: 'calm', source: 'psi' } },
                disk: { reported: true, volumes: [] }, network: { reported: true, rxBps: 12, txBps: 3 } },
                series5m: { cpu: [], memory: [], networkRx: [], networkTx: [] } };
        });
        const request = ApprovalRequestV2Schema.parse({ v: 2, status: 'open', createdAtMs: 1, updatedAtMs: 1,
            createdBy: { surface: 'cli' }, actionId: 'machines.guard.sessionCeiling.set', summary: 'Change the ceiling',
            actionArgs: { machineId: machine.id, sessionId: 'session', bytes: 2 ** 30 },
            executionOriginV1: { v: 1, authority: 'account_automation', surface: 'cli', caller: { kind: 'host' },
                serverId: homeA, actionId: 'machines.guard.sessionCeiling.set', requestId: 'ceiling-room' } });
        const screen = await renderScreen(<ActionApprovalFieldsCard request={request} serverId={homeA} collapsed
            presentation={describeApprovalActionFields(request)} />);
        const reads = () => boundary.rpc.mock.calls.filter(([input]) => input.method === 'machines.vitals.get');
        const watches = () => boundary.rpc.mock.calls.filter(([input]) => input.method === 'daemon.vitals.watch');
        expect(reads()).toHaveLength(0);
        expect(watches()).toHaveLength(0);
        const setExpanded = async (expanded: boolean) => {
            const disclosure = screen.findAllByTestId('approvals.details-disclosure')
                .find(node => typeof node.props.onExpandedChange === 'function');
            if (!disclosure) throw new Error('Missing fields disclosure');
            await act(async () => disclosure.props.onExpandedChange(expanded));
        };
        await setExpanded(true);
        const available = formatHappierDataBytes(2 * 2 ** 30, { kind: 'memory' });
        const total = formatHappierDataBytes(8 * 2 ** 30, { kind: 'memory' });
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain(`${available} free of ${total}`));
        expect(reads()).toHaveLength(1);
        expect(watches()).toHaveLength(1);
        expect(reads()[0]![0].serverId).toBe(homeA);
        await setExpanded(false);
        await waitForHomeGovernance(() => expect(aborted).toContain('daemon.vitals.watch'));
        expect(reads()).toHaveLength(1);
        expect(watches()).toHaveLength(1);
        await screen.unmount();
    });

    it('joins published core capacity to held sampled load without requesting a second observation', async () => {
        const { useMachineResourceSummary } = await import('./useMachineResourceSummary');
        const { machineResourceStore } = await import('./machineResourceStore');
        const { storage } = await import('@/sync/domains/state/storageStore');
        const { createAnsweredMachineFixture } = await import('@/dev/testkit/fixtures/machineFixtures');
        const sampledAt = Date.now();
        const resources = { v: 1, vitals: { state: 'reporting' },
            host: { logicalCores: 4, effectiveCores: 0.5, memoryTotalBytes: 100, bootedAt: 1 },
            attention: { level: 'calm', reasons: [] } };
        const machine = createAnsweredMachineFixture({ id: 'cpu-capacity', active: true, activeAt: sampledAt,
            daemonStateVersion: 1, daemonState: { resources } });
        storage.setState({ machineListByServerId: { [homeA]: [machine] }, machineListStatusByServerId: { [homeA]: 'idle' } });
        boundary.rpc.mockResolvedValue({ state: 'reporting', sample: { v: 1, sampledAt, intervalMs: 15_000,
            cpu: { reported: true, busyPct: 20, load1: 0 }, memory: { reported: false, reason: 'platform' },
            disk: { reported: false, reason: 'platform' }, network: { reported: false, reason: 'platform' } },
            series5m: { cpu: [], memory: [], networkRx: [], networkTx: [] } });
        const key = { serverId: homeA, expectedAccountId: 'owner', machineId: machine.id, view: 'summary' as const };
        const hook = await renderHook(() => useMachineResourceSummary(key));
        try {
            expect(boundary.rpc).not.toHaveBeenCalled();
            await act(async () => { await machineResourceStore.read(key); });
            const current = hook.getCurrent();
            expect(current?.kind === 'reporting' ? current.summary?.cpu : null)
                .toMatchObject({ load1: 0, logicalCores: 4, effectiveCores: 0.5 });
            const { host: _host, ...withoutHost } = resources;
            await act(async () => {
                storage.setState({ machineListByServerId: { [homeA]: [{ ...machine,
                    daemonStateVersion: 2, daemonState: { resources: withoutHost } }] } });
            });
            const withdrawn = hook.getCurrent();
            const cpu = withdrawn?.kind === 'reporting' ? withdrawn.summary?.cpu : null;
            expect(cpu).toMatchObject({ load1: 0 });
            expect(cpu).not.toHaveProperty('logicalCores');
            expect(boundary.rpc).toHaveBeenCalledTimes(1);
        } finally { await hook.unmount(); }
    });

    it('projects monitoring Off for passive summaries while retaining readings for re-enable', async () => {
        const { useMachineResourceSummary } = await import('./useMachineResourceSummary');
        const { machineResourceStore } = await import('./machineResourceStore');
        const { storage } = await import('@/sync/domains/state/storageStore');
        const { createAnsweredMachineFixture } = await import('@/dev/testkit/fixtures/machineFixtures');
        const { MachineResourcesPolicyV1Schema } = await import('@happier-dev/protocol/machines/resources/machineResourcesPolicyV1');
        const sampledAt = Date.now();
        const fixture = createAnsweredMachineFixture({ id: 'off-summary', active: true, activeAt: sampledAt,
            daemonState: { resources: { v: 1, vitals: { state: 'reporting' },
                attention: { level: 'calm', reasons: [] } } } });
        const publish = (mode: 'always' | 'off') => storage.setState({
            machineListByServerId: { [homeA]: [{ ...fixture, metadata: { ...fixture.metadata!,
                resourcesPolicyV1: MachineResourcesPolicyV1Schema.parse({ v: 1, monitoring: { mode } }) } }] },
            machineListStatusByServerId: { [homeA]: 'idle' },
        });
        publish('always');
        boundary.rpc.mockResolvedValue({ state: 'reporting', sample: { v: 1, sampledAt, intervalMs: 15_000,
            cpu: { reported: true, busyPct: 88 }, memory: { reported: false, reason: 'platform' },
            disk: { reported: false, reason: 'platform' }, network: { reported: false, reason: 'platform' } },
            series5m: { cpu: [], memory: [], networkRx: [], networkTx: [] } });
        const key = { serverId: homeA, expectedAccountId: 'owner', machineId: fixture.id, view: 'summary' as const };
        await machineResourceStore.read(key);
        const retained = machineResourceStore.getState(key).summary;
        const hook = await renderHook(() => useMachineResourceSummary(key));
        try {
            expect(hook.getCurrent()).toMatchObject({ kind: 'reporting', summary: { cpu: { busyPct: 88 } } });
            boundary.rpc.mockClear();
            await act(async () => { publish('off'); });
            expect(hook.getCurrent()).toEqual({ kind: 'monitoring_off' });
            expect(machineResourceStore.getState(key).summary).toBe(retained);
            await act(async () => { publish('always'); });
            const resumed = hook.getCurrent();
            expect(resumed?.kind === 'reporting' ? resumed.summary : null).toBe(retained);
            expect(boundary.rpc).not.toHaveBeenCalled();
        } finally { await hook.unmount(); }
    });

    it('shows and clears Machine enrollment recovery from a cold row with Monitoring Off', async () => {
        const { useMachineResourceSummary } = await import('./useMachineResourceSummary');
        const { createAnsweredMachineFixture } = await import('@/dev/testkit/fixtures/machineFixtures');
        const { MachineResourcesPolicyV1Schema } = await import('@happier-dev/protocol/machines/resources/machineResourcesPolicyV1');
        const machine = createAnsweredMachineFixture({ id: 'off-enrollment-recovery', active: true, activeAt: Date.now() });
        const reason = 'account_mode_downgrade_unverified';
        const publish = async (enrollmentRecovery: typeof reason | null, revision: number) => {
            const operationProtocolCapabilities = { ...machine.operationProtocolCapabilities, enrollmentRecovery };
            await publishMachineInventoryForTest({ serverId: homeA, accountId: 'owner' }, [{
                ...machine, metadata: { ...machine.metadata!,
                    resourcesPolicyV1: MachineResourcesPolicyV1Schema.parse({ v: 1, monitoring: { mode: 'off' } }) },
                operationProtocolCapabilities, operationProtocolCapabilitiesRevision: revision,
            }]);
        };
        await publish(reason, 1);
        const hook = await renderHook(() => useMachineResourceSummary({ serverId: homeA, machineId: machine.id }));
        try {
            expect(hook.getCurrent()).toEqual({ kind: 'needs_recovery', reason, step: 'keep_encryption_keys_and_reconnect' });
            await act(async () => { await publish(null, 2); });
            expect(hook.getCurrent()).toEqual({ kind: 'monitoring_off' });
            expect(boundary.rpc).not.toHaveBeenCalled();
        } finally { await hook.unmount(); }
    });

    it('reads row-local published availability without creating value reads or live demand', async () => {
        const { useMachineResourceSummary } = await import('./useMachineResourceSummary');
        const { storage } = await import('@/sync/domains/state/storageStore');
        const { createAnsweredMachineFixture } = await import('@/dev/testkit/fixtures/machineFixtures');
        const machine = createAnsweredMachineFixture({ id: 'machine-a', active: true, activeAt: Date.now(), daemonStateVersion: 1, daemonState: {
            resources: { v: 1, vitals: { state: 'reporting' }, host: { logicalCores: 4, memoryTotalBytes: 100, bootedAt: 1 }, attention: { level: 'calm', reasons: [] } },
        } });
        storage.setState({ machineListByServerId: { [homeA]: [machine] }, machineListStatusByServerId: { [homeA]: 'idle' } });
        const hook = await renderHook(() => useMachineResourceSummary({ serverId: homeA, machineId: 'machine-a' }));
        expect(hook.getCurrent()).toEqual({ kind: 'reporting', summary: null, dataFolderDisk: null, freshness: 'live', attention: { level: 'calm', reasons: [] } });
        await act(async () => {
            storage.setState({ machineListByServerId: { [homeA]: [{ ...machine, daemonStateVersion: 2, daemonState: {} }] } });
        });
        expect(hook.getCurrent()).toBeNull();
        await act(async () => {
            storage.setState({ machineListByServerId: { [homeA]: [{ ...machine, daemonStateVersion: 3, daemonState: {
                resources: { v: 1, vitals: { state: 'unavailable', reason: 'helper_missing' }, host: { logicalCores: 4, memoryTotalBytes: 100, bootedAt: 1 }, attention: { level: 'calm', reasons: [] } },
            } }] } });
        });
        expect(hook.getCurrent()).toEqual({ kind: 'not_reported', reason: 'unsupported' });
        expect(boundary.rpc).not.toHaveBeenCalled();
        await hook.unmount();
    });

    it('observes retained-summary revalidation without acquiring its own demand', async () => {
        const { useMachineResourceRefreshing } = await import('./useMachineResourceSummary');
        const { machineResourceStore } = await import('./machineResourceStore');
        const sampledAt = Date.now();
        const snapshot = { state: 'reporting', sample: { v: 1, sampledAt, intervalMs: 15_000,
            cpu: { reported: true, busyPct: 20 }, memory: { reported: true, totalBytes: 100, availableBytes: 80, usedBytes: 20, pressure: { level: 'calm', source: 'psi' } },
            disk: { reported: true, volumes: [] }, network: { reported: true, rxBps: 12, txBps: 3 } },
            series5m: { cpu: [], memory: [], networkRx: [], networkTx: [] } };
        boundary.rpc.mockResolvedValue(snapshot);
        const key = { serverId: homeA, machineId: 'machine-a', expectedAccountId: 'owner', view: 'summary' as const };
        await machineResourceStore.read(key);
        const cached = machineResourceStore.getState(key);
        const reads = boundary.rpc.mock.calls.length;
        const keys = [key];
        const hook = await renderHook(() => useMachineResourceRefreshing(keys));
        const pending = createDeferred<unknown>();
        let refresh: Promise<void> | undefined;
        try {
            expect(hook.getCurrent()).toBe(false);
            expect(boundary.rpc).toHaveBeenCalledTimes(reads);
            boundary.rpc.mockReturnValueOnce(pending.promise);
            await act(async () => { refresh = machineResourceStore.read(key); });
            expect(hook.getCurrent()).toBe(true);
            expect(machineResourceStore.getState(key)).toBe(cached);
            await act(async () => { pending.resolve(snapshot); await refresh; });
            expect(hook.getCurrent()).toBe(false);
            expect(machineResourceStore.getState(key)).toBe(cached);
            expect(boundary.rpc).toHaveBeenCalledTimes(reads + 1);
        } finally { pending.resolve(snapshot); await refresh; await hook.unmount(); }
    });

    it('projects a missing vitals method into the row older-Happier state', async () => {
        const { useMachineResourceLiveDemand } = await import('./useMachineResourceLiveDemand');
        const { useMachineResourceSummary } = await import('./useMachineResourceSummary');
        const { storage } = await import('@/sync/domains/state/storageStore');
        const { createAnsweredMachineFixture } = await import('@/dev/testkit/fixtures/machineFixtures');
        const machine = createAnsweredMachineFixture({ id: 'machine-a', activeAt: Date.now(), daemonStateVersion: 1, daemonState: {
            resources: { v: 1, vitals: { state: 'reporting' }, host: { logicalCores: 4, memoryTotalBytes: 100, bootedAt: 1 }, attention: { level: 'calm', reasons: [] } },
        } });
        storage.setState({ machineListByServerId: { [homeA]: [machine] }, machineListStatusByServerId: { [homeA]: 'idle' } });
        boundary.rpc.mockRejectedValue(new RpcError('Method not found', RPC_ERROR_CODES.METHOD_NOT_FOUND));
        const keys = [{ serverId: homeA, machineId: 'machine-a' }];
        const { PluginSurfaceFocusEligibilityProvider } = await import('@/components/ui/presentation/PluginSurfaceFocusEligibility');
        const Presentation = ({ children }: React.PropsWithChildren) => React.createElement(PluginSurfaceFocusEligibilityProvider, {
            active: boundary.presented, presentationActive: boundary.presented, children,
        });
        const hook = await renderHook(() => {
            useMachineResourceLiveDemand(keys, { detail: 'summary' });
            return useMachineResourceSummary(keys[0]!);
        }, { wrapper: Presentation });
        await flushHookEffects({ cycles: 3, turns: 3 });
        expect(hook.getCurrent()).toEqual({ kind: 'not_reported', reason: 'older_happier' });
        const reads = boundary.rpc.mock.calls.length;
        boundary.presented = false;
        await hook.rerender();
        boundary.presented = true;
        await hook.rerender();
        await flushHookEffects({ cycles: 3, turns: 3 });
        expect(boundary.rpc).toHaveBeenCalledTimes(reads);
        const restarted = createAnsweredMachineFixture({ ...machine, daemonStateVersion: 2 });
        await act(() => publishMachineInventoryForTest({ serverId: homeA, accountId: 'owner' }, [restarted]));
        await flushHookEffects({ cycles: 3, turns: 3 });
        await waitForHomeGovernance(() => expect(boundary.rpc).toHaveBeenCalledTimes(reads + 1));
        await hook.unmount();
    });

    it('recovers standalone Overview after daemon version changes without retrying an unchanged unsupported daemon', async () => {
        const { useMachineVitalsOverview } = await import('./useMachineVitalsOverview');
        const { storage } = await import('@/sync/domains/state/storageStore');
        const { createAnsweredMachineFixture } = await import('@/dev/testkit/fixtures/machineFixtures');
        const machine = createAnsweredMachineFixture({ id: 'machine-a', active: true, activeAt: Date.now(), daemonStateVersion: 1 });
        storage.setState({ machineListByServerId: { [homeA]: [machine] }, machineListStatusByServerId: { [homeA]: 'idle' } });
        boundary.rpc.mockRejectedValue(new RpcError('Method not found', RPC_ERROR_CODES.METHOD_NOT_FOUND));
        // No Summary helper is mounted: the Overview/Metric demand must carry its own version.
        const hook = await renderHook(() => useMachineVitalsOverview({ serverId: homeA, machineId: machine.id, range: '1h' }));
        try {
            await flushHookEffects({ cycles: 3, turns: 3 });
            expect(hook.getCurrent().status).toBe('not_reported');
            const reads = boundary.rpc.mock.calls.length;
            await act(async () => { hook.getCurrent().retry(); });
            await hook.rerender();
            await flushHookEffects({ cycles: 3, turns: 3 });
            expect(boundary.rpc).toHaveBeenCalledTimes(reads);
            boundary.rpc.mockImplementation(async input => {
                if (input.method === 'daemon.vitals.watch') {
                    const answer = createDeferred<unknown>();
                    input.signal?.addEventListener('abort', () => answer.resolve({ changed: false }), { once: true });
                    return answer.promise;
                }
                if (input.method === 'machines.vitals.history.get') return {
                    range: '1h', bucketMs: 60_000, points: [], today: { rxBytes: 0, txBytes: 0 },
                };
                return { state: 'reporting', sample: null, series5m: { cpu: [], memory: [], networkRx: [], networkTx: [] } };
            });
            const restarted = createAnsweredMachineFixture({ ...machine, daemonStateVersion: 2 });
            await act(() => publishMachineInventoryForTest({ serverId: homeA, accountId: 'owner' }, [restarted]));
            await flushHookEffects({ cycles: 3, turns: 3 });
            await waitForHomeGovernance(() => {
                expect(boundary.rpc.mock.calls.length).toBeGreaterThan(reads);
                expect(hook.getCurrent().status).toBe('ready');
                expect(hook.getCurrent().history?.range).toBe('1h');
            });
        } finally {
            await hook.unmount();
        }
    });

    it('projects slow and repeated watch failures while retaining the held summary, then clears the issue on recovery', async () => {
        const { useMachineResourceLiveDemand } = await import('./useMachineResourceLiveDemand');
        const { useMachineResourceSummary } = await import('./useMachineResourceSummary');
        const { machineResourceStore } = await import('./machineResourceStore');
        const { storage } = await import('@/sync/domains/state/storageStore');
        const { createAnsweredMachineFixture } = await import('@/dev/testkit/fixtures/machineFixtures');
        const sampledAt = Date.now();
        const machine = createAnsweredMachineFixture({ id: 'machine-a', activeAt: sampledAt });
        storage.setState({ machineListByServerId: { [homeA]: [machine] }, machineListStatusByServerId: { [homeA]: 'idle' } });
        const watches: Array<ReturnType<typeof createDeferred<unknown>>> = [];
        boundary.rpc.mockImplementation(async input => {
            if (input.method === 'daemon.vitals.watch') {
                const answer = createDeferred<unknown>();
                watches.push(answer);
                input.signal?.addEventListener('abort', () => answer.resolve({ changed: false }), { once: true });
                return answer.promise;
            }
            return { state: 'reporting', sample: { v: 1, sampledAt, intervalMs: 15_000,
                cpu: { reported: true, busyPct: 20 }, memory: { reported: true, totalBytes: 100, availableBytes: 80, usedBytes: 20, pressure: { level: 'calm', source: 'psi' } },
                disk: { reported: true, volumes: [] }, network: { reported: true, rxBps: 12, txBps: 3 } },
                series5m: { cpu: [], memory: [], networkRx: [], networkTx: [] } };
        });
        const keys = [{ serverId: homeA, machineId: 'machine-a', expectedAccountId: 'owner' }];
        const hook = await renderHook(() => {
            useMachineResourceLiveDemand(keys, { detail: 'summary' });
            return useMachineResourceSummary(keys[0]!);
        });
        await flushHookEffects({ cycles: 3, turns: 3 });
        const good = hook.getCurrent();
        expect(good).toMatchObject({ kind: 'reporting', freshness: 'live', summary: { sampledAt } });
        await act(async () => watches[0]!.reject(new Error('watch deadline')));
        await flushHookEffects();
        const slow = hook.getCurrent();
        expect(slow).toMatchObject({ kind: 'reporting', freshness: 'held', readStatus: 'slow' });
        expect(slow?.kind === 'reporting' ? slow.summary : null).toBe(good?.kind === 'reporting' ? good.summary : null);
        await act(async () => watches[1]!.reject(new Error('watch deadline')));
        await flushHookEffects();
        expect(hook.getCurrent()).toMatchObject({ kind: 'reporting', freshness: 'held', readStatus: 'error' });
        expect(watches).toHaveLength(2);
        await act(async () => { await machineResourceStore.retry({ ...keys[0]!, view: 'summary' }); });
        expect(hook.getCurrent()).toMatchObject({ kind: 'reporting', freshness: 'live', summary: { sampledAt } });
        expect(hook.getCurrent()).not.toHaveProperty('readStatus');
        await hook.unmount();
    });

    it('demands every qualified row independently even when the first machine is still reading', async () => {
        const { useMachineResourceLiveDemand } = await import('./useMachineResourceLiveDemand');
        const { useMachineResourceSummary } = await import('./useMachineResourceSummary');
        const { storage } = await import('@/sync/domains/state/storageStore');
        const { createAnsweredMachineFixture } = await import('@/dev/testkit/fixtures/machineFixtures');
        const sampledAt = Date.now();
        const resources = { v: 1, vitals: { state: 'reporting' }, host: { logicalCores: 4, memoryTotalBytes: 100, bootedAt: 1 }, attention: { level: 'calm', reasons: [] } };
        const machine = (id: string) => createAnsweredMachineFixture({ id, activeAt: sampledAt, daemonState: { resources } });
        storage.setState({ machineListByServerId: { [homeA]: [machine('first'), machine('second')], [homeB]: [machine('first')] },
            machineListStatusByServerId: { [homeA]: 'idle', [homeB]: 'idle' } });
        const pendingFirst = createDeferred<unknown>();
        const keys = [{ serverId: homeA, machineId: 'first' }, { serverId: homeA, machineId: 'second' }, { serverId: homeB, machineId: 'first' }];
        boundary.rpc.mockImplementation(async input => {
            if (input.method === 'daemon.vitals.watch') {
                const answer = createDeferred<unknown>();
                input.signal?.addEventListener('abort', () => answer.resolve({ changed: false }), { once: true });
                return answer.promise;
            }
            if (input.serverId === homeA && input.machineId === 'first') return pendingFirst.promise;
            const busyPct = input.serverId === homeB ? 40 : 30;
            return { state: 'reporting', sample: { v: 1, sampledAt, intervalMs: 15_000,
                cpu: { reported: true, busyPct }, memory: { reported: true, totalBytes: 100, availableBytes: 80, usedBytes: 20, pressure: { level: 'calm', source: 'psi' } },
                disk: { reported: true, volumes: [] }, network: { reported: true, rxBps: 12, txBps: 3 } },
                series5m: { cpu: [], memory: [], networkRx: [], networkTx: [] } };
        });
        const hook = await renderHook(() => {
            useMachineResourceLiveDemand(keys, { detail: 'summary' });
            return [useMachineResourceSummary(keys[0]!), useMachineResourceSummary(keys[1]!), useMachineResourceSummary(keys[2]!)];
        });
        await flushHookEffects({ cycles: 3, turns: 3 });
        const readings = hook.getCurrent();
        expect(readings[0]?.kind === 'reporting' ? readings[0].summary : null).toBeNull();
        expect(readings[1]?.kind === 'reporting' ? readings[1].summary?.cpu.busyPct : null).toBe(30);
        expect(readings[2]?.kind === 'reporting' ? readings[2].summary?.cpu.busyPct : null).toBe(40);
        expect(boundary.rpc.mock.calls.filter(([input]) => input.method === 'machines.vitals.get')).toHaveLength(3);
        await hook.unmount();
        pendingFirst.resolve({ state: 'reporting', sample: null, series5m: { cpu: [], memory: [], networkRx: [], networkTx: [] } });
    });

    it('never demands a machine whose monitoring is Off, and demands it again once monitoring is back on', async () => {
        const { useMachineResourceLiveDemand } = await import('./useMachineResourceLiveDemand');
        const { storage } = await import('@/sync/domains/state/storageStore');
        const { createAnsweredMachineFixture } = await import('@/dev/testkit/fixtures/machineFixtures');
        const { MachineResourcesPolicyV1Schema } = await import('@happier-dev/protocol/machines/resources/machineResourcesPolicyV1');
        const sampledAt = Date.now();
        const resources = { v: 1, vitals: { state: 'reporting' }, host: { logicalCores: 4, memoryTotalBytes: 100, bootedAt: 1 }, attention: { level: 'calm', reasons: [] } };
        const machine = (id: string, mode: 'off' | 'always') => {
            const fixture = createAnsweredMachineFixture({ id, activeAt: sampledAt, daemonState: { resources } });
            return { ...fixture, metadata: { ...fixture.metadata!, resourcesPolicyV1: MachineResourcesPolicyV1Schema.parse({ v: 1, monitoring: { mode } }) } };
        };
        const fleet = (quietMode: 'off' | 'always') => {
            const list = [machine('quiet', quietMode), machine('busy', 'always')];
            storage.setState({ machines: Object.fromEntries(list.map(entry => [entry.id, entry])),
                machineListByServerId: { [homeA]: list }, machineListStatusByServerId: { [homeA]: 'idle' } });
        };
        fleet('off');
        boundary.rpc.mockImplementation(async input => {
            if (input.method === 'daemon.vitals.watch') {
                const answer = createDeferred<unknown>();
                input.signal?.addEventListener('abort', () => answer.resolve({ changed: false }), { once: true });
                return answer.promise;
            }
            return { state: 'reporting', sample: { v: 1, sampledAt, intervalMs: 15_000,
                cpu: { reported: true, busyPct: 30 }, memory: { reported: true, totalBytes: 100, availableBytes: 80, usedBytes: 20, pressure: { level: 'calm', source: 'psi' } },
                disk: { reported: true, volumes: [] }, network: { reported: true, rxBps: 12, txBps: 3 } },
                series5m: { cpu: [], memory: [], networkRx: [], networkTx: [] } };
        });
        const keys = [{ serverId: homeA, machineId: 'quiet' }, { serverId: homeA, machineId: 'busy' }];
        const hook = await renderHook(() => useMachineResourceLiveDemand(keys, { detail: 'summary' }));
        await flushHookEffects({ cycles: 3, turns: 3 });
        const reads = (machineId: string) => boundary.rpc.mock.calls.filter(([input]) => input.machineId === machineId).length;
        // Off: not one read or watch for that machine; its neighbour reads as usual.
        expect(reads('quiet')).toBe(0);
        expect(reads('busy')).toBeGreaterThan(0);
        await act(async () => { fleet('always'); });
        await waitForHomeGovernance(() => expect(reads('quiet')).toBeGreaterThan(0));
        await hook.unmount();
    });

    it('reads only the changed monitoring target in a 400-Machine demand, and none on a foreign write', async () => {
        const { useMachineResourceLiveDemand } = await import('./useMachineResourceLiveDemand');
        const { createAnsweredMachineFixture } = await import('@/dev/testkit/fixtures/machineFixtures');
        const { storage } = await import('@/sync/domains/state/storageStore');
        const { machineResourceStore } = await import('./machineResourceStore');
        const resolver = await import('@/sync/domains/machines/resolveServerScopedMachine');
        const monitoring = await import('./useMachineMonitoringMode');
        const { MachineResourcesPolicyV1Schema } = await import('@happier-dev/protocol/machines/resources/machineResourcesPolicyV1');
        const demand = vi.spyOn(machineResourceStore, 'demand');
        const resolve = vi.spyOn(resolver, 'resolveServerScopedMachine');
        const mode = vi.spyOn(monitoring, 'readMachineMonitoringMode');
        const rows = Array.from({ length: 400 }, (_, index) =>
            createAnsweredMachineFixture({ id: `monitor-${index}`, activeAt: Date.now() }));
        await publishMachineInventoryForTest({ serverId: homeA, accountId: 'owner' }, rows);
        await publishMachineInventoryForTest({ serverId: homeB, accountId: 'owner-b' }, [rows[0]!]);
        boundary.rpc.mockImplementation(() => new Promise(() => {}));
        let identityRows = 0;
        let demandVisits = 0;
        const stringify = JSON.stringify;
        const count = vi.spyOn(JSON, 'stringify').mockImplementation((value, ...rest) => {
            if (Array.isArray(value) && value.length > 0) {
                if (typeof value[0]?.machineId === 'string' && value[0].machineId.startsWith('monitor-')) {
                    const caller = new Error().stack ?? '';
                    if (caller.includes('useMachineDaemonReadTarget.ts')) identityRows += value.length;
                    if (caller.includes('useMachineResourceLiveDemand.ts') && value[1] === 'summary') demandVisits++;
                }
            }
            return Reflect.apply(stringify, JSON, [value, ...rest]);
        });
        let keyedVisits = 0;
        const mapGet = Map.prototype.get;
        const reconcile = vi.spyOn(Map.prototype, 'get').mockImplementation(function (this: Map<unknown, unknown>, key) {
            if (typeof key === 'string' && key.startsWith('[{"machineId":"monitor-')
                && new Error().stack?.includes('at reconcile (')) keyedVisits++;
            return mapGet.call(this, key);
        });
        const keys = [...rows.map(row => ({ serverId: homeA, machineId: row.id })),
            { serverId: homeA, machineId: rows[0]!.id, expectedAccountId: 'different-account' }];
        const hook = await renderHook(() => useMachineResourceLiveDemand(keys, { detail: 'summary' }));
        try {
            await waitForHomeGovernance(() => expect(demand).toHaveBeenCalledTimes(400));
            const current = (home: string) => storage.getState().machineRecordsByServerId[home]![rows[0]!.id]!;
            const push = (row: typeof rows[number], serverId = homeA) => act(async () => {
                storage.getState().applyMachines([row], false, { sourceServerId: serverId, sourceAccountId: serverId === homeA ? 'owner' : 'owner-b' });
            });
            const report = current(homeA);
            resolve.mockClear(); mode.mockClear(); demand.mockClear();
            await push({ ...report, daemonStateVersion: report.daemonStateVersion + 1,
                daemonState: { ...report.daemonState, status: 'running' } });
            expect(resolve.mock.calls.filter(([, , id]) => id.startsWith('monitor-')).length).toBeLessThanOrEqual(1);
            expect(mode).not.toHaveBeenCalled();
            expect(demand).not.toHaveBeenCalled();

            resolve.mockClear();
            const foreign = current(homeB);
            await push({ ...foreign, metadataVersion: foreign.metadataVersion + 1,
                metadata: { ...foreign.metadata!, displayName: 'Other Home' } }, homeB);
            await push(createAnsweredMachineFixture({ id: 'foreign-monitor-join', activeAt: Date.now() }), homeB);
            expect(resolve).not.toHaveBeenCalled();
            expect(mode).not.toHaveBeenCalled();
            expect(demand).not.toHaveBeenCalled();

            identityRows = 0;
            demandVisits = 0;
            keyedVisits = 0;
            const off = current(homeA);
            await push({ ...off, metadataVersion: off.metadataVersion + 1, metadata: {
                ...off.metadata!, resourcesPolicyV1: MachineResourcesPolicyV1Schema.parse({ v: 1, monitoring: { mode: 'off' } }),
            } });
            expect(resolve.mock.calls.filter(([, , id]) => id.startsWith('monitor-')).length).toBeLessThanOrEqual(1);
            expect(mode).toHaveBeenCalledTimes(1);
            expect(demand).not.toHaveBeenCalled();
            expect({ identityRows, demandVisits, keyedVisits }).toEqual({ identityRows: 0, demandVisits: 0, keyedVisits: 1 });
            identityRows = 0;
            demandVisits = 0;
            keyedVisits = 0;
            const on = current(homeA);
            await push({ ...on, metadataVersion: on.metadataVersion + 1, metadata: report.metadata });
            expect(demand.mock.calls.map(([input]) => [input.machineId, input.expectedAccountId])).toEqual([[off.id, 'owner']]);
            expect({ identityRows, demandVisits, keyedVisits }).toEqual({ identityRows: 0, demandVisits: 0, keyedVisits: 1 });
        } finally { reconcile.mockRestore(); count.mockRestore(); await hook.unmount(); demand.mockRestore(); resolve.mockRestore(); mode.mockRestore(); }
    });

    it('checks one current credential lifetime for 400 daemon targets in one Home', async () => {
        const { useMachineDaemonReadIdentities } = await import('../useMachineDaemonReadTarget');
        const { ServerCredentialAccountScopeBindingProvider, useServerCredentialAccountScopeBinding } =
            await import('@/sync/domains/scope/useServerCredentialAccountScopes');
        const countCurrent = vi.fn();
        const retired = vi.fn();
        function BoundHome({ children }: React.PropsWithChildren) {
            const state = useServerCredentialAccountScopeBinding(homeA);
            const binding = state.binding;
            // Count the predicate at the public binding seam and forward to the real lifetime.
            const observed = React.useMemo(() => binding ? { ...binding, isCurrent: () => {
                countCurrent();
                return binding.isCurrent();
            } } : null, [binding]);
            React.useEffect(() => {
                const retirement = observed?.onRetire(retired);
                return () => retirement?.dispose();
            }, [observed]);
            const value = React.useMemo(() => ({ ...state, binding: observed }), [state, observed]);
            return <ServerCredentialAccountScopeBindingProvider serverId={homeA} state={value}>
                {children}
            </ServerCredentialAccountScopeBindingProvider>;
        }
        const inputs = [
            ...Array.from({ length: 400 }, (_, index) => ({ serverId: homeA, machineId: `meter-${index}`, expectedAccountId: 'owner' })),
            { serverId: homeA, machineId: 'wrong-account', expectedAccountId: 'owner-b' },
            { serverId: homeB, machineId: 'other-home', expectedAccountId: 'owner-b' },
        ];
        const hook = await renderHook(({ firstEnabled }: { firstEnabled: boolean }) => useMachineDaemonReadIdentities(
            inputs.map((input, index) => ({ ...input, enabled: index !== 0 || firstEnabled })),
        ), { initialProps: { firstEnabled: true }, wrapper: BoundHome });
        try {
            await waitForHomeGovernance(() => {
                const identities = hook.getCurrent();
                expect(identities.filter(identity => identity.enabled)).toHaveLength(401);
                expect(identities[400]).toMatchObject({ enabled: false, accountMatches: false });
            });
            countCurrent.mockClear();
            await hook.rerender({ firstEnabled: false });
            expect(hook.getCurrent()[0]?.enabled).toBe(false);
            expect(hook.getCurrent()[1]?.enabled).toBe(true);
            expect(countCurrent).toHaveBeenCalledTimes(1);
            await act(async () => homes.switchAccount(homeA, 'replacement-owner'));
            await waitForHomeGovernance(() => {
                expect(retired).toHaveBeenCalledTimes(1);
                expect(hook.getCurrent().filter(identity => identity.enabled).map(identity => identity.key.machineId)).toEqual(['other-home']);
            });
        } finally { await hook.unmount(); }
    });

    it('normalizes only new demand inputs and reuses equivalent daemon identities', async () => {
        const { useMachineDaemonReadIdentities } = await import('../useMachineDaemonReadTarget');
        const profiles = await import('@/sync/domains/server/serverProfiles');
        const normalize = profiles.resolveServerProfileScopeIdForIdentifier;
        let visits = 0;
        const resolution = vi.spyOn(profiles, 'resolveServerProfileScopeIdForIdentifier').mockImplementation(server => {
            if (new Error().stack?.includes('resolveMachineDaemonReadServerId')) visits++;
            return normalize(server);
        });
        const inputs = Array.from({ length: 400 }, (_, index) => ({ serverId: homeA, machineId: `meter-${index}` }));
        const hook = await renderHook(({ targets }: { targets: readonly typeof inputs[number][] }) =>
            useMachineDaemonReadIdentities(targets), { initialProps: { targets: inputs as readonly typeof inputs[number][] } });
        try {
            await waitForHomeGovernance(() => expect(hook.getCurrent().filter(identity => identity.enabled)).toHaveLength(400));
            const initial = hook.getCurrent();
            visits = 0;
            const successor = { serverId: homeA, machineId: 'joined' };
            const targets = [...inputs.slice(1), successor];
            await hook.rerender({ targets });
            expect(visits).toBe(1);
            expect(hook.getCurrent()[0]).toBe(initial[1]);
            const held = hook.getCurrent();
            const equivalents = targets.map(target => ({ ...target }));
            await hook.rerender({ targets: equivalents });
            expect(hook.getCurrent()).toBe(held);
            visits = 0;
            await act(async () => {
                await profiles.upsertServerProfile({ serverUrl: 'https://resource-home-a.test', name: 'New Home A label' });
            });
            await hook.rerender({ targets: equivalents });
            expect(visits).toBe(400);
            expect(hook.getCurrent().map(identity => identity.key)).toEqual(held.map(identity => identity.key));
        } finally { resolution.mockRestore(); await hook.unmount(); }
    });

    it('re-resolves the same implicit demand input when the active Home changes', async () => {
        const { useMachineDaemonReadIdentities } = await import('../useMachineDaemonReadTarget');
        const { setActiveServerId } = await import('@/sync/domains/server/serverProfiles');
        await act(async () => setActiveServerId(homeA));
        const targets = [{ machineId: 'meter' }] as const;
        const hook = await renderHook(() => useMachineDaemonReadIdentities(targets));
        try {
            await waitForHomeGovernance(() => expect(hook.getCurrent()[0]).toMatchObject({
                enabled: true, key: { serverId: homeA, expectedAccountId: 'owner' },
            }));
            await act(async () => setActiveServerId(homeB));
            await hook.rerender();
            await waitForHomeGovernance(() => expect(hook.getCurrent()[0]).toMatchObject({
                enabled: true, key: { serverId: homeB, expectedAccountId: 'owner-b' },
            }));
        } finally { await hook.unmount(); }
    });

    it('re-reads only the machines that join the demanded set when another machine comes or goes', async () => {
        const { useMachineResourceLiveDemand } = await import('./useMachineResourceLiveDemand');
        const sampledAt = Date.now();
        const key = (machineId: string) => ({ serverId: homeA, machineId });
        boundary.rpc.mockImplementation(async input => {
            if (input.method === 'daemon.vitals.watch') {
                const answer = createDeferred<unknown>();
                input.signal?.addEventListener('abort', () => answer.resolve({ changed: false }), { once: true });
                return answer.promise;
            }
            return { state: 'reporting', sample: { v: 1, sampledAt, intervalMs: 15_000,
                cpu: { reported: true, busyPct: 30 }, memory: { reported: true, totalBytes: 100, availableBytes: 80, usedBytes: 20, pressure: { level: 'calm', source: 'psi' } },
                disk: { reported: true, volumes: [] }, network: { reported: true, rxBps: 12, txBps: 3 } },
                series5m: { cpu: [], memory: [], networkRx: [], networkTx: [] } };
        });
        const hook = await renderHook(({ ids }: { ids: readonly string[] }) => useMachineResourceLiveDemand(ids.map(key), { detail: 'summary' }),
            { initialProps: { ids: ['one', 'two', 'three'] } });
        await flushHookEffects({ cycles: 3, turns: 3 });
        const reads = () => boundary.rpc.mock.calls.filter(([input]) => input.method === 'machines.vitals.get').map(([input]) => input.machineId);
        expect(reads().sort()).toEqual(['one', 'three', 'two']);
        // A machine going offline and another coming online changes the demanded set, not the demand of its neighbours.
        await hook.rerender({ ids: ['one', 'three', 'four'] });
        await flushHookEffects({ cycles: 3, turns: 3 });
        expect(reads().sort()).toEqual(['four', 'one', 'three', 'two']);
        await hook.unmount();
    });

    it('reads a demanded machine again for a daemon version change, never for a rename or a demand that carries no version', async () => {
        const { useMachineResourceLiveDemand } = await import('./useMachineResourceLiveDemand');
        const { useMachineResourceSummary } = await import('./useMachineResourceSummary');
        const { storage } = await import('@/sync/domains/state/storageStore');
        const { createAnsweredMachineFixture } = await import('@/dev/testkit/fixtures/machineFixtures');
        const machine = createAnsweredMachineFixture({ id: 'machine-a', active: true, activeAt: Date.now(), daemonStateVersion: 1 });
        storage.setState({ machineListByServerId: { [homeA]: [machine] }, machineListStatusByServerId: { [homeA]: 'idle' } });
        // The daemon cannot answer right now: the held state is a failure, which a real daemon change re-reads.
        boundary.rpc.mockRejectedValue(new RpcError('Daemon unavailable', RPC_ERROR_CODES.TRANSPORT_UNAVAILABLE));
        const key = { serverId: homeA, machineId: machine.id };
        // A row reads the published summary, and its meter demands live values without knowing the daemon version.
        const hook = await renderHook(() => {
            const summary = useMachineResourceSummary(key);
            useMachineResourceLiveDemand([key], { detail: 'summary' });
            return summary;
        });
        try {
            await flushHookEffects({ cycles: 3, turns: 3 });
            const reads = () => boundary.rpc.mock.calls.filter(([input]) => input.method === 'machines.vitals.get').length;
            const before = reads();
            expect(before).toBeGreaterThan(0);
            await act(async () => { storage.setState({ machineListByServerId: { [homeA]: [{ ...machine, metadataVersion: 2,
                metadata: { ...machine.metadata!, displayName: 'Renamed' } }] } }); });
            await flushHookEffects({ cycles: 3, turns: 3 });
            expect(reads()).toBe(before);
            await act(async () => { storage.setState({ machineListByServerId: { [homeA]: [{ ...machine, daemonStateVersion: 2,
                metadata: { ...machine.metadata!, displayName: 'Renamed' } }] } }); });
            await flushHookEffects({ cycles: 3, turns: 3 });
            expect(reads()).toBeGreaterThan(before);
        } finally {
            await hook.unmount();
        }
    });

    it('keeps one credential binding and a pending Overview read through detail renders and unrelated Home publications', async () => {
        const { useMachineVitalsOverview } = await import('./useMachineVitalsOverview');
        const { useMachineDaemonReadIdentities } = await import('../useMachineDaemonReadTarget');
        const { machineResourceStore } = await import('./machineResourceStore');
        const { storage } = await import('@/sync/domains/state/storageStore');
        const { createAnsweredMachineFixture } = await import('@/dev/testkit/fixtures/machineFixtures');
        storage.setState({ machineListByServerId: { [homeA]: [createAnsweredMachineFixture({ id: 'machine-a', activeAt: Date.now() })] } });
        const pending = createDeferred<unknown>();
        const aborted: string[] = [];
        boundary.rpc.mockImplementation(input => {
            input.signal?.addEventListener('abort', () => aborted.push(input.method), { once: true });
            return pending.promise;
        });
        // Observe the real demand owner without replacing its lifecycle or clients.
        const originalDemand = machineResourceStore.demand.bind(machineResourceStore);
        let releases = 0;
        const demand = vi.spyOn(machineResourceStore, 'demand').mockImplementation(input => {
            const release = originalDemand(input);
            return () => { releases += 1; release(); };
        });
        const bindings = new Set<NonNullable<ReturnType<typeof useMachineDaemonReadIdentities>[number]['accountBinding']>>();
        const hook = await renderHook(() => {
            // Fresh input containers match ordinary Machine detail renders.
            const identity = useMachineDaemonReadIdentities([{ serverId: homeA, machineId: 'machine-a' }])[0]!;
            if (identity.accountBinding) bindings.add(identity.accountBinding);
            return useMachineVitalsOverview({ serverId: homeA, machineId: 'machine-a', range: '1h' });
        });
        try {
            await flushHookEffects({ cycles: 3, turns: 3 });
            for (let render = 0; render < 20; render += 1) await hook.rerender();
            const { upsertServerProfile } = await import('@/sync/domains/server/serverProfiles');
            await act(async () => {
                await upsertServerProfile({ serverUrl: 'https://resource-home-a.test', name: 'Renamed Home A' });
                await upsertServerProfile({ serverUrl: 'https://resource-home-b.test', name: 'Renamed Home B' });
            });
            await flushHookEffects();
            expect(bindings.size).toBe(1);
            expect(demand).toHaveBeenCalledTimes(1);
            expect(releases).toBe(0);
            expect(aborted).toEqual([]);
            expect(boundary.rpc.mock.calls.filter(([input]) => input.method === 'machines.vitals.get')).toHaveLength(1);
            expect(boundary.rpc.mock.calls.filter(([input]) => input.method === 'machines.vitals.history.get')).toHaveLength(1);
            await hook.unmount();
            // Credential retirement and effect cleanup may both call the idempotent release.
            expect(releases).toBeGreaterThan(0);
            expect(aborted.sort()).toEqual(['machines.vitals.get', 'machines.vitals.history.get']);
        } finally {
            await hook.unmount();
            demand.mockRestore();
            pending.resolve({ state: 'reporting', sample: null, series5m: { cpu: [], memory: [], networkRx: [], networkTx: [] } });
        }
    });

    it.each([
        { reason: 'helper_missing', expected: { kind: 'not_reported', reason: 'unsupported' } },
        { reason: 'reader_failed', expected: { kind: 'reporting', summary: null, freshness: 'stale', attention: { level: 'calm', reasons: [] } } },
    ] as const)('maps first-read unavailable $reason without host facts or value demand', async ({ reason, expected }) => {
        const { useMachineResourceSummary } = await import('./useMachineResourceSummary');
        const { storage } = await import('@/sync/domains/state/storageStore');
        const { createAnsweredMachineFixture } = await import('@/dev/testkit/fixtures/machineFixtures');
        const machine = createAnsweredMachineFixture({ id: 'machine-a', activeAt: Date.now(), daemonStateVersion: 1, daemonState: {
            resources: { v: 1, vitals: { state: 'unavailable', reason, since: 1 }, attention: { level: 'calm', reasons: [] } },
        } });
        storage.setState({ machineListByServerId: { [homeA]: [machine] }, machineListStatusByServerId: { [homeA]: 'idle' } });
        const hook = await renderHook(() => useMachineResourceSummary({ serverId: homeA, machineId: 'machine-a' }));
        const actual = hook.getCurrent();
        // The optional disk projection has no value before the first sample.
        expect(actual).toEqual({ ...expected, ...(actual && 'dataFolderDisk' in actual ? { dataFolderDisk: null } : {}) });
        expect(boundary.rpc).not.toHaveBeenCalled();
        await hook.unmount();
    });

    it('reads the selected history range and suspends a mounted Overview when its route loses focus', async () => {
        const { useMachineVitalsOverview } = await import('./useMachineVitalsOverview');
        const { storage } = await import('@/sync/domains/state/storageStore');
        const { createAnsweredMachineFixture } = await import('@/dev/testkit/fixtures/machineFixtures');
        storage.setState({ machineListByServerId: { [homeA]: [createAnsweredMachineFixture({ id: 'machine-a', activeAt: Date.now() })] } });
        boundary.rpc.mockImplementation(async input => {
            if (input.method === 'daemon.vitals.watch') {
                const answer = createDeferred<unknown>();
                input.signal?.addEventListener('abort', () => answer.resolve({ changed: false }), { once: true });
                return answer.promise;
            }
            if (input.method === 'machines.vitals.history.get') {
                const payload = input.payload as { range: '1h' | '24h' | '7d' };
                return { range: payload.range, bucketMs: 60_000, points: [], today: { rxBytes: 0, txBytes: 0 } };
            }
            return { state: 'reporting', sample: null, series5m: { cpu: [], memory: [], networkRx: [], networkTx: [] } };
        });
        boundary.focused = false;
        const { NavigationContext } = await import('expo-router/build/react-navigation/native/index');
        const Navigation = ({ children }: React.PropsWithChildren) => React.createElement(NavigationContext.Provider, { value: {} as React.ContextType<typeof NavigationContext> }, children);
        const hook = await renderHook(({ range }: { range: '1h' | '24h' | '7d' }) => useMachineVitalsOverview({
            serverId: homeA, machineId: 'machine-a', range,
        }), { initialProps: { range: '1h' }, wrapper: Navigation });
        await flushHookEffects({ cycles: 3, turns: 3 });
        expect(boundary.rpc).not.toHaveBeenCalled();
        boundary.focused = true;
        await hook.rerender();
        await flushHookEffects({ cycles: 3, turns: 3 });
        expect(hook.getCurrent().history?.range).toBe('1h');
        await hook.rerender({ range: '24h' });
        await flushHookEffects({ cycles: 3, turns: 3 });
        expect(hook.getCurrent().history?.range).toBe('24h');
        const snapshots = boundary.rpc.mock.calls.filter(([input]) => input.method === 'machines.vitals.get');
        expect(snapshots).toHaveLength(1);
        boundary.focused = false;
        await hook.rerender();
        const count = boundary.rpc.mock.calls.length;
        await hook.rerender({ range: '7d' });
        expect(boundary.rpc).toHaveBeenCalledTimes(count);
        expect(boundary.rpc.mock.calls.filter(([input]) => input.method === 'daemon.vitals.watch').every(([input]) => input.signal?.aborted)).toBe(true);
        await hook.unmount();
    });

    it('ignores equivalent reader-failed clocks and preserves failure ordering across an authorized live recovery', async () => {
        const { useMachineResourceSummary } = await import('./useMachineResourceSummary');
        const { machineResourceStore } = await import('./machineResourceStore');
        const { createAnsweredMachineFixture } = await import('@/dev/testkit/fixtures/machineFixtures');
        const { publishMachineInventoryForTest: publishRecoveryInventory } = await import('@/dev/testkit/harness/machinePresence');
        const sampledAt = Date.now();
        const machine = createAnsweredMachineFixture({ id: 'machine-a', active: true, activeAt: sampledAt, daemonStateVersion: 1, daemonState: {
            resources: { v: 1, vitals: { state: 'unavailable', reason: 'reader_failed', since: sampledAt - 60_000 },
                attention: { level: 'calm', reasons: [] } },
        } });
        await publishRecoveryInventory({ serverId: homeA, accountId: 'owner' }, [machine]);
        boundary.rpc.mockResolvedValue({ state: 'reporting', sample: {
            v: 1, sampledAt, intervalMs: 15_000, cpu: { reported: true, busyPct: 20 },
            memory: { reported: true, totalBytes: 100, availableBytes: 80, usedBytes: 20, pressure: { level: 'calm', source: 'psi' } },
            disk: { reported: true, volumes: [] }, network: { reported: true, rxBps: 12, txBps: 3 },
        }, series5m: { cpu: [], memory: [], networkRx: [], networkTx: [] } });
        const key = { serverId: homeA, machineId: 'machine-a', expectedAccountId: 'owner', view: 'summary' as const };
        let renders = 0;
        const hook = await renderHook(() => { renders++; return useMachineResourceSummary(key); });
        expect(hook.getCurrent()).toMatchObject({ kind: 'reporting', summary: null, freshness: 'stale' });
        const publishFailure = async (since: number, version: number) => {
            await act(async () => {
                await publishRecoveryInventory({ serverId: homeA, accountId: 'owner' }, [{ ...machine,
                    daemonStateVersion: version, daemonState: {
                        resources: { v: 1, vitals: { state: 'unavailable', reason: 'reader_failed', since },
                            attention: { level: 'calm', reasons: [] } },
                    } }]);
            });
        };
        renders = 0;
        await publishFailure(sampledAt - 50_000, 2);
        await publishFailure(sampledAt - 40_000, 3);
        expect(renders).toBe(0);
        await act(async () => { await machineResourceStore.read(key); });
        expect(hook.getCurrent()).toMatchObject({ kind: 'reporting', freshness: 'live', summary: { sampledAt } });
        const clock = vi.spyOn(Date, 'now').mockReturnValue(sampledAt + 30_000);
        try {
            await hook.rerender();
            expect(hook.getCurrent()).toMatchObject({ kind: 'reporting', freshness: 'stale', summary: { sampledAt } });
        } finally {
            clock.mockRestore();
        }
        await hook.rerender();
        expect(hook.getCurrent()).toMatchObject({ kind: 'reporting', freshness: 'live', summary: { sampledAt } });
        renders = 0;
        await publishFailure(sampledAt - 1, 4);
        expect(renders).toBe(0);
        await publishFailure(sampledAt + 1, 5);
        expect(hook.getCurrent()).toMatchObject({ kind: 'reporting', freshness: 'stale', summary: { sampledAt } });
        await hook.unmount();
    });

    it('retones cached values from canonical published attention without value RPCs or identity churn', async () => {
        const { useMachineResourceSummary } = await import('./useMachineResourceSummary');
        const { machineResourceStore } = await import('./machineResourceStore');
        const { storage } = await import('@/sync/domains/state/storageStore');
        const { createAnsweredMachineFixture } = await import('@/dev/testkit/fixtures/machineFixtures');
        const sampledAt = Date.now();
        const resources = { v: 1, vitals: { state: 'reporting' }, host: { logicalCores: 4, memoryTotalBytes: 100, bootedAt: 1 }, attention: { level: 'calm', reasons: [] } };
        const machine = createAnsweredMachineFixture({ id: 'machine-a', activeAt: sampledAt, daemonState: { resources } });
        storage.setState({ machineListByServerId: { [homeA]: [machine] }, machineListStatusByServerId: { [homeA]: 'idle' } });
        boundary.rpc.mockResolvedValue({ state: 'reporting', sample: {
            v: 1, sampledAt, intervalMs: 15_000, cpu: { reported: true, busyPct: 20 },
            memory: { reported: true, totalBytes: 100, availableBytes: 80, usedBytes: 20, pressure: { level: 'calm', source: 'psi' } },
            disk: { reported: true, volumes: [] }, network: { reported: true, rxBps: 12, txBps: 3 },
        }, series5m: { cpu: [], memory: [{ t: sampledAt, y: 80 }], networkRx: [], networkTx: [] }, attention: { level: 'calm', reasons: [] } });
        const key = { serverId: homeA, machineId: 'machine-a' };
        const hook = await renderHook(() => useMachineResourceSummary(key));
        await act(async () => { await machineResourceStore.read({ ...key, expectedAccountId: 'owner', view: 'summary' }); });
        const before = hook.getCurrent();
        const oldSummary = before?.kind === 'reporting' ? before.summary : null;
        expect(oldSummary?.memory.tone).toBe('calm');
        const updated = { ...resources, attention: { level: 'needs_you', reasons: [{
            kind: 'memory_pressure', key: 'memory', metric: 'memory', level: 'needs_you', since: sampledAt, pressure: 'critical', swapping: false,
        }] } };
        await act(async () => { storage.setState({ machineListByServerId: { [homeA]: [{ ...machine, daemonStateVersion: 2, daemonState: { resources: updated } }] } }); });
        const after = hook.getCurrent();
        const summary = after?.kind === 'reporting' ? after.summary : null;
        expect(summary?.memory.tone).toBe('crit');
        expect(summary?.memory.availableBytes).toBe(80);
        expect(summary?.memory.series).toBe(oldSummary?.memory.series);
        expect(summary?.cpu).toBe(oldSummary?.cpu);
        await act(async () => { storage.setState({ machineListByServerId: { [homeA]: [{ ...machine, daemonStateVersion: 3, daemonState: { resources: structuredClone(updated) } }] } }); });
        const repeated = hook.getCurrent();
        expect(repeated?.kind === 'reporting' ? repeated.summary : null).toBe(summary);
        expect(boundary.rpc).toHaveBeenCalledOnce();
        await hook.unmount();
    });

    it('reads nothing when hidden, backgrounded or closed, releases watches, and catches up immediately on resume', async () => {
        const { useMachineResourceLiveDemand } = await import('./useMachineResourceLiveDemand');
        const { useMachineResourceSummary } = await import('./useMachineResourceSummary');
        boundary.visibility = 'hidden';
        boundary.appState?.emit('active');
        const watches: Array<{ signal?: AbortSignal; resolve: (value: unknown) => void }> = [];
        boundary.rpc.mockImplementation(async input => {
            if (input.method === 'daemon.vitals.watch') {
                const answer = createDeferred<unknown>();
                watches.push({ signal: input.signal, resolve: answer.resolve });
                input.signal?.addEventListener('abort', () => answer.resolve({ changed: false }), { once: true });
                return answer.promise;
            }
            return { state: 'reporting', sample: null, series5m: { cpu: [], memory: [], networkRx: [], networkTx: [] } };
        });
        const key = { serverId: homeA, machineId: 'machine-a' };
        const hook = await renderHook(({ enabled }: { enabled: boolean }) => {
            useMachineResourceLiveDemand([key], { detail: 'summary', enabled });
            return useMachineResourceSummary(key);
        }, { initialProps: { enabled: true } });
        expect(boundary.rpc).not.toHaveBeenCalled();
        await act(async () => { boundary.visibility = 'visible'; documentBoundary.dispatchEvent(new Event('visibilitychange')); });
        await flushHookEffects({ cycles: 3, turns: 3 });
        await waitForHomeGovernance(() => {
            expect(boundary.rpc.mock.calls.filter(([input]) => input.method === 'machines.vitals.get')).toHaveLength(1);
            expect(watches).toHaveLength(1);
            expect(hook.getCurrent()?.kind).toBe('never_sampled');
        });
        const hydrated = hook.getCurrent();
        await act(async () => { boundary.appState?.emit('background'); });
        expect(watches[0].signal?.aborted).toBe(true);
        const count = boundary.rpc.mock.calls.length;
        await flushHookEffects();
        expect(boundary.rpc).toHaveBeenCalledTimes(count);
        expect(hook.getCurrent()).toBe(hydrated);
        await act(async () => { boundary.appState?.emit('active'); });
        await flushHookEffects({ cycles: 3, turns: 3 });
        await waitForHomeGovernance(() => {
            expect(boundary.rpc.mock.calls.filter(([input]) => input.method === 'machines.vitals.get')).toHaveLength(2);
            expect(watches).toHaveLength(2);
        });
        await hook.rerender({ enabled: false });
        expect(watches[1].signal?.aborted).toBe(true);
        const closedCount = boundary.rpc.mock.calls.length;
        await flushHookEffects();
        expect(boundary.rpc).toHaveBeenCalledTimes(closedCount);
        await hook.unmount();
    });
});
