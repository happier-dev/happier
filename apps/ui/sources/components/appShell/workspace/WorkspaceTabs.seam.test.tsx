import { replacePersistentUiStateForTest, PersistedPaneScopesSchema } from '@/dev/testkit/harness/persistentUiState';
/** @vitest-environment jsdom */
import * as React from 'react';
import { WorkspaceKeyboardShortcuts } from './useWorkspaceKeyboardShortcuts';
import 'fake-indexeddb/auto';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, onTestFailed, vi } from 'vitest';
import { WorkspaceClosedTabsListOutputSchema } from '@happier-dev/protocol/actions/workspaceActionFamily';
import { PROJECT_ACCOUNT_ROWS_ROUTE_V1 } from '@happier-dev/protocol/projects/projectAccountRowsV1';
import { createPlainProjectAccountRowListFixture } from '@/dev/testkit/fixtures/projectAccountRows';
import { createSessionFixture, installBrowserStorageLockBoundary, invokeTestInstanceHandler, renderScreen, standardCleanup } from '@/dev/testkit';
import { serveActionHomes } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import type { WorkspaceNavigationContextValue } from './WorkspaceNavigationContext';
import { workspaceFileDetailsTabKey } from '../panes/details/fileDetailsTab';
import type { RenderWithAppProvidersOptions } from '@/dev/testkit/render/renderWithAppProviders';
import type { DestinationRef } from '../destinations/compactAppDestinationCatalog';
import { createArtifactStoreBoundary } from '@/dev/testkit/harness/artifactStoreBoundary';
import { installReactDomPortalBoundaryForTests } from '@/dev/testkit/mocks/reactDom';
import { holdNativeConfirmation } from '@/dev/testkit/harness/nativeConfirmation';
import { clearActiveUnsavedChangesGuard, registerMountedTabUnsavedChangesGuard } from '@/utils/navigation/runGuardedNavigation';
import { toTestIdSafeValue } from '@/utils/ui/toTestIdSafeValue';

const route = vi.hoisted(() => ({ pathname: '/session/named/info', params: { id: 'named' } as Record<string, string>, platform: 'web' as 'web' | 'ios' }));
vi.mock('socket.io-client', async importOriginal =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
// Expo supplies a local module and local params for each retained native scene.
const NativeSceneContext = React.createContext<Readonly<{ contextKey: string; params: Record<string, string> }> | null>(null);
vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    const module = await createReactNativeWebMock();
    Object.defineProperty(module.Platform, 'OS', { configurable: true, get: () => route.platform });
    module.Platform.select = (values: Readonly<Record<string, unknown>>) => values[route.platform] ?? values.default;
    return module;
});
// Virtualized lists (the phone rail among them) are a third-party rendering boundary; the testkit's recycler renders their cells.
vi.mock('@legendapp/list/react-native', async () => (await import('@/dev/testkit/mocks/legendList')).createLegendListModuleMock());
vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock();
});
vi.mock('@expo/vector-icons', async () => {
    const { createExpoVectorIconsMock } = await import('@/dev/testkit/mocks/icons');
    return createExpoVectorIconsMock();
});
vi.mock('expo-router', async () => {
    const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
    const module = createExpoRouterMock({ pathname: () => route.pathname, params: () => route.params }).module;
    return { ...module, useLocalSearchParams: () => React.useContext(NativeSceneContext)?.params ?? module.useLocalSearchParams() };
});
vi.mock('expo-router/build/Route', () => ({ useRouteNode: () => React.useContext(NativeSceneContext) }));
vi.mock('expo-router/build/react-navigation/native/index', async () => {
    const { createReactNavigationNativeMock } = await import('@/dev/testkit/mocks/reactNavigation');
    return createReactNavigationNativeMock();
});
vi.mock('@/modal', async () => {
    const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
    return createModalModuleMock({ confirmResult: true }).module;
});
// Locale loading is a platform boundary; this navigation seam does not test translation assets.
vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock({ translate: key => key });
});
// Portal placement and native measurement are platform boundaries; the tab menus remain real.
vi.mock('@/components/ui/popover', async importOriginal => {
    const { createInlinePopoverModuleMock } = await import('@/dev/testkit/mocks/popover');
    return createInlinePopoverModuleMock(importOriginal);
});
// This journey does not render Markdown; importing the vendor's DOM stream SDK must stay cold.
vi.mock('react-native-enriched-markdown/lib/module/web/streamingReveal.js', () => ({
    splitStreamingRevealTextParts: () => { throw new Error('Unexpected Markdown in workspace tab seam'); },
}));

let restoreBrowserLocks: (() => void) | undefined;
let disposeHome: (() => Promise<void>) | undefined;
let disconnectHome: (() => Promise<unknown>) | undefined;
const loadWorkspaceProduction = () => Promise.all([
    import('./WorkspaceProvider'), import('./WorkspaceNavigationContext'), import('./DestinationInstanceHost'), import('./titleBar/WorkspaceTitleBar'),
    import('./titleBar/workspaceBarGeometry'), import('@/keyboard/KeyboardShortcutProvider'),
    import('../panes/AppPaneProvider'), import('@/app/(app)/session/[id]/info'),
    import('../destinations/compactAppDestinationCatalog'), import('@/sync/ops/actions/frontDoorRuntimeActionExecutor'),
    import('../panes/AppPaneScopeHost'), import('@/components/sessions/panes/useRegisterSessionPaneDriver'),
    import('@/components/sessions/panes/SessionRightPanel'), import('../plugins/AppShellPluginUiProjection'),
    import('../rightSidebar/appScopeRightSidebarNavigation'), import('@/dev/testkit/fixtures/pluginDeclarativeModelFixture'),
    import('../../../../../../packages/plugins/inspector/src/manifest'), import('@happier-dev/protocol'),
    import('@happier-dev/protocol/plugins/ui'), import('@/sync/domains/plugins/ui/projection'),
    import('../panes/hooks/useAppPaneScope'), import('@/sync/domains/scope/activeServerAccountScope'),
    import('@/sync/domains/plugins/ui/projectionUnion'),
    import('@/components/sessions/shell/view/useSessionViewBootstrap'),
    import('@/components/sessions/shell/view/SessionPaneUrlSyncHost'),
    import('@/components/sessions/plugins/useSessionPluginRuntime'),
    import('@happier-dev/protocol/machines/administration/pluginMachineExecutionOriginV1'),
    import('@/sync/domains/plugins/availability/projection'),
]);
// Load the real route graph during collection, outside the behavior/hook deadline.
const production = await (async () => {
    const warmLocks = installBrowserStorageLockBoundary();
    installDisconnectedServerSocketBoundary();
    const warmHomes = await serveActionHomes({ homes: [{ key: 'warm', serverUrl: 'https://workspace-import.test', accountId: 'alice', currentAccount: true }], route: () => undefined });
    let warmDisconnect: (() => Promise<unknown>) | undefined;
    try {
        warmDisconnect = await warmHomes.restoreActiveConnection();
        return await loadWorkspaceProduction();
    } finally {
        try { await warmDisconnect?.(); }
        finally { await warmHomes.dispose(); warmLocks(); }
    }
})();
const { paneUiState } = await import('@/sync/domains/state/filePaneUiState');
const { createPluginSurfaceActionHostApi } = await import('@/components/plugins/surfaces/pluginSurfaceActionDispatch');
afterEach(async () => {
    route.platform = 'web'; route.pathname = '/session/named/info'; route.params = { id: 'named' };
    standardCleanup();
    clearActiveUnsavedChangesGuard();
    try { await disconnectHome?.(); }
    finally { await disposeHome?.(); restoreBrowserLocks?.(); vi.restoreAllMocks(); }
});

describe('workspace tabs production composition', () => {
    it.each(['link', 'pane'] as const)('restores Review and Files on browser Back after closing Review opened by %s', async entry => {
        restoreBrowserLocks = installBrowserStorageLockBoundary();
        installDisconnectedServerSocketBoundary();
        const homes = await serveActionHomes({ homes: [{ key: 'home', serverUrl: 'https://workspace-review-history.test',
            accountId: 'alice', currentAccount: true }], route: () => undefined });
        disposeHome = homes.dispose;
        disconnectHome = await homes.restoreActiveConnection();
        const { storage } = await import('@/sync/domains/state/storage');
        const serverId = storage.getState().profileScope!.serverId;
        storage.setState({ isDataReady: true });
        const [{ WorkspaceProvider }, , { DestinationInstanceHost }, , , , { AppPaneProvider }, , catalogModule] = production;
        const { useAppPaneScope } = await import('../panes/hooks/useAppPaneScope');
        const { SessionPaneUrlSyncHost } = await import('@/components/sessions/shell/view/SessionPaneUrlSyncHost');
        const { InjectedAuthProvider } = await import('@/auth/context/AuthContext');
        const { createSessionPaneScopeId } = await import('@/components/sessions/panes/sessionPaneScopeId');
        const { createSessionScmReviewDetailsTab } = await import('@/components/sessions/panes/details/sessionDetailsTabBuilders');
        const { deriveSessionPaneUrlStateFromScopeState } = await import('@/components/sessions/panes/url/sessionPaneUrlState');
        route.pathname = '/session/review-history';
        const sessionHref = route.pathname + '?serverId=' + encodeURIComponent(serverId);
        const review = { comparison: { kind: 'workingTree' }, view: 'files' } as const;
        const reviewHref = sessionHref + '&details=scmReview&comparison=workingTree&view=files';
        const initialHref = entry === 'link' ? reviewHref : sessionHref;
        route.params = Object.fromEntries(new URL(initialHref, window.location.origin).searchParams);
        const { history, location } = window;
        history.replaceState(null, '', sessionHref);
        history.pushState(null, '', initialHref);

        function PaneSurface({ scopeId }: Readonly<{ scopeId: string }>) {
            const pane = useAppPaneScope(scopeId);
            return <>
                <SessionPaneUrlSyncHost paneScopeId={scopeId} multiPaneEnabled sessionsRightPaneDefaultOpen={false}
                    deviceType="desktop" surfaceVisible paneUrlSyncRouteActive paneEffectsEnabled />
                {React.createElement('ReviewPanes', { pane })}
            </>;
        }

        const catalog = catalogModule.resolveCompactAppDestinations({ pages: [], builtins: { externalSessions: false, inbox: false, workflows: false, friends: false } });
        const screen = await renderScreen(<InjectedAuthProvider credentials={null}><AppPaneProvider><WorkspaceProvider enabled catalog={catalog}>{navigation => {
            const group = navigation.state.groups[navigation.state.focusedGroupId];
            const { id, target } = navigation.state.tabs[group.activeTabId];
            return <DestinationInstanceHost key={id} tabId={id} ref={target} pathname={route.pathname}
                focused visible navigation={navigation.navigationForTab(id)}>
                <PaneSurface scopeId={createSessionPaneScopeId('review-history', serverId, id)} />
            </DestinationInstanceHost>;
        }}</WorkspaceProvider></AppPaneProvider></InjectedAuthProvider>);
        const pane = (): ReturnType<typeof useAppPaneScope> => screen.root.findByType('ReviewPanes').props.pane;
        const visiblePanes = () => deriveSessionPaneUrlStateFromScopeState(pane().scopeState);
        const traverse = (direction: 'back' | 'forward') => act(async () => {
            const from = location.href;
            history[direction]();
            await vi.waitFor(() => expect(location.href).not.toBe(from));
        });
        try {
            if (entry === 'pane') {
                await act(async () => pane().openDetailsTab(createSessionScmReviewDetailsTab(review), { intent: 'pinned' }));
            }
            expect(visiblePanes()?.details).toEqual({ kind: 'scmReview', ...review });
            await act(async () => pane().openRight({ tabId: 'files' }));
            const reviewAndFiles = visiblePanes();
            const bothPanesSearch = location.search;
            expect(reviewAndFiles).toEqual({ details: { kind: 'scmReview', ...review }, rightTabId: 'files' });

            await act(async () => pane().closeDetails());
            expect(visiblePanes()).toEqual({ rightTabId: 'files' });
            expect(new URL(location.href).searchParams.get('details')).toBeNull();

            await traverse('back');
            expect(location.search).toBe(bothPanesSearch);
            expect(visiblePanes()).toEqual(reviewAndFiles);
            await traverse('back');
            expect(visiblePanes()).toEqual({ details: { kind: 'scmReview', ...review } });
            await traverse('forward');
            expect(visiblePanes()).toEqual(reviewAndFiles);
            await traverse('forward');
            expect(visiblePanes()).toEqual({ rightTabId: 'files' });
        } finally {
            await screen.unmount();
        }
    });

    it('goes directly back to Home after automatically opening the Session Files pane', async () => {
        restoreBrowserLocks = installBrowserStorageLockBoundary();
        installDisconnectedServerSocketBoundary();
        const homes = await serveActionHomes({ homes: [{ key: 'home', serverUrl: 'https://workspace-default-files.test',
            accountId: 'alice', currentAccount: true }], route: () => undefined });
        disposeHome = homes.dispose;
        disconnectHome = await homes.restoreActiveConnection();
        const { storage } = await import('@/sync/domains/state/storage');
        const serverId = storage.getState().profileScope!.serverId;
        route.pathname = '/';
        route.params = {};
        window.history.replaceState(null, '', '/');
        storage.setState({ isDataReady: true });
        const [{ WorkspaceProvider }, , { DestinationInstanceHost }, , , , { AppPaneProvider }, , catalogModule] = production;
        const { InjectedAuthProvider } = await import('@/auth/context/AuthContext');
        const { createSessionPaneScopeId } = await import('@/components/sessions/panes/sessionPaneScopeId');
        const { SessionPaneUrlSyncHost } = await import('@/components/sessions/shell/view/SessionPaneUrlSyncHost');
        const catalog = catalogModule.resolveCompactAppDestinations({ pages: [], builtins: { externalSessions: false, inbox: false, workflows: false, friends: false } });
        const sessionPath = '/session/default-files';
        const sessionHref = sessionPath + '?serverId=' + encodeURIComponent(serverId);
        let navigation!: WorkspaceNavigationContextValue;
        const screen = await renderScreen(<InjectedAuthProvider credentials={null}><AppPaneProvider><WorkspaceProvider enabled catalog={catalog}>{owner => {
            navigation = owner;
            const group = owner.state.groups[owner.state.focusedGroupId];
            const { id, target } = owner.state.tabs[group.activeTabId];
            if (target.kind !== 'session') return React.createElement('Home');
            return <DestinationInstanceHost key={id} tabId={id} ref={target} pathname={sessionPath}
                focused visible navigation={owner.navigationForTab(id)}>
                <SessionPaneUrlSyncHost paneScopeId={createSessionPaneScopeId('default-files', serverId, id)}
                    multiPaneEnabled sessionsRightPaneDefaultOpen deviceType="desktop" surfaceVisible
                    paneUrlSyncRouteActive paneEffectsEnabled />
            </DestinationInstanceHost>;
        }}</WorkspaceProvider></AppPaneProvider></InjectedAuthProvider>);
        try {
            await act(async () => { expect(navigation.openHref('/', { replace: true, section: true })).toBe(true); });
            expect(window.location.pathname).toBe('/');
            expect(screen.root.findAllByType('Home')).toHaveLength(1);
            await act(async () => { expect(navigation.openHref(sessionHref)).toBe(true); });
            const withFiles = window.location.href;
            expect(new URL(withFiles).searchParams.get('right')).toBe('files');
            await act(async () => {
                window.history.back();
                await vi.waitFor(() => expect(window.location.href).not.toBe(withFiles));
            });
            expect(window.location.pathname).toBe('/');
            expect(screen.root.findAllByType('Home')).toHaveLength(1);
        } finally {
            await screen.unmount();
        }
    });

    it('admits Studio raw files through mounted Action policy and opens only the approved Project pane', async () => {
        route.pathname = '/search'; route.params = {};
        window.history.replaceState(null, '', '/search');
        restoreBrowserLocks = installBrowserStorageLockBoundary();
        installDisconnectedServerSocketBoundary();
        const artifacts = createArtifactStoreBoundary({ ownerAccountId: () => 'requester', encryptionMode: 'plain' });
        const trace = (phase: string) => console.info('RAW_HOST_PHASE=' + phase + ' AT=' + Date.now());
        let pendingPhase = 'serve requester Home';
        onTestFailed(() => console.error('RAW_HOST_UNSETTLED=' + pendingPhase));
        const phase = (next: string) => { pendingPhase = next; trace(next); };
        phase('serve requester Home');
        const homes = await serveActionHomes({ homes: [{ key: 'home', serverUrl: 'https://studio-raw-policy.test',
            serverIdentityId: 'srv_studio_raw', accountId: 'requester', currentAccount: true }],
            route: request => request.path === `${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/list`
                ? Response.json(createPlainProjectAccountRowListFixture({ workspaceRefs: [
                    { id: 'raw-work', serverId: 'srv_studio_raw', machineId: 'studio', rootPath: '/repo', createdAtMs: 1 },
                ] }))
                : artifacts.handle(request.path, { method: request.method,
                    ...(request.body === undefined ? {} : { body: JSON.stringify(request.body) }) }) ?? undefined });
        disposeHome = homes.dispose;
        phase('restore active connection');
        disconnectHome = await homes.restoreActiveConnection();
        phase('import storage and policy owners');
        const [{ storage }, { normalizeActionsSettingsV1 }, { captureActiveServerAccountScopeLifetime }] = await Promise.all([
            import('@/sync/domains/state/storage'), import('@happier-dev/protocol/actions/actionSettings'),
            import('@/sync/domains/scope/activeServerAccountScope'),
        ]);
        const initial = storage.getState();
        const scope = initial.profileScope!;
        storage.setState({ isDataReady: true });
        phase('hydrate Project Account rows');
        await vi.waitFor(() => expect(storage.getState().projectAccountRows).toMatchObject({ status: 'ready',
            workspaceRefs: [expect.objectContaining({ id: 'raw-work', serverId: scope.serverId })] }));
        const [{ WorkspaceProvider }, , , , , , { AppPaneProvider }, , catalogModule, { createFrontDoorActionExecute }] = production;
        const catalog = catalogModule.resolveCompactAppDestinations({ pages: [], builtins: {
            externalSessions: false, inbox: true, workflows: false, friends: false, search: true } });
        // This fixture enters Search: its enabled overlay owns workspace Action admission
        // while the first Project destination has not been opened yet.
        expect(catalogModule.resolveCurrentAppDestination(catalog, route.pathname)).toMatchObject({ activation: 'overlay' });
        let navigation!: WorkspaceNavigationContextValue;
        phase('mount real workspace and AppPane providers');
        const screen = await renderScreen(<AppPaneProvider><WorkspaceProvider enabled catalog={catalog}>
            {owner => { navigation = owner; return null; }}
        </WorkspaceProvider></AppPaneProvider>);
        phase('capture mounted requester lifetime');
        const lifetime = captureActiveServerAccountScopeLifetime();
        if (!lifetime) throw new Error('Expected the mounted requester Account');
        const execute = createFrontDoorActionExecute();
        const requestAndFlush = async <T,>(phase: string, request: () => T | Promise<T>): Promise<T> => {
            trace(phase);
            const result = await request();
            await act(async () => {});
            return result;
        };
        const surface: import('@happier-dev/protocol/plugins/ui').PluginUiSurfaceContextV1 = {
            pluginId: 'com.happier.design', contributionId: 'studio', surfaceId: 'raw-policy',
            placement: 'appSurface', platform: 'web', channel: 'internal', resourceScope: [], diagnostics: [] };
        const host = createPluginSurfaceActionHostApi({ surfaceContext: surface, accountLifetime: lifetime,
            actionAccountLifetime: lifetime, callerBinding: { pluginId: surface.pluginId,
                contributionLocalId: surface.contributionId, occurrenceId: 'studio-occurrence',
                sourceCustody: { kind: 'development', registeredRootId: 'studio-root' } },
            hostAction: { execute, context: { serverId: scope.serverId } } });
        const resource = { kind: 'workspace_file', workspaceId: 'raw-work', machineId: 'studio',
            path: '.happier/designs/card/work.json', viewer: 'text' } as const;
        const open = (requestId: string) => host.handleRequest({ version: 1, requestId, surface,
            method: 'openResource', payload: resource });
        const setPolicy = async (version: number, policy: Readonly<{ enabled?: boolean; approvalRequiredSurfaces?: readonly ['plugin'] }>) => {
            const settings = { ...storage.getState().settings, actionsSettingsV1: normalizeActionsSettingsV1({ v: 1,
                actions: { 'workspace.tabs.open': policy } }) };
            homes.replaceAccountSettings('home', { settings, version });
            await act(async () => { storage.getState().applySettingsForScope(scope, settings, version); });
        };
        try {
            phase('import mounted workspace transport');
            const { invokeWorkspaceAction, captureMountedWorkspaceAction } = await import('./workspaceActionRuntime');
            phase('verify mounted Search Action owner');
            const mounted = captureMountedWorkspaceAction();
            console.info('RAW_HOST_OWNER=' + JSON.stringify({ mounted: mounted !== null,
                active: navigation.active,
                isDataReady: storage.getState().isDataReady, profileScope: storage.getState().profileScope,
                browserPath: window.location.pathname, targets: Object.values(navigation.state.tabs).map(tab => tab.target) }));
            expect(mounted).not.toBeNull();
            const readiness = await invokeWorkspaceAction({ actionId: 'workspace.tabs.list', input: {} });
            console.info('RAW_HOST_LIST=' + JSON.stringify(readiness));
            expect(readiness).toMatchObject({ ok: true });
            phase('known-good host control admission');
            let control!: Awaited<ReturnType<typeof open>>;
            control = await requestAndFlush('known-good explicit file', () => host.handleRequest({ version: 1, requestId: 'raw-control-open', surface,
                method: 'executeAction', payload: { action: 'workspace.tabs.open', input: { file: {
                    target: { kind: 'project', workspaceRefId: resource.workspaceId, serverId: scope.serverId,
                        machineId: resource.machineId, rootPath: '/repo' }, path: resource.path, view: 'view', viewer: 'text',
                } } } }));
            expect(control).toMatchObject({ ok: true });
            const controlTab = navigation.state.tabs[navigation.state.groups[navigation.state.focusedGroupId].activeTabId];
            expect(controlTab.target).toMatchObject({ kind: 'project', params: { workspaceRefId: resource.workspaceId,
                serverId: scope.serverId, initialFile: resource.path, fileViewer: 'text', fileView: 'view' } });
            let closed!: Awaited<ReturnType<typeof open>>;
            closed = await requestAndFlush('close known-good file', () => host.handleRequest({ version: 1, requestId: 'raw-control-close', surface,
                method: 'executeAction', payload: { action: 'workspace.tabs.close', input: { tabId: controlTab.id } } }));
            expect(closed).toMatchObject({ ok: true });
            const before = navigation.state;
            const cancelled = new AbortController();
            cancelled.abort();
            expect(await host.handleRequest({ version: 1, requestId: 'raw-cancelled', surface,
                method: 'openResource', payload: resource }, { signal: cancelled.signal })).toMatchObject({ code: 'unavailable' });
            expect(navigation.state).toBe(before);
            expect(await execute('workspace.tabs.open', { resource }, { surface: 'ui', authority: 'present_user',
                actionCaller: { kind: 'host' }, serverId: scope.serverId, expectedAccountId: 'another-person' }))
                .toMatchObject({ ok: false });
            expect(navigation.state).toBe(before);
            await setPolicy(2, { enabled: false });
            let disabled!: Awaited<ReturnType<typeof open>>;
            disabled = await requestAndFlush('disabled raw file', () => open('raw-disabled'));
            expect(disabled).toMatchObject({ code: 'action_disabled' });
            expect(navigation.state).toBe(before);
            await setPolicy(3, { approvalRequiredSurfaces: ['plugin'] });
            for (const decision of ['reject', 'approve'] as const) {
                let requested!: Awaited<ReturnType<typeof open>>;
                requested = await requestAndFlush(`request raw ${decision}`, () => open(`raw-${decision}`));
                expect(requested).toMatchObject({ kind: 'approval_request_created', actionId: 'workspace.tabs.open' });
                expect(navigation.state).toBe(before);
                if (!requested || typeof requested !== 'object' || Array.isArray(requested) || !('artifactId' in requested)) {
                    throw new Error('Expected the real Action approval Artifact');
                }
                const artifactId = requested.artifactId;
                let decided: Awaited<ReturnType<typeof execute>> | undefined;
                decided = await requestAndFlush(`decide raw ${decision}`, () => execute('approval.request.decide', { artifactId, decision }, {
                    surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
                    serverId: scope.serverId, expectedAccountId: scope.accountId,
                }));
                expect(decided!).toMatchObject({ ok: true, result: { status: decision === 'reject' ? 'rejected' : 'executed' } });
                if (decision === 'reject') expect(navigation.state).toBe(before);
            }
            const tab = navigation.state.tabs[navigation.state.groups[navigation.state.focusedGroupId].activeTabId];
            expect(tab.target).toMatchObject({ kind: 'project', params: { workspaceRefId: 'raw-work',
                serverId: scope.serverId, initialFile: resource.path, fileViewer: 'text', fileView: 'view' } });
        } finally { host.dispose?.(); await screen.unmount(); storage.setState(initial, true); }
    });
    it.each([
        { homes: 'the one Home that lists it', peer: false },
        { homes: 'no Home while two list it', peer: true },
    ])('publishes an unqualified Session deep link as route demand on $homes', async ({ peer }) => {
        restoreBrowserLocks = installBrowserStorageLockBoundary();
        installDisconnectedServerSocketBoundary();
        const homes = await serveActionHomes({ homes: [
            { key: 'home', serverUrl: 'https://workspace-deep-link.test', accountId: 'alice', currentAccount: true, settings: {} },
            { key: 'peer', serverUrl: 'https://workspace-deep-link-peer.test', accountId: 'alice' },
        ], route: () => undefined });
        disposeHome = homes.dispose;
        disconnectHome = await homes.restoreActiveConnection();
        const { storage } = await import('@/sync/domains/state/storage');
        const { createSessionListRenderableSessionFixture } = await import('@/dev/testkit/fixtures/sessionFixtures');
        // A returning browser restores the Session's list membership before its body mounts.
        for (const serverId of [homes.homes.home!.id, ...(peer ? [homes.homes.peer!.id] : [])]) {
            storage.getState().applyServerScopedSessionListRows(serverId, [
                createSessionListRenderableSessionFixture({ id: 'deep-linked', serverId }),
            ], { source: 'ordinary', mode: 'append' });
        }
        expect(Object.values(storage.getState().ordinarySessionListMembershipByServerId).filter(ids => ids?.includes('deep-linked')))
            .toHaveLength(peer ? 2 : 1);
        route.pathname = '/session/deep-linked';
        route.params = { id: 'deep-linked' };
        window.history.replaceState(null, '', route.pathname);
        const [{ WorkspaceProvider }, , , , , , { AppPaneProvider }, , catalogModule] = production;
        const catalog = catalogModule.resolveCompactAppDestinations({ pages: [], builtins: { externalSessions: false, inbox: false, workflows: false, friends: false } });
        const { getRouteAnchorSessionAddress } = await import('@/sync/domains/session/sessionSurfaceVisibility');
        const screen = await renderScreen(<AppPaneProvider><WorkspaceProvider enabled catalog={catalog}>{null}</WorkspaceProvider></AppPaneProvider>);
        try {
            // The route's Home decision has one answer only for a sole Home; focus never breaks a tie.
            expect(getRouteAnchorSessionAddress()).toEqual(peer ? null : { serverId: homes.homes.home!.id, sessionId: 'deep-linked' });
        } finally { await screen.unmount(); }
    });

    it.each([false, true])('retains an external app sidebar in the Inspector binding family through Session Search A to B to A (peer establishing: %s)', async peerEstablishing => {
        const fixturePluginId = 'acme.sidebar-continuity';
        const serverIdentityId = 'srv_sidebar_fixture';
        // The retained presentation slots paint through a browser renderer portal; Test Renderer cannot host it.
        installReactDomPortalBoundaryForTests();
        restoreBrowserLocks = installBrowserStorageLockBoundary();
        installDisconnectedServerSocketBoundary();
        const homes = await serveActionHomes({ homes: [{ key: 'home', serverUrl: 'https://workspace-sidebar.test',
            accountId: 'alice', serverIdentityId, currentAccount: true }], route: () => undefined });
        disposeHome = homes.dispose;
        disconnectHome = await homes.restoreActiveConnection();
        const [{ WorkspaceProvider }, , { DestinationInstanceHost }, , , { KeyboardShortcutProvider }, { AppPaneProvider }, ,
            catalogModule, , { AppPaneScopeHost }, { useRegisterSessionPaneDriver },
            { SessionRightSidebarProvider, SessionRightPanel }, { AppShellPluginUiProjectionValueProvider },
            { useOpenAppRightSidebarTab }, { createPluginDeclarativeModelFixture }, inspector,
            { PluginProjectionV2Schema }, { normalizePluginUiDestinationBindingV1 },
            { normalizePluginUiProjection }, { useAppPaneScope }, { captureActiveServerAccountScopeLifetime },
            { unionPluginUiProjections, readPluginUiContributionOrigin }, { useSessionViewBootstrap },
            { SessionPaneUrlSyncHost }, { createSessionPaneSurfaceScope }, { PluginMachineExecutionOriginV1Schema },
            { replacePluginAccountAvailabilityProjection, clearPluginAccountAvailabilityProjection }] = production;
        const { storage } = await import('@/sync/domains/state/storage');
        const { useSessionSurfaceActivation } = await import('@/components/sessions/shell/view/useSessionSurfaceActivation');
        const initial = storage.getState();
        const scope = initial.profileScope!;
        const sessionA = 'reviewer-a';
        const sessionB = 'reviewer-b';
        const sessionC = 'reviewer-c';
        const sessionD = 'reviewer-d';
        storage.setState({ isDataReady: true });
        (replacePersistentUiStateForTest(paneUiState, PersistedPaneScopesSchema.parse({})), storage.getState().applyLocalSettings({ sessionsRightPaneDefaultOpen: false,
            uiMultiPanePanelsEnabled: true }, { persist: false }));
        storage.getState().applySessions([sessionA, sessionB, sessionC, sessionD].map(id => createSessionFixture({ id, serverId: scope.serverId })));
        const view = inspector.INSPECTOR_UI.views.find(candidate => candidate.id === inspector.INSPECTOR_APP_SURFACE_ID);
        if (!view || view.container !== 'rightSidebarTab' || view.target.kind !== 'app') throw new Error('Inspector must retain its canonical app sidebar binding');
        const binding = normalizePluginUiDestinationBindingV1({ pluginId: fixturePluginId,
            destinationId: view.id, rendererId: inspector.INSPECTOR_RENDERER_ID, container: view.container, target: view.target });
        if (!binding) throw new Error('Inspector destination must be admitted by the public registry');
        const occurrenceId = 'inspector-sidebar-fixture#1';
        // This external, actionless package uses the actual Inspector's binding/scope family,
        // not its activation or renderer. Real Inspector content/navigation remains INT's live gate.
        const model = createPluginDeclarativeModelFixture({ pluginId: fixturePluginId,
            localId: inspector.INSPECTOR_RENDERER_ID, occurrenceId,
            document: { version: 1, root: { kind: 'text', text: 'Loaded app sidebar fixture' } } });
        const executionOrigin = PluginMachineExecutionOriginV1Schema.parse({ serverIdentityId, materializationRef: {
            pluginId: fixturePluginId, machineId: 'machine-sidebar', materializationId: 'sidebar-fixture-installation' } });
        const normalizedMachineProjection = normalizePluginUiProjection(PluginProjectionV2Schema.parse({ v: 2, generation: 1,
            installedPackagesById: { [fixturePluginId]: { id: fixturePluginId, displayName: 'External sidebar fixture',
                version: '1.0.0', enabled: true, occurrenceId, executionOrigin,
                source: { kind: 'archive', locator: 'sidebar-fixture.zip' },
                sourceCustody: { kind: 'managed', immutableGenerationId: 'sidebar-fixture-archive', installSource: 'archive' },
                immutableGenerationId: 'sidebar-fixture-archive', declaresContributionPoints: false } },
            familiesById: { pluginUi: { family: 'pluginUi', entriesById: {
                inspector: { id: 'inspector', pluginId: fixturePluginId, occurrenceId, executionOrigin,
                    contributionKind: 'surfacePlacement', descriptorId: view.id, binding, target: binding.target,
                    renderer: { kind: 'declarative', contributionId: inspector.INSPECTOR_RENDERER_ID, model },
                    display: { developerFallback: view.title.fallback },
                    availability: { state: 'available', reason: 'available', diagnostics: [] }, headerActions: [] },
            } } } }), 'web');
        // As in the Host's actionless installed-page fixture, this is an admitted normalized
        // package fact consistent with the empty Action/point maps, not a claimed wire derivation.
        const machineProjection = Object.freeze({ ...normalizedMachineProjection, installedPackagesById: Object.freeze({
            ...normalizedMachineProjection.installedPackagesById,
            [fixturePluginId]: Object.freeze({ ...normalizedMachineProjection.installedPackagesById[fixturePluginId]!,
                declaredExecution: Object.freeze({ daemonActions: false, contributionPoints: false }) }),
        }) }) satisfies typeof normalizedMachineProjection;
        expect(machineProjection.installedPackagesById[fixturePluginId]?.declaredExecution)
            .toEqual({ daemonActions: false, contributionPoints: false });
        const union = unionPluginUiProjections([
            { machineId: 'machine-sidebar', serverId: scope.serverId, serverIdentityId, projection: machineProjection,
                phase: 'current', interactionEnabled: true, selectableExecutionOrigins: [executionOrigin] },
            ...(peerEstablishing ? [{ machineId: 'machine-pending', serverId: scope.serverId, projection: null,
                phase: 'establishing' as const, interactionEnabled: false }] : []),
        ], new Map([[fixturePluginId, executionOrigin]]));
        const projection = union.pluginUiProjection;
        if (!projection) throw new Error('The current Inspector declaration must survive the real App union');
        expect(union.hasEstablishingMembers).toBe(peerEstablishing);
        expect(readPluginUiContributionOrigin(Object.values(projection.surfacePlacementsById)[0])?.phase).toBe('current');
        const accountLifetime = captureActiveServerAccountScopeLifetime();
        // A real loaded absence observation settles this external Machine requester without
        // inventing Account custody or a ready-Machine policy. The Host owns no-point synthesis.
        replacePluginAccountAvailabilityProjection({ scope,
            snapshot: { availabilityCursor: 1, intentReads: [], materializations: [], snapshots: [] } });
        const runtime = { pluginUiProjection: machineProjection, pluginBrowserProjection: null, accountLifetime,
            phase: 'current' as const, interactionEnabled: true, machineId: 'machine-sidebar', serverId: scope.serverId, platform: 'web' as const };
        const shell = { ...runtime, pluginUiProjection: projection, phase: union.phase,
            hasEstablishingMembers: union.hasEstablishingMembers,
            clientExecutableActivation: { status: 'ready' as const },
            reloadClientExecutables: () => {}, reloadConnectedAccountProjection: () => {} };
        let navigation!: WorkspaceNavigationContextValue;
        let pane!: ReturnType<typeof useAppPaneScope>;
        let openInspector!: ReturnType<typeof useOpenAppRightSidebarTab>;
        let currentSession = '';
        function SessionPane({ sessionId }: Readonly<{ sessionId: string }>) {
            currentSession = sessionId;
            const scopeId = useRegisterSessionPaneDriver(sessionId, scope.serverId, runtime);
            const paneSurfaceScope = React.useMemo(() => createSessionPaneSurfaceScope(sessionId, runtime), [sessionId]);
            useSessionViewBootstrap({ sessionId, serverId: scope.serverId, paneScopeId: scopeId, sessionPath: null,
                sessionAccepted: true });
            useSessionSurfaceActivation({ sessionId, serverId: scope.serverId, surfaceFocused: true, surfaceVisible: true, routeAnchor: true });
            pane = useAppPaneScope(scopeId);
            openInspector = useOpenAppRightSidebarTab();
            return <SessionRightSidebarProvider sessionId={sessionId} scopeId={scopeId}
                paneSurfaceScope={paneSurfaceScope}>
                <SessionPaneUrlSyncHost paneScopeId={scopeId} multiPaneEnabled sessionsRightPaneDefaultOpen={false}
                    deviceType="tablet" surfaceVisible paneUrlSyncRouteActive paneEffectsEnabled />
                <AppPaneScopeHost scopeId={scopeId} main={<React.Fragment />} />
            </SessionRightSidebarProvider>;
        }
        route.pathname = `/session/${sessionA}`;
        route.params = { id: sessionA, serverId: scope.serverId };
        window.history.replaceState(null, '', `${route.pathname}?serverId=${encodeURIComponent(scope.serverId)}`);
        const catalog = catalogModule.resolveCompactAppDestinations({ pages: [], builtins: {
            externalSessions: false, inbox: true, workflows: false, friends: false } });
        // The Session pane mounts the Board controller, which reads the Account like every production shell.
        const [{ InjectedAuthProvider }, { TokenStorage }] = await Promise.all([
            import('@/auth/context/AuthContext'), import('@/auth/storage/tokenStorage'),
        ]);
        const credentials = await TokenStorage.getCredentialsForServerUrl(homes.homes.home!.serverUrl);
        expect(credentials).not.toBeNull();
        const screen = await renderScreen(<InjectedAuthProvider credentials={credentials}><KeyboardShortcutProvider handlers={{}}><AppPaneProvider>
            <AppShellPluginUiProjectionValueProvider value={shell}>
                <WorkspaceProvider enabled catalog={catalog}>{owner => {
                    navigation = owner;
                    const current = owner.state.tabs[owner.state.groups[owner.state.focusedGroupId].activeTabId];
                    return current.target.kind === 'session' ? <DestinationInstanceHost key={current.id}
                        tabId={current.id} ref={current.target} pathname={`/session/${current.target.params.id}`}
                        focused visible navigation={owner.navigationForTab(current.id)}>
                        <SessionPane sessionId={current.target.params.id} />
                    </DestinationInstanceHost> : null;
                }}</WorkspaceProvider>
            </AppShellPluginUiProjectionValueProvider>
        </AppPaneProvider></KeyboardShortcutProvider></InjectedAuthProvider>);
        try {
            await vi.waitFor(() => expect(currentSession).toBe(sessionA));
            await act(async () => openInspector({ pluginId: fixturePluginId, localId: view.id }));
            await vi.waitFor(() => expect(screen.getTextContent(),
                `Initial physical Host refusal: ${String(screen.findByTestId('plugin-rn-ui-unavailable')?.props.diagnosticCode ?? 'none')}`)
                .toContain('Loaded app sidebar fixture'));
            expect(screen.findAllByType(SessionRightPanel)).toHaveLength(1);
            for (const sessionId of [sessionB, sessionA]) {
                await act(async () => { expect(navigation.openHref(`/session/${sessionId}?serverId=${encodeURIComponent(scope.serverId)}`)).toBe(true); });
                await vi.waitFor(() => expect(currentSession).toBe(sessionId));
                expect(pane.scopeState?.right.isOpen, `Session ${sessionId} must retain the app sidebar region`).toBe(true);
                expect(pane.scopeState?.right.selectedDestination).toMatchObject({ kind: 'plugin',
                    destination: { pluginId: fixturePluginId, localId: view.id } });
                await vi.waitFor(() => expect(screen.getTextContent()).toContain('Loaded app sidebar fixture'));
                expect(screen.findAllByType(SessionRightPanel)).toHaveLength(1);
            }
            // Retained destinations own their explicit state: a later incoming App panel
            // must not reopen a deliberately closed B or replace B's selected built-in.
            const retainCurrent = () => {
                const state = navigation.state;
                const retain = navigation.navigationForTab(state.groups[state.focusedGroupId].activeTabId).retainCurrent;
                if (!retain) throw new Error('The registered destination navigation must support retaining its current tab');
                retain();
            };
            await act(async () => retainCurrent());
            const { invokeWorkspaceAction } = await import('./workspaceActionRuntime');
            await act(async () => { expect(await invokeWorkspaceAction({ actionId: 'workspace.tabs.open', input: {
                href: `/session/${sessionB}?serverId=${encodeURIComponent(scope.serverId)}`, mode: 'preview',
            } })).toMatchObject({ ok: true }); });
            await vi.waitFor(() => expect(currentSession).toBe(sessionB));
            expect(pane.scopeState?.right.isOpen, 'Direct Action preview uses the same App panel continuity owner').toBe(true);
            await act(async () => { retainCurrent(); pane.selectRightDestination({ kind: 'builtin', id: 'info' }); pane.closeRight(); });
            for (const sessionId of [sessionA, sessionB]) {
                await act(async () => { navigation.openHref(`/session/${sessionId}?serverId=${encodeURIComponent(scope.serverId)}`); });
                await vi.waitFor(() => expect(currentSession).toBe(sessionId));
            }
            expect(pane.scopeState?.right.isOpen).toBe(false);
            expect(pane.scopeState?.right.selectedDestination).toEqual({ kind: 'builtin', id: 'info' });
            await act(async () => { navigation.openHref(`/session/${sessionA}?serverId=${encodeURIComponent(scope.serverId)}`); });
            await vi.waitFor(() => expect(currentSession).toBe(sessionA));
            expect(pane.scopeState?.right.isOpen).toBe(true);
            await act(async () => { navigation.openHref(`/session/${sessionC}?serverId=${encodeURIComponent(scope.serverId)}`, { mode: 'newTab' }); });
            await vi.waitFor(() => expect(currentSession).toBe(sessionC));
            expect(pane.scopeState?.right.isOpen, 'An explicit independent tab does not inherit another pane selection').toBe(false);
            expect(pane.scopeState?.right.selectedDestination).toBeNull();
            await act(async () => { navigation.openHref(`/session/${sessionA}?serverId=${encodeURIComponent(scope.serverId)}`); });
            await vi.waitFor(() => expect(currentSession).toBe(sessionA));
            // The persisted selection grammar can carry an instance key which its current
            // singleton binding refuses. Navigation must not rehabilitate it by dropping the key.
            await act(async () => pane.selectRightDestination({ kind: 'plugin',
                destination: { pluginId: fixturePluginId, localId: view.id }, instanceKey: 'legacy:sidebar-copy' }));
            expect(pane.scopeState?.right.selectedDestination).toMatchObject({ instanceKey: 'legacy:sidebar-copy' });
            expect(screen.getTextContent()).not.toContain('Loaded app sidebar fixture');
            await act(async () => { navigation.openHref(`/session/${sessionD}?serverId=${encodeURIComponent(scope.serverId)}`); });
            await vi.waitFor(() => expect(currentSession).toBe(sessionD));
            expect(pane.scopeState?.right.isOpen, 'Invalid source intent must not seed a new Session sidebar').toBe(false);
            expect(pane.scopeState?.right.selectedDestination).toBeNull();
        } finally { await screen.unmount(); clearPluginAccountAvailabilityProjection(); storage.setState(initial, true); }
    });

    it.each(['web', 'ios'] as const)('positions a Track file in the foreground Session pane without presenting on %s', async platform => {
        route.platform = platform;
        restoreBrowserLocks = installBrowserStorageLockBoundary();
        installDisconnectedServerSocketBoundary();
        const homes = await serveActionHomes({ homes: [{ key: 'home', serverUrl: 'https://workspace-track-file.test',
            accountId: 'alice', currentAccount: true }], route: () => undefined });
        disposeHome = homes.dispose; disconnectHome = await homes.restoreActiveConnection();
        const [{ storage }, { useWorkspaceFileOpener }, { useRegisterSessionPaneDriver }, { useAppPaneScope },
            { PanePresentationProvider }, { useAppPaneContext }, { router }, { normalizeActionsSettingsV1 },
            { useSessionViewBootstrap }, { SessionPaneUrlSyncHost }, { useSessionTrack }] = await Promise.all([
            import('@/sync/domains/state/storage'), import('@/components/workspaces/files/useWorkspaceFileOpener'),
            import('@/components/sessions/panes/useRegisterSessionPaneDriver'), import('../panes/hooks/useAppPaneScope'),
            import('../panes/panePresentation'), import('../panes/AppPaneProvider'), import('expo-router'),
            import('@happier-dev/protocol/actions/actionSettings'),
            import('@/components/sessions/shell/view/useSessionViewBootstrap'), import('@/components/sessions/shell/view/SessionPaneUrlSyncHost'),
            import('@/components/sessions/files/track/SessionTrack'),
        ]);
        const { useSessionSurfaceActivation } = await import('@/components/sessions/shell/view/useSessionSurfaceActivation');
        const initial = storage.getState();
        const scope = initial.profileScope!;
        const [{ InjectedAuthProvider }, { TokenStorage }] = await Promise.all([
            import('@/auth/context/AuthContext'), import('@/auth/storage/tokenStorage'),
        ]);
        const credentials = await TokenStorage.getCredentialsForServerUrl(homes.homes.home!.serverUrl);
        expect(credentials).not.toBeNull();
        storage.setState({ isDataReady: true });
        storage.getState().applySessions([createSessionFixture({ id: 'tracked', serverId: scope.serverId })]);
        route.pathname = '/session/tracked'; route.params = { id: 'tracked', serverId: scope.serverId };
        window.history.replaceState(null, '', `${route.pathname}?serverId=${encodeURIComponent(scope.serverId)}`);
        const [{ WorkspaceProvider }, , { DestinationInstanceHost }, , , , { AppPaneProvider }, , catalogModule] = production;
        const catalog = catalogModule.resolveCompactAppDestinations({ pages: [], builtins: {
            externalSessions: false, inbox: true, workflows: false, friends: false } });
        let opener!: ReturnType<typeof useWorkspaceFileOpener>;
        let pane!: ReturnType<typeof useAppPaneScope>;
        let paneContext!: ReturnType<typeof useAppPaneContext>;
        let navigation!: WorkspaceNavigationContextValue;
        let track!: ReturnType<typeof useSessionTrack>;
        const presentations: unknown[] = [];
        const placedFiles: string[] = [];
        const foregroundInput = document.createElement('input');
        function TrackEntry() {
            const scopeId = useRegisterSessionPaneDriver('tracked', scope.serverId);
            useSessionViewBootstrap({ sessionId: 'tracked', serverId: scope.serverId, paneScopeId: scopeId,
                sessionPath: '/repo', sessionAccepted: true });
            useSessionSurfaceActivation({ sessionId: 'tracked', serverId: scope.serverId, surfaceFocused: true, surfaceVisible: true, routeAnchor: true });
            pane = useAppPaneScope(scopeId);
            paneContext = useAppPaneContext();
            track = useSessionTrack({ scopeId, sessionAddress: { serverId: scope.serverId, sessionId: 'tracked' },
                workspaceRoot: '/repo', active: true });
            opener = useWorkspaceFileOpener();
            return <SessionPaneUrlSyncHost paneScopeId={scopeId} multiPaneEnabled sessionsRightPaneDefaultOpen={false}
                deviceType={platform === 'web' ? 'desktop' : 'phone'} surfaceVisible paneUrlSyncRouteActive paneEffectsEnabled />;
        }
        const screen = await renderScreen(<InjectedAuthProvider credentials={credentials}><PanePresentationProvider value={intent => { presentations.push(intent); }}><AppPaneProvider>
            <WorkspaceProvider enabled={platform === 'web'} phone={platform === 'ios'} catalog={catalog}>{owner => {
                navigation = owner;
                const current = owner.state.tabs[owner.state.groups[owner.state.focusedGroupId].activeTabId];
                return platform === 'web' ? <DestinationInstanceHost tabId={current.id} ref={current.target}
                    pathname={route.pathname} focused visible navigation={owner.navigationForTab(current.id)}><TrackEntry /></DestinationInstanceHost> : <TrackEntry />;
            }}</WorkspaceProvider></AppPaneProvider></PanePresentationProvider></InjectedAuthProvider>);
        try {
            if (platform === 'web') document.body.appendChild(foregroundInput);
            const { invokeWorkspaceAction } = await import('./workspaceActionRuntime');
            await vi.waitFor(async () => { await act(async () => {});
                expect(await invokeWorkspaceAction({ actionId: 'workspace.tabs.list', input: {} })).toMatchObject({ ok: true });
                expect(paneContext.getDriver(pane.scopeId)).toMatchObject({ scopeId: pane.scopeId }); });
            const otherInstanceScopeId = pane.scopeId;
            const otherInstanceOpen = opener.open;
            if (platform === 'web') {
                await act(async () => { navigation.dispatch({ type: 'openTab', groupId: navigation.state.focusedGroupId,
                    tab: { id: 'tracked-second-view', pinned: false, preview: false,
                        target: { kind: 'session', params: { id: 'tracked', serverId: scope.serverId } } } }); });
                await vi.waitFor(async () => { await act(async () => {});
                    expect(pane.scopeId).not.toBe(otherInstanceScopeId);
                    expect(paneContext.getDriver(pane.scopeId)).toMatchObject({ scopeId: pane.scopeId }); });
            }
            const before = navigation.state;
            const href = window.location.href;
            if (platform === 'web') foregroundInput.focus();
            const pushes = vi.mocked(router.push).mock.calls.length;
            const replacements = vi.mocked(router.replace).mock.calls.length;
            const anchor = { kind: 'fileLine' as const, startLine: 14 };
            let opened: boolean | null = false;
            await act(async () => { opened = await opener.open({ kind: 'session', sessionId: 'tracked', serverId: scope.serverId,
                path: 'main.ts' }, { intent: 'preview', present: false, anchor, anchorSource: 'file', onOpened: () => placedFiles.push('main.ts'), origin: {
                    transcript: { sessionAddress: { serverId: scope.serverId, sessionId: 'tracked' }, routeMessageId: 'local:track', filePath: 'main.ts' },
                } }); });
            expect(opened).toBe(true);
            expect(placedFiles).toEqual(['main.ts']);
            const tab = pane.scopeState?.details.tabs.find(candidate => candidate.key === 'file:main.ts');
            expect(tab).toMatchObject({ isPreview: true, resource: { kind: 'file', path: 'main.ts', anchor } });
            expect(pane.scopeState?.details.activeTabKey).toBe('file:main.ts');
            if (platform === 'web') expect(paneContext.state.scopes[otherInstanceScopeId]?.details.tabsByKey['file:main.ts']).toBeUndefined();
            expect(navigation.state.focusedGroupId).toBe(before.focusedGroupId);
            expect(navigation.state.groups[before.focusedGroupId].activeTabId).toBe(before.groups[before.focusedGroupId].activeTabId);
            expect(Object.keys(navigation.state.tabs)).toEqual(Object.keys(before.tabs));
            if (platform === 'web') {
                await vi.waitFor(async () => { await act(async () => {});
                    const current = navigation.state.tabs[navigation.state.groups[navigation.state.focusedGroupId].activeTabId];
                    expect(current.target.params).toMatchObject({ details: 'file', path: 'main.ts', startLine: '14' }); });
                expect(window.location.pathname).toBe(new URL(href).pathname);
            } else {
                expect(navigation.state).toBe(before);
                expect(window.location.href).toBe(href);
                expect(vi.mocked(router.replace).mock.calls).toHaveLength(replacements);
            }
            expect(vi.mocked(router.push).mock.calls).toHaveLength(pushes);
            expect(presentations).toEqual([]);
            if (platform === 'web') expect(document.activeElement).toBe(foregroundInput);
            expect(paneContext.overlayFocusReturnOwner.takeDetailsTabReturn(pane.scopeId, 'file:main.ts', platform === 'web' ? 'pane' : 'route')).toBeNull();
            const afterSilentOpen = navigation.state;
            if (platform === 'web') {
                await act(async () => { opened = await otherInstanceOpen({ kind: 'session', sessionId: 'tracked', serverId: scope.serverId,
                    path: 'stale-instance.ts' }, { intent: 'preview', present: false }); });
                expect(opened).toBe(false);
                expect(navigation.state).toBe(afterSilentOpen);
                expect(pane.scopeState?.details.activeTabKey).toBe('file:main.ts');
            }
            for (const target of [
                { kind: 'session' as const, sessionId: 'another-session', serverId: scope.serverId, path: 'wrong.ts' },
                { kind: 'session' as const, sessionId: 'tracked', serverId: 'another-home', path: 'wrong.ts' },
                { kind: 'project' as const, workspaceRefId: 'another-project', serverId: scope.serverId, path: 'wrong.ts' },
            ]) {
                await act(async () => { opened = await opener.open(target, { intent: 'preview', present: false }); });
                expect(opened).toBe(false);
                expect(pane.scopeState?.details.activeTabKey).toBe('file:main.ts');
                expect(navigation.state).toBe(afterSilentOpen);
            }
            const beforeTracking = navigation.state;
            const trackingPushes = vi.mocked(router.push).mock.calls.length;
            const trackingReplacements = vi.mocked(router.replace).mock.calls.length;
            const trackingHref = window.location.href;
            const trackedFileKey = workspaceFileDetailsTabKey('tracked.ts');
            await act(async () => {
                storage.getState().applyLocalSettings({ filesTrackAgentEdits: true });
                storage.getState().applySessions([createSessionFixture({ id: 'tracked', serverId: scope.serverId,
                    active: true, activeAt: Date.now(), thinking: true, thinkingAt: Date.now(), latestTurnStatus: 'in_progress',
                    metadata: { path: '/repo', machineId: 'machine-1', host: 'test' } })]);
                storage.getState().applyMessages('tracked', [{
                    id: 'track-provider-call', localId: null, createdAt: Date.now(), role: 'agent', isSidechain: false,
                    content: [{ type: 'tool-call', id: 'track-write', name: 'Write',
                        input: { file_path: '/repo/tracked.ts', content: 'hello' },
                        description: null, uuid: 'track-call-uuid', parentUUID: null }],
                }]);
            });
            await vi.waitFor(async () => { await act(async () => {});
                expect(pane.scopeState?.details.activeTabKey).toBe(trackedFileKey); });
            expect(track).toMatchObject({ enabled: true, paused: false, target: { path: 'tracked.ts' } });
            expect(pane.scopeState?.details.tabs.find(candidate => candidate.key === trackedFileKey)).toMatchObject({ isPreview: true, isPinned: false });
            expect(navigation.state.focusedGroupId).toBe(beforeTracking.focusedGroupId);
            expect(navigation.state.groups[beforeTracking.focusedGroupId].activeTabId).toBe(beforeTracking.groups[beforeTracking.focusedGroupId].activeTabId);
            expect(Object.keys(navigation.state.tabs)).toEqual(Object.keys(beforeTracking.tabs));
            expect(vi.mocked(router.push).mock.calls).toHaveLength(trackingPushes);
            expect(presentations).toEqual([]);
            if (platform === 'web') expect(document.activeElement).toBe(foregroundInput);
            else {
                expect(vi.mocked(router.replace).mock.calls).toHaveLength(trackingReplacements);
                expect(window.location.href).toBe(trackingHref);
            }
            await act(async () => { storage.getState().applyMessages('tracked', [{
                id: 'track-provider-result', localId: null, createdAt: Date.now() + 1, role: 'agent', isSidechain: false,
                content: [{ type: 'tool-result', tool_use_id: 'track-write', content: 'written', is_error: false,
                    uuid: 'track-result-uuid', parentUUID: null }],
            }]); });
            expect(track.target).toBeNull();
            const settings = { ...storage.getState().settings, actionsSettingsV1: normalizeActionsSettingsV1({ v: 1,
                actions: { 'workspace.tabs.open': { disabledSurfaces: ['ui'] } } }) };
            homes.replaceAccountSettings('home', { settings, version: 2 });
            await act(async () => { storage.getState().applySettingsForScope(scope, settings, 2); });
            await act(async () => { opened = await opener.open({ kind: 'session', sessionId: 'tracked', serverId: scope.serverId,
                path: 'blocked.ts' }, { intent: 'preview', present: false, onOpened: () => placedFiles.push('blocked.ts') }); });
            // The typed Off notice is already presented; callers must not add another error.
            expect(opened).toBeNull();
            expect(placedFiles).toEqual(['main.ts']);
            expect(pane.scopeState?.details.activeTabKey).toBe(trackedFileKey);
        } finally { await screen.unmount(); foregroundInput.remove(); storage.setState(initial, true); }
    });
    it.each(['web', 'ios'] as const)('opens a qualified Project file through useOpenProject and keeps Find private on %s', async platform => {
        route.platform = platform; route.pathname = '/search'; route.params = {};
        window.history.replaceState(null, '', '/search');
        restoreBrowserLocks = installBrowserStorageLockBoundary();
        installDisconnectedServerSocketBoundary();
        const homes = await serveActionHomes({ homes: [{ key: 'home', serverUrl: 'https://workspace-open-project-file.test',
            serverIdentityId: 'srv_open_project_file', accountId: 'alice', currentAccount: true }],
            route: request => request.path === `${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/list`
                ? Response.json(createPlainProjectAccountRowListFixture({ workspaceRefs: [
                    { id: 'shared-project', serverId: 'srv_open_project_file', machineId: 'studio', rootPath: '/repo', label: null, createdAtMs: 1 },
                    { id: 'shared-project', serverId: 'other-home', machineId: 'other-machine', rootPath: '/other', label: null, createdAtMs: 1 },
                ] })) : undefined });
        disposeHome = homes.dispose; disconnectHome = await homes.restoreActiveConnection();
        const [{ storage }, { useOpenProject }, { useAppPaneContext }] = await Promise.all([
            import('@/sync/domains/state/storage'), import('@/components/projects/useOpenProject'),
            import('../panes/AppPaneProvider'),
        ]);
        const initial = storage.getState();
        const scope = initial.profileScope!;
        route.pathname = '/projects/shared-project/overview';
        route.params = { workspaceRefId: 'shared-project', serverId: scope.serverId };
        window.history.replaceState(null, '', `${route.pathname}?serverId=${encodeURIComponent(scope.serverId)}`);
        storage.setState({ isDataReady: true });
        await vi.waitFor(() => expect(storage.getState().projectAccountRows).toMatchObject({ status: 'ready',
            workspaceRefs: [expect.objectContaining({ id: 'shared-project', serverId: scope.serverId }),
                expect.objectContaining({ id: 'shared-project', serverId: 'other-home' })] }));
        const [{ WorkspaceProvider }, , , , , , { AppPaneProvider }, , catalogModule] = production;
        const catalog = catalogModule.resolveCompactAppDestinations({ pages: [], builtins: {
            externalSessions: false, inbox: false, workflows: false, friends: false } });
        let openProject!: ReturnType<typeof useOpenProject>;
        let pane!: ReturnType<typeof useAppPaneContext>;
        let navigation!: WorkspaceNavigationContextValue;
        function ProjectFileEntry() { openProject = useOpenProject(); pane = useAppPaneContext(); return null; }
        const screen = await renderScreen(<AppPaneProvider><WorkspaceProvider enabled={platform === 'web'} phone={platform === 'ios'} catalog={catalog}>
            {owner => { navigation = owner; return <ProjectFileEntry />; }}
        </WorkspaceProvider></AppPaneProvider>);
        const anchor = { kind: 'range' as const, filePath: 'src/entry.ts', startLine: 4, endLine: 9 };
        const find = { query: 'private needle 🦦', options: { matchCase: true, regex: false },
            target: { kind: 'file' as const, path: anchor.filePath, anchor } };
        try {
            const { invokeWorkspaceAction } = await import('./workspaceActionRuntime');
            await vi.waitFor(async () => { await act(async () => {});
                expect(await invokeWorkspaceAction({ actionId: 'workspace.tabs.list', input: {} })).toMatchObject({ ok: true });
                expect(pane.fileFindSeedAccountBindings.get(scope.serverId)?.isCurrent()).toBe(true); });
            let opened: boolean | null = false;
            await act(async () => { opened = await openProject('shared-project', { serverId: scope.serverId,
                activeRootPath: '/repo/feature', initialResource: { kind: 'file', path: anchor.filePath, anchor, anchorSource: 'diff', find } }); });
            expect(opened).toBe(true);
            const tab = navigation.state.tabs[navigation.state.groups[navigation.state.focusedGroupId].activeTabId];
            expect(tab.target).toMatchObject({ kind: 'project', params: { workspaceRefId: 'shared-project', serverId: scope.serverId,
                activeRootPath: '/repo/feature', initialFile: anchor.filePath, source: 'diff', anchor: 'range', startLine: '4', endLine: '9', fileOpenAs: 'pinned' } });
            expect(JSON.stringify(tab.target)).not.toContain(find.query);
            expect(pane.fileFindSeedHandoff.peekCurrent({ host: 'project', id: 'shared-project',
                scope: { serverId: scope.serverId, machineId: 'studio', rootPath: '/repo/feature' }, path: anchor.filePath })).toEqual(find);
        } finally { await screen.unmount(); storage.setState(initial, true); }
    });
    it('does not claim a file open or capture its origin while the confirmation of the Action is pending', async () => {
        route.pathname = '/search'; route.params = {};
        window.history.replaceState(null, '', '/search');
        restoreBrowserLocks = installBrowserStorageLockBoundary();
        installDisconnectedServerSocketBoundary();
        const { normalizeActionsSettingsV1 } = await import('@happier-dev/protocol/actions/actionSettings');
        const artifacts = createArtifactStoreBoundary({ ownerAccountId: () => 'alice', encryptionMode: 'plain' });
        const homes = await serveActionHomes({ homes: [{ key: 'home', serverUrl: 'https://workspace-file-approval.test', accountId: 'alice', currentAccount: true }], route: request => artifacts.handle(request.path, {
                method: request.method, ...(request.body === undefined ? {} : { body: JSON.stringify(request.body) }),
            }) ?? undefined });
        disposeHome = homes.dispose; disconnectHome = await homes.restoreActiveConnection();
        const [{ storage }, { useWorkspaceFileOpener }, { useAppPaneContext }, { createSessionPaneScopeId }] = await Promise.all([
            import('@/sync/domains/state/storage'), import('@/components/workspaces/files/useWorkspaceFileOpener'),
            import('../panes/AppPaneProvider'), import('@/components/sessions/panes/sessionPaneScopeId'),
        ]);
        const initial = storage.getState();
        const scope = initial.profileScope!;
        storage.setState({ isDataReady: true });
        storage.getState().applySessions([createSessionFixture({ id: 's1', serverId: scope.serverId })]);
        route.pathname = '/session/s1'; route.params = { id: 's1', serverId: scope.serverId };
        window.history.replaceState(null, '', `/session/s1?serverId=${scope.serverId}`);
        const [{ WorkspaceProvider }, , , , , , { AppPaneProvider }, , catalogModule] = production;
        const catalog = catalogModule.resolveCompactAppDestinations({ pages: [], builtins: {
            externalSessions: false, inbox: true, workflows: false, friends: false,
        } });
        let fileOpener!: ReturnType<typeof useWorkspaceFileOpener>;
        let pane!: ReturnType<typeof useAppPaneContext>;
        let navigation!: WorkspaceNavigationContextValue;
        function FileLink() { fileOpener = useWorkspaceFileOpener(); pane = useAppPaneContext(); return null; }
        const screen = await renderScreen(<AppPaneProvider><WorkspaceProvider enabled catalog={catalog}>
            {owner => { navigation = owner; return <FileLink />; }}
        </WorkspaceProvider></AppPaneProvider>);
        try {
            await vi.waitFor(async () => { await act(async () => {}); expect(fileOpener.canOpen).toBe(true); });
            const settings = { ...storage.getState().settings, actionsSettingsV1: normalizeActionsSettingsV1({ v: 1, actions: {
                'workspace.tabs.open': { approvalRequiredSurfaces: ['ui'] },
            } }) };
            homes.replaceAccountSettings('home', { settings, version: 2 });
            await act(async () => { storage.getState().applySettingsForScope(scope, settings, 2); });
            // The person's own file link confirms in place through the native review; it creates no Inbox Artifact.
            const confirmation = holdNativeConfirmation();
            let opening!: ReturnType<typeof fileOpener.open>;
            await act(async () => { opening = fileOpener.open({ kind: 'session', sessionId: 's1', serverId: scope.serverId, path: 'src/a.ts' }, {
                origin: { transcript: { sessionAddress: { serverId: scope.serverId, sessionId: 's1' }, routeMessageId: 'local:m1', filePath: 'src/a.ts' } },
            }); });
            await vi.waitFor(() => expect(confirmation.presented).toHaveLength(1));
            expect(artifacts.list()).toHaveLength(0);
            const scopeId = createSessionPaneScopeId('s1', scope.serverId);
            expect(pane.overlayFocusReturnOwner.takeDetailsTabReturn(scopeId, 'file:src/a.ts', 'pane')).toBeNull();
            confirmation.settle(false);
            let opened: boolean | null | undefined;
            await act(async () => { opened = await opening; });
            expect(opened).not.toBe(true);
            expect(pane.overlayFocusReturnOwner.takeDetailsTabReturn(scopeId, 'file:src/a.ts', 'pane')).toBeNull();
            expect(artifacts.list()).toHaveLength(0);
        } finally { await screen.unmount(); storage.setState(initial, true); }
    });

    it.each(['web', 'ios'] as const)('opens a Project file from full Search through the workspace owner on %s', async platform => {
        route.platform = platform; route.pathname = '/search'; route.params = {};
        window.history.replaceState(null, '', '/search');
        restoreBrowserLocks = installBrowserStorageLockBoundary();
        installDisconnectedServerSocketBoundary();
        const homes = await serveActionHomes({ homes: [{ key: 'home', serverUrl: 'https://workspace-search-file.test', serverIdentityId: 'srv_workspace_search',
            accountId: 'alice', currentAccount: true }], route: () => undefined });
        disposeHome = homes.dispose; disconnectHome = await homes.restoreActiveConnection();
        const [{ storage }, { useOpenProject }, { activateUniversalSearchResult }, { applyProjectAccountRowsFixture },
            { useAppPaneContext }] = await Promise.all([
            import('@/sync/domains/state/storage'), import('@/components/projects/useOpenProject'),
            import('@/components/appShell/search/activateUniversalSearchResult'), import('@/dev/testkit/fixtures/projectAccountRows'),
            import('../panes/AppPaneProvider'),
        ]);
        const initial = storage.getState();
        const scope = storage.getState().profileScope!;
        route.pathname = '/projects/riverside/overview';
        route.params = { workspaceRefId: 'riverside', serverId: scope.serverId };
        window.history.replaceState(null, '', `${route.pathname}?serverId=${encodeURIComponent(scope.serverId)}`);
        storage.setState({ isDataReady: true });
        applyProjectAccountRowsFixture(storage, { workspaceRefs: [{ id: 'riverside', serverId: scope.serverId,
            machineId: 'studio', rootPath: '/repo', label: null, createdAtMs: 1 }] });
        const session = createSessionFixture({ id: 'search-session', serverId: scope.serverId });
        storage.getState().applySessions([{ ...session, metadata: { ...session.metadata, host: session.metadata?.host ?? 'studio', path: '/repo', machineId: 'studio' } }]);
        const [{ WorkspaceProvider }, , , , , , { AppPaneProvider }, , catalogModule] = production;
        const catalog = catalogModule.resolveCompactAppDestinations({ pages: [], builtins: {
            externalSessions: false, inbox: false, workflows: false, friends: false } });
        let openProject!: ReturnType<typeof useOpenProject>;
        const { useWorkspaceFileOpener } = await import('@/components/workspaces/files/useWorkspaceFileOpener');
        let openFile!: ReturnType<typeof useWorkspaceFileOpener>['open'];
        let pane!: ReturnType<typeof useAppPaneContext>;
        let navigation!: WorkspaceNavigationContextValue;
        function SearchActivation() { openProject = useOpenProject(); openFile = useWorkspaceFileOpener().open; pane = useAppPaneContext(); return null; }
        const screen = await renderScreen(<AppPaneProvider><WorkspaceProvider enabled={platform === 'web'} phone={platform === 'ios'} catalog={catalog}>
            {owner => { navigation = owner; return <SearchActivation />; }}
        </WorkspaceProvider></AppPaneProvider>);
        const find = { query: '🦦', options: { matchCase: false, regex: false },
            target: { kind: 'file' as const, path: 'a:b.ts', anchor: { kind: 'fileLine' as const, startLine: 2 } } };
        try {
            // Capture the real typed refusal before the search adapter reduces it to unavailable.
            const { invokeWorkspaceAction } = await import('./workspaceActionRuntime');
            expect(await invokeWorkspaceAction({ actionId: 'workspace.tabs.list', input: {} })).toMatchObject({ ok: true });
            await vi.waitFor(async () => { await act(async () => {});
                expect(pane.fileFindSeedAccountBindings.get(scope.serverId)?.isCurrent()).toBe(true); });
            const { normalizeActionsSettingsV1 } = await import('@happier-dev/protocol/actions/actionSettings');
            const { runUniversalSearchActivation } = await import('../search/runUniversalSearchActivation');
            const { Modal } = await import('@/modal');
            const disabledSettings = { ...storage.getState().settings, actionsSettingsV1: normalizeActionsSettingsV1({
                v: 1, actions: { 'workspace.tabs.open': { enabled: false } },
            }) };
            homes.replaceAccountSettings('home', { settings: disabledSettings, version: 2 });
            await act(async () => { storage.getState().applySettingsForScope(scope, disabledSettings, 2); });
            vi.mocked(Modal.alert).mockClear();
            await act(async () => { await runUniversalSearchActivation({ dismiss: () => {},
                activate: async () => {
                    const outcome = await activateUniversalSearchResult({ kind: 'workspaceFile', path: 'a:b.ts',
                        serverId: scope.serverId, accountId: scope.accountId, sessionId: null, workspaceRefId: 'riverside',
                        scope: { serverId: scope.serverId, machineId: 'studio', rootPath: '/repo' } },
                    { openProject, openFile, navigateToSession: () => {}, push: () => {} });
                    return outcome.ok ? true : outcome.reason === 'cancelled' ? null : false;
                },
                presentFailure: () => Modal.alert('common.error', 'errors.searchFailed'),
            }); });
            expect(Modal.alert).toHaveBeenCalledTimes(1);
            expect(vi.mocked(Modal.alert).mock.calls[0]?.[0]).toBe('actionConfirmations.turnedOffTitle');
            homes.replaceAccountSettings('home', { settings: initial.settings, version: 3 });
            await act(async () => { storage.getState().applySettingsForScope(scope, initial.settings, 3); });
            let result: Awaited<ReturnType<typeof activateUniversalSearchResult>> | undefined;
            await act(async () => { result = await activateUniversalSearchResult({ kind: 'workspaceFile', path: 'a:b.ts',
                serverId: scope.serverId, accountId: scope.accountId, sessionId: null,
                workspaceRefId: 'riverside', scope: { serverId: scope.serverId, machineId: 'studio', rootPath: '/repo' },
                anchor: { kind: 'fileLine', startLine: 2 }, find }, { openProject, openFile,
                navigateToSession: () => { throw new Error('A Project hit must not open a Session'); },
                push: () => { throw new Error('A Project hit must use its canonical owner'); } }); });
            expect(result).toEqual({ ok: true });
            const tab = navigation.state.tabs[navigation.state.groups[navigation.state.focusedGroupId].activeTabId];
            expect(tab.target).toMatchObject({ kind: 'project', params: { workspaceRefId: 'riverside', initialFile: 'a:b.ts',
                anchor: 'fileLine', startLine: '2' } });
            expect(JSON.stringify(tab.target)).not.toContain(find.query);
            expect(pane.fileFindSeedHandoff.peekCurrent({ host: 'project', id: 'riverside',
                scope: { serverId: scope.serverId, machineId: 'studio', rootPath: '/repo' }, path: 'a:b.ts' })).toEqual(find);
            const sessionFind = { ...find, target: { ...find.target, path: 'a:b.ts' } };
            await act(async () => { result = await activateUniversalSearchResult({ kind: 'workspaceFile', path: 'a:b.ts',
                serverId: null, accountId: scope.accountId, sessionId: session.id, workspaceRefId: null,
                scope: { serverId: scope.serverId, machineId: 'studio', rootPath: '/repo' }, anchor: find.target.anchor, find: sessionFind }, {
                openProject, openFile, navigateToSession: () => { throw new Error('A Session file must use the file Action'); },
                push: () => { throw new Error('A Session file must use its canonical owner'); },
            }); });
            expect(result).toEqual({ ok: true });
            const sessionTab = navigation.state.tabs[navigation.state.groups[navigation.state.focusedGroupId].activeTabId];
            // A phone presents an addressed Session file as its own Details page (7ce06f2267); desktop keeps it in the Session pane.
            expect(sessionTab.target).toMatchObject({ kind: platform === 'ios' ? 'sessionDetails' : 'session', params: { id: session.id, serverId: scope.serverId,
                details: 'file', path: 'a:b.ts', anchor: 'fileLine', startLine: '2' } });
            expect(JSON.stringify(sessionTab.target)).not.toContain(sessionFind.query);
            expect(pane.fileFindSeedHandoff.peekCurrent({ host: 'session', id: session.id,
                scope: { serverId: scope.serverId, machineId: 'studio', rootPath: '/repo' }, path: 'a:b.ts' })).toEqual(sessionFind);
            if (platform === 'ios') {
                // One page at a time: Ctrl+Enter on a phone-size screen opens the file instead of refusing the split.
                let opened: boolean | null = null;
                await act(async () => { opened = await openFile({ kind: 'project', workspaceRefId: 'riverside', serverId: scope.serverId,
                    machineId: 'studio', rootPath: '/repo', path: 'beside.ts' }, { intent: 'beside' }); });
                expect(opened).toBe(true);
                expect(navigation.state.tabs[navigation.state.groups[navigation.state.focusedGroupId].activeTabId].target)
                    .toMatchObject({ kind: 'project', params: { workspaceRefId: 'riverside', initialFile: 'beside.ts' } });
            }
        } finally { await screen.unmount(); storage.setState(initial, true); }
    });

    it.each(['phone close', 'unavailable phone tab', 'pane keyboard'] as const)('routes %s through disabled, required and waived Action policy while retaining dirty work', async entry => {
        const phone = entry !== 'pane keyboard';
        route.platform = phone ? 'ios' : 'web'; route.pathname = phone ? '/all-tabs' : '/settings'; route.params = {};
        window.history.replaceState(null, '', route.pathname);
        restoreBrowserLocks = installBrowserStorageLockBoundary();
        installDisconnectedServerSocketBoundary();
        const artifacts = createArtifactStoreBoundary({ ownerAccountId: () => 'alice', encryptionMode: 'plain' });
        const homes = await serveActionHomes({ homes: [{ key: 'home', serverUrl: `https://workspace-close-${entry.replaceAll(' ', '-')}.test`, accountId: 'alice', currentAccount: true,
            settings: {} }], route: request => artifacts.handle(request.path, {
                method: request.method, ...(request.body === undefined ? {} : { body: JSON.stringify(request.body) }),
            }) ?? undefined });
        disposeHome = homes.dispose; disconnectHome = await homes.restoreActiveConnection();
        const [{ storage }, stateModule, persistenceModule, { PhoneOpenTabsRail }, { WorkspaceShell }, { normalizeActionsSettingsV1 }] = await Promise.all([
            import('@/sync/domains/state/storage'), import('./workspaceState'), import('./workspacePersistence'),
            import('./PhoneOpenTabsRail'), import('./WorkspaceShell'), import('@happier-dev/protocol/actions/actionSettings'),
        ]);
        const initial = storage.getState();
        const { Modal } = await import('@/modal');
        const { router } = await import('expo-router');
        const scope = storage.getState().profileScope;
        if (!scope) throw new Error('The close journey requires the applied Account');
        if (entry === 'phone close') {
            route.pathname = '/session/pinned'; route.params = { serverId: scope.serverId };
        }
        const [{ WorkspaceProvider }, , , , , { KeyboardShortcutProvider }, { AppPaneProvider }, , catalogModule] = production;
        const catalog = catalogModule.resolveCompactAppDestinations({ pages: [], builtins: { externalSessions: false, inbox: true, workflows: false, friends: false } });
        const target: DestinationRef = entry === 'phone close'
            ? { kind: 'session', params: { id: 'pinned', serverId: scope.serverId } }
            : { kind: 'removed-plugin', params: { id: 'pinned' } };
        let saved = stateModule.createWorkspaceState({ id: 'pinned-close', target, pinned: !phone, preview: false });
        saved = stateModule.reduceWorkspaceState(saved, { type: 'openTab', groupId: saved.focusedGroupId,
            tab: { id: 'other-close', target: { kind: 'removed-plugin', params: { id: 'other' } }, pinned: false, preview: false } });
        saved = stateModule.reduceWorkspaceState(saved, { type: 'activateTab', groupId: saved.focusedGroupId, tabId: 'pinned-close' });
        const { workspaceLayoutsState } = await import('@/sync/domains/state/filePaneUiState');
        workspaceLayoutsState.set(persistenceModule.workspaceLayoutScopeKey({ ...scope, windowId: 'main' }), persistenceModule.serializeWorkspaceLayout(saved));
        storage.setState({ isDataReady: true });
        if (!phone) window.sessionStorage.setItem('happier.workspace.windowIdV1', 'main');
        let navigation!: WorkspaceNavigationContextValue;
        const screen = await renderScreen(<KeyboardShortcutProvider handlers={{}}><AppPaneProvider>
            <WorkspaceProvider enabled={!phone} phone={phone} catalog={catalog}>{owner => {
                navigation = owner;
                return <><WorkspaceKeyboardShortcuts />{phone ? <PhoneOpenTabsRail /> : <WorkspaceShell catalog={catalog} />}</>;
            }}</WorkspaceProvider>
        </AppPaneProvider></KeyboardShortcutProvider>);
        const trigger = async () => {
            if (entry === 'phone close') await act(async () => { navigation.phone?.activateTab('pinned-close'); });
            if (entry === 'unavailable phone tab') vi.mocked(Modal.alert).mockClear();
            await act(async () => {
                if (entry === 'pane keyboard') {
                    const key = new KeyboardEvent('keydown', { key: 'Backspace', code: 'Backspace', altKey: true, bubbles: true, cancelable: true });
                    window.dispatchEvent(key);
                    expect(key.defaultPrevented).toBe(true);
                } else screen.pressByTestId(entry === 'phone close' ? 'phone-rail-tab-close-pinned-close' : 'phone-rail-tab-pinned-close');
            });
            if (entry === 'unavailable phone tab') {
                const buttons = vi.mocked(Modal.alert).mock.calls.at(-1)?.[2];
                expect(buttons).toHaveLength(2);
                expect(navigation.state.tabs['pinned-close']).toBeDefined();
                await act(async () => { buttons?.find(button => button.onPress)?.onPress?.(); });
            }
        };
        const policy = async (choice: 'disabled' | 'require' | 'waive', version: number) => {
            const settings = { ...storage.getState().settings, actionsSettingsV1: normalizeActionsSettingsV1({ v: 1,
                actions: { 'workspace.tabs.close': choice === 'disabled' ? { enabled: false } : choice === 'require' ? { approvalRequiredSurfaces: ['ui'] } : {} },
                ...(choice === 'waive' ? { approvalWaivedSurfaces: { 'workspace.tabs.close': ['ui'] } } : {}),
            }) };
            homes.replaceAccountSettings('home', { settings, version });
            await act(async () => { storage.getState().applySettingsForScope(scope, settings, version); });
        };
        let unregisterGuard: (() => void) | undefined;
        try {
            await policy('disabled', 2);
            vi.mocked(Modal.alertAsync).mockClear();
            vi.mocked(Modal.alert).mockClear();
            vi.mocked(router.push).mockClear();
            await trigger();
            expect(navigation.state.tabs['pinned-close']).toBeDefined();
            expect(navigation.state.tabs['other-close']).toBeDefined();
            // An explicitly disabled Action has its canonical Off notice, not a generic failure.
            // An unavailable tab first asks whether to close, then presents that same notice.
            await vi.waitFor(() => expect(Modal.alert).toHaveBeenCalledTimes(entry === 'unavailable phone tab' ? 2 : 1));
            const openActionSettings = vi.mocked(Modal.alert).mock.calls.at(-1)?.[2]?.find(button => button.onPress)?.onPress;
            expect(openActionSettings).toBeTypeOf('function');
            await act(async () => { openActionSettings?.(); });
            expect(router.push).toHaveBeenCalledWith('/settings/actions/workspace.tabs.close');
            expect(artifacts.list()).toHaveLength(0);
            await policy('require', 3);
            // The person's own close confirms in place through the native review; it creates no Inbox Artifact.
            const confirmation = holdNativeConfirmation();
            await trigger();
            await vi.waitFor(() => expect(confirmation.presented).toHaveLength(1));
            expect(artifacts.list()).toHaveLength(0);
            expect(navigation.state.tabs['pinned-close']).toBeDefined();
            expect(navigation.state.tabs['other-close']).toBeDefined();
            confirmation.settle(false);
            await act(async () => {});
            expect(navigation.state.tabs['pinned-close']).toBeDefined();
            expect(navigation.state.tabs['other-close']).toBeDefined();
            await policy('waive', 4);
            vi.mocked(Modal.confirm).mockClear();
            const decision = vi.fn(async () => 'keepEditing' as const);
            unregisterGuard = registerMountedTabUnsavedChangesGuard('pinned-close', {
                isDirtyRef: { current: true }, requestDecision: decision, tag: 'workspace-close-journey',
            });
            await trigger();
            await vi.waitFor(() => expect(decision).toHaveBeenCalled());
            expect(navigation.state.tabs['pinned-close']).toBeDefined();
            expect(navigation.state.tabs['other-close']).toBeDefined();
            unregisterGuard();
            await trigger();
            await vi.waitFor(async () => { await act(async () => {}); expect(navigation.state.tabs['pinned-close']).toBeUndefined(); });
            expect(artifacts.list()).toHaveLength(0);
            expect(Modal.confirm).not.toHaveBeenCalled();
            if (phone) expect(navigation.state.tabs['other-close']).toBeDefined();
            else expect(navigation.state.tabs['other-close']).toBeUndefined();
        } finally { unregisterGuard?.(); await screen.unmount(); storage.setState(initial, true); }
    });
    it('names the real native Session info route in the phone rail and switcher and follows its rename', async () => {
        route.platform = 'ios';
        restoreBrowserLocks = installBrowserStorageLockBoundary();
        installDisconnectedServerSocketBoundary();
        const homes = await serveActionHomes({ homes: [{ key: 'home', serverUrl: 'https://workspace-phone-title.test', accountId: 'alice', currentAccount: true }], route: () => undefined });
        disposeHome = homes.dispose;
        disconnectHome = await homes.restoreActiveConnection();
        const { storage } = await import('@/sync/domains/state/storage');
        const initial = storage.getState();
        const homeId = homes.homes.home!.id;
        route.params = { id: 'named', serverId: homeId };
        const named = (title: string) => {
            const session = createSessionFixture({ id: 'named', serverId: homeId });
            return { ...session, metadata: { ...session.metadata!, summary: { text: title, updatedAt: 1 } } };
        };
        storage.setState({ isDataReady: true });
        storage.getState().applySessions([named('Native workspace identity')]);
        const other = createSessionFixture({ id: 'other', serverId: homeId });
        storage.getState().applySessions([{ ...other, metadata: { ...other.metadata!, summary: { text: 'Foreground stays other', updatedAt: 1 } } }]);
        const [{ WorkspaceProvider }, { AppPaneProvider }, { default: SessionInfoRoute }, catalogModule,
            stateModule, persistenceModule, { PhoneOpenTabsRail }, { useSessionSwitcher }, { InjectedAuthProvider }, { TokenStorage }] = await Promise.all([
            import('./WorkspaceProvider'), import('../panes/AppPaneProvider'), import('@/app/(app)/session/[id]/info'),
            import('../destinations/compactAppDestinationCatalog'), import('./workspaceState'), import('./workspacePersistence'),
            import('./PhoneOpenTabsRail'), import('@/components/navigation/mobile/chrome/lateralSwipe/useSessionSwitcher'),
            import('@/auth/context/AuthContext'), import('@/auth/storage/tokenStorage'),
        ]);
        const catalog = catalogModule.resolveCompactAppDestinations({ pages: [], builtins: { externalSessions: false, inbox: false, workflows: false, friends: false } });
        const target = catalogModule.resolveDestinationRefFromHref(catalog, `${route.pathname}?serverId=${homeId}`);
        if (!target) throw new Error('Session info must be workspace-admitted');
        let saved = stateModule.createWorkspaceState({ id: 'native-info', target, pinned: false, preview: false });
        const otherTarget = catalogModule.resolveDestinationRefFromHref(catalog, `/session/other/info?serverId=${homeId}`);
        if (!otherTarget) throw new Error('The other native scene must be workspace-admitted');
        saved = stateModule.reduceWorkspaceState(saved, { type: 'openTab', groupId: saved.focusedGroupId,
            tab: { id: 'native-other', target: otherTarget, pinned: false, preview: false } });
        saved = stateModule.reduceWorkspaceState(saved, { type: 'activateTab', groupId: saved.focusedGroupId, tabId: 'native-info' });
        const scope = storage.getState().profileScope;
        if (!scope) throw new Error('Native title journey requires the restored Account scope');
        const { workspaceLayoutsState } = await import('@/sync/domains/state/filePaneUiState');
        workspaceLayoutsState.set(persistenceModule.workspaceLayoutScopeKey({ ...scope, windowId: 'main' }), persistenceModule.serializeWorkspaceLayout(saved));
        let navigation!: WorkspaceNavigationContextValue;
        function Switcher() {
            const switcher = useSessionSwitcher({ sessionId: null, serverId: homeId });
            return React.createElement('NativeTitleSwitcher', { switcher });
        }
        const namedScene = { contextKey: './(app)/session/[id]/info.tsx', params: { id: 'named', serverId: homeId } };
        const otherScene = { contextKey: namedScene.contextKey, params: { id: 'other', serverId: homeId } };
        const credentials = await TokenStorage.getCredentialsForServerUrl(homes.homes.home!.serverUrl);
        const element = () => <InjectedAuthProvider credentials={credentials}><AppPaneProvider><WorkspaceProvider enabled={false} phone catalog={catalog}>{owner => {
            navigation = owner;
            return <>
                <NativeSceneContext.Provider value={namedScene}><SessionInfoRoute /></NativeSceneContext.Provider>
                {route.pathname === '/session/other/info' ? <NativeSceneContext.Provider value={otherScene}><SessionInfoRoute /></NativeSceneContext.Provider> : null}
                <PhoneOpenTabsRail /><Switcher />
            </>;
        }}</WorkspaceProvider></AppPaneProvider></InjectedAuthProvider>;
        const screen = await renderScreen(element());
        const railTitles = () => screen.findByTestId('phone-open-tabs-rail')?.findAll((node: { type: unknown; props: Record<string, unknown> }) => typeof node.type === 'string' && typeof node.props.children === 'string').map(node => node.props.children);
        const switcherTitles = () => (screen.root.findByType('NativeTitleSwitcher').props.switcher as ReturnType<typeof useSessionSwitcher>).prepare().rows.up.map(row => row.title);
        try {
            expect(navigation.active).toBe(false);
            expect(navigation.phone?.onTab).toBe(true);
            expect(navigation.state.tabs['native-info']?.target).toMatchObject({ kind: 'sessions', params: { workspacePathname: '/session/named/info' } });
            expect(screen.findHostByTestId('session-info-screen')).not.toBeNull();
            expect(railTitles()).toContain('Native workspace identity');
            expect(switcherTitles()).toContain('Native workspace identity');
            await act(async () => { storage.getState().applySessions([named('Native identity renamed')]); });
            expect(railTitles()).toContain('Native identity renamed');
            expect(railTitles()).not.toContain('Native workspace identity');
            expect(switcherTitles()).toContain('Native identity renamed');
            expect(switcherTitles()).not.toContain('Native workspace identity');
            await act(async () => { navigation.phone?.activateTab('native-other'); });
            route.pathname = '/session/other/info'; route.params = otherScene.params;
            await screen.update(element());
            await act(async () => { storage.getState().applySessions([named('Inactive native identity renamed')]); });
            expect(railTitles()).toContain('Inactive native identity renamed');
            expect(railTitles()).toContain('Foreground stays other');
            expect(switcherTitles()).toContain('Inactive native identity renamed');
            expect(switcherTitles()).toContain('Foreground stays other');
            const { setScreenSharingPrivacyActive } = await import('@/desktop/capture/useNativeRecordingActive');
            await act(async () => {
                storage.getState().applySettingsLocal({ sessionListHiddenTagIdsWhileRecording: { [homeId]: ['private'] } });
                storage.getState().setSessionTagAssignmentsOptimistic(homeId, 'named', ['private']);
                setScreenSharingPrivacyActive(true);
            });
            expect(screen.findByTestId('phone-rail-tab-native-info')).toBeNull();
            expect(navigation.state.tabs['native-info']).toBeDefined();
            expect(navigation.state.groups[navigation.state.focusedGroupId].activeTabId).toBe('native-other');
            await act(async () => { setScreenSharingPrivacyActive(false); });
            expect(railTitles()).toContain('Inactive native identity renamed');
        } finally {
            (await import('@/desktop/capture/useNativeRecordingActive')).setScreenSharingPrivacyActive(false);
            await screen.unmount();
            storage.setState(initial, true);
        }
    });
    it('names a real Session route live and shares bulk-close Actions, menus and registered shortcuts', async () => {
        // The retained presentation slots paint through a browser renderer portal; Test Renderer cannot host it.
        installReactDomPortalBoundaryForTests();
        restoreBrowserLocks = installBrowserStorageLockBoundary();
        installDisconnectedServerSocketBoundary();
        const homes = await serveActionHomes({ homes: [{ key: 'home', serverUrl: 'https://workspace-seam.test', accountId: 'alice', currentAccount: true,
            settings: {} }], route: () => undefined });
        disposeHome = homes.dispose;
        disconnectHome = await homes.restoreActiveConnection();
        const { storage } = await import('@/sync/domains/state/storage');
        const initial = storage.getState();
        const homeId = homes.homes.home!.id;
        route.params = { id: 'named', serverId: homeId };
        window.history.replaceState(null, '', `${route.pathname}?serverId=${homeId}`);
        const named = (title: string) => {
            const session = createSessionFixture({ id: 'named', serverId: homeId });
            return { ...session, metadata: { ...session.metadata!, summary: { text: title, updatedAt: 1 } } };
        };
        storage.setState({ isDataReady: true });
        storage.getState().applySessions([named('Fix workspace tabs')]);
        const [{ WorkspaceProvider }, , { DestinationInstanceHost }, { WorkspaceTitleBar }, geometryModule,
            { KeyboardShortcutProvider }, { AppPaneProvider }, { default: SessionInfoRoute }, catalogModule,
            { createFrontDoorActionExecute }] = production;
        const catalog = catalogModule.resolveCompactAppDestinations({ pages: [], builtins: { externalSessions: false, inbox: false, workflows: false, friends: false } });
        const geometry = geometryModule.createWorkspaceBarGeometry();
        geometry.setGroupFrame('group:1', { x: 220, width: 1000 });
        const { WorkspaceWindowTitle, useWorkspaceFocusedDestinationTitle } = await import('./WorkspaceWindowTitle');
        const { WorkspaceNavigationProvider } = await import('./WorkspaceNavigationContext');
        function DetachedWindowTitle() {
            return React.createElement('DetachedWindowTitle', { title: useWorkspaceFocusedDestinationTitle() });
        }
        const { setScreenSharingPrivacyActive } = await import('@/desktop/capture/useNativeRecordingActive');
        let navigation!: WorkspaceNavigationContextValue;
        const [{ InjectedAuthProvider }, { TokenStorage }] = await Promise.all([
            import('@/auth/context/AuthContext'), import('@/auth/storage/tokenStorage'),
        ]);
        const credentials = await TokenStorage.getCredentialsForServerUrl(homes.homes.home!.serverUrl);
        const element = () => <InjectedAuthProvider credentials={credentials}><KeyboardShortcutProvider handlers={{}}><AppPaneProvider>
            <WorkspaceProvider enabled catalog={catalog}>{owner => {
                navigation = owner;
                const detail = Object.values(owner.state.tabs).find(tab => tab.target.params.id === 'named' && tab.target.kind !== 'session');
                const detailActive = detail?.id === owner.state.groups[owner.state.focusedGroupId]?.activeTabId;
                return <geometryModule.WorkspaceBarGeometryContext.Provider value={geometry}>
                    <WorkspaceKeyboardShortcuts />
                    <WorkspaceTitleBar catalog={catalog} clusterEndPx={200} stripHeightPx={40} />
                    <WorkspaceWindowTitle />
                    <WorkspaceNavigationProvider value={{ ...owner, desktopPresentation: {
                        serverId: homeId, accountId: 'alice', windowId: 'detached',
                    } }}>
                        <DetachedWindowTitle />
                    </WorkspaceNavigationProvider>
                    {detail ? <DestinationInstanceHost tabId={detail.id} ref={detail.target} pathname={route.pathname}
                        focused={detailActive} visible={detailActive} navigation={owner.navigationForTab(detail.id)}><SessionInfoRoute /></DestinationInstanceHost> : null}
                </geometryModule.WorkspaceBarGeometryContext.Provider>;
            }}</WorkspaceProvider>
        </AppPaneProvider></KeyboardShortcutProvider></InjectedAuthProvider>;
        const renderOptions: RenderWithAppProvidersOptions = {
            createNodeMock: element => element.props.testID === 'workspace-title-bar'
                ? { measureInWindow: (callback: (x: number, y: number, width: number, height: number) => void) => callback(0, 0, 1440, 800) } : null,
        };
        const screen = await renderScreen(element(), renderOptions);
        const execute = createFrontDoorActionExecute();
        const action = async (actionId: Parameters<typeof execute>[0], input: unknown) => {
            let result!: Awaited<ReturnType<typeof execute>>;
            await act(async () => { result = await execute(actionId, input, { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' }, serverId: homeId, expectedAccountId: 'alice' }); });
            expect(result.ok).toBe(true);
            if (!result.ok) throw new Error(result.errorCode);
            return result.result;
        };
        const group = () => navigation.state.groups[navigation.state.focusedGroupId]!;
        const open = async (href: string) => {
            await action('workspace.tabs.open', { href, mode: 'newTab' });
            return group().activeTabId;
        };
        const settle = async (assertion: () => void) => {
            await vi.waitFor(async () => { await act(async () => {}); assertion(); });
        };
        const choose = async (tabId: string, command: string) => {
            const tab = screen.findAllByTestId(`workspace-tab-${tabId}`).find(node => typeof node.props.onLongPress === 'function');
            await act(async () => { invokeTestInstanceHandler(tab, 'onLongPress', {}); });
            await screen.pressByTestIdAsync(command);
        };
        try {
            expect(navigation.active).toBe(true);
            expect(screen.findHostByTestId('session-info-screen')).not.toBeNull();
            const sessionTab = group().activeTabId;
            const label = () => screen.findByTestId(`workspace-tab-${sessionTab}`)?.findAll((node: { type: unknown; props: Record<string, unknown> }) => typeof node.type === 'string' && typeof node.props.children === 'string')
                .map(node => node.props.children);
            expect(label()).toContain('Fix workspace tabs');
            await act(async () => { storage.getState().applySessions([named('Workspace tabs renamed')]); });
            expect(label()).toContain('Workspace tabs renamed');
            expect(label()).not.toContain('Fix workspace tabs');
            await act(async () => {
                storage.getState().applySettingsLocal({ sessionListHiddenTagIdsWhileRecording: { [homeId]: ['private'] } });
                storage.getState().setSessionTagAssignmentsOptimistic(homeId, 'named', ['private']);
                setScreenSharingPrivacyActive(true);
            });
            expect(screen.findByTestId(`workspace-tab-${sessionTab}`)).toBeNull();
            expect(navigation.state.tabs[sessionTab]).toBeDefined();
            expect(group().activeTabId).toBe(sessionTab);
            expect(screen.findHostByTestId('session-info-screen')).not.toBeNull();
            expect(document.title).toBe('session.untitled');
            await act(async () => { setScreenSharingPrivacyActive(false); });
            expect(label()).toContain('Workspace tabs renamed');
            expect(document.title).toBe('Workspace tabs renamed');
            const detached = createSessionFixture({ id: 'detached', serverId: homeId });
            await act(async () => { storage.getState().applySessions([{ ...detached,
                metadata: { ...detached.metadata!, summary: { text: 'Detached Session', updatedAt: 1 } },
            }]); });
            const elsewhere = await open(`/session/detached?serverId=${homeId}`);
            await act(async () => {
                navigation.dispatch({ type: 'setPresentation', tabId: elsewhere, presentation: { windowId: 'detached' } });
            });
            expect(group().activeTabId).toBe(elsewhere);
            expect(screen.findByTestId(`workspace-tab-${elsewhere}`)).toBeNull();
            expect.soft(document.title).toBe('Workspace tabs renamed');
            expect(screen.root.findByType('DetachedWindowTitle').props.title).toBe('Detached Session');
            await act(async () => {
                navigation.dispatch({ type: 'setPresentation', tabId: elsewhere, presentation: null });
            });
            await action('workspace.tabs.close', { tabId: elsewhere });
            await action('workspace.tabs.pin', { tabId: sessionTab, pinned: true });
            const middle = await open(`/session/middle?serverId=${homeId}`);
            const right = await open(`/session/right?serverId=${homeId}`);
            await action('workspace.tabs.close_right', { tabId: middle });
            expect(navigation.state.tabs[right]).toBeUndefined();
            expect(navigation.state.tabs[middle]).toBeDefined();
            const menuRight = await open(`/session/menu-right?serverId=${homeId}`);
            await choose(middle, 'workspace-tab-menu-close-right');
            await settle(() => { expect(navigation.state.tabs[menuRight]).toBeUndefined(); });
            await action('workspace.tabs.close_all', {});
            expect(group().tabIds).toEqual([sessionTab]);
            await open(`/session/menu-all?serverId=${homeId}`);
            await screen.pressByTestIdAsync('workspace-overflow-group_1');
            await settle(() => { expect(screen.findByTestId('workspace-overflow-close-all')).not.toBeNull(); });
            await screen.pressByTestIdAsync('workspace-overflow-close-all');
            await settle(() => { expect(group().tabIds).toEqual([sessionTab]); });
            await open(`/session/keyboard-all?serverId=${homeId}`);
            const closeAllKey = new KeyboardEvent('keydown', { key: 'w', code: 'KeyW', ctrlKey: true, altKey: true, shiftKey: true, bubbles: true, cancelable: true });
            await act(async () => {
                window.dispatchEvent(closeAllKey);
            });
            expect(closeAllKey.defaultPrevented).toBe(true);
            await settle(() => { expect(group().tabIds).toEqual([sessionTab]); });
            await action('workspace.tabs.close', { tabId: sessionTab });
            expect(navigation.state.tabs[sessionTab]).toBeUndefined();
            const closed = WorkspaceClosedTabsListOutputSchema.parse(await action('workspace.tabs.closed.list', {}));
            expect(closed.tabs.find(tab => tab.id === sessionTab)?.title).toBe('Workspace tabs renamed');
            await screen.pressByTestIdAsync('workspace-overflow-group_1');
            const closedRowId = `workspace-reopen-tab-${toTestIdSafeValue(sessionTab)}`;
            await settle(() => { expect(screen.findByTestId(closedRowId)).not.toBeNull(); });
            await act(async () => { setScreenSharingPrivacyActive(true); });
            expect(screen.findByTestId(closedRowId)).toBeNull();
            expect(navigation.state.recentlyClosed.some(entry => entry.tab.id === sessionTab)).toBe(true);
            await act(async () => { setScreenSharingPrivacyActive(false); });
            expect(screen.findByTestId(closedRowId)).not.toBeNull();
            await screen.pressByTestIdAsync('workspace-overflow-group_1');
            await action('workspace.tabs.reopen', { tabId: sessionTab });
            await action('workspace.tabs.pin', { tabId: sessionTab, pinned: false });
            expect(label()).toContain('Workspace tabs renamed');
            // The same front door loses workspace Actions when the production mount retires.
            await screen.unmount();
            expect(await execute('workspace.tabs.close_all', {}, { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' }, serverId: homeId, expectedAccountId: 'alice' }))
                .toMatchObject({ ok: false, errorCode: 'unsupported_action' });
        } finally {
            setScreenSharingPrivacyActive(false);
            await screen.unmount();
            storage.setState(initial, true);
        }
    });
});
