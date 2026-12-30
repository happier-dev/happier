import type { AppPaneContextValue } from '../panes/AppPaneContext';
import { setActiveUnsavedChangesGuard, clearActiveUnsavedChangesGuard, type ActiveUnsavedChangesGuard } from '@/utils/navigation/runGuardedNavigation';
import { AppPaneProvider, useAppPaneContext } from '../panes/AppPaneProvider';
import { invokeWorkspaceAction } from './workspaceActionRuntime';
import { useUnsavedChangesBeforeRemoveGuard } from '@/utils/navigation/useUnsavedChangesBeforeRemoveGuard';
import type { WorkspaceNavigationContextValue } from './WorkspaceNavigationContext';
import { createPluginUiResourceProjection } from '@/dev/testkit/fixtures/pluginUiResourceProjection';
import { createPluginSurfaceDestinationNavigationBinding, PluginSurfaceDestinationNavigationBindingProvider } from '@/components/plugins/surfaces/pluginSurfaceDestinationNavigation';
import { selectPluginDestinationSurfacePlacements } from '@/sync/domains/plugins/ui/surfacePlacementSelectors';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { requestOpenResource } from '@/utils/url/openResource';
/** @vitest-environment jsdom */
import * as React from 'react';
import 'fake-indexeddb/auto';
import { ScrollView, View, type LayoutChangeEvent, type NativeScrollEvent, type NativeSyntheticEvent } from 'react-native';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { createMachineFixture, renderScreen, standardCleanup } from '@/dev/testkit';
import { storage } from '@/sync/domains/state/storageStore';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { createWorkflowRunSummaryFixture } from '@/dev/testkit/fixtures/workflowRunFixtures';
import { installWorkflowActionHttpBoundary } from '@/dev/testkit/fixtures/workflowActionHttpBoundary';
import { configureConnectedServerSocketBoundary, installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { installWebLockManagerMock } from '@/auth/storage/tokenStorage.web.testHelpers';
import { InjectedAuthProvider } from '@/auth/context/AuthContext';
import { UniversalSearchRuntimeProvider } from '@/components/appShell/search/UniversalSearchRuntimeContext';
import { WorkspaceProvider } from './WorkspaceProvider';
import { AppRailSurface } from '@/components/navigation/shell/appRail/AppRail';
import { buildAppRailEntries } from '@/components/navigation/shell/appRail/appRailModel';
import { hrefForDestinationRef, resolveCompactAppDestinations, useActivateAppDestination } from '../destinations/compactAppDestinationCatalog';
import { openInWorkspace } from './useWorkspaceOpenActions';
import { SidebarMachinesPopoverContent } from '@/components/navigation/shell/sidebarFooter/SidebarMachinesPopoverContent';
import { WorkflowsColumn } from '@/components/workflows/column/WorkflowsColumn';
import { WorkflowRunsHome } from '@/components/workflows/library/WorkflowRunsHome';
import { WorkflowsDestinationIndex } from '@/components/workflows/library/WorkflowsDestinationIndex';
import { SettingsSessionsBehaviorSection } from '@/components/settings/SettingsSessionsBehaviorSection';
import { useRouter } from './destinationRoute';
import { DestinationInstanceHost } from './DestinationInstanceHost';

// Only transport and platform boundaries are replaced; the rail, list rows,
// destination routers, workspace provider and tab-open owner execute unchanged.
vi.mock('socket.io-client', async importOriginal =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
installDisconnectedServerSocketBoundary(configureConnectedServerSocketBoundary);
vi.mock('@/sync/domains/state/browserRecordStorage', async () =>
    (await import('@/dev/testkit/mocks/browserRecordStorage')).createBrowserRecordStorageModuleMock());
const routerPush = vi.hoisted(() => vi.fn());
vi.mock('expo-router', async () =>
    (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({ pathname: '/workflows', params: {}, router: { push: routerPush } }).module);
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock());
vi.mock('@legendapp/list/react-native', async importOriginal =>
    (await import('@/dev/testkit/mocks/legendList')).createCapturingLegendListMock({ original: await importOriginal<Record<string, unknown>>() }).module);

const searchRuntime = { open: () => {}, buildCommands: () => [] };
function TestAuth({ children }: React.PropsWithChildren) {
    return <InjectedAuthProvider credentials={boundary?.credentials ?? null}><UniversalSearchRuntimeProvider value={searchRuntime}>{children}</UniversalSearchRuntimeProvider></InjectedAuthProvider>;
}
let baseline = storage.getState();
let boundary: Awaited<ReturnType<typeof installWorkflowActionHttpBoundary>> | undefined;
let singleton: Awaited<ReturnType<typeof loadSyncSingletonForTests>> | undefined;
let webLocks: ReturnType<typeof installWebLockManagerMock> | undefined;
beforeEach(async () => {
    baseline = storage.getState();
    webLocks = installWebLockManagerMock();
    singleton = await loadSyncSingletonForTests();
    const { upsertAndActivateServer } = await import('@/sync/domains/server/serverRuntime');
    await upsertAndActivateServer({ serverUrl: 'http://workspace-open.test', scope: 'tab' });
    const waiting = createWorkflowRunSummaryFixture({ id: 'run-waiting', state: 'running', ownerAccountId: 'account-a', startedBy: 'user', attentionRequired: true, invocationAttentionRequired: true });
    boundary = await installWorkflowActionHttpBoundary({ accountId: () => 'account-a', fixtureResponse: async actionId => {
        if (actionId === 'workflow.definition.list') return { ok: true, result: { definitions: [] } };
        if (actionId === 'workflow.trigger.list') return { ok: true, result: { sets: [] } };
        if (actionId === 'workflow.run.list') return { ok: true, result: { runs: [waiting], metadataByRunId: { [waiting.id]: { kind: 'available', value: { title: 'Prepare the release' } } } } };
        return { ok: false, error: 'unexpected', errorCode: 'unexpected' };
    } });
    const { restoreConnectionToActiveServer } = await import('@/sync/runtime/orchestration/connectionManager');
    await restoreConnectionToActiveServer(boundary.credentials);
    const { sync } = await import('@/sync/sync');
    expect(await sync.awaitBootstrapForegroundAcquisition()).toBe(true);
    await sync.resumeSync('server-reachable');
    const { settingsDefaults } = await import('@/sync/domains/settings/settings');
    storage.setState({ settingsScope: storage.getState().profileScope, settingsVersion: 1,
        settings: { ...settingsDefaults, experiments: true, featureToggles: { automations: true }, sessionListLayoutV1: 'projects' },
        sessionListIndexByServerId: { [boundary.serverId]: null }, sessionListRowsByServerId: {},
        workflowRunListWindows: {}, workflowRunsById: {} });
    boundary.prime();
});
afterEach(async () => {
    standardCleanup();
    const { resetWorkflowLibraryReadsForTests } = await import('@/components/workflows/library/workflowLibraryReads');
    resetWorkflowLibraryReadsForTests();
    await boundary?.dispose(); boundary = undefined;
    singleton?.dispose(); singleton = undefined;
    routerPush.mockReset(); storage.setState(baseline);
    webLocks?.restore(); webLocks = undefined;
});

describe('workspace open-in-place through real entries', () => {
    it.each([
        ['Provider', '/settings/providers/new?contributionKey=demo%2Fa', '/settings/providers/new?contributionKey=demo%2Fb'],
        ['Models', '/settings/providers/a/models', '/settings/providers/b/models'],
    ] as const)('protects the retained %s draft when an Action replaces its background tab', async (_editor, hrefA, hrefB) => {
        const catalog = resolveCompactAppDestinations({ pages: [], builtins: { externalSessions: false, inbox: false, workflows: true, friends: false } });
        let decision: 'keepEditing' | 'discard' = 'keepEditing';
        function Draft() {
            const [selection, select] = React.useState<string | null>(null);
            const [endpoint, setEndpoint] = React.useState('');
            const isDirtyRef = React.useRef(false);
            useUnsavedChangesBeforeRemoveGuard({
                isDirty: isDirtyRef.current, isDirtyRef, onContinue: () => {},
                requestDecision: async () => decision,
                onDiscard: () => { select(null); setEndpoint(''); },
                tag: 'background-draft',
            });
            return React.createElement('AddressedDraft', { selection, endpoint, fill: () => {
                isDirtyRef.current = true;
                select('selection for A');
                setEndpoint('https://draft-a.example/v1');
            } });
        }
        let editorTabId: string | undefined;
        function mountEditor(navigation: WorkspaceNavigationContextValue) {
            const group = navigation.state.groups[navigation.state.focusedGroupId];
            const tab = editorTabId ? navigation.state.tabs[editorTabId] : undefined;
            const href = tab ? hrefForDestinationRef(catalog, tab.target) : null;
            return <>
                {React.createElement('NavigationJourney', { navigation })}
                {tab && href && <DestinationInstanceHost tabId={tab.id} ref={tab.target} pathname={href.split('?')[0]!}
                    focused={group.activeTabId === tab.id} visible={group.activeTabId === tab.id}>
                    <Draft />
                </DestinationInstanceHost>}
            </>;
        }
        const screen = await renderScreen(<WorkspaceProvider enabled catalog={catalog}>{mountEditor}</WorkspaceProvider>, { wrapper: TestAuth });
        onTestFinished(() => screen.unmount());
        const navigation = () => screen.root.findByType('NavigationJourney').props.navigation as WorkspaceNavigationContextValue;
        const activeTab = () => navigation().state.groups[navigation().state.focusedGroupId].activeTabId;
        const draft = () => screen.root.findByType('AddressedDraft').props;
        const open = (href: string, mode: 'newTab' | 'preview', tabId?: string) =>
            invokeWorkspaceAction({ actionId: 'workspace.tabs.open', input: { href, mode, ...(tabId ? { tabId } : {}) } });

        await act(async () => { expect(await open(hrefA, 'newTab')).toEqual({ ok: true }); });
        editorTabId = activeTab();
        await screen.update(<WorkspaceProvider enabled catalog={catalog}>{mountEditor}</WorkspaceProvider>);
        await act(async () => { draft().fill(); });
        const targetA = navigation().state.tabs[editorTabId].target;
        await act(async () => { expect(await open('/machines', 'newTab')).toMatchObject({ ok: true }); });
        const otherTabId = activeTab();
        expect(otherTabId).not.toBe(editorTabId);

        await act(async () => {
            expect(await open(hrefB, 'preview', editorTabId)).toMatchObject({ ok: false, errorCode: 'workspace_navigation_cancelled' });
        });
        expect(activeTab()).toBe(otherTabId);
        expect(navigation().state.tabs[editorTabId].target).toEqual(targetA);
        expect(draft()).toMatchObject({ selection: 'selection for A', endpoint: 'https://draft-a.example/v1' });

        await act(async () => { navigation().navigationForTab(editorTabId!).replace(hrefB); });
        expect(navigation().state.tabs[editorTabId].target).toEqual(targetA);
        expect(draft()).toMatchObject({ selection: 'selection for A', endpoint: 'https://draft-a.example/v1' });

        decision = 'discard';
        await act(async () => { expect(await open(hrefB, 'preview', editorTabId)).toMatchObject({ ok: true }); });
        expect(activeTab()).toBe(editorTabId);
        expect(hrefForDestinationRef(catalog, navigation().state.tabs[editorTabId].target)).toBe(hrefB);
        expect(draft()).toMatchObject({ selection: null, endpoint: '' });
    });

    it('asks once before an Expo fallback and stays put when Save fails', async () => {
        const catalog = resolveCompactAppDestinations({ pages: [], builtins: { externalSessions: false, inbox: false, workflows: true, friends: false } });
        const href = '/new/pick/profile-edit';
        function FallbackEntry() {
            const router = useRouter();
            return React.createElement('FallbackEntry', { onPress: () => router.push(href) });
        }
        const screen = await renderScreen(<WorkspaceProvider enabled catalog={catalog}><FallbackEntry /></WorkspaceProvider>, { wrapper: TestAuth });
        onTestFinished(() => screen.unmount());
        onTestFinished(clearActiveUnsavedChangesGuard);
        const dirty = { current: true };
        const requestDecision = vi.fn<() => Promise<'save' | 'discard'>>()
            .mockResolvedValueOnce('save').mockResolvedValueOnce('discard');
        setActiveUnsavedChangesGuard({ isDirtyRef: dirty, requestDecision, onSave: async () => false, tag: 'expo-fallback' });

        const open = () => act(async () => { screen.root.findByType('FallbackEntry').props.onPress(); });
        await open();
        expect(requestDecision).toHaveBeenCalledOnce();
        expect(routerPush).not.toHaveBeenCalled();
        expect(dirty.current).toBe(true);

        await open();
        expect(requestDecision).toHaveBeenCalledTimes(2);
        expect(routerPush).toHaveBeenCalledExactlyOnceWith(href, undefined);
        expect(dirty.current).toBe(false);
    });

    it.each(['/workflows', '/workflows/runs'] as const)('returns to the Runs page and its previous viewport from %s', async initialPath => {
        const catalog = resolveCompactAppDestinations({ pages: [], builtins: { externalSessions: false, inbox: false, workflows: true, friends: false } });
        const scrollTo = vi.fn();
        const screen = await renderScreen(<WorkspaceProvider enabled catalog={catalog}>{navigation => {
            const tab = navigation.state.tabs[navigation.state.groups[navigation.state.focusedGroupId].activeTabId];
            const pathname = hrefForDestinationRef(catalog, tab.target) ?? '/';
            const router = navigation.navigationForTab(tab.id);
            return <>
                {React.createElement('NavigationJourney', { navigation })}
                <DestinationInstanceHost tabId={tab.id} ref={tab.target} pathname={pathname} focused visible navigation={router}>
                    {tab.target.kind === 'workflows'
                        ? <WorkflowsDestinationIndex view={pathname === '/workflows/runs' ? 'runs' : undefined} />
                        : <View testID="other-destination" />}
                </DestinationInstanceHost>
            </>;
        }}</WorkspaceProvider>, { wrapper: TestAuth, createNodeMock: element => element.props.onScroll ? { scrollTo } : null });
        onTestFinished(() => screen.unmount());
        const navigation = (): import('./WorkspaceNavigationContext').WorkspaceNavigationContextValue =>
            screen.root.findByType('NavigationJourney').props.navigation;
        const active = () => navigation().state.tabs[navigation().state.groups[navigation().state.focusedGroupId].activeTabId];
        await vi.waitFor(() => expect(navigation().active).toBe(true));
        await act(async () => { navigation().openHref(initialPath); });
        if (initialPath === '/workflows') await screen.pressByTestIdAsync('workflows-column:view:runs');
        await vi.waitFor(() => expect(screen.findByTestId('workflow-runs:row:run-waiting')).not.toBeNull());
        const scroller = () => screen.findAllByType(ScrollView).find(node => node.findAllByProps({ testID: 'workflow-runs:collection' }).length > 0)!;
        await act(async () => {
            scroller().props.onLayout({ nativeEvent: { layout: { height: 100 } } } as LayoutChangeEvent);
            scroller().props.onScroll({ nativeEvent: { contentOffset: { y: 120 }, layoutMeasurement: { height: 100 }, contentSize: { height: 300 } } } as NativeSyntheticEvent<NativeScrollEvent>);
        });
        await screen.pressByTestIdAsync('workflow-runs:row:run-waiting');
        expect(active().target.kind).toBe('workflowRun');
        await act(async () => { navigation().navigationForTab(active().id).back(); });
        expect(hrefForDestinationRef(catalog, active().target)).toBe('/workflows/runs');
        await vi.waitFor(() => expect(screen.findByTestId('workflow-runs:row:run-waiting')).not.toBeNull());
        await act(async () => {
            scroller().props.onLayout({ nativeEvent: { layout: { height: 100 } } } as LayoutChangeEvent);
            scroller().props.onContentSizeChange(400, 300);
        });
        expect(scrollTo).toHaveBeenLastCalledWith({ y: 120, animated: false });
    });

    it('agent resource open uses the focused Session binding and releases it before app fallback', async () => {
        const lifetime = captureActiveServerAccountScopeLifetime()!;
        const opened: string[] = [];
        const makeNavigation = (targetKind: 'session' | 'app') => {
            const catalog = createPluginUiResourceProjection(true, targetKind);
            // Daemon projection boundary: a resource launch carries its producer's materialization.
            const projection = { ...catalog, surfacePlacementsById: Object.fromEntries(
                Object.entries(catalog.surfacePlacementsById).map(([id, entry]) => [id, { ...entry,
                    executionOrigin: { serverIdentityId: 'srv_resource', materializationRef: {
                        pluginId: entry.pluginId, machineId: 'machine', materializationId: 'forge-occurrence',
                    } },
                }])) };
            const binding = createPluginSurfaceDestinationNavigationBinding({ targetKind, projection,
                placements: selectPluginDestinationSurfacePlacements(projection), accountLifetime: lifetime,
                scopedLaunchFacts: { serverId: lifetime.scope.serverId, machineId: 'machine', interactionEnabled: true } });
            binding.registerOwner({ container: targetKind === 'session' ? 'detailsTab' : 'appPage',
                handler: () => { opened.push(targetKind); return { ok: true }; } });
            return binding;
        };
        const appNavigation = makeNavigation('app');
        const sessionNavigation = makeNavigation('session');
        let pane: AppPaneContextValue | undefined;
        function FocusedSession() {
            const current = useAppPaneContext();
            pane = current;
            React.useEffect(() => current.registerDriver({ scopeId: 'focused-resource-session',
                get resourceNavigation() { return sessionNavigation; } }), [current.registerDriver]);
            React.useEffect(() => {
                current.dispatch({ type: 'activateScope', scopeId: 'focused-resource-session' });
                return () => current.dispatch({ type: 'releaseScope', scopeId: 'focused-resource-session' });
            }, [current.dispatch]);
            return null;
        }
        storage.setState({ settings: { ...storage.getState().settings, scmResourceOpenLocation: 'happier' } });
        const catalog = resolveCompactAppDestinations({ pages: [], builtins: { externalSessions: false, inbox: false, workflows: true, friends: false } });
        const screen = await renderScreen(<AppPaneProvider><PluginSurfaceDestinationNavigationBindingProvider binding={appNavigation}>
            <WorkspaceProvider enabled catalog={catalog}><FocusedSession /></WorkspaceProvider>
        </PluginSurfaceDestinationNavigationBindingProvider></AppPaneProvider>, { wrapper: TestAuth });
        const resource = { kind: 'pullRequest' as const, url: 'https://forge.example/acme/repo/pull/42' };
        expect(await requestOpenResource(resource, { navigation: sessionNavigation })).toBe(true);
        expect(opened).toEqual(['session']); opened.length = 0;
        const dirty = { current: true };
        const requestDecision = vi.fn(async () => 'keepEditing' as const);
        setActiveUnsavedChangesGuard({ isDirtyRef: dirty, tag: 'file-editor', requestDecision });
        onTestFinished(() => clearActiveUnsavedChangesGuard());
        expect(await invokeWorkspaceAction({ actionId: 'workspace.tabs.open', input: { resource } })).toEqual({ ok: true });
        expect(opened).toEqual(['session']); opened.length = 0;
        expect(requestDecision).not.toHaveBeenCalled();
        expect(dirty.current).toBe(true);
        clearActiveUnsavedChangesGuard();
        await act(async () => pane!.dispatch({ type: 'releaseScope', scopeId: 'focused-resource-session' }));
        expect(await invokeWorkspaceAction({ actionId: 'workspace.tabs.open', input: { resource } })).toEqual({ ok: true });
        expect(opened).toEqual(['app']);
        await screen.unmount();
    });

    it('selects Workflows explicitly from the run settings control (FIN-COMPOSE F17)', async () => {
        const catalog = resolveCompactAppDestinations({ pages: [], builtins: { externalSessions: false, inbox: false, workflows: true, friends: false } });
        function SettingsJourney({ navigation }: Readonly<{ navigation: import('./WorkspaceNavigationContext').WorkspaceNavigationContextValue }>) {
            const router = useRouter();
            return <>
                {React.createElement('NavigationJourney', { navigation })}
                <SettingsSessionsBehaviorSection automationsNeedLocalEnablement={false} showAutomations router={router} />
            </>;
        }
        const screen = await renderScreen(<WorkspaceProvider enabled catalog={catalog}>{navigation => <SettingsJourney navigation={navigation} />}</WorkspaceProvider>, { wrapper: TestAuth });
        const navigation = () => screen.root.findByType('NavigationJourney').props.navigation as import('./WorkspaceNavigationContext').WorkspaceNavigationContextValue;
        await act(async () => { navigation().openHref('/settings/session', { section: true }); });
        await screen.pressByTestIdAsync('settings-workflow-run-settings');
        const { resolveCurrentAppDestination } = await import('../destinations/compactAppDestinationCatalog');
        expect(resolveCurrentAppDestination(catalog, navigation().sectionPathname ?? '/')?.column).toBe('workflows');
        const state = navigation().state;
        expect(hrefForDestinationRef(catalog, state.tabs[state.groups[state.focusedGroupId].activeTabId].target)).toBe('/workflows/settings');
    });

    it('selects the open Machines tab through the rail popover without discarding a draft', async () => {
        const scope = storage.getState().profileScope!;
        const machines = ['builder', 'helper'].map(id => createMachineFixture({ id, active: true, activeAt: Date.now(),
            metadata: { ...createMachineFixture({ id }).metadata!, host: id, displayName: id } }));
        const catalog = resolveCompactAppDestinations({ pages: [], builtins: { externalSessions: false, inbox: false, workflows: true, friends: false } });
        const screen = await renderScreen(<WorkspaceProvider enabled catalog={catalog}>{navigation => <>
            {React.createElement('NavigationJourney', { navigation })}
            <SidebarMachinesPopoverContent close={() => {}} maxHeight={600} />
        </>}</WorkspaceProvider>, { wrapper: TestAuth });
        // Mounting the signed-in shell clears the lists it hasn't read from this Home yet.
        await act(async () => {
            storage.setState({ machines: Object.fromEntries(machines.map(machine => [machine.id, machine])),
                machineListByServerId: { [scope.serverId]: machines }, machineListStatusByServerId: { [scope.serverId]: 'idle' } });
        });
        await vi.waitFor(() => expect(screen.findByTestId('sidebar-machines-all')).not.toBeNull());
        const navigation = () => screen.root.findByType('NavigationJourney').props.navigation as import('./WorkspaceNavigationContext').WorkspaceNavigationContextValue;
        const group = () => navigation().state.groups[navigation().state.focusedGroupId];
        const draftTab = group().activeTabId;
        const draftTarget = navigation().state.tabs[draftTab].target;
        await act(async () => { openInWorkspace(navigation(), '/machines', 'newTab'); });
        const machinesTab = group().activeTabId;
        expect(machinesTab).not.toBe(draftTab);
        await act(async () => { navigation().activateTab(group().id, draftTab); });

        const draft = { current: 'Edits in the first tab' };
        const dirty = { current: true };
        const requestDecision = vi.fn<ActiveUnsavedChangesGuard['requestDecision']>(async () => 'discard');
        setActiveUnsavedChangesGuard({ tabId: draftTab, isDirtyRef: dirty, requestDecision,
            onSave: async () => false, onDiscard: () => { draft.current = ''; }, tag: 'machines-rail-draft' });
        onTestFinished(clearActiveUnsavedChangesGuard);

        await screen.pressByTestIdAsync('sidebar-machines-all');
        expect(requestDecision).not.toHaveBeenCalled();
        const { resolveCurrentAppDestination } = await import('../destinations/compactAppDestinationCatalog');
        expect(resolveCurrentAppDestination(catalog, navigation().sectionPathname ?? '/')?.column).toBe('machines');
        expect(group().activeTabId).toBe(machinesTab);
        expect(navigation().state.tabs[machinesTab].target.kind).toBe('machines');
        expect(routerPush).not.toHaveBeenCalled();

        await act(async () => { navigation().activateTab(group().id, draftTab); });
        expect(group().activeTabId).toBe(draftTab);
        expect(navigation().state.tabs[draftTab].target).toEqual(draftTarget);
        expect(draft.current).toBe('Edits in the first tab');
        expect(dirty.current).toBe(true);

        requestDecision.mockResolvedValueOnce('save');
        await act(async () => { navigation().navigationForTab(draftTab).replace('/settings'); });
        expect(requestDecision).toHaveBeenCalledTimes(1);
        expect(navigation().state.tabs[draftTab].target).toEqual(draftTarget);

        requestDecision.mockResolvedValueOnce('save');
        await act(async () => { navigation().closeTab(group().id, draftTab); });
        expect(requestDecision).toHaveBeenCalledTimes(2);
        expect(navigation().state.tabs[draftTab].target).toEqual(draftTarget);
        expect(draft.current).toBe('Edits in the first tab');
    });

    it.each(['rail', 'row'] as const)('opens a real %s in place, focuses an existing destination, and reserves new tabs for explicit intent', async entry => {
        const catalog = resolveCompactAppDestinations({ pages: [], builtins: { externalSessions: false, inbox: false, workflows: true, friends: false } });
        type Navigation = import('@/components/appShell/workspace/WorkspaceNavigationContext').WorkspaceNavigationContextValue;
        function Journey({ navigation }: Readonly<{ navigation: Navigation }>) {
            const activate = useActivateAppDestination();
            return <>
                {React.createElement('NavigationJourney', { navigation })}
                <AppRailSurface entries={buildAppRailEntries(catalog)} activeId="workflows" onOpen={activate}
                    renderFooter={item => <View testID={item.id} />} />
                {/* The shell's collection column lives outside a destination instance. */}
                <WorkflowsColumn />
                {/* Beside the Runs table the column navigates, so a Run's row is the table's own row. */}
                <WorkflowRunsHome />
            </>;
        }
        const screen = await renderScreen(<WorkspaceProvider enabled catalog={catalog}>{navigation => <Journey navigation={navigation} />}</WorkspaceProvider>, { wrapper: TestAuth });
        const navigation = (): Navigation => screen.root.findByType('NavigationJourney').props.navigation;
        const active = () => navigation().state.tabs[navigation().state.groups[navigation().state.focusedGroupId].activeTabId];
        const initial = active().id;
        await act(async () => navigation().dispatch({ type: 'promoteTab', tabId: initial }));
        const count = Object.keys(navigation().state.tabs).length;
        if (entry === 'rail') {
            await screen.pressByTestIdAsync('app-rail:sessions');
            expect(active().target.kind).toBe('sessions');
            expect(active().id).toBe(initial);
            expect(Object.keys(navigation().state.tabs)).toHaveLength(count);
            await screen.pressByTestIdAsync('app-rail:workflows');
        }
        await screen.pressByTestIdAsync('workflows-column:view:runs');
        await vi.waitFor(() => expect(screen.findByTestId('workflow-runs:row:run-waiting')).not.toBeNull());
        await screen.pressByTestIdAsync('workflow-runs:row:run-waiting');
        expect(active().target).toMatchObject({ kind: 'workflowRun', params: { runId: 'run-waiting' } });
        expect(active().id).toBe(initial);
        expect(Object.keys(navigation().state.tabs)).toHaveLength(count);
        // An explicit second instance must survive portable-tab normalization too.
        await act(async () => { expect(openInWorkspace(navigation(), '/workflows/runs/run-waiting', 'newTab')).toBe(true); });
        const duplicate = active().id;
        expect(duplicate).not.toBe(initial);
        expect(Object.keys(navigation().state.tabs)).toHaveLength(count + 1);
        await act(async () => navigation().closeTab('group:1', duplicate));
        // The same entry's Open in new tab uses this shared gesture/action owner.
        await act(async () => { expect(openInWorkspace(navigation(), '/workflows', 'newTab')).toBe(true); });
        const workflowsTab = active().id;
        expect(workflowsTab).not.toBe(initial);
        expect(Object.keys(navigation().state.tabs)).toHaveLength(count + 1);
        await act(async () => navigation().activateTab('group:1', initial));
        await screen.pressByTestIdAsync('app-rail:workflows');
        expect(active().id).toBe(workflowsTab);
        expect(Object.keys(navigation().state.tabs)).toHaveLength(count + 1);
        expect(routerPush).not.toHaveBeenCalled();
    });
});
