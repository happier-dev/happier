import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DaemonContributionRegistryProjectionDescribeResponseSchema, PluginProjectionV2Schema} from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { DiscussionOpenedSummaryV1Schema} from '@happier-dev/protocol/discussions/actions';
import { FeaturesResponseSchema } from '@happier-dev/protocol/features/payload/featuresResponseSchema';
import { PEER_MEDIATION_OBSERVABILITY_SUBSCRIBE_SOCKET_EVENT } from '@happier-dev/protocol/machines/peer/mediation/observability/v1';
import { RPC_ERROR_CODES, RPC_METHODS } from '@happier-dev/protocol/rpc';
import { z } from 'zod/mini';
import { normalizePluginUiDestinationBindingV1 } from '@happier-dev/protocol/plugins/ui';
import { createMachineFixture, createSessionFixture, flushHookEffects, renderScreen } from '@/dev/testkit';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { storage } from '@/sync/domains/state/storageStore';
import type { BrowserControlState } from '@/sync/domains/browser/control';
import type { BrowserLaunchpadRow } from '@/sync/domains/browser/targets';
import { EMPTY_PLUGIN_UI_PROJECTION, type PluginUiSurfacePlacementProjection } from '@/sync/domains/plugins/ui/projection';
import type { DetailsSurfaceRenderInputV1 } from '@/components/appShell/panes/details/surfaces';
import type { DetailsTabState } from '@/components/appShell/panes/details/workspace/detailsWorkspaceTypes';
import type { MountedSessionBoardController } from '@/components/sessions/board/SessionBoardControllerProvider';
import type { SessionDetailsPanelPluginRuntimeState } from './useSessionDetailsPanelPluginRuntime';
import { installSessionDetailsPanelCommonModuleMocks } from './sessionDetailsPanelTestHelpers';
import { installSessionPaneRuntimeTestHarness } from './sessionPaneRuntimeTestHarness';
import { createSessionBoardDetailsTab, createSessionCommitDetailsTab, createSessionDiscussionDetailsTab } from './details/sessionDetailsTabBuilders';
import { createWorkspaceFileDetailsTab } from '@/components/appShell/panes/details/fileDetailsTab';
import { createHydratedPlainMachineFixture, createMachineReadBatchResponseFixture, createPlainMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';

vi.mock('socket.io-client', async (importOriginal) =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
installSessionDetailsPanelCommonModuleMocks();
// Browser launchpad discovery is served by this Account's explicitly admitted daemon.
const browserMachine = createPlainMachineRowFixture({ id: 'machine-1', accountId: 'account-a' });
const observabilitySubscriptions: string[] = [];
const detailsFeatures = createRootLayoutFeaturesResponse({ features: {
    browser: { enabled: true, viewTargets: { enabled: true } },
    machines: FeaturesResponseSchema.parse({ features: { machines: {
        enabled: true,
        peerMediation: { enabled: true, observability: { enabled: true } },
    } } }).features.machines,
} });
const runtime = installSessionPaneRuntimeTestHarness({
    features: () => detailsFeatures,
    request: async (url, init) => {
        const path = new URL(String(url)).pathname;
        if (path === '/v1/machines/read-batch' && init?.method === 'POST') {
            return createMachineReadBatchResponseFixture(init.body, id => id === browserMachine.id ? browserMachine : null);
        }
        if ((init?.method ?? 'GET') === 'GET' && path === '/v1/machines/machine-1') {
            return Response.json({ machine: browserMachine });
        }
        return null;
    },
    configureSocket: socket => {
        vi.mocked(socket.connect).mockImplementation(() => {
            socket.connected = true;
            socket.id = 'browser-pane-socket';
            for (const listener of socket.listeners('connect')) listener();
            return socket;
        });
        vi.spyOn(socket, 'emit').mockImplementation((event) => {
            if (event === PEER_MEDIATION_OBSERVABILITY_SUBSCRIBE_SOCKET_EVENT) observabilitySubscriptions.push(event);
            return socket;
        });
        vi.spyOn(socket, 'emitWithAck').mockImplementation(async (event, payload) => {
            if (event !== 'rpc-call') throw new Error(`Unexpected Browser pane transport event: ${event}`);
            const request = z.looseObject({ method: z.string(), params: z.unknown() }).parse(payload);
            if (request.method === `machine-1:${RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE}`) {
                return { ok: true, result: DaemonContributionRegistryProjectionDescribeResponseSchema.parse({
                    protocolVersion: 1, projection: PluginProjectionV2Schema.parse({ v: 2, generation: 9, familiesById: {} }),
                }) };
            }
            return { ok: false, error: 'Method not found', errorCode: RPC_ERROR_CODES.METHOD_NOT_FOUND };
        });
    },
});
// Resolve the heavy real Sync graph after installing transport boundaries, during
// collection; per-test hooks retain their existing timeout and reset behavior.
await loadSyncSingletonForTests();
await Promise.all([
    import('@/components/discussions/DiscussionDetailsView'),
    import('./SessionDetailsPanel'),
    import('./surfaces/sessionDetailsSurfaceRenderers'),
]);
beforeEach(async () => {
    observabilitySubscriptions.length = 0;
    vi.stubGlobal('location', { origin: 'https://pane-browser-client.test' });
    const { getServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
    const snapshot = await getServerFeaturesSnapshot({ serverId: runtime.serverId, force: true });
    expect(snapshot.status, snapshot.status === 'error' ? snapshot.reason : snapshot.status).toBe('ready');
});
afterEach(() => vi.unstubAllGlobals());

async function renderInput(tab: DetailsTabState, active = true): Promise<DetailsSurfaceRenderInputV1> {
    const { createDetailsSurfaceDescriptor } = await import('@/components/appShell/panes/details/surfaces');
    const scope = { kind: 'session' as const, sessionId: 's1', serverId: runtime.serverId, machineId: 'machine-1' };
    return { tab, scope, region: 'details', active,
        descriptor: createDetailsSurfaceDescriptor({ tab, scope, region: 'details' }),
        callbacks: { replaceTab: (...args) => runtime.pane.replaceDetailsTab(...args) },
    };
}

async function renderers(overrides: Partial<Parameters<typeof import('./surfaces/sessionDetailsSurfaceRenderers')['createSessionDetailsSurfaceRenderers']>[0]> = {}) {
    const { createSessionDetailsSurfaceRenderers } = await import('./surfaces/sessionDetailsSurfaceRenderers');
    return createSessionDetailsSurfaceRenderers({
        sessionId: 's1', scopeId: 'session:s1', serverId: runtime.serverId, machineId: 'machine-1',
        openFileTab: (path, intent) => runtime.pane.openDetailsTab(createWorkspaceFileDetailsTab(path), { intent }),
        getStartEditingFileHandler: () => () => {},
        sessionScreenTestIdsEnabled: true, closeDetailsTab: (key) => runtime.pane.closeDetailsTab(key),
        ...overrides,
    });
}

describe('SessionDetailsPanel browser product mount', () => {
    it('shows a folder gallery in Files within the destination that opened it', async () => {
        const { createWorkspaceGalleryDetailsTab } = await import('@/components/appShell/panes/details/galleryDetailsTab');
        const { useAppPaneScope } = await import('@/components/appShell/panes/hooks/useAppPaneScope');
        const scopeId = 'session:s1:detached';
        storage.getState().applySessions([createSessionFixture({
            id: 's1', serverId: runtime.serverId, active: true,
            metadata: { machineId: 'machine-1', path: '/repo', host: 'test-machine' },
        })]);
        const machine = createHydratedPlainMachineFixture({
            id: 'machine-1', accountId: 'account-a', machine: { activeAt: Date.now(), presenceProtocolVersion: 1 },
        });
        storage.getState().applyMachines([machine], true, { sourceServerId: runtime.serverId });
        const { publishMachineInventoryForTest } = await import('@/dev/testkit/harness/machinePresence');
        const accountScope = runtime.accountScope;
        if (!accountScope) throw new Error('Expected the Gallery Home');
        await publishMachineInventoryForTest(accountScope, [machine]);
        const { sync } = await import('@/sync/sync');
        expect((await sync.ensureSessionVisibleForMessageRoute('s1', {
            serverId: runtime.serverId, forceRefresh: true, hydrateMessages: false,
        })).kind).toBe('available');
        const input = await renderInput({ ...createWorkspaceGalleryDetailsTab({ kind: 'gallery', path: 'media/screenshots' }), isPinned: true, isPreview: false });
        const renderer = (await renderers({ scopeId })).find(candidate => candidate.id === 'session-gallery')!;
        let destination: ReturnType<typeof useAppPaneScope> | undefined;
        function GalleryDestination() {
            destination = useAppPaneScope(scopeId);
            return <>{renderer.render(input)}</>;
        }
        const screen = await renderScreen(<runtime.Wrapper><GalleryDestination /></runtime.Wrapper>);
        try {
            const header = screen.root.findAll(node => Array.isArray(node.props.menuActions)
                && node.props.menuActions.some((item: { id: string }) => item.id === 'show-in-files'))[0]!;
            const showInFiles = header.props.menuActions.find((item: { id: string }) => item.id === 'show-in-files');
            await act(async () => showInFiles.onSelect());
            expect(destination?.scopeState?.right.activeTabId).toBe('files');
            expect(runtime.pane.scopeState?.right.activeTabId).not.toBe('files');
        } finally {
            await screen.unmount();
        }
    });

    it.each(['local', 'remote'] as const)('retires a controlled %s Browser page on Close tab while preserving a switched-away page', async kind => {
        const { SessionDetailsPanel } = await import('./SessionDetailsPanel');
        const { BrowserShell } = await import('@/components/browser/BrowserShell');
        const { createBrowserViewDetailsTab } = await import('@/components/browser/surfaces/browserSurfaceDetailsTabModel');
        const { DetailsTabLifetimeScope } = await import('@/components/appShell/panes/details/workspace/detailsTabLifetime');
        const { useAppPaneScope } = await import('@/components/appShell/panes/hooks/useAppPaneScope');
        const { createRetainedPresentationSlotsStore, RetainedPresentationSlotsProvider } = await import('@/components/ui/presentation/retainedPresentationSlots');
        const retained = createRetainedPresentationSlotsStore();
        const browser = createBrowserViewDetailsTab({ scope: 'sessionDetails', target: kind === 'local' ? {
            kind: 'localServicePreview', targetId: 'close-preview', sessionId: 's1', machineId: 'machine-1',
            display: { title: 'Preview' },
        } : {
            kind: 'streamedBrowser', targetId: 'remote-browser', streamId: 'remote-stream',
            daemonView: { browserSessionId: 'agent-browser', viewId: 'agent-page' },
            display: { title: 'Remote page' },
        } });
        function Destination() {
            const pane = useAppPaneScope('session:s1');
            const tab = pane.scopeState?.details.tabs.find(tab => tab.key === browser.key);
            // The controlled destination borrows the real workspace's tab lifetime, as PaneTabDestination does.
            return tab ? <DetailsTabLifetimeScope scopeId="session:s1" tabKey={tab.key}>
                <SessionDetailsPanel sessionId="s1" routeServerId={runtime.serverId} scopeId="session:s1"
                    destinationTab={tab} destinationActive={pane.scopeState?.details.activeTabKey === tab.key} presentation="screen" />
            </DetailsTabLifetimeScope> : null;
        }
        const screen = await renderScreen(<runtime.Wrapper><RetainedPresentationSlotsProvider store={retained}>
            <Destination />
        </RetainedPresentationSlotsProvider></runtime.Wrapper>);
        await act(async () => runtime.pane.openDetailsTab(browser, { intent: 'pinned' }));
        await flushHookEffects();
        const shell = screen.findByType(BrowserShell);
        expect(retained.getPortalSnapshot()).toHaveLength(1);
        await act(async () => runtime.pane.openDetailsTab(createWorkspaceFileDetailsTab('sibling.txt'), { intent: 'pinned' }));
        await act(async () => { runtime.pane.setActiveDetailsTab(browser.key); });
        expect(screen.findByType(BrowserShell)).toBe(shell);
        await act(async () => shell.props.onCloseTab());
        await flushHookEffects();
        expect(runtime.pane.scopeState?.details.tabs.find(tab => tab.key === browser.key)).toBeUndefined();
        expect(runtime.pane.scopeState?.details.tabs.find(tab => tab.key === 'file:sibling.txt')).toBeDefined();
        expect(retained.getPortalSnapshot()).toHaveLength(0);
        expect(screen.findAllByType(BrowserShell)).toHaveLength(0);
    });
    it('selects the retained Browser tab when its view receives a focus Action', async () => {
        const { SessionDetailsPanel } = await import('./SessionDetailsPanel');
        const { BrowserShell } = await import('@/components/browser/BrowserShell');
        const { createBrowserViewDetailsTab } = await import('@/components/browser/surfaces/browserSurfaceDetailsTabModel');
        const { createDefaultRuntimeActionExecutor } = await import('@/sync/ops/actions/defaultRuntimeActionExecutor');
        const browser = createBrowserViewDetailsTab({ scope: 'sessionDetails', target: {
            kind: 'externalUrl', targetId: 'focus-browser', url: 'https://browser.example.test/focus',
        } });
        const sibling = createWorkspaceFileDetailsTab('sibling.txt');
        const screen = await renderScreen(<runtime.Wrapper>
            <SessionDetailsPanel sessionId="s1" routeServerId={runtime.serverId} scopeId="session:s1" />
        </runtime.Wrapper>);
        await act(async () => { runtime.pane.openDetailsTab(browser, { intent: 'pinned' }); });
        await flushHookEffects();
        const shell = screen.findByType(BrowserShell);
        const state: BrowserControlState = shell.props.state;
        const view = Object.values(state.viewsById)[0];
        expect(view).toBeDefined();
        const { browserSessionId, viewId } = view!;

        await act(async () => { runtime.pane.openDetailsTab(sibling, { intent: 'pinned' }); });
        expect(runtime.pane.scopeState?.details.activeTabKey).toBe(sibling.key);
        expect(screen.findByType(BrowserShell)).toBe(shell);
        const execute = createDefaultRuntimeActionExecutor();
        let result: unknown;
        await act(async () => {
            result = await execute({ actionId: 'browser.view.focus',
                input: { kind: 'focusView', commandId: 'focus-browser', browserSessionId, viewId }, context: {} });
        });
        expect(result).toMatchObject({ status: 'dispatched', commandId: 'focus-browser' });
        expect(runtime.pane.scopeState?.details.activeTabKey).toBe(browser.key);
        expect(screen.findByType(BrowserShell)).toBe(shell);
    });
    it('mounts a populated Details destination without subscribing to unrendered peer diagnostics', async () => {
        storage.getState().applyMachines([createMachineFixture({ id: 'machine-1', activeAt: Date.now() })]);
        const { SessionDetailsPanel } = await import('./SessionDetailsPanel');
        const screen = await renderScreen(<runtime.Wrapper>
            <SessionDetailsPanel sessionId="s1" routeServerId={runtime.serverId} scopeId="session:s1" paneSurfaceScope={{
                targetKind: 'session', sessionId: 's1', serverId: runtime.serverId, machineId: 'machine-1',
                pluginUiProjection: null, pluginBrowserProjection: null, projectionPhase: 'unavailable',
                interactionEnabled: false, platform: 'web',
            }} />
        </runtime.Wrapper>);
        await act(async () => runtime.pane.openDetailsTab(createWorkspaceFileDetailsTab('a.txt'), { intent: 'pinned' }));
        await flushHookEffects();
        expect(runtime.pane.scopeState?.details.tabs.map(tab => tab.key)).toEqual(['file:a.txt']);
        expect(screen.tree.findAllByProps({ testID: 'session-details-open-browser' }).length).toBeGreaterThan(0);
        expect(observabilitySubscriptions).toEqual([]);
    });

    it('retains the exact new draft and source anchor through the real Discussion tab renderer', async () => {
        await renderScreen(<runtime.Wrapper />);
        const { DiscussionDetailsView } = await import('@/components/discussions/DiscussionDetailsView');
        const draftId = '00000000-0000-5000-8000-000000000007';
        const anchor = { kind: 'session' as const, sessionId: 's1', messageId: 'source-answer' };
        const tab = createSessionDiscussionDetailsTab({ kind: 'new', address: { serverId: runtime.serverId, sessionId: 's1' }, draftId, anchor });
        await act(async () => runtime.pane.openDetailsTab(tab, { intent: 'preview' }));
        const input = await renderInput(runtime.pane.scopeState!.details.tabs[0]);
        const renderer = (await renderers()).find(candidate => candidate.id === 'session-discussion');
        const element = renderer?.render(input);
        if (!React.isValidElement<React.ComponentProps<typeof DiscussionDetailsView>>(element)) throw new Error('Expected discussion destination');
        expect(element.props.target).toEqual({ kind: 'new', address: { serverId: runtime.serverId }, draftId, anchor });
    });
    it('opens the same Browser pane as the viewer dock without adding a competing Details launchpad', async () => {
        storage.getState().applyMachines([createMachineFixture({ id: 'machine-1', activeAt: Date.now() })]);
        const { SessionDetailsPanel } = await import('./SessionDetailsPanel');
        const screen = await renderScreen(<runtime.Wrapper>
            <SessionDetailsPanel sessionId="s1" routeServerId={runtime.serverId} scopeId="session:s1" />
        </runtime.Wrapper>);
        await act(async () => runtime.pane.openDetailsTab(createWorkspaceFileDetailsTab('a.txt'), { intent: 'pinned' }));
        // Two destinations keep the strip visible; one file intentionally owns its own header.
        await act(async () => runtime.pane.openDetailsTab(createWorkspaceFileDetailsTab('b.txt'), { intent: 'pinned' }));
        await flushHookEffects();
        await screen.pressByTestIdAsync('session-details-open-browser');
        expect(runtime.pane.scopeState?.right).toMatchObject({ isOpen: true, activeTabId: 'browser' });
        expect(runtime.pane.scopeState?.details.tabs.map(tab => tab.key)).toEqual(['file:a.txt', 'file:b.txt']);
        // With the page itself open in a tab, a second view of it is not offered beside it.
        const { createBrowserLaunchpadDetailsTab } = await import('@/components/browser/surfaces');
        await act(async () => runtime.pane.openDetailsTab(createBrowserLaunchpadDetailsTab(), { intent: 'pinned' }));
        await flushHookEffects();
        expect(screen.findHostByTestId('session-details-open-browser')).toBeNull();
    });

    it('keeps the right-pane toggle reachable when one file’s header takes the pane controls', async () => {
        storage.getState().applyMachines([createMachineFixture({ id: 'machine-1', activeAt: Date.now() })]);
        const { SessionDetailsPanel } = await import('./SessionDetailsPanel');
        const screen = await renderScreen(<runtime.Wrapper>
            <SessionDetailsPanel sessionId="s1" routeServerId={runtime.serverId} scopeId="session:s1" />
        </runtime.Wrapper>);
        await act(async () => runtime.pane.openDetailsTab(createWorkspaceFileDetailsTab('a.txt'), { intent: 'pinned' }));
        await flushHookEffects();
        // One tab with its own header: the strip yields (its launchers go with it), the pane's toggle does not.
        await vi.waitFor(() => {
            expect(screen.findAllHostsByTestId('file-details-header.root')).toHaveLength(1);
            expect(screen.findAllHostsByTestId('session-details-open-browser')).toHaveLength(0);
        }, { timeout: 10000 });
        expect(screen.findAllHostsByTestId('session-details-right-pane-toggle')).toHaveLength(1);
    });

    it('commit Back closes only the commit destination and preserves the other tab', async () => {
        const { SessionDetailsPanel } = await import('./SessionDetailsPanel');
        const { SessionCommitDetailsView } = await import('@/components/sessions/files/views/SessionCommitDetailsView');
        const screen = await renderScreen(<runtime.Wrapper>
            <SessionDetailsPanel sessionId="s1" routeServerId={runtime.serverId} scopeId="session:s1" />
        </runtime.Wrapper>);
        const commit = createSessionCommitDetailsTab('abc123');
        if (!commit) throw new Error('Expected a canonical commit tab');
        await act(async () => runtime.pane.openDetailsTab(createWorkspaceFileDetailsTab('a.txt'), { intent: 'pinned' }));
        await act(async () => runtime.pane.openDetailsTab(commit, { intent: 'pinned' }));
        const view = screen.tree.findByType(SessionCommitDetailsView);
        await act(async () => view.props.onBack());
        expect(runtime.pane.scopeState?.details.isOpen).toBe(true);
        expect(runtime.pane.scopeState?.details.tabs.map(tab => tab.key)).toEqual(['file:a.txt']);
    });

    it('registers the browser details renderer with the hosted-plugin launchpad rows', async () => {
        const { BrowserDetailsSurface, createBrowserLaunchpadDetailsTab } = await import('@/components/browser/surfaces');
        await renderScreen(<runtime.Wrapper />);
        const rows = [{
            id: 'pluginHostedWeb:preview-pane', section: 'plugin', sourceKind: 'hostedPluginWeb',
            title: 'Preview pane', subtitle: 'localhost:4173', detail: 'acme.preview',
            target: { kind: 'hostedPluginWeb', targetId: 'preview-pane', pluginId: 'acme.preview',
                contributionId: 'preview-pane', display: { title: 'Preview pane', addressLabel: 'localhost:4173' } },
            currentUrl: 'https://plugins.happier.test/preview-pane/', currentUrlExpiresAt: 3_000,
            disabledReason: null, lastSeenAt: 2_000,
        }] satisfies readonly BrowserLaunchpadRow[];
        const tab = { ...createBrowserLaunchpadDetailsTab(), isPinned: true, isPreview: false };
        const input = await renderInput(tab);
        const renderer = (await renderers({ launchpadRows: rows, launchpadRefreshStatus: 'idle', launchpadRefreshError: null }))
            .find(candidate => candidate.id === 'browser-view-details-surface');
        expect(renderer?.canRender(input)).toBe(true);
        const element = renderer?.render(input);
        if (!React.isValidElement<React.ComponentProps<typeof BrowserDetailsSurface>>(element)) throw new Error('Expected browser surface');
        expect(element.type).toBe(BrowserDetailsSurface);
        expect(element.props.launchpadRows).toBe(rows);
        expect(element.props.launchpadRefreshStatus).toBe('idle');
        expect(element.props.launchpadRefreshError).toBeNull();
    });

    it('renders the qualified admitted plugin destination and rejects a same-named foreign destination', async () => {
        const { PluginSurfacePlacementHost } = await import('@/components/plugins/surfaces');
        const { SurfaceStateCard } = await import('@/components/ui/surfaces/SurfaceStateCard');
        const { createPluginDetailsDestinationTab } = await import('@/components/appShell/panes/details/surfaces/pluginDetailsDestination');
        const binding = normalizePluginUiDestinationBindingV1({
            pluginId: 'com.example.viewer', destinationId: 'workspace-file',
            rendererId: 'workspace-file-renderer', container: 'detailsTab',
            target: { kind: 'session', sessionIdPath: '/session/id' },
        });
        if (!binding) throw new Error('Expected an admitted Session destination');
        const placement = {
            id: 'surfacePlacement:com.example.viewer:workspace-file', pluginId: 'com.example.viewer',
            occurrenceId: 'com-example-viewer-occurrence', contributionKind: 'surfacePlacement',
            descriptorId: 'workspace-file', binding, target: binding.target,
            renderer: { kind: 'reactNative', contributionId: 'workspace-file-renderer' },
            display: { developerFallback: 'Workspace file viewer' },
            availability: { state: 'available', reason: 'available', diagnostics: [] }, headerActions: [],
        } satisfies PluginUiSurfacePlacementProjection;
        const projection = { ...EMPTY_PLUGIN_UI_PROJECTION, generation: 4, surfacePlacementsById: { [placement.id]: placement } };
        const renderer = (await renderers({ pluginUiProjection: projection, pluginUiProjectionPhase: 'current',
            pluginUiInteractionEnabled: true, platform: 'web' })).find(candidate => candidate.id === 'plugin-details-destination:session');
        expect(renderer).toBeDefined();
        for (const [pluginId, admitted] of [['com.example.viewer', true], ['com.example.other', false]] as const) {
            const tab = { ...createPluginDetailsDestinationTab({
                destination: { pluginId, localId: 'workspace-file' }, title: 'Workspace file viewer',
            }), isPinned: true, isPreview: false };
            const input = await renderInput(tab);
            // This generic renderer owns both accepted resources and their visible denial.
            expect(renderer?.canRender(input)).toBe(true);
            const screen = await renderScreen(<runtime.Wrapper>{renderer?.render(input)}</runtime.Wrapper>);
            try {
                const hosts = screen.root.findAllByType(PluginSurfacePlacementHost);
                if (admitted) {
                    expect(hosts.map(host => host.props.placement)).toEqual([placement]);
                } else {
                    expect(hosts).toHaveLength(0);
                    expect(screen.findByType(SurfaceStateCard)?.props).toMatchObject({
                        testID: 'details-surface-fallback-unavailable',
                        diagnosticCode: 'details_destination_not_admitted',
                    });
                }
            } finally {
                await screen.unmount();
            }
        }
    });

    it.each([
        { phase: 'current' as const, interactionEnabled: true },
        { phase: 'retainedOffline' as const, interactionEnabled: false },
    ])('passes file context without granting interaction to a $phase projection', async ({ phase, interactionEnabled }) => {
        await renderScreen(<runtime.Wrapper />);
        const projection = { ...EMPTY_PLUGIN_UI_PROJECTION, generation: 9 };
        const input = await renderInput({ ...createWorkspaceFileDetailsTab('README.md'), isPinned: true, isPreview: false });
        const renderer = (await renderers({ pluginUiProjection: projection, pluginUiProjectionPhase: phase,
            pluginUiInteractionEnabled: true, platform: 'web' })).find(candidate => candidate.id === 'session-file');
        const element = renderer?.render(input);
        if (!React.isValidElement<React.ComponentProps<typeof import('./SessionDetailsPanelDetailViews')['SessionFileDetailsViewForPanel']>>(element)) {
            throw new Error('Expected the real file-view adapter');
        }
        expect(element.props.openableContentViewer).toMatchObject({
            targetKind: 'session', projection, details: input,
            scopedLaunchFacts: { serverId: runtime.serverId, machineId: 'machine-1', interactionEnabled },
        });
    });

    it('carries the real exact-Home caller runtime into Board and retires it when Session access disappears', async () => {
        const { createHappierSocket } = await import('@happier-dev/sync-client');
        const boundary = createHappierSocket({ endpoint: 'https://session-pane.test', token: 'socket-boundary-precondition', clientType: 'user-scoped' });
        try {
            expect(vi.isMockFunction(boundary.socket.connect), 'Happier Socket must consume the configured SDK network boundary').toBe(true);
        } finally {
            await boundary.transport.destroy();
        }
        storage.getState().applyMachines([createHydratedPlainMachineFixture({
            id: 'machine-1', accountId: 'account-a', machine: { activeAt: Date.now(), presenceProtocolVersion: 1 },
        })]);
        const { resolveServerCredentialAccountScope } = await import('@/sync/domains/scope/serverCredentialAccountScope');
        expect(await resolveServerCredentialAccountScope(runtime.serverId)).toMatchObject({
            kind: 'bound', scope: { serverId: runtime.serverIdentityId, accountId: 'account-a' },
        });
        const { SessionDetailsPanel } = await import('./SessionDetailsPanel');
        const { SessionBoardDetailsSurface } = await import('@/components/sessions/board/SessionBoardDetailsSurface');
        const { SessionBoardControllerProvider, useMountedSessionBoardController } = await import('@/components/sessions/board/SessionBoardControllerProvider');
        const { useSessionDetailsPanelPluginRuntime } = await import('./useSessionDetailsPanelPluginRuntime');
        let mounted: MountedSessionBoardController | null = null;
        let projected: SessionDetailsPanelPluginRuntimeState | null = null;
        function Probe() {
            mounted = useMountedSessionBoardController({ serverId: runtime.serverId, sessionId: 's1' });
            projected = useSessionDetailsPanelPluginRuntime({ sessionId: 's1', routeServerId: runtime.serverId });
            return null;
        }
        const readMounted = () => mounted;
        const readProjected = () => projected;
        const screen = await renderScreen(<runtime.Wrapper><SessionBoardControllerProvider serverId={runtime.serverId} sessionId="s1">
            <Probe /><SessionDetailsPanel sessionId="s1" routeServerId={runtime.serverId} scopeId="session:s1" />
        </SessionBoardControllerProvider></runtime.Wrapper>);
        await act(async () => runtime.pane.openDetailsTab(createSessionBoardDetailsTab(), { intent: 'pinned' }));
        await flushHookEffects({ cycles: 30 });
        const caller = readMounted()?.callerHostedHtmlRuntime;
        expect(caller).not.toBeNull();
        if (!caller) throw new Error('Expected current exact-Home caller authority');
        expect(caller.serverIdentityId).toBe(runtime.serverIdentityId);
        expect(caller.accountId).toBe('account-a');
        expect(caller.lifetime.isCurrent()).toBe(true);
        const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
        const { isServerReachabilityNetworkAllowed, peekServerReachabilityState } = await import('@/sync/runtime/connectivity/serverReachabilitySupervisorPool');
        const { isMachineOnline } = await import('@/utils/sessions/machineUtils');
        const state = storage.getState();
        const machine = state.machines['machine-1'];
        const lifetime = captureActiveServerAccountScopeLifetime();
        const demandQualification = {
            endpointStatus: state.endpointStatus, endpointReason: state.endpointReason,
            machinePresent: Boolean(machine), machineOnline: machine ? isMachineOnline(machine) : false,
            accountScope: lifetime?.scope ?? null, accountCurrent: lifetime?.isCurrent() ?? null,
            networkAllowed: isServerReachabilityNetworkAllowed(),
            reachability: peekServerReachabilityState('https://session-pane.test'),
        };
        expect(readProjected(), `Projection qualification: ${JSON.stringify(demandQualification)}`).toMatchObject({
            phase: 'current', interactionEnabled: true, machineId: 'machine-1', serverId: runtime.serverId,
            pluginUiProjection: { generation: 9 },
        });
        expect(caller.admittedHostMethods).toEqual(expect.arrayContaining(['readResource', 'watchResource']));
        expect(screen.tree.findByType(SessionBoardDetailsSurface).props.callerHostedHtmlRuntime).toBe(caller);
        const controller = caller.createRequestController(() => {});
        const currentMachine = storage.getState().machines['machine-1'];
        if (!currentMachine) throw new Error('Expected the current Session Machine');
        await act(async () => storage.getState().applyMachineActivityUpdates([
            { id: currentMachine.id, active: false, activeAt: Date.now() },
        ]));
        await flushHookEffects();
        // Offline retains display attribution and the admitted catalog, without resource authority.
        expect(readProjected()).toMatchObject({ phase: 'retainedOffline', interactionEnabled: false,
            machineId: 'machine-1', pluginUiProjection: { generation: 9 } });
        expect(caller.lifetime.isCurrent()).toBe(true);
        expect(readMounted()?.callerHostedHtmlRuntime?.admittedHostMethods).not.toEqual(expect.arrayContaining(['readResource', 'watchResource']));
        await expect(controller.handleRequest({
            requestId: 'offline-resource', method: 'readResource', payload: { resource: { pluginId: 'acme.review', localId: 'status' } },
        })).resolves.toEqual({ code: 'unavailable', diagnostics: ['plugin_resource_not_found'] });
        controller.dispose();
        const session = storage.getState().sessions.s1;
        const access = session.access;
        if (!access) throw new Error('Expected canonical Session access');
        await act(async () => storage.getState().applySessions([{ ...session, access: {
            ...access, capabilities: { ...access.capabilities, readTranscript: false },
        } }]));
        expect(storage.getState().sessions.s1.access?.capabilities.readTranscript,
            'The canonical Session producer must publish read-access revocation').toBe(false);
        await flushHookEffects();
        expect(caller.lifetime.isCurrent()).toBe(false);
    });

    it('replaces an opened discussion title under the same real tab key', async () => {
        await renderScreen(<runtime.Wrapper />);
        const { DiscussionDetailsView } = await import('@/components/discussions/DiscussionDetailsView');
        const tab = createSessionDiscussionDetailsTab({
            kind: 'discussion', address: { serverId: runtime.serverId, sessionId: 's1' }, discussionId: 'discussion-1', messageId: 'question-1',
        });
        await act(async () => runtime.pane.openDetailsTab(tab, { intent: 'pinned' }));
        // Linked discussions need a visible fallback before their Home title arrives.
        expect(runtime.pane.scopeState!.details.tabs[0].title.trim().length).toBeGreaterThan(0);
        const input = await renderInput(runtime.pane.scopeState!.details.tabs[0]);
        const renderer = (await renderers()).find(candidate => candidate.id === 'session-discussion');
        const element = renderer?.render(input);
        if (!React.isValidElement<React.ComponentProps<typeof DiscussionDetailsView>>(element)) throw new Error('Expected discussion destination');
        const opened = DiscussionOpenedSummaryV1Schema.parse({
            id: 'discussion-1', ownerAccountId: runtime.accountScope?.accountId, encryptionMode: 'plain',
            keyReadiness: true, dataEncryptionKey: null, access: 'owner',
            anchor: { kind: 'session', sessionId: 's1' }, creationLocalId: null, title: 'Release readiness',
            latestMessage: { id: 'message-1', localId: null, seq: 1, authorAccountId: null,
                accountActor: null, producerV1: null, createdAt: 1 },
            messageSeq: 1, lastReadSeq: 1, unreadCount: 0, unreadMentionCount: 0,
            recentAuthorAccountIds: [], archivedAt: null,
            capabilities: { postMessages: true, rename: true, archive: true, restore: false, askAgent: true, sendToSession: true,
                manageAccess: true, leave: false },
        });
        await act(async () => element.props.onOpened?.(opened));
        expect(runtime.pane.scopeState?.details.tabs).toHaveLength(1);
        expect(runtime.pane.scopeState?.details.tabs[0]).toMatchObject({ key: tab.key, title: opened.title, isPinned: true,
            resource: { target: { discussionId: opened.id, messageId: 'question-1' } } });
    });
});
