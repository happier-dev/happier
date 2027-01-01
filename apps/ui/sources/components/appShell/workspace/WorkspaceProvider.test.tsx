/** @vitest-environment jsdom */
import * as React from 'react';
import { act } from 'react-test-renderer';
import { createNavigatorFactory, StackRouter, useNavigationBuilder } from 'expo-router/build/react-navigation/core/index';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { ExpoRoot } from 'expo-router/build/ExpoRoot';
import { getMockContext } from 'expo-router/build/testing-library/mock-config';
import { withLayoutContext } from 'expo-router/build/layouts/withLayoutContext';
import { router as installedRouter } from 'expo-router/build/imperative-api';
import { useRootNavigationState } from 'expo-router/build/hooks/useRootNavigationState';
import { useNavigationContainerRef } from 'expo-router/build/hooks/useNavigationContainerRef';
import { createSessionFixture, invokeTestInstanceHandler, renderScreen, standardCleanup } from '@/dev/testkit';
import { createDesktopHostInternals } from '@/dev/testkit/harness/desktopHttpHost';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { WORKSPACE_ACTION_OUTPUT_SCHEMAS } from '@happier-dev/protocol/actions/workspaceActionFamily';
import { normalizePluginUiDestinationBindingV1, PluginUiHostApiRequestEnvelopeV1Schema } from '@happier-dev/protocol/plugins/ui';
import { createPluginPageLocationOwner } from '@/components/plugins/pages/pluginPageLocation';
import { buildTriageEntryRouteSegmentV1, readTriageEntryRouteSegmentV1 } from '@happier-dev/triage-protocol/v1';
import { buildPluginAppPageRoutePath } from '@/components/plugins/pages/pluginPageRoute';
import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { storage } from '@/sync/domains/state/storage';
import { hrefForDestinationRef, readDestinationInstanceTitle, resolveCompactAppDestinations, resolveDestinationRefFromHref, useDestinationInstanceTitleSources, useActivateAppDestination, useCompactAppDestinations, useDestinationInstanceTitles, type CompactAppDestination } from '../destinations/compactAppDestinationCatalog';
import { useHydrateSessionForRoute, useHydrateSession } from '@/hooks/session/useHydrateSessionForRoute';
import { AppPaneProvider, useAppPaneContext } from '../panes/AppPaneProvider';
import { PaneRegionProvider } from '../panes/paneRegionContext';
import { qualifyPaneScopeId } from '../panes/paneScopeIdentity';
import { useOpenAppRightSidebarTab } from '../rightSidebar/appScopeRightSidebarNavigation';
import { PageHeader } from '@/components/ui/layout/PageHeader';
import { ConnectedAccountActionApprovalNotice } from '@/components/settings/connectedServices/ConnectedAccountActionApprovalNotice';
import { t } from '@/text';
import { useDestinationInstanceIdentity } from './destinationInstanceContext';
import { DestinationInstanceHost, useDestinationInstanceKey, useDestinationPageTitle, useDestinationParams, useDestinationRouter } from './DestinationInstanceHost';
import { useOptionalWorkspaceNavigation, useWorkspaceNavigationActive, type WorkspaceNavigationContextValue } from './WorkspaceNavigationContext';
import { WorkspaceProvider } from './WorkspaceProvider';
import { WorkspaceKeyboardShortcuts } from './useWorkspaceKeyboardShortcuts';
import { buildBotTemplateRecipientRoute, readBotTemplateRecipientRoute } from '@/components/sessions/bots/templates/botTemplateRecipientDestination';
import { buildBotTemplateEditorRoute } from '@/components/sessions/bots/templates/botTemplateEditorDestination';
import { useCurrentRouteParams, useCurrentRoutePathname, useCurrentRouteSegments } from './currentRouteLocation';
import { WorkspaceAppShellProvider } from './WorkspaceAppShellProvider';
import { AppWindowWorkspace } from '@/desktop/window/AppWindowWorkspace';
import { DesktopDestinationWindow } from '@/desktop/window/DesktopDestinationWindow';
import { AppWindowRecordContext } from '@/desktop/window/AppWindowRecordContext';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { serverAccountScopeKeySuffix } from '@/sync/domains/scope/serverAccountScope';
import { prepareDesktopAppWindowReturn, registerDesktopAppWindowReturnHandler } from '@/sync/ops/actions/desktopAppWindowActionDispatch';
import { createSessionDraftRepository, getSessionDraftSnapshot, writeExistingSessionDraft, writeNewSessionDraft } from '@/sync/ops/sessionDrafts/sessionDraftRepository';
import { createSessionDraftPersistenceStorage } from '@/sync/ops/sessionDrafts/sessionDraftPersistenceStorage';
import { getSessionDraftAuthoringFieldValues, getSessionDraftDocumentField } from '@/sync/ops/sessionDrafts/sessionDraftDocumentFields';
import { useNewSessionDraftAutoPersist } from '@/components/sessions/new/hooks/useNewSessionDraftAutoPersist';
import { writeNewSessionAuthoringDraftToRepository } from '@/components/sessions/composer/newSessionDraftRepositoryAdapter';
import { TEXT_INPUT_LARGE_TEXT_VALUE_LENGTH_LIMIT } from '@/components/ui/forms/largeTextInputPolicy';
import type { NewSessionDraft } from '@/sync/domains/state/persistence';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { setActiveServer, upsertAndActivateServer } from '@/sync/domains/server/serverRuntime';
import { TokenStorage } from '@/auth/storage/tokenStorage';
import { createAccountTokenForTests } from '@/dev/testkit/fixtures/accountToken';
import { AppShellPluginUiProjectionValueProvider } from '../plugins/AppShellPluginUiProjection';
import { EMPTY_PLUGIN_UI_PROJECTION, type PluginUiSurfacePlacementProjection } from '@/sync/domains/plugins/ui/projection';
import { WorkspaceShell } from './WorkspaceShell';
import { captureMountedWorkspaceAction, invokeWorkspaceAction, openWorkspaceHrefOrElse } from './workspaceActionRuntime';
import { clearActiveUnsavedChangesGuard, setActiveUnsavedChangesGuard, type ActiveUnsavedChangesGuard } from '@/utils/navigation/runGuardedNavigation';
import { useUnsavedChangesBeforeRemoveGuard } from '@/utils/navigation/useUnsavedChangesBeforeRemoveGuard';
import { KeyboardShortcutProvider, useKeyboardCommand, type KeyboardCommandId } from '@/keyboard';
import { createWorkspaceState, reduceWorkspaceState } from './workspaceState';
import { WORKSPACE_VIEW_MINIMUM } from './workspaceSplit';
import { parseWorkspaceLayout, serializeWorkspaceLayout, workspaceLayoutScopeKey } from './workspacePersistence';
import { clearPersistenceStorage, getPersistenceStorage } from '@/sync/domains/state/persistenceStorage';
import { removeServerProfile, setServerProfileIdentityForUrl, upsertServerProfile } from '@/sync/domains/server/serverProfiles';
import { createSessionPaneScopeId } from '@/components/sessions/panes/sessionPaneScopeId';
import { AppShellTitleStrip } from '@/components/navigation/shell/appRail/AppShellTitleStrip';
import { useAppShellLocation } from '@/components/navigation/shell/appRail/useAppShellLocation';
import { useColumnDestinations } from '@/components/appShell/destinations/ColumnDestinationRows';
import { projectWorkspaceSharedTabs, reconcileWorkspaceSyncedTabs } from './workspaceSyncedTabs';
import { registerWorkspaceRouteContext } from './workspaceRouteContext';
import { Redirect, Stack } from './destinationRoute';
import { WorkspaceRouteEntry } from './createWorkspaceRouteEntry';
import { PluginPageLaunchInputScope, usePluginPageDestinationHandler, usePluginPageLaunch } from '@/components/plugins/pages/pluginPageNavigation';
import { readPluginPageSubPath, resolvePluginPages } from '@/components/plugins/pages/pluginPages';
import {
    createPluginSurfaceDestinationNavigationBinding, PluginSurfaceDestinationNavigationBindingProvider,
    usePluginSurfaceDestinationNavigationBinding, useRegisterPluginSurfaceDestinationNavigationOwner,
    type PluginSurfaceDestinationContainerHandler,
} from '@/components/plugins/surfaces/pluginSurfaceDestinationNavigation';
import type { PluginSurfaceOpenHandler } from '@/components/plugins/surfaces/openPluginSurface';
import { readPluginUiAccountExecutableOrigin } from '@/sync/domains/plugins/ui/projectionOrigins';
import { WorkspaceRootStack } from './WorkspaceRootStack';
import { openInWorkspace } from './useWorkspaceOpenActions';
import { applyCloseDetailsTab, applyOpenDetailsTab, createEmptyPaneDetailsState } from '../panes/details/workspace/detailsWorkspaceReducer';
import { WorkspaceGroupTabs } from './titleBar/WorkspaceGroupTabs';
import { usePhoneWorkspaceTabs } from './usePhoneWorkspaceTabs';
import { buildApprovalRequestArtifactHeaderV1 } from '@happier-dev/protocol/approvals/approvalArtifactHeaderV1';
import type { ApprovalRequestV1 } from '@happier-dev/protocol/approvals/approvalRequestV1';
import type { DecryptedArtifact } from '@/sync/domains/artifacts/artifactTypes';
import { createRetainedPresentationSlotsStore, RetainedPresentationSlotBinder, RetainedPresentationSlotsProvider } from '@/components/ui/presentation/retainedPresentationSlots';
import { primeServerFeaturesSnapshot, resetServerFeaturesClientForTests } from '@/sync/api/capabilities/serverFeaturesClient';
import { FeaturesResponseSchema } from '@happier-dev/protocol/features/payload/featuresResponseSchema';

const boundary = vi.hoisted(() => ({ layouts: {} as Record<string, unknown>, mirrors: [] as string[], scope: { serverId: 'home-a', accountId: 'alice' }, dataReady: true,
    platform: 'ios', tablet: false, width: 800, pathname: '/session/A1', params: { id: 'A1', serverId: 'home-a' } as Record<string, string | string[]>,
    segments: null as string[] | null, renderScene: null as (() => React.ReactNode) | null }));
const nativeWindow = { handlers: new Map<string, (event: { payload: unknown }) => void>() };
// Keep Sync and record readers real; this layout suite has no connected Home transport.
vi.mock('socket.io-client', async importOriginal =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal),
);
// This navigation journey never renders Markdown; the vendor/native SDK remains a boundary.
vi.mock('react-native-enriched-markdown/lib/module/web/streamingReveal.js', () => ({
    splitStreamingRevealTextParts: () => { throw new Error('Unexpected vendor Markdown reveal in workspace navigation test'); },
}));
vi.mock('expo-router/build/fork/getPathFromState', async () => {
    const { loadInstalledExpoPathSerializer } = await import('@/dev/testkit/runtime/installedExpoPathSerializer');
    return loadInstalledExpoPathSerializer();
});
// This harness has no recipient-envelope HTTP/process authority; reaching that API is a setup bug.
vi.mock('@/sync/api/session/sessionDataKeyEnvelopesApi', () => {
    const unavailable = () => { throw new Error('Unexpected recipient-envelope API in workspace navigation test'); };
    return { createSessionDataKeyEnvelopeClient: unavailable, readSessionDataKeyEnvelopeCollectionPage: unavailable,
        prepareSessionDataKeyEnvelopesForScope: unavailable, prepareSessionDataKeyEnvelopesDetached: unavailable };
});
// Authentication is a boundary of this no-network layout harness.
vi.mock('@/auth/context/AuthContext', () => ({ useOptionalAuth: () => null, useAuth: () => ({ isAuthenticated: true }) }));
// Native has no browser History; Expo is the genuine platform URL boundary here.
vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock({
        Platform: { get OS() { return boundary.platform; }, get isPad() { return boundary.tablet; }, select: (values: Record<string, unknown>) => values[boundary.platform] ?? values.default },
        useWindowDimensions: () => ({ width: boundary.width, height: 600, scale: 2, fontScale: 1 }),
    });
});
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
    const module = createExpoRouterMock({ pathname: () => boundary.pathname, params: () => boundary.params,
        segments: () => boundary.segments ?? boundary.pathname.split('/').filter(Boolean),
        router: { replace: (href: unknown) => { boundary.mirrors.push(String(href)); }, push: (href: unknown) => { boundary.mirrors.push(String(href)); } } }).module;
    // Expo is the navigator boundary. Observe whether its admitted options mount a modal scene;
    // workspace admission, hydration, route entries and destination resolution remain real.
    return { ...module, Stack: Object.assign((props: React.ComponentProps<typeof module.Stack>) => {
        if (!boundary.renderScene) return React.createElement(module.Stack, props);
        const declaration = React.Children.toArray(props.children).find(child =>
            React.isValidElement<{ name?: string }>(child) && child.props.name === boundary.pathname.slice(1));
        if (!React.isValidElement<{ options?: unknown }>(declaration)) throw new Error('Missing route declaration');
        const options = typeof declaration.props.options === 'function'
            ? declaration.props.options({ route: { name: boundary.pathname.slice(1), params: boundary.params }, navigation: {} })
            : declaration.props.options;
        const presentation = (options as { presentation?: string } | undefined)?.presentation;
        const scene = boundary.renderScene();
        return presentation && presentation !== 'card' ? React.createElement('RouteModalShell', { presentation }, scene) : scene;
    }, { Screen: module.Stack.Screen }) };
});
vi.mock('expo-router/build/react-navigation/native/index', async () => {
    const { createReactNavigationNativeMock } = await import('@/dev/testkit/mocks/reactNavigation');
    const native = await vi.importActual<typeof import('expo-router/build/react-navigation/native/index')>('expo-router/build/react-navigation/native/index');
    return { ...native, ...createReactNavigationNativeMock() };
});
installDisconnectedServerSocketBoundary();
await loadSyncSingletonForTests();
const initialStorageState = storage.getState();
const { workspaceLayoutsState } = await import('@/sync/domains/state/filePaneUiState');
// Test inputs use the same store snapshots and selectors as the mounted workspace.
Object.defineProperties(boundary, {
    layouts: {
        get: () => workspaceLayoutsState.readAll(),
        set: (layouts: Record<string, unknown>) => {
            for (const key of Object.keys(workspaceLayoutsState.readAll())) workspaceLayoutsState.remove(key);
            for (const [key, layout] of Object.entries(layouts)) workspaceLayoutsState.set(key, layout);
        },
    },
    scope: {
        get: () => storage.getState().profileScope,
        set: (scope: typeof boundary.scope) => storage.setState({ profileScope: scope }),
    },
    dataReady: {
        get: () => storage.getState().isDataReady,
        set: (isDataReady: boolean) => storage.setState({ isDataReady }),
    },
});

function HostedProbe() {
    const params = useDestinationParams<{ id?: string; serverId?: string }>();
    const router = useDestinationRouter();
    return React.createElement('HostedIdentity', { params, next: () => router.push('/session/A2?serverId=home-a') });
}

function WorkspaceRecordProbe() {
    const navigation = useOptionalWorkspaceNavigation();
    return React.createElement('WorkspaceOwner', { navigation });
}

function RailActivationProbe() {
    const activate = useActivateAppDestination();
    return React.createElement('RailActivation', { activate });
}

function CapabilityArrivalProbe({ passwordHref }: Readonly<{ passwordHref?: Parameters<ReturnType<typeof useDestinationRouter>['replaceAdmitted']>[0] }>) {
    const router = useDestinationRouter();
    return React.createElement('CapabilityArrival', {
        open: () => passwordHref ? router.replaceAdmitted(passwordHref) : router.replace('/settings/teams/home-a/team-1'),
    });
}

function NavigationProbe(props: Readonly<{ navigation: WorkspaceNavigationContextValue }>) {
    const state = props.navigation.state;
    const group = state.groups[state.focusedGroupId];
    const tab = state.tabs[group.activeTabId];
    return <>
        {React.createElement('WorkspaceOwner', { navigation: props.navigation })}
        <DestinationInstanceHost tabId={tab.id} ref={tab.target} pathname={`/session/${tab.target.params.id}`}
            focused visible navigation={props.navigation.navigationForTab(tab.id)}><HostedProbe /></DestinationInstanceHost>
    </>;
}

function ResizeLayout() { return <Stack />; }
function DestinationTitlesProbe(props: Readonly<{ navigation: WorkspaceNavigationContextValue; catalog: ReturnType<typeof resolveCompactAppDestinations> }>) {
    const entries = React.useMemo(() => Object.values(props.navigation.state.tabs).map(tab => ({ key: tab.id, ref: tab.target,
        fallbackTitle: props.navigation.state.fallbackTitlesByTabId[tab.id] })), [props.navigation.state.tabs, props.navigation.state.fallbackTitlesByTabId]);
    return React.createElement('DestinationTitles', { titles: useDestinationInstanceTitles(props.catalog, entries) });
}

function MissingSessionDataReader() {
    // Widgets without a Session input still call the shared hydration hook with an empty address.
    useHydrateSession('', 'destination-data-reader');
    return null;
}

function MissingSessionRouteTitle() {
    useHydrateSessionForRoute('', 'missing-session-route');
    return null;
}
function ResizeEditor() {
    const [draft, setDraft] = React.useState('');
    const params = useDestinationParams();
    return React.createElement('ResizeEditor', { draft, setDraft, params });
}

function RegisteredDirtyEditor(props: Readonly<{ guard: ActiveUnsavedChangesGuard }>) {
    useUnsavedChangesBeforeRemoveGuard({ ...props.guard, ignoreRef: props.guard.ignoreRef ?? undefined,
        isDirty: props.guard.isDirtyRef.current, onContinue: () => {} });
    return null;
}

function RetainedDirtyEditor(props: Readonly<{ tabId: string; focused: boolean; guard: ActiveUnsavedChangesGuard }>) {
    return <DestinationInstanceHost tabId={props.tabId} ref={{ kind: 'session', params: { id: props.tabId } }}
        pathname={`/session/${props.tabId}`} focused={props.focused} visible={props.focused}>
        <RegisteredDirtyEditor guard={props.guard} />
    </DestinationInstanceHost>;
}

function RetainedWorkspaceResource(props: Readonly<{ acquire: () => () => void }>) {
    React.useEffect(props.acquire, [props.acquire]);
    return React.createElement('RetainedWorkspaceResourceView');
}

const pendingNewSessionPrompt = 'x'.repeat(TEXT_INPUT_LARGE_TEXT_VALUE_LENGTH_LIMIT + 1);

function PendingNewSessionAuthoring(props: Readonly<{ scope: ServerAccountScope; draftId: string }>) {
    const [profileId, selectProfile] = React.useState<string | null>(null);
    const draft: NewSessionDraft = { input: pendingNewSessionPrompt, selectedMachineId: 'machine', selectedPath: '/repo',
        entryIntent: 'session', selectedProfileId: profileId, selectedSecretId: null, agentType: 'codex',
        permissionMode: 'default', acpSessionModeId: null, updatedAt: 10 };
    const text = React.useMemo(() => ({ getLength: () => pendingNewSessionPrompt.length,
        subscribe: () => () => {} }), []);
    useNewSessionDraftAutoPersist({ focused: true, draftText: text, draftChangeKey: profileId ?? 'initial',
        persistDraftNow: () => writeNewSessionAuthoringDraftToRepository({ ...props, draft }) });
    return React.createElement('PendingNewSessionAuthoring', { selectProfile });
}

function ColdAccountNavigator(props: Readonly<{ children: React.ReactNode }>) {
    const { state, descriptors, NavigationContent } = useNavigationBuilder(StackRouter, props);
    return <NavigationContent>{descriptors[state.routes[state.index].key].render()}</NavigationContent>;
}
const ColdAccountStack = withLayoutContext(createNavigatorFactory(ColdAccountNavigator)().Navigator);

/** Real event dispatch beneath the external browser URL/history fixtures. */
function installBrowserBoundary(input: Record<string, unknown> & { history: object }) {
    const events = new EventTarget();
    const location = input.location as Pick<Location, 'pathname' | 'search' | 'hash'> | undefined;
    if (location && !('href' in location)) {
        const origin = 'https://happier.test';
        Object.defineProperties(location, {
            origin: { value: origin },
            href: { get: () => origin + location.pathname + location.search + location.hash },
        });
    }
    vi.stubGlobal('window', { ...input,
        addEventListener: events.addEventListener.bind(events),
        removeEventListener: events.removeEventListener.bind(events),
        dispatchEvent: events.dispatchEvent.bind(events),
    });
}

function installFullCloseDesktopBoundary() {
    boundary.platform = 'web';
    const { internals } = createDesktopHostInternals(({ command }) => {
        if (command === 'desktop_app_window_ready') return null;
        throw new Error(`Unexpected desktop command in full Close fixture: ${command}`);
    });
    vi.stubGlobal('__TAURI_INTERNALS__', internals);
}

/** IndexedDB is the external boundary; repository serialization and dirty-write draining stay real. */
async function installDelayedDraftRecordBoundary() {
    const records = new Map<string, string>();
    let commit!: () => void;
    let reject!: (error: Error) => void;
    const pendingCommit = new Promise<void>((resolve, rejectWrite) => { commit = resolve; reject = rejectWrite; });
    const browserRecords = {
        list: async () => new Map(records),
        read: async (key: string) => records.get(key),
        updateMany: async <T,>(keys: readonly string[], update: (current: ReadonlyMap<string, string | undefined>) => {
            values: ReadonlyMap<string, string | undefined>; result: T;
        }): Promise<T> => {
            await pendingCommit;
            const next = update(new Map(keys.map((key) => [key, records.get(key)])));
            for (const [key, value] of next.values) {
                if (value === undefined) records.delete(key);
                else records.set(key, value);
            }
            return next.result;
        },
    };
    const legacy = { getAllKeys: () => [], getString: () => undefined, delete: () => {} };
    const drafts = createSessionDraftPersistenceStorage({ legacy, records: browserRecords });
    await drafts.prepare();
    const storage = getPersistenceStorage();
    const set = storage.set.bind(storage);
    const getString = storage.getString.bind(storage);
    const remove = storage.delete.bind(storage);
    const allKeys = storage.getAllKeys.bind(storage);
    const allKeysSpy = vi.spyOn(storage, 'getAllKeys').mockImplementation(() => [
        ...allKeys().filter((key) => !key.startsWith('session-drafts-repository-v1:')), ...drafts.getAllKeys()]);
    const setSpy = vi.spyOn(storage, 'set').mockImplementation((key, value) => key.startsWith('session-drafts-repository-v1:')
        ? drafts.set(key, String(value)) : set(key, value));
    const getStringSpy = vi.spyOn(storage, 'getString').mockImplementation(key => key.startsWith('session-drafts-repository-v1:')
        ? drafts.getString(key) : getString(key));
    const deleteSpy = vi.spyOn(storage, 'delete').mockImplementation(key => key.startsWith('session-drafts-repository-v1:')
        ? drafts.delete(key) : remove(key));
    const previousFlush = Object.getOwnPropertyDescriptor(storage, 'flush');
    Object.defineProperty(storage, 'flush', { configurable: true, value: drafts.flush });
    onTestFinished(() => {
        allKeysSpy.mockRestore();
        setSpy.mockRestore();
        getStringSpy.mockRestore();
        deleteSpy.mockRestore();
        if (previousFlush) Object.defineProperty(storage, 'flush', previousFlush);
        else Reflect.deleteProperty(storage, 'flush');
    });
    return { records, commit, reject, reopen: async () => {
        const reopened = createSessionDraftPersistenceStorage({ legacy, records: browserRecords });
        await reopened.prepare();
        return createSessionDraftRepository({ storage: reopened, syncEnabled: false,
            cipher: { seal: async () => { throw new Error('Unexpected draft network encryption'); }, open: async () => null } });
    } };
}

describe('consumed workspace navigation owner', () => {

    it('delivers a temporary editor only to its admitted tab and closes it back to the mounted View', async () => {
        const { activateStorageAccountScope } = await import('@/dev/testkit/runtime/storageRuntime');
        const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
        const previousState = storage.getState();
        const previousSegments = boundary.segments;
        const runtime = await activateStorageAccountScope({ serverId: 'home-a', accountId: 'alice' }, storage);
        let unmountScreen: (() => Promise<void>) | undefined;
        try {
            const lifetime = captureActiveServerAccountScopeLifetime();
            if (!lifetime) throw new Error('Expected admitted Account');
            storage.setState({ isDataReady: true });
            boundary.platform = 'web';
            boundary.pathname = '/plugins/acme.notes/view';
            boundary.params = { pluginId: 'acme.notes', localId: 'view' };
            boundary.segments = ['plugins', '[pluginId]', '[localId]'];
            const location = { pathname: boundary.pathname, search: '', hash: '' };
            const show = (_state: unknown, _unused: string, href?: string | URL | null) => {
                if (href) location.pathname = new URL(href, 'https://workspace.test').pathname;
            };
            const canvasWidth = 1440;
            installBrowserBoundary({ innerWidth: canvasWidth, location,
                history: { state: null, pushState: show, replaceState: show, go() {} },
                sessionStorage: { getItem: () => 'main' } });
            const placements = ['view', 'board', 'edit'].map((localId): PluginUiSurfacePlacementProjection => {
                const binding = normalizePluginUiDestinationBindingV1({ pluginId: 'acme.notes', destinationId: localId,
                    rendererId: 'notes-renderer', container: 'appPage', target: { kind: 'app' } });
                if (!binding) throw new Error('Expected admitted App Page');
                return {
                    id: `surface:notes-${localId}`, pluginId: 'acme.notes', contributionKind: 'surfacePlacement',
                    descriptorId: localId, binding, target: binding.target, occurrenceId: 'notes-occurrence',
                    renderer: { kind: 'hostedWeb', contributionId: 'notes-renderer' },
                    display: { developerFallback: localId },
                    availability: { state: 'available', reason: 'available', diagnostics: [] }, headerActions: [],
                    hostAccountOrigin: { serverId: 'home-a', accountId: 'alice', custodyId: 'notes-occurrence',
                        sourceCustody: { kind: 'account_release', pluginId: 'acme.notes', version: '1.0.0',
                            archiveDigestSha256: `sha256:${'a'.repeat(64)}` } },
                };
            });
            const pages = resolvePluginPages({ target: { kind: 'app' }, placements });
            const catalog = resolveCompactAppDestinations({ pages, builtins: {
                externalSessions: false, inbox: false, workflows: false, friends: false,
            } });
            const binding = createPluginSurfaceDestinationNavigationBinding({ targetKind: 'app', placements, accountLifetime: lifetime });
            const openerRegions: Parameters<PluginSurfaceOpenHandler>[2][] = [];
            function PageOwner() {
                const handler = usePluginPageDestinationHandler({ pages });
                const trackOpening: PluginSurfaceDestinationContainerHandler = React.useCallback(resolution => {
                    openerRegions.push(resolution.openerRegion);
                    return handler(resolution);
                }, [handler]);
                const owner = React.useMemo(() => ({ container: 'appPage' as const, handler: trackOpening }), [trackOpening]);
                useRegisterPluginSurfaceDestinationNavigationOwner(owner, binding);
                return null;
            }
            function PageProbe({ localId, tabId }: Readonly<{ localId: string; tabId: string }>) {
                const launch = usePluginPageLaunch({ pluginId: 'acme.notes', localId, subPath: '' });
                const openSurface = usePluginSurfaceDestinationNavigationBinding()?.openSurface;
                const openTemporaryPage = useDestinationInstanceIdentity()?.navigation?.openTemporaryPage;
                const openEditor: PluginSurfaceOpenHandler = (request, sourceAccount, openerRegion) => {
                    if (!openSurface || !openTemporaryPage) throw new Error('Expected the mounted App binding and Workspace opener');
                    return openSurface(request, sourceAccount, openerRegion, openTemporaryPage);
                };
                return React.createElement('PageProbe', { tabId, localId, launch, openEditor });
            }
            const screen = await renderScreen(<PluginPageLaunchInputScope target={{ kind: 'app' }} pages={pages} pluginUiProjection={null}>
                <PageOwner />
                <WorkspaceProvider enabled phone={false} catalog={catalog}>{navigation => {
                    const { state } = navigation;
                    const activeTab = state.groups[state.focusedGroupId].activeTabId;
                    return <>{React.createElement('WorkspaceOwner', { navigation })}
                        {Object.values(state.tabs).map(tab => {
                            const localId = pages.find(page => page.id === tab.target.kind)?.localId;
                            if (!localId) return null;
                            return <DestinationInstanceHost key={tab.id} tabId={tab.id} ref={tab.target}
                                pathname={hrefForDestinationRef(catalog, tab.target) ?? '/'} phone={false}
                                focused={activeTab === tab.id}
                                visible={Object.values(state.groups).some(group => group.activeTabId === tab.id)}
                                navigation={navigation.navigationForTab(tab.id)}>
                                <PluginSurfaceDestinationNavigationBindingProvider binding={binding}>
                                    <PaneRegionProvider region="main">
                                        <PageProbe localId={localId} tabId={tab.id} />
                                    </PaneRegionProvider>
                                </PluginSurfaceDestinationNavigationBindingProvider>
                            </DestinationInstanceHost>;
                        })}
                    </>;
                }}</WorkspaceProvider>
            </PluginPageLaunchInputScope>);
            unmountScreen = () => screen.unmount();
            const navigation = () => screen.root.findByType('WorkspaceOwner').props.navigation as WorkspaceNavigationContextValue;
            const launchFor = (tabId: string): ReturnType<typeof usePluginPageLaunch> =>
                screen.root.findAllByType('PageProbe').find(page => page.props.tabId === tabId)?.props.launch;
            const activeTab = () => {
                const { state } = navigation();
                return state.groups[state.focusedGroupId].activeTabId;
            };
            await act(async () => {
                navigation().openHref('/plugins/acme.notes/board', { mode: 'newTab' });
                const opened = await binding.openSurface({
                    destination: { pluginId: 'acme.notes', localId: 'view' }, input: { artifactId: 'exact-view' },
                });
                expect(opened).toEqual({ ok: true });
            });
            const openerId = activeTab();
            const openerGroup = navigation().state.focusedGroupId;
            expect(launchFor(openerId)?.input).toEqual({ artifactId: 'exact-view' });
            await act(async () => {
                expect(navigation().openHref('/plugins/acme.notes/edit', {
                    mode: 'splitRight', availableSizePx: canvasWidth, minimumFirstSizePx: WORKSPACE_VIEW_MINIMUM.width,
                })).toBe(true);
            });
            const otherEditorId = activeTab();
            expect(navigation().state.focusedGroupId).not.toBe(openerGroup);
            expect(screen.root.findAllByType('PageProbe').some(page => page.props.tabId === otherEditorId)).toBe(true);
            const boardId = screen.root.findAllByType('PageProbe').find(page => page.props.localId === 'board')?.props.tabId;
            expect(boardId).toBeDefined();
            expect(boardId).not.toBe(openerId);
            const initialTabs = Object.keys(navigation().state.tabs).sort();
            for (const { action, sourceId, region, expectedRegion } of [
                { action: 'Save', sourceId: openerId, region: undefined, expectedRegion: 'main' },
                { action: 'Cancel', sourceId: boardId, region: 'side' as const, expectedRegion: 'side' },
            ]) {
                const group = Object.values(navigation().state.groups).find(group => group.tabIds.includes(sourceId));
                if (!group) throw new Error('Expected the opener to be mounted');
                await act(async () => { navigation().activateTab(group.id, sourceId); });
                expect(activeTab()).toBe(sourceId);
                const openEditor: PluginSurfaceOpenHandler | undefined = screen.root.findAllByType('PageProbe')
                    .find(page => page.props.tabId === sourceId)?.props.openEditor;
                if (!openEditor) throw new Error('Expected the opener to have mounted navigation');
                await act(async () => {
                    const opened = await openEditor({
                        destination: { pluginId: 'acme.notes', localId: 'edit' },
                        input: { artifactId: 'exact-view', action }, presentation: 'temporary',
                    }, lifetime.scope, region);
                    expect(opened).toEqual({ ok: true });
                });
                expect(openerRegions.at(-1)).toBe(expectedRegion);
                const editorId = activeTab();
                expect(editorId).not.toBe(sourceId);
                expect(editorId).not.toBe(otherEditorId);
                expect(launchFor(otherEditorId)?.input).toBeUndefined();
                expect(launchFor(editorId)?.input).toEqual({ artifactId: 'exact-view', action });
                await act(async () => {
                    const open = launchFor(editorId) as (ReturnType<typeof usePluginPageLaunch> & {
                        temporaryPage?: Readonly<{ finish: () => Promise<boolean> }>;
                    });
                    const finish = open?.temporaryPage?.finish;
                    expect(typeof finish, 'the admitted App Page carries a way to retire its editor').toBe('function');
                    expect(await finish?.()).toBe(true);
                });
                expect(navigation().state.tabs[editorId]).toBeUndefined();
                expect(activeTab()).toBe(sourceId);
                expect(Object.keys(navigation().state.tabs).sort()).toEqual(initialTabs);
                expect(launchFor(openerId)?.input).toEqual({ artifactId: 'exact-view' });
            }
        } finally {
            await unmountScreen?.();
            runtime.dispose();
            storage.setState(previousState, true);
            boundary.segments = previousSegments;
        }
    });
    it('keeps same-input publications silent and publishes a real tab change once', async () => {
        const catalog = resolveCompactAppDestinations({ pages: [], builtins: { externalSessions: false, inbox: false, workflows: false, friends: false } });
        let renders = 0;
        let navigation: WorkspaceNavigationContextValue | null = null;
        function Consumer() {
            navigation = useOptionalWorkspaceNavigation();
            renders += 1;
            return null;
        }
        const consumer = <Consumer />;
        const element = () => <WorkspaceProvider enabled catalog={catalog}>{consumer}</WorkspaceProvider>;
        const screen = await renderScreen(element());
        try {
            const first = navigation;
            const before = renders;
            for (let index = 0; index < 5; index += 1) await screen.update(element());
            expect(renders - before).toBe(0);
            expect(navigation).toBe(first);
            await act(async () => { navigation!.dispatch({ type: 'promoteTab', tabId: navigation!.state.groups[navigation!.state.focusedGroupId].activeTabId }); });
            expect(renders - before).toBe(1);
        } finally { await screen.unmount(); }
    });
    it.each([false, true])('delivers an app-scope page open through the workspace (phone=%s)', async phone => {
        const { activateStorageAccountScope } = await import('@/dev/testkit/runtime/storageRuntime');
        const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
        const previousState = storage.getState();
        const previousSegments = boundary.segments;
        const runtime = await activateStorageAccountScope({ serverId: 'home-a', accountId: 'alice' }, storage);
        let unmountScreen: (() => Promise<void>) | undefined;
        try {
            const lifetime = captureActiveServerAccountScopeLifetime();
            if (!lifetime) throw new Error('Expected admitted Account');
            storage.setState({ isDataReady: true });
            boundary.platform = 'web';
            boundary.pathname = phone ? '/' : '/plugins/acme.notes/notes';
            boundary.params = phone ? {} : { pluginId: 'acme.notes', localId: 'notes' };
            boundary.segments = phone ? ['index'] : ['plugins', '[pluginId]', '[localId]'];
            const location = { pathname: boundary.pathname, search: '', hash: '' };
            let restoreSearchOpenerFocus: (() => void) | undefined;
            const show = (_state: unknown, _unused: string, href?: string | URL | null) => {
                if (!href) return;
                location.pathname = new URL(href, 'https://workspace.test').pathname;
                if (location.pathname === '/plugins/acme.notes/notes' && restoreSearchOpenerFocus) {
                    const restoreFocus = restoreSearchOpenerFocus;
                    restoreSearchOpenerFocus = undefined;
                    restoreFocus();
                }
            };
            installBrowserBoundary({ innerWidth: phone ? 390 : 1440, location, history: { state: null, pushState: show, replaceState: show, go() {} },
                sessionStorage: { getItem: () => 'main' } });
            const declaration = normalizePluginUiDestinationBindingV1({ pluginId: 'acme.notes', destinationId: 'notes',
                rendererId: 'notes-renderer', container: 'appPage', target: { kind: 'app' } });
            if (!declaration) throw new Error('Expected admitted app page');
            const placement: PluginUiSurfacePlacementProjection = {
                id: 'surface:notes-app', pluginId: 'acme.notes', contributionKind: 'surfacePlacement',
                descriptorId: 'notes', binding: declaration, target: declaration.target,
                renderer: { kind: 'hostedWeb', contributionId: 'notes-renderer' },
                display: { developerFallback: 'Notes' },
                availability: { state: 'available', reason: 'available', diagnostics: [] }, headerActions: [],
                hostAccountOrigin: { serverId: 'home-a', accountId: 'alice', custodyId: 'notes-occurrence',
                    sourceCustody: { kind: 'account_release', pluginId: 'acme.notes', version: '1.0.0',
                        archiveDigestSha256: `sha256:${'a'.repeat(64)}` } },
            };
            const pages = resolvePluginPages({ target: { kind: 'app' }, placements: [placement] });
            const binding = createPluginSurfaceDestinationNavigationBinding({ targetKind: 'app', placements: [placement], accountLifetime: lifetime });
            function AppPageOwner() {
                const handler = usePluginPageDestinationHandler({ pages });
                const owner = React.useMemo(() => ({ container: 'appPage' as const, handler }), [handler]);
                useRegisterPluginSurfaceDestinationNavigationOwner(owner, binding);
                return null;
            }
            const catalog = resolveCompactAppDestinations({ pages, builtins: {
                externalSessions: false, inbox: false, workflows: false, friends: false,
            } });
            // The real app registers this owner above WorkspaceProvider. Its router
            // must reach the mounted workspace rather than the unchanged Expo root.
            const leafHosts = new Map<string, EventTarget>();
            const screen = await renderScreen(<><AppPageOwner /><WorkspaceProvider enabled={!phone} phone={phone} catalog={catalog}>
                {navigation => <>{React.createElement('WorkspaceOwner', { navigation })}
                    {phone ? <WorkspaceShell catalog={catalog} /> : null}</>}
            </WorkspaceProvider></>, {
                createNodeMock: element => {
                    const testId = (element.props as { testID?: string }).testID;
                    if (!testId?.startsWith('split-canvas-leaf-frame-')) return null;
                    const node = new EventTarget();
                    leafHosts.set(testId, node);
                    return node;
                },
            });
            unmountScreen = () => screen.unmount();
            const navigation = () => screen.root.findByType('WorkspaceOwner').props.navigation as WorkspaceNavigationContextValue;
            const state = navigation().state;
            const tabId = state.groups[state.focusedGroupId].activeTabId;
            if (phone) {
                const { dispatchPluginResolvedSemanticCommand } = await import('@/components/plugins/surfaces/dispatchPluginResolvedSemanticCommand');
                const { runUniversalSearchActivation } = await import('../search/runUniversalSearchActivation');
                const dismiss = vi.fn();
                const presentFailure = vi.fn();
                const openerLeaf = leafHosts.get(`split-canvas-leaf-frame-${state.focusedGroupId}`);
                if (!openerLeaf) throw new Error('Expected the Sessions canvas leaf');
                // Closing Search returns DOM focus to its opener while the new route is
                // already selected by WorkspaceProvider but the previous leaf is still rendered.
                restoreSearchOpenerFocus = () => openerLeaf.dispatchEvent(new Event('focusin'));
                await act(async () => {
                    await runUniversalSearchActivation({ dismiss, presentFailure, activate: async () => (
                        await dispatchPluginResolvedSemanticCommand({
                            callerPluginId: 'acme.notes', projection: EMPTY_PLUGIN_UI_PROJECTION, accountLifetime: lifetime,
                            command: { kind: 'openSurface', destination: { pluginId: 'acme.notes', localId: 'notes' } },
                            scopedLaunchFacts: { serverId: 'home-a', machineId: null, interactionEnabled: true },
                            openSurface: binding.openSurface,
                        })
                    ).ok });
                });
                expect(dismiss).toHaveBeenCalled();
                expect(presentFailure).not.toHaveBeenCalled();
                expect(location.pathname).toBe('/plugins/acme.notes/notes');
                expect(restoreSearchOpenerFocus).toBeUndefined();
                return;
            }
            await act(async () => { navigation().navigationForTab(tabId).replace('/plugins/acme.notes/notes/entry/a'); });
            expect(location.pathname).toBe('/plugins/acme.notes/notes/entry/a');
            expect(boundary.pathname).toBe('/plugins/acme.notes/notes');
            await act(async () => {
                expect(await binding.openSurface({ destination: { pluginId: 'acme.notes', localId: 'notes' } })).toEqual({ ok: true });
            });
            await vi.waitFor(() => expect(location.pathname).toBe('/plugins/acme.notes/notes'));
            expect(navigation().state.tabs[tabId].target.params.subPath).toBeUndefined();
        } finally {
            await unmountScreen?.();
            runtime.dispose();
            storage.setState(previousState, true);
            boundary.segments = previousSegments;
        }
    });

    it('closes a plugin detail back to the list it was opened from, and replaces a detail opened by its link', async () => {
        const list = '/plugins/acme.notes/notes';
        const detail = `${list}/entry/a`;
        boundary.platform = 'web';
        boundary.pathname = detail;
        boundary.params = { pluginId: 'acme.notes', localId: 'notes', subPath: ['entry', 'a'] };
        const previousSegments = boundary.segments;
        boundary.segments = ['plugins', '[pluginId]', '[localId]', '[...subPath]'];
        const location = new URL(detail, 'https://workspace.test');
        const entries: Array<{ state: unknown; href: string }> = [{ state: null, href: detail }];
        let index = 0;
        const history = {
            get state() { return entries[index]!.state; },
            replaceState(state: unknown, _unused: string, href?: string | URL | null) {
                const next = href ? String(href) : entries[index]!.href;
                entries[index] = { state, href: next };
                location.href = new URL(next, location).href;
            },
            pushState(state: unknown, _unused: string, href: string) {
                entries.splice(index + 1, entries.length, { state, href });
                index += 1;
                location.href = new URL(href, location).href;
            },
            go(delta: number) {
                index += delta;
                location.href = new URL(entries[index]!.href, location).href;
                window.dispatchEvent(new PopStateEvent('popstate', { state: entries[index]!.state }));
            },
        };
        installBrowserBoundary({ location, history, sessionStorage: { getItem: () => 'main' } });
        const catalog: readonly CompactAppDestination[] = [
            ...resolveCompactAppDestinations({ pages: [], builtins: { externalSessions: false, inbox: false, workflows: false, friends: false } }),
            { kind: 'plugin', container: 'appPage', id: 'plugin:acme.notes:notes', title: 'Notes', icon: 'list', order: 40,
                placement: { kind: 'rail', region: 'plugins' }, activation: 'navigate', routePath: list,
                destination: { pluginId: 'acme.notes', localId: 'notes' }, availability: 'available' },
        ];
        const screen = await renderScreen(<WorkspaceProvider enabled catalog={catalog}>
            {navigation => React.createElement('WorkspaceOwner', { navigation })}
        </WorkspaceProvider>);
        try {
            const workspace = () => screen.root.findByType('WorkspaceOwner').props.navigation as WorkspaceNavigationContextValue;
            const tab = () => { const { state } = workspace(); return workspace().navigationForTab(state.groups[state.focusedGroupId].activeTabId); };
            type Route = Parameters<ReturnType<typeof tab>['replace']>[0];
            const owner = createPluginPageLocationOwner<Route>({
                currentSubPath: () => location.pathname.slice(list.length + 1),
                routePathFor: subPath => (subPath ? `${list}/${subPath}` : list) as Route,
                replaceLocation: route => { tab().replace(route); },
                returnToLocation: route => tab().returnTo?.(route) === true,
                pushLocation: route => { tab().push(route); },
                isCurrent: () => true,
            });
            const show = (payload: Readonly<Record<string, string>>) => act(async () => {
                await owner.handleReplaceRequest(PluginUiHostApiRequestEnvelopeV1Schema.parse({ version: 1, requestId: 'page',
                    method: 'replacePageLocation', payload, surface: { pluginId: 'acme.notes', contributionId: 'notes',
                        surfaceId: 'notes-page', placement: 'appSurface', platform: 'web', channel: 'internal' } }));
            });
            // Opened by its link, the detail has no list behind it: closing it shows the list in its place.
            await show({ subPath: '' });
            expect([location.pathname, index, entries.length]).toEqual([list, 0, 1]);
            await show({ subPath: 'entry/a', backLocation: '' });
            expect([location.pathname, index, entries.length]).toEqual([detail, 1, 2]);
            await show({ subPath: '' });
            expect([location.pathname, index, entries.length]).toEqual([list, 0, 2]);
            await act(async () => { history.go(1); });
            expect(location.pathname).toBe(detail);
            owner.retireForeignLocationChange('entry/a');
            // Forward restored the detail; its list is still the entry behind it.
            await show({ subPath: '' });
            expect([location.pathname, index, entries.length]).toEqual([list, 0, 2]);
        } finally { await screen.unmount(); boundary.segments = previousSegments; }
    });

    it('keeps capability consumers still when only the app destination catalog changes', async () => {
        boundary.platform = 'web'; boundary.tablet = true; boundary.pathname = '/'; boundary.params = {};
        installBrowserBoundary({ location: { pathname: '/', search: '', hash: '' },
            history: { state: null, replaceState() {}, pushState() {}, go() {} } });
        let activeRenders = 0;
        const observed: boolean[] = [];
        function ActiveProbe() { activeRenders++; observed.push(useWorkspaceNavigationActive()); return null; }
        const child = <><ActiveProbe /><WorkspaceRecordProbe /></>;
        const value = {
            interactionEnabled: true, pluginBrowserProjection: null, phase: 'current' as const,
            machineId: null, serverId: 'home-a', platform: 'web' as const, accountLifetime: null,
            clientExecutableActivation: { status: 'ready' as const },
            reloadClientExecutables: () => {}, reloadConnectedAccountProjection: () => {},
            pluginUiProjection: { ...EMPTY_PLUGIN_UI_PROJECTION, generation: 1 },
        };
        const render = (pluginUiProjection: typeof value.pluginUiProjection) => <AppShellPluginUiProjectionValueProvider
            value={{ ...value, pluginUiProjection }}><WorkspaceAppShellProvider>{child}</WorkspaceAppShellProvider>
        </AppShellPluginUiProjectionValueProvider>;
        const screen = await renderScreen(render(value.pluginUiProjection));
        const before = activeRenders;
        const catalog = (screen.root.findByType('WorkspaceOwner').props.navigation as WorkspaceNavigationContextValue).catalog;
        const binding = normalizePluginUiDestinationBindingV1({ pluginId: 'acme.startup', destinationId: 'startup',
            rendererId: 'startup-renderer', container: 'appPage', target: { kind: 'app' } });
        if (!binding) throw new Error('Expected admitted app-page binding');
        const placement: PluginUiSurfacePlacementProjection = {
            id: 'surface:startup-app', pluginId: 'acme.startup', contributionKind: 'surfacePlacement',
            descriptorId: 'startup', binding, target: binding.target,
            renderer: { kind: 'hostedWeb', contributionId: 'startup-renderer' },
            display: { developerFallback: 'Startup page' },
            availability: { state: 'available', reason: 'available', diagnostics: [] }, headerActions: [],
        };
        await screen.update(render({ ...value.pluginUiProjection, generation: 2, surfacePlacementsById: { [placement.id]: placement } }));
        const next = (screen.root.findByType('WorkspaceOwner').props.navigation as WorkspaceNavigationContextValue).catalog;
        expect(next).not.toBe(catalog);
        expect(next?.some(row => row.kind === 'plugin' && row.destination.pluginId === 'acme.startup')).toBe(true);
        expect(observed.at(-1)).toBe(true);
        expect(activeRenders - before).toBe(0);
    });

    it('keeps the dirty editor decision and pending NewSession authoring durable through full Close', async () => {
        installFullCloseDesktopBoundary();
        // Idle is an external browser scheduling boundary; do not let it hide a Close-time loss.
        vi.stubGlobal('requestIdleCallback', () => 1);
        vi.stubGlobal('cancelIdleCallback', () => {});
        const disk = await installDelayedDraftRecordBoundary();
        const scope = { serverId: 'full-close-authoring-home', accountId: 'alice' };
        const draftId = '00000000-0000-4000-8000-00000000c105';
        writeNewSessionDraft({ scope, draftId, patch: { text: pendingNewSessionPrompt }, materializationIntent: 'userEdit' });
        expect(getSessionDraftDocumentField(getSessionDraftSnapshot(scope, { kind: 'newSession', draftId })?.document ?? null,
            { kind: 'composer', field: 'text' })?.value).toBe(pendingNewSessionPrompt);
        const record = { windowId: 'full-close-authoring', chrome: 'full' as const, homeId: scope.serverId,
            accountId: scope.accountId, layoutId: 'authoring-layout', selectedAddress: { kind: 'home' as const } };
        let allowClose = false;
        const dirty = { current: true };
        const guard: ActiveUnsavedChangesGuard = { isDirtyRef: dirty,
            requestDecision: async () => allowClose ? 'discard' : 'keepEditing', tag: 'full-close-file-editor' };
        const screen = await renderScreen(<AppWindowRecordContext.Provider value={record}>
            <DesktopDestinationWindow full><RetainedDirtyEditor tabId="dirty-file" focused guard={guard} />
                <PendingNewSessionAuthoring scope={scope} draftId={draftId} />
            </DesktopDestinationWindow>
        </AppWindowRecordContext.Provider>);
        try {
            await vi.waitFor(() => expect(screen.root.findAllByType('PendingNewSessionAuthoring')).toHaveLength(1));
            await act(async () => { invokeTestInstanceHandler(screen.root.findByType('PendingNewSessionAuthoring'), 'selectProfile', 'latest-profile'); });
            await act(async () => { expect(await prepareDesktopAppWindowReturn('close')).toBe(false); });
            expect(screen.root.findAllByType('PendingNewSessionAuthoring')).toHaveLength(1);
            expect(dirty.current).toBe(true);
            allowClose = true;
            let closing!: Promise<boolean>;
            await act(async () => { closing = prepareDesktopAppWindowReturn('close'); });
            expect(getSessionDraftAuthoringFieldValues(getSessionDraftSnapshot(scope, { kind: 'newSession', draftId })?.document).profileId).toBe('latest-profile');
            await act(async () => { disk.commit(); expect(await closing).toBe(true); });
            const reopened = await disk.reopen();
            const restored = reopened.getSessionDraftSnapshot(scope, { kind: 'newSession', draftId });
            expect(getSessionDraftAuthoringFieldValues(restored?.document).profileId).toBe('latest-profile');
        } finally { disk.commit(); await screen.unmount(); }
    });

    it('keeps pending NewSession authoring durable when its tab unmounts immediately before full Close', async () => {
        installFullCloseDesktopBoundary();
        vi.stubGlobal('requestIdleCallback', () => 1);
        vi.stubGlobal('cancelIdleCallback', () => {});
        const disk = await installDelayedDraftRecordBoundary();
        const scope = { serverId: 'full-close-unmounted-authoring', accountId: 'alice' };
        const draftId = '00000000-0000-4000-8000-00000000c106';
        writeNewSessionDraft({ scope, draftId, patch: { text: pendingNewSessionPrompt }, materializationIntent: 'userEdit' });
        expect(getSessionDraftDocumentField(getSessionDraftSnapshot(scope, { kind: 'newSession', draftId })?.document ?? null,
            { kind: 'composer', field: 'text' })?.value).toBe(pendingNewSessionPrompt);
        const record = { windowId: 'full-close-unmounted', chrome: 'full' as const, homeId: scope.serverId,
            accountId: scope.accountId, layoutId: 'unmounted-layout', selectedAddress: { kind: 'home' as const } };
        function AuthoringTab() {
            const [visible, setVisible] = React.useState(true);
            return <>{React.createElement('AuthoringTab', { close: () => setVisible(false) })}
                {visible && <DestinationInstanceHost tabId="new-session-tab" ref={{ kind: 'newTab', params: {} }}
                    pathname="/" focused visible><PendingNewSessionAuthoring scope={scope} draftId={draftId} /></DestinationInstanceHost>}</>;
        }
        const screen = await renderScreen(<AppWindowRecordContext.Provider value={record}>
            <DesktopDestinationWindow full><AuthoringTab /></DesktopDestinationWindow>
        </AppWindowRecordContext.Provider>);
        try {
            await vi.waitFor(() => expect(screen.root.findAllByType('PendingNewSessionAuthoring')).toHaveLength(1));
            await act(async () => { invokeTestInstanceHandler(screen.root.findByType('PendingNewSessionAuthoring'), 'selectProfile', 'last-tab-profile'); });
            await act(async () => { invokeTestInstanceHandler(screen.root.findByType('AuthoringTab'), 'close'); });
            expect(screen.root.findAllByType('PendingNewSessionAuthoring')).toHaveLength(0);
            expect(getSessionDraftAuthoringFieldValues(getSessionDraftSnapshot(scope, { kind: 'newSession', draftId })?.document).profileId).toBe('last-tab-profile');
            let closing!: Promise<boolean>;
            await act(async () => { closing = prepareDesktopAppWindowReturn('close'); });
            await act(async () => { disk.commit(); expect(await closing).toBe(true); });
            const reopened = await disk.reopen();
            const restored = reopened.getSessionDraftSnapshot(scope, { kind: 'newSession', draftId });
            expect(getSessionDraftAuthoringFieldValues(restored?.document).profileId).toBe('last-tab-profile');
        } finally { disk.commit(); await screen.unmount(); }
    });

    it('keeps full Close mounted until every pending local draft write is durable', async () => {
        installFullCloseDesktopBoundary();
        const disk = await installDelayedDraftRecordBoundary();
        const scope = { serverId: 'full-close-home', accountId: 'alice' };
        const otherScope = { serverId: 'retained-other-home', accountId: 'alice' };
        const record = { windowId: 'full-close', chrome: 'full' as const, homeId: scope.serverId, accountId: scope.accountId,
            layoutId: 'full-close-layout', selectedAddress: { kind: 'home' as const } };
        const screen = await renderScreen(<AppWindowRecordContext.Provider value={record}>
            <DesktopDestinationWindow full><RetainedWorkspaceResource acquire={() => () => {}} /></DesktopDestinationWindow>
        </AppWindowRecordContext.Provider>);
        try {
            await vi.waitFor(() => expect(screen.root.findAllByType('RetainedWorkspaceResourceView')).toHaveLength(1));
            writeExistingSessionDraft({ scope, sessionId: 'closing-session', patch: { text: 'latest local edit' } });
            writeExistingSessionDraft({ scope: otherScope, sessionId: 'retained-session', patch: { text: 'other Home retained edit' } });
            expect(getSessionDraftDocumentField(getSessionDraftSnapshot(scope, { kind: 'session', sessionId: 'closing-session' })!.document,
                { kind: 'composer', field: 'text' })?.value).toBe('latest local edit');
            let acknowledged = false;
            let closing!: Promise<boolean>;
            await act(async () => { closing = prepareDesktopAppWindowReturn('close').then(result => { acknowledged = true; return result; }); });
            expect(disk.records.size).toBe(0);
            expect(acknowledged).toBe(false);
            expect(screen.root.findAllByType('RetainedWorkspaceResourceView')).toHaveLength(1);
            await act(async () => { disk.commit(); expect(await closing).toBe(true); });
            expect(screen.root.findAllByType('RetainedWorkspaceResourceView')).toHaveLength(0);
            const reopened = await disk.reopen();
            for (const [draftScope, sessionId, text] of [[scope, 'closing-session', 'latest local edit'],
                [otherScope, 'retained-session', 'other Home retained edit']] as const) {
                expect(getSessionDraftDocumentField(reopened.getSessionDraftSnapshot(draftScope, { kind: 'session', sessionId })!.document,
                    { kind: 'composer', field: 'text' })?.value).toBe(text);
            }
        } finally { disk.commit(); await screen.unmount(); }
    });

    it('keeps a full window live when its local draft durability fails', async () => {
        installFullCloseDesktopBoundary();
        const disk = await installDelayedDraftRecordBoundary();
        const scope = { serverId: 'full-close-failed-home', accountId: 'alice' };
        const record = { windowId: 'full-close-failed', chrome: 'full' as const, homeId: scope.serverId, accountId: scope.accountId,
            layoutId: 'full-close-failed-layout', selectedAddress: { kind: 'home' as const } };
        const screen = await renderScreen(<AppWindowRecordContext.Provider value={record}>
            <DesktopDestinationWindow full><RetainedWorkspaceResource acquire={() => () => {}} /></DesktopDestinationWindow>
        </AppWindowRecordContext.Provider>);
        try {
            await vi.waitFor(() => expect(screen.root.findAllByType('RetainedWorkspaceResourceView')).toHaveLength(1));
            writeExistingSessionDraft({ scope, sessionId: 'failed-session', patch: { text: 'unsaved local edit' } });
            let rejected!: Promise<unknown>;
            await act(async () => {
                rejected = expect(prepareDesktopAppWindowReturn('close')).rejects.toThrow('storage unavailable');
                disk.reject(new Error('storage unavailable'));
                await rejected;
            });
            expect(disk.records.size).toBe(0);
            expect(screen.root.findAllByType('RetainedWorkspaceResourceView')).toHaveLength(1);
            expect(getSessionDraftDocumentField(getSessionDraftSnapshot(scope, { kind: 'session', sessionId: 'failed-session' })!.document,
                { kind: 'composer', field: 'text' })?.value).toBe('unsaved local edit');
        } finally { disk.commit(); await screen.unmount(); }
    });

    it('shows the existing unavailable surface when a full Home change cannot update its native record', async () => {
        boundary.platform = 'web'; boundary.pathname = '/desktop/app-window'; boundary.params = {};
        const home = await upsertServerProfile({ serverUrl: 'https://full-home-update.example.test', name: 'Full', source: 'manual' });
        const nextHome = await upsertServerProfile({ serverUrl: 'https://full-home-update-next.example.test', name: 'Next', source: 'manual' });
        const record = { windowId: 'full-home-update', chrome: 'full' as const, accountId: 'alice', homeId: home.id,
            layoutId: 'full-home-update-layout', selectedAddress: { kind: 'home' as const } };
        const callbacks = new Map<number, (event: { payload: unknown }) => void>();
        const invoke = vi.fn(async (command: string, args?: Record<string, unknown>) => {
            if (command === 'plugin:event|listen' && typeof args?.event === 'string' && typeof args.handler === 'number') {
                nativeWindow.handlers.set(args.event, callbacks.get(args.handler)!); return args.handler;
            }
            if (command === 'plugin:event|unlisten' && typeof args?.event === 'string') { nativeWindow.handlers.delete(args.event); return null; }
            if (command === 'desktop_app_window_read') return record;
            if (command === 'desktop_app_window_update') throw new Error('Native record persistence unavailable');
            if (command === 'desktop_host_get_availability') return { activity: { kind: 'available' }, pet: { kind: 'available' }, windows: { kind: 'available' } };
            if (command === 'desktop_app_window_restore') return [record];
            if (command === 'desktop_app_window_responders') return [{ homeId: home.id, accountId: 'alice', windowId: record.windowId }];
            return null;
        });
        installBrowserBoundary({ location: { href: 'https://app.test/desktop/app-window', pathname: '/desktop/app-window', search: '', hash: '' },
            sessionStorage: globalThis.sessionStorage, history: { state: null, pushState() {}, replaceState() {}, go() {} },
            __TAURI_EVENT_PLUGIN_INTERNALS__: { unregisterListener: (event: string) => nativeWindow.handlers.delete(event) },
            __TAURI_INTERNALS__: { invoke, metadata: { currentWindow: { label: 'destination_full-home-update' } },
                transformCallback: (callback: (event: { payload: unknown }) => void) => {
                    const id = callbacks.size + 1; callbacks.set(id, callback); return id;
                } } });
        await setActiveServer({ serverId: home.id, scope: 'tab' });
        boundary.scope = { serverId: home.id, accountId: 'alice' };
        const catalog = resolveCompactAppDestinations({ pages: [], builtins: { externalSessions: false, inbox: false, workflows: false, friends: false } });
        const screen = await renderScreen(<AppWindowWorkspace catalog={catalog}><WorkspaceRecordProbe /></AppWindowWorkspace>);
        try {
            await vi.waitFor(() => expect(screen.root.findAllByType('WorkspaceOwner')).toHaveLength(1));
            await act(async () => { await setActiveServer({ serverId: nextHome.id, scope: 'tab' });
                boundary.scope = { serverId: nextHome.id, accountId: 'alice' }; });
            await vi.waitFor(() => expect(invoke).toHaveBeenCalledWith('desktop_app_window_update', { record: {
                ...record, homeId: nextHome.id, selectedAddress: { kind: 'home' },
            } }));
            await vi.waitFor(() => expect(screen.root.findAllByType(SurfaceStateCard).some(node => node.props.kind === 'unavailable')).toBe(true));
            expect(invoke.mock.calls.some(([command, args]) => command === 'desktop_app_window_ready' && args?.failure)).toBe(false);
        } finally { await screen.unmount(); }
    });

    it('hydrates a blank full window with its retained layout, local navigation and ready guard', async () => {
        boundary.platform = 'web'; boundary.pathname = '/desktop/app-window'; boundary.params = {};
        const home = await upsertServerProfile({ serverUrl: 'https://full-window.example.test', name: 'Full', source: 'manual' });
        const record = { windowId: 'full', chrome: 'full' as const, accountId: 'alice', homeId: home.id, layoutId: 'full-layout',
            selectedAddress: { kind: 'home' as const } };
        const callbacks = new Map<number, (event: { payload: unknown }) => void>();
        const invoke = vi.fn(async (command: string, args?: Record<string, unknown>) => {
            if (command === 'plugin:event|listen' && typeof args?.event === 'string' && typeof args.handler === 'number') {
                nativeWindow.handlers.set(args.event, callbacks.get(args.handler)!); return args.handler;
            }
            if (command === 'plugin:event|unlisten' && typeof args?.event === 'string') { nativeWindow.handlers.delete(args.event); return null; }
            if (command === 'desktop_app_window_read') return record;
            if (command === 'desktop_host_get_availability') return { activity: { kind: 'available' }, pet: { kind: 'available' }, windows: { kind: 'available' } };
            if (command === 'desktop_app_window_restore') return [record];
            if (command === 'desktop_app_window_responders') return [{ homeId: home.id, accountId: 'alice', windowId: 'full' }];
            return null;
        });
        installBrowserBoundary({ location: { href: 'https://app.test/desktop/app-window', pathname: '/desktop/app-window', search: '', hash: '' },
            sessionStorage: globalThis.sessionStorage, history: { state: null, pushState() {}, replaceState() {}, go() {} },
            __TAURI_EVENT_PLUGIN_INTERNALS__: { unregisterListener: (event: string) => nativeWindow.handlers.delete(event) },
            __TAURI_INTERNALS__: { invoke, metadata: { currentWindow: { label: 'destination_full' } },
                transformCallback: (callback: (event: { payload: unknown }) => void) => {
                    const id = callbacks.size + 1; callbacks.set(id, callback); return id;
                } } });
        await setActiveServer({ serverId: home.id, scope: 'tab' });
        boundary.scope = { serverId: home.id, accountId: 'alice' };
        const catalog = resolveCompactAppDestinations({ pages: [], builtins: { externalSessions: false, inbox: false, workflows: false, friends: false } });
        const key = workspaceLayoutScopeKey({ ...boundary.scope, windowId: record.layoutId });
        const saved = createWorkspaceState({ id: 'retained', target: { kind: 'session', params: { id: 'saved-session', serverId: home.id, accountId: 'alice' } }, pinned: true, preview: false });
        workspaceLayoutsState.set(key, serializeWorkspaceLayout(saved));
        const screen = await renderScreen(<AppWindowWorkspace catalog={catalog}><WorkspaceRecordProbe /></AppWindowWorkspace>);
        try {
            await vi.waitFor(() => expect(screen.root.findAllByType('WorkspaceOwner')).toHaveLength(1));
            const navigation = () => screen.root.findByType('WorkspaceOwner').props.navigation as WorkspaceNavigationContextValue;
            expect(navigation().state.tabs.retained.target.params.id).toBe('saved-session');
            await act(async () => { navigation().navigationForTab('retained').push('/session/local-next'); });
            expect(navigation().state.tabs[navigation().state.groups[navigation().state.focusedGroupId].activeTabId].target.params.id).toBe('local-next');
            expect(invoke.mock.calls.filter(([command]) => command === 'desktop_app_window_open')).toHaveLength(0);
            await vi.waitFor(() => expect(invoke).toHaveBeenCalledWith('desktop_app_window_ready', undefined));
            expect(boundary.mirrors).toEqual([]);
        } finally { await screen.unmount(); }
    });

    it('keeps the detached right pane rendered when reopening Browser and switching tabs', async () => {
        const { PaneTabDestination } = await import('../panes/PaneTabDestination');
        const { useOpenPaneDestinationWindow } = await import('../panes/useOpenPaneDestinationWindow');
        const { selectedPaneDestinationTabKey, selectedPaneDestinationResourceId } = await import('../panes/model/selectedPaneDestination');
        const { paneUiState } = await import('@/sync/domains/state/filePaneUiState');
        const desktopHost = await import('@/utils/platform/desktopHost');
        const { sameStrictJsonValue } = await import('@happier-dev/protocol/json/strictJsonValue');
        type AppWindowRecord = import('@/desktop/window/appWindowBoot').AppWindowRecord;

        boundary.platform = 'web'; boundary.pathname = '/desktop/window'; boundary.params = {};
        const home = await upsertServerProfile({ serverUrl: 'https://detached-pane.example.test', name: 'Destination', source: 'manual' });
        const scopeId = createSessionPaneScopeId('detached-pane-session', home.id);
        const tabKey = selectedPaneDestinationTabKey('right');
        const resourceId = (id: string) => selectedPaneDestinationResourceId({ kind: 'builtin', id });
        let record: AppWindowRecord = { windowId: 'detached-pane', accountId: 'alice', homeId: home.id, layoutId: 'detached-pane-layout',
            selectedAddress: { kind: 'paneTab', layoutId: 'source-layout', scopeId, tabKey, resourceId: resourceId('browser') } };
        let ready = false;
        const listeners = new Map<string, number>();
        const host: ReturnType<typeof createDesktopHostInternals> = createDesktopHostInternals(({ command, args }) => {
            if (command === 'plugin:event|listen' && typeof args.event === 'string' && typeof args.handler === 'number') {
                listeners.set(args.event, args.handler);
                return args.handler;
            }
            if (command === 'desktop_host_get_availability') return { activity: { kind: 'available' }, pet: { kind: 'available' }, windows: { kind: 'available' } };
            if (command === 'desktop_app_window_read') return record;
            if (command === 'desktop_app_window_restore') return [record];
            if (command === 'desktop_app_window_placement') return { frame: null, previousFrame: null, workArea: null };
            if (command === 'desktop_get_window_chrome_policy') return { strategy: 'none' };
            if (command === 'desktop_app_window_ready') {
                ready = !args.failure;
                host.deliver(listeners.get('desktopAppWindow://lifecycle')!, { payload: { kind: 'ready', windowId: record.windowId } });
            }
            if (command === 'desktop_app_window_open') {
                const next = args.record as AppWindowRecord;
                // Tauri keeps readiness and skips record publication for an equal record.
                if (!sameStrictJsonValue(next, record, { omitUndefinedObjectMembers: true })) {
                    ready = false;
                    record = next;
                    host.deliver(listeners.get('desktopAppWindow://record')!, { payload: record });
                }
                return { windowId: record.windowId, ready, reused: true };
            }
            return null;
        });
        installBrowserBoundary({ location: { pathname: '/desktop/window', search: '', hash: '' },
            sessionStorage: globalThis.sessionStorage, history: { state: null, pushState() {}, replaceState() {}, go() {} },
            __TAURI_EVENT_PLUGIN_INTERNALS__: { unregisterListener: (event: string) => listeners.delete(event) },
            __TAURI_INTERNALS__: { ...host.internals, metadata: { currentWindow: { label: 'destination_detached-pane' } } } });
        // Other tests in this realm can have already cached non-desktop availability.
        const availability = vi.spyOn(desktopHost, 'getDesktopHostAvailability')
            .mockImplementation(() => desktopHost.invokeDesktopHost('desktop_host_get_availability'));
        onTestFinished(() => { availability.mockRestore(); });
        await setActiveServer({ serverId: home.id, scope: 'tab' });
        boundary.scope = { serverId: home.id, accountId: 'alice' };
        const catalog = resolveCompactAppDestinations({ pages: [], builtins: { externalSessions: false, inbox: false, workflows: false, friends: false } });
        let pane!: ReturnType<typeof useAppPaneContext>;
        let open!: ReturnType<typeof useOpenPaneDestinationWindow>;
        function SourcePane() {
            pane = useAppPaneContext();
            open = useOpenPaneDestinationWindow();
            return null;
        }
        const renderWorkspace = (showDestination: boolean) => <AppPaneProvider><AppWindowWorkspace catalog={catalog}>
            <SourcePane />{showDestination && <DesktopDestinationWindow />}
        </AppWindowWorkspace></AppPaneProvider>;
        const screen = await renderScreen(renderWorkspace(false));
        try {
            await vi.waitFor(() => expect(pane).toBeDefined());
            await act(async () => {
                pane.dispatch({ type: 'openRight', scopeId, tabId: 'browser' });
                pane.dispatch({ type: 'setSelectedPanePresentation', scopeId, tabKey, presentation: { windowId: record.windowId } });
            });
            await screen.update(renderWorkspace(true));
            await vi.waitFor(() => expect(ready).toBe(true));
            const shownResource = () => screen.root.findAllByType(PaneTabDestination).map(node => node.props.restoredTabKey);
            expect(shownResource()).toEqual([resourceId('browser')]);
            for (const [step, id] of ['browser', 'browser', 'files', 'browser'].entries()) {
                await act(async () => {
                    const outcome = await open(scopeId, tabKey, () => {
                        pane.dispatch({ type: 'selectRightDestination', scopeId, destination: { kind: 'builtin', id } });
                    });
                    expect(outcome, `step ${step + 1} selects ${id}`).toEqual({ ok: true });
                });
                await vi.waitFor(() => expect(shownResource(), `detached ${id} pane remains visible after selection`).toEqual([resourceId(id)]));
                expect(ready).toBe(true);
            }
        } finally {
            host.deliver(listeners.get('desktopAppWindow://records')!, { payload: [] });
            await screen.unmount();
            paneUiState.remove(scopeId);
        }
    });

    it('reports a hidden presentation failure without mounting a Session over unreadable retained drafts', async () => {
        boundary.platform = 'web'; boundary.pathname = '/desktop/window'; boundary.params = {};
        const home = await upsertServerProfile({ serverUrl: 'https://draft-failure-window.example.test', name: 'Destination', source: 'manual' });
        const record = { windowId: 'draft-failure', accountId: 'alice', homeId: home.id, layoutId: 'draft-failure-layout',
            selectedAddress: { kind: 'session' as const, sessionId: 'unreadable-session' } };
        const callbacks = new Map<number, (event: { payload: unknown }) => void>();
        const invoke = vi.fn(async (command: string, args?: Record<string, unknown>) => {
            if (command === 'plugin:event|listen' && typeof args?.event === 'string' && typeof args.handler === 'number') {
                nativeWindow.handlers.set(args.event, callbacks.get(args.handler)!); return args.handler;
            }
            if (command === 'plugin:event|unlisten' && typeof args?.event === 'string') { nativeWindow.handlers.delete(args.event); return null; }
            if (command === 'desktop_app_window_read') return record;
            if (command === 'desktop_host_get_availability') return { activity: { kind: 'available' }, pet: { kind: 'available' }, windows: { kind: 'available' } };
            if (command === 'desktop_app_window_restore') return [record];
            if (command === 'desktop_get_window_chrome_policy') return { strategy: 'none' };
            return null;
        });
        installBrowserBoundary({ location: { href: 'https://app.test/desktop/window', pathname: '/desktop/window', search: '', hash: '' },
            sessionStorage: globalThis.sessionStorage, history: { state: null, pushState() {}, replaceState() {}, go() {} },
            __TAURI_EVENT_PLUGIN_INTERNALS__: { unregisterListener: (event: string) => nativeWindow.handlers.delete(event) },
            __TAURI_INTERNALS__: { invoke, metadata: { currentWindow: { label: 'destination_draft-failure' } },
                transformCallback: (callback: (event: { payload: unknown }) => void) => {
                    const id = callbacks.size + 1; callbacks.set(id, callback); return id;
                } } });
        await setActiveServer({ serverId: home.id, scope: 'tab' });
        boundary.scope = { serverId: home.id, accountId: 'alice' };
        const storageKey = `session-drafts-repository-v1:${serverAccountScopeKeySuffix(boundary.scope)}`;
        getPersistenceStorage().set(storageKey, '{"unreadableRetainedContent":true}');
        const catalog = resolveCompactAppDestinations({ pages: [], builtins: { externalSessions: false, inbox: false, workflows: false, friends: false } });
        const screen = await renderScreen(<AppWindowWorkspace catalog={catalog}><DesktopDestinationWindow /></AppWindowWorkspace>);
        try {
        await vi.waitFor(() => expect(invoke).toHaveBeenCalledWith('desktop_app_window_ready', { failure: 'presentation_unavailable' }));
        expect(invoke).not.toHaveBeenCalledWith('desktop_app_window_ready', undefined);
        expect(getPersistenceStorage().getString(storageKey)).toBe('{"unreadableRetainedContent":true}');
        } finally {
            await screen.unmount();
            await vi.waitFor(() => expect([...nativeWindow.handlers.keys()].filter(event => event.startsWith('desktopAppWindow://'))).toEqual([]));
        }
    });
    it('restores the destination layout and navigates locally without rewriting its native boot route', async () => {
        boundary.platform = 'web'; boundary.pathname = '/desktop/window'; boundary.params = {};
        const location = { pathname: '/desktop/window', search: '', hash: '' };
        const pushState = vi.fn(); const replaceState = vi.fn();
        installBrowserBoundary({ location, history: { state: null, pushState, replaceState, go() {} },
            sessionStorage: { getItem: () => 'different-main-layout' } });
        const catalog = resolveCompactAppDestinations({ pages: [], builtins: { externalSessions: false, inbox: false, workflows: false, friends: false } });
        const initialTarget = { kind: 'session', params: { id: 'A1', serverId: 'home-a', accountId: 'alice' } };
        const retained = createWorkspaceState({ id: 'saved-tab', target: initialTarget, preview: false, pinned: false });
        boundary.layouts = { [workspaceLayoutScopeKey({ ...boundary.scope, windowId: 'destination-layout' })]: serializeWorkspaceLayout(retained) };
        const record = { windowId: 'destination-id', accountId: 'alice', homeId: 'home-a', layoutId: 'destination-layout', selectedAddress: { kind: 'session' as const, sessionId: 'A1' } };
        const screen = await renderScreen(<WorkspaceProvider enabled appWindow={{ record, initialTarget }} catalog={catalog}>
            {navigation => React.createElement('WorkspaceOwner', { navigation })}
        </WorkspaceProvider>);
        const navigation = () => screen.root.findByType('WorkspaceOwner').props.navigation as WorkspaceNavigationContextValue;
        expect(navigation().active).toBe(true);
        expect(navigation().state.tabs['saved-tab']?.target).toEqual(initialTarget);
        await act(async () => { navigation().navigationForTab('saved-tab').push('/session/A2?serverId=home-a'); });
        expect(navigation().state.tabs['saved-tab']?.target.params.id).toBe('A2');
        expect(pushState).not.toHaveBeenCalled();
        expect(replaceState).not.toHaveBeenCalled();
        expect(boundary.mirrors).toEqual([]);
        expect(location.pathname).toBe('/desktop/window');
        expect(parseWorkspaceLayout(boundary.layouts[workspaceLayoutScopeKey({ ...boundary.scope, windowId: 'destination-layout' })])?.tabs['saved-tab']?.target.params.id).toBe('A2');
    });
    it.each([['ios', false], ['android', false], ['ios', true]] as const)(
        'keeps offline authenticated %s navigation usable without admitting private tabs (tablet=%s)', async (platform, tablet) => {
        const { activateStorageAccountScope } = await import('@/dev/testkit/runtime/storageRuntime');
        const { captureActiveServerAccountScopeLifetime, retireActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
        boundary.platform = platform; boundary.tablet = tablet; boundary.pathname = '/'; boundary.params = {};
        const runtime = await activateStorageAccountScope(boundary.scope, storage);
        const lifetime = captureActiveServerAccountScopeLifetime();
        if (!lifetime) throw new Error('Expected locally restored Account');
        boundary.dataReady = false;
        const retained = createWorkspaceState({ id: 'private-tab', target: { kind: 'session', params: { id: 'private-session' } }, pinned: true, preview: false });
        boundary.layouts = { [workspaceLayoutScopeKey({ ...boundary.scope, windowId: 'main' })]: serializeWorkspaceLayout(retained) };
        const savedLayouts = boundary.layouts;
        const value = {
            interactionEnabled: false, pluginBrowserProjection: null, phase: 'current' as const,
            machineId: null, serverId: 'home-a', platform: 'web' as const, accountLifetime: lifetime,
            clientExecutableActivation: { status: 'ready' as const }, reloadClientExecutables: () => {},
            reloadConnectedAccountProjection: () => {}, pluginUiProjection: EMPTY_PLUGIN_UI_PROJECTION,
        };
        const SettingsBody = () => React.createElement('OfflineConnectionRecovery');
        function Home() {
            return React.createElement('OfflineHomeNavigator', { recover: () => installedRouter.push('/settings/server') });
        }
        function Settings() { return <WorkspaceRouteEntry Body={SettingsBody} />; }
        const context = getMockContext({
            _layout: () => <WorkspaceAppShellProvider><WorkspaceRecordProbe /><ColdAccountStack /></WorkspaceAppShellProvider>,
            index: Home,
            'settings/server': Settings,
        });
        // Vitest loads Expo's browser history adapter even for this native app-shell fixture.
        installBrowserBoundary({ location: { pathname: '/', search: '', hash: '' },
            history: { state: null, replaceState() {}, pushState() {}, go() {} } });
        const render = () => <AppShellPluginUiProjectionValueProvider value={value}>
            <ExpoRoot context={context} location={new URL('https://happier.test/')} />
        </AppShellPluginUiProjectionValueProvider>;
        const screen = await renderScreen(render());
        try {
            // Expo publishes the native URL as its stack moves to the recovery route.
            boundary.pathname = '/settings/server';
            await act(async () => { screen.tree.findByType('OfflineHomeNavigator' as never).props.recover(); });
            expect(screen.tree.findAllByType('OfflineConnectionRecovery' as never)).toHaveLength(1);
            const navigation = screen.tree.findByType('WorkspaceOwner' as never).props.navigation as WorkspaceNavigationContextValue;
            expect(navigation.active).toBe(false);
            expect(navigation.state.tabs['private-tab']).toBeUndefined();
            expect(boundary.layouts).toEqual(savedLayouts);
            expect(storage.getState().isDataReady).toBe(false);
            await act(async () => { retireActiveServerAccountScopeLifetime(); });
            await screen.update(render());
            expect(screen.tree.findAllByType('OfflineConnectionRecovery' as never)).toHaveLength(0);
            expect(screen.tree.findAllByType('WorkspaceOwner' as never)).toHaveLength(0);
            expect(boundary.layouts).toEqual(savedLayouts);
        } finally { await screen.unmount(); runtime.dispose(); }
    });

    it('retains the nested Settings child when its URL mirror becomes a ready workspace', async () => {
        boundary.platform = 'web'; boundary.pathname = '/settings/server/add'; boundary.params = {};
        boundary.dataReady = false;
        installBrowserBoundary({ location: { pathname: boundary.pathname, search: '', hash: '' },
            history: { state: null, replaceState() {}, pushState() {}, go() {} }, sessionStorage: { getItem: () => 'join' } });
        const catalog = resolveCompactAppDestinations({ pages: [], builtins: { externalSessions: false, inbox: false, workflows: false, friends: false } });
        function Overview() { return React.createElement('JoinSettingsOverview'); }
        function AddHome() { return React.createElement('JoinAddHomeForm'); }
        function Mirror() { return <ColdAccountStack />; }
        function Settings() { return <WorkspaceRouteEntry Body={Overview} mirror={<Mirror />} />; }
        const context = getMockContext({
            _layout: () => <ColdAccountStack />,
            'settings/server/_layout': Settings,
            'settings/server/index': Overview,
            'settings/server/add': AddHome,
        });
        const render = () => <WorkspaceProvider enabled catalog={catalog}>
            <ExpoRoot context={context} location={new URL('https://happier.test/settings/server/add')} />
        </WorkspaceProvider>;
        const screen = await renderScreen(render());
        try {
            expect(screen.tree.findAllByType('JoinAddHomeForm' as never)).toHaveLength(1);
            boundary.dataReady = true;
            await screen.update(render());
            expect(screen.tree.findAllByType('JoinAddHomeForm' as never)).toHaveLength(1);
            expect(screen.tree.findAllByType('JoinSettingsOverview' as never)).toHaveLength(0);
        } finally { await screen.unmount(); }
    });

    it.each([1440, 390])('keeps the opened Doc through cold Account establishment and readmission (width=%s)', async (width) => {
        const { activateStorageAccountScope } = await import('@/dev/testkit/runtime/storageRuntime');
        const { captureActiveServerAccountScopeLifetime, retireActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
        const scope = boundary.scope;
        boundary.platform = 'web';
        boundary.width = width;
        onTestFinished(() => { boundary.width = 800; });
        boundary.pathname = '/artifacts/cold-doc';
        boundary.params = { id: 'cold-doc' };
        boundary.dataReady = false;
        const savedHome = createWorkspaceState({ id: 'saved-home', target: { kind: 'sessions', params: {} }, pinned: true, preview: false });
        boundary.layouts = { [workspaceLayoutScopeKey({ ...scope, windowId: 'main' })]: serializeWorkspaceLayout(savedHome) };
        storage.setState({ profileScope: null });
        retireActiveServerAccountScopeLifetime();
        const location = { pathname: boundary.pathname, search: '', hash: '' };
        const writtenPaths: string[] = [];
        const history = {
            state: null as unknown,
            replaceState(state: unknown, _unused: string, href?: string | URL | null) {
                this.state = state;
                if (!href) return;
                location.pathname = new URL(href, 'https://happier.test').pathname;
                writtenPaths.push(location.pathname);
            },
            pushState(state: unknown, unused: string, href?: string | URL | null) { this.replaceState(state, unused, href); },
            go() {},
        };
        installBrowserBoundary({ innerWidth: width, location, history, sessionStorage: { getItem: () => 'main' } });
        const routes: string[] = [];
        function Home() { return React.createElement('ColdAccountHome'); }
        function Doc() { return React.createElement('ColdAccountDoc'); }
        function App() {
            const state = useRootNavigationState();
            const navigation = useNavigationContainerRef();
            React.useEffect(() => {
                const readLeaf = (): Readonly<{ name: string }> | undefined => navigation.getCurrentRoute();
                const leaf = readLeaf();
                if (leaf) routes.push(leaf.name);
            }, [navigation, state]);
            // The Account provider sits above the file-based root Stack in the app.
            return <WorkspaceAppShellProvider><ColdAccountStack /></WorkspaceAppShellProvider>;
        }
        const context = getMockContext({
            _layout: App,
            '(app)/_layout': () => <ColdAccountStack />,
            '(app)/index': Home,
            '(app)/artifacts/[id]': Doc,
        });
        const value = {
            interactionEnabled: false, pluginBrowserProjection: null, phase: 'current' as const,
            machineId: null, serverId: 'home-a', platform: 'web' as const,
            clientExecutableActivation: { status: 'ready' as const }, reloadClientExecutables: () => {},
            reloadConnectedAccountProjection: () => {}, pluginUiProjection: EMPTY_PLUGIN_UI_PROJECTION,
        };
        const render = (accountLifetime: ReturnType<typeof captureActiveServerAccountScopeLifetime>, ready = true) => (
            <AppShellPluginUiProjectionValueProvider declarationReady={ready} value={{ ...value, accountLifetime }}>
                <ExpoRoot context={context} location={new URL('https://happier.test/artifacts/cold-doc')} />
            </AppShellPluginUiProjectionValueProvider>
        );
        const screen = await renderScreen(render(null));
        const runtime: { current: Awaited<ReturnType<typeof activateStorageAccountScope>> | null } = { current: null };
        try {
            // The first profile can be retired by the supplied-Home refresh before core
            // readiness. Registering its navigator early loses the parsed child on withdrawal.
            await act(async () => { runtime.current = await activateStorageAccountScope(scope, storage); });
            const first = captureActiveServerAccountScopeLifetime();
            await screen.update(render(first));
            await act(async () => { retireActiveServerAccountScopeLifetime(); storage.setState({ profileScope: null }); });
            await screen.update(render(first, false));
            expect(screen.tree.findAllByType('ColdAccountDoc' as never)).toHaveLength(0);
            await act(async () => { runtime.current?.dispose(); runtime.current = await activateStorageAccountScope(scope, storage); });
            const current = captureActiveServerAccountScopeLifetime();
            await screen.update(render(current, false));
            await act(async () => { boundary.dataReady = true; });
            await screen.update(render(current));
            expect(screen.tree.findAllByType('ColdAccountDoc' as never)).toHaveLength(1);
            expect(screen.tree.findAllByType('ColdAccountHome' as never)).toHaveLength(0);

            expect(location.pathname).toBe('/artifacts/cold-doc');

            // A second publication can withdraw the applied lifetime while the old
            // core-ready value is still visible. The registered stack had the Doc open.
            await act(async () => { retireActiveServerAccountScopeLifetime(); storage.setState({ profileScope: null }); });
            await screen.update(render(null, false));
            expect(screen.tree.findAllByType('ColdAccountDoc' as never)).toHaveLength(0);
            expect(location.pathname).toBe('/artifacts/cold-doc');
            await act(async () => { runtime.current?.dispose(); runtime.current = await activateStorageAccountScope(scope, storage); });
            await screen.update(render(captureActiveServerAccountScopeLifetime()));
            expect(screen.tree.findAllByType('ColdAccountDoc' as never)).toHaveLength(1);
            expect(screen.tree.findAllByType('ColdAccountHome' as never)).toHaveLength(0);
            expect(routes).not.toContain('index');
            expect(location.pathname).toBe('/artifacts/cold-doc');
            expect(writtenPaths).not.toContain('/');
        } finally { await screen.unmount(); runtime.current?.dispose(); }
    });

    it.each(['push', 'replace'] as const)('navigates a hosted entry Home destination in its current tab with %s', async method => {
        boundary.platform = 'web'; boundary.pathname = '/settings/server/add'; boundary.params = {};
        const location = { pathname: boundary.pathname, search: '', hash: '' };
        const entries = [location.pathname];
        const visit = (href?: string | URL | null) => {
            if (!href) return;
            const url = new URL(href, 'https://workspace.test');
            location.pathname = url.pathname; location.search = url.search;
        };
        const history = { state: null as unknown,
            replaceState(state: unknown, _unused: string, href?: string | URL | null) {
                this.state = state;
                visit(href);
                entries[entries.length - 1] = location.pathname;
            },
            pushState(state: unknown, _unused: string, href: string) {
                this.state = state;
                visit(href);
                entries.push(location.pathname);
            },
            go() {},
        };
        installBrowserBoundary({ location, history, sessionStorage: { getItem: () => 'main' } });
        const catalog = resolveCompactAppDestinations({ pages: [], builtins: { externalSessions: false, inbox: false, workflows: false, friends: false } });
        const screen = await renderScreen(<WorkspaceProvider enabled={false} entry catalog={catalog}>
            {navigation => React.createElement('WorkspaceOwner', { navigation })}
        </WorkspaceProvider>);
        const navigation = () => screen.root.findByType('WorkspaceOwner').props.navigation as WorkspaceNavigationContextValue;
        const before = navigation().state;
        const tabId = before.groups[before.focusedGroupId].activeTabId;
        await act(async () => { navigation().navigationForTab(tabId)[method]('/settings/server/home-a'); });
        expect(location.pathname).toBe('/settings/server/home-a');
        expect(navigation().state.groups[before.focusedGroupId].activeTabId).toBe(tabId);
        expect(Object.keys(navigation().state.tabs)).toEqual(Object.keys(before.tabs));
        expect(hrefForDestinationRef(catalog, navigation().state.tabs[tabId].target)).toBe('/settings/server/home-a');
        expect(entries).toEqual(method === 'push'
            ? ['/settings/server/add', '/settings/server/home-a'] : ['/settings/server/home-a']);
    });

    it('writes a params-only change to the browser URL without an Expo navigator update', async () => {
        boundary.platform = 'web'; boundary.pathname = '/session/A1'; boundary.params = { serverId: 'home-a' };
        const location = { pathname: boundary.pathname, search: '?serverId=home-a', hash: '' };
        const writes: string[] = [];
        const visit = (href?: string | URL | null) => {
            if (!href) return;
            const url = new URL(href, 'https://workspace.test');
            location.pathname = url.pathname; location.search = url.search;
            writes.push(`${url.pathname}${url.search}`);
        };
        const history = { state: null as unknown,
            replaceState(state: unknown, _unused: string, href?: string | URL | null) { this.state = state; visit(href); },
            pushState(state: unknown, _unused: string, href: string) { this.state = state; visit(href); },
            go() {},
        };
        installBrowserBoundary({ location, history, sessionStorage: { getItem: () => 'main' } });
        const catalog = resolveCompactAppDestinations({ pages: [], builtins: { externalSessions: false, inbox: false, workflows: false, friends: false } });
        const screen = await renderScreen(<WorkspaceProvider enabled catalog={catalog}>
            {navigation => React.createElement('WorkspaceOwner', { navigation })}
        </WorkspaceProvider>);
        const navigation = () => screen.root.findByType('WorkspaceOwner').props.navigation as WorkspaceNavigationContextValue;
        const state = navigation().state;
        const tabId = state.groups[state.focusedGroupId].activeTabId;
        boundary.mirrors = []; writes.length = 0;
        await act(async () => { navigation().navigationForTab(tabId).setParams!({ right: 'files' }); });
        expect(writes.at(-1)).toBe('/session/A1?serverId=home-a&right=files');
        expect(navigation().state.tabs[tabId].target.params.right).toBe('files');
        expect(boundary.mirrors).toEqual([]);
        // Another hosted route pattern writes the browser URL; Expo's navigator stays a mirror (P03 ORCH W1).
        await act(async () => { navigation().navigationForTab(tabId).replace('/session/A1/files?serverId=home-a'); });
        expect(writes.at(-1)).toMatch(/^\/session\/A1\/files\?/);
        expect(boundary.mirrors).toEqual([]);
    });

    it('keeps operation and path readers still through a params-only Session pane write', async () => {
        boundary.platform = 'web'; boundary.pathname = '/session/A1'; boundary.params = { serverId: 'home-a' };
        const location = { pathname: boundary.pathname, search: '?serverId=home-a', hash: '' };
        const visit = (href?: string | URL | null) => {
            if (!href) return;
            const url = new URL(href, 'https://workspace.test');
            location.pathname = url.pathname; location.search = url.search;
        };
        const history: { state: unknown } & Pick<History, 'replaceState' | 'pushState' | 'go'> = { state: null,
            replaceState(state: unknown, _unused: string, href?: string | URL | null) { this.state = state; visit(href); },
            pushState(state: unknown, _unused: string, href: string) { this.state = state; visit(href); },
            go() {},
        };
        installBrowserBoundary({ location, history, sessionStorage: { getItem: () => 'main' } });
        const catalog = resolveCompactAppDestinations({ pages: [], builtins: { externalSessions: false, inbox: false, workflows: false, friends: false } });
        // What the shell's narrow readers take from the workspace (a back step, a reuse lookup, a pane dispatch) and the
        // route's path. A Session side tab writes `right=` into its tab and the URL; none of these facts changes.
        const renders = { back: 0, find: 0, dispatch: 0, path: 0 };
        const selectBack = (value: WorkspaceNavigationContextValue | null) => value?.registerBackStep;
        const selectFind = (value: WorkspaceNavigationContextValue | null) => value?.findOpenHref;
        const selectDispatch = (value: WorkspaceNavigationContextValue | null) => value?.dispatch;
        function BackStepReader() { useOptionalWorkspaceNavigation(selectBack); renders.back++; return null; }
        function ReuseReader() { useOptionalWorkspaceNavigation(selectFind); renders.find++; return null; }
        function DispatchReader() { useOptionalWorkspaceNavigation(selectDispatch); renders.dispatch++; return null; }
        function PathReader() { useCurrentRoutePathname(); renders.path++; return null; }
        const readers = <><BackStepReader /><ReuseReader /><DispatchReader /><PathReader /></>;
        const screen = await renderScreen(<WorkspaceProvider enabled catalog={catalog}>
            {navigation => <>{React.createElement('WorkspaceOwner', { navigation })}{readers}</>}
        </WorkspaceProvider>);
        const navigation = () => screen.root.findByType('WorkspaceOwner').props.navigation as WorkspaceNavigationContextValue;
        const state = navigation().state;
        const tabId = state.groups[state.focusedGroupId].activeTabId;
        const before = { ...renders };
        for (const right of ['files', 'git', 'files']) {
            await act(async () => { navigation().navigationForTab(tabId).setParams!({ right }); });
        }
        expect(navigation().state.tabs[tabId].target.params.right).toBe('files');
        expect(renders).toEqual(before);
    });

    it('switches between Sessions with one browser write and no Expo navigator update, keeping back/forward', async () => {
        boundary.platform = 'web'; boundary.pathname = '/session/A1'; boundary.params = { id: 'A1', serverId: 'home-a' };
        boundary.segments = ['(app)', 'session', '[id]']; onTestFinished(() => { boundary.segments = null; });
        const location = { pathname: boundary.pathname, search: '?serverId=home-a', hash: '' };
        const entries: Array<{ state: unknown; href: string }> = [{ state: null, href: '/session/A1?serverId=home-a' }];
        let index = 0;
        const writes: string[] = [];
        const show = (href: string) => {
            const url = new URL(href, 'https://workspace.test');
            location.pathname = url.pathname; location.search = url.search;
        };
        const history = {
            get state() { return entries[index]!.state; },
            replaceState(state: unknown, _unused: string, href?: string | URL | null) {
                const next = href ? String(href) : entries[index]!.href;
                entries[index] = { state, href: next }; show(next); writes.push(`replace ${next}`);
            },
            pushState(state: unknown, _unused: string, href: string) {
                entries.splice(index + 1, entries.length, { state, href }); index += 1; show(href); writes.push(`push ${href}`);
            },
            go(delta: number) {
                index += delta; show(entries[index]!.href);
                window.dispatchEvent(Object.assign(new Event('popstate'), { state: entries[index]!.state }));
            },
        };
        installBrowserBoundary({ location, history, sessionStorage: { getItem: () => 'main' } });
        const catalog = resolveCompactAppDestinations({ pages: [], builtins: { externalSessions: false, inbox: false, workflows: false, friends: false } });
        const routes: Array<Readonly<{ pathname: string; id: unknown }>> = [];
        function CurrentRouteReader() {
            const pathname = useCurrentRoutePathname();
            const params = useCurrentRouteParams<{ id?: string }>();
            routes.push({ pathname, id: params.id });
            return null;
        }
        const screen = await renderScreen(<WorkspaceProvider enabled catalog={catalog}>
            {navigation => <>{React.createElement('WorkspaceOwner', { navigation })}<CurrentRouteReader /></>}
        </WorkspaceProvider>);
        const navigation = () => screen.root.findByType('WorkspaceOwner').props.navigation as WorkspaceNavigationContextValue;
        boundary.mirrors = []; writes.length = 0;

        await act(async () => { navigation().openHref('/session/A2?serverId=home-a'); });
        // The workspace adds one browser entry; Expo's mirror keeps its same-pattern route.
        expect(writes.filter(write => write.startsWith('push '))).toEqual(['push /session/A2?serverId=home-a']);
        expect(`${location.pathname}${location.search}`).toBe('/session/A2?serverId=home-a');
        expect(boundary.mirrors).toEqual([]);
        expect(routes.at(-1)).toEqual({ pathname: '/session/A2', id: 'A2' });

        await act(async () => { history.go(-1); });
        expect(`${location.pathname}${location.search}`).toBe('/session/A1?serverId=home-a');
        expect(routes.at(-1)).toEqual({ pathname: '/session/A1', id: 'A1' });
        await act(async () => { history.go(1); });
        expect(routes.at(-1)).toEqual({ pathname: '/session/A2', id: 'A2' });
        const focused = navigation().state;
        expect(focused.tabs[focused.groups[focused.focusedGroupId].activeTabId].target.params.id).toBe('A2');
        expect(boundary.mirrors).toEqual([]);
    });

    it('paints the press before it renders the opened Session: the destination commits after the urgent update', async () => {
        // P03-JOURNEYS-3: an open rendered the whole Session view in the press's synchronous commit (184–304 ms
        // input-to-paint live), so neither the press feedback nor the destination's reads could leave before it.
        boundary.platform = 'web'; boundary.pathname = '/session/A1'; boundary.params = { id: 'A1', serverId: 'home-a' };
        boundary.segments = ['(app)', 'session', '[id]']; onTestFinished(() => { boundary.segments = null; });
        const location = { pathname: boundary.pathname, search: '?serverId=home-a', hash: '' };
        const entries: Array<{ state: unknown; href: string }> = [{ state: null, href: '/session/A1?serverId=home-a' }];
        let index = 0;
        const show = (href: string) => { const url = new URL(href, 'https://workspace.test'); location.pathname = url.pathname; location.search = url.search; };
        const history = {
            get state() { return entries[index]!.state; },
            replaceState(state: unknown, _unused: string, href?: string | URL | null) {
                const next = href ? String(href) : entries[index]!.href; entries[index] = { state, href: next }; show(next);
            },
            pushState(state: unknown, _unused: string, href: string) { entries.splice(index + 1, entries.length, { state, href }); index += 1; show(href); },
            go(delta: number) { index += delta; show(entries[index]!.href); },
        };
        installBrowserBoundary({ location, history, sessionStorage: { getItem: () => 'main' } });
        const catalog = resolveCompactAppDestinations({ pages: [], builtins: { externalSessions: false, inbox: false, workflows: false, friends: false } });
        const pressed = { current: null as null | ((value: boolean) => void) };
        const commits: Array<Readonly<{ pressed: boolean; session: unknown }>> = [];
        function PressAndDestination(props: Readonly<{ navigation: WorkspaceNavigationContextValue }>) {
            const [isPressed, setPressed] = React.useState(false);
            pressed.current = setPressed;
            const state = props.navigation.state;
            const session = state.tabs[state.groups[state.focusedGroupId].activeTabId].target.params.id;
            React.useLayoutEffect(() => { commits.push({ pressed: isPressed, session }); });
            return null;
        }
        const screen = await renderScreen(<WorkspaceProvider enabled catalog={catalog}>
            {navigation => <>{React.createElement('WorkspaceOwner', { navigation })}<PressAndDestination navigation={navigation} /></>}
        </WorkspaceProvider>);
        const navigation = () => screen.root.findByType('WorkspaceOwner').props.navigation as WorkspaceNavigationContextValue;
        commits.length = 0;
        await act(async () => {
            pressed.current!(true);
            navigation().openHref('/session/A2?serverId=home-a');
        });
        expect(commits[0]).toEqual({ pressed: true, session: 'A1' });
        expect(commits.at(-1)).toEqual({ pressed: true, session: 'A2' });
    });

    it.each(['/session/A1?serverId=home-a', '/'])('moves from %s to another hosted route pattern with no Expo navigator update, and every current-route reader follows', async initialHref => {
        const initialUrl = new URL(initialHref, 'https://workspace.test');
        boundary.platform = 'web'; boundary.pathname = initialUrl.pathname;
        boundary.params = initialUrl.search ? { id: 'A1', serverId: 'home-a' } : {};
        boundary.segments = initialUrl.search ? ['(app)', 'session', '[id]'] : ['(app)'];
        onTestFinished(() => { boundary.segments = null; });
        const location = { pathname: boundary.pathname, search: initialUrl.search, hash: '' };
        const entries: Array<{ state: unknown; href: string }> = [{ state: null, href: initialHref }];
        let index = 0;
        const show = (href: string) => {
            const url = new URL(href, 'https://workspace.test');
            location.pathname = url.pathname; location.search = url.search;
        };
        const history = {
            get state() { return entries[index]!.state; },
            replaceState(state: unknown, _unused: string, href?: string | URL | null) {
                const next = href ? String(href) : entries[index]!.href;
                entries[index] = { state, href: next }; show(next);
            },
            pushState(state: unknown, _unused: string, href: string) {
                entries.splice(index + 1, entries.length, { state, href }); index += 1; show(href);
            },
            go(delta: number) {
                index += delta; show(entries[index]!.href);
                window.dispatchEvent(Object.assign(new Event('popstate'), { state: entries[index]!.state }));
            },
        };
        installBrowserBoundary({ location, history, sessionStorage: { getItem: () => 'main' } });
        const catalog = resolveCompactAppDestinations({ pages: [], builtins: { externalSessions: false, inbox: false, workflows: false, friends: false } });
        const seen: Record<'shell' | 'hosted', Array<Readonly<{ pathname: string; segments: string }>>> = { shell: [], hosted: [] };
        function CurrentRouteReader(props: Readonly<{ at: 'shell' | 'hosted' }>) {
            seen[props.at].push({ pathname: useCurrentRoutePathname(), segments: useCurrentRouteSegments().join('/') });
            return null;
        }
        const screen = await renderScreen(<>
            <CurrentRouteReader at="shell" />
            <WorkspaceProvider enabled catalog={catalog}>
                {navigation => <>{React.createElement('WorkspaceOwner', { navigation })}<CurrentRouteReader at="hosted" /></>}
            </WorkspaceProvider>
        </>);
        const navigation = () => screen.root.findByType('WorkspaceOwner').props.navigation as WorkspaceNavigationContextValue;
        boundary.mirrors = [];

        await act(async () => { navigation().openHref('/machines'); });
        // The browser URL moved; Expo's navigator (a URL mirror while the workspace hosts the route) did not.
        expect({ url: location.pathname, mirrors: boundary.mirrors, shell: seen.shell.at(-1), hosted: seen.hosted.at(-1) }).toEqual({
            url: '/machines', mirrors: [],
            shell: { pathname: '/machines', segments: 'machines' }, hosted: { pathname: '/machines', segments: 'machines' },
        });

        await act(async () => { history.go(-1); });
        expect({ mirrors: boundary.mirrors, shell: seen.shell.at(-1)?.pathname, hosted: seen.hosted.at(-1)?.pathname })
            .toEqual({ mirrors: [], shell: initialUrl.pathname, hosted: initialUrl.pathname });
        const state = navigation().state;
        const selected = state.tabs[state.groups[state.focusedGroupId].activeTabId];
        expect(hrefForDestinationRef(catalog, selected.target)).toBe(initialHref);
    });

    it.each([
        { source: { pluginId: 'happier.posthog', localId: 'posthog-error-tracking' }, kindId: 'error-issue',
            collisionScope: 'posthog:https://127.0.0.1:42851:00000000-0000-4000-8000-0000000000d1',
            entryId: '00000000-0000-4000-8000-000000000001' },
        { source: { pluginId: 'happier.sentry', localId: 'sentry-issues' }, kindId: 'error-issue',
            collisionScope: 'https://127.0.0.1:33087\u001f42', entryId: '101' },
    ])('preserves the $source.pluginId entry through the hosted root-to-detail location settlement', async entryRef => {
        boundary.platform = 'web';
        boundary.pathname = '/plugins/happier.triage/triage';
        boundary.segments = ['plugins', '[pluginId]', '[localId]'];
        boundary.params = { pluginId: 'happier.triage', localId: 'triage' };
        const location = { pathname: boundary.pathname, search: '', hash: '' };
        const show = (_state: unknown, _unused: string, href?: string | URL | null) => {
            if (!href) return;
            const url = new URL(href, 'https://workspace.test');
            location.pathname = url.pathname; location.search = url.search;
        };
        installBrowserBoundary({ location, history: { state: null, pushState: show, replaceState: show, go() {} },
            sessionStorage: { getItem: () => 'main' } });
        const catalog: readonly CompactAppDestination[] = [{ kind: 'plugin', container: 'appPage',
            id: 'plugin:happier.triage:triage', destination: { pluginId: 'happier.triage', localId: 'triage' },
            title: 'PRs & Issues', icon: 'note', placement: { kind: 'rail', region: 'plugins' },
            activation: 'navigate', order: 10, routePath: boundary.pathname, availability: 'available' }];
        const screen = await renderScreen(<WorkspaceProvider enabled catalog={catalog}>
            {navigation => React.createElement('WorkspaceOwner', { navigation })}
        </WorkspaceProvider>);
        const navigation = () => screen.root.findByType('WorkspaceOwner').props.navigation as WorkspaceNavigationContextValue;
        const state = navigation().state;
        const tabId = state.groups[state.focusedGroupId].activeTabId;
        const subPath = buildTriageEntryRouteSegmentV1(entryRef);
        const href = buildPluginAppPageRoutePath({ pluginId: 'happier.triage', localId: 'triage', subPath });
        boundary.mirrors = [];
        await act(async () => { navigation().navigationForTab(tabId).replace(href as never); });
        const settled = navigation().state.tabs[tabId].target.params.subPath;
        expect(readTriageEntryRouteSegmentV1(readPluginPageSubPath(settled)!)).toEqual(entryRef);
        expect(location.pathname).toBe(href);
        // The hosted plugin page already owns this location. Sending its catch-all through Expo's
        // serializer drops the host's outer escape layer and a later browser read loses the origin.
        expect(boundary.mirrors).toEqual([]);
        const reread = resolveDestinationRefFromHref(catalog, location.pathname)!;
        expect(readTriageEntryRouteSegmentV1(readPluginPageSubPath(reread.params.subPath)!)).toEqual(entryRef);
    });

    it('keeps the rebound slot when closing its previous destination in the same commit', async () => {
        const catalog = resolveCompactAppDestinations({ pages: [], builtins: {
            externalSessions: false, inbox: false, workflows: false, friends: false,
        } });
        const store = createRetainedPresentationSlotsStore();
        let subscriptions = 0;
        const acquire = () => { subscriptions += 1; return () => { subscriptions -= 1; }; };
        const screen = await renderScreen(<WorkspaceProvider enabled catalog={catalog}>{navigation => {
            const tab = navigation.state.tabs[navigation.state.groups[navigation.state.focusedGroupId].activeTabId];
            return <RetainedPresentationSlotsProvider store={store}>
                {React.createElement('WorkspaceOwner', { navigation })}
                <DestinationInstanceHost tabId={tab.id} ref={tab.target} pathname="/session/A1"
                    focused visible navigation={navigation.navigationForTab(tab.id)}>
                    <RetainedPresentationSlotBinder slotId="rebound-details">
                        <RetainedWorkspaceResource acquire={acquire} />
                    </RetainedPresentationSlotBinder>
                </DestinationInstanceHost>
            </RetainedPresentationSlotsProvider>;
        }}</WorkspaceProvider>);
        const navigation = () => screen.root.findByType('WorkspaceOwner').props.navigation as WorkspaceNavigationContextValue;
        const resource = screen.root.findByType(RetainedWorkspaceResource);
        await act(async () => { navigation().openHref('/session/A2?serverId=home-a', { mode: 'newTab' }); });
        const group = navigation().state.groups[navigation().state.focusedGroupId];
        await act(async () => { navigation().closeTab(group.id, group.activeTabId); });
        expect(store.getPortalSnapshot().map(entry => entry.slotId)).toEqual(['rebound-details']);
        expect(subscriptions).toBe(1);
        expect(screen.root.findByType(RetainedWorkspaceResource)).toBe(resource);
    });

    it('retires a controlled Details destination resource on workspace close after a parked route handoff', async () => {
        const catalog = resolveCompactAppDestinations({ pages: [], builtins: {
            externalSessions: false, inbox: false, workflows: false, friends: false,
        } });
        const store = createRetainedPresentationSlotsStore();
        let subscriptions = 0;
        const acquire = () => { subscriptions += 1; return () => { subscriptions -= 1; }; };
        let presented = true;
        let retainedId: string | undefined;
        const render = () => <WorkspaceProvider enabled catalog={catalog}>{navigation => {
            retainedId ??= navigation.state.groups[navigation.state.focusedGroupId].activeTabId;
            const tab = navigation.state.tabs[retainedId];
            return <RetainedPresentationSlotsProvider store={store}>
                {React.createElement('WorkspaceOwner', { navigation })}
                {presented && tab ? <DestinationInstanceHost tabId={tab.id} ref={tab.target} pathname="/session/A1"
                    focused visible navigation={navigation.navigationForTab(tab.id)}>
                    <RetainedPresentationSlotBinder slotId="controlled-details">
                        <RetainedWorkspaceResource acquire={acquire} />
                    </RetainedPresentationSlotBinder>
                </DestinationInstanceHost> : null}
            </RetainedPresentationSlotsProvider>;
        }}</WorkspaceProvider>;
        const screen = await renderScreen(render());
        const navigation = () => screen.root.findByType('WorkspaceOwner').props.navigation as WorkspaceNavigationContextValue;
        const resource = screen.root.findByType(RetainedWorkspaceResource);
        expect(subscriptions).toBe(1);
        await act(async () => { navigation().openHref('/session/A2?serverId=home-a', { mode: 'newTab' }); });
        presented = false;
        await screen.update(render());
        expect(screen.root.findByType(RetainedWorkspaceResource)).toBe(resource);
        expect(subscriptions).toBe(1);
        presented = true;
        await screen.update(render());
        expect(screen.root.findByType(RetainedWorkspaceResource)).toBe(resource);
        presented = false;
        await screen.update(render());
        const group = Object.values(navigation().state.groups).find(candidate => candidate.tabIds.includes(retainedId!))!;
        await act(async () => { navigation().closeTab(group.id, retainedId!); });
        expect(navigation().state.tabs[retainedId!]).toBeUndefined();
        expect(subscriptions).toBe(0);
        expect(store.getPortalSnapshot()).toEqual([]);
    });

    it('keeps the selected column across entity routers and changes it only through rail activation', async () => {
        primeServerFeaturesSnapshot({ snapshot: { status: 'ready', features: FeaturesResponseSchema.parse({
            features: { workflows: { enabled: true } }, capabilities: {},
        }) } });
        onTestFinished(resetServerFeaturesClientForTests);
        const catalog = resolveCompactAppDestinations({ pages: [], builtins: {
            externalSessions: false, inbox: true, workflows: true, friends: false,
        } });
        function SectionProbe() {
            const navigation = useOptionalWorkspaceNavigation();
            const { location } = useAppShellLocation();
            if (!navigation) throw new Error('Expected workspace');
            const state = navigation.state;
            const tab = state.tabs[state.groups[state.focusedGroupId].activeTabId];
            const pathname = hrefForDestinationRef(catalog, tab.target)!.split(/[?#]/, 1)[0];
            return <>
                {React.createElement('SectionProbe', { navigation, section: location.railEntryId })}
                <RailActivationProbe />
                <DestinationInstanceHost tabId={tab.id} ref={tab.target} pathname={pathname}
                    focused visible navigation={navigation.navigationForTab(tab.id)}><HostedProbe /></DestinationInstanceHost>
            </>;
        }
        const screen = await renderScreen(<WorkspaceProvider enabled catalog={catalog}><SectionProbe /></WorkspaceProvider>);
        const probe = () => screen.root.findByType('SectionProbe').props;
        const router = () => probe().navigation.navigationForTab(
            probe().navigation.state.groups[probe().navigation.state.focusedGroupId].activeTabId,
        );
        expect(probe().section).toBe('sessions');
        await act(async () => { router().push('/workflows/definition-1'); });
        expect(probe().section).toBe('sessions');
        const workflows = catalog.find(destination => destination.id === 'workflows')!;
        await act(async () => { screen.root.findByType('RailActivation').props.activate(workflows); });
        expect(probe().section).toBe('workflows');
        await act(async () => { router().push('/workflows/runs/run-1'); });
        await act(async () => { router().push('/session/A1?serverId=home-a'); });
        expect(probe().section).toBe('workflows');
    });

    it('selects the destination column in the first workspace commit before Expo mirrors its URL', async () => {
        boundary.pathname = '/search';
        boundary.params = {};
        primeServerFeaturesSnapshot({ snapshot: { status: 'ready', features: FeaturesResponseSchema.parse({
            features: { search: { enabled: true } }, capabilities: {},
        }) } });
        onTestFinished(resetServerFeaturesClientForTests);
        storage.getState().applySettingsLocal({ featureToggles: { ...storage.getState().settings.featureToggles, search: true } });
        const catalog = resolveCompactAppDestinations({ pages: [], builtins: {
            externalSessions: false, inbox: false, workflows: false, friends: false, search: true,
        } });
        const columns: Array<{ destination: string; column: string | null; currentId: string | null }> = [];
        function ShellProbe() {
            const navigation = useOptionalWorkspaceNavigation();
            const { location } = useAppShellLocation();
            const { currentId } = useColumnDestinations('sessions');
            if (!navigation) throw new Error('Expected workspace');
            const target = navigation.state.tabs[navigation.state.groups[navigation.state.focusedGroupId].activeTabId].target;
            React.useLayoutEffect(() => {
                columns.push({ destination: target.kind, column: location.column.kind === 'builtin' ? location.column.id : null, currentId });
            }, [target, location, currentId]);
            return React.createElement('WorkspaceOwner', { navigation });
        }
        const element = () => <WorkspaceProvider enabled catalog={catalog}><ShellProbe /></WorkspaceProvider>;
        const screen = await renderScreen(element());
        const navigation = () => screen.root.findByType('WorkspaceOwner').props.navigation as WorkspaceNavigationContextValue;
        columns.length = 0;
        await act(async () => { expect(navigation().openHref('/machines/machine-a?serverId=home-a')).toBe(true); });
        expect(boundary.pathname).toBe('/search');
        expect.soft(navigation().active).toBe(true);
        expect(columns).toEqual([{ destination: 'machines', column: 'machines', currentId: 'machines' }]);
        // Catching up the URL mirror must not select another column or re-layout the same destination.
        columns.length = 0;
        boundary.pathname = '/machines/machine-a';
        boundary.params = { id: 'machine-a', serverId: 'home-a' };
        await screen.update(element());
        expect(columns).toEqual([]);
        // Search is an Expo-owned overlay, not a retained workspace destination.
        boundary.pathname = '/search';
        boundary.params = {};
        await screen.update(element());
        expect(navigation().active).toBe(false);
        expect(columns).toEqual([{ destination: 'machines', column: null, currentId: 'search' }]);
    });

    it('does not carry a pending overlay departure across an Account replacement', async () => {
        boundary.pathname = '/search';
        boundary.params = {};
        const catalog = resolveCompactAppDestinations({ pages: [], builtins: {
            externalSessions: false, inbox: false, workflows: false, friends: false, search: true,
        } });
        const screen = await renderScreen(<WorkspaceProvider enabled catalog={catalog}>
            {navigation => React.createElement('WorkspaceOwner', { navigation })}
        </WorkspaceProvider>);
        const navigation = () => screen.root.findByType('WorkspaceOwner').props.navigation as WorkspaceNavigationContextValue;
        await act(async () => { expect(navigation().openHref('/machines/machine-a?serverId=home-a')).toBe(true); });
        expect(boundary.pathname).toBe('/search');
        expect(navigation().active).toBe(true);
        await act(async () => { boundary.scope = { serverId: 'home-a', accountId: 'bob' }; });
        expect(navigation().active).toBe(false);
    });

    it('retains the initial settings navigator while its first Account catalog is published, but withdraws a retired Account', async () => {
        const { activateStorageAccountScope } = await import('@/dev/testkit/runtime/storageRuntime');
        const { captureActiveServerAccountScopeLifetime, retireActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
        const runtime = await activateStorageAccountScope(boundary.scope, storage);
        const lifetime = captureActiveServerAccountScopeLifetime();
        if (!lifetime) throw new Error('Expected admitted Account');
        boundary.platform = 'web';
        boundary.pathname = '/settings/usage';
        boundary.params = {};
        installBrowserBoundary({ location: { pathname: boundary.pathname, search: '', hash: '' },
            history: { state: null, replaceState() {}, pushState() {}, go() {} }, sessionStorage: { getItem: () => 'main' } });
        const value = {
            interactionEnabled: false, pluginBrowserProjection: null, phase: 'current' as const,
            machineId: null, serverId: 'home-a', platform: 'web' as const,
            clientExecutableActivation: { status: 'ready' as const }, reloadClientExecutables: () => {},
            reloadConnectedAccountProjection: () => {}, pluginUiProjection: EMPTY_PLUGIN_UI_PROJECTION,
        };
        function Navigator() {
            const [route, setRoute] = React.useState('/settings/usage');
            return React.createElement('InitialAccountNavigator', { route, setRoute });
        }
        const render = (accountLifetime: typeof lifetime | null, ready = true) => (
            <AppShellPluginUiProjectionValueProvider declarationReady={ready} value={{ ...value, accountLifetime }}>
                <WorkspaceAppShellProvider><Navigator /></WorkspaceAppShellProvider>
            </AppShellPluginUiProjectionValueProvider>
        );
        const screen = await renderScreen(render(null));
        const navigator = () => screen.tree.findByType('InitialAccountNavigator' as never);
        try {
            await act(async () => { navigator().props.setRoute('/settings/usage?view=plans'); });
            await screen.update(render(lifetime, false));
            expect(navigator().props.route).toBe('/settings/usage?view=plans');
            await screen.update(render(lifetime));
            expect(navigator().props.route).toBe('/settings/usage?view=plans');
            await act(async () => { retireActiveServerAccountScopeLifetime(); });
            await screen.update(render(lifetime, false));
            expect(screen.tree.findAllByType('InitialAccountNavigator' as never)).toHaveLength(0);
        } finally {
            await screen.unmount();
            runtime.dispose();
        }
    });

    it('keeps the authenticated public-link navigator through Account runtime readmission', async () => {
        const { activateStorageAccountScope } = await import('@/dev/testkit/runtime/storageRuntime');
        const { captureActiveServerAccountScopeLifetime, retireActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
        const runtime = await activateStorageAccountScope(boundary.scope, storage);
        const lifetime = captureActiveServerAccountScopeLifetime();
        if (!lifetime) throw new Error('Expected admitted Account');
        boundary.platform = 'web';
        boundary.pathname = '/join/invitation';
        boundary.params = {};
        boundary.dataReady = false;
        installBrowserBoundary({ location: { pathname: boundary.pathname, search: '', hash: '' },
            history: { state: null, replaceState() {}, pushState() {}, go() {} }, sessionStorage: { getItem: () => 'public-entry' } });
        const value = {
            interactionEnabled: false, pluginBrowserProjection: null, phase: 'current' as const,
            machineId: null, serverId: 'home-a', platform: 'web' as const,
            clientExecutableActivation: { status: 'ready' as const }, reloadClientExecutables: () => {},
            reloadConnectedAccountProjection: () => {}, pluginUiProjection: EMPTY_PLUGIN_UI_PROJECTION,
        };
        let mounts = 0;
        function Navigator() {
            const [admittedTeam, setAdmittedTeam] = React.useState<string | null>(null);
            React.useEffect(() => { mounts++; }, []);
            return React.createElement('PublicEntryNavigator', { admittedTeam, setAdmittedTeam });
        }
        const render = (accountLifetime: typeof lifetime, ready = true) => (
            <AppShellPluginUiProjectionValueProvider declarationReady={ready} value={{ ...value, accountLifetime }}>
                <WorkspaceAppShellProvider><Navigator /></WorkspaceAppShellProvider>
            </AppShellPluginUiProjectionValueProvider>
        );
        const screen = await renderScreen(render(lifetime));
        const navigator = () => screen.tree.findByType('PublicEntryNavigator' as never);
        try {
            await act(async () => { navigator().props.setAdmittedTeam('team-1'); });
            await act(async () => { retireActiveServerAccountScopeLifetime(); });
            await screen.update(render(lifetime, false));
            expect(navigator().props.admittedTeam).toBe('team-1');
            const readmitted = captureActiveServerAccountScopeLifetime();
            if (!readmitted) throw new Error('Expected readmitted Account');
            await screen.update(render(readmitted));
            expect(navigator().props.admittedTeam).toBe('team-1');
            expect(mounts).toBe(1);
        } finally {
            await screen.unmount();
            runtime.dispose();
        }
    });

    it.each(['web', 'ios'])('requires the exact initial declaration when a %s workspace mounts after another catalog was retained', async (platform) => {
        boundary.platform = platform;
        const value = {
            interactionEnabled: false, pluginBrowserProjection: null, phase: 'current' as const,
            machineId: null, serverId: 'home-a', platform: 'web' as const, accountLifetime: null,
            clientExecutableActivation: { status: 'ready' as const }, reloadClientExecutables: () => {},
            reloadConnectedAccountProjection: () => {}, pluginUiProjection: EMPTY_PLUGIN_UI_PROJECTION,
        };
        function Seed() { useCompactAppDestinations(); return null; }
        const seed = await renderScreen(<AppShellPluginUiProjectionValueProvider value={value}><Seed /></AppShellPluginUiProjectionValueProvider>);
        await seed.unmount();
        const binding = normalizePluginUiDestinationBindingV1({ pluginId: 'acme.notes', destinationId: 'notes',
            rendererId: 'notes-renderer', container: 'appPage', target: { kind: 'app' } });
        if (!binding) throw new Error('Expected admitted app-page binding');
        const placement: PluginUiSurfacePlacementProjection = {
            id: 'surfacePlacement:acme.notes:notes', pluginId: 'acme.notes', contributionKind: 'surfacePlacement',
            descriptorId: 'notes', binding, target: binding.target,
            renderer: { kind: 'hostedWeb', contributionId: 'notes-renderer' }, display: { developerFallback: 'Notes' },
            availability: { state: 'available', reason: 'available', diagnostics: [] }, headerActions: [],
        };
        boundary.pathname = '/plugins/acme.notes/notes';
        boundary.params = { pluginId: 'acme.notes', localId: 'notes' };
        if (platform === 'web') installBrowserBoundary({ location: { pathname: boundary.pathname, search: '', hash: '' },
            history: { state: null, replaceState() {}, pushState() {}, go() {} }, sessionStorage: { getItem: () => 'main' } });
        const firstTargets: unknown[] = [];
        function Probe() {
            const navigation = useOptionalWorkspaceNavigation();
            if (!navigation) throw new Error('Expected workspace');
            const tab = navigation.state.tabs[navigation.state.groups[navigation.state.focusedGroupId].activeTabId];
            React.useLayoutEffect(() => { firstTargets.push(tab.target); }, []);
            return null;
        }
        await renderScreen(<AppShellPluginUiProjectionValueProvider value={{ ...value,
            pluginUiProjection: { ...EMPTY_PLUGIN_UI_PROJECTION, generation: 1, surfacePlacementsById: { [placement.id]: placement } } }}>
            <WorkspaceAppShellProvider><Probe /></WorkspaceAppShellProvider>
        </AppShellPluginUiProjectionValueProvider>);
        expect(firstTargets).toEqual([{ kind: 'plugin:acme.notes:notes', params: { pluginId: 'acme.notes', localId: 'notes' } }]);
    });

    it('delivers the cold explicit plugin launch after the first Account catalog transfers the route to its retained host', async () => {
        const { activateStorageAccountScope } = await import('@/dev/testkit/runtime/storageRuntime');
        const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
        const previousState = storage.getState();
        const runtime = await activateStorageAccountScope({ serverId: 'home-a', accountId: 'alice' }, storage);
        const lifetime = captureActiveServerAccountScopeLifetime();
        if (!lifetime) throw new Error('Expected admitted Account');
        storage.setState({ isDataReady: true });
        boundary.platform = 'web';
        const localSubPath = 'entries/github:1117388084/710';
        boundary.pathname = '/plugins/acme.notes/notes/entries/github%3A1117388084/710';
        boundary.params = { pluginId: 'acme.notes', localId: 'notes', subPath: localSubPath.split('/') };
        const href = boundary.pathname;
        const urlWrites: string[] = [];
        const history = { state: null as unknown,
            replaceState: (state: unknown, _title: string, url?: string | URL | null) => {
                history.state = state;
                if (url != null) urlWrites.push(String(url));
            },
            pushState: (state: unknown, _title: string, url?: string | URL | null) => {
                history.state = state;
                if (url != null) urlWrites.push(String(url));
            }, go() {} };
        const readNavigationTiming = vi.fn(() => [{ type: 'navigate' }]);
        installBrowserBoundary({ location: { pathname: href, search: '', hash: '' }, history,
            performance: { getEntriesByType: readNavigationTiming },
            sessionStorage: { getItem: () => 'first-account-plugin' } });
        const binding = normalizePluginUiDestinationBindingV1({ pluginId: 'acme.notes', destinationId: 'notes',
            rendererId: 'notes-renderer', container: 'appPage', target: { kind: 'app' } });
        if (!binding) throw new Error('Expected admitted app-page binding');
        const placement: PluginUiSurfacePlacementProjection = {
            id: 'surfacePlacement:acme.notes:notes', pluginId: 'acme.notes', contributionKind: 'surfacePlacement',
            descriptorId: 'notes', binding, target: binding.target, occurrenceId: 'notes-occurrence',
            renderer: { kind: 'hostedWeb', contributionId: 'notes-renderer' }, display: { developerFallback: 'Notes' },
            availability: { state: 'available', reason: 'available', diagnostics: [] }, headerActions: [],
            hostAccountOrigin: { serverId: 'home-a', accountId: 'alice', custodyId: 'notes-occurrence',
                sourceCustody: { kind: 'account_release', pluginId: 'acme.notes', version: '1.0.0',
                    archiveDigestSha256: `sha256:${'a'.repeat(64)}` } },
        };
        expect(readPluginUiAccountExecutableOrigin(placement)).not.toBeNull();
        const pluginProjection = { ...EMPTY_PLUGIN_UI_PROJECTION, generation: 1,
            surfacePlacementsById: { [placement.id]: placement } };
        const admittedKinds: string[] = [];
        let navigatorMounts = 0;
        let rendererReady = false;
        const routeReads: Array<Readonly<{ hosted: boolean; explicit: boolean }>> = [];
        function PageBody() {
            const params = useDestinationParams<{ subPath?: string | string[] }>();
            const launch = usePluginPageLaunch({ pluginId: 'acme.notes', localId: 'notes',
                subPath: readPluginPageSubPath(params.subPath) });
            const hosted = useDestinationInstanceKey() !== null;
            React.useEffect(() => { routeReads.push({ hosted, explicit: launch !== null }); }, [hosted, launch]);
            // The native artifact boundary has not completed loading during
            // catalog admission. Reading the route is not renderer delivery.
            return rendererReady ? React.createElement('LoadedPluginArtifact', { launch }) : null;
        }
        function Probe() {
            const navigation = useOptionalWorkspaceNavigation();
            if (!navigation) throw new Error('Expected workspace');
            const tab = navigation.state.tabs[navigation.state.groups[navigation.state.focusedGroupId].activeTabId];
            React.useLayoutEffect(() => { navigatorMounts++; }, []);
            React.useLayoutEffect(() => { admittedKinds.push(tab.target.kind); }, [tab.target.kind]);
            return <>
                {React.createElement('FirstAccountPluginWorkspace', { navigation })}
                <WorkspaceRouteEntry Body={PageBody} />
                {navigation.active ? <DestinationInstanceHost tabId={tab.id} ref={tab.target} pathname={href}
                    focused visible navigation={navigation.navigationForTab(tab.id)}><PageBody /></DestinationInstanceHost> : null}
            </>;
        }
        const value = { interactionEnabled: false, pluginBrowserProjection: null, phase: 'current' as const,
            machineId: null, serverId: 'home-a', platform: 'web' as const,
            clientExecutableActivation: { status: 'ready' as const }, reloadClientExecutables: () => {},
            reloadConnectedAccountProjection: () => {} };
        const render = (accountLifetime: typeof lifetime | null, ready = true, hasPlugin = false) => (
            <AppShellPluginUiProjectionValueProvider declarationReady={ready} value={{ ...value, accountLifetime,
                pluginUiProjection: hasPlugin ? pluginProjection : EMPTY_PLUGIN_UI_PROJECTION }}>
                <WorkspaceAppShellProvider><Probe /></WorkspaceAppShellProvider>
            </AppShellPluginUiProjectionValueProvider>
        );
        const screen = await renderScreen(render(null));
        try {
            expect(readNavigationTiming).toHaveBeenCalledWith('navigation');
            expect(lifetime.isCurrent()).toBe(true);
            await screen.update(render(lifetime, false));
            expect(navigatorMounts).toBe(1);
            // Account-owned page declarations precede complete catalog
            // admission. Renderer custody must not require a Machine supply.
            await screen.update(render(lifetime, false, true));
            expect(lifetime.isCurrent()).toBe(true);
            await screen.update(render(lifetime, true, true));
            rendererReady = true;
            await screen.update(render(lifetime, true, true));
            expect(screen.tree.findByType('LoadedPluginArtifact' as never).props.launch,
                `Cold route reads before artifact delivery: ${JSON.stringify(routeReads)}`)
                .toMatchObject({ pageId: 'plugin:acme.notes:notes', subPath: localSubPath, input: undefined });
            const navigation: WorkspaceNavigationContextValue = screen.tree.findByType('FirstAccountPluginWorkspace' as never).props.navigation;
            const state = navigation.state;
            expect(state.tabs[state.groups[state.focusedGroupId].activeTabId].target).toEqual({
                kind: 'plugin:acme.notes:notes', params: { pluginId: 'acme.notes', localId: 'notes', subPath: localSubPath },
            });
            expect(Object.values(state.tabs).some(tab => tab.target.kind === 'newTab')).toBe(false);
            expect(admittedKinds.filter(kind => kind === 'plugin:acme.notes:notes')).toHaveLength(1);
            expect(navigatorMounts).toBe(1);
            expect(urlWrites.every(url => url === href)).toBe(true);
        } finally {
            await screen.unmount();
            runtime.dispose();
            storage.setState(previousState, true);
        }
    });

    it.each(['web', 'ios'])('opens the initial URL in the first %s workspace and retains its editor through catalog publication', async (platform) => {
        boundary.platform = platform;
        if (platform === 'web') {
            installBrowserBoundary({ location: { pathname: '/session/A1', search: '?serverId=home-a', hash: '' },
                history: { state: null, replaceState() {}, pushState() {}, go() {} }, sessionStorage: { getItem: () => 'main' } });
        }
        const mountedTargets: unknown[] = [];
        function Editor() {
            const navigation = useOptionalWorkspaceNavigation();
            const [draft, setDraft] = React.useState('');
            if (!navigation) throw new Error('Expected mounted workspace owner');
            const tab = navigation.state.tabs[navigation.state.groups[navigation.state.focusedGroupId].activeTabId];
            React.useLayoutEffect(() => { mountedTargets.push(tab.target); }, []);
            return React.createElement('PublicationEditor', { draft, setDraft, tab });
        }
        const value = {
            interactionEnabled: false, pluginBrowserProjection: null, phase: 'current' as const,
            machineId: null, serverId: 'home-a', platform: 'web' as const, accountLifetime: null,
            clientExecutableActivation: { status: 'ready' as const }, reloadClientExecutables: () => {},
            reloadConnectedAccountProjection: () => {}, pluginUiProjection: { ...EMPTY_PLUGIN_UI_PROJECTION, generation: 1 },
        };
        const render = (generation: number, ready = true) => <AppShellPluginUiProjectionValueProvider declarationReady={ready} value={{ ...value,
            pluginUiProjection: { ...value.pluginUiProjection, generation } }}>
            <WorkspaceAppShellProvider><Editor /></WorkspaceAppShellProvider>
        </AppShellPluginUiProjectionValueProvider>;
        // The linked page opens before the plugin catalog is ready; catalog readiness only
        // withdraws a workspace whose Account was replaced.
        const screen = await renderScreen(render(1, false));
        const editor = () => screen.tree.findByType('PublicationEditor' as never);
        expect(mountedTargets).toEqual([{ kind: 'session', params: { id: 'A1', serverId: 'home-a' } }]);
        const tabId = editor().props.tab.id;
        await act(async () => { editor().props.setDraft('unsaved draft'); });
        await screen.update(render(1));
        expect(editor().props.draft).toBe('unsaved draft');
        await screen.update(render(2));
        expect(editor().props.draft).toBe('unsaved draft');
        expect(editor().props.tab.id).toBe(tabId);
        expect(mountedTargets).toHaveLength(1);
    });

    it.each([
        ['/settings/agents', '/settings/agents/claude', 'Claude', '/settings/agents/codex', 'Codex'],
        ['/settings/profiles', '/settings/profiles/first', 'First profile', '/settings/profiles/second', 'Second profile'],
        ['/settings/providers', '/settings/providers/first', 'First connection', '/settings/providers/second', 'Second connection'],
    ] as const)('keeps %s as the tab identity after its automatic detail landing, until explicit navigation', async (rootHref, landingHref, landingTitle, explicitHref, explicitTitle) => {
        boundary.platform = 'web';
        boundary.pathname = rootHref;
        boundary.params = {};
        const location = { pathname: rootHref as string, search: '', hash: '' };
        const history = { state: null as unknown,
            replaceState: (state: unknown, _unused: string, href?: string | URL | null) => {
                history.state = state;
                if (!href) return;
                const url = new URL(href, 'https://workspace.test');
                location.pathname = url.pathname; location.search = url.search;
            },
            pushState: (state: unknown, unused: string, href: string) => history.replaceState(state, unused, href), go: () => {},
        };
        installBrowserBoundary({ location, history, sessionStorage: { getItem: () => 'main' } });
        const catalog = resolveCompactAppDestinations({ pages: [], builtins: {
            externalSessions: false, inbox: false, workflows: false, friends: false,
        } });
        const collectionTitle = readDestinationInstanceTitle(catalog, resolveDestinationRefFromHref(catalog, rootHref)!);
        const screen = await renderScreen(<WorkspaceProvider enabled catalog={catalog}>{navigation => {
            const group = navigation.state.groups[navigation.state.focusedGroupId];
            const tab = navigation.state.tabs[group.activeTabId];
            const href = hrefForDestinationRef(catalog, tab.target)!;
            return <>
                {React.createElement('WorkspaceOwner', { navigation })}
                <DestinationTitlesProbe navigation={navigation} catalog={catalog} />
                <DestinationInstanceHost tabId={tab.id} ref={tab.target} pathname={href} focused visible
                    navigation={navigation.navigationForTab(tab.id)}>
                    {href === rootHref ? <Redirect href={landingHref as never} />
                        : <PageHeader alwaysShowTitle title={href === landingHref ? landingTitle : explicitTitle} />}
                </DestinationInstanceHost>
            </>;
        }}</WorkspaceProvider>);
        const navigation = () => screen.root.findByType('WorkspaceOwner').props.navigation as WorkspaceNavigationContextValue;
        const tabId = navigation().state.groups[navigation().state.focusedGroupId].activeTabId;
        const title = () => (screen.root.findByType('DestinationTitles').props.titles as ReadonlyMap<string, string>).get(tabId);
        expect(hrefForDestinationRef(catalog, navigation().state.tabs[tabId].target)).toBe(landingHref);
        expect(title()).toBe(collectionTitle);
        expect(document.title).toBe(collectionTitle);
        await act(async () => { navigation().navigationForTab(tabId).push(explicitHref as never); });
        expect(title()).toBe(explicitTitle);
        expect(document.title).toBe(explicitTitle);
        await act(async () => { navigation().navigationForTab(tabId).replace(landingHref as never); });
        expect(title()).toBe(landingTitle);
        expect(document.title).toBe(landingTitle);
    });
    it.each([
        ['/', 'Home', 'Welcome back'],
        ['/boards', 'Boards', 'Launch week'],
        ['/boards/launch', 'Launch week', 'Launch week'],
        ['/session/named?serverId=home-a', 'Release captain', null],
        ['/plugins/acme.notes/notes', 'Notes', 'Notes'],
    ] as const)('isolates %s from missing Session data readers and a retained missing Session route', async (href, expected, pageTitle) => {
        boundary.platform = 'web';
        boundary.pathname = href.split('?')[0]!;
        boundary.params = {};
        const location = { pathname: boundary.pathname, search: href.includes('?') ? `?${href.split('?')[1]}` : '', hash: '' };
        const history = { state: null as unknown, pushState(data: unknown) { this.state = data; }, replaceState(data: unknown) { this.state = data; } };
        installBrowserBoundary({ location, history, sessionStorage: { getItem: () => 'main' } });
        const session = createSessionFixture({ id: 'named', serverId: 'home-a' });
        storage.getState().applySessions([{ ...session, metadata: { ...session.metadata!, summary: { text: 'Release captain', updatedAt: 1 } } }]);
        const catalog: readonly CompactAppDestination[] = [...resolveCompactAppDestinations({ pages: [], builtins: {
            externalSessions: false, inbox: false, workflows: false, friends: false,
        } }), { kind: 'plugin', container: 'appPage', id: 'plugin:acme.notes:notes',
            destination: { pluginId: 'acme.notes', localId: 'notes' }, title: 'Notes', icon: 'note', order: 40,
            placement: { kind: 'rail', region: 'app' }, activation: 'navigate', availability: 'available',
            routePath: '/plugins/acme.notes/notes' }];
        const screen = await renderScreen(<WorkspaceProvider enabled catalog={catalog}>{navigation => <>
            {React.createElement('WorkspaceOwner', { navigation })}
            <DestinationTitlesProbe navigation={navigation} catalog={catalog} />
            {Object.values(navigation.state.tabs).map(tab => <DestinationInstanceHost key={tab.id} tabId={tab.id}
                ref={tab.target} pathname={hrefForDestinationRef(catalog, tab.target)?.split('?')[0] ?? ''}
                focused={tab.id === navigation.state.groups[navigation.state.focusedGroupId].activeTabId}
                visible={tab.id === navigation.state.groups[navigation.state.focusedGroupId].activeTabId}
                navigation={navigation.navigationForTab(tab.id)}>
                {tab.target.params.id === 'gone' ? <MissingSessionRouteTitle /> : <>
                    {pageTitle ? <PageHeader title={pageTitle} alwaysShowTitle /> : null}
                    <MissingSessionDataReader />
                </>}
            </DestinationInstanceHost>)}
        </>}</WorkspaceProvider>);
        const navigation = () => screen.root.findByType('WorkspaceOwner').props.navigation as WorkspaceNavigationContextValue;
        const activeId = navigation().state.groups[navigation().state.focusedGroupId].activeTabId;
        await act(async () => { navigation().openHref('/session/gone?serverId=home-a', { mode: 'newTab' }); });
        const missingId = navigation().state.groups[navigation().state.focusedGroupId].activeTabId;
        await act(async () => { navigation().activateTab(navigation().state.focusedGroupId, activeId); });
        const titles = screen.root.findByType('DestinationTitles').props.titles as ReadonlyMap<string, string>;
        expect(titles.get(missingId)).toBe(t('errors.sessionDeleted'));
        expect(navigation().readDestinationTitles?.()[activeId]?.title).not.toBe(t('errors.sessionDeleted'));
        expect(titles.get(activeId)).toBe(expected === 'Home' ? t('common.home') : expected === 'Boards' ? t('boards.title') : expected);
        expect(document.title).toBe(titles.get(activeId));
    });
    it.each(['clean', 'prepared', 'dirty', 'cancelled'] as const)('takes a %s editor departure from rail activation into the workspace', async scenario => {
        const catalog = resolveCompactAppDestinations({ pages: [], builtins: { externalSessions: false, inbox: true, workflows: false, friends: false } });
        const screen = await renderScreen(<AppPaneProvider><WorkspaceProvider enabled catalog={catalog}>{navigation => {
            const state = navigation.state;
            const tab = state.tabs[state.groups[state.focusedGroupId].activeTabId];
            return <>{React.createElement('WorkspaceOwner', { navigation })}
                <DestinationInstanceHost tabId={tab.id} ref={tab.target} pathname="/session/A1" focused visible navigation={navigation.navigationForTab(tab.id)}>
                    <RailActivationProbe />
                </DestinationInstanceHost></>;
        }}</WorkspaceProvider></AppPaneProvider>);
        const guard: ActiveUnsavedChangesGuard = { isDirtyRef: { current: false }, tag: 'artifact-rail-exit',
            requestDecision: vi.fn(async () => scenario === 'cancelled' ? 'keepEditing' : 'discard'),
            ...(scenario === 'clean' ? {} : { prepareGuard: vi.fn(() => { guard.isDirtyRef.current = scenario === 'dirty' || scenario === 'cancelled'; }) }),
        };
        setActiveUnsavedChangesGuard(guard);
        const inbox = catalog.find(destination => destination.id === 'inbox');
        expect(inbox).toBeDefined();
        await act(async () => { screen.root.findByType('RailActivation').props.activate(inbox); });
        const navigation = screen.root.findByType('WorkspaceOwner').props.navigation as WorkspaceNavigationContextValue;
        const target = navigation.state.tabs[navigation.state.groups[navigation.state.focusedGroupId].activeTabId].target;
        expect(target.kind).toBe(scenario === 'cancelled' ? 'session' : 'inbox');
        expect(guard.requestDecision).toHaveBeenCalledTimes(scenario === 'dirty' || scenario === 'cancelled' ? 1 : 0);
        if (guard.prepareGuard) expect(guard.prepareGuard).toHaveBeenCalledOnce();
    });

    it.each(['ios', 'web'])('uses the published approval subject with live status, retains it, and isolates strip title renders (%s)', async platform => {
        boundary.platform = platform;
        boundary.pathname = '/inbox';
        boundary.params = {};
        const location = { pathname: boundary.pathname, search: '', hash: '' };
        const browser = () => {
            const history = { state: null as unknown,
                replaceState(data: unknown, _unused: string, href?: string | URL | null) {
                    this.state = data;
                    if (href == null) return;
                    const next = new URL(String(href), 'https://happier.test');
                    location.pathname = next.pathname; location.search = next.search; location.hash = next.hash;
                },
                pushState(data: unknown, unused: string, href?: string | URL | null) { this.replaceState(data, unused, href); },
                go() {},
            };
            installBrowserBoundary({ location, history, sessionStorage: { getItem: () => 'main' } });
        };
        if (platform === 'web') browser();
        const catalog = resolveCompactAppDestinations({ pages: [], builtins: {
            externalSessions: false, inbox: true, workflows: false, friends: false,
        } });
        const request: ApprovalRequestV1 = { v: 1, status: 'open', createdAtMs: 1, updatedAtMs: 1,
            createdBy: { surface: 'system' }, actionId: 'session.title.set',
            actionArgs: { sessionId: 'A1', title: 'Release notes' }, summary: 'Rename the release session' };
        const artifact = (status: ApprovalRequestV1['status']): DecryptedArtifact => ({
            id: 'subject-request', isDecrypted: true, title: request.summary,
            header: buildApprovalRequestArtifactHeaderV1({ ...request, status }),
            headerVersion: 1, seq: 1, createdAt: 1, updatedAt: 1,
        });
        storage.setState({ artifacts: { 'subject-request': artifact('open') } });
        let stripCommits = 0;
        let unrelatedCommits = 0;
        let showPage = false;
        const pageTitle = 'List Machine services · Build Machine';
        const unrelatedEntries = [{ key: 'unrelated', ref: { kind: 'settings', params: { pageId: 'appearance' } } }];
        const UnrelatedLeaf = React.memo(function UnrelatedLeaf({ source }: { source: { subscribe: (listener: () => void) => () => void; getSnapshot: () => string | null } }) {
            React.useSyncExternalStore(source.subscribe, source.getSnapshot, source.getSnapshot);
            React.useLayoutEffect(() => { unrelatedCommits++; });
            return null;
        });
        function UnrelatedTitle() {
            const sources = useDestinationInstanceTitleSources(catalog, unrelatedEntries);
            return <UnrelatedLeaf source={sources.get('unrelated')!} />;
        }
        let publishPage: (title: string) => void = () => {};
        function Page() {
            const [title, setTitle] = React.useState<string>();
            publishPage = setTitle;
            return <><Stack.Screen options={{ title: 'Approval' }} />{title === undefined ? null : <PageHeader title={title} alwaysShowTitle />}</>;
        }
        const scene = () => <WorkspaceProvider enabled catalog={catalog}>{navigation => {
            const group = navigation.state.groups[navigation.state.focusedGroupId];
            const tab = navigation.state.tabs[group.activeTabId];
            return <>
                {React.createElement('WorkspaceOwner', { navigation })}
                <React.Profiler id="strip" onRender={() => { stripCommits++; }}>
                    <WorkspaceGroupTabs workspace={navigation} group={group} catalog={catalog} focused placement="bar" />
                </React.Profiler>
                <UnrelatedTitle />
                <DestinationTitlesProbe navigation={navigation} catalog={catalog} />
                {showPage ? <DestinationInstanceHost tabId={tab.id} ref={tab.target} pathname={boundary.pathname} focused visible><Page /></DestinationInstanceHost> : null}
            </>;
        }}</WorkspaceProvider>;
        const screen = await renderScreen(scene());
        const nav = () => screen.root.findByType('WorkspaceOwner').props.navigation as WorkspaceNavigationContextValue;
        await act(async () => { nav().openHref('/inbox/approvals/subject-request?serverId=home-a', { mode: 'newTab' }); });
        const tabId = nav().state.groups[nav().state.focusedGroupId].activeTabId;
        const title = () => screen.root.findByType('DestinationTitles').props.titles.get(tabId);
        expect(title()).toBe(`${request.summary} · ${t('approvals.status.open')}`);
        // Creation saves the subject before any approval page mounts, never its live status.
        const creationKey = workspaceLayoutScopeKey({ ...boundary.scope, windowId: 'main' });
        expect(parseWorkspaceLayout(workspaceLayoutsState.readStrict(creationKey))?.fallbackTitlesByTabId[tabId]).toBe(request.summary);
        await act(async () => storage.setState({ artifacts: {} }));
        expect(title()).toBe(request.summary);
        await act(async () => storage.setState({ artifacts: { 'subject-request': artifact('open') } }));
        const beforePresence = [stripCommits, unrelatedCommits];
        await act(async () => storage.setState({ machines: { presence: createMachineFixture({ id: 'presence', activeAt: 2 }) } }));
        const presence = [stripCommits - beforePresence[0], unrelatedCommits - beforePresence[1]];
        expect(presence).toEqual([0, 0]);
        // A generic route title is not a subject reading.
        await act(async () => { nav().publishDestinationTitle?.(tabId, nav().state.tabs[tabId].target, 'Approval', 'fallback'); });
        expect(title()).toBe(`${request.summary} · ${t('approvals.status.open')}`);
        showPage = true;
        await screen.update(scene());
        expect(nav().readDestinationTitles?.()[tabId]?.source).toBe('fallback');
        const beforePublish = [stripCommits, unrelatedCommits];
        await act(async () => { publishPage(pageTitle); });
        const publication = [stripCommits - beforePublish[0], unrelatedCommits - beforePublish[1]];
        console.info('APPROVAL-TITLE renders', { presence, publication });
        expect(publication).toEqual([1, 0]);
        expect(nav().readDestinationTitles?.()[tabId]?.source).toBe('page');
        expect(title()).toBe(`${pageTitle} · ${t('approvals.status.open')}`);
        // Header-only lifecycle states the tab can name; Executed and Failed wait for the body.
        await act(async () => storage.setState({ artifacts: { 'subject-request': artifact('rejected') } }));
        expect(title()).toBe(`${pageTitle} · ${t('approvals.status.rejected')}`);
        expect(nav().state.fallbackTitlesByTabId[tabId]).toBe(pageTitle);
        showPage = false;
        await screen.update(scene());
        expect(title()).toBe(`${pageTitle} · ${t('approvals.status.rejected')}`);
        await act(async () => { nav().publishDestinationTitle?.(tabId, nav().state.tabs[tabId].target, 'Approval', 'fallback'); });
        expect(title()).toBe(`${pageTitle} · ${t('approvals.status.rejected')}`);
        await act(async () => storage.setState({ artifacts: { 'subject-request': artifact('canceled') } }));
        expect(title()).toBe(`${pageTitle} · ${t('approvals.status.canceled')}`);
        await act(async () => { nav().openHref('/inbox', { mode: 'newTab' }); });
        const key = workspaceLayoutScopeKey({ ...boundary.scope, windowId: 'main' });
        const saved = JSON.parse(JSON.stringify(serializeWorkspaceLayout(nav().state)));
        expect(parseWorkspaceLayout(saved)?.fallbackTitlesByTabId[tabId]).toBe(pageTitle);
        const stored = getPersistenceStorage().getAllKeys().filter(entry => entry.startsWith('ui-state:workspace-layout'))
            .map(entry => [entry, getPersistenceStorage().getString(entry)!] as const);
        await screen.unmount();
        clearPersistenceStorage();
        for (const [entry, raw] of stored) getPersistenceStorage().set(entry, raw);
        storage.setState({ artifacts: {} });
        boundary.pathname = '/inbox';
        boundary.params = {};
        if (platform === 'web') {
            location.pathname = '/inbox'; location.search = ''; location.hash = '';
            browser();
            boundary.dataReady = false;
        }
        const cold = await renderScreen(scene());
        if (platform === 'web') await act(async () => { boundary.dataReady = true; });
        const coldNav = cold.root.findByType('WorkspaceOwner').props.navigation as WorkspaceNavigationContextValue;
        expect(parseWorkspaceLayout(workspaceLayoutsState.readStrict(key))?.fallbackTitlesByTabId[tabId]).toBe(pageTitle);
        expect(coldNav.state.groups[coldNav.state.focusedGroupId].activeTabId).not.toBe(tabId);
        expect(cold.root.findByType('DestinationTitles').props.titles.get(tabId)).toBe(pageTitle);
        await act(async () => storage.setState({ artifacts: { 'subject-request': artifact('canceled') } }));
        expect(cold.root.findByType('DestinationTitles').props.titles.get(tabId)).toBe(`${request.summary} · ${t('approvals.status.canceled')}`);
        expect(parseWorkspaceLayout(workspaceLayoutsState.readStrict(key))?.fallbackTitlesByTabId[tabId]).toBe(pageTitle);
    });

    it.each([false, true])('settles a retained approval tab from the live request lifecycle without mounting its page (phone=%s)', async phone => {
        boundary.pathname = '/inbox/approvals/request-a';
        boundary.params = { id: 'request-a', serverId: 'home-a' };
        const catalog = resolveCompactAppDestinations({ pages: [], builtins: {
            externalSessions: false, inbox: true, workflows: false, friends: false,
        } });
        const request: ApprovalRequestV1 = {
            v: 1, status: 'open', createdAtMs: 1, updatedAtMs: 1,
            createdBy: { surface: 'system' }, actionId: 'session.title.set',
            actionArgs: { sessionId: 'A1', title: 'Release notes' }, summary: 'Rename the release session',
        };
        const artifact = (status: ApprovalRequestV1['status']): DecryptedArtifact => ({
            id: 'request-a', isDecrypted: true, title: request.summary,
            header: buildApprovalRequestArtifactHeaderV1({ ...request, status }),
            headerVersion: 1, seq: 1, createdAt: 1, updatedAt: 1,
        });
        storage.setState({ artifacts: { 'request-a': artifact('open') } });
        function PhoneTitles() {
            return React.createElement('PhoneTitles', { tabs: usePhoneWorkspaceTabs(null) });
        }
        const screen = await renderScreen(<WorkspaceProvider enabled={!phone} phone={phone} catalog={catalog}>
            {navigation => <>
                {React.createElement('WorkspaceOwner', { navigation })}
                <DestinationTitlesProbe navigation={navigation} catalog={catalog} />
                <PhoneTitles />
            </>}
        </WorkspaceProvider>);
        const navigation = () => screen.root.findByType('WorkspaceOwner').props.navigation as WorkspaceNavigationContextValue;
        const tabId = navigation().state.groups[navigation().state.focusedGroupId].activeTabId;
        const title = () => (screen.root.findByType('DestinationTitles').props.titles as ReadonlyMap<string, string>).get(tabId);
        expect(title()).toBe(`${request.summary} · ${t('approvals.status.open')}`);
        await act(async () => { navigation().publishDestinationTitle?.(tabId, navigation().state.tabs[tabId].target, 'Earlier page title'); });
        for (const status of ['approved', 'executed', 'rejected', 'failed', 'canceled'] as const) {
            await act(async () => storage.setState({ artifacts: { 'request-a': artifact(status) } }));
            // The stored header names no outcome its body could contradict (Executed may read as Failed).
            const settledTitle = status === 'executed' || status === 'failed'
                ? request.summary : `${request.summary} · ${t(`approvals.status.${status}`)}`;
            expect(title()).toBe(settledTitle);
            if (phone) expect(screen.root.findByType('PhoneTitles').props.tabs.tabs[0].title).toBe(settledTitle);
        }
        expect(navigation().state.tabs[tabId]).toBeDefined();
        const locked: DecryptedArtifact = {
            id: 'request-a', isDecrypted: false, title: null, storageMode: 'e2ee',
            availability: { kind: 'locked', reason: 'encryption_material_unavailable' },
            headerVersion: 2, seq: 2, createdAt: 1, updatedAt: 2,
        };
        await act(async () => storage.setState({ artifacts: { 'request-a': locked } }));
        expect(title()).toBe(t('common.unavailable'));
        await act(async () => storage.setState({ artifacts: { 'request-a': artifact('canceled') } }));
        // Another Home's same Artifact id must never name the retained request.
        await act(async () => { boundary.scope = { serverId: 'home-b', accountId: 'alice' }; });
        expect([...screen.root.findByType('DestinationTitles').props.titles.values()]).not.toContain(`${request.summary} · ${t('approvals.status.canceled')}`);
    });
    it('publishes a page title to its title readers without re-rendering whole-workspace readers', async () => {
        boundary.platform = 'web';
        boundary.pathname = '/workflows/wf-typing';
        boundary.params = { id: 'wf-typing' };
        installBrowserBoundary({ location: { pathname: boundary.pathname, search: '', hash: '' },
            history: { state: null, replaceState() {}, pushState() {}, go() {} }, sessionStorage: { getItem: () => 'main' } });
        const catalog = resolveCompactAppDestinations({ pages: [], builtins: { externalSessions: false, inbox: false, workflows: true, friends: false } });
        let broadRenders = 0;
        let editorTitle = 'Draft';
        let publishedTitle: string | undefined;
        const committedTitles: Readonly<{ editor: string; published: string | undefined }>[] = [];
        // A whole-workspace reader (the shell, the strip host, the composer drop target) reads
        // tabs, groups and commands; a title is not one of its facts.
        function BroadReader() { broadRenders++; return React.createElement('WorkspaceOwner', { navigation: useOptionalWorkspaceNavigation() }); }
        function EditableTitle() {
            const [title, setTitle] = React.useState('Draft');
            editorTitle = title;
            return <PageHeader alwaysShowTitle title={title} titleEditor={{ value: title, onChangeText: setTitle,
                placeholder: 'Name', accessibilityLabel: 'Name', testID: 'live-page-title' }} />;
        }
        function TitleReader() {
            const workspace = useOptionalWorkspaceNavigation()!;
            const tab = workspace.state.tabs[workspace.state.groups[workspace.state.focusedGroupId].activeTabId];
            const entries = React.useMemo(() => [{ key: tab.id, ref: tab.target }], [tab.id, tab.target]);
            publishedTitle = useDestinationInstanceTitles(catalog, entries).get(tab.id);
            return null;
        }
        function EditingDestination() {
            const workspace = useOptionalWorkspaceNavigation()!;
            const tab = workspace.state.tabs[workspace.state.groups[workspace.state.focusedGroupId].activeTabId];
            return <DestinationInstanceHost tabId={tab.id} ref={tab.target} pathname={boundary.pathname} focused visible
                navigation={workspace.navigationForTab(tab.id)}><EditableTitle /></DestinationInstanceHost>;
        }
        const screen = await renderScreen(<React.Profiler id="title-publication" onRender={() => {
            committedTitles.push({ editor: editorTitle, published: publishedTitle });
        }}>
            <WorkspaceProvider enabled catalog={catalog}><BroadReader /><TitleReader /><EditingDestination /></WorkspaceProvider>
        </React.Profiler>);
        const before = broadRenders;
        const beforeCommits = committedTitles.length;
        // One keystroke each: the editor's name is the tab's page title.
        for (const title of ['p', 'p0', 'p03']) {
            await act(async () => { screen.changeTextByTestId('live-page-title', title); });
        }
        expect(document.title).toBe('p03');
        expect(broadRenders - before).toBe(0);
        // Each edit commits its text and the canonical workspace title. A staged
        // chrome copy adds a passive commit between them and compounds rapid typing.
        expect(committedTitles.slice(beforeCommits)).toEqual([
            { editor: 'p', published: 'Draft' }, { editor: 'p', published: 'p' },
            { editor: 'p0', published: 'p' }, { editor: 'p0', published: 'p0' },
            { editor: 'p03', published: 'p0' }, { editor: 'p03', published: 'p03' },
        ]);
    });
    it('settles a deleted Session in the actual strip and window title without removing the closable tab', async () => {
        boundary.platform = 'web';
        boundary.pathname = '/session/gone';
        boundary.params = { id: 'gone', serverId: 'home-a' };
        const history = { state: null as unknown, pushState(data: unknown) { this.state = data; }, replaceState(data: unknown) { this.state = data; } };
        installBrowserBoundary({ location: { pathname: boundary.pathname, search: '?serverId=home-a', hash: '' }, history,
            sessionStorage: { getItem: () => 'main' } });
        const catalog = resolveCompactAppDestinations({ pages: [], builtins: { externalSessions: false, inbox: false, workflows: false, friends: false } });
        const screen = await renderScreen(<WorkspaceProvider enabled catalog={catalog}>{navigation => <>
            {React.createElement('WorkspaceOwner', { navigation })}
            <WorkspaceGroupTabs workspace={navigation} group={navigation.state.groups[navigation.state.focusedGroupId]}
                catalog={catalog} focused placement="bar" />
        </>}</WorkspaceProvider>);
        const navigation = () => screen.root.findByType('WorkspaceOwner').props.navigation as WorkspaceNavigationContextValue;
        const tabId = navigation().state.groups[navigation().state.focusedGroupId].activeTabId;
        expect(document.title).toBe(t('session.untitled'));
        await act(async () => storage.getState().deleteSession('gone', 'home-a'));
        expect(document.title).toBe(t('errors.sessionDeleted'));
        expect(screen.getTextContent()).toContain(t('errors.sessionDeleted'));
        expect(navigation().state.tabs[tabId]).toBeDefined();
        await act(async () => { navigation().closeTab(navigation().state.focusedGroupId, tabId); });
        expect(navigation().state.tabs[tabId]).toBeUndefined();
    });
    it.each([
        { ready: true, kind: 'invitation' },
        { ready: false, kind: 'invitation' },
        { ready: false, kind: 'recovery' },
        { ready: false, kind: 'source' },
        { ready: false, kind: 'password' },
        { ready: false, kind: 'password-shell-replacement' },
    ])('retains the admitted destination while Expo mounts its parent ($kind, ready: $ready)', async ({ ready, kind }) => {
        const source = kind === 'source';
        const password = kind === 'password' || kind === 'password-shell-replacement';
        const replacesShell = kind === 'password-shell-replacement';
        const admittedRecovery = source || kind === 'recovery';
        boundary.platform = 'web';
        boundary.pathname = admittedRecovery ? '/server' : password ? '/auth/email/verify/disposable' : '/join/invitation';
        boundary.params = {};
        boundary.dataReady = ready;
        const location = {
            origin: 'https://workspace.test', pathname: boundary.pathname, search: '', hash: '',
            get href() { return this.origin + this.pathname + this.search + this.hash; },
        };
        const navigations: string[] = [];
        const history = { state: null as unknown,
            replaceState: (state: unknown, _unused: string, href?: string | URL | null) => {
                history.state = state;
                if (!href) return;
                const next = new URL(href, 'https://workspace.test');
                if (next.pathname + next.search !== location.pathname + location.search) {
                    navigations.push(next.pathname + next.search);
                }
                location.pathname = next.pathname; location.search = next.search;
            },
            pushState: (state: unknown, unused: string, href: string) => history.replaceState(state, unused, href),
            go: () => {},
        };
        installBrowserBoundary({ location, history, sessionStorage: { getItem: () => 'main' } });
        const catalog = resolveCompactAppDestinations({ pages: [], builtins: {
            externalSessions: false, inbox: false, workflows: false, friends: false,
        } });
        const passwordHref = '/settings/account/security?serverId=home-a&verificationToken=disposable';
        const href = source ? "/projects/setup?source=source-a&target=FO9%20person's%20Home" :
            admittedRecovery ? '/settings/appearance' : password ? passwordHref : '/settings/teams/home-a/team-1';
        const leaf = new URL(href, location.origin);
        const parentPath = source || password ? '/' : '/settings';
        // The mail verification and saved Home routes have no public workspace
        // entry until authentication admits their exact destination.
        const element = (enabled: boolean) => <WorkspaceProvider enabled={enabled} entry={!enabled && kind === 'invitation'} catalog={catalog}>
            {navigation => <>{React.createElement('WorkspaceOwner', { navigation })}<CapabilityArrivalProbe passwordHref={password ? passwordHref : undefined} /></>}
        </WorkspaceProvider>;
        const screen = await renderScreen(element(false));
        const navigation = () => screen.root.findByType('WorkspaceOwner').props.navigation as WorkspaceNavigationContextValue;
        expect(navigation().active).toBe(false);
        await act(async () => {
            if (admittedRecovery) expect(navigation().openHref(href, { replace: true, admittedEntry: true })).toBe(true);
            else screen.root.findByType('CapabilityArrival').props.open();
        });
        if (password) {
            // Expo mirrors the verification continuation before its root index
            // renders. The authenticated destination should keep the address.
            await act(async () => history.replaceState(history.state, '', href));
        }
        if (replacesShell) {
            // Replacing the signed-out shell withdraws its workspace binding.
            // Expo can publish the root before the authenticated shell takes over.
            await screen.update(<></>);
            await act(async () => history.replaceState(history.state, '', '/'));
            expect(location.pathname + location.search).toBe(href);
        }
        // The child route can acknowledge Expo's requested pathname before
        // Account restoration admits it. That acknowledgement must not release
        // the explicit destination to the parent's following index publication.
        if (!ready) {
            boundary.pathname = leaf.pathname;
            await screen.update(element(false));
        }
        if (admittedRecovery || password) {
            // Once the shell has initialized, Expo can acknowledge the child before
            // Mounting Settings publishes its index over the same history entry.
            boundary.pathname = parentPath;
            boundary.dataReady = true;
            await screen.update(element(true));
            boundary.pathname = leaf.pathname;
            await screen.update(element(true));
        }
        if (source) {
            // The browser normalizes the admitted address on its first write.
            // Expo then acknowledges the same leaf with different query encoding.
            await act(async () => {
                history.replaceState(history.state, '', `${leaf.pathname}?${leaf.searchParams.toString()}`);
            });
            await screen.update(element(true));
        }
        // Expo's nested Settings navigator publishes its index while its child
        // mounts. Browser custody must retain the admitted destination.
        await act(async () => {
            boundary.pathname = parentPath;
            history.replaceState(history.state, '', boundary.pathname);
            boundary.dataReady = true;
        });
        await screen.update(element(true));
        const state = navigation().state;
        const target = state.tabs[state.groups[state.focusedGroupId].activeTabId].target;
        expect(hrefForDestinationRef(catalog, target)).toBe(source ? `${leaf.pathname}?${leaf.searchParams.toString()}` : href);
        const browserHref = leaf.pathname + leaf.search;
        expect(location.pathname + location.search).toBe(browserHref);

        if (admittedRecovery || password) {
            expect(navigations).toEqual([browserHref]);
            await act(async () => { expect(navigation().openHref('/settings', { replace: true })).toBe(true); });
            expect(location.pathname).toBe('/settings');
        }

        // A deliberate workspace action supersedes that pending child even
        // before Expo acknowledges it; the mirror repair must not trap people.
        await act(async () => { expect(navigation().openHref('/')).toBe(true); });
        expect(location.pathname).toBe('/');
        await act(async () => { expect(navigation().openHref('/settings')).toBe(true); });
        expect(location.pathname).toBe('/settings');
    });
    it.each(['shell', 'phone'] as const)('gives up the open page address once the %s workspace has no Account left', async presentation => {
        boundary.platform = 'web';
        boundary.pathname = '/settings';
        const location = {
            origin: 'https://workspace.test', pathname: boundary.pathname, search: '', hash: '',
            get href() { return this.origin + this.pathname + this.search + this.hash; },
        };
        const history = { state: null as unknown,
            replaceState(state: unknown, _unused: string, href?: string | URL | null) {
                this.state = state;
                if (!href) return;
                const next = new URL(href, 'https://workspace.test');
                location.pathname = next.pathname; location.search = next.search;
            },
            pushState(state: unknown, unused: string, href: string) { this.replaceState(state, unused, href); },
            go: () => {},
        };
        installBrowserBoundary({ innerWidth: presentation === 'phone' ? 390 : 1440, location, history, sessionStorage: { getItem: () => 'main' } });
        const catalog = resolveCompactAppDestinations({ pages: [], builtins: {
            externalSessions: false, inbox: false, workflows: false, friends: false,
        } });
        const element = (signedIn: boolean) => <WorkspaceProvider enabled={signedIn && presentation === 'shell'}
            phone={signedIn && presentation === 'phone'} catalog={catalog}>{navigation => React.createElement('WorkspaceOwner', { navigation })}</WorkspaceProvider>;
        const screen = await renderScreen(element(true));
        const navigation = () => screen.root.findByType('WorkspaceOwner').props.navigation as WorkspaceNavigationContextValue;
        await act(async () => { expect(navigation().openHref('/settings/teams/home-a/team-1')).toBe(true); });
        // While the workspace is open, Expo's parent index must not replace the page's address.
        await act(async () => history.replaceState(history.state, '', '/'));
        expect(location.pathname).toBe('/settings/teams/home-a/team-1');
        // Leaving the Home withdraws the Account; Expo then publishes Welcome at the root.
        await screen.update(element(false));
        await act(async () => history.replaceState(history.state, '', '/'));
        expect(location.pathname).toBe('/');
    });
    it('does not promote a generic chrome header over the destination identity', async () => {
        boundary.pathname = '/session/A1/info';
        storage.getState().applySettingsLocal({ sessionListHiddenTagIdsWhileRecording: {} });
        const catalog = resolveCompactAppDestinations({ pages: [], builtins: {
            externalSessions: false, inbox: false, workflows: false, friends: false,
        } });
        let options: React.ComponentProps<typeof Stack.Screen>['options'] = { headerTitle: t('sessionInfo.title') };
        let pageTitle: string | undefined;
        let hosted = true;
        function PageIdentity() { useDestinationPageTitle(pageTitle); return null; }
        const element = () => <WorkspaceProvider enabled catalog={catalog}>{navigation => {
            const group = navigation.state.groups[navigation.state.focusedGroupId];
            const tab = navigation.state.tabs[group.activeTabId];
            return <>
                <DestinationTitlesProbe navigation={navigation} catalog={catalog} />
                {hosted ? <DestinationInstanceHost tabId={tab.id} ref={tab.target} pathname={boundary.pathname} focused visible
                    navigation={navigation.navigationForTab(tab.id)}>
                    <Stack.Screen options={options} />
                    <PageIdentity />
                </DestinationInstanceHost> : null}
            </>;
        }}</WorkspaceProvider>;
        const screen = await renderScreen(element());
        const titles = () => screen.root.findByType('DestinationTitles').props.titles as ReadonlyMap<string, string>;
        expect([...titles().values()]).toEqual([t('session.untitled')]);
        options = { title: 'A named app page' };
        await screen.update(element());
        expect([...titles().values()]).toEqual(['A named app page']);
        pageTitle = 'The current page';
        await screen.update(element());
        expect([...titles().values()]).toEqual(['The current page']);
        pageTitle = undefined;
        await screen.update(element());
        expect([...titles().values()]).toEqual(['A named app page']);
        options = { title: undefined, headerTitle: 'App page' };
        await screen.update(element());
        // The retained destination keeps its last known name when only chrome is supplied.
        expect([...titles().values()]).toEqual(['A named app page']);
        options = { title: 'Inherited screen identity' };
        pageTitle = 'Last settled page';
        await screen.update(element());
        expect([...titles().values()]).toEqual(['Last settled page']);
        hosted = false;
        await screen.update(element());
        expect([...titles().values()]).toEqual(['Last settled page']);
    });
    it('shares live page identity across tabs, keeps inactive names fresh and retires it before a new route loads without persisting title publication', async () => {
        boundary.pathname = '/workflows/deploy'; boundary.params = { id: 'deploy' };
        boundary.platform = 'web';
        const history = { state: null as unknown, pushState(data: unknown) { this.state = data; }, replaceState(data: unknown) { this.state = data; } };
        installBrowserBoundary({ location: { pathname: boundary.pathname, search: '', hash: '' }, history, sessionStorage: { getItem: () => 'main' } });
        document.title = 'Happier';
        const catalog = resolveCompactAppDestinations({ pages: [], builtins: { externalSessions: false, inbox: false, workflows: true, friends: false } });
        const names = new Map([['deploy', 'Deploy Lumen'], ['release', 'Release Atlas']]);
        const element = () => <WorkspaceProvider enabled catalog={catalog}>{navigation => <>
            {React.createElement('WorkspaceOwner', { navigation })}
            <DestinationTitlesProbe navigation={navigation} catalog={catalog} />
            {Object.values(navigation.state.tabs).map(tab => <DestinationInstanceHost key={tab.id} tabId={tab.id}
                ref={tab.target} pathname={hrefForDestinationRef(catalog, tab.target) ?? ''} focused={tab.id === navigation.state.groups[navigation.state.focusedGroupId].activeTabId}
                visible navigation={navigation.navigationForTab(tab.id)}>
                <Stack.Screen options={{ headerTitle: 'Workflow' }} />
                {names.has(tab.target.params.id) ? <PageHeader alwaysShowTitle title={names.get(tab.target.params.id)!} /> : null}
            </DestinationInstanceHost>)}
        </>}</WorkspaceProvider>;
        const screen = await renderScreen(element());
        const navigation = () => screen.root.findByType('WorkspaceOwner').props.navigation as WorkspaceNavigationContextValue;
        const titles = () => screen.root.findByType('DestinationTitles').props.titles as ReadonlyMap<string, string>;
        const first = navigation().state.groups[navigation().state.focusedGroupId].activeTabId;
        expect(titles().get(first)).toBe('Deploy Lumen');
        expect(document.title).toBe('Deploy Lumen');
        names.set('deploy', '');
        await screen.update(element());
        expect(titles().get(first)).toBe(t('workflows.title'));
        expect(document.title).toBe(t('workflows.title'));
        names.set('deploy', 'Deploy Lumen');
        await screen.update(element());
        await act(async () => { navigation().openHref('/workflows/release', { mode: 'newTab' }); });
        const second = navigation().state.groups[navigation().state.focusedGroupId].activeTabId;
        expect(titles().get(second)).toBe('Release Atlas');
        expect(document.title).toBe('Release Atlas');
        names.set('deploy', 'Deploy renamed');
        await screen.update(element());
        expect(titles().get(first)).toBe('Deploy renamed');
        expect(navigation().state.fallbackTitlesByTabId).toEqual({});
        await act(async () => { navigation().openHref('/workflows/not-loaded', { tabId: second }); });
        expect(titles().get(second)).toBe(t('workflows.title'));
        expect(titles().get(first)).toBe('Deploy renamed');
        const latePublisher = navigation().publishDestinationTitle!;
        const oldTarget = navigation().state.tabs[first].target;
        names.clear();
        await act(async () => { boundary.scope = { ...boundary.scope, accountId: 'another-account' }; });
        await screen.update(element());
        await act(async () => { latePublisher(first, oldTarget, 'Old Account name'); });
        expect([...titles().values()]).toEqual([t('workflows.title')]);
    });
    it.each([false, true])('retains a Board source on cancelled navigation and hands it off on admission (phone=%s)', async phone => {
        const catalog = resolveCompactAppDestinations({ pages: [], builtins: {
            externalSessions: false, inbox: false, workflows: false, friends: false,
        } });
        let sidebar = applyOpenDetailsTab(createEmptyPaneDetailsState(), {
            tab: { key: 'board', kind: 'board', title: 'Board', resource: { kind: 'board' } }, openAs: 'pinned',
        });
        const screen = await renderScreen(<WorkspaceProvider enabled={!phone} phone={phone} catalog={catalog}>
            {navigation => React.createElement('WorkspaceOwner', { navigation })}
        </WorkspaceProvider>);
        const navigation = () => screen.root.findByType('WorkspaceOwner').props.navigation as WorkspaceNavigationContextValue;
        const href = '/session/A1/details?serverId=home-a&details=board';
        const onOpened = () => { sidebar = applyCloseDetailsTab(sidebar, 'board'); };
        const before = navigation().state;
        setActiveUnsavedChangesGuard({ isDirtyRef: { current: true }, requestDecision: async () => 'keepEditing', tag: 'board-handoff' });
        await act(async () => { openInWorkspace(navigation(), href, 'newTab', undefined, onOpened); });
        expect(navigation().state).toBe(before);
        expect(sidebar.tabsByKey.board).toBeDefined();
        clearActiveUnsavedChangesGuard();
        await act(async () => { openInWorkspace(navigation(), href, 'newTab', undefined, onOpened); });
        const state = navigation().state;
        expect(state.tabs[state.groups[state.focusedGroupId].activeTabId].target.kind).toBe('sessionDetails');
        expect(sidebar.tabsByKey.board).toBeUndefined();
        expect(sidebar.isOpen).toBe(false);
    });
    it.each(['/settings', '/settings/skills', '/settings/appearance', '/settings/account'] as const)('presents explicit phone-web navigation to %s after a Session', async href => {
        boundary.platform = 'web';
        const location = { pathname: '/session/A1', search: '?serverId=home-a&mobileSurface=collaboration', hash: '' };
        const history = { state: null as unknown,
            replaceState: (state: unknown, _unused: string, href?: string | URL | null) => {
                history.state = state;
                if (!href) return;
                const next = new URL(href, 'https://happier.invalid');
                location.pathname = next.pathname; location.search = next.search; location.hash = next.hash;
            },
            pushState: (state: unknown, unused: string, href: string) => history.replaceState(state, unused, href), go() {},
        };
        installBrowserBoundary({ location, history, sessionStorage: { getItem: () => 'main' } });
        const catalog = resolveCompactAppDestinations({ pages: [], builtins: { externalSessions: false, inbox: false, workflows: false, friends: false } });
        const element = () => <WorkspaceProvider enabled={false} phone catalog={catalog}>
            {navigation => React.createElement('WorkspaceOwner', { navigation })}
        </WorkspaceProvider>;
        const screen = await renderScreen(element());
        const navigation = () => screen.root.findByType('WorkspaceOwner').props.navigation as WorkspaceNavigationContextValue;
        // A direct external URL must replace the previously retained Session.
        location.pathname = href; location.search = '';
        boundary.pathname = href; boundary.params = {};
        await screen.update(element());
        const selected = () => {
            const state = navigation().state;
            return state.tabs[state.groups[state.focusedGroupId].activeTabId].target;
        };
        expect(hrefForDestinationRef(catalog, selected())).toBe(href);
        // The same owner handles a Settings press from inside an admitted Session.
        await act(async () => { navigation().openHref('/session/A2?serverId=home-a'); });
        await act(async () => { navigation().navigationForTab(navigation().state.groups[navigation().state.focusedGroupId].activeTabId).push(href); });
        expect(hrefForDestinationRef(catalog, selected())).toBe(href);
        expect(location.pathname).toBe(href);
    });
    it('opens Connected Account approval review beside a dirty preview and preserves it through subsequent preview navigation', async () => {
        const catalog = resolveCompactAppDestinations({ pages: [], builtins: { externalSessions: false, inbox: true, workflows: false, friends: false } });
        const screen = await renderScreen(<WorkspaceProvider enabled catalog={catalog}>
            {navigation => {
                const tab = navigation.state.tabs[navigation.state.groups[navigation.state.focusedGroupId].activeTabId];
                return <>
                    {React.createElement('WorkspaceOwner', { navigation })}
                    <DestinationInstanceHost tabId={tab.id} ref={tab.target} pathname={hrefForDestinationRef(catalog, tab.target) ?? ''}
                        focused visible navigation={navigation.navigationForTab(tab.id)}>
                        <ConnectedAccountActionApprovalNotice execution={{ approval: { approvalId: 'request-a', approvalPending: true },
                            binding: { scope: { serverId: 'home-a', accountId: 'alice' } } }} />
                    </DestinationInstanceHost>
                </>;
            }}
        </WorkspaceProvider>);
        const navigation = () => screen.root.findByType('WorkspaceOwner').props.navigation as WorkspaceNavigationContextValue;
        const before = navigation().state;
        const groupId = before.focusedGroupId;
        const editorTabId = before.groups[groupId].activeTabId;
        const target = before.tabs[editorTabId].target;
        const dirty = { current: true };
        const requestDecision = vi.fn(async () => 'keepEditing' as const);
        setActiveUnsavedChangesGuard({ isDirtyRef: dirty, requestDecision, tag: 'approval-retention-test' });
        await act(async () => {
            invokeTestInstanceHandler(screen.root.findByProps({ title: t('approvals.review') }), 'onPress');
        });
        const reviewed = navigation().state;
        expect(reviewed.tabs[editorTabId]).toMatchObject({ target, preview: false });
        expect(reviewed.groups[groupId].activeTabId).not.toBe(editorTabId);
        expect(hrefForDestinationRef(catalog, reviewed.tabs[reviewed.groups[groupId].activeTabId].target))
            .toBe('/inbox/approvals/request-a?serverId=home-a');
        expect(requestDecision).not.toHaveBeenCalled();
        expect(dirty.current).toBe(true);
        // The approval owns focus now; opening another preview must not retire the editor.
        clearActiveUnsavedChangesGuard();
        await act(async () => { navigation().openHref('/session/A2?serverId=home-a'); });
        expect(navigation().state.tabs[editorTabId]).toMatchObject({ target, preview: false });
    });
    it('retains qualified Project page and resource through mounted phone tab admission and activation', async () => {
        const catalog = resolveCompactAppDestinations({ pages: [], builtins: { externalSessions: false, inbox: false, workflows: false, friends: false } });
        const screen = await renderScreen(<WorkspaceProvider enabled={false} phone catalog={catalog}>
            {(navigation) => React.createElement('ProjectPhoneOwner', { navigation })}
        </WorkspaceProvider>);
        const navigation = () => screen.root.findByType('ProjectPhoneOwner').props.navigation as WorkspaceNavigationContextValue;
        const href = '/projects/wr_1/changes?serverId=home-b&worktreeId=checkout-a&layoutId=selected&comparisonId=comparison-a&initialFile=src%2Fa.ts';
        await act(async () => { navigation().phone?.openHref(href, 'newTab'); });
        const state = navigation().state;
        const tabId = state.groups[state.focusedGroupId].activeTabId;
        expect(state.tabs[tabId].target).toEqual({ kind: 'project', params: { workspaceRefId: 'wr_1', pageId: 'changes',
            serverId: 'home-b', worktreeId: 'checkout-a', layoutId: 'selected', comparisonId: 'comparison-a', initialFile: 'src/a.ts' } });
        await act(async () => { navigation().phone?.activateTab(tabId); });
        expect(boundary.mirrors.at(-1)).toBe(href);
    });
    beforeEach(async () => {
        // Existing navigation fixtures model a native/no-browser runtime unless
        // a test explicitly installs its own web History and location boundary.
        vi.stubGlobal('window', undefined);
        await upsertAndActivateServer({ serverUrl: 'https://home-a', name: 'home-a' });
        boundary.layouts = {};
        storage.setState({ ...initialStorageState, profileScope: { serverId: 'home-a', accountId: 'alice' }, isDataReady: true,
            localSettings: { ...initialStorageState.localSettings, titleStripThemeToggleVisible: false } }, true);
    });
    afterEach(() => { standardCleanup(); storage.setState(initialStorageState, true); boundary.mirrors = [];
        boundary.platform = 'ios'; boundary.tablet = false; boundary.pathname = '/session/A1'; boundary.params = { id: 'A1', serverId: 'home-a' };
        boundary.segments = null; boundary.renderScene = null;
        clearActiveUnsavedChangesGuard(); vi.unstubAllGlobals(); });
    it('adopts legacy App Details before the first panel selection in the admitted workspace instance', async () => {
        boundary.platform = 'web'; boundary.pathname = '/settings'; boundary.params = {};
        installBrowserBoundary({ location: { pathname: '/settings', search: '', hash: '' },
            history: { state: null, replaceState() {}, pushState() {}, go() {} },
            sessionStorage: { getItem: () => 'main' } });
        const catalog = resolveCompactAppDestinations({ pages: [], builtins: {
            externalSessions: false, inbox: false, workflows: false, friends: false,
        } });
        let pane!: ReturnType<typeof useAppPaneContext>;
        let open!: ReturnType<typeof useOpenAppRightSidebarTab>;
        function Probe() { pane = useAppPaneContext(); open = useOpenAppRightSidebarTab(); return null; }
        const screen = await renderScreen(<AppPaneProvider><WorkspaceProvider enabled catalog={catalog}>
            {navigation => <>{React.createElement('WorkspaceOwner', { navigation })}<Probe /></>}
        </WorkspaceProvider></AppPaneProvider>);
        await act(async () => {
            pane.dispatch({ type: 'openDetailsTab', scopeId: 'app', openAs: 'pinned',
                tab: { key: 'legacy-board', kind: 'board', title: 'Board', resource: { kind: 'board' } } });
            pane.dispatch({ type: 'releaseScope', scopeId: 'app' });
        });
        const legacyDetails = pane.getReadState().scopes.app.details;
        await act(async () => { open({ pluginId: 'happier.inspector', localId: 'inspector-panel' }); });
        const navigation = screen.root.findByType('WorkspaceOwner').props.navigation as WorkspaceNavigationContextValue;
        const destination = navigation.findOpenHref?.('/plugins/panels?pluginId=happier.inspector&destinationId=inspector-panel');
        expect(destination).toBeTruthy();
        const scopeId = qualifyPaneScopeId('app', destination!.tabId);
        expect(pane.getReadState().scopes[scopeId].details).toBe(legacyDetails);
        expect(pane.getReadState().scopes[scopeId].right.selectedDestination).toEqual({ kind: 'plugin',
            destination: { pluginId: 'happier.inspector', localId: 'inspector-panel' } });
        expect(pane.getReadState().scopes.app).toBeUndefined();
        expect((await import('@/sync/domains/state/filePaneUiState')).paneUiState.read('app')).toBeUndefined();
    });
    it('does not commit a hydration fallback when a ready settings route is re-admitted after remount', async () => {
        boundary.platform = 'web'; boundary.pathname = '/settings'; boundary.params = {};
        const history = { state: null as unknown,
            replaceState: (state: unknown) => { history.state = state; },
            pushState: (state: unknown) => { history.state = state; }, go: () => {},
        };
        installBrowserBoundary({ location: { pathname: '/settings', search: '', hash: '' }, history,
            sessionStorage: { getItem: () => 'main' } });
        const catalog = resolveCompactAppDestinations({ pages: [], builtins: { externalSessions: false, inbox: false, workflows: false, friends: false } });
        let loadingCommits = 0;
        function LoadingProbe() {
            React.useEffect(() => { loadingCommits += 1; }, []);
            return React.createElement('HydrationFallback');
        }
        const Body = () => React.createElement('SettingsBody');
        const element = (key: string, phone: boolean) => <WorkspaceProvider key={key} enabled={!phone} phone={phone} catalog={catalog}>
            {navigation => <>{React.createElement('WorkspaceOwner', { navigation })}
                <WorkspaceRouteEntry Body={Body} loadingFallback={<LoadingProbe />} /></>}
        </WorkspaceProvider>;
        const screen = await renderScreen(element('wide', false));
        expect(screen.root.findByType('WorkspaceOwner').props.navigation.active).toBe(true);
        loadingCommits = 0;
        await screen.update(element('phone', true));
        expect(screen.root.findByType('WorkspaceOwner').props.navigation.active).toBe(true);
        expect(screen.root.findAllByType('SettingsBody')).toHaveLength(0);
        expect(loadingCommits).toBe(0);
    });
    it.each([true, false])('never mounts an empty route modal for hosted History before/after hydration or resize (desktop=%s)', async desktop => {
        boundary.platform = 'web'; boundary.pathname = '/external/browse'; boundary.params = {}; boundary.dataReady = false;
        const location = { pathname: boundary.pathname, search: '', hash: '' };
        const history = { state: null as unknown,
            replaceState: (state: unknown) => { history.state = state; },
            pushState: (state: unknown) => { history.state = state; }, go: () => {},
        };
        installBrowserBoundary({ location, history, sessionStorage: { getItem: () => 'main' } });
        const catalog = resolveCompactAppDestinations({ pages: [], builtins: { externalSessions: true, inbox: false, workflows: false, friends: false } });
        const Body = () => React.createElement('HistoryBody');
        boundary.renderScene = () => <WorkspaceRouteEntry Body={Body} />;
        const element = () => <WorkspaceProvider enabled={desktop} phone={!desktop} catalog={catalog}>
            <WorkspaceRootStack><WorkspaceRootStack.Screen name="external/browse" options={() => ({ presentation: 'transparentModal' })} /></WorkspaceRootStack>
        </WorkspaceProvider>;
        const screen = await renderScreen(element());
        expect(screen.root.findAllByType('RouteModalShell')).toHaveLength(0);
        expect(screen.root.findAllByType('HistoryBody')).toHaveLength(0);
        await act(async () => { boundary.dataReady = true; screen.update(element()); });
        expect(screen.root.findAllByType('RouteModalShell')).toHaveLength(0);
        expect(screen.root.findAllByType('HistoryBody')).toHaveLength(0);
        for (const next of [!desktop, desktop]) {
            desktop = next;
            await act(async () => { screen.update(element()); });
            expect(screen.root.findAllByType('RouteModalShell')).toHaveLength(0);
        }
    });
    it.each(['web', 'ios', 'android'])('keeps unhosted History modal presentation on %s', async platform => {
        boundary.platform = platform; boundary.pathname = '/external/browse'; boundary.params = {};
        const catalog = resolveCompactAppDestinations({ pages: [], builtins: { externalSessions: platform !== 'web', inbox: false, workflows: false, friends: false } });
        const Body = () => React.createElement('HistoryBody');
        boundary.renderScene = () => <WorkspaceRouteEntry Body={Body} />;
        const presentation = platform === 'web' ? 'transparentModal' : 'modal';
        const screen = await renderScreen(<WorkspaceProvider enabled={false} phone catalog={catalog}>
            <WorkspaceRootStack><WorkspaceRootStack.Screen name="external/browse" options={{ presentation }} /></WorkspaceRootStack>
        </WorkspaceProvider>);
        const modal = screen.root.findByType('RouteModalShell');
        expect(modal.props.presentation).toBe(presentation);
        expect(modal.findAllByType('HistoryBody')).toHaveLength(1);
    });
    it('keeps a hosted History entry non-modal while an unhosted modal is current', async () => {
        boundary.platform = 'web'; boundary.pathname = '/new/index'; boundary.params = {};
        const history = { state: null as unknown, replaceState: (state: unknown) => { history.state = state; },
            pushState: (state: unknown) => { history.state = state; }, go: () => {} };
        installBrowserBoundary({ location: { pathname: '/new', search: '', hash: '' },
            history, sessionStorage: { getItem: () => 'main' } });
        const catalog = resolveCompactAppDestinations({ pages: [], builtins: { externalSessions: true, inbox: false, workflows: false, friends: false } });
        const screen = await renderScreen(<WorkspaceProvider enabled={false} phone catalog={catalog}>
            <WorkspaceRootStack>
                <WorkspaceRootStack.Screen name="external/browse" options={() => ({ presentation: 'transparentModal' })} />
                <WorkspaceRootStack.Screen name="new/index" options={{ presentation: 'modal' }} />
            </WorkspaceRootStack>
        </WorkspaceProvider>);
        const optionsFor = (name: string) => {
            const options = screen.root.findByProps({ name }).props.options;
            return typeof options === 'function' ? options({ route: { name, params: {} }, navigation: {} }) : options;
        };
        expect(optionsFor('external/browse').presentation).toBe('card');
        expect(optionsFor('new/index').presentation).toBe('modal');
    });
    it.each([
        ['/settings/no-body', '', false],
        ['/settings/plugins/acme.review/policy', '?subPath=bindings%2F1&subPath=bindings%2F2', false],
        ['/settings/no-body', '', true],
        ['/settings/plugins/acme.review/policy', '?subPath=bindings%2F1&subPath=bindings%2F2', true],
    ] as const)('retains Expo ownership for the unadmitted web location %s%s (desktop=%s)', async (pathname, search, desktop) => {
        boundary.platform = 'web'; boundary.pathname = pathname; boundary.params = {}; boundary.dataReady = false;
        // Match Expo's query boundary, including repeated values; the route
        // entry may render before the parent observes the browser mirror.
        const query = new URLSearchParams(search);
        for (const key of query.keys()) {
            const values = query.getAll(key);
            boundary.params[key] = values.length === 1 ? values[0] : values;
        }
        const history = { state: null as unknown, pushState: () => { throw new Error('Unadmitted route must not be projected'); },
            replaceState: (state: unknown, _unused: string, href?: string | URL | null) => {
                if (href) throw new Error('Unadmitted route must not be projected');
                history.state = state;
            } };
        installBrowserBoundary({ location: { pathname, search, hash: '' }, history,
            sessionStorage: { getItem: () => 'main' }, addEventListener: () => {}, removeEventListener: () => {} });
        const catalog = resolveCompactAppDestinations({ pages: [], builtins: {
            externalSessions: false, inbox: false, workflows: false, friends: false,
        } });
        const Body = () => React.createElement('ExpoOwnedBody');
        const screen = await renderScreen(<WorkspaceProvider enabled={desktop} phone={!desktop} catalog={catalog}>
            {navigation => <>{React.createElement('WorkspaceOwner', { navigation })}<WorkspaceRouteEntry Body={Body} /></>}
        </WorkspaceProvider>);
        const navigation = screen.root.findByType('WorkspaceOwner').props.navigation as WorkspaceNavigationContextValue;
        expect(navigation.active).toBe(false);
        expect(screen.root.findAllByType('ExpoOwnedBody')).toHaveLength(1);
        expect(boundary.mirrors).toEqual([]);
    });
    it('keeps an unready native phone route with its stack rather than the web workspace host', async () => {
        boundary.platform = 'ios'; boundary.dataReady = false;
        const catalog = resolveCompactAppDestinations({ pages: [], builtins: { externalSessions: false, inbox: false, workflows: false, friends: false } });
        const Body = () => React.createElement('NativeOwnedDraft');
        const screen = await renderScreen(<WorkspaceProvider enabled={false} phone catalog={catalog}>
            <WorkspaceRouteEntry Body={Body} />
        </WorkspaceProvider>);
        expect(screen.root.findAllByType('NativeOwnedDraft')).toHaveLength(1);
    });
    it('keeps a deliberately excluded web presentation with Expo rather than withholding its body', async () => {
        boundary.platform = 'web'; boundary.pathname = '/session/A1'; boundary.params = { id: 'A1' };
        const history = { state: null as unknown,
            replaceState: (state: unknown) => { history.state = state; },
            pushState: (state: unknown) => { history.state = state; }, go: () => {},
        };
        installBrowserBoundary({ location: { pathname: boundary.pathname, search: '', hash: '' }, history,
            sessionStorage: { getItem: () => 'main' } });
        const catalog = resolveCompactAppDestinations({ pages: [], builtins: { externalSessions: false, inbox: false, workflows: true, friends: false } });
        const Body = () => React.createElement('ExcludedWebBody');
        const screen = await renderScreen(<WorkspaceProvider enabled={false} catalog={catalog}>
            <WorkspaceRouteEntry Body={Body} />
        </WorkspaceProvider>);
        expect(screen.root.findAllByType('ExcludedWebBody')).toHaveLength(1);
    });
    it('admits an external browser-history commit without waiting for an Expo or Account publication', async () => {
        boundary.platform = 'web'; boundary.pathname = '/new'; boundary.params = {};
        const location = { pathname: '/new', search: '', hash: '' };
        const history = { state: null as unknown,
            replaceState: (state: unknown, _unused: string, href?: string | URL | null) => {
                history.state = state;
                if (!href) return;
                const next = new URL(href, 'https://happier.invalid');
                location.pathname = next.pathname; location.search = next.search; location.hash = next.hash;
            },
            pushState: (state: unknown, unused: string, href: string) => history.replaceState(state, unused, href), go: () => {},
        };
        installBrowserBoundary({ location, history, sessionStorage: { getItem: () => 'main' } });
        const catalog = resolveCompactAppDestinations({ pages: [], builtins: { externalSessions: false, inbox: false, workflows: true, friends: false } });
        const screen = await renderScreen(<WorkspaceProvider enabled catalog={catalog}>
            {navigation => React.createElement('WorkspaceOwner', { navigation })}
        </WorkspaceProvider>);
        const navigation = () => screen.root.findByType('WorkspaceOwner').props.navigation as WorkspaceNavigationContextValue;
        expect(navigation().ownsRoute).toBe(false);
        await act(async () => history.pushState({}, '', '/workflows/new?newSessionDraftSeedId=local-handoff'));
        expect(navigation().ownsRoute).toBe(true);
        expect(navigation().active).toBe(true);
        const group = navigation().state.groups[navigation().state.focusedGroupId];
        expect(navigation().state.tabs[group.activeTabId].target.params.newSessionDraftSeedId).toBe('local-handoff');
    });
    it('readmits a previously mirrored Run URL after an external Home-qualified visit', async () => {
        boundary.platform = 'web'; boundary.pathname = '/workflows'; boundary.params = {};
        const location = { pathname: '/workflows', search: '', hash: '' };
        const history = { state: null as unknown,
            replaceState: (state: unknown, _unused: string, href?: string | URL | null) => {
                history.state = state;
                if (!href) return;
                const next = new URL(href, 'https://happier.invalid');
                location.pathname = next.pathname; location.search = next.search; location.hash = next.hash;
            },
            pushState: (state: unknown, unused: string, href: string) => history.replaceState(state, unused, href), go: () => {},
        };
        installBrowserBoundary({ location, history, sessionStorage: { getItem: () => 'main' } });
        const catalog = resolveCompactAppDestinations({ pages: [], builtins: { externalSessions: false, inbox: false, workflows: true, friends: false } });
        const screen = await renderScreen(<WorkspaceProvider enabled catalog={catalog}>
            {navigation => React.createElement('WorkspaceOwner', { navigation })}
        </WorkspaceProvider>);
        const navigation = () => screen.root.findByType('WorkspaceOwner').props.navigation as WorkspaceNavigationContextValue;
        const target = () => {
            const state = navigation().state;
            return state.tabs[state.groups[state.focusedGroupId].activeTabId].target;
        };
        const { createWorkflowRunRoute } = await import('@/sync/domains/workflows/workflowRunRoute');
        const run = { kind: 'occurrence' as const, automationId: 'automation-one', runId: 'run-one' };
        const unqualified = createWorkflowRunRoute(run);
        await act(async () => { navigation().openHref(unqualified); });
        // The hosted Run route is written to the browser; Expo's navigator is not driven (P03 ORCH W1).
        expect({ url: `${location.pathname}${location.search}`, mirrors: boundary.mirrors }).toEqual({ url: unqualified, mirrors: [] });

        // Expo's imperative router changes native history before its query hooks publish.
        await act(async () => { history.pushState({}, '', createWorkflowRunRoute(run, 'unknown-home')); });
        expect(target().params.serverId).toBe('unknown-home');
        await act(async () => { history.pushState({}, '', unqualified); });

        expect(target()).toEqual(resolveDestinationRefFromHref(catalog, unqualified));
        expect(target().params.serverId).toBeUndefined();
    });
    it.each([[true, '/workflows/new'], [false, '/workflows/new'],
        [false, '/settings/prompts/skills'], [false, '/settings/prompts/templates'],
        [true, '/settings/session/runtime'], [true, '/settings/session/new-session-wizard']] as const)(
        'admits the cold web route once readiness arrives without a throwaway body (desktop=%s, path=%s)', async (desktop, pathname) => {
        boundary.platform = 'web'; boundary.dataReady = false; boundary.pathname = pathname; boundary.params = {};
        const location = { pathname, search: '', hash: '' };
        const history = { state: null as unknown,
            replaceState: (state: unknown) => { history.state = state; },
            pushState: (state: unknown) => { history.state = state; }, go: () => {},
        };
        installBrowserBoundary({ location, history, sessionStorage: { getItem: () => 'main' } });
        const catalog = resolveCompactAppDestinations({ pages: [], builtins: { externalSessions: false, inbox: false, workflows: true, friends: false } });
        let mounts = 0;
        const Body = () => {
            const hosted = useDestinationInstanceKey() !== null;
            React.useEffect(() => { mounts += 1; }, []);
            return React.createElement('EditableDraft', { hosted });
        };
        const element = () => <WorkspaceProvider enabled={desktop} phone={!desktop} catalog={catalog}>
            {navigation => {
                const group = navigation.state.groups[navigation.state.focusedGroupId];
                const tab = navigation.state.tabs[group.activeTabId];
                return <>{React.createElement('WorkspaceOwner', { navigation })}
                    <WorkspaceRouteEntry Body={Body} mirror={React.createElement('UrlMirror')} />
                    {navigation.active && <DestinationInstanceHost tabId={tab.id} ref={tab.target} pathname={pathname}
                        focused visible navigation={navigation.navigationForTab(tab.id)}><Body /></DestinationInstanceHost>}
                </>;
            }}
        </WorkspaceProvider>;
        const screen = await renderScreen(element());
        expect(screen.root.findByType('WorkspaceOwner').props.navigation.active).toBe(false);
        expect(screen.root.findAllByType('EditableDraft')).toHaveLength(0);
        expect(mounts).toBe(0);
        await act(async () => { boundary.dataReady = true; await screen.update(element()); });
        expect(screen.root.findByType('WorkspaceOwner').props.navigation.active).toBe(true);
        expect(screen.root.findByType('EditableDraft').props.hosted).toBe(true);
        expect(mounts).toBe(1);
        expect(screen.root.findAllByType('UrlMirror')).toHaveLength(1);
        expect(location.pathname).toBe(pathname);
        expect(boundary.mirrors.every(href => href.split('?')[0] === pathname)).toBe(true);
    });
    it.each(['usage', 'agents/custom', 'connected-services/connect', 'embeds/new', 'account/api-tokens/token-a', 'voice/conversations', 'personalize',
        'artifacts/new', 'artifacts/edit/document-a', 'workflows/new', 'workflows/edit', 'automations/new', 'boards/board-a', 'inbox',
        'external/browse', 'prompts/skills', 'prompts/templates', 'session/runtime',
        'session/new-session-wizard'])('retains the %s editor across mobile-web/desktop hosting changes', async pageId => {
        const appPage = /^(artifacts|workflows|automations|boards|inbox|external)(\/|$)/.test(pageId);
        const pathname = pageId === 'personalize' || appPage ? `/${pageId}` : `/settings/${pageId}`;
        const search = pageId === 'personalize' ? '?page=conversation' : '';
        boundary.platform = 'web'; boundary.pathname = pathname; boundary.params = {};
        const location = { pathname, search, hash: '' };
        const browserHistory = { state: null as unknown,
            replaceState: (state: unknown, _unused: string, href?: string | URL | null) => { browserHistory.state = state;
                if (!href) return;
                const url = new URL(href, 'https://happier.invalid'); location.pathname = url.pathname; location.search = url.search; location.hash = url.hash; },
            pushState: (state: unknown, unused: string, href: string) => browserHistory.replaceState(state, unused, href), go: () => {},
        };
        installBrowserBoundary({ location, history: browserHistory, sessionStorage: { getItem: () => 'main' } });
        const moduleName = pageId === 'agents/custom' ? 'agents/custom/index'
            : pageId === 'prompts/skills' || pageId === 'prompts/templates' ? `${pageId}/index`
            : pageId === 'account/api-tokens/token-a' ? 'account/api-tokens/[tokenId]' : pageId;
        const appModule = pageId === 'artifacts/edit/document-a' ? 'artifacts/edit/[id]'
            : pageId === 'boards/board-a' ? 'boards/[boardId]' : pageId === 'inbox' ? 'inbox/index'
                : pageId === 'workflows/new' ? 'workflows/[id]/index' : pageId;
        const moduleKey = pageId === 'personalize' || appPage ? `./(app)/${appModule}.tsx` : `./(app)/settings/${moduleName}.tsx`;
        const modules: Record<string, unknown> = {
            './(app)/settings/_layout.tsx': { default: ResizeLayout },
            './(app)/index.tsx': { WorkspaceRouteBody: () => null },
            [moduleKey]: { WorkspaceRouteBody: ResizeEditor },
        };
        registerWorkspaceRouteContext(Object.assign((key: string) => modules[key], { keys: () => Object.keys(modules) }));
        const catalog = resolveCompactAppDestinations({ pages: [], builtins: { externalSessions: pageId === 'external/browse', inbox: true, workflows: true, friends: false } });
        let desktop = true;
        const element = () => <WorkspaceProvider enabled={desktop} phone={!desktop} catalog={catalog}>
            {navigation => <>{React.createElement('WorkspaceOwner', { navigation })}<WorkspaceShell catalog={catalog} /></>}
        </WorkspaceProvider>;
        const screen = await renderScreen(element());
        const navigation = () => screen.root.findByType('WorkspaceOwner').props.navigation as WorkspaceNavigationContextValue;
        expect(navigation().active).toBe(true);
        // The native/browser layout boundary admits retained content after its slot is measured.
        await act(async () => {
            invokeTestInstanceHandler(screen.findByTestId('split-canvas-host'), 'onLayout', {
                nativeEvent: { layout: { x: 0, y: 0, width: 1000, height: 600 } },
            });
            const groupId = navigation().state.focusedGroupId;
            invokeTestInstanceHandler(screen.findByTestId(`split-canvas-content-slot-${groupId}`), 'onLayout', {
                nativeEvent: { layout: { x: 0, y: 40, width: 1000, height: 560 } },
            });
        });
        await act(async () => { screen.root.findByType('ResizeEditor').props.setDraft('unsaved draft'); });
        const tabId = navigation().state.groups[navigation().state.focusedGroupId].activeTabId;
        for (const next of [false, true, false]) {
            desktop = next;
            await act(async () => { screen.update(element()); });
            expect(navigation().active).toBe(true);
            expect(navigation().state.groups[navigation().state.focusedGroupId].activeTabId).toBe(tabId);
            expect(screen.root.findByType('ResizeEditor').props.draft).toBe('unsaved draft');
            expect(location.pathname).toBe(pathname);
            expect(location.search).toBe(search);
            if (pageId === 'personalize') expect(screen.root.findByType('ResizeEditor').props.params.page).toBe('conversation');
        }
    });
    it.each(['disabled', 'unready', 'entry'] as const)('retires a held desktop open when its workspace becomes %s', async transition => {
        const catalog = resolveCompactAppDestinations({ pages: [], builtins: { externalSessions: false, inbox: false, workflows: false, friends: false } });
        let enabled = true;
        let entry = false;
        const location = { pathname: '/session/A1', search: '', hash: '' };
        if (transition === 'entry') {
            boundary.platform = 'web';
            const history = { state: null as unknown, replaceState(state: unknown) { this.state = state; },
                pushState(state: unknown) { this.state = state; }, go: () => {} };
            installBrowserBoundary({ location, history, sessionStorage: { getItem: () => 'main' } });
        }
        const element = () => <WorkspaceProvider enabled={enabled} entry={entry} catalog={catalog}>{navigation => React.createElement('WorkspaceOwner', { navigation })}</WorkspaceProvider>;
        const screen = await renderScreen(element());
        const navigation = () => screen.root.findByType('WorkspaceOwner').props.navigation as WorkspaceNavigationContextValue;
        let settleDecision!: (value: 'discard') => void;
        setActiveUnsavedChangesGuard({ isDirtyRef: { current: true }, tag: 'desktop-retirement-test',
            requestDecision: () => new Promise(resolve => { settleDecision = resolve; }) });
        await act(async () => { navigation().openHref('/session/A4?serverId=home-a', { mode: 'newTab' }); });
        await act(async () => {
            if (transition === 'unready') boundary.dataReady = false;
            else enabled = false;
            if (transition === 'entry') { entry = true; location.pathname = '/join/invitation'; }
            screen.update(element());
        });
        const before = navigation().state;
        const layouts = boundary.layouts;
        boundary.mirrors = [];
        await act(async () => { settleDecision('discard'); });
        expect(navigation().state).toBe(before);
        expect(boundary.layouts).toBe(layouts);
        expect(boundary.mirrors).toEqual([]);
    });
    it.each(['open', 'activate', 'close', 'bulk-close', 'dispatch', 'back', 'forward'] as const)(
        'retires a held desktop %s continuation before the replacement Account layout is touched', async (operation) => {
            const catalog = resolveCompactAppDestinations({ pages: [], builtins: { externalSessions: false, inbox: false, workflows: false, friends: false } });
            const tab = (id: string) => ({ id, target: { kind: 'session', params: { id: id.toUpperCase(), serverId: 'home-a' } }, pinned: false, preview: false });
            let saved = createWorkspaceState(tab('a1'));
            for (const id of ['a2', 'a3']) saved = reduceWorkspaceState(saved, { type: 'openTab', groupId: 'group:1', tab: tab(id) });
            saved = reduceWorkspaceState(saved, { type: 'activateTab', groupId: 'group:1', tabId: 'a1' });
            boundary.layouts = Object.fromEntries(['alice', 'bob'].map(accountId => [workspaceLayoutScopeKey({ serverId: 'home-a', accountId, windowId: 'main' }), serializeWorkspaceLayout(saved)]));
            const element = () => <WorkspaceProvider enabled catalog={catalog}>{navigation => React.createElement('WorkspaceOwner', { navigation })}</WorkspaceProvider>;
            const screen = await renderScreen(element());
            const navigation = () => screen.root.findByType('WorkspaceOwner').props.navigation as WorkspaceNavigationContextValue;
            await act(async () => { navigation().activateTab('group:1', 'a2'); navigation().activateTab('group:1', 'a3'); });
            if (operation === 'forward') await act(async () => { navigation().back(); });
            let settleDecision!: (value: 'discard') => void;
            setActiveUnsavedChangesGuard({ isDirtyRef: { current: true }, tag: 'desktop-account-custody-test',
                requestDecision: () => new Promise(resolve => { settleDecision = resolve; }) });
            const source = navigation();
            await act(async () => {
                switch (operation) {
                    case 'open': source.openHref('/session/A4?serverId=home-a', { mode: 'newTab' }); break;
                    case 'activate': source.activateTab('group:1', 'a2'); break;
                    case 'close': source.closeTab('group:1', source.state.groups['group:1'].activeTabId); break;
                    case 'bulk-close': source.closeTabs('group:1', ['a1', source.state.groups['group:1'].activeTabId]); break;
                    case 'dispatch': source.dispatch({ type: 'openTab', groupId: 'group:1', tab: tab('a4') }); break;
                    case 'back': source.back(); break;
                    case 'forward': source.forward(); break;
                }
            });
            await act(async () => { boundary.scope = { serverId: 'home-a', accountId: 'bob' }; screen.update(element()); });
            const before = navigation().state;
            const layouts = boundary.layouts;
            boundary.mirrors = [];
            await act(async () => { settleDecision('discard'); });
            expect(navigation().state).toBe(before);
            expect(boundary.layouts).toBe(layouts);
            expect(boundary.mirrors).toEqual([]);
        });
    // ADEMark A11: a sidebar re-open of a recently previewed Session reveals its parked preview tab instead of
    // retargeting the one preview tab (a cold Session mount per click). Desktop web, page loaded on a Session route.
    it('re-opens recently previewed Sessions in their parked preview tabs', async () => {
        const previous = { platform: boundary.platform, tablet: boundary.tablet, pathname: boundary.pathname, params: boundary.params };
        onTestFinished(() => { Object.assign(boundary, previous); });
        boundary.platform = 'web'; boundary.tablet = true;
        boundary.pathname = '/session/SHORT'; boundary.params = { id: 'SHORT', serverId: 'home-a' };
        installBrowserBoundary({ location: { pathname: '/session/SHORT', search: '?serverId=home-a', hash: '' },
            history: { state: null, replaceState() {}, pushState() {}, go() {} } });
        const catalog = resolveCompactAppDestinations({ pages: [], builtins: { externalSessions: false, inbox: false, workflows: false, friends: false } });
        const screen = await renderScreen(<WorkspaceProvider enabled catalog={catalog}>{navigation => React.createElement('WorkspaceOwner', { navigation })}</WorkspaceProvider>);
        const navigation = () => screen.root.findByType('WorkspaceOwner').props.navigation as WorkspaceNavigationContextValue;
        const activeTab = () => { const state = navigation().state; return state.tabs[state.groups[state.focusedGroupId].activeTabId]; };
        await act(async () => {});
        expect(activeTab().target.params.id).toBe('SHORT');
        const shortTab = activeTab().id;
        await act(async () => { navigation().openHref('/session/LONG?serverId=home-a'); });
        expect(activeTab().target.params.id).toBe('LONG');
        const longTab = activeTab().id;
        const visits: string[] = [];
        for (const id of ['SHORT', 'LONG', 'SHORT', 'LONG']) {
            await act(async () => { navigation().openHref(`/session/${id}?serverId=home-a`); });
            expect(activeTab().target.params.id).toBe(id);
            visits.push(activeTab().id);
        }
        expect({ distinct: longTab !== shortTab, visits }).toEqual({ distinct: true, visits: [shortTab, longTab, shortTab, longTab] });
    });

    it.each(['browser', 'title strip'] as const)('keeps pinned drafts through Back and Forward by %s and asks for a real departure', async (control) => {
        const initialHref = '/session/A1?serverId=home-a';
        const location = new URL(initialHref, 'https://workspace.test');
        const entries: Array<{ state: unknown; href: string }> = [{ state: null, href: initialHref }];
        let index = 0;
        const history = {
            get state() { return entries[index]!.state; },
            replaceState(state: unknown, _unused: string, href?: string | URL | null) {
                const next = href ? String(href) : entries[index]!.href;
                entries[index] = { state, href: next };
                location.href = new URL(next, location).href;
            },
            pushState(state: unknown, _unused: string, href: string) {
                entries.splice(index + 1, entries.length, { state, href });
                index++;
                location.href = new URL(href, location).href;
            },
            go(delta: number) {
                index += delta;
                location.href = new URL(entries[index]!.href, location).href;
                window.dispatchEvent(new PopStateEvent('popstate', { state: entries[index]!.state }));
            },
        };
        if (control === 'browser') {
            boundary.platform = 'web';
            installBrowserBoundary({ location, history, sessionStorage: { getItem: () => 'main' } });
        }
        const catalog = resolveCompactAppDestinations({ pages: [], builtins: { externalSessions: false, inbox: false, workflows: false, friends: false } });
        const requestDecision = vi.fn(async () => 'keepEditing' as const);
        function Draft(props: Readonly<{ tabId: string }>) {
            const [text, setValue] = React.useState('');
            const isDirtyRef = React.useRef(false);
            const setText = (value: string) => {
                isDirtyRef.current = value.length > 0;
                setValue(value);
            };
            useUnsavedChangesBeforeRemoveGuard({ isDirty: text.length > 0, isDirtyRef, onContinue: () => {},
                onDiscard: () => setText(''), requestDecision, tag: 'history-draft' });
            return React.createElement('HistoryDraft', { tabId: props.tabId, text, setText });
        }
        const screen = await renderScreen(<WorkspaceProvider enabled catalog={catalog}>{navigation => {
            const state = navigation.state;
            const group = state.groups[state.focusedGroupId];
            return <>
                {React.createElement('WorkspaceOwner', { navigation })}
                <AppShellTitleStrip columnVisible columnToggleAvailable onToggleColumn={() => {}} navigation={navigation} />
                {group.tabIds.map(tabId => {
                    const { target } = state.tabs[tabId];
                    return <DestinationInstanceHost key={tabId} tabId={tabId} ref={target} pathname={hrefForDestinationRef(catalog, target) ?? '/'}
                        focused={group.activeTabId === tabId} visible={group.activeTabId === tabId} navigation={navigation.navigationForTab(tabId)}>
                        <Draft tabId={tabId} />
                    </DestinationInstanceHost>;
                })}
            </>;
        }}</WorkspaceProvider>);
        const navigation = () => screen.root.findByType('WorkspaceOwner').props.navigation as WorkspaceNavigationContextValue;
        const group = () => navigation().state.groups[navigation().state.focusedGroupId];
        const pin = (tabId: string) => navigation().dispatch({ type: 'setPinned', tabId, pinned: true });
        const draft = (tabId: string) => screen.root.findAllByType('HistoryDraft').find(node => node.props.tabId === tabId)!.props;
        const traverse = async (direction: -1 | 1) => {
            if (control === 'browser') await act(async () => history.go(direction));
            else await screen.pressByTestIdAsync(direction === -1 ? 'app-shell-back' : 'app-shell-forward');
        };
        const first = group().activeTabId;
        await act(async () => {
            await navigation().openHref('/session/A2?serverId=home-a', { tabId: first });
            pin(first);
            await navigation().openHref('/session/B1?serverId=home-a', { mode: 'newTab' });
        });
        const second = group().activeTabId;
        expect(second).not.toBe(first);
        await act(async () => pin(second));
        await act(async () => draft(second).setText('second tab draft'));
        await traverse(-1);
        expect(requestDecision).not.toHaveBeenCalled();
        expect(group().activeTabId).toBe(first);
        expect(draft(second).text).toBe('second tab draft');

        await act(async () => draft(first).setText('first tab draft'));
        await traverse(-1);
        expect(requestDecision).toHaveBeenCalledOnce();
        expect(navigation().state.tabs[first].target.params.id).toBe('A2');
        await traverse(1);
        expect(requestDecision).toHaveBeenCalledOnce();
        expect(group().activeTabId).toBe(second);
        expect(draft(first).text).toBe('first tab draft');

        const consumeBackStep = vi.fn(() => true);
        const unregisterBackStep = navigation().registerBackStep(second, consumeBackStep);
        await traverse(-1);
        expect(requestDecision).toHaveBeenCalledTimes(2);
        expect(consumeBackStep).not.toHaveBeenCalled();
        expect(group().activeTabId).toBe(second);
        unregisterBackStep();

        // A step that stays on its page leaves the draft alone, so it is spent without the question.
        let openSteps = 1;
        const closeOwnStep = vi.fn(() => openSteps-- > 0);
        const unregisterOwnStep = navigation().registerBackStep(second, closeOwnStep, true);
        await traverse(-1);
        expect(closeOwnStep).toHaveBeenCalledOnce();
        expect(requestDecision).toHaveBeenCalledTimes(2);
        expect(group().activeTabId).toBe(second);
        expect(draft(second).text).toBe('second tab draft');
        unregisterOwnStep();

        await act(async () => { navigation().closeTab(group().id, second); });
        expect(requestDecision).toHaveBeenCalledTimes(3);
        expect(group().activeTabId).toBe(second);
        expect(draft(second).text).toBe('second tab draft');
    });

    it.each(['home', 'back', 'forward'] as const)('keeps the editor on cancel and follows the title strip %s on discard', async (operation) => {
        const catalog = resolveCompactAppDestinations({ pages: [], builtins: { externalSessions: false, inbox: false, workflows: false, friends: false } });
        const screen = await renderScreen(<WorkspaceProvider enabled catalog={catalog}>{navigation => <>
            {React.createElement('WorkspaceOwner', { navigation })}
            <AppShellTitleStrip columnVisible columnToggleAvailable onToggleColumn={() => {}} navigation={navigation} />
        </>}</WorkspaceProvider>);
        const navigation = () => screen.root.findByType('WorkspaceOwner').props.navigation as WorkspaceNavigationContextValue;
        await act(async () => { navigation().openHref('/session/A2?serverId=home-a'); navigation().openHref('/session/A3?serverId=home-a'); });
        if (operation === 'forward') await act(async () => { navigation().back(); });
        boundary.mirrors = [];
        const requestDecision = vi.fn<ActiveUnsavedChangesGuard['requestDecision']>()
            .mockResolvedValueOnce('keepEditing')
            .mockResolvedValueOnce('discard');
        const isDirtyRef = { current: true };
        const onHistoryLeave = vi.fn(() => navigation().back());
        setActiveUnsavedChangesGuard({ isDirtyRef, requestDecision, onHistoryLeave, tag: 'title-strip-owner-test' });
        const control = operation === 'home' ? 'app-shell-logo' : `app-shell-${operation}`;
        const editor = navigation().state;
        await screen.pressByTestIdAsync(control);
        expect(requestDecision).toHaveBeenCalledOnce();
        expect(navigation().state).toBe(editor);
        expect(isDirtyRef.current).toBe(true);
        expect(boundary.mirrors).toEqual([]);

        await screen.pressByTestIdAsync(control);
        expect(requestDecision).toHaveBeenCalledTimes(2);
        expect(boundary.mirrors).toEqual([operation === 'home' ? '/' : `/session/${operation === 'back' ? 'A2' : 'A3'}?serverId=home-a`]);
        expect(onHistoryLeave).toHaveBeenCalledTimes(operation === 'back' ? 1 : 0);
    });
    it.each([false, true])('opens Bot template Review while retaining its Session (phone=%s)', async phone => {
        const catalog = resolveCompactAppDestinations({ pages: [], builtins: { externalSessions: false, inbox: false, workflows: false, friends: false } });
        const source = { kind: 'artifact', serverId: 'home-a', artifactId: 'template-release' } as const;
        const sessionRef = { serverId: 'home-a', sessionId: 'A1' };
        const destination = buildBotTemplateRecipientRoute(source, 'home-a', sessionRef);
        const screen = await renderScreen(<WorkspaceProvider enabled={!phone} phone={phone} catalog={catalog}>
            {navigation => React.createElement('WorkspaceOwner', { navigation })}
        </WorkspaceProvider>);
        const navigation = () => screen.root.findByType('WorkspaceOwner').props.navigation as WorkspaceNavigationContextValue;
        const before = navigation().state;
        const sessionTabId = before.groups[before.focusedGroupId].activeTabId;
        await act(async () => { navigation().navigationForTab(sessionTabId).pushRetainingCurrent!(destination); });
        const after = navigation().state;
        const review = after.tabs[after.groups[after.focusedGroupId].activeTabId];
        expect(review.id).not.toBe(sessionTabId);
        expect(readBotTemplateRecipientRoute(review.target.params)).toEqual({ source, serverId: 'home-a', sessionRef });
        expect(after.tabs[sessionTabId]).toMatchObject({ target: before.tabs[sessionTabId].target, preview: false });
        expect(catalog.find(item => item.id === review.target.kind)?.visibility).toBe('hidden');
    });
    it.each([false, true])('expands a private template into its page while retaining the Session (phone=%s)', async phone => {
        const catalog = resolveCompactAppDestinations({ pages: [], builtins: { externalSessions: false, inbox: false, workflows: false, friends: false } });
        const destination = buildBotTemplateEditorRoute({ draftArtifactId: 'private-draft',
            sourceSessionRef: { serverId: 'home-a', sessionId: 'A1' }, presentation: 'page' });
        const screen = await renderScreen(<WorkspaceProvider enabled={!phone} phone={phone} catalog={catalog}>
            {navigation => React.createElement('WorkspaceOwner', { navigation })}
        </WorkspaceProvider>);
        const navigation = () => screen.root.findByType('WorkspaceOwner').props.navigation as WorkspaceNavigationContextValue;
        const before = navigation().state;
        const sessionTabId = before.groups[before.focusedGroupId].activeTabId;
        await act(async () => { navigation().navigationForTab(sessionTabId).pushRetainingCurrent!(destination); });
        const after = navigation().state;
        const page = after.tabs[after.groups[after.focusedGroupId].activeTabId];
        expect(page.id).not.toBe(sessionTabId);
        expect(hrefForDestinationRef(catalog, page.target)).toBe('/session/A1/template?serverId=home-a&artifactId=private-draft');
        expect(after.tabs[sessionTabId]).toMatchObject({ target: before.tabs[sessionTabId].target, preview: false });
    });
    it('reopens the same review once while retaining its editor and permits a distinct review', async () => {
        const catalog = resolveCompactAppDestinations({ pages: [], builtins: { externalSessions: false, inbox: true, workflows: false, friends: false } });
        const screen = await renderScreen(<WorkspaceProvider enabled catalog={catalog}>{navigation => React.createElement('WorkspaceOwner', { navigation })}</WorkspaceProvider>);
        const navigation = () => screen.root.findByType('WorkspaceOwner').props.navigation as WorkspaceNavigationContextValue;
        const initial = navigation().state;
        const editor = initial.groups[initial.focusedGroupId].activeTabId;
        const open = (id: string) => navigation().navigationForTab(editor).pushRetainingCurrent!(`/inbox/approvals/${id}?serverId=home-a`);
        await act(async () => { open('request-a'); });
        const first = navigation().state;
        const review = first.groups[first.focusedGroupId].activeTabId;
        await act(async () => { open('request-a'); });
        const reopened = navigation().state;
        expect(reopened.groups[reopened.focusedGroupId].activeTabId).toBe(review);
        expect(Object.keys(reopened.tabs)).toHaveLength(Object.keys(first.tabs).length);
        expect(reopened.tabs[editor]).toMatchObject({ preview: false });
        await act(async () => { open('request-b'); });
        expect(Object.keys(navigation().state.tabs)).toHaveLength(Object.keys(first.tabs).length + 1);
    });
    it('returns from retained Environment settings to its original phone browser tab after changing settings params', async () => {
        boundary.platform = 'web';
        const initialHref = '/session/A1?serverId=home-a';
        const location = new URL(initialHref, 'https://workspace.test');
        const entries: Array<{ state: unknown; href: string }> = [{ state: null, href: initialHref }];
        let index = 0;
        const history = {
            get state() { return entries[index]!.state; },
            replaceState(state: unknown, _unused: string, href?: string | URL | null) {
                const next = href ? String(href) : entries[index]!.href;
                entries[index] = { state, href: next };
                location.href = new URL(next, location).href;
            },
            pushState(state: unknown, _unused: string, href: string) {
                entries.splice(index + 1, entries.length, { state, href });
                index += 1;
                location.href = new URL(href, location).href;
            },
            go(delta: number) {
                index += delta;
                location.href = new URL(entries[index]!.href, location).href;
                window.dispatchEvent(new PopStateEvent('popstate', { state: entries[index]!.state }));
            },
        };
        installBrowserBoundary({ location, history, sessionStorage: { getItem: () => 'main' } });
        const catalog = resolveCompactAppDestinations({ pages: [], builtins: { externalSessions: false, inbox: false, workflows: false, friends: false } });
        const screen = await renderScreen(<WorkspaceProvider phone enabled={false} catalog={catalog}>
            {navigation => React.createElement('WorkspaceOwner', { navigation })}
        </WorkspaceProvider>);
        const navigation = () => screen.root.findByType('WorkspaceOwner').props.navigation as WorkspaceNavigationContextValue;
        const activeTab = () => {
            const { state } = navigation();
            return state.tabs[state.groups[state.focusedGroupId].activeTabId];
        };
        const editor = activeTab();
        const settingsHref = '/deployments/source-app?deploymentEnvironment=staging&deploymentTab=settings&deploymentSection=database-access';
        await act(async () => navigation().navigationForTab(editor.id).pushRetainingCurrent!(settingsHref));
        const settings = activeTab();
        expect(settings.id).not.toBe(editor.id);
        const settingsNavigation = navigation().navigationForTab(settings.id);
        await act(async () => { settingsNavigation.setParams!({ deploymentSection: 'general' }); });
        await act(async () => { settingsNavigation.returnToRetained?.(); });
        expect(activeTab()).toMatchObject({ id: editor.id, target: editor.target });
        expect(location.pathname + location.search).toBe(initialHref);
        await act(async () => history.go(1));
        expect(activeTab().id).toBe(settings.id);
        expect(location.search).toContain('deploymentSection=general');
        await act(async () => { settingsNavigation.returnToRetained?.(); });
        expect(activeTab().id).toBe(editor.id);
        await act(async () => { await navigation().openHref(settingsHref); });
        expect(navigation().navigationForTab(activeTab().id).returnToRetained?.()).toBe(false);
    });

    it.each(['browser', 'page header'] as const)('keeps the original phone Home destination when opening Settings from a root Wizard modal and returning by %s', async backControl => {
        boundary.platform = 'web';
        boundary.pathname = '/';
        boundary.params = {};
        boundary.dataReady = true;
        boundary.width = 390;
        onTestFinished(() => { boundary.width = 800; });
        storage.getState().applySettingsLocal({ newSessionPresentationModeV1: 'modal' });
        const location = new URL('/', 'https://workspace.test');
        const entries: Array<{ state: unknown; href: string }> = [{ state: null, href: '/' }];
        let index = 0;
        const history = {
            get state() { return entries[index]!.state; },
            replaceState(state: unknown, _unused: string, href?: string | URL | null) {
                const next = href ? String(href) : entries[index]!.href;
                entries[index] = { state, href: next };
                location.href = new URL(next, location).href;
            },
            pushState(state: unknown, _unused: string, href: string) {
                entries.splice(index + 1, entries.length, { state, href });
                index += 1;
                location.href = new URL(href, location).href;
            },
            go(delta: number) {
                index += delta;
                location.href = new URL(entries[index]!.href, location).href;
                window.dispatchEvent(new PopStateEvent('popstate', { state: entries[index]!.state }));
            },
        };
        installBrowserBoundary({ location, history, sessionStorage: { getItem: () => 'main' } });
        const catalog = resolveCompactAppDestinations({ pages: [], builtins: { externalSessions: false, inbox: false, workflows: false, friends: false } });
        function SettingsCommand() {
            const router = useDestinationRouter();
            return React.createElement('SettingsCommand', { open: () => router.push('/settings') });
        }
        const { SettingsPageSearch } = await import('@/components/settings/shell/SettingsPageSearch');
        const { SettingsPageSearchProvider } = await import('@/components/settings/shell/SettingsPageSearchContext');
        const element = () => <WorkspaceProvider phone enabled={false} catalog={catalog}>
            {navigation => {
                const { state } = navigation;
                const tab = state.tabs[state.groups[state.focusedGroupId].activeTabId]!;
                return <>{React.createElement('WorkspaceOwner', { navigation })}<SettingsCommand />
                    {backControl === 'page header' && tab.target.kind === 'settings' && (
                        <DestinationInstanceHost tabId={tab.id} ref={tab.target} pathname="/settings" focused visible phone
                            navigation={navigation.navigationForTab(tab.id)}>
                            <SettingsPageSearchProvider><SettingsPageSearch>{null}</SettingsPageSearch></SettingsPageSearchProvider>
                        </DestinationInstanceHost>
                    )}
                </>;
            }}
        </WorkspaceProvider>;
        const screen = await renderScreen(element());
        const navigation = () => screen.root.findByType('WorkspaceOwner').props.navigation as WorkspaceNavigationContextValue;
        const activeTab = () => {
            const { state } = navigation();
            return state.tabs[state.groups[state.focusedGroupId].activeTabId]!;
        };
        try {
            const home = activeTab();
            expect(home.target.kind).toBe('sessions');
            const sharedTabs = projectWorkspaceSharedTabs(navigation().state);
            await act(async () => {
                history.pushState({ id: 'expo-wizard' }, '', '/new');
                boundary.pathname = '/new';
                await screen.update(element());
            });
            expect(navigation().overlayActive).toBe(true);
            expect(activeTab().target).toBe(home.target);

            await act(async () => { screen.root.findByType('SettingsCommand').props.open(); });
            expect(location.pathname).toBe('/settings');
            expect(activeTab().target.kind).toBe('settings');
            expect(navigation().state.tabs[home.id]?.target).toBe(home.target);
            expect(projectWorkspaceSharedTabs(navigation().state)).toEqual(sharedTabs);

            if (backControl === 'page header') {
                await vi.waitFor(() => expect(screen.findHostByTestId('main-screen:back')).toBeTruthy());
                await screen.pressByTestIdAsync('main-screen:back');
            } else {
                await act(async () => history.go(-1));
            }
            expect(location.pathname).toBe('/new');
            expect(navigation().overlayActive).toBe(true);
            expect(activeTab().id).toBe(home.id);

            if (backControl === 'page header') {
                await act(async () => {
                    boundary.pathname = '/';
                    history.go(-1);
                    await screen.update(element());
                });
                await act(async () => { screen.root.findByType('SettingsCommand').props.open(); });
                expect(location.pathname).toBe('/settings');
                expect(screen.findByTestId('settings-page-header')).toBeTruthy();
                await vi.waitFor(() => expect(screen.findHostByTestId('main-screen:back')).toBeTruthy());
            }
        } finally { await screen.unmount(); }
    });

    it('closes a batch under one discard decision and preserves pinned tabs', async () => {
        const catalog = resolveCompactAppDestinations({ pages: [], builtins: { externalSessions: false, inbox: false, workflows: false, friends: false } });
        const screen = await renderScreen(<WorkspaceProvider enabled catalog={catalog}>{navigation => React.createElement('WorkspaceOwner', { navigation })}</WorkspaceProvider>);
        const navigation = () => screen.root.findByType('WorkspaceOwner').props.navigation as WorkspaceNavigationContextValue;
        await act(async () => {
            for (const id of ['A2', 'A3', 'A4']) navigation().openHref(`/session/${id}?serverId=home-a`, { mode: 'newTab' });
        });
        const state = navigation().state;
        const group = state.groups[state.focusedGroupId];
        const pinnedId = group.tabIds[1];
        await act(async () => { navigation().dispatch({ type: 'setPinned', tabId: pinnedId, pinned: true }); });
        let decision: 'keepEditing' | 'discard' = 'keepEditing';
        const requestDecision = vi.fn(async () => decision);
        setActiveUnsavedChangesGuard({ isDirtyRef: { current: true }, requestDecision, tag: 'batch-close-test' });
        const before = navigation().state;
        await act(async () => { navigation().closeTabs(group.id, group.tabIds); });
        expect(navigation().state).toBe(before);
        decision = 'discard';
        await act(async () => { navigation().closeTabs(group.id, group.tabIds); });
        expect(requestDecision).toHaveBeenCalledTimes(2);
        expect(navigation().state.groups[group.id].tabIds).toEqual([pinnedId]);
        expect(navigation().state.recentlyClosed).toHaveLength(3);
    });
    it.each(['single', 'bulk'] as const)('protects a retained inactive editor from %s close through keep-editing, failed save and save-owned continuation', async mode => {
        const catalog = resolveCompactAppDestinations({ pages: [], builtins: { externalSessions: false, inbox: true, workflows: false, friends: false } });
        let editorTabId: string | null = null;
        let decision: 'keepEditing' | 'save' | 'discard' = 'keepEditing';
        let saveSucceeds = false;
        const guard: ActiveUnsavedChangesGuard = { isDirtyRef: { current: true }, requestDecision: vi.fn(async () => decision),
            onSave: () => saveSucceeds, continueOnSave: false, tag: 'retained-dirty-editor' };
        const screen = await renderScreen(<WorkspaceProvider enabled catalog={catalog}>{navigation => {
            const state = navigation.state;
            const group = state.groups[state.focusedGroupId];
            editorTabId ??= group.activeTabId;
            return <>{React.createElement('WorkspaceOwner', { navigation })}{state.tabs[editorTabId]
                ? <RetainedDirtyEditor tabId={editorTabId} guard={guard} focused={group.activeTabId === editorTabId} /> : null}</>;
        }}</WorkspaceProvider>);
        const navigation = () => screen.root.findByType('WorkspaceOwner').props.navigation as WorkspaceNavigationContextValue;
        await act(async () => { navigation().navigationForTab(editorTabId!).pushRetainingCurrent!('/inbox/approvals/request-a?serverId=home-a'); });
        expect(guard.requestDecision).not.toHaveBeenCalled();
        const before = navigation().state;
        const group = before.groups[before.focusedGroupId];
        const close = () => mode === 'bulk' ? navigation().closeTabs(group.id, group.tabIds) : navigation().closeTab(group.id, editorTabId!);
        expect(group.activeTabId).not.toBe(editorTabId);
        await act(async () => { close(); });
        expect(navigation().state).toBe(before);
        decision = 'save';
        await act(async () => { close(); });
        expect(navigation().state).toBe(before);
        expect(guard.isDirtyRef.current).toBe(true);
        saveSucceeds = true;
        await act(async () => { close(); });
        expect(navigation().state).toBe(before);
        expect(guard.isDirtyRef.current).toBe(false);
        guard.isDirtyRef.current = true;
        decision = 'discard';
        await act(async () => { close(); });
        expect(navigation().state.tabs[editorTabId!]).toBeUndefined();
        expect(navigation().state.recentlyClosed).toHaveLength(mode === 'bulk' ? 2 : 1);
    });
    it('opens a Capability link beside a dirty tab without asking to leave the draft', async () => {
        const { useCapabilityScope } = await import('@/components/capabilities/scope/useCapabilityScope');
        const { skillHref } = await import('@/components/settings/skills/skillsCollectionModel');
        const place = { t: 'machine', machineId: 'studio' } as const;
        const href = skillHref('review');
        const { useOpenPhoneHome } = await import('@/components/navigation/shell/PhoneHomeLogoButton');
        const catalog = resolveCompactAppDestinations({ pages: [], builtins: { externalSessions: false, inbox: true, workflows: false, friends: false } });
        const guard: ActiveUnsavedChangesGuard = { isDirtyRef: { current: true }, requestDecision: vi.fn(async () => 'keepEditing' as const), tag: 'capability-link-draft' };
        function CapabilityLink() {
            const { open } = useCapabilityScope(place);
            const openPhoneHome = useOpenPhoneHome();
            return React.createElement('CapabilityLink', { open: () => open(href), openPhoneHome });
        }
        let editorTabId: string | null = null;
        const screen = await renderScreen(<WorkspaceProvider enabled catalog={catalog}>{navigation => {
            const group = navigation.state.groups[navigation.state.focusedGroupId];
            editorTabId ??= group.activeTabId;
            return <>
                {React.createElement('WorkspaceOwner', { navigation })}
                <CapabilityLink />
                {navigation.state.tabs[editorTabId] ? <RetainedDirtyEditor tabId={editorTabId}
                    guard={guard} focused={group.activeTabId === editorTabId} /> : null}
            </>;
        }}</WorkspaceProvider>);
        try {
            const navigation = () => screen.root.findByType('WorkspaceOwner').props.navigation as WorkspaceNavigationContextValue;
            const target = navigation().state.tabs[editorTabId!].target;
            await act(async () => { openInWorkspace(navigation(), href, 'newTab'); });
            const group = () => navigation().state.groups[navigation().state.focusedGroupId];
            const skillTabId = group().activeTabId;
            expect(skillTabId).not.toBe(editorTabId);
            await act(async () => { navigation().activateTab(group().id, editorTabId!); });
            await act(async () => { screen.root.findByType('CapabilityLink').props.open(); });
            expect(guard.requestDecision).not.toHaveBeenCalled();
            const { groups, focusedGroupId, tabs } = navigation().state;
            expect(groups[focusedGroupId].activeTabId).toBe(skillTabId);
            expect(tabs[editorTabId!]).toMatchObject({ target, preview: false });
            expect(guard.isDirtyRef.current).toBe(true);

            await act(async () => { navigation().activateTab(group().id, editorTabId!); });
            await act(async () => { screen.root.findByType('CapabilityLink').props.openPhoneHome(); });
            expect(guard.requestDecision).toHaveBeenCalledOnce();
            expect(boundary.mirrors).not.toContain('/home');
            expect(group().activeTabId).toBe(editorTabId);
        } finally {
            await screen.unmount();
        }
    });
    it('opens a Search result beside a retained draft without asking to discard it', async () => {
        const { openChatWithFindSeed } = await import('../panes/fileFindSeedHandoff');
        const catalog = resolveCompactAppDestinations({ pages: [], builtins: { externalSessions: false, inbox: false, workflows: false, friends: false } });
        const href = '/session/A2?serverId=home-a';
        const dirty = { current: true };
        const requestDecision = vi.fn(async () => 'discard' as const);
        const guard: ActiveUnsavedChangesGuard = {
            isDirtyRef: dirty, requestDecision, onDiscard: () => { dirty.current = false; }, tag: 'search-draft',
        };
        function SearchResult() {
            const router = useDestinationRouter();
            return React.createElement('SearchResult', { open: () => openChatWithFindSeed({
                destination: { sessionId: 'A2', serverId: 'home-a' },
                open: () => router.navigate(href),
            }) });
        }
        let editorTabId: string | null = null;
        const screen = await renderScreen(<WorkspaceProvider enabled catalog={catalog}>{navigation => {
            const group = navigation.state.groups[navigation.state.focusedGroupId];
            editorTabId ??= group.activeTabId;
            return <>
                {React.createElement('WorkspaceOwner', { navigation })}
                <SearchResult />
                <RetainedDirtyEditor tabId={editorTabId} guard={guard} focused={group.activeTabId === editorTabId} />
            </>;
        }}</WorkspaceProvider>);
        const navigation = () => screen.root.findByType('WorkspaceOwner').props.navigation as WorkspaceNavigationContextValue;
        const group = () => navigation().state.groups[navigation().state.focusedGroupId];
        const target = navigation().state.tabs[editorTabId!].target;
        await act(async () => { openInWorkspace(navigation(), href, 'newTab'); });
        const resultTabId = group().activeTabId;
        expect(resultTabId).not.toBe(editorTabId);
        await act(async () => { navigation().activateTab(group().id, editorTabId!); });
        await act(async () => { await screen.root.findByType('SearchResult').props.open(); });
        expect(requestDecision).not.toHaveBeenCalled();
        expect(group().activeTabId).toBe(resultTabId);
        expect(navigation().state.tabs[editorTabId!].target).toBe(target);
        expect(dirty.current).toBe(true);
    });

    it('asks about a draft only when its page would go away, never for a tab opened or selected beside it', async () => {
        const catalog = resolveCompactAppDestinations({ pages: [], builtins: { externalSessions: false, inbox: true, workflows: false, friends: false } });
        let editorTabId: string | null = null;
        const guard: ActiveUnsavedChangesGuard = { isDirtyRef: { current: true }, requestDecision: vi.fn(async () => 'keepEditing' as const), tag: 'open-beside-draft' };
        const asked = () => { const count = vi.mocked(guard.requestDecision).mock.calls.length; vi.mocked(guard.requestDecision).mockClear(); return count; };
        const screen = await renderScreen(<WorkspaceProvider enabled catalog={catalog}>{navigation => {
            const group = navigation.state.groups[navigation.state.focusedGroupId];
            editorTabId ??= group.activeTabId;
            return <>{React.createElement('WorkspaceOwner', { navigation })}{navigation.state.tabs[editorTabId]
                ? <RetainedDirtyEditor tabId={editorTabId} guard={guard} focused={group.activeTabId === editorTabId} /> : null}</>;
        }}</WorkspaceProvider>);
        const navigation = () => screen.root.findByType('WorkspaceOwner').props.navigation as WorkspaceNavigationContextValue;
        const group = () => navigation().state.groups[navigation().state.focusedGroupId];
        const target = navigation().state.tabs[editorTabId!].target;
        await act(async () => { openInWorkspace(navigation(), '/session/A2?serverId=home-a', 'newTab'); });
        const besideId = group().activeTabId;
        expect(besideId).not.toBe(editorTabId);
        // The draft's tab is kept, so no later preview takes its place.
        expect(navigation().state.tabs[editorTabId!]).toMatchObject({ target, preview: false });
        await act(async () => { navigation().activateTab(group().id, editorTabId!); });
        await act(async () => { navigation().activateTab(group().id, besideId); });
        expect(group().activeTabId).toBe(besideId);
        await act(async () => { navigation().activateTab(group().id, editorTabId!); });
        await act(async () => {
            expect(await invokeWorkspaceAction({ actionId: 'workspace.tabs.open', input: { href: '/session/A3?serverId=home-a', mode: 'newTab' } })).toMatchObject({ ok: true });
        });
        const thirdTabId = group().activeTabId;
        expect(thirdTabId).not.toBe(editorTabId);
        await act(async () => {
            expect(await invokeWorkspaceAction({ actionId: 'workspace.tabs.activate', input: { tabId: editorTabId! } })).toMatchObject({ ok: true });
        });
        expect(group().activeTabId).toBe(editorTabId);
        expect(asked()).toBe(0);
        // Moving to a different page in this tab would replace the draft.
        const editorBeforeBack = navigation().state.tabs[editorTabId!];
        await act(async () => { navigation().navigationForTab(editorTabId!).push('/session/A4?serverId=home-a'); });
        expect(asked()).toBe(1);
        expect(navigation().state.tabs[editorTabId!]).toBe(editorBeforeBack);
        // Back returns to the third tab and leaves the editor and its draft in their own tab.
        await act(async () => { navigation().back(); });
        expect(asked()).toBe(0);
        expect(group().activeTabId).toBe(thirdTabId);
        expect(navigation().state.tabs[editorTabId!]).toMatchObject({ target, preview: false });
        expect(guard.isDirtyRef.current).toBe(true);
        await act(async () => { navigation().activateTab(group().id, editorTabId!); });
        const beforeClose = navigation().state;
        await act(async () => { navigation().closeTab(group().id, editorTabId!); });
        expect(asked()).toBe(1);
        expect(navigation().state).toBe(beforeClose);
        await act(async () => { navigation().activateTab(group().id, besideId); });
        await act(async () => { navigation().closeTab(group().id, editorTabId!); });
        expect(asked()).toBe(1);
        expect(navigation().state.tabs[editorTabId!]).toBeDefined();
        await screen.unmount();
    });
    it.each(['direct', 'action'] as const)('does not prompt a dirty active editor when %s close selects only pinned or other tabs', async mode => {
        const catalog = resolveCompactAppDestinations({ pages: [], builtins: { externalSessions: false, inbox: false, workflows: false, friends: false } });
        let retainedPinnedTabId: string | null = null;
        const pinnedGuard: ActiveUnsavedChangesGuard = { isDirtyRef: { current: true }, requestDecision: vi.fn(async () => 'keepEditing' as const), tag: 'pinned-dirty-editor' };
        const element = () => <WorkspaceProvider enabled catalog={catalog}>{navigation => <>
            {React.createElement('WorkspaceOwner', { navigation })}
            {retainedPinnedTabId && navigation.state.tabs[retainedPinnedTabId]
                ? <RetainedDirtyEditor tabId={retainedPinnedTabId} focused={false} guard={pinnedGuard} /> : null}
        </>}</WorkspaceProvider>;
        const screen = await renderScreen(element());
        const navigation = () => screen.root.findByType('WorkspaceOwner').props.navigation as WorkspaceNavigationContextValue;
        await act(async () => { navigation().openHref('/session/A2?serverId=home-a', { mode: 'newTab' }); });
        const group = navigation().state.groups[navigation().state.focusedGroupId];
        const inactiveId = group.tabIds.find(id => id !== group.activeTabId)!;
        await act(async () => { navigation().dispatch({ type: 'setPinned', tabId: inactiveId, pinned: true }); });
        retainedPinnedTabId = inactiveId;
        await screen.update(element());
        const requestDecision = vi.fn(async () => 'keepEditing' as const);
        setActiveUnsavedChangesGuard({ isDirtyRef: { current: true }, requestDecision, tag: 'surviving-active-editor' });
        const before = navigation().state;
        const close = async () => {
            if (mode === 'direct') navigation().closeTabs(group.id, [inactiveId]);
            else expect(await invokeWorkspaceAction({ actionId: 'workspace.tabs.close_others', input: { tabId: group.activeTabId } })).toMatchObject({ ok: true });
        };
        await act(async () => { await close(); });
        expect(navigation().state).toBe(before);
        expect(pinnedGuard.requestDecision).not.toHaveBeenCalled();
        pinnedGuard.isDirtyRef.current = false;
        await act(async () => { navigation().dispatch({ type: 'setPinned', tabId: inactiveId, pinned: false }); await close(); });
        expect(navigation().state.tabs[inactiveId]).toBeUndefined();
        expect(navigation().state.groups[group.id].activeTabId).toBe(group.activeTabId);
        expect(requestDecision).not.toHaveBeenCalled();
    });
    it.each(['cancel', 'account', 'selection'] as const)('retires a held bulk-close Action when its %s changes', async transition => {
        const catalog = resolveCompactAppDestinations({ pages: [], builtins: { externalSessions: false, inbox: true, workflows: false, friends: false } });
        let editorTabId: string | null = null;
        let resolveDecision!: (decision: 'discard') => void;
        const guard: ActiveUnsavedChangesGuard = { isDirtyRef: { current: true }, tag: 'held-close-action',
            requestDecision: () => new Promise(resolve => { resolveDecision = resolve; }) };
        const element = () => <WorkspaceProvider enabled catalog={catalog}>{navigation => {
            const state = navigation.state;
            const group = state.groups[state.focusedGroupId];
            editorTabId ??= group.activeTabId;
            return <>{React.createElement('WorkspaceOwner', { navigation })}{state.tabs[editorTabId]
                ? <RetainedDirtyEditor tabId={editorTabId} guard={guard} focused={group.activeTabId === editorTabId} /> : null}</>;
        }}</WorkspaceProvider>;
        const screen = await renderScreen(element());
        const navigation = () => screen.root.findByType('WorkspaceOwner').props.navigation as WorkspaceNavigationContextValue;
        await act(async () => { navigation().navigationForTab(editorTabId!).pushRetainingCurrent!('/inbox/approvals/request-a?serverId=home-a'); });
        const abort = new AbortController();
        const pending = invokeWorkspaceAction({ actionId: 'workspace.tabs.close_all', input: {}, signal: abort.signal });
        await act(async () => { await Promise.resolve(); });
        expect(typeof resolveDecision).toBe('function');
        await act(async () => {
            if (transition === 'cancel') abort.abort();
            else if (transition === 'account') { boundary.scope = { serverId: 'home-a', accountId: 'bob' }; screen.update(element()); }
            else navigation().openHref('/session/A2?serverId=home-a', { mode: 'newTab' });
        });
        const before = navigation().state;
        await act(async () => { resolveDecision('discard'); });
        expect(await pending).toMatchObject({ ok: false, errorCode: transition === 'cancel' ? 'action_cancelled'
            : transition === 'account' ? 'workspace_unavailable' : 'workspace_navigation_cancelled' });
        expect(navigation().state).toBe(before);
    });
    it.each(['single', 'bulk', 'action'] as const)('does not carry a held %s close into a replacement destination with the same tab identity', async mode => {
        const catalog = resolveCompactAppDestinations({ pages: [], builtins: { externalSessions: false, inbox: false, workflows: false, friends: false } });
        let editorTabId: string | null = null;
        let resolveDecision!: (decision: 'discard') => void;
        const guard: ActiveUnsavedChangesGuard = { isDirtyRef: { current: true }, tag: 'held-retarget-close',
            requestDecision: () => new Promise(resolve => { resolveDecision = resolve; }) };
        const screen = await renderScreen(<WorkspaceProvider enabled catalog={catalog}>{navigation => {
            const state = navigation.state;
            const group = state.groups[state.focusedGroupId];
            editorTabId ??= group.activeTabId;
            return <>{React.createElement('WorkspaceOwner', { navigation })}{state.tabs[editorTabId]
                ? <RetainedDirtyEditor tabId={editorTabId} guard={guard} focused={group.activeTabId === editorTabId} /> : null}</>;
        }}</WorkspaceProvider>);
        const navigation = () => screen.root.findByType('WorkspaceOwner').props.navigation as WorkspaceNavigationContextValue;
        const groupId = navigation().state.focusedGroupId;
        let pending: ReturnType<typeof invokeWorkspaceAction> | undefined;
        await act(async () => {
            if (mode === 'action') pending = invokeWorkspaceAction({ actionId: 'workspace.tabs.close_all', input: {} });
            else if (mode === 'single') navigation().closeTab(groupId, editorTabId!);
            else navigation().closeTabs(groupId, [editorTabId!]);
            await Promise.resolve();
        });
        expect(typeof resolveDecision).toBe('function');
        await act(async () => { navigation().dispatch({ type: 'setTarget', tabId: editorTabId!,
            target: { kind: 'session', params: { id: 'replacement', serverId: 'home-a' } } }); });
        const before = navigation().state;
        await act(async () => { resolveDecision('discard'); });
        if (pending) expect(await pending).toMatchObject({ ok: false, errorCode: 'workspace_navigation_cancelled' });
        expect(navigation().state).toBe(before);
        expect(navigation().state.tabs[editorTabId!].target.params.id).toBe('replacement');
    });
    it.each([true, false])('retains a cold Session Info URL while Expo mirrors its parent (ready=%s)', async ready => {
        boundary.platform = 'web';
        const infoPath = '/session/A1/info';
        boundary.pathname = '/session/A1';
        boundary.params = { id: 'A1', serverId: 'home-a' };
        boundary.dataReady = ready;
        const location = { pathname: infoPath, search: '?serverId=home-a', hash: '',
            origin: 'https://happier.test',
            get href() { return this.origin + this.pathname + this.search + this.hash; } };
        const history = { state: null as unknown,
            replaceState: (state: unknown, _unused: string, href?: string | URL | null) => {
                history.state = state;
                if (!href) return;
                const next = new URL(href, 'https://happier.test');
                location.pathname = next.pathname; location.search = next.search; location.hash = next.hash;
            },
            pushState: (state: unknown, unused: string, href: string) => history.replaceState(state, unused, href), go: () => {},
        };
        installBrowserBoundary({ location, history, sessionStorage: { getItem: () => 'main' } });
        const catalog = resolveCompactAppDestinations({ pages: [], builtins: {
            externalSessions: false, inbox: false, workflows: false, friends: false,
        } });
        let mounts = 0;
        let disposals = 0;
        function Info() {
            React.useEffect(() => { mounts += 1; return () => { disposals += 1; }; }, []);
            return React.createElement('ColdInfo');
        }
        const element = () => <WorkspaceProvider enabled catalog={catalog}>{navigation => {
            const group = navigation.state.groups[navigation.state.focusedGroupId];
            const tab = navigation.state.tabs[group.activeTabId];
            const href = hrefForDestinationRef(catalog, tab.target);
            return <>{React.createElement('WorkspaceProbe', { navigation })}
                {navigation.active && href?.split('?')[0] === infoPath && <Info />}
            </>;
        }}</WorkspaceProvider>;
        const screen = await renderScreen(element());
        const navigation = () => screen.root.findByType('WorkspaceProbe').props.navigation as WorkspaceNavigationContextValue;
        const currentHref = () => {
            const { state } = navigation();
            return hrefForDestinationRef(catalog, state.tabs[state.groups[state.focusedGroupId].activeTabId].target);
        };
        // The first navigator can serialize its index before the Account and tab owner are ready.
        if (!ready) {
            await act(async () => { history.replaceState(history.state, '', '/'); });
            expect(location.href).toBe(`https://happier.test${infoPath}?serverId=home-a`);
        }
        await act(async () => { boundary.dataReady = true; await screen.update(element()); });
        expect(currentHref()).toBe(`${infoPath}?serverId=home-a`);
        // The nested navigator emits its parent before acknowledging the cold leaf.
        await act(async () => { history.replaceState(history.state, '', '/session/A1?serverId=home-a'); });
        expect(location.pathname).toBe(infoPath);
        expect(currentHref()).toBe(`${infoPath}?serverId=home-a`);
        expect(mounts).toBe(1);
        expect(disposals).toBe(0);
        // Expo may emit an index after its child rendered, for example on remount during Account bootstrap.
        await act(async () => { boundary.pathname = infoPath; await screen.update(element()); });
        await act(async () => { history.replaceState(history.state, '', '/'); });
        expect(location.href).toBe(`https://happier.test${infoPath}?serverId=home-a`);
        expect(currentHref()).toBe(`${infoPath}?serverId=home-a`);
        expect(disposals).toBe(0);
        // Deliberate workspace navigation can still replace the protected address with its parent.
        await act(async () => { navigation().openHref('/session/A1?serverId=home-a', { replace: true }); });
        expect(currentHref()).toBe('/session/A1?serverId=home-a');
        expect(disposals).toBe(1);
    });
    it.each(['screen', 'modal'] as const)('adopts a created Session route when returning from /new in an initialized web workspace (mode=%s)', async mode => {
        boundary.platform = 'web';
        boundary.pathname = '/machines/M1';
        boundary.params = { id: 'M1', serverId: 'home-a' };
        boundary.dataReady = true;
        storage.getState().applySettingsLocal({ newSessionPresentationModeV1: mode });
        const location = { pathname: '/machines/M1', search: '?serverId=home-a', hash: '' };
        const history = { state: null as unknown,
            replaceState: (state: unknown, _unused: string, href?: string | URL | null) => {
                history.state = state;
                if (!href) return;
                const next = new URL(href, 'https://happier.test');
                location.pathname = next.pathname; location.search = next.search; location.hash = next.hash;
            },
            pushState: (state: unknown, unused: string, href: string) => history.replaceState(state, unused, href), go: () => {},
        };
        installBrowserBoundary({ location, history, sessionStorage: { getItem: () => 'main' } });
        const catalog = resolveCompactAppDestinations({ pages: [], builtins: {
            externalSessions: false, inbox: false, workflows: false, friends: false,
        } });
        const element = () => <WorkspaceProvider enabled catalog={catalog}>
            {navigation => React.createElement('WorkspaceOwner', { navigation })}
        </WorkspaceProvider>;
        const screen = await renderScreen(element());
        try {
            const navigation = () => screen.root.findByType('WorkspaceOwner').props.navigation as WorkspaceNavigationContextValue;
            const activeTab = () => {
                const { state } = navigation();
                return state.tabs[state.groups[state.focusedGroupId].activeTabId];
            };
            expect(activeTab().target.kind).toBe('machines');
            expect(navigation().active).toBe(true);

            await act(async () => {
                history.pushState(history.state, '', '/new?machineId=M1');
                boundary.pathname = '/new';
                boundary.params = { machineId: 'M1' };
                await screen.update(element());
            });
            expect(navigation().ownsRoute).toBe(false);
            expect(navigation().active).toBe(mode === 'modal');
            expect(navigation().overlayActive).toBe(mode === 'modal');

            await act(async () => {
                history.replaceState(history.state, '', '/session/S1?serverId=home-a');
                boundary.pathname = '/session/S1';
                boundary.params = { id: 'S1', serverId: 'home-a' };
                await screen.update(element());
            });
            expect(navigation().active).toBe(true);
            expect(navigation().overlayActive).toBe(false);
            expect(activeTab().target).toEqual({ kind: 'session', params: { id: 'S1', serverId: 'home-a' } });
            expect(location.pathname + location.search).toBe('/session/S1?serverId=home-a');
        } finally { await screen.unmount(); }
    });
    it.each<{ address: string; params: typeof boundary.params; phone: boolean; saved: boolean }>([
        { address: '/share/secret-token', params: { token: 'secret-token' }, phone: false, saved: false },
        { address: '/share/secret-token', params: { token: 'secret-token' }, phone: true, saved: false },
        { address: '/join/secret-token?target=home-target', params: { token: 'secret-token', target: 'home-target' }, phone: false, saved: true },
        { address: '/terminal/connect#key=secret-token', params: { '#': 'key=secret-token' }, phone: false, saved: false },
        { address: '/terminal/connect#key=secret-token', params: { '#': 'key=secret-token' }, phone: true, saved: true },
    ])('keeps Home under a link question opened in a fresh tab: $address (phone=$phone, saved tabs=$saved)', async ({ address, params, phone, saved }) => {
        boundary.platform = 'web';
        boundary.dataReady = true;
        const url = new URL(address, 'https://happier.test');
        boundary.pathname = url.pathname;
        boundary.params = params;
        const layoutKey = workspaceLayoutScopeKey({ ...boundary.scope, windowId: 'main' });
        if (saved) boundary.layouts = { [layoutKey]: serializeWorkspaceLayout(createWorkspaceState({ id: 'saved', pinned: false, preview: false,
            target: { kind: 'session', params: { id: 'S1', serverId: 'home-a' } } })) };
        const location = { pathname: url.pathname, search: url.search, hash: url.hash };
        const written: string[] = [];
        const history = { state: null as unknown,
            replaceState: (state: unknown, _unused: string, href?: string | URL | null) => {
                history.state = state;
                const next = new URL(href ?? location.pathname + location.search + location.hash, 'https://happier.test');
                location.pathname = next.pathname; location.search = next.search; location.hash = next.hash;
                written.push(JSON.stringify(state), next.pathname + next.search + next.hash);
            },
            pushState: (state: unknown, unused: string, href: string) => history.replaceState(state, unused, href), go: () => {},
        };
        installBrowserBoundary({ location, history, sessionStorage: { getItem: () => 'main' } });
        boundary.mirrors.length = 0;
        const catalog = resolveCompactAppDestinations({ pages: [], builtins: {
            externalSessions: false, inbox: false, workflows: false, friends: false,
        } });
        // The person's question stands alone until their Account is ready; then the shell comes in behind it.
        const element = (ready: boolean) => <WorkspaceProvider enabled={ready && !phone} phone={ready && phone} entry={!ready} catalog={catalog}>
            {navigation => React.createElement('WorkspaceOwner', { navigation })}
        </WorkspaceProvider>;
        const screen = await renderScreen(element(false));
        const navigation = () => screen.root.findByType('WorkspaceOwner').props.navigation as WorkspaceNavigationContextValue;
        const activeTab = () => {
            const { state } = navigation();
            return state.tabs[state.groups[state.focusedGroupId].activeTabId]!;
        };
        try {
            expect(navigation().active).toBe(false);
            await screen.update(element(true));
            expect(navigation()).toMatchObject({ active: true, overlayActive: true, ownsRoute: false });
            expect(activeTab().target).toEqual({ kind: 'sessions', params: {} });
            expect(location.pathname + location.search + location.hash).toBe(address);
            const home = activeTab().id;

            // Declining: Expo returns to its Home under the link.
            await act(async () => {
                history.replaceState(null, '', '/');
                boundary.pathname = '/';
                boundary.params = {};
                await screen.update(element(true));
            });
            expect(navigation()).toMatchObject({ active: true, overlayActive: false, ownsRoute: true });
            expect(activeTab()).toMatchObject({ id: home, target: { kind: 'sessions', params: {} } });
            expect(location.pathname + location.search + location.hash).toBe('/');

            // The link is a secret: it stays in the address it arrived in.
            const kept = JSON.stringify([boundary.layouts, navigation().state, projectWorkspaceSharedTabs(navigation().state),
                boundary.mirrors, written.filter(entry => entry !== address)]);
            expect(kept).not.toContain('secret-token');
        } finally { await screen.unmount(); }
    });
    it('releases a pending Account URL when sign-out withdraws workspace hosting', async () => {
        boundary.platform = 'web';
        boundary.pathname = '/';
        boundary.params = {};
        const location = { pathname: '/settings/account', search: '', hash: '' };
        const history = { state: null as unknown,
            replaceState: (state: unknown, _unused: string, href?: string | URL | null) => {
                history.state = state;
                if (!href) return;
                const next = new URL(href, 'https://happier.test');
                location.pathname = next.pathname; location.search = next.search; location.hash = next.hash;
            },
            pushState: (state: unknown, unused: string, href: string) => history.replaceState(state, unused, href), go: () => {},
        };
        installBrowserBoundary({ location, history, sessionStorage: { getItem: () => 'main' } });
        const catalog = resolveCompactAppDestinations({ pages: [], builtins: {
            externalSessions: false, inbox: false, workflows: false, friends: false,
        } });
        function CurrentLocation() {
            return React.createElement('CurrentLocation', { pathname: useCurrentRoutePathname() });
        }
        const element = (enabled: boolean) => <WorkspaceProvider enabled={enabled} catalog={catalog}>
            <CurrentLocation />
        </WorkspaceProvider>;
        const screen = await renderScreen(element(true));
        try {
            expect(location.pathname).toBe('/settings/account');
            await screen.update(element(false));
            // Auth retires the signed-in route to welcome while Expo may still mirror its root.
            await act(async () => { history.replaceState(history.state, '', '/'); });
            expect(location.pathname).toBe('/');
            expect(screen.root.findByType('CurrentLocation').props.pathname).toBe('/');
        } finally { await screen.unmount(); }
    });
    it('keeps Welcome at Home when sign-out retires the nested Settings route', async () => {
        boundary.platform = 'web';
        boundary.pathname = '/settings/account';
        boundary.params = {};
        const location = { pathname: boundary.pathname, search: '', hash: '' };
        const history = {
            state: null as unknown,
            replaceState(state: unknown, _unused: string, href?: string | URL | null) {
                history.state = state;
                if (href) location.pathname = new URL(href, 'https://happier.test').pathname;
            },
            pushState(state: unknown, unused: string, href: string) { history.replaceState(state, unused, href); },
            go() {},
        };
        installBrowserBoundary({ location, history, sessionStorage: { getItem: () => 'main' } });
        const catalog = resolveCompactAppDestinations({ pages: [], builtins: {
            externalSessions: false, inbox: false, workflows: false, friends: false,
        } });
        const element = (enabled: boolean) => <WorkspaceProvider enabled={enabled} catalog={catalog}><div /></WorkspaceProvider>;
        const screen = await renderScreen(element(true));
        try {
            // The Account lifecycle's before-mutation route reaches the mounted workspace.
            await act(async () => {
                await openWorkspaceHrefOrElse('/', () => { throw new Error('Expected the mounted workspace to own sign-out navigation'); });
            });
            expect(location.pathname).toBe('/');
            // When the private scene withdraws, Expo can publish its nested index.
            // Its navigation boundary has the public root only if the workspace handed it over.
            await act(async () => {
                boundary.pathname = boundary.mirrors.at(-1) ?? '/settings';
                history.replaceState(history.state, '', boundary.pathname);
                await screen.update(element(false));
            });
            expect(location.pathname).toBe('/');
        } finally { await screen.unmount(); }
    });
    it('admits the current browser location when readiness arrives before the Expo URL mirror', async () => {
        boundary.platform = 'web';
        boundary.pathname = '/session/A1';
        boundary.params = { id: 'A1', serverId: 'home-a' };
        boundary.dataReady = false;
        const location = { pathname: '/session/A1', search: '?serverId=home-a', hash: '' };
        const browserHistory = { state: null as unknown,
            replaceState: (state: unknown, _unused: string, href?: string | URL | null) => {
                browserHistory.state = state;
                if (!href) return;
                const url = new URL(href, 'https://happier.invalid');
                location.pathname = url.pathname; location.search = url.search; location.hash = url.hash;
            },
            pushState: (state: unknown, unused: string, href: string) => browserHistory.replaceState(state, unused, href),
            go: () => {},
        };
        installBrowserBoundary({ location, history: browserHistory, sessionStorage: { getItem: () => 'main' },
            addEventListener: () => {}, removeEventListener: () => {} });
        const catalog = resolveCompactAppDestinations({ pages: [], builtins: {
            externalSessions: false, inbox: false, workflows: false, friends: false,
        } });
        const screen = await renderScreen(<WorkspaceProvider enabled catalog={catalog}>
            {navigation => React.createElement('WorkspaceOwner', { navigation })}
        </WorkspaceProvider>);
        expect(screen.root.findByType('WorkspaceOwner').props.navigation.active).toBe(false);
        await act(async () => {
            // Browser navigation is authoritative even while Expo still presents A1's mirror inputs.
            location.pathname = '/session/A2';
            boundary.dataReady = true;
        });
        const navigation = screen.root.findByType('WorkspaceOwner').props.navigation as WorkspaceNavigationContextValue;
        const group = navigation.state.groups[navigation.state.focusedGroupId];
        expect(navigation.state.tabs[group.activeTabId].target.params.id).toBe('A2');
        expect(location.pathname).toBe('/session/A2');
    });
    it('titles the Home tab when pasted-link restoration enters the workspace from the public route', async () => {
        boundary.platform = 'web';
        boundary.pathname = '/restore';
        boundary.params = { view: 'link' };
        const location = { pathname: '/restore', search: '?view=link', hash: '' };
        const history = { state: null as unknown,
            pushState(data: unknown) { this.state = data; },
            replaceState(data: unknown) { this.state = data; },
            go() {},
        };
        installBrowserBoundary({ location, history, sessionStorage: { getItem: () => 'main' } });
        const catalog = resolveCompactAppDestinations({ pages: [], builtins: {
            externalSessions: false, inbox: false, workflows: false, friends: false,
        } });
        const app = (enabled: boolean) => <WorkspaceProvider enabled={enabled} catalog={catalog}>{navigation =>
            navigation.active ? <WorkspaceGroupTabs workspace={navigation} group={navigation.state.groups[navigation.state.focusedGroupId]}
                catalog={catalog} focused placement="bar" /> : null
        }</WorkspaceProvider>;
        const screen = await renderScreen(app(false));
        try {
            expect(screen.getTextContent()).not.toContain(t('common.home'));

            // Pairing's post-auth replacement publishes the browser root before Expo's route mirror catches up.
            location.pathname = '/';
            location.search = '';
            await screen.update(app(true));

            expect(screen.getTextContent()).toContain(t('common.home'));
        } finally {
            await screen.unmount();
        }
    });

    it('restores active tabs, focused split and MRU through a durable write and cold reload of an ambiguous URL', async () => {
        const catalog = resolveCompactAppDestinations({ pages: [], builtins: {
            externalSessions: false, inbox: false, workflows: false, friends: false,
        } });
        boundary.platform = 'web';
        boundary.pathname = '/';
        boundary.params = {};
        const history = { state: null as unknown,
            replaceState(data: unknown) { this.state = data; }, pushState(data: unknown) { this.state = data; } };
        installBrowserBoundary({ location: { pathname: '/', search: '', hash: '' }, history,
            sessionStorage: { getItem: () => 'r71-window' } });
        const element = () => <WorkspaceProvider enabled catalog={catalog}>
            {navigation => React.createElement('WorkspaceOwner', { navigation })}
        </WorkspaceProvider>;
        let screen = await renderScreen(element());
        const navigation = () => screen.root.findByType('WorkspaceOwner').props.navigation as WorkspaceNavigationContextValue;
        const blank = (id: string) => ({ id, target: { kind: 'newTab', params: {} }, pinned: true, preview: false });
        await act(async () => {
            navigation().dispatch({ type: 'openTab', groupId: 'group:1', tab: blank('left-a') });
            navigation().dispatch({ type: 'openTab', groupId: 'group:1', tab: blank('left-b') });
            navigation().dispatch({ type: 'openSplitTab', groupId: 'group:1', tab: blank('right-a'),
                newGroupId: 'right', axis: 'row', placement: 'after', availableSizePx: 1200,
                minimumFirstSizePx: 200, minimumSecondSizePx: 200 });
            navigation().dispatch({ type: 'openTab', groupId: 'right', tab: blank('right-b') });
            navigation().activateTab('group:1', 'left-a');
            navigation().activateTab('group:1', 'left-b');
            navigation().activateTab('right', 'right-a');
        });
        const expected = navigation().state;
        expect(expected.focusedGroupId).toBe('right');
        expect(expected.groups['group:1'].activeTabId).toBe('left-b');
        expect(expected.groups.right.mru.slice(0, 2)).toEqual(['right-a', 'right-b']);
        const key = workspaceLayoutScopeKey({ ...boundary.scope, windowId: 'main' });
        // The layout is stored in parts (head, frame, one entry per tab); keep exactly those bytes.
        const stored = getPersistenceStorage().getAllKeys().filter(entry => entry.startsWith('ui-state:workspace-layout'))
            .map(entry => [entry, getPersistenceStorage().getString(entry)!] as const);
        // The stored parts read back to the layout, with active/focus/MRU fields preserved.
        expect(parseWorkspaceLayout(workspaceLayoutsState.readStrict(key, value => value))).toEqual(expected);
        await screen.unmount();
        // Simulate process reload at the isolated device-KV boundary, not a warm owner cache.
        clearPersistenceStorage();
        for (const [entry, raw] of stored) getPersistenceStorage().set(entry, raw);
        history.state = null;
        expect(workspaceLayoutsState.readStrict(key)).toEqual(serializeWorkspaceLayout(expected));
        screen = await renderScreen(element());
        expect(navigation().state.groups).toEqual(expected.groups);
        expect(navigation().state.focusedGroupId).toBe(expected.focusedGroupId);
        expect(navigation().state.root).toEqual(expected.root);
        expect(navigation().state.tabs).toEqual(expected.tabs);
        // Restoring writes nothing back: every stored part keeps its bytes.
        for (const [entry, raw] of stored) expect(getPersistenceStorage().getString(entry)).toBe(raw);
        await screen.unmount();
    });
    it('admits the initial route over a restored layout without persisting until an explicit navigation', async () => {
        const catalog = resolveCompactAppDestinations({ pages: [], builtins: {
            externalSessions: false, inbox: false, workflows: false, friends: false,
        } });
        const saved = createWorkspaceState({ id: 'saved', target: { kind: 'session', params: { id: 'saved', serverId: 'home-a' } }, pinned: true, preview: false });
        boundary.layouts = { [workspaceLayoutScopeKey({ ...boundary.scope, windowId: 'main' })]: saved };
        const layouts = boundary.layouts;
        const screen = await renderScreen(<WorkspaceProvider enabled catalog={catalog}>{navigation => <NavigationProbe navigation={navigation} />}</WorkspaceProvider>);
        const navigation = () => screen.root.findByType('WorkspaceOwner').props.navigation as WorkspaceNavigationContextValue;
        const state = navigation().state;
        expect(state.tabs[state.groups[state.focusedGroupId].activeTabId].target.params.id).toBe('A1');
        expect(state.tabs.saved).toBeDefined();
        expect(boundary.layouts).toBe(layouts);
        act(() => { navigation().openHref('/session/A2?serverId=home-a', { mode: 'newTab' }); });
        expect(boundary.layouts).not.toBe(layouts);
        expect(Object.values(boundary.layouts)[0]).toEqual(serializeWorkspaceLayout(navigation().state));
        await screen.unmount();
    });
    it.each([true, false])('adopts the persisted terminal pane on a cold exact Home-alias URL (ready=%s)', async ready => {
        const endpoint = 'http://happier-agent-qa-find-search.localhost:3009';
        const alias = 'happier-agent-qa-find-search.localhost-3009';
        const home = 'srv_niq7wbpMyJviL4EtO5YlTEd0Us0Ou0nN';
        const sessionId = 'cmv88vp4l0062m2i1pvpsyc0i';
        const paneId = 'be022062-19f9-45a6-9adb-3fc5a79208d0';
        // Learn equivalence through the real profile producer before the cold mount.
        expect((await upsertServerProfile({ serverUrl: endpoint })).id).toBe(alias);
        const profile = await setServerProfileIdentityForUrl(endpoint, home);
        if (!profile) throw new Error('Home identity was not learned');
        // The MMKV backing is the testkit's isolated native-storage boundary.
        // Retire only the profile created for this case.
        onTestFinished(async () => {
            // Retire the browser boundary before native-profile cleanup.
            vi.stubGlobal('window', undefined);
            await setActiveServer({ serverId: 'home-a' });
            await removeServerProfile(profile.id);
        });
        await setActiveServer({ serverId: profile.id });
        boundary.scope = { serverId: profile.id, accountId: 'alice' };
        const saved = reduceWorkspaceState(createWorkspaceState({ id: paneId, target: { kind: 'session',
            params: { id: sessionId, serverId: home, bottom: 'terminal', right: 'terminal' } }, pinned: false, preview: false }),
            { type: 'openTab', groupId: 'group:1', tab: { id: 'saved-inbox', target: { kind: 'inbox', params: {} },
                pinned: false, preview: true } });
        const key = workspaceLayoutScopeKey({ ...boundary.scope, windowId: 'main' });
        // Use the app's writer, JSON storage round-trip and exact reader, not a copied layout shape.
        boundary.layouts = JSON.parse(JSON.stringify({ [key]: serializeWorkspaceLayout(saved) }));
        expect(parseWorkspaceLayout(boundary.layouts[key])).toEqual(saved);
        const persisted = boundary.layouts;
        boundary.platform = 'web';
        boundary.pathname = `/session/${sessionId}`;
        boundary.params = { serverId: alias, bottom: 'terminal' };
        boundary.dataReady = ready;
        const history = { state: null as unknown,
            replaceState(data: unknown) { this.state = data; }, pushState(data: unknown) { this.state = data; } };
        installBrowserBoundary({ location: { pathname: boundary.pathname, search: `?serverId=${alias}&bottom=terminal`, hash: '' },
            history, sessionStorage: { getItem: () => 'main' } });
        const catalog = resolveCompactAppDestinations({ pages: [], builtins: {
            externalSessions: false, inbox: true, workflows: false, friends: false,
        } });
        const screen = await renderScreen(<WorkspaceProvider enabled catalog={catalog}>
            {navigation => <NavigationProbe navigation={navigation} />}
        </WorkspaceProvider>);
        if (!ready) await act(async () => { boundary.dataReady = true; });
        const navigation = screen.root.findByType('WorkspaceOwner').props.navigation as WorkspaceNavigationContextValue;
        const state = navigation.state;
        const active = state.tabs[state.groups[state.focusedGroupId].activeTabId];
        expect(active.id).toBe(paneId);
        expect(active.target).toEqual(saved.tabs[paneId].target);
        expect(Object.keys(state.tabs)).toEqual([paneId, 'saved-inbox']);
        expect(screen.root.findByType('HostedIdentity').props.params.serverId).toBe(home);
        expect(createSessionPaneScopeId(sessionId, active.target.params.serverId, active.id))
            .toBe(createSessionPaneScopeId(sessionId, home, paneId));
        expect(boundary.layouts).toBe(persisted);
        // A pending sync publication can temporarily withdraw readiness after
        // restoration. Re-admitting the unchanged alias URL must keep custody.
        await act(async () => { boundary.dataReady = false; });
        await act(async () => { boundary.dataReady = true; });
        const resumed = screen.root.findByType('WorkspaceOwner').props.navigation as WorkspaceNavigationContextValue;
        expect(resumed.state.groups[resumed.state.focusedGroupId].activeTabId).toBe(paneId);
        // Explicit user intent writes the adopted pane through the real layout owner.
        await act(async () => { resumed.dispatch({ type: 'setPinned', tabId: paneId, pinned: true }); });
        expect(parseWorkspaceLayout(boundary.layouts[key])?.tabs[paneId]).toMatchObject({ pinned: true, target: active.target });
        await screen.unmount();
    });
    it('keeps an initial deep link selected when shared tabs hydrate afterwards', async () => {
        const catalog = resolveCompactAppDestinations({ pages: [], builtins: {
            externalSessions: false, inbox: false, workflows: false, friends: false,
        } });
        const screen = await renderScreen(<WorkspaceProvider enabled catalog={catalog}>
            {navigation => React.createElement('WorkspaceOwner', { navigation })}
        </WorkspaceProvider>);
        const state = (screen.root.findByType('WorkspaceOwner').props.navigation as WorkspaceNavigationContextValue).state;
        const initialId = state.groups[state.focusedGroupId].activeTabId;
        const remote = { id: 'saved-machine', target: { kind: 'settings', params: { pageId: 'machines/machine-a', id: 'machine-a' } }, pinned: false };
        const hydrated = reconcileWorkspaceSyncedTabs(state, { v: 1, tabsById: { [remote.id]: remote }, order: [remote.id], pairs: [] });
        expect(hydrated.groups[hydrated.focusedGroupId].activeTabId).toBe(initialId);
        expect(hydrated.tabs[initialId].target.params.id).toBe('A1');
    });
    it('binds tab commands only while active and uses the current focused group through mounted Actions', async () => {
        const catalog = resolveCompactAppDestinations({ pages: [], builtins: {
            externalSessions: false, inbox: false, workflows: false, friends: false,
        } });
        let invoke: (command: KeyboardCommandId) => boolean = () => false;
        function Commands() { invoke = useKeyboardCommand(); return null; }
        let enabled = true;
        const element = () => <WorkspaceProvider enabled={enabled} catalog={catalog}>
            {navigation => <KeyboardShortcutProvider handlers={{}}><WorkspaceKeyboardShortcuts /><Commands />{React.createElement('WorkspaceOwner', { navigation })}</KeyboardShortcutProvider>}
        </WorkspaceProvider>;
        const screen = await renderScreen(element());
        const navigation = () => screen.root.findByType('WorkspaceOwner').props.navigation as WorkspaceNavigationContextValue;
        const state = () => navigation().state;
        const originalGroupId = state().focusedGroupId;
        const originalTabId = state().groups[originalGroupId].activeTabId;
        await act(async () => { expect(invoke('workspace.tab.new')).toBe(true); });
        const emptyTabId = state().groups[originalGroupId].activeTabId;
        expect(state().tabs[emptyTabId]).toMatchObject({ target: { kind: 'newTab' }, preview: false });
        expect(emptyTabId).not.toBe(originalTabId);
        await act(async () => { navigation().dispatch({ type: 'splitTab', tabId: emptyTabId, sourceGroupId: originalGroupId,
            targetGroupId: originalGroupId, newGroupId: 'other-group', axis: 'row', placement: 'after',
            availableSizePx: 1600, minimumFirstSizePx: 320, minimumSecondSizePx: 320 }); });
        expect(state().focusedGroupId).toBe('other-group');
        await act(async () => { expect(invoke('workspace.tab.new')).toBe(true); });
        expect(state().groups[originalGroupId].tabIds).toEqual([originalTabId]);
        const lastTabId = state().groups['other-group'].activeTabId;
        await act(async () => { expect(invoke('workspace.tab.select1')).toBe(true); });
        expect(state().groups['other-group'].activeTabId).toBe(emptyTabId);
        await act(async () => { expect(invoke('workspace.tab.select9')).toBe(true); });
        expect(state().groups['other-group'].activeTabId).toBe(lastTabId);
        await act(async () => { expect(invoke('workspace.tab.next')).toBe(true); });
        expect(state().groups['other-group'].activeTabId).toBe(emptyTabId);
        await act(async () => { expect(invoke('workspace.tab.previous')).toBe(true); });
        expect(state().groups['other-group'].activeTabId).toBe(lastTabId);
        await act(async () => { invoke('workspace.tab.new'); });
        const thirdTabId = state().groups['other-group'].activeTabId;
        await act(async () => { invoke('workspace.tab.select1'); });
        await act(async () => { invoke('workspace.tab.next'); });
        expect(state().groups['other-group'].activeTabId).toBe(lastTabId);
        await act(async () => { invoke('workspace.tab.next'); });
        expect(state().groups['other-group'].activeTabId).toBe(thirdTabId);
        await act(async () => { invoke('workspace.tab.close'); });
        const beforeOutOfRange = state();
        await act(async () => { invoke('workspace.tab.select8'); });
        expect(state()).toBe(beforeOutOfRange);
        setActiveUnsavedChangesGuard({ isDirtyRef: { current: true }, requestDecision: async () => 'keepEditing', tag: 'workspace-keyboard-test' });
        await act(async () => { invoke('workspace.tab.close'); });
        expect(state()).toBe(beforeOutOfRange);
        clearActiveUnsavedChangesGuard();
        await act(async () => { invoke('workspace.tab.close'); });
        await act(async () => { invoke('workspace.tab.close'); });
        expect(state().groups['other-group']).toBeUndefined();
        expect(state().focusedGroupId).toBe(originalGroupId);
        expect(state().groups[originalGroupId].tabIds).toEqual([originalTabId]);
        await act(async () => { invoke('workspace.tab.close'); });
        expect(state().groups[originalGroupId].tabIds).toHaveLength(1);
        expect(state().tabs[state().groups[originalGroupId].activeTabId].target.kind).toBe('newTab');
        const closedState = state();
        await act(async () => { invoke('workspace.tab.next'); invoke('workspace.tab.previous'); });
        expect(state()).toBe(closedState);

        setActiveUnsavedChangesGuard({ isDirtyRef: { current: true }, requestDecision: async () => 'keepEditing', tag: 'workspace-reopen-test' });
        await act(async () => { expect(invoke('workspace.tab.reopen')).toBe(true); });
        expect(state()).toBe(closedState);
        clearActiveUnsavedChangesGuard();
        await act(async () => { invoke('workspace.tab.reopen'); });
        expect(state().groups[originalGroupId].activeTabId).toBe(originalTabId);
        expect(state().recentlyClosed).toEqual([]);
        enabled = false;
        await act(async () => { screen.update(element()); });
        expect(invoke('workspace.tab.next')).toBe(false);
        expect(invoke('workspace.history.back')).toBe(false);
        expect(invoke('workspace.tab.new')).toBe(false);
        expect(invoke('workspace.tab.close')).toBe(false);
        expect(invoke('workspace.tab.reopen')).toBe(false);
        expect(invoke('workspace.tab.select1')).toBe(false);
    });
    it('does not carry a guarded Action into the replacement Account workspace', async () => {
        const catalog = resolveCompactAppDestinations({ pages: [], builtins: {
            externalSessions: false, inbox: false, workflows: false, friends: false,
        } });
        const element = () => <WorkspaceProvider enabled catalog={catalog}>
            {(navigation) => React.createElement('WorkspaceOwner', { navigation })}
        </WorkspaceProvider>;
        const screen = await renderScreen(element());
        const navigation = () => screen.root.findByType('WorkspaceOwner').props.navigation as WorkspaceNavigationContextValue;
        await act(async () => {
            const state = navigation().state;
            const group = state.groups[state.focusedGroupId];
            navigation().closeTab(group.id, group.activeTabId);
        });
        expect(WORKSPACE_ACTION_OUTPUT_SCHEMAS['workspace.tabs.closed.list'].parse(await invokeWorkspaceAction({ actionId: 'workspace.tabs.closed.list', input: {} })).tabs).toHaveLength(1);
        const mounted = captureMountedWorkspaceAction();
        let settleDecision!: (value: 'discard') => void;
        setActiveUnsavedChangesGuard({ isDirtyRef: { current: true }, tag: 'account-change-test',
            requestDecision: () => new Promise((resolve) => { settleDecision = resolve; }) });
        const pending = invokeWorkspaceAction({ actionId: 'workspace.tabs.reopen', input: {} });
        await act(async () => {
            boundary.scope = { serverId: 'home-a', accountId: 'bob' };
            screen.update(element());
        });
        await act(async () => { settleDecision('discard'); });
        expect(await pending).toMatchObject({ ok: false, errorCode: 'workspace_unavailable' });
        expect(await mounted?.({ actionId: 'workspace.tabs.list', input: {} })).toMatchObject({ ok: false, errorCode: 'workspace_unavailable' });
        const listed = WORKSPACE_ACTION_OUTPUT_SCHEMAS['workspace.tabs.list'].parse(await invokeWorkspaceAction({ actionId: 'workspace.tabs.list', input: {} }));
        expect(listed.tabs).toHaveLength(1);
        expect(WORKSPACE_ACTION_OUTPUT_SCHEMAS['workspace.tabs.closed.list'].parse(await invokeWorkspaceAction({ actionId: 'workspace.tabs.closed.list', input: {} })).tabs).toEqual([]);
    });
    it('splits an explicitly selected inactive-group tab through the mounted measured canvas and resizes that split', async () => {
        const catalog = resolveCompactAppDestinations({ pages: [], builtins: {
            externalSessions: false, inbox: false, workflows: false, friends: false,
        } });
        let showCanvas = false;
        const screen = await renderScreen(<WorkspaceProvider enabled catalog={catalog}>
            {(navigation) => <>{React.createElement('WorkspaceOwner', { navigation })}
                {showCanvas ? <WorkspaceShell catalog={catalog} /> : null}</>}
        </WorkspaceProvider>);
        const state = () => (screen.root.findByType('WorkspaceOwner').props.navigation as WorkspaceNavigationContextValue).state;
        const sourceGroupId = state().focusedGroupId;
        await act(async () => {
            const navigation = screen.root.findByType('WorkspaceOwner').props.navigation as WorkspaceNavigationContextValue;
            navigation.dispatch({ type: 'setTarget', tabId: state().groups[sourceGroupId].activeTabId, target: { kind: 'newTab', params: {} } });
            showCanvas = true;
            expect(await invokeWorkspaceAction({ actionId: 'workspace.tabs.open', input: {} })).toMatchObject({ ok: true });
        });
        const inactiveTabId = state().groups[sourceGroupId].activeTabId;
        await act(async () => {
            expect(await invokeWorkspaceAction({ actionId: 'workspace.tabs.open', input: {} })).toMatchObject({ ok: true });
            invokeTestInstanceHandler(screen.findByTestId('split-canvas-host'), 'onLayout', { nativeEvent: { layout: { width: 3000, height: 1000 } } });
        });
        await act(async () => {
            expect(await invokeWorkspaceAction({ actionId: 'workspace.split', input: { direction: 'right' } })).toMatchObject({ ok: true });
        });
        const previouslyFocusedGroupId = state().focusedGroupId;
        await act(async () => {
            expect(await invokeWorkspaceAction({ actionId: 'workspace.split', input: { tabId: inactiveTabId, direction: 'down' } })).toMatchObject({ ok: true });
        });
        const root = state().root;
        expect(root).toMatchObject({ kind: 'split', first: { kind: 'split', axis: 'column' }, second: { id: previouslyFocusedGroupId, kind: 'leaf' } });
        expect(state().groups[state().focusedGroupId].tabIds).toEqual([inactiveTabId]);
        if (root.kind !== 'split' || root.first.kind !== 'split') throw new Error('The source group must own the new split');
        const splitId = root.first.id;
        await act(async () => {
            expect(await invokeWorkspaceAction({ actionId: 'workspace.resize', input: { splitId, ratio: 0.65 } }))
                .toMatchObject({ ok: false, errorCode: 'workspace_layout_unmeasured' });
            invokeTestInstanceHandler(screen.findByTestId(`split-canvas-split-${splitId}`), 'onLayout',
                { nativeEvent: { layout: { width: 1497, height: 1000 } } });
        });
        await act(async () => {
            expect(await invokeWorkspaceAction({ actionId: 'workspace.resize', input: { splitId, ratio: 0.65 } })).toMatchObject({ ok: true });
        });
        expect(state().root).toMatchObject({ first: { id: splitId, ratio: 0.65 } });
        const listed = WORKSPACE_ACTION_OUTPUT_SCHEMAS['workspace.tabs.list'].parse(await invokeWorkspaceAction({ actionId: 'workspace.tabs.list', input: {} }));
        expect(listed.tabs.find((tab) => tab.id === inactiveTabId)?.groupId).toBe(state().focusedGroupId);
        expect(listed.rootNodeId).toBe(state().root.id);
        expect(listed.splits).toEqual(expect.arrayContaining([expect.objectContaining({ id: splitId, axis: 'column', ratio: 0.65,
            firstNodeId: root.first.first.id, secondNodeId: root.first.second.id })]));
    });
    it('executes mounted Actions against real tabs, honors cancellation and retires with its owner', async () => {
        const catalog = resolveCompactAppDestinations({ pages: [], builtins: {
            externalSessions: false, inbox: false, workflows: false, friends: false,
        } });
        const screen = await renderScreen(<WorkspaceProvider enabled catalog={catalog}>
            {(navigation) => React.createElement('WorkspaceOwner', { navigation })}
        </WorkspaceProvider>);
        const navigation = () => screen.root.findByType('WorkspaceOwner').props.navigation as WorkspaceNavigationContextValue;
        const originalId = navigation().state.groups[navigation().state.focusedGroupId].activeTabId;
        const mounted = captureMountedWorkspaceAction();
        expect(mounted).not.toBeNull();
        await act(async () => {
            expect(await invokeWorkspaceAction({ actionId: 'workspace.tabs.open', input: { href: '/session/B1?serverId=home-b', mode: 'newTab' } })).toMatchObject({ ok: true });
        });
        const newId = navigation().state.groups[navigation().state.focusedGroupId].activeTabId;
        expect(newId).not.toBe(originalId);
        await act(async () => {
            expect(await invokeWorkspaceAction({ actionId: 'workspace.tabs.pin', input: { tabId: newId, pinned: true } })).toMatchObject({ ok: true });
            expect(await invokeWorkspaceAction({ actionId: 'workspace.tabs.open', input: { tabId: originalId, href: '/session/C1?serverId=home-c', mode: 'preview' } })).toMatchObject({ ok: true });
        });
        expect(navigation().state.tabs[newId]).toMatchObject({ pinned: true, target: { params: { id: 'B1', serverId: 'home-b' } } });
        expect(navigation().state.tabs[originalId].target.params).toEqual({ id: 'C1', serverId: 'home-c' });
        expect(Object.keys(navigation().state.tabs)).toHaveLength(2);
        const before = navigation().state;
        setActiveUnsavedChangesGuard({ isDirtyRef: { current: true }, requestDecision: async () => 'keepEditing', tag: 'workspace-action-test' });
        await act(async () => {
            expect(await invokeWorkspaceAction({ actionId: 'workspace.tabs.close', input: { tabId: originalId } })).toMatchObject({ ok: false, errorCode: 'workspace_navigation_cancelled' });
        });
        expect(navigation().state).toBe(before);
        clearActiveUnsavedChangesGuard();
        expect(await invokeWorkspaceAction({ actionId: 'workspace.split', input: { direction: 'right' } })).toMatchObject({ ok: false, errorCode: 'workspace_layout_unmeasured' });
        await act(async () => { screen.unmount(); });
        expect(await invokeWorkspaceAction({ actionId: 'workspace.tabs.list', input: {} })).toMatchObject({ ok: false, errorCode: 'unsupported_action' });
        expect(await mounted?.({ actionId: 'workspace.tabs.open', input: {} })).toMatchObject({ ok: false, errorCode: 'workspace_unavailable' });
    });
    it('routes hosted actions and cross-tab history through one owner with scoped server identity', async () => {
        const otherHome = await upsertServerProfile({ serverUrl: 'https://home-b', name: 'home-b' });
        const signIn = await TokenStorage.setCredentialsForServerUrlWithRollback(otherHome.serverUrl, { serverId: otherHome.id },
            { token: createAccountTokenForTests('alice', { currentAccount: true }) });
        onTestFinished(async () => {
            // Retire the browser boundary before native-profile cleanup.
            vi.stubGlobal('window', undefined);
            await signIn?.rollback();
            await removeServerProfile(otherHome.id);
        });
        const catalog = resolveCompactAppDestinations({ pages: [], builtins: {
            externalSessions: false, inbox: false, workflows: false, friends: false,
        } });
        let invoke: (command: KeyboardCommandId) => boolean = () => false;
        function Commands() { invoke = useKeyboardCommand(); return null; }
        const screen = await renderScreen(<WorkspaceProvider enabled catalog={catalog}>
            {navigation => <KeyboardShortcutProvider handlers={{}}><WorkspaceKeyboardShortcuts /><Commands /><NavigationProbe navigation={navigation} /></KeyboardShortcutProvider>}
        </WorkspaceProvider>);
        const navigation = () => screen.root.findByType('WorkspaceOwner').props.navigation as WorkspaceNavigationContextValue;
        expect(navigation().active).toBe(true);
        expect(invoke('workspace.history.back')).toBe(false);
        expect(screen.root.findByType('HostedIdentity').props.params).toEqual({ id: 'A1', serverId: 'home-a' });
        await act(async () => { screen.root.findByType('HostedIdentity').props.next(); });
        await act(async () => { navigation().openHref('/session/B1?serverId=home-b', { mode: 'newTab' }); });
        for (const [direction, id, serverId] of [['back', 'A2', 'home-a'], ['back', 'A1', 'home-a'], ['forward', 'A2', 'home-a'], ['forward', 'B1', 'home-b']] as const) {
            await act(async () => { expect(invoke(`workspace.history.${direction}`)).toBe(true); });
            expect(screen.root.findByType('HostedIdentity').props.params).toEqual({ id, serverId });
            expect(boundary.mirrors.at(-1)).toBe(`/session/${id}?serverId=${serverId}`);
        }
        const before = navigation().state;
        setActiveUnsavedChangesGuard({ isDirtyRef: { current: true }, requestDecision: async () => 'keepEditing', tag: 'keyboard-history' });
        await act(async () => { invoke('workspace.history.back'); });
        expect(navigation().state).toBe(before);
        clearActiveUnsavedChangesGuard();
        await act(async () => { invoke('workspace.history.back'); });
        await act(async () => { navigation().openHref('/session/D1?serverId=home-a', { mode: 'newTab' }); });
        expect(invoke('workspace.history.forward')).toBe(false);
        expect(screen.root.findByType('HostedIdentity').props.params.id).toBe('D1');
    });
});
