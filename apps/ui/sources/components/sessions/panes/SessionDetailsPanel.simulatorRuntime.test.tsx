import * as React from 'react';
import { act } from 'react-test-renderer';
import { beforeEach, describe, expect, it, vi } from 'vitest';
// The static storage graph reaches the Socket.IO transport; register its external boundary before any import.
vi.mock('socket.io-client', async (importOriginal) =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
import { RpcError } from '@happier-dev/protocol/rpcErrors';
import {
    DaemonSimulatorPreviewSnapshotRequestV1Schema, DaemonSimulatorPreviewSnapshotResponseV1Schema, SimulatorPreviewSnapshotV1Schema,
} from '@happier-dev/protocol/devices/simulator/runtimeV1';
import {
    DEFAULT_DEVICE_SIMULATOR_PREVIEW_CAPABILITIES} from '@happier-dev/protocol/features/payload/capabilities/deviceCapabilities';
import { RPC_METHODS, RPC_ERROR_CODES } from '@happier-dev/protocol/rpc';
import { createMachineFixture, renderScreen } from '@/dev/testkit';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { storage } from '@/sync/domains/state/storageStore';
import { waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { chooseDropdownMenuItem } from '@/dev/testkit/harness/dropdownMenuHarness';
import { installSessionDetailsPanelCommonModuleMocks } from './sessionDetailsPanelTestHelpers';
import { installSessionPaneRuntimeTestHarness } from './sessionPaneRuntimeTestHarness';

installSessionDetailsPanelCommonModuleMocks();
const snapshot = SimulatorPreviewSnapshotV1Schema.parse({
    v: 1, machineId: 'machine-1', generatedAt: 1_000, refreshState: 'idle',
    resources: ['sim_1', 'sim_2'].map((simulatorId) => ({
        v: 1, simulatorId, platform: 'ios', deviceId: `device_${simulatorId}`,
        displayName: `iPhone ${simulatorId}`, capture: {
            status: 'available', sourceId: `source_${simulatorId}`,
            supportedCodecs: ['image.mjpeg'], inputMode: 'exclusive',
        },
    })),
});
let snapshotResponse: (() => Promise<unknown>) | null = null;
const rpcRequests: Array<{ method: string; params: unknown }> = [];
const runtime = installSessionPaneRuntimeTestHarness({
    features: () => createRootLayoutFeaturesResponse({
        features: {
            devices: { enabled: true, simulatorPreview: { enabled: true } },
            machines: { liveStream: { enabled: true, directPeer: { enabled: true }, serverRouted: { enabled: true } } },
            browser: { enabled: true, viewTargets: { enabled: true } },
        },
        capabilities: { devices: { simulatorPreview: {
            ...DEFAULT_DEVICE_SIMULATOR_PREVIEW_CAPABILITIES,
            enabled: true, available: true, availableDevices: snapshot.resources,
        } } },
    }),
    rpc: async (method, params) => {
        rpcRequests.push({ method, params });
        if (method === RPC_METHODS.DAEMON_SIMULATOR_PREVIEW_SNAPSHOT) {
            const input = DaemonSimulatorPreviewSnapshotRequestV1Schema.parse(params);
            expect(input.machineId).toBe('machine-1');
            if (snapshotResponse) return snapshotResponse();
            return DaemonSimulatorPreviewSnapshotResponseV1Schema.parse({ protocolVersion: 1, snapshot });
        }
        throw new RpcError('Method not found', RPC_ERROR_CODES.METHOD_NOT_FOUND);
    },
});
beforeEach(async () => {
    rpcRequests.length = 0;
    snapshotResponse = null;
    storage.getState().applySettingsLocal({ experiments: true });
    storage.getState().applyMachines([createMachineFixture({ storageMode: 'plain', activeAt: Date.now() })], true, { sourceServerId: runtime.serverId });
    const { getServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
    const { resolveRuntimeFeatureDecisionFromSnapshot } = await import('@/sync/domains/features/featureDecisionRuntime');
    const features = await getServerFeaturesSnapshot({ serverId: runtime.serverId });
    expect(resolveRuntimeFeatureDecisionFromSnapshot({ featureId: 'devices.simulatorPreview',
        settings: storage.getState().settings, snapshot: features,
        scope: { scopeKind: 'spawn', serverId: runtime.serverId },
    })).toMatchObject({ state: 'enabled' });
});
const nowMs = () => 1_000;
const simulatorTab = {
    key: 'simulator:preview', kind: 'simulatorPreview', title: 'Simulator',
    resource: { kind: 'simulatorPreview', viewerId: 'viewer_1', selectedSimulatorId: 'sim_1' },
};

// Compile the real graph during collection, after its boundaries are installed, so a cold import is not
// charged to the first test's deadline.
await import('./SessionDetailsPanel');

describe('SessionDetailsPanel simulator runtime wiring', () => {

    it('keeps device choices separate when the mounted panel retargets between pane scopes', async () => {
        const { SessionDetailsPanel } = await import('./SessionDetailsPanel');
        const { SessionSimulatorPreviewPane } = await import('@/components/sessions/simulator/SessionSimulatorPreviewPane');
        const { createSimulatorPreviewDetailsTab } = await import('@/components/sessions/simulator/simulatorPreviewDetailsTab');
        const { useAppPaneScope } = await import('@/components/appShell/panes/hooks/useAppPaneScope');
        let retarget!: (scopeId: string) => void;
        let pane!: ReturnType<typeof useAppPaneScope>;
        function RetargetedPanel() {
            const [scopeId, setScopeId] = React.useState('session:s1');
            retarget = setScopeId;
            pane = useAppPaneScope(scopeId);
            return <SessionDetailsPanel sessionId="s1" routeServerId={runtime.serverId} scopeId={scopeId} nowMs={nowMs} />;
        }
        const screen = await renderScreen(<runtime.Wrapper><RetargetedPanel /></runtime.Wrapper>);
        const tab = createSimulatorPreviewDetailsTab({ title: 'Simulator' });
        await act(async () => pane.openDetailsTab(tab, { intent: 'pinned' }));
        await waitForHomeGovernance(() => expect(screen.tree.findByType(SessionSimulatorPreviewPane).props.viewModel.devices).toHaveLength(2));
        await act(async () => screen.tree.findByType(SessionSimulatorPreviewPane).props.actions.selectDevice('sim_2'));
        await act(async () => retarget('session:other-pane'));
        await act(async () => pane.openDetailsTab(tab, { intent: 'pinned' }));
        await waitForHomeGovernance(() => expect(screen.tree.findByType(SessionSimulatorPreviewPane).props.viewModel.selectedSimulatorId).toBe('sim_1'));
        await act(async () => retarget('session:s1'));
        await waitForHomeGovernance(() => expect(screen.tree.findByType(SessionSimulatorPreviewPane).props.viewModel.selectedSimulatorId).toBe('sim_2'));
    });

    it.each(['failed-refresh', 'late-refresh', 'removed'] as const)('retains the device across tab X and reopen (%s) without hidden work', async outcome => {
        const removed = outcome === 'removed';
        if (outcome === 'failed-refresh') snapshotResponse = async () => DaemonSimulatorPreviewSnapshotResponseV1Schema.parse({
            protocolVersion: 1, snapshot: { ...snapshot, refreshState: 'error' },
        });
        const { SessionDetailsPanel } = await import('./SessionDetailsPanel');
        const { SessionSimulatorPreviewPane } = await import('@/components/sessions/simulator/SessionSimulatorPreviewPane');
        const { createSimulatorPreviewDetailsTab } = await import('@/components/sessions/simulator/simulatorPreviewDetailsTab');
        const { useAppPaneScope } = await import('@/components/appShell/panes/hooks/useAppPaneScope');
        let renders = 0;
        function PresentedPanel() {
            const pane = useAppPaneScope('session:s1');
            return pane.scopeState?.details.isOpen ? <React.Profiler id="simulator" onRender={() => { renders++; }}>
                <SessionDetailsPanel sessionId="s1" routeServerId={runtime.serverId} scopeId="session:s1" nowMs={nowMs} />
            </React.Profiler> : null;
        }
        const screen = await renderScreen(<runtime.Wrapper><PresentedPanel /></runtime.Wrapper>);
        const tab = createSimulatorPreviewDetailsTab({ title: 'Simulator' });
        await act(async () => runtime.pane.openDetailsTab(tab, { intent: 'pinned' }));
        await waitForHomeGovernance(() => expect(screen.tree.findByType(SessionSimulatorPreviewPane).props.viewModel.devices).toHaveLength(2));
        await act(async () => screen.tree.findByType(SessionSimulatorPreviewPane).props.actions.selectDevice('sim_2'));
        expect(screen.tree.findByType(SessionSimulatorPreviewPane).props.viewModel.selectedSimulatorId).toBe('sim_2');
        await screen.pressByTestIdAsync(`session-details-tab-close-${tab.key}`);
        expect(runtime.pane.scopeState?.details.tabs).toEqual([]);
        expect(screen.tree.findAllByType(SessionSimulatorPreviewPane)).toHaveLength(0);
        const readsBefore = rpcRequests.filter(request => request.method === RPC_METHODS.DAEMON_SIMULATOR_PREVIEW_SNAPSHOT).length;
        const rendersBefore = renders;
        vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
        try {
            await act(async () => { await vi.advanceTimersByTimeAsync(300_000); });
            expect(renders - rendersBefore).toBe(0);
            expect(rpcRequests.filter(request => request.method === RPC_METHODS.DAEMON_SIMULATOR_PREVIEW_SNAPSHOT).length - readsBefore).toBe(0);
        } finally { vi.useRealTimers(); }
        if (removed) snapshotResponse = async () => DaemonSimulatorPreviewSnapshotResponseV1Schema.parse({
            protocolVersion: 1, snapshot: { ...snapshot, resources: snapshot.resources.slice(0, 1) },
        });
        let settleSnapshot: (() => void) | undefined;
        if (outcome === 'late-refresh') snapshotResponse = () => new Promise(resolve => {
            settleSnapshot = () => resolve(DaemonSimulatorPreviewSnapshotResponseV1Schema.parse({ protocolVersion: 1, snapshot }));
        });
        // The Session header opener creates this same fresh tab, with no retained selection input.
        await act(async () => runtime.pane.openDetailsTab(createSimulatorPreviewDetailsTab({ title: 'Simulator' }), { intent: 'pinned' }));
        if (outcome === 'late-refresh') {
            await waitForHomeGovernance(() => expect(settleSnapshot).toBeTypeOf('function'));
            await act(async () => settleSnapshot!());
        }
        await waitForHomeGovernance(() => expect(screen.tree.findByType(SessionSimulatorPreviewPane).props.viewModel.devices).toHaveLength(removed ? 1 : 2));
        const model = screen.tree.findByType(SessionSimulatorPreviewPane).props.viewModel;
        expect(model.selectedSimulatorId).toBe(removed ? null : 'sim_2');
        expect(model.devices.filter((device: { selected: boolean }) => device.selected).map((device: { simulatorId: string }) => device.simulatorId)).toEqual(removed ? [] : ['sim_2']);
        const { paneUiState } = await import('@/sync/domains/state/filePaneUiState');
        const { normalizePersistedPaneScopes } = await import('@/components/appShell/panes/model/paneScopePersistence');
        const saved = paneUiState.read('session:s1');
        expect(saved).toBeTruthy();
        expect(normalizePersistedPaneScopes({ 'session:s1': saved! }, false)['session:s1'].simulatorPreviewSelectedId).toBe('sim_2');
        if (removed) {
            await act(async () => screen.tree.findByType(SessionSimulatorPreviewPane).props.actions.selectDevice('sim_1'));
            expect(screen.tree.findByType(SessionSimulatorPreviewPane).props.viewModel.selectedSimulatorId).toBe('sim_1');
        }
    });

    it('discovers devices on opening the Simulator picker and leaves visible and hidden tabs idle', async () => {
        const { SessionDetailsPanel } = await import('./SessionDetailsPanel');
        const { createBrowserLaunchpadDetailsTab } = await import('@/components/browser/surfaces');
        const screen = await renderScreen(<runtime.Wrapper>
            <SessionDetailsPanel sessionId="s1" routeServerId={runtime.serverId} scopeId="session:s1" nowMs={nowMs} />
        </runtime.Wrapper>);
        await act(async () => runtime.pane.openDetailsTab(createBrowserLaunchpadDetailsTab(), { intent: 'pinned' }));
        await act(async () => {});
        expect(rpcRequests.filter(request => request.method === RPC_METHODS.DAEMON_SIMULATOR_PREVIEW_SNAPSHOT)).toEqual([]);
        vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
        try {
            await act(async () => runtime.pane.openDetailsTab(simulatorTab, { intent: 'pinned' }));
            await waitForHomeGovernance(() => expect(screen.findByTestId('session-simulator:s1')).toBeTruthy());
            await waitForHomeGovernance(() => expect(rpcRequests.filter(request =>
                request.method === RPC_METHODS.DAEMON_SIMULATOR_PREVIEW_SNAPSHOT)).toHaveLength(1));
            const acquired = rpcRequests.filter(request => request.method === RPC_METHODS.DAEMON_SIMULATOR_PREVIEW_SNAPSHOT).length;
            await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
            expect(rpcRequests.filter(request => request.method === RPC_METHODS.DAEMON_SIMULATOR_PREVIEW_SNAPSHOT)).toHaveLength(acquired);
            await screen.pressByTestIdAsync('session-simulator:s1-preview-bar-more');
            expect(rpcRequests.filter(request => request.method === RPC_METHODS.DAEMON_SIMULATOR_PREVIEW_SNAPSHOT)).toHaveLength(acquired);
            await chooseDropdownMenuItem(screen, 'session-simulator:s1-preview-bar-more', 'refresh-devices');
            await waitForHomeGovernance(() => expect(rpcRequests.filter(request =>
                request.method === RPC_METHODS.DAEMON_SIMULATOR_PREVIEW_SNAPSHOT)).toHaveLength(acquired + 1));
            await act(async () => runtime.pane.openDetailsTab(createBrowserLaunchpadDetailsTab(), { intent: 'pinned' }));
            await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
            expect(rpcRequests.filter(request => request.method === RPC_METHODS.DAEMON_SIMULATOR_PREVIEW_SNAPSHOT)).toHaveLength(acquired + 1);
        } finally {
            vi.useRealTimers();
        }
    });

    it.each(['failed', 'snapshot-failed', 'empty'] as const)('does not claim an empty simulator inventory before the daemon settles %s', async outcome => {
        let resolveSnapshot!: (value: unknown) => void;
        let rejectSnapshot!: (error: Error) => void;
        snapshotResponse = () => new Promise((resolve, reject) => {
            resolveSnapshot = resolve;
            rejectSnapshot = reject;
        });
        const { SessionDetailsPanel } = await import('./SessionDetailsPanel');
        const { createSimulatorPreviewDetailsTab } = await import('@/components/sessions/simulator/simulatorPreviewDetailsTab');
        const screen = await renderScreen(<runtime.Wrapper>
            <SessionDetailsPanel sessionId="s1" routeServerId={runtime.serverId} scopeId="session:s1" nowMs={nowMs} />
        </runtime.Wrapper>);
        await act(async () => runtime.pane.openDetailsTab(
            outcome === 'failed' ? simulatorTab : createSimulatorPreviewDetailsTab({ title: 'Simulator' }),
            { intent: 'pinned' },
        ));
        await waitForHomeGovernance(() => expect(resolveSnapshot).toBeTypeOf('function'));
        expect(screen.findByTestId('session-simulator:s1-preview-picker-loading')).toBeTruthy();
        expect(screen.findByTestId('session-simulator:s1-preview-picker-empty')).toBeNull();
        await act(async () => {
            if (outcome === 'failed') rejectSnapshot(new Error('Machine transport unavailable'));
            else resolveSnapshot(DaemonSimulatorPreviewSnapshotResponseV1Schema.parse({
                protocolVersion: 1, snapshot: { ...snapshot, resources: [], refreshState: outcome === 'snapshot-failed' ? 'error' : 'idle' },
            }));
        });
        await waitForHomeGovernance(() => expect(screen.findByTestId(
            `session-simulator:s1-preview-picker-${outcome === 'empty' ? 'empty' : 'unavailable'}`,
        )).toBeTruthy());
        expect(screen.findByTestId('session-simulator:s1-preview-picker-loading')).toBeNull();
        if (outcome !== 'empty') expect(screen.findByTestId('session-simulator:s1-preview-picker-empty')).toBeNull();
    });

    it('renders the Session opener\'s Simulator tab from the live daemon snapshot', async () => {
        const { SessionDetailsPanel } = await import('./SessionDetailsPanel');
        const { SessionSimulatorPreviewPane } = await import('@/components/sessions/simulator/SessionSimulatorPreviewPane');
        const { createSimulatorPreviewDetailsTab } = await import('@/components/sessions/simulator/simulatorPreviewDetailsTab');
        const screen = await renderScreen(<runtime.Wrapper>
            <SessionDetailsPanel sessionId="s1" routeServerId={runtime.serverId} scopeId="session:s1" nowMs={nowMs} />
        </runtime.Wrapper>);
        await act(async () => runtime.pane.openDetailsTab(createSimulatorPreviewDetailsTab({ title: 'Simulator' }), { intent: 'pinned' }));
        await waitForHomeGovernance(() => expect(
            screen.tree.findByType(SessionSimulatorPreviewPane).props.viewModel.devices
                .map((device: { simulatorId: string }) => device.simulatorId),
        ).toEqual(['sim_1', 'sim_2']));
    });

    it('renders the live daemon snapshot and preserves device selection through real actions', async () => {
        const { SessionDetailsPanel } = await import('./SessionDetailsPanel');
        const { SessionSimulatorPreviewPane } = await import('@/components/sessions/simulator/SessionSimulatorPreviewPane');
        const screen = await renderScreen(<runtime.Wrapper>
            <SessionDetailsPanel sessionId="s1" routeServerId={runtime.serverId} scopeId="session:s1" nowMs={nowMs} />
        </runtime.Wrapper>);
        await act(async () => runtime.pane.openDetailsTab(simulatorTab, { intent: 'pinned' }));
        await waitForHomeGovernance(() => expect(
            screen.tree.findByType(SessionSimulatorPreviewPane).props.viewModel.devices
                .map((device: { simulatorId: string }) => device.simulatorId),
        ).toEqual(['sim_1', 'sim_2']));
        const initial = screen.tree.findByType(SessionSimulatorPreviewPane);
        expect(initial.props.viewModel.devices.map((device: { simulatorId: string }) => device.simulatorId)).toEqual(['sim_1', 'sim_2']);
        expect(initial.props.viewModel.selectedSimulatorId).toBe('sim_1');
        expect(rpcRequests.some(request => request.method === RPC_METHODS.DAEMON_SIMULATOR_PREVIEW_SNAPSHOT)).toBe(true);
        // The viewer bar's device menu calls this same selection action.
        await act(async () => screen.tree.findByType(SessionSimulatorPreviewPane).props.actions.selectDevice('sim_2'));
        expect(screen.tree.findByType(SessionSimulatorPreviewPane).props.viewModel.selectedSimulatorId).toBe('sim_2');
    });

    it('uses a supplied canonical runtime without duplicating the live daemon side effects', async () => {
        const { SessionDetailsPanel } = await import('./SessionDetailsPanel');
        const { SessionSimulatorPreviewPane } = await import('@/components/sessions/simulator/SessionSimulatorPreviewPane');
        const { useSimulatorPreviewSessionSurfaceRuntime } = await import('@/sync/domains/devices/simulator/useSimulatorPreviewRuntime');
        function ControlledPanel() {
            const explicit = useSimulatorPreviewSessionSurfaceRuntime({
                machineId: 'machine-1', serverId: runtime.serverId, viewerId: 'explicit-viewer',
                selectedSimulatorId: 'sim_1', nowMs,
            });
            return <SessionDetailsPanel sessionId="s1" routeServerId={runtime.serverId} scopeId="session:s1"
                nowMs={nowMs} simulatorPreview={explicit} />;
        }
        const screen = await renderScreen(<runtime.Wrapper><ControlledPanel /></runtime.Wrapper>);
        await act(async () => runtime.pane.openDetailsTab(simulatorTab, { intent: 'pinned' }));
        await waitForHomeGovernance(() => expect(screen.tree.findByType(SessionSimulatorPreviewPane).props.viewModel.devices).toHaveLength(2));
        const pane = screen.tree.findByType(SessionSimulatorPreviewPane);
        expect(pane.props.viewModel.viewerId).toBe('explicit-viewer');
        expect(pane.props.viewModel.selectedSimulatorId).toBe('sim_1');
        // The viewer bar's device menu calls this same selection action.
        await act(async () => screen.tree.findByType(SessionSimulatorPreviewPane).props.actions.selectDevice('sim_2'));
        expect(screen.tree.findByType(SessionSimulatorPreviewPane).props.viewModel.selectedSimulatorId).toBe('sim_2');
        expect(rpcRequests.filter(request => request.method === RPC_METHODS.DAEMON_SIMULATOR_PREVIEW_SNAPSHOT)).toHaveLength(1);
    });
});
