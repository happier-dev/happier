import React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// This list-shell test does not exercise Markdown. The patched package subpath
// is a genuine third-party boundary and may be absent before UI postinstall.
vi.mock('react-native-enriched-markdown/lib/module/web/streamingReveal.js', () => ({
    splitStreamingRevealTextParts: () => [],
}));

import { EntityDragDropLayerProvider } from '@/components/ui/treeDragDrop/entityDragDropHooks';
import { createEntityDragDropRuntime } from '@/components/ui/treeDragDrop/entityDragDropRuntime';
import { renderScreen } from '@/dev/testkit/render/renderScreen';
import { replaceCollapsedGroupKeys } from '@/sync/domains/state/disclosureUiState';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { flushHookEffects } from '@/dev/testkit/hooks/flushHookEffects';
import { findGestureByKind } from '@/dev/testkit/mocks/gestureHandler';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { createPlainSessionCurrentProjectionRecordFixture, createSessionFixture, createSessionListRenderableSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import type { SessionListRenderableSession } from '@/sync/domains/session/listing/sessionListRenderable';
import type { SessionListVirtualizedNode } from './sessionListVirtualizedNodes';
import { applyProjectAccountRowsFixture } from '@/dev/testkit/fixtures/projectAccountRows';
import { buildSessionOrganizationSessionKey } from '@/sync/domains/session/organization/keys';
import { buildSessionListServerScopedRowKey } from '@/sync/domains/session/listing/sessionListKeyNormalization';
import { ScmHostingProviderRefSchema } from '@happier-dev/protocol/scm/pullRequests';
import { HAPPIER_COLLECTION_LIST_METRICS, HAPPIER_COLLECTION_ROW_METRICS } from '@happier-dev/plugin-ui/presentation';
import { readShortRelativeTimeRefreshAtMs } from '@/utils/time/formatShortRelativeTime';

const SESSION_LIST_ROW_HEIGHT_DEFAULT = HAPPIER_COLLECTION_ROW_METRICS.height.detailed;
import { applySessionOrganizationLegacyTestSettings, buildSessionOrganizationSnapshotFromLegacyTestSettings } from './sessionOrganizationProjectionTestFixture';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { tryWriteServerEnabledBitInPlace } from '@happier-dev/protocol/features/serverEnabledBit';
import { buildProjectAccountRowPhysicalKeyV1, PROJECT_ACCOUNT_ROWS_ROUTE_V1 } from '@happier-dev/protocol/projects/projectAccountRowsV1';
import { buildMachineDisplayRenderableFromMachine } from '@/sync/domains/machines/machineDisplayRenderable';
import { buildSessionListCollapseContextKey, buildSessionListCollapseKey } from '@/sync/domains/session/listing/sessionListCollapseState';
import { CollectionSpacesV1Schema, type CollectionSpacesV1 } from '@happier-dev/protocol/collections/spaces/collectionSpacesV1';
import { selectCollectionSpace } from '@/sync/domains/session/listing/sessionListSpaces';
import { projectWorkspaceRefV1 } from '@happier-dev/protocol/workspaces/workspaceRefResolutionV1';
import { projectGroupIdentityKey } from '@/sync/domains/workspaces/projectGroupDisplay';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

let pinnedSessionKeysV1: string[] = [];
const announceForAccessibilitySpy = vi.hoisted(() => vi.fn());
const routerNavigateSpy = vi.hoisted(() => vi.fn());
const routerPushSpy = vi.hoisted(() => vi.fn());
const home = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(home);
vi.mock('socket.io-client', async (importOriginal) => (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
const { installDisconnectedServerSocketBoundary, restoreServerAccountForTest } = await import('@/dev/testkit/harness/serverAccountConnectionHarness');
installDisconnectedServerSocketBoundary();
const { loadSyncSingletonForTests } = await import('@/dev/testkit/harness/syncSingletonLoader');
await loadSyncSingletonForTests();
const { sync } = await import('@/sync/sync');
// Observe the real owners; HTTP below controls pending work, not Sync methods.
const fetchMoreSessionsMock = vi.spyOn(sync, 'fetchMoreSessions');
const refreshSessionsMock = vi.spyOn(sync, 'refreshSessions');
const hydrateSessionListRowsMock = vi.spyOn(sync, 'hydrateSessionListRows');
const { createEmptyAccountBootstrapHttpResponse } = await import('@/dev/testkit/fixtures/accountBootstrapHttpBoundary');
let connection: Awaited<ReturnType<typeof restoreServerAccountForTest>> | null = null;
let pendingSessionPage: Promise<void> | null = null;
let folderSnapshot: ReturnType<typeof buildSessionOrganizationSnapshotFromLegacyTestSettings> | undefined;
let answerLatestMessages: ((ids: string[]) => Response) | null = null;
let answerPreviewSessionSnapshots: ((ids: string[]) => Response) | null = null;
const projectRowsListPath = PROJECT_ACCOUNT_ROWS_ROUTE_V1 + '/list';
const request: typeof home.request = async (url, init) => {
    const parsed = new URL(String(url));
    if (parsed.pathname === '/v2/sessions') await pendingSessionPage;
    if (parsed.pathname === '/v2/sessions/read-batch' && typeof init?.body === 'string') {
        const body = JSON.parse(init.body);
        if (body.latestMessageOnly === true && answerLatestMessages) return answerLatestMessages(body.sessionIds);
        if (body.includeSnapshot === true && answerPreviewSessionSnapshots) return answerPreviewSessionSnapshots(body.sessionIds);
    }
    if (parsed.pathname === '/v2/session-organization') return Response.json({
        snapshot: folderSnapshot ?? buildSessionOrganizationSnapshotFromLegacyTestSettings({ serverId: 'srv_server_a', pinnedSessionKeysV1, sessionTagsV1 }),
    });
    if (parsed.pathname === projectRowsListPath) return home.request(url, init);
    return createEmptyAccountBootstrapHttpResponse(`${parsed.pathname}${parsed.search}`, init) ?? home.request(url, init);
};
// The index's folder barrel reaches production storage/transport owners. Install
// the genuine HTTP boundary before evaluating that graph.
const { buildSessionListIndexFromViewData, buildSessionListIndexNodeId } = await import('@/sync/domains/sessionList/sessionListIndex');
const { sessionMruState, readSessionMruOrder } = await import('@/sync/domains/session/navigation/recentSessions');
// Load the real fixture owners during collection, after installing the HTTP
// boundary, so the first behavior hook does not also pay for their cold graph.
const [
    { clearSessionListViewFilterRetentionForTests, buildSessionListViewCredentialScopeKey },
    { resetSessionListPaneRetentionForTests },
    { storage: realStorage },
    { resolveWarmCacheAccountScope, setWarmCacheAccountScope },
    { listServerProfiles, resolveServerProfileScopeId },
    { resetServerFeaturesClientForTests, primeServerFeaturesSnapshot },
    { captureActiveServerAccountScopeLifetime },
    { workflowTriggerQueryKey },
] = await Promise.all([
    import('./search/useSessionListViewFilters'),
    import('./sessionListPaneRetention'),
    import('@/sync/domains/state/storageStore'),
    import('@/sync/domains/state/warmCachePersistence'),
    import('@/sync/domains/server/serverProfiles'),
    import('@/sync/api/capabilities/serverFeaturesClient'),
    import('@/sync/domains/scope/activeServerAccountScope'),
    import('@/sync/domains/workflows/workflowTriggerQuery'),
]);
let homeA: string;
const organizationBatchPath = '/v2/session-organization/batch';
const organizationRequestsFor = (kind: 'pin' | 'tags') => home.requestsFor(organizationBatchPath)
    .filter(request => (request.input as { op?: { kind?: string } } | undefined)?.op?.kind === kind);
let keyboardRegistration: ReturnType<typeof import('@/keyboard/KeyboardShortcutProvider').useKeyboardShortcutContextSnapshot>['registration'] = null;
const nativeBoundary = vi.hoisted(() => ({ pathname: '', platformOs: 'ios' as 'ios' | 'android', window: { width: 390, height: 844 } }));
let filteredListingEnabled = false;
let previousRealStorageState: ReturnType<typeof import('@/sync/domains/state/storageStore').storage.getState> | undefined;
let previousWarmCacheAccountScope: string | null;

let sessionTagsV1: Record<string, string[]> = {};
let sessionListIdentityDisplay: 'avatar' | 'agentLogo' | 'none' | 'project' = 'avatar';
let sessionListStatusWords = false;
let layoutFixture: 'calm' | 'compact' | 'detailed' = 'calm';
let collectionSpacesV1: CollectionSpacesV1 = { v: 1, spaces: [] };
const virtualizedListCommits = vi.hoisted(() => ({ count: 0 }));
const virtualizedListState = vi.hoisted(() => ({
    current: null as null | {
        props: any | null;
        refHandle: unknown;
        reset(): void;
    },
}));
let allMachines = [
    {
        id: 'machine-target',
        seq: 1,
        createdAt: 1,
        updatedAt: 10,
        active: true,
        activeAt: 10,
        metadata: {
            displayName: 'Rebound workstation',
            host: 'target.local',
            platform: 'darwin',
            happyCliVersion: '0.0.0',
            happyHomeDir: '/Users/test/.happier',
            homeDir: '/Users/test',
        },
        metadataVersion: 1,
        accessTokenEncrypted: null,
        accessTokenNonce: null,
        daemonState: null,
        daemonStateVersion: 1,
    },
    {
        id: 'machine-other',
        seq: 1,
        createdAt: 1,
        updatedAt: 5,
        active: true,
        activeAt: 5,
        metadata: {
            displayName: 'Other workstation',
            host: 'other.local',
            platform: 'darwin',
            happyCliVersion: '0.0.0',
            happyHomeDir: '/Users/test/.happier',
            homeDir: '/Users/test',
        },
        metadataVersion: 1,
        accessTokenEncrypted: null,
        accessTokenNonce: null,
        daemonState: null,
        daemonStateVersion: 1,
    },
];
let storageState: Pick<ReturnType<typeof realStorage.getState>, 'sessionListRowsByServerId'> = { sessionListRowsByServerId: {} };

const groupKey = 'server:srv_server_a:day:2026-02-17';
const defaultProjectGroupKey = 'server:srv_server_a:project:default';

const sessionA = createSessionListRenderableSessionFixture({
    id: 'sess_a',
    seq: 1,
    createdAt: 1,
    updatedAt: 1,
    active: false,
    activeAt: 0,
    metadata: {
        machineId: 'machine-stale',
        path: '/Users/test/stale-repo',
        homeDir: '/Users/test',
        host: 'stale.local',
    },
    metadataVersion: 1,
    agentStateVersion: 1,
    thinking: false,
    thinkingAt: 0,
    presence: 0,
    owner: 'account-a',
});

const sessionB = {
    ...sessionA,
    id: 'sess_b',
    metadata: {
        machineId: 'machine-other',
        path: '/Users/test/other-repo',
        homeDir: '/Users/test',
        host: 'other.local',
    },
} as any;

vi.mock('react-native-gesture-handler', async () => {
    const { createGestureHandlerMock } = await import('@/dev/testkit/mocks/gestureHandler');
    return createGestureHandlerMock();
});

vi.mock('react-native-safe-area-context', async (importOriginal) => {
    const actual = await importOriginal<typeof import('react-native-safe-area-context')>();
    const React = await import('react');
    return {
        ...actual,
        SafeAreaInsetsContext: actual.SafeAreaInsetsContext ?? React.createContext({ top: 0, bottom: 0, left: 0, right: 0 }),
        useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
    };
});

vi.mock('react-native-reanimated', async () => {
    const { createReanimatedModuleMock } = await import('@/dev/testkit/mocks/reanimated');
    return createReanimatedModuleMock();
});

vi.mock('react-native-worklets', () => ({
    scheduleOnRN: (fn: (...args: any[]) => void, ...args: any[]) => fn(...args),
}));

vi.mock('@legendapp/list/react-native', async () => {
    const legendListModule = (await import('@/dev/testkit/mocks/legendList')) as typeof import('@/dev/testkit/mocks/legendList');
    return legendListModule.createLegendListModuleMock({
        renderItems: true,
        onCommit: () => { virtualizedListCommits.count += 1; },
    }, (state) => { virtualizedListState.current = state; });
});

vi.mock('@expo/vector-icons', () => ({
    Ionicons: 'Ionicons',
    Octicons: 'Octicons',
}));

// Native transport factories must be registered before Home/TokenStorage imports.
// A late common-helper option leaves those imports bound to its default web Platform.
vi.mock('react-native', async () => {
        const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
        return createReactNativeWebMock({
            Platform: {
                get OS() {
                    return nativeBoundary.platformOs;
                },
                select: (value: any) => value[nativeBoundary.platformOs] ?? value.default,
            },
            Dimensions: { get: () => ({ ...nativeBoundary.window, scale: 2, fontScale: 1 }),
                addEventListener: () => ({ remove() {} }) },
            useWindowDimensions: () => ({ ...nativeBoundary.window, scale: 2, fontScale: 1 }),
            AccessibilityInfo: { announceForAccessibility: announceForAccessibilitySpy },
            TurboModuleRegistry: { get: () => ({}) },
        });
});
vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock();
});
vi.mock('expo-router', async () => {
        const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
        return createExpoRouterMock({
            pathname: () => nativeBoundary.pathname,
            router: {
                push: routerPushSpy,
                navigate: routerNavigateSpy,
                replace: vi.fn(),
                back: vi.fn(),
                setParams: vi.fn(),
            },
        }).module;
});

let mockAllowedServerIds: string[] = ['srv_server_a'];

let mockVisibleSessionListViewData: any[] = [
    {
        type: 'header',
        title: 'Project',
        headerKind: 'project',
        groupKey: defaultProjectGroupKey,
        serverId: 'srv_server_a',
        serverName: 'Server A',
    },
    {
        type: 'session',
        session: sessionA,
        groupKey: defaultProjectGroupKey,
        groupKind: 'project',
        serverId: 'srv_server_a',
        serverName: 'Server A',
    },
    {
        type: 'session',
        session: sessionB,
        groupKey: defaultProjectGroupKey,
        groupKind: 'project',
        serverId: 'srv_server_a',
        serverName: 'Server A',
    },
];

vi.mock('@/utils/system/requestReview', () => ({
    requestReview: vi.fn(),
}));

function resetVisibleSessionListViewData(): void {
    mockVisibleSessionListViewData = [
        {
            type: 'header',
            title: 'Project',
            headerKind: 'project',
            groupKey: defaultProjectGroupKey,
            serverId: 'srv_server_a',
            serverName: 'Server A',
        },
        {
            type: 'session',
            session: sessionA,
            groupKey: defaultProjectGroupKey,
            groupKind: 'project',
            serverId: 'srv_server_a',
            serverName: 'Server A',
        },
        {
            type: 'session',
            session: sessionB,
            groupKey: defaultProjectGroupKey,
            groupKind: 'project',
            serverId: 'srv_server_a',
            serverName: 'Server A',
        },
    ];
}

/** What the Session query says about this fixture's rows; absent while a test reads no query. */
let mockQueryPresentation: import('@/sync/domains/session/listing/sessionListIndexPresentation').SessionListQueryPresentation | undefined;
let NativeSessionsListView: typeof import('./SessionsList').SessionsListView;
let useFixtureFolderSupport: typeof import('@/sync/domains/session/listing/useSessionListQuerySourceState').useSessionListFeatureHomeSupportByServerId;
let useSessionOrganizationProjections: typeof import('@/sync/domains/state/storage').useSessionOrganizationProjections;
let buildSessionOrganizationListViewStateForServers: typeof import('@/sync/domains/session/organization/viewState').buildSessionOrganizationListViewStateForServers;

function SessionsList(props: React.ComponentProps<typeof import('./SessionsList').SessionsList> = {}) {
    const folderSupport = useFixtureFolderSupport('sessions.folders', mockAllowedServerIds, true);
    const folderFeatureEnabledServerIds = React.useMemo(() => mockAllowedServerIds.filter(
        serverId => folderSupport[serverId] === true,
    ), [folderSupport, mockAllowedServerIds]);
    const organizationProjectionsByServerId = useSessionOrganizationProjections(mockAllowedServerIds);
    const organizationListViewState = React.useMemo(() => buildSessionOrganizationListViewStateForServers({
        serverIds: mockAllowedServerIds,
        projectionsByServerId: organizationProjectionsByServerId,
        folderPresentationServerIds: folderFeatureEnabledServerIds,
    }), [folderFeatureEnabledServerIds, organizationProjectionsByServerId, mockAllowedServerIds]);
    const paneState = React.useMemo(() => ({
        summary: { sessionsReady: true, sessionCount: mockVisibleSessionListViewData.filter((item) => item.type === 'session').length },
        visibleSessionListIndex: buildSessionListIndexFromViewData(mockVisibleSessionListViewData),
        hasHiddenInactiveSessions: false,
        folderFeatureEnabledServerIds,
        organizationListViewState,
        organizationProjectionsByServerId,
        sessionTags: organizationListViewState.sessionTagsV1,
        showLoading: false,
        showEmptyState: false,
        queryPresentation: mockQueryPresentation,
    } satisfies import('@/hooks/session/useVisibleSessionListPaneState').VisibleSessionListPaneState), [mockVisibleSessionListViewData, folderFeatureEnabledServerIds, organizationListViewState,
        organizationProjectionsByServerId, mockQueryPresentation]);
    return <NativeSessionsListView {...props} paneState={paneState} />;
}

async function publishOrganizationFixture() {
    for (const serverId of mockAllowedServerIds) {
        if (serverId === 'srv_server_a' && folderSnapshot) {
            realStorage.getState().applySessionOrganizationSnapshot(serverId, folderSnapshot, { includeAllFolderAssignments: true });
            continue;
        }
        await applySessionOrganizationLegacyTestSettings({ serverId, pinnedSessionKeysV1, sessionTagsV1 });
    }
}

async function renderSessionsList(
    props: React.ComponentProps<typeof import('./SessionsList').SessionsList> = {},
    wrap: (content: React.ReactElement) => React.ReactElement = content => content,
) {
    const { storage } = await import('@/sync/domains/state/storageStore');
    const rowsByServerId = { ...storageState.sessionListRowsByServerId };
    for (const item of mockVisibleSessionListViewData) {
        if (item.type !== 'session') continue;
        rowsByServerId[item.serverId] = { ...rowsByServerId[item.serverId], [item.session.id]: item.session };
    }
    await publishOrganizationFixture();
    storage.setState({
        sessionListRowsByServerId: rowsByServerId,
        ordinarySessionListMembershipByServerId: Object.fromEntries(
            Object.entries(rowsByServerId).map(([serverId, rows]) => [serverId, Object.keys(rows ?? {})]),
        ),
        sessionListIndexByServerId: Object.fromEntries(mockAllowedServerIds.map((serverId) => [
            serverId,
            buildSessionListIndexFromViewData(mockVisibleSessionListViewData.filter((item) => item.serverId === serverId)),
        ])),
    });
    NativeSessionsListView = (await import('./SessionsList')).SessionsListView;
    useFixtureFolderSupport = (await import('@/sync/domains/session/listing/useSessionListQuerySourceState')).useSessionListFeatureHomeSupportByServerId;
    useSessionOrganizationProjections = (await import('@/sync/domains/state/storage')).useSessionOrganizationProjections;
    buildSessionOrganizationListViewStateForServers = (await import('@/sync/domains/session/organization/viewState')).buildSessionOrganizationListViewStateForServers;
    publishPresentationFixture();
    if (filteredListingEnabled) {
        const { getCachedServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
        for (const serverId of mockAllowedServerIds) {
            const snapshot = getCachedServerFeaturesSnapshot({ serverId });
            const features = structuredClone(snapshot?.status === 'ready' ? snapshot.features : createRootLayoutFeaturesResponse());
            expect(tryWriteServerEnabledBitInPlace(features, 'search', true)).toBe(true);
            expect(tryWriteServerEnabledBitInPlace(features, 'sessions.filteredListing', true)).toBe(true);
            primeServerFeaturesSnapshot({ serverId, snapshot: { status: 'ready', features } });
        }
    }
    await publishHomeSelectionFixture();
    const screen = await renderScreen(wrap(<SessionsList {...props} />), { wrapper: NativeListProviders });
    // Resolve the fixture's async secure-storage reads before identity baselines are captured.
    await flushHookEffects();
    return screen;
}

function changedVirtualizedNodes(
    previous: readonly SessionListVirtualizedNode[],
    current: readonly SessionListVirtualizedNode[],
): string {
    return current.flatMap((node, index) => previous[index] === node ? [] : [node.kind + ' ' + node.id]).join(', ');
}

async function renderSessionsListWithSurfaceOwnership(surfaceOwnership: Readonly<{
    interactive?: boolean;
    dataActive?: boolean;
    visible?: boolean;
}>) {
    return renderSessionsList({ surfaceOwnership });
}

function findSessionItem(
    screen: Awaited<ReturnType<typeof renderSessionsList>>,
    sessionId: string,
) {
    return screen.findAllByType(SessionItem).find(item => item.props.session?.id === sessionId) ?? null;
}

/** Read the real menu's trigger contract without opening an unrelated platform popover. */
function readSpaceTitle(screen: Awaited<ReturnType<typeof renderSessionsList>>) {
    const menu = expectPresent(
        screen.findAllByType(DropdownMenu).find(node => node.props.popoverAccessibilityLabel === t('sessionsList.spacesTitle')),
        'expected the space menu',
    );
    const title = menu.props.trigger({ open: false, toggle: () => {}, openMenu: () => {}, closeMenu: () => {}, selectedItem: null });
    expect(title.props.testID).toBe('session-list-space-title');
    return title;
}

function expectPresent<T>(value: T | null | undefined, label: string): T {
    expect(value, label).toBeTruthy();
    if (value == null) {
        throw new Error(label);
    }
    return value;
}

function findProjectHeaderMenuItems(screen: Awaited<ReturnType<typeof renderSessionsList>>): ReadonlyArray<{ id: string }> {
    const header = screen.findAllByType(ProjectGroupHeader)[0];
    return screen.findAllByType(DropdownMenu).find(node => { for (let parent = node.parent; parent; parent = parent.parent) if (parent === header) return true; return false; })?.props.items ?? [];
}

async function selectHeaderTagFilter(
    screen: Awaited<ReturnType<typeof renderSessionsList>>,
    label: string,
) {
    // The funnel's menu is a presentation boundary; check the tag's value through the shared filter's own
    // selection owner and the Sessions writers it routes to, instead of restoring the retired tag dropdown.
    const chrome = screen.root.find((node) => typeof node.props.filterButton?.menu?.props?.build === 'function');
    const { buildCollectionConditionEditorLabels, resolveCollectionConditionMenuSelection } = await import('@happier-dev/plugin-ui/components');
    const filter = (chrome.props.filterButton.menu.props.build as (labels: unknown) => import('@happier-dev/plugin-ui/components').CollectionFilter)(
        buildCollectionConditionEditorLabels((key, fallback) => fallback ?? key));
    const tags = expectPresent(filter.model.availableFields.find((field) => field.id === 'tagIds'), 'expected the Tags property');
    const tag = expectPresent(tags.valueOptions.find((option) => option.label === label), 'expected qualified tag filter option');
    const edit = expectPresent(resolveCollectionConditionMenuSelection(filter,
        `collection-filter:${JSON.stringify(['value', 'tagIds', JSON.stringify(tag.value), null])}`), 'expected the tag check');
    await act(async () => filter.onChange(edit));
}

function findRecordedGestureDetectors(
    screen: Awaited<ReturnType<typeof renderSessionsList>>,
) {
    // The Space title's intentional swipe gesture is not a Session-row drag gesture (K1).
    const rows = screen.findAllByType(SessionListRow);
    expect(rows.length).toBeGreaterThan(0);
    return rows.flatMap(row => row.findAll(node =>
        String(node.type) === 'GestureDetector' && Boolean(findGestureByKind(node.props.gesture, 'pan'))));
}

// Load real owners after installing boundaries, outside the first behavior timeout.
await import('./SessionsList');
const { SessionListRow } = await import('./sessionListRow');
const { ProjectGroupHeader, CollapsibleSectionHeader } = await import('./sessionListChrome');
const { SessionItem } = await import('./SessionItem');
const { AuthProvider } = await import('@/auth/context/AuthContext');
const { useKeyboardShortcutContextSnapshot } = await import('@/keyboard/KeyboardShortcutProvider');
const { CommandPaletteProvider } = await import('@/components/appShell/commandPalette/CommandPaletteProvider');
const { AppPaneProvider } = await import('@/components/appShell/panes/AppPaneProvider');
const { DropdownMenu } = await import('@/components/ui/forms/dropdown/DropdownMenu');
const { t } = await import('@/text');
const markdownRuntime = await import('@/components/markdown/enriched/preloadEnrichedMarkdownRuntime');
const preloadEnrichedMarkdownRuntimeSpy = vi.spyOn(markdownRuntime, 'preloadEnrichedMarkdownRuntime');
const machineTargets = await import('@/sync/ops/sessionMachineTarget');
const readDisplayMachineTargetSpy = vi.spyOn(machineTargets, 'readDisplayMachineTargetForSession');
const { updateEffectiveHomeViewState } = await import('@/sync/domains/server/selection/homeViewSelectionState');

function KeyboardRegistrationObserver() {
    keyboardRegistration = useKeyboardShortcutContextSnapshot().registration;
    return null;
}

function NativeListProviders({ children }: React.PropsWithChildren) {
    // Drop feedback lives for the drag runtime's lifetime. Give each screen its own.
    const [dragRuntime] = React.useState(createEntityDragDropRuntime);
    return <AuthProvider initialCredentials={connection?.credentials ?? null}>
        <AppPaneProvider><CommandPaletteProvider>
            <KeyboardRegistrationObserver />
            <EntityDragDropLayerProvider layer={0} runtime={dragRuntime}>
                {children}
            </EntityDragDropLayerProvider>
        </CommandPaletteProvider></AppPaneProvider>
    </AuthProvider>;
}

function publishPresentationFixture() {
    realStorage.getState().applySettingsLocal({ collectionSpacesV1: CollectionSpacesV1Schema.parse(collectionSpacesV1),
        sessionListIdentityDisplay, sessionListStatusWords,
        collectionDisplayPreferencesV1: { sessionWork: { rowLayout: { preset: layoutFixture } } },
        sessionTagsEnabled: true,
    });
}

async function publishHomeSelectionFixture() {
    await updateEffectiveHomeViewState(state => ({ ...state,
        activeTargetKind: mockAllowedServerIds.length > 1 ? 'group' : 'server',
        activeTargetId: mockAllowedServerIds.length > 1 ? 'native-list-fixture' : mockAllowedServerIds[0],
        groups: [{ id: 'native-list-fixture', name: 'Native list', serverIds: mockAllowedServerIds, presentation: 'grouped' }],
    }), { scope: 'device' });
}

await import('@/sync/domains/session/listing/useSessionListQuerySourceState');

describe('SessionsList (native virtualization)', () => {
    beforeEach(async () => {
        virtualizedListState.current?.reset();
        sessionListIdentityDisplay = 'avatar';
        sessionListStatusWords = false;
        layoutFixture = 'calm';
        nativeBoundary.pathname = '';
        pinnedSessionKeysV1 = [];
        sessionMruState.set('order', []);
        sessionTagsV1 = {};
        replaceCollapsedGroupKeys({});
        collectionSpacesV1 = { v: 1, spaces: [] };
        await selectCollectionSpace({ serverId: 'srv_server_a', accountId: 'account-a' }, 'sessionWork', 'my-work');
        routerNavigateSpy.mockClear();
        routerPushSpy.mockClear();
        fetchMoreSessionsMock.mockClear();
        hydrateSessionListRowsMock.mockClear();
        refreshSessionsMock.mockClear();
        pendingSessionPage = null;
        folderSnapshot = undefined;
        answerLatestMessages = null;
        answerPreviewSessionSnapshots = null;
        preloadEnrichedMarkdownRuntimeSpy.mockClear();
        keyboardRegistration = null;
        clearSessionListViewFilterRetentionForTests();
        resetSessionListPaneRetentionForTests();
        mockAllowedServerIds = ['srv_server_a'];
        mockQueryPresentation = undefined;
        nativeBoundary.platformOs = 'ios';
        filteredListingEnabled = false;
        readDisplayMachineTargetSpy.mockClear();
        resetVisibleSessionListViewData();
        storageState.sessionListRowsByServerId = {
            srv_server_a: {
                sess_a: sessionA,
                sess_b: sessionB,
            },
        };
        previousRealStorageState = realStorage.getState();
        previousWarmCacheAccountScope = resolveWarmCacheAccountScope(null);
        await home.reset();
        homeA = await home.addHome({ name: 'Server A', serverUrl: 'https://server-a.example.test', serverIdentityId: 'srv_server_a', accountId: 'account-a' });
        await home.addHome({ name: 'Server B', serverUrl: 'https://server-b.example.test', serverIdentityId: 'srv_server_b', accountId: 'account-b', active: false });
        expect(listServerProfiles().map(resolveServerProfileScopeId)).toEqual(expect.arrayContaining(['srv_server_a', 'srv_server_b']));
        // These host rows represent the focused Account's restored native cache.
        // Credential observers must be able to prove its Account before retaining them.
        setWarmCacheAccountScope('account-a');
        home.answer(homeA, '/v1/account/profile?includeDeploymentArrival=1', { body: { id: 'account-a' } });
        home.answer(homeA, organizationBatchPath, { select: input => ({ body: { results: [{ sessionId: 'sess_a', ok: true,
            result: (input as { op: { kind: string } }).op.kind === 'pin'
                ? { pin: { sessionId: 'sess_a', sortKey: null, pinnedAt: 1, listPinned: true, railPinned: false } }
                : { sessionId: 'sess_a', tagIds: ['fixture-tag-2'] } }] } }) });
        const ordinaryFeatures = createRootLayoutFeaturesResponse({
            // This fixture is the ordinary, unfiltered pane producer.
            features: { search: { enabled: true }, sessions: { folders: { enabled: false }, filteredListing: { enabled: false } } },
        });
        for (const profile of listServerProfiles().filter((profile) => ['srv_server_a', 'srv_server_b'].includes(resolveServerProfileScopeId(profile)))) {
            home.answer(profile.id, '/v1/features', { body: ordinaryFeatures });
            home.answer(profile.id, '/v1/features/authenticated', { body: ordinaryFeatures });
        }
        connection = await restoreServerAccountForTest({
            serverUrl: 'https://server-a.example.test', serverIdentityId: 'srv_server_a', accountId: 'account-a', request,
            additionalRequestOrigins: ['https://server-b.example.test'],
        });
        await waitForHomeGovernance(() => {
            const state = realStorage.getState();
            expect(state.settingsScope).toEqual({ serverId: 'srv_server_a', accountId: 'account-a' });
            expect(state.profileScope).toEqual({ serverId: 'srv_server_a', accountId: 'account-a' });
            expect(state.profile.id).toBe('account-a');
            expect(state.isDataReady).toBe(true);
        });
        fetchMoreSessionsMock.mockClear();
        hydrateSessionListRowsMock.mockClear();
        refreshSessionsMock.mockClear();
        home.requests.length = 0;
        realStorage.setState({ sessionListRowsByServerId: storageState.sessionListRowsByServerId,
            machines: Object.fromEntries(allMachines.map(machine => [machine.id, machine])),
            machineListByServerId: { srv_server_a: allMachines },
            machineDisplayById: Object.fromEntries(allMachines.map(machine =>
                [machine.id, buildMachineDisplayRenderableFromMachine(machine)])),
        });
        realStorage.getState().clearProjectAccountRowsScope();
        resetServerFeaturesClientForTests();
        for (const serverId of ['srv_server_a', 'srv_server_b']) {
            primeServerFeaturesSnapshot({ serverId, snapshot: { status: 'ready', features: ordinaryFeatures } });
        }
    });

    afterEach(async () => {
        await standardCleanup();
        await connection?.dispose();
        connection = null;
        await home.reset();
        if (previousRealStorageState) realStorage.setState(previousRealStorageState, true);
        setWarmCacheAccountScope(previousWarmCacheAccountScope);
        resetServerFeaturesClientForTests();
    });

    it('observes Agent switching once for the list and publishes a Home feature change to its rows', async () => {
        const featureHooks = await import('@/hooks/server/useFeatureEnabled');
        const featureSubscriptions = vi.spyOn(featureHooks, 'useFeatureEnabled');
        const features = createRootLayoutFeaturesResponse({ features: { sessions: { enabled: true, agentSwitching: { enabled: false } } } });
        primeServerFeaturesSnapshot({ serverId: 'srv_server_a', snapshot: { status: 'ready', features } });
        realStorage.getState().applySettingsLocal({ featureToggles: {
            ...realStorage.getState().settings.featureToggles, sessions: true, 'sessions.agentSwitching': true,
        } });
        try {
            const screen = await renderSessionsList();
            const rowFlags = () => screen.findAllByType(SessionItem).map(row => row.props.agentSwitchingEnabled);
            expect(rowFlags()).toEqual([false, false]);
            const next = structuredClone(features);
            expect(tryWriteServerEnabledBitInPlace(next, 'sessions.agentSwitching', true)).toBe(true);
            await act(async () => primeServerFeaturesSnapshot({ serverId: 'srv_server_a', snapshot: { status: 'ready', features: next } }));
            expect(rowFlags()).toEqual([true, true]);
            expect(featureSubscriptions.mock.calls.filter(([featureId, scope]) =>
                featureId === 'sessions.agentSwitching' && scope?.scopeKind === 'spawn')).toHaveLength(0);
        } finally {
            featureSubscriptions.mockRestore();
        }
    });

    it('preloads the transcript markdown runtime before a session is opened from the list', async () => {
        await renderSessionsList();
        expect(preloadEnrichedMarkdownRuntimeSpy).toHaveBeenCalledOnce();
    });

    it('defers bulk action targets until selection opens and rebuilds current targets when reopened', async () => {
        const screen = await renderSessionsList();
        const { buildServerScopedSessionKey } = await import('@/sync/domains/session/navigation/sessionNavigationOrder');
        const selectedKey = buildServerScopedSessionKey('sess_a', 'srv_server_a');
        const { SessionListSelectionStoreProvider } = await import('./selection/SessionListSelectionContext');
        const { SessionListSelectionActionBarHost } = await import('./selection/SessionListSelectionActionBar');
        const store = screen.root.findByType(SessionListSelectionStoreProvider).props.store;
        const readTargets = () => expectPresent(
            screen.root.findByType(SessionListSelectionActionBarHost).props.targetsByKey,
            'expected bulk action targets to be published',
        );

        // This is the unused bulk model, not the virtualized row projection.
        expect(readTargets().size).toBe(0);
        await act(async () => { store.enter(selectedKey); });
        expect(readTargets().size).toBe(1);
        expect(expectPresent(readTargets().get(selectedKey), 'expected selected bulk target').tags).toEqual([]);
        await act(async () => { store.selectAllVisible(); });
        expect(store.getSnapshot().count).toBe(2);
        expect(readTargets().size).toBe(2);
        await act(async () => { store.exit(); });
        expect(readTargets().size).toBe(0);

        sessionTagsV1 = { 'srv_server_a:sess_a': ['updated-while-closed'] };
        await publishOrganizationFixture();
        await screen.update(<SessionsList />);
        expect(readTargets().size).toBe(0);
        await act(async () => { store.enter(selectedKey); });
        expect(expectPresent(readTargets().get(selectedKey), 'expected reopened bulk target').tags).toEqual(['updated-while-closed']);
    });

    it('projects a declared plugin detail only on mounted Session rows that hold its fact', async () => {
        const { AppShellPluginUiProjectionValueProvider } = await import('@/components/appShell/plugins/AppShellPluginUiProjection');
        const { normalizePluginInstalledUiDeclarations } = await import('@/sync/domains/plugins/ui/projection');
        const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
        const { PluginManifestV2Schema } = await import('@happier-dev/protocol/plugins/manifest/v2');
        const { projectPluginPortableUiDeclarationsV1 } = await import('@happier-dev/protocol/plugins/contributions/ui');
        const manifest = PluginManifestV2Schema.parse({
            schemaVersion: 2, id: 'com.acme.release', version: '1.0.0', displayName: 'Release details', runtime: { apiVersion: 1 },
            contributes: { ui: { listExtensions: [{ id: 'releases', entity: 'sessionWork',
                filterFields: [{ id: 'release-branch', title: 'Release branch', source: { factKey: 'branch' }, value: { kind: 'set' } }],
                rowMark: { fieldId: 'release-branch', slot: 'context' },
            }] } },
        });
        const projection = normalizePluginInstalledUiDeclarations(projectPluginPortableUiDeclarationsV1(manifest), 'ios');
        mockVisibleSessionListViewData = mockVisibleSessionListViewData.map(item => item.type === 'session' && item.session.id === sessionB.id
            ? { ...item, session: { ...item.session, metadata: { ...item.session.metadata, branch: 'release/next' } } }
            : item);
        const screen = await renderSessionsList();
        try {
            await act(async () => { realStorage.getState().applySettingsLocal({ collectionDisplayPreferencesV1: { sessionWork: { rowLayout: { preset: 'calm' } } } }); });
            await screen.update(<AppShellPluginUiProjectionValueProvider value={{
                pluginUiProjection: projection,
                pluginBrowserProjection: null, phase: 'current', interactionEnabled: true,
                machineId: null, serverId: 'srv_server_a', platform: 'ios',
                accountLifetime: captureActiveServerAccountScopeLifetime(),
                reloadConnectedAccountProjection() {}, clientExecutableActivation: { status: 'unavailable', failures: [] },
                reloadClientExecutables() {},
            }}><SessionsList /></AppShellPluginUiProjectionValueProvider>);
            await flushHookEffects();
            expect(findSessionItem(screen, sessionB.id)?.props.rowViewModel?.rowContext)
                .toMatchObject({ pluginContext: 'Release branch: release/next', pluginMark: null });
            expect(findSessionItem(screen, sessionA.id)?.props.rowViewModel?.rowContext)
                .toMatchObject({ pluginContext: null, pluginMark: null });
        } finally { await screen.unmount(); }
    });

    // COMPETITOR-1118 H10: the row's accessible name spoke a declared plugin mark that no row layout drew.
    it('draws a declared plugin mark on the Session row in the default layout', async () => {
        const { AppShellPluginUiProjectionValueProvider } = await import('@/components/appShell/plugins/AppShellPluginUiProjection');
        const { normalizePluginInstalledUiDeclarations } = await import('@/sync/domains/plugins/ui/projection');
        const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
        const { PluginManifestV2Schema } = await import('@happier-dev/protocol/plugins/manifest/v2');
        const { projectPluginPortableUiDeclarationsV1 } = await import('@happier-dev/protocol/plugins/contributions/ui');
        const manifest = PluginManifestV2Schema.parse({
            schemaVersion: 2, id: 'com.acme.release', version: '1.0.0', displayName: 'Release details', runtime: { apiVersion: 1 },
            contributes: { ui: { listExtensions: [{ id: 'releases', entity: 'sessionWork',
                filterFields: [{ id: 'release-branch', title: 'Release branch', source: { factKey: 'branch' }, value: { kind: 'set' } }],
                rowMark: { fieldId: 'release-branch', slot: 'mark' },
            }] } },
        });
        const projection = normalizePluginInstalledUiDeclarations(projectPluginPortableUiDeclarationsV1(manifest), 'ios');
        mockVisibleSessionListViewData = mockVisibleSessionListViewData.map(item => item.type === 'session' && item.session.id === sessionB.id
            ? { ...item, session: { ...item.session, metadata: { ...item.session.metadata, branch: 'release/next' } } }
            : item);
        const screen = await renderSessionsList();
        try {
            await act(async () => { realStorage.getState().applySettingsLocal({ collectionDisplayPreferencesV1: { sessionWork: { rowLayout: { preset: 'calm' } } } }); });
            await screen.update(<AppShellPluginUiProjectionValueProvider value={{
                pluginUiProjection: projection,
                pluginBrowserProjection: null, phase: 'current', interactionEnabled: true,
                machineId: null, serverId: 'srv_server_a', platform: 'ios',
                accountLifetime: captureActiveServerAccountScopeLifetime(),
                reloadConnectedAccountProjection() {}, clientExecutableActivation: { status: 'unavailable', failures: [] },
                reloadClientExecutables() {},
            }}><SessionsList /></AppShellPluginUiProjectionValueProvider>);
            await flushHookEffects();
            const markText = (sessionId: string) => findSessionItem(screen, sessionId)
                ?.findAll(node => typeof node.type === 'string' && String(node.props.testID).startsWith('session-list-row-plugin-mark-'))
                .map(node => node.props.children).flat().join('') ?? '';
            expect(findSessionItem(screen, sessionB.id)?.props.rowViewModel?.rowContext)
                .toMatchObject({ pluginContext: null, pluginMark: 'Release branch: release/next' });
            expect(markText(sessionB.id)).toContain('release/next');
            expect(markText(sessionA.id)).toBe('');
        } finally { await screen.unmount(); }
    });

    it('reads one screen of latest messages on demand in a 620-Session Account and updates one row', async () => {
        const { SESSION_ROW_LAYOUT_SLOTS } = await import('@happier-dev/protocol/account/settings/accountSettings');
        const { AES256Encryption } = await import('@/sync/encryption/encryptor');
        const { encodeBase64 } = await import('@/encryption/base64');
        const { readScopedAccountEncryption } = await import('@/sync/encryption/scopedAccountEncryption');
        const { createLegacyAccountEncryptionCurrentnessFixture } = await import('@/dev/testkit/fixtures/accountEncryptionCurrentness');
        const { SessionEncryption } = await import('@/sync/encryption/sessionEncryption');
        const { getSessionListScrollActive } = await import('@/sync/domains/session/listing/sessionListScrollActivity');
        const key = new Uint8Array(32).fill(29);
        const cipher = new AES256Encryption(key);
        const serverId = 'srv_server_a';
        const credentials = { token: connection!.credentials.token, secret: encodeBase64(key, 'base64url') };
        const currentness = createLegacyAccountEncryptionCurrentnessFixture({ secret: key });
        connection = await restoreServerAccountForTest({
            serverUrl: 'https://server-a.example.test', serverIdentityId: serverId, accountId: 'account-a', credentials,
            request: async (url, init) => {
                const path = new URL(String(url)).pathname;
                if (path === '/v1/account/encryption/currentness') return Response.json(currentness);
                if (path === '/v1/account/encryption') return Response.json({ mode: 'e2ee', updatedAt: currentness.updatedAt });
                return request(url, init);
            },
        });
        const encryption = expectPresent(readScopedAccountEncryption(serverId), 'expected admitted E2EE Account');
        await waitForHomeGovernance(() => expect(realStorage.getState().isDataReady).toBe(true));
        const rows = Array.from({ length: 620 }, (_, index) => createSessionListRenderableSessionFixture({
            ...sessionB, id: `preview-row-${index}`, encryptionMode: 'e2ee',
        }));
        mockVisibleSessionListViewData = [mockVisibleSessionListViewData[0], ...rows.map(session => ({
            type: 'session', session, groupKey: defaultProjectGroupKey, groupKind: 'project', serverId: 'srv_server_a',
        }))];
        const text = 'Assistant completed the check.\n' + Array.from({ length: 64 }, (_, index) =>
            `The renderer verified fixture ${index + 1}: case ${index * 31 + 7} returned ${index * 13 + 4} rows and preserved the recorded snapshot.\n`
        ).join('');
        const raw = (value: string) => ({ role: 'agent', content: { type: 'acp', agentId: 'opencode', data: { type: 'message', message: value } } });
        const seal = async (value: unknown) => ({ t: 'encrypted' as const,
            c: encodeBase64((await cipher.encrypt([value], { contentCodec: 'session-message' }))[0]!, 'base64') });
        const content = await seal(raw(text));
        const metadata = encodeBase64((await cipher.encrypt([sessionB.metadata]))[0]!, 'base64');
        const dataEncryptionKey = encodeBase64(await encryption.encryptEncryptionKey(key, { suite: 'legacy', purpose: 'session' }), 'base64');
        const snapshots: string[] = [];
        const { ownerMetadata: _unneededOwnerMetadata, metadataLayoutVersion: _legacyLayout,
            ...projection } = createPlainSessionCurrentProjectionRecordFixture();
        answerPreviewSessionSnapshots = ids => {
            snapshots.push(...ids);
            return Response.json({ results: ids.map(id => ({
                sessionId: id, detail: { status: 200, body: { session: {
                    ...projection, id, seq: 2, createdAt: 1, updatedAt: 2, active: false, activeAt: 1,
                    encryptionMode: 'e2ee', metadataVersion: 1, metadata, dataEncryptionKey,
                    agentStateVersion: 0, agentState: null, share: null,
                } } },
            })) });
        };
        const toolOutput = Array.from({ length: 2048 }, (_, index) =>
            `src/compiler/fixtures/chunk-${index}.ts: processed ${index * 47 + 9} nodes in ${index % 43 + 4}ms\n`
        ).join('');
        const tool = await seal({ role: 'agent', content: { type: 'acp', agentId: 'opencode', data: {
            type: 'tool-result', callId: 'shell', output: toolOutput,
        } } });
        const latestRow = (id: string, message = content, seq = 2) => ({
            id: `${id}-${seq}`, seq, localId: null, messageRole: 'agent' as const, createdAt: seq, updatedAt: seq, content: message,
        });
        const batches: string[][] = [];
        let replyBytes = 0;
        answerLatestMessages = ids => {
            batches.push(ids);
            const body = JSON.stringify({ results: ids.map(id => ({
                sessionId: id, messages: { status: 200, body: { messages: [latestRow(id)], hasMore: false, nextBeforeSeq: null, nextAfterSeq: null } },
            })) });
            replyBytes += new TextEncoder().encode(body).length;
            return new Response(body, { headers: { 'content-type': 'application/json' } });
        };
        realStorage.getState().applyServerScopedSessionListRows(serverId, rows, { source: 'ordinary', mode: 'append' });
        layoutFixture = 'detailed';
        const hidden = SESSION_ROW_LAYOUT_SLOTS.filter(slot => slot !== 'title' && slot !== 'latestMessage' && slot !== 'spacer');
        const topOnly = { preset: 'custom' as const,
            custom: { top: ['title', 'latestMessage'] as ('title' | 'latestMessage')[], middle: [], bottom: [], hidden, keepLines: false } };
        const multiline = { preset: 'custom' as const,
            custom: { top: ['title'] as 'title'[], middle: ['latestMessage'] as 'latestMessage'[], bottom: [], hidden, keepLines: false } };
        const screen = await renderSessionsList({ surfaceOwnership: { ownerKey: 'sidebar' } });
        const open = SessionEncryption.prototype.decryptMessages;
        const times: Array<{ start: number; end: number }> = [];
        const decrypt = vi.spyOn(SessionEncryption.prototype, 'decryptMessages').mockImplementation(async function (this: InstanceType<typeof SessionEncryption>, messages) {
            const start = performance.now();
            try { return await open.call(this, messages); }
            finally { times.push({ start, end: performance.now() }); }
        });
        try {
            const list = expectPresent(virtualizedListState.current?.props, 'missing virtualized list');
            const idsByNodeId = new Map(rows.map(({ id }) => [buildSessionListIndexNodeId({ type: 'session', serverId, sessionId: id }), id]));
            const allNodes: { id: string }[] = list.data.filter((item: { id: string }) => idsByNodeId.has(item.id));
            expect(allNodes).toHaveLength(620);
            const nodes = allNodes.slice(0, 20);
            const ids = nodes.map((item: { id: string }) => idsByNodeId.get(item.id)!);
            await encryption.initializeSessions(new Map(ids.map(id => [id, key])));
            await act(async () => list.onViewableItemsChanged({ changed: [] as unknown[],
                viewableItems: nodes.map((item: { id: string }, index: number) => ({ item, key: item.id, index, isViewable: true })),
            }));
            await act(async () => { await hydrateSessionListRowsMock.mock.results[0]?.value; });
            await flushHookEffects();
            expect(hydrateSessionListRowsMock.mock.calls.map(([addresses]) => addresses.map(({ sessionId }) => sessionId).sort()))
                .toEqual([ids.slice().sort()]);
            expect(snapshots.slice().sort()).toEqual(ids.slice().sort());
            expect(batches).toEqual([]);
            expect(screen.findByTestId('happier-list-row-rule')).toBeNull();
            expect(decrypt).not.toHaveBeenCalled();
            await act(async () => {
                realStorage.getState().applySettingsLocal({
                    collectionDisplayPreferencesV1: { sessionWork: { rowLayout: topOnly } },
                });
            });
            await flushHookEffects();
            expect(findSessionItem(screen, ids[0]!)?.props.rowLayout?.top).toEqual(['title', 'latestMessage']);
            expect(batches).toEqual([]);
            const beforeReflowSnapshots = snapshots.slice();
            const beforeReflowAdmissions = hydrateSessionListRowsMock.mock.calls.length;
            // A shorter row can expose one more cell without the reader scrolling.
            await act(async () => list.onViewableItemsChanged({ changed: [], viewableItems:
                allNodes.slice(0, 21).map((item: { id: string }, index: number) => ({ item, key: item.id, index, isViewable: true })) }));
            await flushHookEffects();
            expect(batches).toEqual([]);
            expect(hydrateSessionListRowsMock).toHaveBeenCalledTimes(beforeReflowAdmissions);
            expect(snapshots).toEqual(beforeReflowSnapshots);
            const currentList = expectPresent(virtualizedListState.current?.props, 'missing edited virtualized list');
            await act(async () => {
                currentList.onScrollBeginDrag();
                currentList.onScroll({ nativeEvent: {
                    contentOffset: { y: 32 }, contentSize: { height: 24_800 }, layoutMeasurement: { height: 640 },
                } });
                expect(getSessionListScrollActive()).toBe(true);
            });
            await act(async () => currentList.onViewableItemsChanged({ changed: [],
                viewableItems: nodes.map((item: { id: string }, index: number) => ({ item, key: item.id, index, isViewable: true })),
            }));
            await act(async () => currentList.onScrollEndDrag());
            await act(async () => { await vi.waitFor(() => expect(getSessionListScrollActive()).toBe(false)); });
            await waitForHomeGovernance(() => {
                expect(batches).toHaveLength(1);
                expect(decrypt).toHaveBeenCalledTimes(20);
                expect(findSessionItem(screen, ids[0]!)?.props.rowViewModel.latestMessage).toContain('Assistant completed the check');
                expect(screen.getTextContent().includes('Assistant completed the check')).toBe(true);
            });
            expect(screen.tree.root.findAll(node => typeof node.props.accessibilityLabel === 'string'
                && node.props.accessibilityLabel.includes('Assistant completed the check')).length).toBeGreaterThan(0);
            for (const rowLayout of [multiline, { preset: 'detailed' } as const, topOnly]) {
                await act(async () => realStorage.getState().applySettingsLocal({
                    collectionDisplayPreferencesV1: { sessionWork: { rowLayout } },
                }));
                await flushHookEffects();
                expect(batches).toHaveLength(1);
                expect(screen.findByTestId('happier-list-row-rule')).toBeNull();
                if (rowLayout === multiline) {
                    expect(screen.getTextContent()).toContain('Assistant completed the check');
                    await act(async () => list.onViewableItemsChanged({ changed: [], viewableItems:
                        allNodes.slice(0, 21).map((item: { id: string }, index: number) => ({ item, key: item.id, index, isViewable: true })) }));
                    await flushHookEffects();
                    expect(batches).toHaveLength(1);
                    await act(async () => list.onViewableItemsChanged({ changed: [], viewableItems:
                        nodes.map((item: { id: string }, index: number) => ({ item, key: item.id, index, isViewable: true })) }));
                }
            }
            expect(batches[0]?.slice().sort()).toEqual(ids.slice().sort());
            expect(decrypt).toHaveBeenCalledTimes(20);
            vi.useFakeTimers();
            try {
                await act(async () => list.onScrollBeginDrag());
                expect(findSessionItem(screen, ids[0]!)?.props.rowViewModel.latestMessage).toContain('Assistant completed the check');
                await act(async () => list.onScrollEndDrag());
                await act(async () => { await vi.advanceTimersByTimeAsync(1_000); });
                expect(batches).toHaveLength(1);
            } finally { vi.useRealTimers(); }
            const { readLatestMessageSessionIds } = await import('@/sync/runtime/sessionListLatestMessage');
            await act(async () => realStorage.getState().applySettingsLocal({
                collectionDisplayPreferencesV1: { sessionWork: { rowLayout: { preset: 'detailed' } } },
            }));
            await flushHookEffects();
            expect(readLatestMessageSessionIds(serverId)).toEqual([]);
            expect(batches).toHaveLength(1);
            // The next scroll adopts the layout and restores demand only when latest is visible again.
            await act(async () => realStorage.getState().applySettingsLocal({
                collectionDisplayPreferencesV1: { sessionWork: { rowLayout: topOnly } },
            }));
            await act(async () => list.onScrollBeginDrag());
            await act(async () => list.onScrollEndDrag());
            await act(async () => { await vi.waitFor(() => expect(getSessionListScrollActive()).toBe(false)); });
            const decryptWallMs = Math.max(...times.map(time => time.end)) - Math.min(...times.map(time => time.start));
            const beforeListCommits = virtualizedListCommits.count;
            const inlineDrag = await import('./useSessionInlineDrag');
            const rowRenders = vi.spyOn(inlineDrag, 'useSessionInlineDrag');
            try {
                const sessionId = ids[0]!;
                const newer = latestRow(sessionId, await seal(raw('The updated reply is visible.')), 4);
                const toolRow = { ...latestRow(sessionId, tool, 3), messageRole: 'event' as const };
                for (const message of [toolRow, newer]) {
                    await act(async () => sync.consumeSessionRealtimeUpdateForHome({
                        serverId: 'srv_server_a', encryption, credentials: connection!.credentials, isCurrent: () => true,
                        update: { id: message.id, seq: message.seq, createdAt: message.createdAt,
                            body: { t: 'new-message', sid: sessionId, delivery: 'full', message },
                        },
                    }));
                }
                await waitForHomeGovernance(() => expect(screen.getTextContent().includes('The updated reply is visible.')).toBe(true));
                expect(batches).toHaveLength(1);
                expect(decrypt).toHaveBeenCalledTimes(21);
                expect(virtualizedListCommits.count - beforeListCommits).toBe(0);
                expect(new Set(rowRenders.mock.calls.flatMap(([input]) => input.sessionKey ? [input.sessionKey] : [])))
                    .toEqual(new Set([buildSessionOrganizationSessionKey('srv_server_a', sessionId)]));
                expect(home.requests.filter(request => /\/messages(?:[?\/]|$)/u.test(request.path))).toEqual([]);
                console.info('[latest-message-scale]', JSON.stringify({
                    sessions: allNodes.length, visible: ids.length, requestsOff: 0, batchesOn: batches.length,
                    replyBytes, assistantBytesPerMessage: new TextEncoder().encode(text).length,
                    toolOutputBytes: new TextEncoder().encode(toolOutput).length, encryptedToolBytes: tool.c.length, decryptWallMs,
                    rowRenderCallsOnMessage: rowRenders.mock.calls.length,
                    updatedRows: new Set(rowRenders.mock.calls.map(([input]) => input.sessionKey)).size,
                    listCommitsOnMessage: virtualizedListCommits.count - beforeListCommits,
                }));
            } finally { rowRenders.mockRestore(); }
        } finally { decrypt.mockRestore(); await screen.unmount(); }
    });

    it('renders only the Session whose work note changed in a 200-Session list', async () => {
        const inlineDrag = await import('./useSessionInlineDrag');
        const rowRenders = vi.spyOn(inlineDrag, 'useSessionInlineDrag');
        const rows = Array.from({ length: 200 }, (_, index) => createSessionListRenderableSessionFixture({
            ...sessionB, id: `note-row-${index}`, encryptionMode: 'plain',
        }));
        const edited = rows[0]!;
        mockVisibleSessionListViewData = [mockVisibleSessionListViewData[0], ...rows.map(session => ({
            type: 'session', session, groupKey: defaultProjectGroupKey, groupKind: 'project', serverId: 'srv_server_a',
        }))];
        const screen = await renderSessionsList();
        try {
            await flushHookEffects();
            expect(screen.findAllByType(SessionItem)).toHaveLength(200);
            rowRenders.mockClear();
            await act(async () => { realStorage.getState().applyServerScopedSessionListRows('srv_server_a', [{
                ...edited, seq: edited.seq + 1, metadataVersion: (edited.metadataVersion ?? 0) + 1,
                metadata: { ...edited.metadata!, work: { statusReason: 'Verify the retention fix' } },
            }], { source: 'ordinary', mode: 'append' }); });
            await flushHookEffects();
            expect(findSessionItem(screen, edited.id)?.props.rowViewModel?.sessionStatus?.awareness?.nowLine)
                .toBe('Verify the retention fix');
            expect(rowRenders.mock.calls.flatMap(([input]) => input.sessionKey ? [input.sessionKey] : []))
                .toEqual([buildSessionOrganizationSessionKey('srv_server_a', edited.id)]);
        } finally { rowRenders.mockRestore(); await screen.unmount(); }
    });

    it('shows held SCM details only for the matching checkout and branch without requesting SCM', async () => {
        const { projectManager } = await import('@/sync/runtime/orchestration/projectManager');
        const { scmRepositoryService } = await import('@/scm/scmRepositoryService');
        const sessionScm = await import('@/sync/ops/sessionScm');
        const inlineDrag = await import('./useSessionInlineDrag');
        const statusForSession = vi.spyOn(scmRepositoryService, 'fetchSnapshotForSession');
        const statusForCheckout = vi.spyOn(scmRepositoryService, 'fetchSnapshotForMachinePath');
        const pullRequests = vi.spyOn(sessionScm, 'sessionScmPullRequestList');
        const rowRenders = vi.spyOn(inlineDrag, 'useSessionInlineDrag');
        const scope = { serverId: 'srv_server_a', machineId: 'machine-other', rootPath: '/Users/test/held-scm' };
        const makeRow = (id: string, branch: string, path = scope.rootPath) => createSessionListRenderableSessionFixture({
            ...sessionB, id, encryptionMode: 'plain',
            metadata: { ...sessionB.metadata, machineId: scope.machineId, branch, path },
        });
        const matching = makeRow('scm-matching', 'fix/held');
        const otherBranch = makeRow('scm-other-branch', 'fix/other');
        const otherCheckout = makeRow('scm-other-checkout', 'fix/held', '/Users/test/unrelated-scm');
        const rows = [matching, otherBranch, otherCheckout];
        mockVisibleSessionListViewData = [mockVisibleSessionListViewData[0], ...rows.map(session => ({
            type: 'session', session, groupKey: defaultProjectGroupKey, groupKind: 'project', serverId: scope.serverId,
        }))];
        const provider = ScmHostingProviderRefSchema.parse({ id: 'scm.github', kind: 'github', displayName: 'GitHub', baseUrl: 'https://github.com',
            nameWithOwner: 'happier-dev/happier', remoteName: 'origin' });
        const snapshot: import('@/sync/domains/state/storageTypes').ScmWorkingSnapshot = {
            projectKey: 'held-scm', fetchedAt: 100,
            repo: { isRepo: true, rootPath: scope.rootPath },
            branch: { head: 'fix/held', upstream: null, ahead: 0, behind: 0, detached: false },
            hasConflicts: false, entries: [], detail: 'summary',
            summary: { changedFiles: 2, includedAdded: 0, includedRemoved: 0, pendingAdded: 12, pendingRemoved: 3 },
            totals: { includedFiles: 0, pendingFiles: 2, untrackedFiles: 0,
                includedAdded: 0, includedRemoved: 0, pendingAdded: 12, pendingRemoved: 3 },
            pullRequestStatus: { provider, headBranch: 'fix/held', baseBranch: 'main', openPullRequest: {
                provider, number: 42, title: 'Keep the row passive', url: 'https://github.com/happier-dev/happier/pull/42',
                baseBranch: 'main', headBranch: 'fix/held', state: 'open', isDraft: true, checks: { state: 'pending' },
            } },
        };
        layoutFixture = 'detailed';
        const screen = await renderSessionsList();
        try {
            await flushHookEffects();
            const context = (id: string) => expectPresent(findSessionItem(screen, id), 'expected mounted row').props.rowViewModel?.rowContext;
            expect(context(matching.id)).not.toMatchObject({ pullRequest: expect.anything() });
            expect(context(matching.id)).not.toMatchObject({ changes: expect.anything() });
            rowRenders.mockClear();
            await act(async () => { projectManager.updateWorkspaceScmSnapshot(scope, snapshot); });
            expect(context(matching.id)).toMatchObject({
                pullRequest: { number: 42, state: 'draft', checks: 'pending' },
                changes: { changedFiles: 2, linesAdded: 12, linesRemoved: 3 },
            });
            for (const row of [otherBranch, otherCheckout]) {
                expect(context(row.id)).toMatchObject({ pullRequest: null, changes: null });
            }
            expect(rowRenders.mock.calls.flatMap(([input]) => input.sessionKey ? [input.sessionKey] : []))
                .toEqual([buildSessionOrganizationSessionKey(scope.serverId, matching.id)]);
            expect(statusForSession).not.toHaveBeenCalled();
            expect(statusForCheckout).not.toHaveBeenCalled();
            expect(pullRequests).not.toHaveBeenCalled();
        } finally {
            statusForSession.mockRestore();
            statusForCheckout.mockRestore();
            pullRequests.mockRestore();
            rowRenders.mockRestore();
            await screen.unmount();
            projectManager.updateWorkspaceScmSnapshot(scope, null);
        }
    });

    it('keeps unchanged rows unrendered when real-store arrivals shift their list positions', async () => {
        const rowModels = await import('./sessionListRowViewModels');
        const inlineDrag = await import('./useSessionInlineDrag');
        // Call-through observation of real row derivation, not an internal mock.
        const derive = vi.spyOn(rowModels, 'buildSessionListRowViewModel');
        // The real drag hook runs during each SessionListRow render, beneath its memo boundary.
        const rowRenders = vi.spyOn(inlineDrag, 'useSessionInlineDrag');
        const originalRows = Array.from({ length: 24 }, (_, index) => createSessionListRenderableSessionFixture({
            ...sessionB, id: `unchanged-position-row-${index}`,
        }));
        mockVisibleSessionListViewData = [mockVisibleSessionListViewData[0], ...originalRows.map(session => ({
            type: 'session', session, groupKey: defaultProjectGroupKey, groupKind: 'project', serverId: 'srv_server_a',
        }))];
        const screen = await renderSessionsList();
        const index = buildSessionListIndexFromViewData(mockVisibleSessionListViewData) ?? [];
        const paneState = {
            summary: { sessionsReady: true, sessionCount: originalRows.length },
            visibleSessionListIndex: index,
            hasHiddenInactiveSessions: false,
            folderFeatureEnabledServerIds: [], showLoading: false, showEmptyState: false,
        } satisfies import('@/hooks/session/useVisibleSessionListPaneState').VisibleSessionListPaneState;
        await screen.update(<NativeSessionsListView paneState={paneState} />);
        await flushHookEffects();
        const originalModels = new Map(originalRows.map(row => [row.id,
            expectPresent(findSessionItem(screen, row.id), 'expected unchanged row').props.rowViewModel]));
        const originalKeys = new Set(originalRows.map(row => buildSessionOrganizationSessionKey('srv_server_a', row.id)));
        derive.mockClear();
        rowRenders.mockClear();
        try {
            let items = index;
            let insertedItems: typeof index = [];
            for (let arrival = 0; arrival < 5; arrival++) {
                const added = createSessionListRenderableSessionFixture({ ...sessionB, id: `another-group-session-${arrival}` });
                const addedGroupKey = `another-group-${arrival}`;
                const addedItems = buildSessionListIndexFromViewData([
                    { type: 'header', title: 'Another group', headerKind: 'date', groupKey: addedGroupKey, serverId: 'srv_server_a' },
                    { type: 'session', session: added, groupKey: addedGroupKey, groupKind: 'date', serverId: 'srv_server_a' },
                ]) ?? [];
                await act(async () => { realStorage.getState().applyServerScopedSessionListRows('srv_server_a', [added],
                    { source: 'ordinary', mode: 'append' }); });
                insertedItems = [...addedItems, ...insertedItems];
                items = [...insertedItems, ...index];
                await screen.update(<NativeSessionsListView paneState={{ ...paneState,
                    summary: { sessionsReady: true, sessionCount: originalRows.length + 1 + arrival }, visibleSessionListIndex: items,
                }} />);
                await flushHookEffects();
                expect(findSessionItem(screen, added.id)).toBeTruthy();
            }
            // Moving the intact group changes absolute indices but no row's own content or adjacency.
            await screen.update(<NativeSessionsListView paneState={{ ...paneState,
                summary: { sessionsReady: true, sessionCount: originalRows.length + 5 },
                visibleSessionListIndex: [...index, ...insertedItems],
            }} />);
            await flushHookEffects();
            for (const row of originalRows) expect(findSessionItem(screen, row.id)?.props.rowViewModel).toBe(originalModels.get(row.id));
            expect(derive.mock.calls.filter(([input]) => originalModels.has(input.item.sessionId))).toHaveLength(0);
            expect(rowRenders.mock.calls.filter(([input]) => input.sessionKey !== null && originalKeys.has(input.sessionKey))).toHaveLength(0);
        } finally { derive.mockRestore(); rowRenders.mockRestore(); await screen.unmount(); }
    });

    it('redraws only the rows whose selection changed when another Session is opened', async () => {
        // Opening a Session from the list is the most frequent web action; a selection change used to
        // ride the list-wide extraData and redraw every mounted cell (31 rows per switch, live).
        const rowModels = await import('./sessionListRowViewModels');
        const inlineDrag = await import('./useSessionInlineDrag');
        const derive = vi.spyOn(rowModels, 'buildSessionListRowViewModel');
        const rowRenders = vi.spyOn(inlineDrag, 'useSessionInlineDrag');
        const rows = Array.from({ length: 12 }, (_, index) => createSessionListRenderableSessionFixture({
            ...sessionB, id: `selection-row-${index}`,
        }));
        mockVisibleSessionListViewData = [mockVisibleSessionListViewData[0], ...rows.map(session => ({
            type: 'session', session, groupKey: defaultProjectGroupKey, groupKind: 'project', serverId: 'srv_server_a',
        }))];
        // A tablet list shows the open Session as selected (phone lists have no selection).
        nativeBoundary.window = { width: 1180, height: 820 };
        nativeBoundary.pathname = '/session/selection-row-3';
        const screen = await renderSessionsList();
        try {
            await flushHookEffects();
            const selectedIds = () => rows.filter(row => findSessionItem(screen, row.id)?.props.rowViewModel?.selected === true).map(row => row.id);
            expect(selectedIds()).toEqual(['selection-row-3']);
            const before = virtualizedListState.current?.props?.extraData;
            derive.mockClear();
            rowRenders.mockClear();
            nativeBoundary.pathname = '/session/selection-row-7';
            await screen.update(<SessionsList />);
            await flushHookEffects();
            expect(selectedIds()).toEqual(['selection-row-7']);
            const keyOf = (id: string) => buildSessionOrganizationSessionKey('srv_server_a', id);
            const rendered = new Set(rowRenders.mock.calls.flatMap(([input]) => input.sessionKey === null ? [] : [input.sessionKey]));
            expect([...rendered].sort()).toEqual([keyOf('selection-row-3'), keyOf('selection-row-7')].sort());
            expect(new Set(derive.mock.calls.map(([input]) => input.item.sessionId))).toEqual(new Set(['selection-row-3', 'selection-row-7']));
            const after = virtualizedListState.current?.props?.extraData;
            const changedKeys = Object.keys(before ?? {}).filter((key) => !Object.is(before[key], after?.[key]));
            expect(after, `Changed row inputs: ${changedKeys.join(', ')}`).toBe(before);
        } finally { derive.mockRestore(); rowRenders.mockRestore(); nativeBoundary.window = { width: 390, height: 844 }; await screen.unmount(); }
    });

    it('folds a Folder and its Session from the sidebar disclosure', async () => {
        const { buildSessionFolderCollapseKey } = await import('@/sync/domains/session/folders/collapseKeys');
        const serverId = 'srv_server_a';
        const workspace = { t: 'managedSessions', serverId, machineId: 'machine-a' } as const;
        const folderId = 'sidebar-fold-regression';
        const groupKey = buildSessionFolderCollapseKey({ serverId, workspace, folderId });
        mockVisibleSessionListViewData = [
            { type: 'header', headerKind: 'folder', title: 'Release notes', folderId, groupKey, serverId, workspace },
            { type: 'session', session: sessionA, groupKind: 'folder', folderId, groupKey, serverId, workspace },
        ];
        const screen = await renderSessionsList();
        const disclosure = `session-folder-header-${folderId}:fold`;
        try {
            expect(findSessionItem(screen, sessionA.id)).not.toBeNull();
            await screen.pressByTestIdAsync(disclosure);
            expect(findSessionItem(screen, sessionA.id)).toBeNull();
            await screen.pressByTestIdAsync(disclosure);
            expect(findSessionItem(screen, sessionA.id)).not.toBeNull();
        } finally { await screen.unmount(); }
    });

    it('announces the displayed Session name when a row moves into a Section', async () => {
        const { t } = await import('@/text');
        const { buildSessionSectionGroupKey } = await import('@/sync/domains/session/organization/sections');
        const serverId = 'srv_server_a';
        const workspace = { t: 'workspaceScope', serverId, machineId: 'machine-stale', rootPath: '/Users/test/stale-repo' } as const;
        const folder = { id: 'release', workspace, parentId: null, name: 'Launch decisions', createdAt: 1, updatedAt: 1 };
        const session = { ...sessionA, metadata: { ...sessionA.metadata!, name: 'Payments plan' } };
        const groupKey = buildSessionSectionGroupKey({ serverId, sectionId: folder.id });
        primeServerFeaturesSnapshot({ serverId, snapshot: { status: 'ready', features: createRootLayoutFeaturesResponse({
            features: { sessions: { folders: { enabled: true }, filteredListing: { enabled: false } } },
        }) } });
        mockVisibleSessionListViewData = [
            { type: 'header', headerKind: 'project', title: 'Project', groupKey: defaultProjectGroupKey, serverId, workspace },
            { type: 'session', groupKind: 'project', session, groupKey: defaultProjectGroupKey, serverId, workspace },
            { type: 'header', headerKind: 'folder', title: folder.name, groupKey, folderId: folder.id, serverId, workspace },
        ];
        folderSnapshot = buildSessionOrganizationSnapshotFromLegacyTestSettings({
            serverId, sessionFoldersV1: { folders: [folder] },
        });
        const record = createPlainSessionCurrentProjectionRecordFixture({ id: session.id, metadata: {
            machineId: 'machine-stale', path: '/Users/test/stale-repo', homeDir: '/Users/test', host: 'stale.local', name: 'Payments plan' } });
        home.answer(homeA, `/v2/sessions/${session.id}?accessProjectionVersion=1`, { body: { session: record } });
        home.answer(homeA, organizationBatchPath, { body: { results: [
            { sessionId: session.id, ok: true, result: { sessionId: session.id, folderId: folder.id } },
        ] } });

        const screen = await renderSessionsList();
        try {
            const row = expectPresent(findSessionItem(screen, session.id), 'expected movable Session row');
            announceForAccessibilitySpy.mockClear();
            await act(async () => { row.props.sectionMove.choose({ kind: 'section', sectionId: folder.id }); });
            await waitForHomeGovernance(() => expect(announceForAccessibilitySpy).toHaveBeenCalledOnce());
            expect(announceForAccessibilitySpy).toHaveBeenCalledWith(
                t('sessionsList.dragA11yDroppedNest', { item: 'Payments plan', destination: folder.name }),
            );
        } finally {
            await screen.unmount();
        }
    });

    it.each(['existing', 'create', 'cancel'] as const)('handles %s in bulk Move with two selected Sessions and a collapsed folder', async (choice) => {
        const { Modal } = await import('@/modal');
        const { SelectionActionBar } = await import('@/components/ui/selection/SelectionActionBar');
        const { SessionListSelectionStoreProvider } = await import('./selection/SessionListSelectionContext');
        const { SESSION_BULK_ACTION_IDS } = await import('@/components/sessions/actions/sessionBulkActionTypes');
        const { buildSessionSectionGroupKey } = await import('@/sync/domains/session/organization/sections');
        const { buildServerScopedSessionKey } = await import('@/sync/domains/session/navigation/sessionNavigationOrder');
        const serverId = 'srv_server_a';
        const workspace = { t: 'workspaceScope', serverId, machineId: 'machine-stale', rootPath: '/Users/test/stale-repo' } as const;
        const folders = ['incoming', 'outgoing'].map(id => ({
            id, workspace, parentId: null, name: id, createdAt: 1, updatedAt: 1,
        }));
        primeServerFeaturesSnapshot({ serverId, snapshot: { status: 'ready', features: createRootLayoutFeaturesResponse({
            features: { sessions: { folders: { enabled: true }, filteredListing: { enabled: false } } },
        }) } });
        const sessions = [sessionA, { ...sessionB, metadata: sessionA.metadata }];
        mockVisibleSessionListViewData = folders.flatMap((folder, index) => {
            const groupKey = buildSessionSectionGroupKey({ serverId, sectionId: folder.id });
            const shared = { groupKey, folderId: folder.id, serverId, workspace };
            return [{ ...shared, type: 'header', headerKind: 'folder', title: folder.name },
                { ...shared, type: 'session', groupKind: 'folder', session: sessions[index] }];
        });
        folderSnapshot = buildSessionOrganizationSnapshotFromLegacyTestSettings({
            serverId, sessionFoldersV1: { folders }, folderAssignmentsBySessionId: { sess_a: 'incoming', sess_b: 'outgoing' },
        });
        for (const session of sessions) {
            const record = createPlainSessionCurrentProjectionRecordFixture({ id: session.id, metadata: session.metadata });
            home.answer(homeA, `/v2/sessions/${session.id}?accessProjectionVersion=1`, { body: { session: record } });
        }
        const writes: unknown[] = [];
        const destination = choice === 'existing' ? 'incoming' : 'release';
        home.answer(homeA, '/v2/session-organization/folders', { select: input => {
            expect(input).toMatchObject({ display: { t: 'plain', v: { name: 'Release' } } });
            return { body: { folder: {
                folderId: destination, folderKey: destination, parentFolderId: null, parentFolderKey: null,
                sortKey: null, display: { t: 'plain', v: { name: 'Release' } }, archivedAt: null, createdAt: 1, updatedAt: 1,
            } } };
        } });
        home.answer(homeA, organizationBatchPath, { select: input => {
            writes.push(input);
            return { body: { results: sessions.map(({ id }) => ({
                sessionId: id, ok: true, result: { sessionId: id, folderId: destination },
            })) } };
        } });
        const show = vi.spyOn(Modal, 'show').mockReturnValue('move-dialog');
        const prompt = vi.spyOn(Modal, 'prompt').mockImplementation(async (_title, _message, config) => {
            if (choice === 'cancel') return null;
            await config?.beforeConfirm?.('Release');
            return 'Release';
        });
        const screen = await renderSessionsList();
        try {
            const store = screen.root.findByType(SessionListSelectionStoreProvider).props.store;
            await act(async () => {
                store.enter(buildServerScopedSessionKey(sessionA.id, serverId));
                store.selectAllVisible();
            });
            await screen.pressByTestIdAsync('session-folder-header-outgoing:open');
            expect(findSessionItem(screen, 'sess_b')).toBeNull();
            expect(store.getSnapshot().count).toBe(2);

            const bar = screen.root.findByType(SelectionActionBar);
            const move = expectPresent(bar.props.actions.find((action: { id: string }) =>
                action.id === SESSION_BULK_ACTION_IDS.moveToFolder), 'expected Move action');
            await act(async () => { void move.onPress(); });
            await waitForHomeGovernance(() => expect(show).toHaveBeenCalledOnce());
            const config = show.mock.calls[0]![0];
            const chooser = await renderScreen(React.createElement(config.component, config.props));
            try {
                if (!config.props) throw new Error('Expected the folder chooser props');
                expect(config.props.currentSectionIds).toEqual(['incoming', 'outgoing']);
                if (choice === 'existing') {
                    await chooser.pressByTestIdAsync('session-folder-selection:root:option:session.section.move:section:incoming');
                } else {
                    await chooser.pressByTestIdAsync('session-folder-selection:root:option:session.section.move:new');
                    expect(prompt).toHaveBeenCalledOnce();
                }
                if (choice === 'cancel') {
                    expect(home.requestsFor('/v2/session-organization/folders')).toHaveLength(0);
                    expect(writes).toEqual([]);
                } else {
                    await waitForHomeGovernance(() => expect(writes).toEqual([{
                        sessionIds: ['sess_a', 'sess_b'], op: { kind: 'folder', request: { folderId: destination } },
                    }]));
                }
            } finally {
                await act(async () => { config.onRequestClose?.(); });
                await chooser.unmount();
            }
        } finally {
            prompt.mockRestore();
            show.mockRestore();
            await screen.unmount();
        }
    });

    it('uses the Folder failure message when renaming a subfolder', async () => {
        const { Modal } = await import('@/modal');
        const { t } = await import('@/text');
        const { buildSessionSectionGroupKey } = await import('@/sync/domains/session/organization/sections');
        const serverId = 'srv_server_a';
        const folderId = 'rename-child';
        const parentId = 'rename-parent';
        primeServerFeaturesSnapshot({ serverId, snapshot: { status: 'ready', features: createRootLayoutFeaturesResponse({
            features: { sessions: { folders: { enabled: true }, filteredListing: { enabled: false } } },
        }) } });
        mockVisibleSessionListViewData = [
            { type: 'header', headerKind: 'folder', title: 'Parent', folderId: parentId, serverId,
                groupKey: buildSessionSectionGroupKey({ serverId, sectionId: parentId }) },
            { type: 'header', headerKind: 'folder', title: 'Child', folderDepth: 1, folderId, serverId,
                groupKey: buildSessionSectionGroupKey({ serverId, sectionId: folderId }) },
        ];
        folderSnapshot = buildSessionOrganizationSnapshotFromLegacyTestSettings({
            serverId, sessionFoldersV1: { folders: [
                { id: parentId, workspace: null, parentId: null, name: 'Parent', createdAt: 1, updatedAt: 1 },
                { id: folderId, workspace: null, parentId, name: 'Child', createdAt: 1, updatedAt: 1 },
            ] },
        });
        home.answer(homeA, '/v2/session-organization/folders', { status: 500, body: { error: 'rename unavailable' } });
        const prompt = vi.spyOn(Modal, 'prompt').mockResolvedValue(null);
        const screen = await renderSessionsList();
        try {
            const header = screen.root.findAll(node => node.props.item?.folderId === folderId
                && typeof node.props.onRename === 'function')[0];
            await act(async () => { await expectPresent(header, 'expected subfolder header').props.onRename(); });
            const { beforeConfirm, describeFailure } = expectPresent(prompt.mock.calls[0]?.[2], 'expected Rename prompt options');
            await expect(beforeConfirm?.('Revised')).rejects.toSatisfy((error: unknown) =>
                describeFailure?.(error) === t('sessionsList.folderCreateFailed'));
        } finally {
            prompt.mockRestore();
            await screen.unmount();
        }
    });

    it('updates the visible Section count when its roster gains an assigned Session', async () => {
        const { buildSessionSectionGroupKey } = await import('@/sync/domains/session/organization/sections');
        const serverId = 'srv_server_a';
        const folderId = 'section-a';
        const sectionKey = buildSessionSectionGroupKey({ serverId, sectionId: folderId });
        const features = createRootLayoutFeaturesResponse({
            features: { search: { enabled: true }, sessions: { folders: { enabled: true }, filteredListing: { enabled: false } } },
        });
        primeServerFeaturesSnapshot({ serverId, snapshot: { status: 'ready', features } });
        mockVisibleSessionListViewData = [
            { type: 'header', headerKind: 'folder', title: 'Payments', groupKey: sectionKey, folderId, serverId },
            { type: 'session', groupKind: 'folder', groupKey: sectionKey, folderId, serverId, session: sessionA },
        ];
        const screen = await renderSessionsList();
        const snapshot = buildSessionOrganizationSnapshotFromLegacyTestSettings({
            serverId,
            sessionFoldersV1: { folders: [{ id: folderId, workspace: null, parentId: null, name: 'Payments', createdAt: 1, updatedAt: 1 }] },
            folderAssignmentsBySessionId: { [sessionA.id]: folderId },
        });
        await act(async () => {
            realStorage.getState().applySessionOrganizationSnapshot(serverId, snapshot, { includeAllFolderAssignments: true });
        });
        const sectionCount = () => screen.findByTestId('session-folder-header-section-a')!
            .findAll(node => typeof node.type === 'string' && typeof node.props.children === 'number')
            .map(node => node.props.children);
        expect(sectionCount()).toEqual([1]);
        await act(async () => {
            realStorage.getState().setSessionOrganizationFolderAssignmentOptimistic(serverId, sessionB.id, folderId);
        });
        expect(sectionCount()).toEqual([2]);
    });

    it('does not rederive settled rows for five unrelated shared-clock wakes', async () => {
        const rowModels = await import('./sessionListRowViewModels');
        const { sessionListRuntimeClock } = await import('@/hooks/session/sessionListRuntimeClock');
        const derive = vi.spyOn(rowModels, 'buildSessionListRowViewModel');
        const screen = await renderSessionsList();
        const token = {};
        try {
            vi.useFakeTimers();
            derive.mockClear();
            for (let wake = 1; wake <= 5; wake++) {
                sessionListRuntimeClock.requestWake(token, Date.now() + 1_000);
                await flushHookEffects({ advanceTimersMs: 1_000, cycles: 1, turns: 2 });
            }
            expect(derive.mock.calls.filter(([input]) => ['sess_a', 'sess_b'].includes(input.item.sessionId))).toHaveLength(0);
            const createdAt = Date.now() - 59_000;
            await act(async () => { realStorage.getState().applyServerScopedSessionListRows('srv_server_a', [{
                ...sessionA, seq: sessionA.seq + 1, updatedAt: createdAt, createdAt,
            }], { source: 'ordinary', mode: 'append' }); });
            derive.mockClear();
            expect(screen.getTextContent()).not.toContain('1m');
            const boundary = expectPresent(readShortRelativeTimeRefreshAtMs(createdAt, Date.now()), 'expected the minute boundary');
            await flushHookEffects({ advanceTimersMs: boundary - Date.now(), cycles: 1, turns: 2 });
            // The minute boundary turns only the age leaf on the shared clock; the row keeps its view model.
            expect(derive.mock.calls.filter(([input]) => input.item.sessionId === 'sess_a')).toHaveLength(0);
            expect(screen.getTextContent()).toContain('1m');
        } finally {
            sessionListRuntimeClock.clearWake(token);
            derive.mockRestore();
            await screen.unmount();
            vi.useRealTimers();
        }
    });

    it('keeps an explicitly expanded empty search input mounted across incidental blur', async () => {
        mockVisibleSessionListViewData = [
            {
                type: 'header',
                title: 'Active',
                headerKind: 'active',
                groupKey: 'active',
                serverId: 'srv_server_a',
                serverName: 'Server A',
            },
            {
                type: 'session',
                session: sessionA,
                groupKey: 'active',
                groupKind: 'active',
                serverId: 'srv_server_a',
                serverName: 'Server A',
            },
        ];

        const screen = await renderSessionsList();
        expect(screen.findAllByTestId('session-list-search-input')).toHaveLength(0);

        await act(async () => {
            expectPresent(
                screen.findByTestId('session-list-search-input:toggle'),
                'expected collapsed search trigger',
            ).props.onPress?.({ stopPropagation: vi.fn() });
        });

        const input = expectPresent(
            screen.findByTestId('session-list-search-input'),
            'expected expanded search input',
        );
        expect(input.props.autoFocus).toBe(true);

        await act(async () => {
            input.props.onBlur?.();
        });

        expect(screen.findByTestId('session-list-search-input')).toBeTruthy();
    });

    it.each([
        { headerKind: 'attention' as const, groupKind: 'attention' as const, title: 'Needs Attention' },
        { headerKind: 'working' as const, groupKind: 'working' as const, title: 'Working' },
    ])('renders exactly one stable search chrome above the list for the $headerKind group', async ({ headerKind, groupKind, title }) => {
        mockVisibleSessionListViewData = [
            {
                type: 'header',
                title,
                headerKind,
                groupKey: headerKind,
                serverId: 'srv_server_a',
                serverName: 'Server A',
            },
            {
                type: 'session',
                session: sessionA,
                groupKey: headerKind,
                groupKind,
                serverId: 'srv_server_a',
                serverName: 'Server A',
            },
        ];

        const screen = await renderSessionsList();

        expect(screen.findAllHostsByTestId('session-list-search-chrome')).toHaveLength(1);
        expect(screen.findAllHostsByTestId('session-list-search-input:toggle')).toHaveLength(1);
        expect(screen.findAllByType(DropdownMenu).filter((node) =>
            Array.isArray(node.props.items)
            && (node.props as any).items.some((item: any) => item?.id === 'layout:projects')
        )).toHaveLength(1);
    });

    it('renders the canonical filter editor trigger when structural listing is available', async () => {
        filteredListingEnabled = true;
        const { primeServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
        const features = createRootLayoutFeaturesResponse();
        expect(tryWriteServerEnabledBitInPlace(features, 'sessions.filteredListing', true)).toBe(true);
        primeServerFeaturesSnapshot({ serverId: 'srv_server_a', snapshot: { status: 'ready', features } });

        const screen = await renderSessionsList();

        // The title names the list's space and opens its spaces and filters menu (lab `clfilter`).
        expect(readSpaceTitle(screen).props.label).toBe(t('sessionsList.filtersMyWork'));
    });

    it('labels the filter trigger with the legacy corpus when its Home lacks structural listing support', async () => {
        filteredListingEnabled = true;

        const screen = await renderSessionsList();
        expect(readSpaceTitle(screen).props.label).toBe(t('sessionsList.filtersLegacyOwnerDirect'));
    });

    it('keeps the header search input open with text and filters visible sessions', async () => {
        mockVisibleSessionListViewData = [
            {
                type: 'header',
                title: 'Active',
                headerKind: 'active',
                groupKey: 'active',
                serverId: 'srv_server_a',
                serverName: 'Server A',
            },
            {
                type: 'session',
                session: sessionA,
                groupKey: 'active',
                groupKind: 'active',
                serverId: 'srv_server_a',
                serverName: 'Server A',
            },
            {
                type: 'session',
                session: sessionB,
                groupKey: 'active',
                groupKind: 'active',
                serverId: 'srv_server_a',
                serverName: 'Server A',
            },
        ];

        const screen = await renderSessionsList();
        await act(async () => {
            expectPresent(
                screen.findByTestId('session-list-search-input:toggle'),
                'expected collapsed search trigger',
            ).props.onPress?.({ stopPropagation: vi.fn() });
        });

        const input = expectPresent(
            screen.findByTestId('session-list-search-input'),
            'expected expanded search input',
        );
        await act(async () => {
            input.props.onChangeText?.('sess_b');
            input.props.onBlur?.();
        });

        expect(screen.findAllByTestId('session-list-search-input').length).toBeGreaterThan(0);
        expect(screen.findAllByType(SessionItem).filter(item => item.props.session?.id === 'sess_a')).toHaveLength(0);
        expect(screen.findAllByType(SessionItem).filter(item => item.props.session?.id === 'sess_b')).toHaveLength(1);
    });

    it('retains active header search filters across a route-level remount', async () => {
        mockVisibleSessionListViewData = [
            {
                type: 'header',
                title: 'Active',
                headerKind: 'active',
                groupKey: 'active',
                serverId: 'srv_server_a',
                serverName: 'Server A',
            },
            {
                type: 'session',
                session: sessionA,
                groupKey: 'active',
                groupKind: 'active',
                serverId: 'srv_server_a',
                serverName: 'Server A',
            },
            {
                type: 'session',
                session: sessionB,
                groupKey: 'active',
                groupKind: 'active',
                serverId: 'srv_server_a',
                serverName: 'Server A',
            },
        ];

        const screen = await renderSessionsList();
        await act(async () => {
            expectPresent(
                screen.findByTestId('session-list-search-input:toggle'),
                'expected collapsed search trigger',
            ).props.onPress?.({ stopPropagation: vi.fn() });
        });
        await act(async () => {
            expectPresent(
                screen.findByTestId('session-list-search-input'),
                'expected expanded search input',
            ).props.onChangeText?.('sess_b');
        });

        expect(screen.findAllByType(SessionItem).filter(item => item.props.session?.id === 'sess_a')).toHaveLength(0);
        expect(screen.findAllByType(SessionItem).filter(item => item.props.session?.id === 'sess_b')).toHaveLength(1);

        standardCleanup();
        const remounted = await renderScreen(<SessionsList />, { wrapper: NativeListProviders });

        const retainedInput = expectPresent(
            remounted.findByTestId('session-list-search-input'),
            'expected retained search input after remount',
        );
        expect(retainedInput.props.value).toBe('sess_b');
        expect(remounted.findAllByType(SessionItem).filter(item => item.props.session?.id === 'sess_a')).toHaveLength(0);
        expect(remounted.findAllByType(SessionItem).filter(item => item.props.session?.id === 'sess_b')).toHaveLength(1);
    });

    it('keeps one stable search field across multiple primary sections while typing', async () => {
        mockQueryPresentation = { kind: 'ready', complete: true };
        mockVisibleSessionListViewData = [
            {
                type: 'header',
                title: 'Pinned',
                headerKind: 'pinned',
                groupKey: 'pinned',
                serverId: 'srv_server_a',
                serverName: 'Server A',
            },
            {
                type: 'session',
                session: sessionA,
                groupKey: 'pinned',
                groupKind: 'pinned',
                serverId: 'srv_server_a',
                serverName: 'Server A',
            },
            {
                type: 'header',
                title: 'Active',
                headerKind: 'active',
                groupKey: 'active',
                serverId: 'srv_server_a',
                serverName: 'Server A',
            },
            {
                type: 'session',
                session: sessionB,
                groupKey: 'active',
                groupKind: 'active',
                serverId: 'srv_server_a',
                serverName: 'Server A',
            },
        ];

        const screen = await renderSessionsList();
        // The chrome is a sibling of the one virtualized list, not per-section header data.
        expect(screen.findAllHostsByTestId('session-list-search-input:toggle')).toHaveLength(1);

        await act(async () => {
            expectPresent(
                screen.findByTestId('session-list-search-input:toggle'),
                'expected collapsed search trigger',
            ).props.onPress?.({ stopPropagation: vi.fn() });
        });

        const inputOnOpen = expectPresent(
            screen.findByTestId('session-list-search-input'),
            'expected expanded search input',
        );

        // First character: the list rebuilds around the field; the field itself must not.
        await act(async () => {
            inputOnOpen.props.onChangeText?.('s');
        });
        const inputAfterFirstChar = expectPresent(
            screen.findByTestId('session-list-search-input'),
            'expected retained search input after typing',
        );
        expect(inputAfterFirstChar).toBe(inputOnOpen);
        expect(inputAfterFirstChar.props.value).toBe('s');

        // Subsequent characters, including a query that empties the list.
        await act(async () => {
            inputAfterFirstChar.props.onChangeText?.('sess_b');
        });
        expect(screen.findByTestId('session-list-search-input')).toBe(inputOnOpen);
        expect(screen.findAllByType(SessionItem).filter(item => item.props.session?.id === 'sess_a')).toHaveLength(0);
        expect(screen.findAllByType(SessionItem).filter(item => item.props.session?.id === 'sess_b')).toHaveLength(1);

        await act(async () => {
            expectPresent(
                screen.findByTestId('session-list-search-input'),
                'expected search input before no-results query',
            ).props.onChangeText?.('zzz-no-results');
        });
        expect(screen.findByTestId('session-list-search-input')).toBe(inputOnOpen);
        expect(screen.findAllByType(SessionItem).filter(item => item.props.session?.id === 'sess_a')).toHaveLength(0);
        expect(screen.findAllByType(SessionItem).filter(item => item.props.session?.id === 'sess_b')).toHaveLength(0);
        expect(screen.findHostByTestId('session-list-query-empty-state')).not.toBeNull();
        expect(screen.findHostByTestId('session-list-query-action:clear_filters')).not.toBeNull();

        // Clearing keeps the same field mounted and restores the prior list state.
        await act(async () => {
            expectPresent(
                screen.findByTestId('session-list-search-input'),
                'expected search input before clearing',
            ).props.onChangeText?.('');
        });
        expect(screen.findByTestId('session-list-search-input')).toBe(inputOnOpen);
        expect(screen.findAllByType(SessionItem).filter(item => item.props.session?.id === 'sess_a')).toHaveLength(1);
        expect(screen.findAllByType(SessionItem).filter(item => item.props.session?.id === 'sess_b')).toHaveLength(1);

        await act(async () => {
            expectPresent(
                screen.findByTestId('session-list-search-input'),
                'expected search input before the final query',
            ).props.onChangeText?.('sess_a');
        });
        expect(screen.findByTestId('session-list-search-input')).toBe(inputOnOpen);
        expect(screen.findAllByType(SessionItem).filter(item => item.props.session?.id === 'sess_a')).toHaveLength(1);
        expect(screen.findAllByType(SessionItem).filter(item => item.props.session?.id === 'sess_b')).toHaveLength(0);
    });

    it('escalates the contextual query through the canonical Search opener with the query preserved', async () => {
        const screen = await renderSessionsList();
        await act(async () => {
            expectPresent(
                screen.findByTestId('session-list-search-input:toggle'),
                'expected collapsed search trigger',
            ).props.onPress?.({ stopPropagation: vi.fn() });
        });
        await act(async () => {
            expectPresent(
                screen.findByTestId('session-list-search-input'),
                'expected search input before contextual escalation',
            ).props.onChangeText?.('vector');
        });

        const escalation = expectPresent(
            screen.findByTestId('session-list-search-everything'),
            'expected Search everything escalation row',
        );
        expect(escalation.props.accessibilityRole).toBe('button');

        await act(async () => {
            escalation.props.onPress?.({ stopPropagation: vi.fn() });
        });

        expect(routerPushSpy).toHaveBeenCalledWith({ pathname: '/search', params: { q: 'vector', accountId: 'account-a', serverId: 'srv_server_a' } });
    });

    it('seeds Search everything from the mounted Team Home instead of the globally active Home', async () => {
        filteredListingEnabled = true;
        const screen = await renderSessionsList({
            viewContext: {
                kind: 'team',
                team: { serverId: 'srv_server_b', teamId: 'team_b' },
                teamDisplayName: 'Team B',
            },
        });
        await act(async () => {
            await Promise.resolve();
            expectPresent(
                screen.findByTestId('session-list-search-input:toggle'),
                'expected Team-context search trigger',
            ).props.onPress?.({ stopPropagation: vi.fn() });
        });
        await act(async () => {
            expectPresent(
                screen.findByTestId('session-list-search-input'),
                'expected Team-context search input',
            ).props.onChangeText?.('vector');
        });

        await waitForHomeGovernance(() => {
            expect(screen.findByTestId('session-list-search-everything')).toBeTruthy();
        });
        await act(async () => {
            expectPresent(
                screen.findByTestId('session-list-search-everything'),
                'expected Team-context Search everything action after its exact Account binding resolves',
            ).props.onPress?.({ stopPropagation: vi.fn() });
        });

        expect(routerPushSpy).toHaveBeenCalledWith({ pathname: '/search', params: { q: 'vector', accountId: 'account-b', serverId: 'srv_server_b' } });
        expect(routerPushSpy).not.toHaveBeenCalledWith(expect.objectContaining({ params: expect.objectContaining({ accountId: 'account-a', serverId: 'srv_server_a' }) }));
    });

    it('keeps focused search open when clearing the last character after no results', async () => {
        mockVisibleSessionListViewData = [
            {
                type: 'header',
                title: 'Pinned',
                headerKind: 'pinned',
                groupKey: 'pinned',
                serverId: 'srv_server_a',
                serverName: 'Server A',
            },
            {
                type: 'session',
                session: sessionA,
                groupKey: 'pinned',
                groupKind: 'pinned',
                serverId: 'srv_server_a',
                serverName: 'Server A',
            },
            {
                type: 'header',
                title: 'Active',
                headerKind: 'active',
                groupKey: 'active',
                serverId: 'srv_server_a',
                serverName: 'Server A',
            },
            {
                type: 'session',
                session: sessionB,
                groupKey: 'active',
                groupKind: 'active',
                serverId: 'srv_server_a',
                serverName: 'Server A',
            },
        ];

        const screen = await renderSessionsList();
        const searchTriggers = screen.findAllHostsByTestId('session-list-search-input:toggle');
        expect(searchTriggers).toHaveLength(1);

        await act(async () => {
            expectPresent(
                searchTriggers[0],
                'expected stable search trigger',
            ).props.onPress?.({ stopPropagation: vi.fn() });
        });

        await act(async () => {
            expectPresent(
                screen.findByTestId('session-list-search-input'),
                'expected expanded search input',
            ).props.onChangeText?.('z');
        });

        expect(screen.findAllByType(SessionItem).filter(item => item.props.session?.id === 'sess_a')).toHaveLength(0);
        expect(screen.findAllByType(SessionItem).filter(item => item.props.session?.id === 'sess_b')).toHaveLength(0);

        await act(async () => {
            const inputBeforeClear = expectPresent(
                screen.findByTestId('session-list-search-input'),
                'expected search input to remain available before clearing',
            );
            inputBeforeClear.props.onChangeText?.('');
            inputBeforeClear.props.onBlur?.();
        });

        const inputAfterClear = expectPresent(
            screen.findByTestId('session-list-search-input'),
            'expected focused search input to stay mounted after clearing',
        );
        expect(inputAfterClear.props.value).toBe('');
        expect(screen.findAllByType(SessionItem).filter(item => item.props.session?.id === 'sess_a')).toHaveLength(1);
        expect(screen.findAllByType(SessionItem).filter(item => item.props.session?.id === 'sess_b')).toHaveLength(1);
    });

    it('shows the header tag filter when known tags exist and filters by any selected tag', async () => {
        sessionTagsV1 = { 'srv_server_a:sess_a': ['important'], 'srv_server_a:sess_b': ['later'] };
        mockVisibleSessionListViewData = [
            {
                type: 'header',
                title: 'Active',
                headerKind: 'active',
                groupKey: 'active',
                serverId: 'srv_server_a',
                serverName: 'Server A',
            },
            {
                type: 'session',
                session: sessionA,
                groupKey: 'active',
                groupKind: 'active',
                serverId: 'srv_server_a',
                serverName: 'Server A',
            },
            {
                type: 'session',
                session: sessionB,
                groupKey: 'active',
                groupKind: 'active',
                serverId: 'srv_server_a',
                serverName: 'Server A',
            },
        ];

        const screen = await renderSessionsList();
        await selectHeaderTagFilter(screen, 'important');

        expect(screen.findAllByType(SessionItem).filter(item => item.props.session?.id === 'sess_a')).toHaveLength(1);
        expect(screen.findAllByType(SessionItem).filter(item => item.props.session?.id === 'sess_b')).toHaveLength(0);
    });

    it('retains a selected tag through a temporary missing organization projection', async () => {
        sessionTagsV1 = { 'srv_server_a:sess_a': ['important'], 'srv_server_a:sess_b': ['later'] };
        const screen = await renderSessionsList();
        await selectHeaderTagFilter(screen, 'important');
        expect(screen.findAllByType(SessionItem).filter(item => item.props.session?.id === 'sess_b')).toHaveLength(0);

        // A loading/offline projection may temporarily have no known tags. That
        // absence is not authoritative deletion evidence and must not erase the
        // canonical qualified filter selection.
        sessionTagsV1 = {};
        const { storage } = await import('@/sync/domains/state/storageStore');
        await act(async () => { storage.getState().clearSessionOrganizationForServer('srv_server_a'); });
        await screen.update(<SessionsList />);
        sessionTagsV1 = { 'srv_server_a:sess_a': ['important'], 'srv_server_a:sess_b': ['later'] };
        await publishOrganizationFixture();
        await screen.update(<SessionsList />);

        expect(screen.findAllByType(SessionItem).filter(item => item.props.session?.id === 'sess_a')).toHaveLength(1);
        expect(screen.findAllByType(SessionItem).filter(item => item.props.session?.id === 'sess_b')).toHaveLength(0);
    });

    it('keeps iOS rows free of any drag gesture outside Organize mode, so scroll, swipe and long-press keep their meaning (K1)', async () => {
        const screen = await renderSessionsList();

        const first = expectPresent(findSessionItem(screen, 'sess_a'), 'expected sess_a session row');
        expect(first.props.dragEnabled).toBe(true);
        expect(first.props.organizeMode).toBe(false);
        expect(first.props.dragGripGesture).toBeUndefined();
        expect(findRecordedGestureDetectors(screen)).toHaveLength(0);
    });

    it('keeps unchanged sidebar rows stable through native drag pickup and cancellation', async () => {
        const { treeRowId } = await import('./drop-resolution/treeRowId');
        const rowModels = await import('./sessionListRowViewModels');
        const inlineDrag = await import('./useSessionInlineDrag');
        const [header, rowA, rowB] = mockVisibleSessionListViewData;
        const sessionC = createSessionListRenderableSessionFixture({ ...sessionB, id: 'sess_c' });
        mockVisibleSessionListViewData = [header, { ...rowA, occurrenceRole: 'needsYou' }, rowB, rowA, { ...rowB, session: sessionC }];
        const { createCommittedFiberRenderCounter, readTestRendererRoot } = await import('@/dev/testkit/performance/committedFiberCounts');
        const boundaryRenders: string[] = [];
        const counts = createCommittedFiberRenderCounter((name, props) => {
            if (name === 'SessionListSessionRowWithFacts' && typeof props.treeRowId === 'string') boundaryRenders.push(props.treeRowId);
        });
        let readRoot: ReturnType<typeof readTestRendererRoot> | undefined;
        const screen = await renderSessionsList({ surfaceOwnership: { ownerKey: 'sidebar' } }, content => (
            <React.Profiler id="native-session-drag" onRender={() => { if (readRoot) counts.onCommitRoot(readRoot()); }}>
                {content}
            </React.Profiler>
        ));
        readRoot = readTestRendererRoot(screen.tree.root);
        counts.start();
        // These spies call through to the row projection and the hook invoked on each row render.
        const projections = vi.spyOn(rowModels, 'buildSessionListRowViewModel');
        const renders = vi.spyOn(inlineDrag, 'useSessionInlineDrag');

        try {
            const { ContextMenu } = await import('@/components/ui/forms/dropdown/ContextMenu');
            const rowId = buildSessionListIndexNodeId({ type: 'session', serverId: 'srv_server_a', sessionId: sessionA.id, occurrenceRole: 'needsYou' });
            const pressable = expectPresent(screen.findHostByTestId(`session-list-item-${rowId}`), 'expected the Needs You pressable');
            await act(async () => { pressable.props.onLongPress(); });
            const menu: React.ComponentProps<typeof ContextMenu> = screen.root.findByType(ContextMenu).props;
            const organize = expectPresent(menu.items.find(item => item.title === t('entityDragDrop.organize.enter')), 'expected the Organize command');
            await act(async () => { menu.onSelect(organize.id); });
            await flushHookEffects();
            expect(screen.findHostByTestId('session-list-organize-bar')).toBeTruthy();

            const serverId = 'srv_server_a';
            const sourceId = treeRowId.session(serverId, sessionA.id, undefined, 'needsYou');
            const siblingIds = new Set([sessionA, sessionB, sessionC].map(session => treeRowId.session(serverId, session.id)));
            const mountedRows = screen.findAllByType(SessionListRow);
            const mountedRowIds = mountedRows.map(row => row.props.treeRowId as string);
            expect(mountedRows).toHaveLength(4);
            expect(new Set(mountedRowIds)).toEqual(new Set([sourceId, ...siblingIds]));
            const source = expectPresent(screen.findAllByType(SessionItem).find(row =>
                row.props.occurrenceId === rowId), 'expected the Needs You occurrence');
            const sourceGrip = expectPresent(source.props.dragGripGesture, 'expected a drag grip in Organize mode');
            const grip = expectPresent(findRecordedGestureDetectors(screen).find(node => node.props.gesture === sourceGrip), 'expected the source grip detector');
            const pan = expectPresent(findGestureByKind(grip.props.gesture, 'pan'), 'expected the native grip Pan');
            const checkMountedRows = (draggedIds: readonly string[]) => {
                const rows = screen.findAllByType(SessionListRow);
                expect(rows.map(row => row.props.treeRowId)).toEqual(mountedRowIds);
                rows.forEach((row, index) => expect(row).toBe(mountedRows[index]));
                expect(rows.filter(row => row.props.isBeingDragged).map(row => row.props.treeRowId)).toEqual(draggedIds);
            };
            const readCounts = () => ({
                siblingBoundaries: boundaryRenders.splice(0).filter(id => siblingIds.has(id)).length,
                sourceRenders: renders.mock.calls.filter(([{ sourceRowId }]) => sourceRowId === sourceId).length,
                siblingRenders: renders.mock.calls.filter(([{ sourceRowId }]) => sourceRowId !== undefined && siblingIds.has(sourceRowId)).length,
                siblingProjections: projections.mock.calls.filter(([{ item }]) => item.serverId !== undefined
                    && siblingIds.has(treeRowId.session(item.serverId, item.sessionId, item.keyParts, item.occurrenceRole))).length,
            });
            checkMountedRows([]);
            const organizationWrites = home.requestsFor(organizationBatchPath).length;
            boundaryRenders.length = 0;
            renders.mockClear();
            projections.mockClear();

            await act(async () => {
                pan.__handlers.onStart();
                pan.__handlers.onUpdate({ absoluteX: 18, absoluteY: 64 });
            });
            checkMountedRows([sourceId]);
            const pickup = readCounts();
            renders.mockClear();
            projections.mockClear();

            await act(async () => {
                pan.__handlers.onTouchesCancelled();
                pan.__handlers.onFinalize();
            });
            checkMountedRows([]);
            const cancellation = readCounts();
            expect(home.requestsFor(organizationBatchPath)).toHaveLength(organizationWrites);
            console.info('[native-session-drag-row-cost]', { mounted: mountedRows.length, pickup, cancellation });
            expect(pickup.sourceRenders).toBeGreaterThan(0);
            expect(cancellation.sourceRenders).toBeGreaterThan(0);
            expect({ pickup, cancellation }).toMatchObject({
                pickup: { siblingBoundaries: 0, siblingRenders: 0, siblingProjections: 0 },
                cancellation: { siblingBoundaries: 0, siblingRenders: 0, siblingProjections: 0 },
            });
        } finally {
            projections.mockRestore();
            renders.mockRestore();
            await screen.unmount();
        }
    });

    it('uses a plain row bounds wrapper on Android where full-row inline drag is disabled', async () => {
        nativeBoundary.platformOs = 'android';

        const screen = await renderSessionsList();
        const first = expectPresent(findSessionItem(screen, 'sess_a'), 'expected sess_a session row');
        let rowWrapper: typeof first.parent | null = first.parent;
        while (rowWrapper && rowWrapper.props?.collapsable !== false) {
            rowWrapper = rowWrapper.parent;
        }
        rowWrapper = expectPresent(rowWrapper, 'expected session row bounds wrapper');

        expect(first.props.dragGripGesture).toBeUndefined();
        expect(findRecordedGestureDetectors(screen)).toHaveLength(0);
        expect(String(rowWrapper.type)).toBe('View');
        expect(rowWrapper.props.collapsable).toBe(false);
    });

    it.each(['ios', 'android'] as const)('renders only the changed Session occurrences when the %s native menu changes', async (platform) => {
        nativeBoundary.platformOs = platform;
        const [header, rowA, rowB] = mockVisibleSessionListViewData;
        mockVisibleSessionListViewData = [header, { ...rowA, occurrenceRole: 'needsYou' }, rowB, rowA];
        const inlineDrag = await import('./useSessionInlineDrag');
        const { treeRowId } = await import('./drop-resolution/treeRowId');
        const rowRenders = vi.spyOn(inlineDrag, 'useSessionInlineDrag');
        const { createCommittedFiberRenderCounter, readTestRendererRoot } = await import('@/dev/testkit/performance/committedFiberCounts');
        const boundaryRenders: string[] = [];
        const counts = createCommittedFiberRenderCounter((name, props) => {
            if (name === 'SessionListSessionRowWithFacts' && typeof props.treeRowId === 'string') boundaryRenders.push(props.treeRowId);
        });
        let readRoot: ReturnType<typeof readTestRendererRoot> | undefined;
        const screen = await renderSessionsList({}, content => (
            <React.Profiler id="native-session-menu" onRender={() => { if (readRoot) counts.onCommitRoot(readRoot()); }}>
                {content}
            </React.Profiler>
        ));
        readRoot = readTestRendererRoot(screen.tree.root);
        counts.start();
        try {
            expect(screen.findAllByType(SessionItem)).toHaveLength(3);
            const base = { type: 'session' as const, serverId: 'srv_server_a', sessionId: 'sess_a' };
            const baseId = buildSessionListIndexNodeId(base);
            const mirrorId = buildSessionListIndexNodeId({ ...base, occurrenceRole: 'needsYou' });
            const baseTreeId = treeRowId.session(base.serverId, base.sessionId);
            const mirrorTreeId = treeRowId.session(base.serverId, base.sessionId, undefined, 'needsYou');
            const rowFor = (id: string) => expectPresent(
                screen.findAllByType(SessionItem).find(row => row.props.occurrenceId === id), 'expected the mounted Session occurrence',
            );
            const hold = async (id: string) => {
                const target = expectPresent(screen.findHostByTestId(`session-list-item-${id}`), 'expected the Session pressable');
                await act(async () => { target.props.onLongPress(); });
            };
            const takeRenders = () => {
                const ids = rowRenders.mock.calls.map(([input]) => input.sourceRowId);
                rowRenders.mockClear();
                return { rows: ids, boundaries: boundaryRenders.splice(0) };
            };
            takeRenders();
            await hold(baseId);
            expect(rowFor(baseId).props.nativeContextMenuOpen).toBe(true);
            expect(rowFor(mirrorId).props.nativeContextMenuOpen).toBe(false);
            const opened = takeRenders();

            await hold(mirrorId);
            expect(rowFor(baseId).props.nativeContextMenuOpen).toBe(false);
            expect(rowFor(mirrorId).props.nativeContextMenuOpen).toBe(true);
            const switched = takeRenders();

            await act(async () => { rowFor(baseId).props.onNativeContextMenuOpenChange(false); });
            expect(rowFor(mirrorId).props.nativeContextMenuOpen).toBe(true);
            const staleClose = takeRenders();

            await act(async () => { virtualizedListState.current?.props?.onScrollBeginDrag?.(); });
            expect(rowFor(mirrorId).props.nativeContextMenuOpen).toBe(false);
            const closed = takeRenders();

            console.info('Session native menu row renders', { platform, opened, switched, staleClose, closed });
            for (const [phase, expected] of [
                [opened, [baseTreeId]],
                [switched, [baseTreeId, mirrorTreeId]],
                [staleClose, []],
                [closed, [mirrorTreeId]],
            ] as const) {
                expect(new Set(phase.rows)).toEqual(new Set(expected));
                expect(new Set(phase.boundaries)).toEqual(new Set(expected));
            }
        } finally {
            rowRenders.mockRestore();
            await screen.unmount();
        }
    });

    it.each(['ios', 'android'] as const)('suppresses %s native context menu activation while the native list is being scrolled', async (platform) => {
        nativeBoundary.platformOs = platform;
        const screen = await renderSessionsList();
        const listProps = virtualizedListState.current?.props;
        const row = expectPresent(findSessionItem(screen, 'sess_a'), 'expected sess_a session row');

        expect(typeof listProps?.onScrollBeginDrag).toBe('function');
        expect(typeof listProps?.onScrollEndDrag).toBe('function');

        await act(async () => {
            listProps?.onScrollBeginDrag?.();
            row.props.onNativeContextMenuOpenChange(true);
        });

        const suppressed = expectPresent(
            findSessionItem(screen, 'sess_a'),
            'expected sess_a session row after suppressed long press',
        );
        expect(suppressed.props.nativeContextMenuOpen).toBe(false);

        await act(async () => {
            listProps?.onScrollEndDrag?.();
            row.props.onNativeContextMenuOpenChange(true);
        });

        const opened = expectPresent(
            findSessionItem(screen, 'sess_a'),
            'expected sess_a session row after fresh long press',
        );
        expect(opened.props.nativeContextMenuOpen).toBe(true);
    });

    it.each(['ios', 'android'] as const)('closes an open %s native context menu when native list scrolling starts', async (platform) => {
        nativeBoundary.platformOs = platform;
        const screen = await renderSessionsList();
        const listProps = virtualizedListState.current?.props;
        const first = expectPresent(findSessionItem(screen, 'sess_a'), 'expected sess_a session row');

        await act(async () => {
            first.props.onNativeContextMenuOpenChange(true);
        });

        const opened = expectPresent(findSessionItem(screen, 'sess_a'), 'expected sess_a session row after open');
        expect(opened.props.nativeContextMenuOpen).toBe(true);

        await act(async () => {
            listProps?.onScrollBeginDrag?.();
        });

        const closed = expectPresent(findSessionItem(screen, 'sess_a'), 'expected sess_a session row after scroll start');
        expect(closed.props.nativeContextMenuOpen).toBe(false);
    });

    it.each(['ios', 'android'] as const)('ignores stale %s native context menu close requests from another row', async (platform) => {
        nativeBoundary.platformOs = platform;
        const screen = await renderSessionsList();
        const first = expectPresent(findSessionItem(screen, 'sess_a'), 'expected sess_a session row');

        await act(async () => {
            first.props.onNativeContextMenuOpenChange(true);
        });

        const opened = expectPresent(findSessionItem(screen, 'sess_a'), 'expected sess_a session row after open');
        expect(opened.props.nativeContextMenuOpen).toBe(true);

        const second = expectPresent(findSessionItem(screen, 'sess_b'), 'expected sess_b session row');
        await act(async () => {
            second.props.onNativeContextMenuOpenChange(false);
        });

        const stillOpen = expectPresent(findSessionItem(screen, 'sess_a'), 'expected sess_a session row after stale close');
        expect(stillOpen.props.nativeContextMenuOpen).toBe(true);
    });

    it('keeps the native date-ordered carry source free of gestures outside Organize mode', async () => {
        realStorage.getState().applySettingsLocal({ sessionListLayoutV1: 'recent_activity' });
        mockVisibleSessionListViewData = mockVisibleSessionListViewData.map(item => item.type === 'header'
            ? { ...item, headerKind: 'date', groupKey }
            : { ...item, groupKind: 'date', groupKey });

        const screen = await renderSessionsList();

        const first = expectPresent(findSessionItem(screen, 'sess_a'), 'expected sess_a session row');
        expect(first.props.dragEnabled).toBe(true);
        expect(first.props.dragGripGesture).toBeUndefined();
        expect(findRecordedGestureDetectors(screen)).toHaveLength(0);
    });

    it('shares Android context-menu state without drag gestures outside Organize mode', async () => {
        nativeBoundary.platformOs = 'android';

        const screen = await renderSessionsList();

        const first = expectPresent(findSessionItem(screen, 'sess_a'), 'expected sess_a session row');
        expect(first.props.dragGripGesture).toBeUndefined();
        expect(first.props.nativeContextMenuOpen).toBe(false);
        expect(first.props.onNativeContextMenuOpenChange).toEqual(expect.any(Function));
        expect(findRecordedGestureDetectors(screen)).toHaveLength(0);
    });

    it('uses the collection minimum row height as the fallback size estimate', async () => {
        await renderSessionsList();

        expect(virtualizedListState.current?.props?.estimatedItemSize).toBe(HAPPIER_COLLECTION_LIST_METRICS.rowMinHeight);
        expect(typeof virtualizedListState.current?.props?.getItemType).toBe('function');
    });

    it('maintains the native viewport for size changes without anchoring data mutations', async () => {
        await renderSessionsListWithSurfaceOwnership({
            visible: true,
            interactive: true,
            dataActive: true,
        });

        expect(virtualizedListState.current?.props?.maintainVisibleContentPosition).toEqual({ size: true, data: false });
        expect(virtualizedListState.current?.props?.recycleItems).toBe(false);
    });

    it('passes scroll and viewport events to session-list drag autoscroll on native lists', async () => {
        await renderSessionsList();

        const props = virtualizedListState.current?.props;
        expect(typeof props?.onScroll).toBe('function');
        expect(typeof props?.onLayout).toBe('function');
        expect(typeof props?.onContentSizeChange).toBe('function');
        expect(props?.scrollEventThrottle).toBe(16);
    });

    it('restores the retained list offset when the native list becomes visible after a zero-height hide', async () => {
        await renderSessionsList();

        const props = virtualizedListState.current?.props;
        const scrollToOffset = vi.fn();
        (virtualizedListState.current?.refHandle as { scrollToOffset?: unknown } | undefined)!.scrollToOffset = scrollToOffset;

        await act(async () => {
            props?.onLayout?.({ nativeEvent: { layout: { height: 416 } } });
            props?.onScroll?.({
                nativeEvent: {
                    contentOffset: { y: 280 },
                    layoutMeasurement: { height: 416 },
                },
            });
            props?.onLayout?.({ nativeEvent: { layout: { height: 0 } } });
            props?.onScroll?.({
                nativeEvent: {
                    contentOffset: { y: 0 },
                    layoutMeasurement: { height: 0 },
                },
            });
            props?.onLayout?.({ nativeEvent: { layout: { height: 416 } } });
        });

        expect(scrollToOffset).toHaveBeenCalledWith({ offset: 280, animated: false });
    });

    it('starts a remounted list at the reader offset instead of scrolling it after layout', async () => {
        // A Settings round trip remounts the column; its list lays out behind first-composition rows, and a
        // scroll issued before the list's own first layout was lost on web (measured live: 1,412 px to 0).
        const first = await renderSessionsList();
        await act(async () => {
            const props = virtualizedListState.current?.props;
            props?.onLayout?.({ nativeEvent: { layout: { height: 416 } } });
            props?.onScroll?.({ nativeEvent: { contentOffset: { y: 280 }, layoutMeasurement: { height: 416 } } });
        });
        await first.unmount();

        const second = await renderSessionsList();
        expect(virtualizedListState.current?.props?.initialScrollOffset).toBe(280);
        await second.unmount();
    });

    it('keeps native virtualized list prop identities stable across unrelated rerenders', async () => {
        const screen = await renderSessionsList();
        const initialProps = virtualizedListState.current?.props;
        expect(initialProps).toBeTruthy();
        const initialKeyExtractor = initialProps?.keyExtractor;
        const initialRenderItem = initialProps?.renderItem;
        const initialContentContainerStyle = initialProps?.contentContainerStyle;
        const initialFooterComponent = initialProps?.ListFooterComponent;

        await screen.update(<SessionsList />);

        const updatedProps = virtualizedListState.current?.props;
        expect(updatedProps?.keyExtractor).toBe(initialKeyExtractor);
        expect(updatedProps?.renderItem).toBe(initialRenderItem);
        expect(updatedProps?.contentContainerStyle).toBe(initialContentContainerStyle);
        expect(updatedProps?.ListFooterComponent).toBe(initialFooterComponent);
    });

    it('does not render a different Session for a retired virtualized row key after membership changes', async () => {
        const sessionC = createSessionListRenderableSessionFixture({ ...sessionB, id: 'sess_c' });
        mockVisibleSessionListViewData = [...mockVisibleSessionListViewData, {
            type: 'session', session: sessionC, groupKey: defaultProjectGroupKey,
            groupKind: 'project', serverId: 'srv_server_a', serverName: 'Server A',
        }];
        const screen = await renderSessionsList();
        const initialProps = expectPresent(virtualizedListState.current?.props, 'expected the mounted list');
        const retiredId = buildSessionListIndexNodeId({ type: 'session', serverId: 'srv_server_a', sessionId: sessionA.id });
        const index = initialProps.data.findIndex((node: { id: string }) => node.id === retiredId);
        expect(index).toBeGreaterThanOrEqual(0);
        const retiredNode = initialProps.data[index];
        expect(initialProps.renderItem({ item: retiredNode, index })).not.toBeNull();

        mockVisibleSessionListViewData = mockVisibleSessionListViewData.filter(item =>
            item.type !== 'session' || item.session.id !== sessionA.id);
        await screen.update(<SessionsList />);

        const currentProps = expectPresent(virtualizedListState.current?.props, 'expected the updated list');
        expect(currentProps.data.some((node: { id: string }) => node.id === retiredId)).toBe(false);
        expect(currentProps.data[index]).toMatchObject({
            kind: 'session',
            id: buildSessionListIndexNodeId({ type: 'session', serverId: 'srv_server_a', sessionId: sessionB.id }),
        });
        expect(findSessionItem(screen, sessionB.id)).not.toBeNull();
        // The list runtime can finish rendering an old cell after the new keyed membership commits.
        // Its former index now belongs to another row; only the retired key identifies this cell.
        expect(currentProps.renderItem({ item: retiredNode, index })).toBeNull();
    });

    it('keeps native row extra data stable when an equivalent session-list refresh only replaces data objects', async () => {
        nativeBoundary.platformOs = 'android';

        const screen = await renderSessionsList();
        const initialProps = virtualizedListState.current?.props;
        expect(initialProps).toBeTruthy();
        const initialExtraData = initialProps?.extraData;

        mockVisibleSessionListViewData = mockVisibleSessionListViewData.map((item) => (
            item.type === 'session'
                ? { ...item, session: { ...item.session } }
                : { ...item }
        ));
        await screen.update(<SessionsList />);

        const nextExtraData = virtualizedListState.current?.props?.extraData;
        const changedKeys = Object.keys(initialExtraData ?? {}).filter((key) =>
            !Object.is(initialExtraData[key], nextExtraData?.[key]));
        expect(nextExtraData, `Changed row inputs: ${changedKeys.join(', ')}`).toBe(initialExtraData);
    });

    it('keeps mounted cells when a Session joins the list: each row reads its own reachable display', async () => {
        // A joining Session adds an entry to the list-wide reachable-display and Project lookups. Mounted
        // cells redraw whenever extraData changes, so those lookups must not ride on it.
        const screen = await renderSessionsList();
        const index = buildSessionListIndexFromViewData(mockVisibleSessionListViewData) ?? [];
        const paneState = {
            summary: { sessionsReady: true, sessionCount: 2 },
            visibleSessionListIndex: index,
            hasHiddenInactiveSessions: false,
            folderFeatureEnabledServerIds: [], showLoading: false, showEmptyState: false,
        } satisfies import('@/hooks/session/useVisibleSessionListPaneState').VisibleSessionListPaneState;
        await screen.update(<NativeSessionsListView paneState={paneState} />);
        await flushHookEffects();
        const before = virtualizedListState.current?.props?.extraData;
        expect(before).toBeTruthy();
        const joined = createSessionListRenderableSessionFixture({ ...sessionB, id: 'joined-session' });
        await act(async () => { realStorage.getState().applyServerScopedSessionListRows('srv_server_a', [joined],
            { source: 'ordinary', mode: 'append' }); });
        const joinedItems = buildSessionListIndexFromViewData([
            { type: 'session', session: joined, groupKey: defaultProjectGroupKey, groupKind: 'project', serverId: 'srv_server_a' },
        ]) ?? [];
        await screen.update(<NativeSessionsListView paneState={{ ...paneState,
            summary: { sessionsReady: true, sessionCount: 3 }, visibleSessionListIndex: [...index, ...joinedItems] }} />);
        await flushHookEffects();

        expect(findSessionItem(screen, joined.id)).toBeTruthy();
        const after = virtualizedListState.current?.props?.extraData;
        const changedKeys = Object.keys(before ?? {}).filter((key) => !Object.is(before[key], after?.[key]));
        expect(after, `Changed row inputs: ${changedKeys.join(', ')}`).toBe(before);
    });

    it('invalidates mounted native rows when a row presentation setting changes', async () => {
        const screen = await renderSessionsList();
        const initialExtraData = virtualizedListState.current?.props?.extraData;

        await act(async () => { sessionListIdentityDisplay = 'none'; publishPresentationFixture(); });
        nativeBoundary.pathname = '/sessions';
        await screen.update(<SessionsList />);

        expect(virtualizedListState.current?.props?.extraData).not.toBe(initialExtraData);
        expect(virtualizedListState.current?.props?.extraData?.sessionListIdentityDisplay).toBe('none');
    });

    it('invalidates mounted native rows when a layout choice changes (status words, preset, identity mode)', async () => {
        // The recycler redraws a mounted cell only when its data or extraData changes, so every
        // input the row context reads must reach extraData or a toggle shows only after reload.
        const screen = await renderSessionsList();
        nativeBoundary.pathname = '/sessions';
        await screen.update(<SessionsList />);
        const changes: ReadonlyArray<readonly [string, () => void]> = [
            ['status words', () => { sessionListStatusWords = true; }],
            ['layout', () => { layoutFixture = 'compact'; }],
            ['identity mode', () => { sessionListIdentityDisplay = 'project'; }],
        ];
        for (const [name, change] of changes) {
            const before = virtualizedListState.current?.props?.extraData;
            await act(async () => { change(); publishPresentationFixture(); });
            await screen.update(<SessionsList />);
            expect(virtualizedListState.current?.props?.extraData, name).not.toBe(before);
        }
    });

    it('emits one bounded semantic status-demand batch and projects native viewability to row subscription inputs', async () => {
        nativeBoundary.platformOs = 'ios';
        const header = expectPresent(
            mockVisibleSessionListViewData.find((item) => item.type === 'header'),
            'expected header item',
        );
        const profiledSessions = Array.from({ length: 145 }, (_, index) => ({
            ...sessionA,
            id: `sess_profiled_${index}`,
            updatedAt: sessionA.updatedAt + index,
            metadata: {
                ...expectPresent(sessionA.metadata, 'expected initialized Session metadata'),
                externalSessionV1: {
                    v: 1,
                    agentId: 'codex',
                    machineId: 'machine-target',
                    remoteSessionId: `remote-${index}`,
                    source: {
                        kind: 'codexHome',
                        home: '/tmp/codex',
                    },
                    linkedAtMs: index + 1,
                },
            },
        } satisfies SessionListRenderableSession));
        mockVisibleSessionListViewData = [
            header,
            ...profiledSessions.map((session) => ({
                type: 'session',
                session,
                groupKey,
                groupKind: 'date',
                serverId: 'srv_server_a',
                serverName: 'Server A',
            })),
        ];
        const serverRows = Object.fromEntries(
            profiledSessions.map((session) => [session.id, session]),
        );
        storageState.sessionListRowsByServerId = {
            srv_server_a: serverRows,
        };

        const {
            registerExternalSessionStatusDemandTransport,
            resetExternalSessionStatusDemandCoordinatorForTests,
        } = await import('@/sync/runtime/orchestration/externalSessions/externalSessionStatusDemandCoordinator');
        resetExternalSessionStatusDemandCoordinatorForTests();
        const emitStatusDemand = vi.fn();
        const statusDemandTransport = registerExternalSessionStatusDemandTransport(
            'srv_server_a',
            emitStatusDemand,
        );
        const screen = await renderSessionsList();
        const { syncPerformanceTelemetry } = await import('@/sync/runtime/syncPerformanceTelemetry');
        syncPerformanceTelemetry.configure({ enabled: true, slowThresholdMs: 0 });
        syncPerformanceTelemetry.reset();
        try {
            // A transport registers with an empty replacement to clear previous
            // demand; mounting a list must not add loaded-row entries to it.
            expect(emitStatusDemand.mock.calls.every(([, payload]) => payload.entries.length === 0)).toBe(true);
            const initialProps = virtualizedListState.current?.props;
            expect(initialProps).toBeTruthy();
            expect(typeof initialProps?.onViewableItemsChanged).toBe('function');
            const initialExtraData = initialProps?.extraData;
            const initialData = initialProps?.data;
            const initialSessionNodes = Array.isArray(initialData)
                ? initialData.filter((node) => String(node.id).includes('sess_profiled_'))
                : [];

            syncPerformanceTelemetry.reset();
            await act(async () => {
                initialProps?.onViewableItemsChanged({
                    changed: [],
                    viewableItems: initialSessionNodes.slice(75, 88).map((item, index) => ({
                        index: 76 + index,
                        isViewable: true,
                        item,
                        key: item.id,
                    })),
                });
                await Promise.resolve();
            });

            const nonemptyDemands = emitStatusDemand.mock.calls
                .map(([, payload]) => payload)
                .filter(payload => payload.entries.length > 0);
            expect(nonemptyDemands).toHaveLength(1);
            const visibleDemand = nonemptyDemands[0] as {
                entries: Array<{ demand: string }>;
            };
            expect(visibleDemand.entries).toHaveLength(13);
            expect(visibleDemand.entries.every((entry) => entry.demand === 'visible')).toBe(true);
            const nextExtraData = virtualizedListState.current?.props?.extraData;
            // Viewability is row-local: scrolling publishes through the stable viewport
            // owner without invalidating every mounted cell through global extraData.
            expect(nextExtraData).toBe(initialExtraData);
            const viewport = expectPresent(
                screen.root.findAll(node => node.props.item?.type === 'session' && node.props.rowViewport)[0]?.props.rowViewport,
                'expected the mounted row viewport owner',
            );
            expect(profiledSessions.filter(session => viewport.isViewable(
                buildSessionListServerScopedRowKey('srv_server_a', session.id),
            )).map(session => session.id)).toEqual(profiledSessions.slice(75, 88).map(session => session.id));
            expect(virtualizedListState.current?.props?.data).toBe(initialData);
            const events = syncPerformanceTelemetry.snapshot().events;
            expect(events.find((event) => event.name === 'ui.sessionsList.viewableRows.changed')?.fields).toEqual(expect.objectContaining({
                changed: 1,
                nextVisibleRows: 13,
                previousKnown: 0,
                previousVisibleRows: 0,
            }));
            expect(events.find((event) => event.name === 'ui.sessionsList.rowStoreSubscriptions')?.fields).toEqual(expect.objectContaining({
                allRenderedRowsSubscribed: 1,
                dataActive: 1,
                priorityRows: 0,
                subscribedRows: 145,
                totalRows: 145,
                visibleRows: 13,
            }));
        } finally {
            statusDemandTransport.dispose();
            resetExternalSessionStatusDemandCoordinatorForTests();
            syncPerformanceTelemetry.configure({ enabled: false });
            syncPerformanceTelemetry.reset();
        }
    });

    it('hydrates only the final native viewport after a fling and drops an unsettled viewport on blur', async () => {
        nativeBoundary.platformOs = 'android';
        for (const row of [sessionA, sessionB]) {
            const record = createPlainSessionCurrentProjectionRecordFixture({
                id: row.id, seq: 2, createdAt: row.createdAt, active: row.active, activeAt: row.activeAt,
                metadata: { ...row.metadata, name: `Refreshed ${row.id}` }, metadataVersion: row.metadataVersion + 1,
            });
            home.answer(homeA, `/v2/sessions/${row.id}?accessProjectionVersion=1`, { body: { session: record } });
        }
        const screen = await renderSessionsList();
        const readBatches = () => home.requests.filter(({ path }) => path === '/v2/sessions/read-batch');
        const beforeSessions = realStorage.getState().sessions;
        const list = expectPresent(virtualizedListState.current?.props, 'expected list props');
        const nodeFor = (sessionId: string) => expectPresent(list.data.find((item: { id: string }) => (
            item.id === buildSessionListIndexNodeId({ type: 'session', serverId: 'srv_server_a', sessionId })
        )), `expected ${sessionId} node`);
        const publish = async (sessionIds: string[]) => act(async () => {
            list.onViewableItemsChanged({
                changed: [], viewableItems: sessionIds.map((id, index) => {
                    const item = nodeFor(id);
                    return { item, key: item.id, index, isViewable: true };
                }),
            });
        });
        vi.useFakeTimers();
        try {
            await act(async () => list.onScrollBeginDrag());
            await publish(['sess_a']);
            await publish(['sess_b']);
            await publish(['sess_a', 'sess_b']);
            expect(hydrateSessionListRowsMock).toHaveBeenCalledTimes(0);
            expect(readBatches()).toHaveLength(0);
            await act(async () => {
                list.onScrollEndDrag();
                list.onMomentumScrollBegin();
                list.onMomentumScrollEnd();
            });
            await act(async () => { await vi.advanceTimersByTimeAsync(1_000); });
            expect(hydrateSessionListRowsMock.mock.calls.map(([addresses]) => addresses.map(({ sessionId }) => sessionId)))
                .toEqual([['sess_a', 'sess_b']]);
            expect(hydrateSessionListRowsMock.mock.calls[0]?.[1]).toEqual({ contentDemand: 'list-display' });
            await act(async () => { await hydrateSessionListRowsMock.mock.results[0]?.value; });
            expect(readBatches()).toHaveLength(1);
            expect(realStorage.getState().sessions).toBe(beforeSessions);
            expect(realStorage.getState().sessionListRowsByServerId.srv_server_a?.sess_a?.metadata?.name).toBe('Refreshed sess_a');
            expect(realStorage.getState().sessionListRowsByServerId.srv_server_a?.sess_b?.metadata?.name).toBe('Refreshed sess_b');

            await act(async () => list.onScrollBeginDrag());
            await publish(['sess_b']);
            await publish(['sess_a']);
            await screen.update(<SessionsList surfaceOwnership={{ visible: false }} />);
            await act(async () => { await vi.advanceTimersByTimeAsync(1_000); });
            expect(hydrateSessionListRowsMock).toHaveBeenCalledTimes(1);
            expect(readBatches()).toHaveLength(1);
        } finally {
            vi.useRealTimers();
            await screen.unmount();
        }
    });

    it('demands hydration only for actual visible rows and retires demand on blur and unmount', async () => {
        const { getVisibleSessionListSurfaces, getVisibleSessionSurfaces } = await import('@/sync/domains/session/sessionSurfaceVisibility');
        const screen = await renderSessionsList();
        expect(hydrateSessionListRowsMock).not.toHaveBeenCalled();
        expect(getVisibleSessionListSurfaces()).toEqual([]);
        const listProps = expectPresent(virtualizedListState.current?.props, 'expected list props');
        const node = expectPresent(listProps.data.find((item: { id: string }) => item.id === buildSessionListIndexNodeId({
            type: 'session', serverId: 'srv_server_a', sessionId: 'sess_a',
        })), 'expected Session node');
        const secondNode = expectPresent(listProps.data.find((item: { id: string }) => item.id === buildSessionListIndexNodeId({
            type: 'session', serverId: 'srv_server_a', sessionId: 'sess_b',
        })), 'expected second Session node');
        const publish = async (nodes = [node]) => {
            await act(async () => listProps.onViewableItemsChanged({
                changed: [], viewableItems: nodes.map((item, index) => ({ item, key: item.id, index, isViewable: true })),
            }));
        };
        await publish();
        const rowDemand = { contentDemand: 'list-display' };
        const addresses = [{ serverId: 'srv_server_a', sessionId: 'sess_a' }];
        expect(getVisibleSessionListSurfaces()).toEqual(addresses);
        expect(getVisibleSessionSurfaces()).toEqual([]);
        expect(hydrateSessionListRowsMock.mock.calls).toEqual([[addresses, rowDemand]]);
        await publish();
        expect(hydrateSessionListRowsMock.mock.calls).toEqual([[addresses, rowDemand]]);
        const secondAddress = { serverId: 'srv_server_a', sessionId: 'sess_b' };
        await publish([node, secondNode]);
        expect(getVisibleSessionListSurfaces()).toEqual([...addresses, secondAddress]);
        expect(hydrateSessionListRowsMock.mock.calls).toEqual([[addresses, rowDemand], [[secondAddress], rowDemand]]);
        await publish([secondNode]);
        expect(getVisibleSessionListSurfaces()).toEqual([secondAddress]);
        expect(hydrateSessionListRowsMock.mock.calls).toEqual([[addresses, rowDemand], [[secondAddress], rowDemand]]);
        await screen.update(<SessionsList surfaceOwnership={{ visible: true, interactive: false, dataActive: false }} />);
        expect(getVisibleSessionListSurfaces()).toEqual([]);
        await publish();
        expect(getVisibleSessionListSurfaces()).toEqual([]);
        expect(hydrateSessionListRowsMock.mock.calls).toEqual([[addresses, rowDemand], [[secondAddress], rowDemand]]);
        await screen.update(<SessionsList surfaceOwnership={{ visible: true, interactive: true, dataActive: true }} />);
        expect(getVisibleSessionListSurfaces()).toEqual([secondAddress]);
        expect(hydrateSessionListRowsMock.mock.calls).toEqual([[addresses, rowDemand], [[secondAddress], rowDemand], [[secondAddress], rowDemand]]);
        await screen.unmount();
        expect(getVisibleSessionListSurfaces()).toEqual([]);
    });

    it('keeps the list pane out of a redraw when a scroll step only changes which rows are viewable', async () => {
        // The viewport is row-local: rows and the demand leaf read it, the pane that owns the list does not.
        nativeBoundary.platformOs = 'ios';
        await renderSessionsList();
        const listProps = expectPresent(virtualizedListState.current?.props, 'expected list props');
        const nodeFor = (sessionId: string) => expectPresent(listProps.data.find((item: { id: string }) => (
            item.id === buildSessionListIndexNodeId({ type: 'session', serverId: 'srv_server_a', sessionId })
        )), `expected ${sessionId} node`);
        const commitsBefore = virtualizedListCommits.count;
        for (const visible of [['sess_a'], ['sess_b'], ['sess_a', 'sess_b']]) {
            await act(async () => listProps.onViewableItemsChanged({
                changed: [],
                viewableItems: visible.map((id, index) => ({ item: nodeFor(id), key: nodeFor(id).id, index, isViewable: true })),
            }));
        }
        expect(virtualizedListCommits.count - commitsBefore).toBe(0);
        const { getVisibleSessionListSurfaces } = await import('@/sync/domains/session/sessionSurfaceVisibility');
        expect(getVisibleSessionListSurfaces()).toEqual([
            { serverId: 'srv_server_a', sessionId: 'sess_a' },
            { serverId: 'srv_server_a', sessionId: 'sess_b' },
        ]);
    });

    it('keeps native virtualized node data stable when an equivalent session-list refresh only replaces data objects', async () => {
        nativeBoundary.platformOs = 'android';

        const screen = await renderSessionsList();
        const initialProps = virtualizedListState.current?.props;
        expect(initialProps).toBeTruthy();
        const initialData = initialProps?.data;
        const initialFirstNode = Array.isArray(initialData) ? initialData[0] : null;

        mockVisibleSessionListViewData = mockVisibleSessionListViewData.map((item) => (
            item.type === 'session'
                ? { ...item, session: { ...item.session } }
                : { ...item }
        ));
        await screen.update(<SessionsList />);

        const updatedData = virtualizedListState.current?.props?.data;
        expect(updatedData, changedVirtualizedNodes(initialData, updatedData)).toBe(initialData);
        expect(Array.isArray(updatedData) ? updatedData[0] : null).toBe(initialFirstNode);
    });

    it('keeps native virtualized node data stable when one row renderable updates', async () => {
        nativeBoundary.platformOs = 'ios';

        const screen = await renderSessionsList();
        const initialProps = virtualizedListState.current?.props;
        expect(initialProps).toBeTruthy();
        const initialData = initialProps?.data;
        const initialExtraData = initialProps?.extraData;

        storageState.sessionListRowsByServerId = {
            ...storageState.sessionListRowsByServerId,
            srv_server_a: {
                ...storageState.sessionListRowsByServerId.srv_server_a,
                sess_a: {
                    ...sessionA,
                    active: true,
                    activeAt: 100,
                    thinking: true,
                    thinkingAt: 100,
                    presence: 'online',
                },
            },
        };
        const { storage: realStorage } = await import('@/sync/domains/state/storageStore');
        await act(async () => {
            realStorage.setState({ sessionListRowsByServerId: storageState.sessionListRowsByServerId });
        });
        await screen.update(<SessionsList />);

        expect(virtualizedListState.current?.props?.data).toBe(initialData);
        const updatedExtraData = virtualizedListState.current?.props?.extraData;
        const changedInputs = Object.keys(initialExtraData ?? {}).filter((key) =>
            !Object.is(initialExtraData[key], updatedExtraData?.[key]));
        const changedAudienceInputs = Object.keys(initialExtraData?.audience ?? {}).filter((key) =>
            !Object.is(initialExtraData.audience[key], updatedExtraData?.audience?.[key]));
        expect(updatedExtraData, `changed row inputs: ${changedInputs.join(', ')}; audience: ${changedAudienceInputs.join(', ')}`).toBe(initialExtraData);
    });

    it('keeps row move action props stable when an equivalent session-list refresh only replaces data objects', async () => {
        nativeBoundary.platformOs = 'android';
        const { primeServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
        primeServerFeaturesSnapshot({
            serverId: 'srv_server_a',
            snapshot: { status: 'ready', features: createRootLayoutFeaturesResponse({
                features: { sessions: { enabled: true, folders: { enabled: true } } },
            }) },
        });
        mockVisibleSessionListViewData = mockVisibleSessionListViewData.map((item) => (
            item.type === 'session'
                ? {
                    ...item,
                    workspace: {
                        t: 'workspaceScope',
                        serverId: 'srv_server_a',
                        machineId: 'machine-target',
                        rootPath: '/Volumes/target/repo',
                    },
                }
                : item
        ));

        const screen = await renderSessionsList();
        const first = expectPresent(findSessionItem(screen, 'sess_a'), 'expected sess_a session row');
        expect(typeof first.props.onMoveToFolder).toBe('function');
        expect(typeof first.props.onMoveToWorkspaceRoot).toBe('function');
        expect(typeof first.props.onMoveUp).toBe('function');
        expect(typeof first.props.onMoveDown).toBe('function');
        const initialMoveToFolder = first.props.onMoveToFolder;
        const initialMoveToWorkspaceRoot = first.props.onMoveToWorkspaceRoot;
        const initialMoveUp = first.props.onMoveUp;
        const initialMoveDown = first.props.onMoveDown;

        mockVisibleSessionListViewData = mockVisibleSessionListViewData.map((item) => (
            item.type === 'session'
                ? { ...item, session: { ...item.session } }
                : { ...item }
        ));
        await screen.update(<SessionsList />);

        const updated = expectPresent(findSessionItem(screen, 'sess_a'), 'expected sess_a session row after refresh');
        expect(updated.props.onMoveToFolder).toBe(initialMoveToFolder);
        expect(updated.props.onMoveToWorkspaceRoot).toBe(initialMoveToWorkspaceRoot);
        expect(updated.props.onMoveUp).toBe(initialMoveUp);
        expect(updated.props.onMoveDown).toBe(initialMoveDown);
    });

    it('classifies native virtualized-list items by row kind', async () => {
        layoutFixture = 'detailed';
        mockVisibleSessionListViewData = [
            {
                type: 'header',
                title: 'Active',
                headerKind: 'active',
                groupKey: 'server:srv_server_a:active',
                serverId: 'srv_server_a',
                serverName: 'Server A',
            },
            {
                type: 'header',
                title: '/repo',
                headerKind: 'project',
                groupKey: 'server:srv_server_a:active:project:abc',
                serverId: 'srv_server_a',
                serverName: 'Server A',
            },
            {
                type: 'session',
                session: sessionA,
                groupKey: 'server:srv_server_a:active:project:abc',
                groupKind: 'project',
                serverId: 'srv_server_a',
                serverName: 'Server A',
            },
        ];

        await renderSessionsList();

        const getItemType = virtualizedListState.current?.props?.getItemType;
        const data = virtualizedListState.current?.props?.data as any[] | null | undefined;
        expect(getItemType?.(data?.[0], 0)).toBe('supporting_sections');
        expect(getItemType?.(data?.[1], 1)).toBe('header:active');
        expect(getItemType?.(data?.[2], 2)).toBe('header:project');
        // Detailed adds layout lanes on top of the same compact base anatomy.
        expect(getItemType?.(data?.[3], 3)).toBe('session:minimal:body');
    });

    it('passes path secondary-line mode for date-grouped rows', async () => {
        mockVisibleSessionListViewData = [
            {
                type: 'header',
                title: 'Today',
                headerKind: 'date',
                groupKey,
                serverId: 'srv_server_a',
                serverName: 'Server A',
            },
            {
                type: 'session',
                session: sessionA,
                groupKey,
                groupKind: 'date',
                serverId: 'srv_server_a',
                serverName: 'Server A',
            },
            {
                type: 'session',
                session: sessionB,
                groupKey,
                groupKind: 'date',
                serverId: 'srv_server_a',
                serverName: 'Server A',
            },
        ];

        const screen = await renderSessionsList();
        expect(findSessionItem(screen, 'sess_a')?.props.rowViewModel.secondaryLineMode).toBe('path');
        expect(findSessionItem(screen, 'sess_b')?.props.rowViewModel.secondaryLineMode).toBe('path');
    });

    it('passes status secondary-line mode for project-grouped rows', async () => {
        mockVisibleSessionListViewData = [
            {
                type: 'header',
                title: 'Active',
                headerKind: 'active',
                serverId: 'srv_server_a',
                serverName: 'Server A',
            },
            {
                type: 'header',
                title: '/repo',
                headerKind: 'project',
                groupKey: 'server:srv_server_a:active:project:abc',
                workspaceKey: 'wl_abc',
                serverId: 'srv_server_a',
                serverName: 'Server A',
            },
            {
                type: 'session',
                session: sessionA,
                groupKey: 'server:srv_server_a:active:project:abc',
                groupKind: 'project',
                variant: 'no-path',
                serverId: 'srv_server_a',
                serverName: 'Server A',
            },
        ];

        const screen = await renderSessionsList();
        expect(screen.findAllByType(SessionItem).filter(item => item.props.session?.id === 'sess_a')).toHaveLength(1);
        expect(findSessionItem(screen, 'sess_a')?.props.rowViewModel.secondaryLineMode).toBe('status');
    });

    it('holds one scoped census for each foreign Project Home shown in My work', async () => {
        const { createPlainProjectAccountRowListFixture } = await import('@/dev/testkit/fixtures/projectAccountRows');
        const { TokenStorage } = await import('@/auth/storage/tokenStorage');
        const { setActiveServerId } = await import('@/sync/domains/server/serverProfiles');
        const { switchConnectionToActiveServer } = await import('@/sync/runtime/orchestration/connectionManager');
        const { createDeferred } = await import('@/dev/testkit/hooks/createDeferred');
        const pendingB = createDeferred<void>();
        const serverA = 'srv_server_a';
        const serverB = 'srv_server_b';
        const scopeA = { serverId: serverA, accountId: 'account-a' };
        const scopeB = { serverId: serverB, accountId: 'account-b' };
        const makeRef = (serverId: string, label: string, folder: string) => ({
            id: 'same-project', serverId, machineId: 'same-machine', rootPath: '/repo/' + folder,
            label, createdAtMs: 1, lastOpenedAtMs: null,
        });
        const amber = makeRef(serverA, 'Amber Project', 'amber');
        const cobalt = makeRef(serverB, 'Cobalt Project', 'cobalt');
        const reads = () => home.requestsFor(projectRowsListPath).map(request => request.serverUrl);
        const homeAUrl = 'https://server-a.example.test';
        const homeBUrl = 'https://server-b.example.test';
        home.answer(serverA, 'POST ' + projectRowsListPath, { body: createPlainProjectAccountRowListFixture({ workspaceRefs: [amber] }) });
        home.answer(serverB, 'POST ' + projectRowsListPath, {
            body: createPlainProjectAccountRowListFixture({ workspaceRefs: [cobalt] }),
            respondAfter: pendingB.promise,
        });
        realStorage.setState({ profileScope: scopeA });
        applyProjectAccountRowsFixture(realStorage, { workspaceRefs: [amber] });
        const bothHeaders = [amber, cobalt].map(ref => {
            const project = projectWorkspaceRefV1(ref);
            return {
                type: 'header' as const, headerKind: 'project' as const, title: ref.rootPath.split('/').at(-1)!,
                groupKey: projectGroupIdentityKey(project), projectKey: project,
                workspaceScopeHint: { serverId: ref.serverId, machineId: ref.machineId, rootPath: ref.rootPath },
                serverId: ref.serverId,
            };
        });
        mockVisibleSessionListViewData = bothHeaders;
        mockAllowedServerIds = [serverA, serverB];
        await publishHomeSelectionFixture();
        const hidden = { ownerKey: 'pane', visible: false, dataActive: false, interactive: false } as const;
        const screen = await renderSessionsList({ surfaceOwnership: hidden });
        const titles = () => screen.findAllByType(ProjectGroupHeader).map(row => row.props.displayTitle).sort();
        try {
            expect(reads()).toEqual([]);
            mockVisibleSessionListViewData = bothHeaders.slice(0, 1);
            mockAllowedServerIds = [serverA];
            await publishHomeSelectionFixture();
            await screen.update(<SessionsList />);
            await waitForHomeGovernance(() => expect(titles()).toEqual(['Amber Project']));
            expect(reads()).toEqual([]);

            await act(async () => {
                mockAllowedServerIds = [serverA, serverB];
                mockVisibleSessionListViewData = bothHeaders;
                await publishHomeSelectionFixture();
            });
            await screen.update(<SessionsList />);
            await waitForHomeGovernance(() => expect(reads()).toEqual([homeBUrl]));
            expect(titles()).toEqual(['Amber Project', 'cobalt']);
            await act(async () => { pendingB.resolve(); });
            await waitForHomeGovernance(() => expect(titles()).toEqual(['Amber Project', 'Cobalt Project']));

            await act(async () => {
                virtualizedListState.current?.props?.onViewableItemsChanged?.({ changed: [], viewableItems: [] });
                mockAllowedServerIds = [serverA];
                mockVisibleSessionListViewData = bothHeaders.slice(0, 1);
                await publishHomeSelectionFixture();
            });
            await screen.update(<SessionsList />);
            await waitForHomeGovernance(() => expect(titles()).toEqual(['Amber Project']));
            await act(async () => {
                mockAllowedServerIds = [serverA, serverB];
                mockVisibleSessionListViewData = bothHeaders;
                await publishHomeSelectionFixture();
            });
            await screen.update(<SessionsList />);
            await waitForHomeGovernance(() => expect(titles()).toEqual(['Amber Project', 'Cobalt Project']));
            expect(reads()).toEqual([homeBUrl]);

            await act(async () => {
                await setActiveServerId(serverB, { scope: 'device' });
                await switchConnectionToActiveServer();
                await publishHomeSelectionFixture();
            });
            await waitForHomeGovernance(() => expect(realStorage.getState().profileScope).toEqual(scopeB));
            await waitForHomeGovernance(() => expect(titles()).toEqual(['Amber Project', 'Cobalt Project']));
            // The product's normal active-Home Sync can read B after switching.
            await waitForHomeGovernance(() => expect(reads().filter(url => url === homeAUrl)).toEqual([homeAUrl]));
            const readsBeforeSignOut = reads();

            await act(async () => {
                expect(await TokenStorage.removeCredentialsForServerUrl(homeAUrl, { serverId: serverA })).toBe(true);
            });
            await waitForHomeGovernance(() => expect(titles()).not.toContain('Amber Project'));
            expect(titles()).toContain('Cobalt Project');
            expect(reads().filter(url => url === homeAUrl)).toEqual(readsBeforeSignOut.filter(url => url === homeAUrl));
        } finally {
            pendingB.resolve();
            await screen.unmount();
        }
    });

    it('shows an Open project action for project headers with a resolvable WorkspaceRef', async () => {
        realStorage.setState({ profileScope: { serverId: 'srv_server_a', accountId: 'account-a' } });
        const ref = {
                id: 'wr_1',
                serverId: 'srv_server_a',
                machineId: 'machine_1',
                rootPath: '/repo',
                label: 'Repo',
                createdAtMs: 1,
                lastOpenedAtMs: null,
            };
        applyProjectAccountRowsFixture(realStorage, { workspaceRefs: [ref] });
        const project = projectWorkspaceRefV1(ref);
        mockVisibleSessionListViewData = [
            {
                type: 'header',
                title: 'Repo',
                headerKind: 'project',
                groupKey: projectGroupIdentityKey(project),
                projectKey: project,
                workspaceScopeHint: { serverId: 'srv_server_a', machineId: 'machine_1', rootPath: '/repo' },
                serverId: 'srv_server_a',
                serverName: 'Server A',
            },
        ];

        const screen = await renderSessionsList();
        const items = findProjectHeaderMenuItems(screen);
        expect(items.some((item) => item?.id === 'openProject')).toBe(true);
        await act(async () => {
            applyProjectAccountRowsFixture(realStorage, { workspaceRefs: [], revisionsByPhysicalKey: {
                [buildProjectAccountRowPhysicalKeyV1({ kind: 'workspace-ref', serverId: 'srv_server_a', id: 'wr_1' })]: 1,
            } });
        });
        expect(findProjectHeaderMenuItems(screen).some((item) => item.id === 'openProject')).toBe(false);
    });

    it('does not expose project rename actions without a workspace scope hint', async () => {
        mockVisibleSessionListViewData = [
            {
                type: 'header',
                title: '/repo',
                headerKind: 'project',
                groupKey: 'server:srv_server_a:active:project:abc',
                workspaceKey: 'wl_abc',
                serverId: 'srv_server_a',
                serverName: 'Server A',
            },
        ];

        const screen = await renderSessionsList();
        expect(findProjectHeaderMenuItems(screen).some(item => item.id === 'rename')).toBe(false);
    });

    it('wires pin toggling through session organization', async () => {
        const screen = await renderSessionsList();
        const first = expectPresent(findSessionItem(screen, 'sess_a'), 'expected first session item');
        expect(typeof first.props.onTogglePinned).toBe('function');

        await act(async () => {
            first.props.onTogglePinned();
        });
        await flushHookEffects();
        await waitForHomeGovernance(() => expect(organizationRequestsFor('pin')).toHaveLength(1));

        expect(organizationRequestsFor('pin')).toEqual([expect.objectContaining({
            serverId: homeA, serverUrl: 'https://server-a.example.test', input: { sessionIds: ['sess_a'], op: { kind: 'pin', request: { pinned: true } } }, token: connection!.credentials.token,
        })]);
        const { storage } = await import('@/sync/domains/state/storageStore');
        await waitForHomeGovernance(() => {
            expect(storage.getState().sessionOrganizationPinsBySessionKey[buildSessionOrganizationSessionKey('srv_server_a', 'sess_a')]).toEqual({
                sessionId: 'sess_a', sortKey: null, pinnedAt: 1, listPinned: true, railPinned: false,
            });
        });
    });

    it('does not rewrite focused-session MRU from the active list projection', async () => {
        nativeBoundary.pathname = '/session/sess_b';
        sessionMruState.set('order', ['srv_server_a:stale', 'srv_server_a:sess_a']);

        await renderSessionsList();

        expect(readSessionMruOrder()).toEqual(['srv_server_a:stale', 'srv_server_a:sess_a']);
    });

    it('does not record active session changes into the MRU order when the surface is not data-active', async () => {
        nativeBoundary.pathname = '/session/sess_b';
        sessionMruState.set('order', ['srv_server_a:stale', 'srv_server_a:sess_a']);

        await renderSessionsListWithSurfaceOwnership({
            visible: false,
            interactive: false,
            dataActive: false,
        });

        expect(readSessionMruOrder()).toEqual(['srv_server_a:stale', 'srv_server_a:sess_a']);
    });

    it('registers visible session shortcut handlers through the keyboard provider', async () => {
        nativeBoundary.pathname = '/session/sess_a';

        await renderSessionsList();

        expect(keyboardRegistration).not.toBeNull();

        await act(async () => {
            expect(keyboardRegistration?.executeCommand('session.visible.next')).toBe(true);
        });

        expect(routerNavigateSpy).toHaveBeenCalledWith('/session/sess_b?serverId=srv_server_a', expect.any(Object));
    });

    it('traverses mirrored occurrences and ranges from the chosen copy without duplicating bulk targets', async () => {
        nativeBoundary.pathname = '/session/sess_a';
        const [header, rowA, rowB] = mockVisibleSessionListViewData;
        const rowC = { ...rowB, session: createSessionListRenderableSessionFixture({ ...sessionB, id: 'sess_c' }) };
        mockVisibleSessionListViewData = [header, { ...rowA, occurrenceRole: 'needsYou' }, rowB, rowA, rowC];
        const screen = await renderSessionsList();
        await act(async () => {
            expect(keyboardRegistration?.executeCommand('session.visible.next')).toBe(true);
            expect(keyboardRegistration?.executeCommand('session.visible.next')).toBe(true);
            expect(keyboardRegistration?.executeCommand('session.visible.next')).toBe(true);
        });
        expect(routerNavigateSpy.mock.calls.map(([href]) => href)).toEqual(['sess_b', 'sess_a', 'sess_c'].map(id => `/session/${id}?serverId=srv_server_a`));

        const { SessionListSelectionStoreProvider } = await import('./selection/SessionListSelectionContext');
        const { SessionListSelectionActionBarHost } = await import('./selection/SessionListSelectionActionBar');
        const store = screen.root.findByType(SessionListSelectionStoreProvider).props.store;
        const baseA = buildSessionListIndexNodeId({ type: 'session', sessionId: 'sess_a', serverId: 'srv_server_a' });
        const baseB = buildSessionListIndexNodeId({ type: 'session', sessionId: 'sess_b', serverId: 'srv_server_a' });
        const baseC = buildSessionListIndexNodeId({ type: 'session', sessionId: 'sess_c', serverId: 'srv_server_a' });
        await act(async () => { store.setFocusedKey(baseB); });
        await act(async () => { expect(keyboardRegistration?.executeCommand('session.visible.next')).toBe(true); });
        expect(routerNavigateSpy).toHaveBeenLastCalledWith('/session/sess_a?serverId=srv_server_a', expect.any(Object));
        await act(async () => { store.replaceWith(baseA); store.selectRange(baseC); });
        const { buildServerScopedSessionKey } = await import('@/sync/domains/session/navigation/sessionNavigationOrder');
        expect([...store.getSnapshot().selectedKeys]).toEqual([
            buildServerScopedSessionKey('sess_a', 'srv_server_a'),
            buildServerScopedSessionKey('sess_c', 'srv_server_a'),
        ]);
        await act(async () => { store.selectAllVisible(); });
        expect(store.getSnapshot().count).toBe(3);
        expect(screen.root.findByType(SessionListSelectionActionBarHost).props.targetsByKey?.size).toBe(3);
    });

    it('registers MRU session shortcut handlers through the keyboard provider', async () => {
        nativeBoundary.pathname = '/session/sess_a';
        sessionMruState.set('order', ['srv_server_a:sess_a', 'srv_server_a:sess_b']);

        await renderSessionsList();

        expect(keyboardRegistration).not.toBeNull();

        await act(async () => {
            expect(keyboardRegistration?.executeCommand('session.mru.next')).toBe(true);
        });

        expect(routerNavigateSpy).toHaveBeenCalledWith('/session/sess_b?serverId=srv_server_a', expect.any(Object));
    });

    it('does not register session-list shortcut handlers when the surface is non-interactive', async () => {
        nativeBoundary.pathname = '/session/sess_a';
        sessionMruState.set('order', ['srv_server_a:sess_a', 'srv_server_a:sess_b']);

        await renderSessionsListWithSurfaceOwnership({ interactive: false, dataActive: true });

        expect(keyboardRegistration?.executeCommand('session.visible.next')).toBe(false);
        expect(keyboardRegistration?.executeCommand('session.mru.next')).toBe(false);
    });

    it('keeps the last active render data while the surface is visible but inactive', async () => {
        // Seed the same real rows/index as the native host tests, then mount the
        // production pane producer: injected paneState bypasses pane retention.
        const fixtureScreen = await renderSessionsList();
        await fixtureScreen.unmount();
        const { SessionsList: ResolvedSessionsList } = await import('./SessionsList');
        const { storage } = await import('@/sync/domains/state/storageStore');
        const screen = await renderScreen(<ResolvedSessionsList surfaceOwnership={{
            visible: true,
            interactive: true,
            dataActive: true,
        }} />, { wrapper: NativeListProviders });
        const activeData = expectPresent(
            virtualizedListState.current?.props?.data,
            'expected active virtualized-list data',
        );
        await screen.update(
            <ResolvedSessionsList
                surfaceOwnership={{
                    visible: true,
                    interactive: false,
                    dataActive: false,
                }}
            />,
        );
        const refreshedSession = createSessionListRenderableSessionFixture({
            id: 'sess_hidden_refresh', active: true, updatedAt: 20, owner: 'account-a',
        });
        await act(async () => {
            storage.setState((state) => ({
                sessionListRowsByServerId: {
                    ...state.sessionListRowsByServerId,
                    srv_server_a: { ...state.sessionListRowsByServerId.srv_server_a, [refreshedSession.id]: refreshedSession },
                },
                ordinarySessionListMembershipByServerId: {
                    ...state.ordinarySessionListMembershipByServerId,
                    srv_server_a: ['sess_a', 'sess_b', refreshedSession.id],
                },
                sessionListIndexByServerId: {
                    ...state.sessionListIndexByServerId,
                    srv_server_a: [
                        ...(state.sessionListIndexByServerId.srv_server_a ?? []),
                        { type: 'session', sessionId: refreshedSession.id, serverId: 'srv_server_a' },
                    ],
                },
            }));
        });
        const inactiveData = expectPresent(
            virtualizedListState.current?.props?.data,
            'expected inactive visible virtualized-list data',
        );
        expect(inactiveData, changedVirtualizedNodes(activeData, inactiveData)).toBe(activeData);

        await screen.update(
            <ResolvedSessionsList
                surfaceOwnership={{
                    visible: true,
                    interactive: true,
                    dataActive: true,
                }}
            />,
        );
        const reactivatedData = expectPresent(
            virtualizedListState.current?.props?.data,
            'expected reactivated virtualized-list data',
        );
        expect(reactivatedData).not.toBe(activeData);
        const hiddenRefreshNodeId = buildSessionListIndexNodeId({
            type: 'session',
            serverId: 'srv_server_a',
            sessionId: 'sess_hidden_refresh',
        });
        expect(reactivatedData.some((item: any) => item.id === hiddenRefreshNodeId)).toBe(true);
    });

    it('retains native virtualization and node identity when the surface is hidden and shown', async () => {
        const { DISCUSSION_HTTP_PATHS_V1, DiscussionListResponseV1Schema } = await import('@happier-dev/protocol/discussions/api');
        const { ReviewListResponseV1Schema } = await import('@happier-dev/protocol/reviews/reviewListV1');
        home.answer(homeA, `GET ${DISCUSSION_HTTP_PATHS_V1.collection}`, {
            body: DiscussionListResponseV1Schema.parse({ discussions: [], nextCursor: 'older-discussions' }),
        });
        home.answer(homeA, 'POST /v1/reviews/list', {
            body: ReviewListResponseV1Schema.parse({ items: [], cursor: 'older-reviews' }),
        });
        const screen = await renderSessionsListWithSurfaceOwnership({
            visible: true,
            interactive: true,
            dataActive: true,
        });
        await waitForHomeGovernance(() => {
            for (const kind of ['discussions', 'reviews']) {
                const state = screen.findByTestId(`my-work-source:${kind}:srv_server_a`);
                expect(state!.findAll(node => typeof node.type === 'string'
                    && node.props.testID === 'session-list-query-action:load_more')).toHaveLength(1);
            }
        });
        const originalList = screen.root.findByType('LegendList' as any);
        const originalData = originalList.props.data;

        await screen.update(
            <SessionsList
                surfaceOwnership={{
                    visible: false,
                    interactive: false,
                    dataActive: false,
                }}
            />,
        );

        expect(screen.root.findByType('LegendList' as any)).toBe(originalList);
        expect(originalList.props.data, changedVirtualizedNodes(originalData, originalList.props.data)).toBe(originalData);

        await screen.update(<SessionsList surfaceOwnership={{ visible: true, interactive: true, dataActive: true }} />);
        expect(screen.root.findByType('LegendList' as any)).toBe(originalList);
        expect(originalList.props.data, changedVirtualizedNodes(originalData, originalList.props.data)).toBe(originalData);
    });

    it('does not expose load-more work while the surface is not data-active', async () => {
        await renderSessionsListWithSurfaceOwnership({
            visible: false,
            interactive: false,
            dataActive: false,
        });

        expect(virtualizedListState.current?.props?.onEndReached).toBeUndefined();
    });

    it('refreshes sessions from native pull-to-refresh and keeps the indicator active while pending', async () => {
        let resolveRefresh: (() => void) | null = null;
        const refreshPromise = new Promise<undefined>((resolve) => {
            resolveRefresh = () => resolve(undefined);
        });
        pendingSessionPage = refreshPromise;
        await renderSessionsListWithSurfaceOwnership({
            visible: true,
            interactive: true,
            dataActive: true,
        });

        const refreshControl = expectPresent(
            virtualizedListState.current?.props?.refreshControl,
            'expected native refresh control',
        );
        const onRefresh = expectPresent(
            refreshControl.props.onRefresh,
            'expected native refresh handler',
        );

        expect(String(refreshControl.type)).toBe('RefreshControl');
        expect(refreshControl.props.refreshing).toBe(false);

        let refresh: Promise<void> | undefined;
        await act(async () => {
            refresh = onRefresh();
            await Promise.resolve();
        });

        expect(refreshSessionsMock).toHaveBeenCalledTimes(1);
        expect(virtualizedListState.current?.props?.refreshControl?.props?.refreshing).toBe(true);

        await act(async () => {
            resolveRefresh?.();
            await refresh;
        });

        expect(virtualizedListState.current?.props?.refreshControl?.props?.refreshing).toBe(false);
    });

    it('keeps native pull-to-refresh mounted but disabled while the surface is inactive', async () => {
        await renderSessionsListWithSurfaceOwnership({
            visible: true,
            interactive: false,
            dataActive: false,
        });

        expect(virtualizedListState.current?.props?.refreshControl?.props).toMatchObject({
            enabled: false,
            refreshing: false,
        });
        expect(virtualizedListState.current?.props?.refreshControl?.props?.onRefresh).toBeUndefined();
    });

    it('deduplicates native pull-to-refresh while a session refresh is already pending', async () => {
        let resolveRefresh: (() => void) | null = null;
        const refreshPromise = new Promise<undefined>((resolve) => {
            resolveRefresh = () => resolve(undefined);
        });
        pendingSessionPage = refreshPromise;
        await renderSessionsListWithSurfaceOwnership({
            visible: true,
            interactive: true,
            dataActive: true,
        });
        const onRefresh = expectPresent(
            virtualizedListState.current?.props?.refreshControl?.props?.onRefresh,
            'expected active native refresh handler',
        );

        let refresh: Promise<void> | undefined;
        await act(async () => {
            refresh = onRefresh();
            void onRefresh();
            await Promise.resolve();
        });

        expect(refreshSessionsMock).toHaveBeenCalledTimes(1);

        await act(async () => {
            resolveRefresh?.();
            await refresh;
        });
    });

    it('ignores stale native pull-to-refresh callbacks after the surface becomes inactive', async () => {
        const screen = await renderSessionsListWithSurfaceOwnership({
            visible: true,
            interactive: true,
            dataActive: true,
        });
        const staleOnRefresh = expectPresent(
            virtualizedListState.current?.props?.refreshControl?.props?.onRefresh,
            'expected active native refresh handler',
        );

        await screen.update(
            <SessionsList
                surfaceOwnership={{
                    visible: false,
                    interactive: false,
                    dataActive: false,
                }}
            />,
        );
        await act(async () => {
            await staleOnRefresh();
        });

        expect(refreshSessionsMock).not.toHaveBeenCalled();
    });

    it('loads another page only for advancing viewport demand, not mount or repeated end callbacks', async () => {
        await renderSessionsListWithSurfaceOwnership({
            visible: true,
            interactive: true,
            dataActive: true,
        });

        await act(async () => {
            virtualizedListState.current?.props?.onEndReached?.();
            virtualizedListState.current?.props?.onScroll?.({
                nativeEvent: {
                    contentOffset: { y: 0 },
                    contentSize: { height: 120 },
                    layoutMeasurement: { height: 240 },
                },
            });
        });
        expect(fetchMoreSessionsMock).not.toHaveBeenCalled();

        await act(async () => {
            virtualizedListState.current?.props?.onScroll?.({
                nativeEvent: {
                    contentOffset: { y: 720 },
                    contentSize: { height: 1000 },
                    layoutMeasurement: { height: 240 },
                },
            });
        });

        expect(fetchMoreSessionsMock).not.toHaveBeenCalled();
        await act(async () => {
            virtualizedListState.current?.props?.onScrollBeginDrag?.();
            virtualizedListState.current?.props?.onScroll?.({
                nativeEvent: {
                    contentOffset: { y: 720 },
                    contentSize: { height: 1000 },
                    layoutMeasurement: { height: 240 },
                },
            });
        });
        expect(fetchMoreSessionsMock).toHaveBeenCalledTimes(1);
        await act(async () => {
            virtualizedListState.current?.props?.onEndReached?.();
            virtualizedListState.current?.props?.onEndReached?.();
        });
        expect(fetchMoreSessionsMock).toHaveBeenCalledTimes(1);
    });

    it('ignores stale load-more callbacks after the surface becomes inactive', async () => {
        const screen = await renderSessionsListWithSurfaceOwnership({
            visible: true,
            interactive: true,
            dataActive: true,
        });
        const staleOnEndReached = expectPresent(
            virtualizedListState.current?.props?.onEndReached,
            'expected active load-more handler',
        );

        await screen.update(
            <SessionsList
                surfaceOwnership={{
                    visible: false,
                    interactive: false,
                    dataActive: false,
                }}
            />,
        );
        await act(async () => {
            await staleOnEndReached();
        });

        expect(fetchMoreSessionsMock).not.toHaveBeenCalled();
    });

    it('writes session tags through session organization assignments', async () => {
        sessionTagsV1 = { 'srv_server_a:sess_a': ['important'], 'srv_server_a:sess_b': ['urgent'] };
        home.answer(homeA, organizationBatchPath, { body: { results: [{ sessionId: 'sess_a', ok: true,
            result: { sessionId: 'sess_a', tagIds: ['fixture-tag-1', 'fixture-tag-2'] } }] } });

        const screen = await renderSessionsList();
        const first = expectPresent(findSessionItem(screen, 'sess_a'), 'expected first session item');
        expect(typeof first.props.onSetTags).toBe('function');
        await act(async () => {
            first.props.onSetTags(['urgent'], 'add');
        });
        await flushHookEffects();
        await waitForHomeGovernance(() => expect(organizationRequestsFor('tags')).toHaveLength(1));

        expect(organizationRequestsFor('tags')).toEqual([expect.objectContaining({
            serverId: homeA, serverUrl: 'https://server-a.example.test', input: { sessionIds: ['sess_a'], op: { kind: 'tags', request: { addTagIds: ['fixture-tag-2'], removeTagIds: [] } } }, token: connection!.credentials.token,
        })]);
        const { storage } = await import('@/sync/domains/state/storageStore');
        await waitForHomeGovernance(() => expect(storage.getState().sessionOrganizationTagAssignmentsBySessionKey[
            buildSessionOrganizationSessionKey('srv_server_a', 'sess_a')
        ]).toEqual({ sessionId: 'sess_a', tagIds: ['fixture-tag-1', 'fixture-tag-2'] }));
    });

    it('shows pinned server badges only when multiple servers are selected', async () => {
        pinnedSessionKeysV1 = ['srv_server_a:sess_a'];
        sessionTagsV1 = {};
        const screen = await renderSessionsList();
        expect(findSessionItem(screen, 'sess_a')?.props.pinned).toBe(true);
        expect(findSessionItem(screen, 'sess_a')?.props.showServerBadge).toBe(false);

        await screen.unmount();
        mockAllowedServerIds = ['srv_server_a', 'srv_server_b'];
        const updatedScreen = await renderSessionsList();
        expect(findSessionItem(updatedScreen, 'sess_a')?.props.showServerBadge).toBe(true);
    });

    it('uses the reachable machine label and canonical workspace name when row metadata is stale after handoff', async () => {
        // The hydrated owner and project producer have seen the handoff while
        // the compact row still carries its previous Machine and workspace.
        const currentSession = createSessionFixture({ id: sessionA.id, serverId: 'srv_server_a',
            metadataLayoutVersion: 1, metadata: { path: '', host: '' },
            ownerMetadataView: { machineId: 'machine-target', path: '/Volumes/target/repo', host: 'target.local' },
        });
        realStorage.setState({ sessions: { ...realStorage.getState().sessions, [currentSession.id]: currentSession } });
        const { projectManager } = await import('@/sync/runtime/orchestration/projectManager');
        projectManager.addSession(currentSession, { serverId: 'srv_server_a' });
        mockVisibleSessionListViewData = [
            {
                type: 'header',
                title: 'Today',
                headerKind: 'date',
                groupKey,
                serverId: 'srv_server_a',
                serverName: 'Server A',
            },
            {
                type: 'session',
                session: sessionA,
                groupKey,
                groupKind: 'date',
                serverId: 'srv_server_a',
                serverName: 'Server A',
            },
            {
                type: 'session',
                session: sessionB,
                groupKey,
                groupKind: 'date',
                serverId: 'srv_server_a',
                serverName: 'Server A',
            },
        ];

        try {
            const screen = await renderSessionsList();
            const item = expectPresent(
                findSessionItem(screen, 'sess_a'),
                'expected first session item',
            );
            // The context owner presents the workspace separately from Machine identity.
            // Both facts must still come from the handoff target, never stale Session metadata.
            expect(item.props.rowViewModel.subtitleOverride).toBe('repo');
            const row = screen.root.findAll(node => node.props.item?.sessionId === 'sess_a' && node.props.rowViewport
                && 'reachableSessionDisplay' in node.props)[0];
            expect(row?.props.reachableSessionDisplay).toMatchObject({ machineId: 'machine-target', machineLabel: 'Rebound workstation' });
        } finally {
            projectManager.removeSession(currentSession.id);
        }
    });

    it('keeps scheduled work out of My work while Drafts follow the filter scope', async () => {
        const { SessionsListViewWithFilterController } = await import('./SessionsList');
        const { NewSessionDraftsSection } = await import('./NewSessionDraftsSection');
        const { WorkflowTriggerSetV1Schema } = await import('@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1');
        const lifetime = expectPresent(captureActiveServerAccountScopeLifetime(), 'expected an active Account lifetime');
        realStorage.getState().applyWorkflowTriggerSetPage({
            queryKey: workflowTriggerQueryKey({ scope: 'account_all' }),
            sets: [WorkflowTriggerSetV1Schema.parse({ automationId: 'my-work-schedule', revision: 1,
                enabled: true, health: 'available', triggers: [{ id: 'timer', revision: 1, enabled: true,
                    kind: 'schedule', nextRunAt: Date.now() + 60_000, createdAt: 1, updatedAt: 1,
                    triggerDefinitionEnvelope: null,
                    schedule: { kind: 'interval', everyMs: 60_000, scheduleExpr: null, timezone: null } }] })],
            focusedAccountRead: realStorage.getState().beginFocusedAccountTriggerRead(lifetime),
        });
        const screen = await renderSessionsList();
        const readController = (): React.ComponentProps<typeof SessionsListViewWithFilterController>['filterController'] => (
            screen.findByType(SessionsListViewWithFilterController).props.filterController
        );
        expect(screen.findByTestId('scheduled-workflow:my-work-schedule:timer')).toBeNull();
        expect(screen.findAllByType(NewSessionDraftsSection)).toHaveLength(1);
        await act(async () => {
            readController().updateFilters(current => ({ ...current, coordinator: 'coordinator', statuses: { include: ['failed'], exclude: [] } }));
        });
        await flushHookEffects();
        expect(screen.findByTestId('scheduled-workflow:my-work-schedule:timer')).toBeNull();
        expect(screen.findAllByType(NewSessionDraftsSection)).toHaveLength(0);
        await act(async () => {
            readController().resetFilters();
        });
        await flushHookEffects();
        expect(screen.findByTestId('scheduled-workflow:my-work-schedule:timer')).toBeNull();
        expect(screen.findAllByType(NewSessionDraftsSection)).toHaveLength(1);
    });

    it('isolates a mounted group fold when the canonical saved Space selection changes', async () => {
        const { createSessionListViewFilterDefaults } = await import('./search/sessionListViewFilters');
        // The restored Account catalog must be admitted before a saved Space can be selected.
        realStorage.setState({ settingsVersion: 1 });
        const { searchQuery: _searchQuery, ...filter } = createSessionListViewFilterDefaults({ homeServerIds: ['srv_server_a'] });
        collectionSpacesV1 = { v: 1, spaces: ['space-a', 'space-b'].map(id => ({
            id, name: id, entityKind: 'sessionWork', icon: { kind: 'icon', name: 'list' }, filter, includeNeedsYouEverywhere: false,
        } satisfies CollectionSpacesV1['spaces'][number])) };
        const selectSpace = (spaceId: string) => selectCollectionSpace({ serverId: 'srv_server_a', accountId: 'account-a' }, 'sessionWork', spaceId);
        await selectSpace('space-a');
        const fixtureScreen = await renderSessionsList();
        await fixtureScreen.unmount();
        const { SessionsList: ResolvedSessionsList } = await import('./SessionsList');
        const screen = await renderScreen(<ResolvedSessionsList />, { wrapper: NativeListProviders });
        expect(findSessionItem(screen, 'sess_a')).not.toBeNull();
        // Fold through the mounted owner after credential admission rather than
        // guessing its not-yet-bound retention context before mount.
        const rowGroupKey = expectPresent(screen.root.findAll(node => node.props.item?.type === 'session'
            && node.props.item.sessionId === 'sess_a' && node.props.rowViewport)[0]?.props.item.groupKey,
            'expected the mounted Session group');
        const projectHeader = screen.findAllByType(ProjectGroupHeader).find(node => node.props.item.groupKey === rowGroupKey);
        const sectionHeader = screen.findAllByType(CollapsibleSectionHeader).find(node =>
            node.props.testID === `session-list-header:${rowGroupKey}`);
        const onToggle = projectHeader?.props.onToggleCollapse ?? sectionHeader?.props.onPress;
        expect(typeof onToggle).toBe('function');
        await act(async () => { onToggle(); });
        expect(findSessionItem(screen, 'sess_a')).toBeNull();
        await act(async () => { await selectSpace('space-b'); });
        await flushHookEffects();
        expect(findSessionItem(screen, 'sess_a')).not.toBeNull();
        await act(async () => { await selectSpace('space-a'); });
        await flushHookEffects();
        expect(findSessionItem(screen, 'sess_a')).toBeNull();
    });

    it('does not derive reachability details for rows hidden by a collapsed group', async () => {
        const contextKey = buildSessionListCollapseContextKey({
            retentionScopeKey: buildSessionListViewCredentialScopeKey('global', new Map([
                ['srv_server_a', { kind: 'bound' as const, scope: { serverId: 'srv_server_a', accountId: 'account-a' } }],
            ]), ['srv_server_a']),
            corpusStorage: 'active',
            selectedSpaceId: 'my-work',
        }, 'projects');
        replaceCollapsedGroupKeys({ [buildSessionListCollapseKey(contextKey, groupKey)]: true });
        readDisplayMachineTargetSpy.mockClear();
        const collapsedPaneItems: typeof mockVisibleSessionListViewData = [
            {
                type: 'header',
                title: 'Today',
                headerKind: 'date',
                groupKey,
                serverId: 'srv_server_a',
                serverName: 'Server A',
            },
            {
                type: 'session',
                session: sessionA,
                groupKey,
                groupKind: 'date',
                serverId: 'srv_server_a',
                serverName: 'Server A',
            },
            {
                type: 'header',
                title: 'Tomorrow',
                headerKind: 'date',
                groupKey: 'server:srv_server_a:day:2026-02-18',
                serverId: 'srv_server_a',
                serverName: 'Server A',
            },
            {
                type: 'session',
                session: sessionB,
                groupKey: 'server:srv_server_a:day:2026-02-18',
                groupKind: 'date',
                serverId: 'srv_server_a',
                serverName: 'Server A',
            },
        ];

        // This fixture supplies the pane directly. Admit its real credential-bound
        // context before publishing rows, as the canonical pane producer does.
        mockVisibleSessionListViewData = [];
        const screen = await renderSessionsList();
        mockVisibleSessionListViewData = collapsedPaneItems;
        await screen.update(<SessionsList />);
        await flushHookEffects();

        expect(screen.findAllByType(SessionItem).filter(item => item.props.session?.id === 'sess_a')).toHaveLength(0);
        expect(screen.findAllByType(SessionItem).filter(item => item.props.session?.id === 'sess_b')).toHaveLength(1);
        const queriedSessionIds = readDisplayMachineTargetSpy.mock.calls.map(([input]) => input.sessionId);
        expect(queriedSessionIds).not.toContain('sess_a');
        expect(queriedSessionIds).toContain('sess_b');
    });

    it('never says a list is empty because its groups are folded', async () => {
        const contextKey = buildSessionListCollapseContextKey({
            retentionScopeKey: buildSessionListViewCredentialScopeKey('global', new Map([
                ['srv_server_a', { kind: 'bound' as const, scope: { serverId: 'srv_server_a', accountId: 'account-a' } }],
            ]), ['srv_server_a']),
            corpusStorage: 'active',
            selectedSpaceId: 'my-work',
        }, 'projects');
        replaceCollapsedGroupKeys({ [buildSessionListCollapseKey(contextKey, defaultProjectGroupKey)]: true });
        mockQueryPresentation = { kind: 'ready', complete: true };
        try {
            // Control: the same settled query with no rows does say so.
            mockVisibleSessionListViewData = [];
            const screen = await renderSessionsList();
            expect(screen.findHostByTestId('session-list-query-empty-state')).not.toBeNull();

            resetVisibleSessionListViewData();
            await screen.update(<SessionsList />);
            await flushHookEffects();
            expect(screen.findAllByType(SessionItem)).toHaveLength(0);
            expect(screen.findHostByTestId('session-list-query-empty-state')).toBeNull();
        } finally {
            mockQueryPresentation = undefined;
        }
    });

    it('seats the stable chrome and the sole virtualized list inside the non-scroll keyboard-aware frame', async () => {
        const screen = await renderSessionsList();

        const frame = screen.findHostByTestId('sessions-list-keyboard-frame');
        expect(frame).not.toBeNull();

        const hasAncestorWithFrame = (node: { parent: any }): boolean => {
            let current = node.parent;
            while (current !== null && current !== undefined) {
                if (current.props?.testID === 'sessions-list-keyboard-frame') return true;
                current = current.parent;
            }
            return false;
        };

        // The stable search chrome and the virtualized rows both live inside
        // ONE non-scroll keyboard-aware frame, so the keyboard resizes the
        // viewport around them instead of scrolling a nested container.
        const chrome = screen.root.findByProps({ testID: 'session-list-search-chrome' });
        expect(hasAncestorWithFrame(chrome)).toBe(true);
        const row = expectPresent(findSessionItem(screen, 'sess_a'), 'expected rendered first row');
        expect(hasAncestorWithFrame(row)).toBe(true);
    });
});
