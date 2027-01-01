import React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { installSessionShellCommonModuleMocks } from './sessionShellTestHelpers';
import type { SessionListRenderableSession } from '@/sync/domains/session/listing/sessionListRenderable';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('@/components/appShell/search/UniversalSearchRuntimeContext', () => ({
    useUniversalSearchRuntime: () => ({
        open: vi.fn(),
        buildCommands: vi.fn(),
    }),
}));

const legendListState = vi.hoisted(() => ({
    current: null as null | import('@/dev/testkit/mocks/legendList').CapturingLegendListMockState,
}));
const routerPushSpy = vi.fn();
const modalAlertSpy = vi.hoisted(() => vi.fn());
let hideInactiveSessions = false;
let homeA: string;
const organizationBatchPath = '/v2/session-organization/batch';
const organizationRequestsFor = (kind: 'pin' | 'tags') => home.requestsFor(organizationBatchPath)
    .filter(request => (request.input as { op?: { kind?: string } } | undefined)?.op?.kind === kind);
let previousStorageState: ReturnType<typeof import('@/sync/domains/state/storageStore').storage.getState>;

let pinnedSessionKeysV1: string[] = [];

let sessionListGroupOrderV1: Record<string, string[]> = {};

let sessionTagsV1: Record<string, string[]> = {};
let workspaceRefsV1: any[] = [];
const setWorkspaceRefsV1 = vi.fn();
const setSetting = vi.fn();
const mutableSetting: [null, typeof setSetting] = [null, setSetting];
const readMachineTargetForSessionMock = vi.hoisted(() => vi.fn());
const mockMachinesState = vi.hoisted(() => ({ current: [] as any[] }));

const groupKey = 'server:srv_server_a:day:2026-02-17';

const projectGroupKey = 'server:srv_server_a:active:project:proj_a';

installSessionShellCommonModuleMocks({
    reactNative: async () => {
        const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
        return createReactNativeWebMock({
            Platform: { OS: 'web', select: (value: any) => value.web ?? value.default },
            TurboModuleRegistry: { get: () => ({}) },
        });
    },
    router: async () => {
        const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
        return createExpoRouterMock({
            pathname: '',
            router: {
                push: routerPushSpy,
                replace: vi.fn(),
                back: vi.fn(),
                setParams: vi.fn(),
            },
        }).module;
    },
    text: async () => {
        const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
        return createTextModuleMock({ translate: (key) => key });
    },
    modal: async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock({
        spies: { alert: modalAlertSpy },
    }).module,
    storage: async (importOriginal) => {
        const { createStorageModuleMock, createUseSettingMock, createUseSettingMutableMockFromReader } = await import('@/dev/testkit/mocks/storage');
        const { settingsDefaults } = await import('@/sync/domains/settings/settings');
        // Sync signs in and writes to the App's own store, so the list reads that same store. The store's own import
        // graph reaches this module, so the store is looked up when it is used, not while the graph still loads.
        const original = await importOriginal<typeof import('@/sync/domains/state/storage')>();
        const storage = new Proxy((() => undefined) as unknown as typeof original.storage, {
            get: (_target, key) => (...args: unknown[]) => Reflect.get(original.storage, key)(...args),
            apply: (_target, _self, args) => Reflect.apply(original.storage, undefined, args),
        });
        const module = await createStorageModuleMock({
            importOriginal,
            overrides: {
                useWorkspaceRefs: () => workspaceRefsV1,
                useSetting: createUseSettingMock({ fallback: (key) => {
                    if (key === 'sessionTagsEnabled') return true;
                    if (key === 'hideInactiveSessions') return hideInactiveSessions;
                    return settingsDefaults[key];
                } }),
                useHasUnreadMessages: () => false,
                useSession: () => null,
                useProfile: () => React.useMemo(() => ({
                    id: 'profile-1',
                    timestamp: 0,
                    firstName: null,
                    name: null,
                    lastName: null,
                    username: null,
                    avatar: null,
                    linkedProviders: [],
                    connectedServices: [],
                    connectedServicesV2: [],
                    connectedServiceCredentialRevisionsV1: [],
                    connectedAccountsV4: [],
                    connectedAccountGroupsV4: [],
                }), []),
                useAllMachines: () => mockMachinesState.current,
                useSettingMutable: createUseSettingMutableMockFromReader((key) => {
                    return mutableSetting;
                }),
            },
        });
        return { ...module, storage, getStorage: () => original.storage };
    },
});

vi.mock('@legendapp/list/react-native', async () => {
    const { createLegendListModuleMock } = await import('@/dev/testkit/mocks/legendList');
    return createLegendListModuleMock({ renderItems: true }, (state) => { legendListState.current = state; });
});

// Configure shell boundaries before loading testkit consumers that import native modules.
const { createSessionListRenderableSessionFixture } = await import('@/dev/testkit/fixtures/sessionFixtures');
const sessionA = createSessionListRenderableSessionFixture({
    id: 'sess_a',
    seq: 1,
    createdAt: 1,
    updatedAt: 1,
    active: false,
    activeAt: 0,
    metadata: null,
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
} as any;

const sessionLive1 = {
    ...sessionA,
    id: 'sess_live_1',
    active: true,
    presence: 'online',
} as any;

const { installDisconnectedServerSocketBoundary, restoreServerAccountForTest } = await import('@/dev/testkit/harness/serverAccountConnectionHarness');
installDisconnectedServerSocketBoundary();
let connection: Awaited<ReturnType<typeof restoreServerAccountForTest>> | null = null;
const { createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } = await import('@/dev/testkit/harness/homeGovernanceHarness');
const home = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(home);
const { loadSyncSingletonForTests } = await import('@/dev/testkit/harness/syncSingletonLoader');
await loadSyncSingletonForTests();
await (await import('@/sync/ops/sessionDrafts/sessionDraftPersistenceStorage')).prepareSessionDraftPersistenceStorage();
const { createEmptyAccountBootstrapHttpResponse } = await import('@/dev/testkit/fixtures/accountBootstrapHttpBoundary');
/** The Home's organization once a test publishes one; until then the empty Account answers. */
let homeOrganization: object | null = null;
const request: typeof home.request = async (url, init) => (
    (homeOrganization && new URL(String(url)).pathname === '/v2/session-organization' ? Response.json({ snapshot: homeOrganization }) : null)
    ?? createEmptyAccountBootstrapHttpResponse(new URL(String(url)).pathname, init)
    ?? home.request(url, init)
);
const { buildSessionListIndexFromViewData } = await import('@/sync/domains/sessionList/sessionListIndex');
const { applySessionOrganizationLegacyTestSettings, buildSessionOrganizationProjectionFromLegacyTestSettings, buildSessionOrganizationSnapshotFromLegacyTestSettings } = await import('./sessionOrganizationProjectionTestFixture');
const { buildSessionOrganizationListViewStateForServers } = await import('@/sync/domains/session/organization/viewState');
const { buildSessionOrganizationSessionKey } = await import('@/sync/domains/session/organization/keys');
const { findTestInstanceByTypeContainingText, invokeTestInstanceHandler, renderScreen } = await import('@/dev/testkit/render/renderScreen');
const { standardCleanup } = await import('@/dev/testkit/cleanup/standardCleanup');

vi.mock('react-native-gesture-handler', async () => {
    const { createGestureHandlerMock } = await import('@/dev/testkit/mocks/gestureHandler');
    return createGestureHandlerMock();
});

vi.mock('react-native-reanimated', async () => {
    const { createReanimatedModuleMock } = await import('@/dev/testkit/mocks/reanimated');
    return createReanimatedModuleMock();
});

vi.mock('react-native-worklets', () => ({
    scheduleOnRN: (fn: (...args: any[]) => void, ...args: any[]) => fn(...args),
}));

vi.mock('react-native-safe-area-context', async (importOriginal) => {
    const actual = await importOriginal<typeof import('react-native-safe-area-context')>();
    const React = await import('react');
    return {
        ...actual,
        SafeAreaInsetsContext: actual.SafeAreaInsetsContext ?? React.createContext({ top: 0, bottom: 0, left: 0, right: 0 }),
        useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
    };
});

vi.mock('@/components/account/RecoveryKeyReminderBanner', () => ({
    RecoveryKeyReminderBanner: 'RecoveryKeyReminderBanner',
}));


vi.mock('@/utils/sessions/sessionUtils', () => ({
    // The drawn status below never expires.
    readSessionStatusNextRefreshAtMs: () => null,
    getSessionName: () => 'Session',
    // Rows ask whether the title is the untitled fallback; these fixtures are all named.
    isUntitledSessionName: () => false,
    getSessionSubtitle: () => 'Subtitle',
    formatPathRelativeToHome: (path: string) => path,
    getSessionAvatarId: () => 'avatar',
    getSessionStatus: () => ({
        isConnected: true,
        statusText: 'Connected',
        statusColor: '#000',
        statusDotColor: '#0f0',
        isPulsing: false,
    }),
    useSessionStatus: () => ({
        isConnected: true,
        statusText: 'Connected',
        statusColor: '#000',
        statusDotColor: '#0f0',
        isPulsing: false,
    }),
}));

vi.mock('@/components/ui/avatar/Avatar', () => ({
    Avatar: 'Avatar',
}));

vi.mock('@/components/ui/status/StatusDot', () => ({
    StatusDot: 'StatusDot',
}));

vi.mock('@/utils/platform/responsive', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/utils/platform/responsive')>();
    return {
        ...actual,
        useIsTablet: () => false,
        getDeviceType: () => 'phone',
    };
});

vi.mock('@/hooks/ui/useHappyAction', () => ({
    useHappyAction: (_fn: unknown) => [false, vi.fn()],
}));

vi.mock('@/sync/ops', async (importOriginal) => {
    const { createSyncOpsModuleMock } = await import('@/dev/testkit/mocks/syncOps');
    return createSyncOpsModuleMock({
        importOriginal,
        overrides: {
            sessionStopWithServerScope: vi.fn(async (sessionId: string) => ({ success: true, sessionId, stopped: true as const })),
            sessionArchiveWithServerScope: vi.fn(async () => ({ success: true })),
        },
    });
});


vi.mock('@/sync/ops/sessionMachineTarget', async (importOriginal) => ({
    ...await importOriginal<typeof import('@/sync/ops/sessionMachineTarget')>(),
    readMachineTargetForSession: (sessionId: string) => readMachineTargetForSessionMock(sessionId),
    readDisplayMachineTargetForSession: (input: { sessionId?: string | null; metadata?: { machineId?: string | null; path?: string | null } | null }) => {
        const sessionId = typeof input.sessionId === 'string' ? input.sessionId : '';
        const mockedTarget = sessionId ? readMachineTargetForSessionMock(sessionId) : null;
        if (mockedTarget) return mockedTarget;
        const metadata = input.metadata ?? null;
        return metadata?.machineId && metadata?.path
            ? { machineId: metadata.machineId, basePath: metadata.path }
            : null;
    },
}));

vi.mock('@/hooks/session/useNavigateToSession', () => ({
    useNavigateToSession: () => vi.fn(),
}));

let mockAllowedServerIds: string[] = ['srv_server_a'];
vi.mock('@/hooks/server/useEffectiveServerSelection', () => ({
    useEffectiveServerSelection: () => ({
        serverIds: mockAllowedServerIds,
    }),
    useResolvedActiveServerSelection: () => ({
        enabled: true,
        presentation: 'grouped',
        activeServerId: mockAllowedServerIds[0],
        allowedServerIds: mockAllowedServerIds,
    }),
}));

let mockVisibleSessionListViewData: any[] = [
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


vi.mock('@/utils/system/requestReview', () => ({
    requestReview: vi.fn(),
}));

vi.mock('@/sync/domains/server/selection/serverSelectionResolution', () => ({
    resolveActiveServerSelectionFromRawSettings: () =>
        ({
            enabled: true,
            presentation: 'grouped',
            activeServerId: mockAllowedServerIds[0],
            allowedServerIds: mockAllowedServerIds,
        }) as any,
    getEffectiveServerSelectionFromRawSettings: () =>
        ({
            enabled: true,
            presentation: 'grouped',
            activeServerId: mockAllowedServerIds[0],
            allowedServerIds: mockAllowedServerIds,
        }) as any,
}));

vi.mock('./SessionItem', () => ({
    SessionItem: (props: any) => React.createElement('SessionItem', {
        ...props,
        testID: `session-list-session:${String(props.session?.id ?? 'unknown')}`,
    }),
}));

vi.mock('./sessionListRow', () => ({
    SessionListRow: (props: any) => React.createElement('SessionListRow', {
        ...props,
        testID: `session-list-session:${String(props.session?.id ?? 'unknown')}`,
        onSetTags: (tags: readonly string[], mode: import('@/sync/ops/sessionOrganization/setSessionTagLabels').SessionTagLabelMode) =>
            props.onSetTagsSessionKey?.(props.sessionKey, tags, mode),
        onTogglePinned: () => props.onTogglePinnedSessionKey?.(props.sessionKey),
    }),
}));

function resetVisibleSessionListViewData(): void {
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
}

async function renderSessionsList() {
    const { storage } = await import('@/sync/domains/state/storageStore');
    const rowsByServerId: Record<string, Record<string, SessionListRenderableSession>> = {};
    for (const item of mockVisibleSessionListViewData) {
        if (item.type !== 'session') continue;
        (rowsByServerId[item.serverId] ??= {})[item.session.id] = item.session;
    }
    storage.setState({
        sessionListRowsByServerId: rowsByServerId,
        machineDisplayById: Object.fromEntries(mockMachinesState.current.map(machine => [machine.id, machine])),
        ordinarySessionListMembershipByServerId: Object.fromEntries(
            Object.entries(rowsByServerId).map(([serverId, rows]) => [serverId, Object.keys(rows)]),
        ),
    });
    for (const serverId of mockAllowedServerIds) {
        await applySessionOrganizationLegacyTestSettings({
            serverId, pinnedSessionKeysV1, sessionListGroupOrderV1, sessionTagsV1,
        });
    }
    const { SessionsListView } = await import('./SessionsList');
    return renderScreen(<SessionsListView paneState={createPaneState()} />);
}

let paneOrganization: Readonly<{
    key: string;
    projections: Record<string, ReturnType<typeof buildSessionOrganizationProjectionFromLegacyTestSettings>>;
    viewState: ReturnType<typeof buildSessionOrganizationListViewStateForServers>;
}> | null = null;
function createPaneState() {
    // The owner publishes a new organization state only when the organization changed.
    const organizationKey = JSON.stringify([mockAllowedServerIds, pinnedSessionKeysV1, sessionListGroupOrderV1, sessionTagsV1]);
    if (paneOrganization?.key !== organizationKey) {
        const projections = Object.fromEntries(mockAllowedServerIds.map(serverId => [serverId,
            buildSessionOrganizationProjectionFromLegacyTestSettings({ serverId, pinnedSessionKeysV1, sessionListGroupOrderV1, sessionTagsV1 })]));
        paneOrganization = { key: organizationKey, projections, viewState: buildSessionOrganizationListViewStateForServers({
            serverIds: mockAllowedServerIds, projectionsByServerId: projections,
        }) };
    }
    return {
        summary: { sessionsReady: true, sessionCount: mockVisibleSessionListViewData.filter((item) => item.type === 'session').length },
        visibleSessionListIndex: buildSessionListIndexFromViewData(mockVisibleSessionListViewData),
        hasHiddenInactiveSessions: false,
        organizationProjectionsByServerId: paneOrganization.projections,
        organizationListViewState: paneOrganization.viewState,
        folderFeatureEnabledServerIds: [],
        showLoading: false,
        showEmptyState: false,
    } satisfies import('@/hooks/session/useVisibleSessionListPaneState').VisibleSessionListPaneState;
}

function findSessionItem(
    screen: Awaited<ReturnType<typeof renderSessionsList>>,
    sessionId: string,
) {
    return screen.findByTestId(`session-list-session:${sessionId}`);
}

function expectPresent<T>(value: T | null | undefined, label: string): T {
    expect(value, label).toBeTruthy();
    if (value == null) {
        throw new Error(label);
    }
    return value;
}

describe('SessionsList pinning + per-group ordering', () => {
    beforeEach(async () => {
        const { storage } = await import('@/sync/domains/state/storageStore');
        connection = null;
        homeOrganization = null;
        previousStorageState = storage.getState();
        await home.reset();
        homeA = await home.addHome({ name: 'Server A', serverUrl: 'https://server-a.example.test', serverIdentityId: 'srv_server_a', accountId: 'account-a' });
        await home.addHome({ name: 'Server B', serverUrl: 'https://server-b.example.test', serverIdentityId: 'srv_server_b', accountId: 'account-b', active: false });
        home.answer(homeA, organizationBatchPath, { select: input => ({ body: { results: [{ sessionId: 'sess_a', ok: true,
            result: (input as { op: { kind: string } }).op.kind === 'pin'
                ? { pin: { sessionId: 'sess_a', sortKey: null, pinnedAt: 1, listPinned: true, railPinned: false } }
                : { sessionId: 'sess_a', tagIds: ['fixture-tag-2'] } }] } }) });
        connection = await restoreServerAccountForTest({
            serverUrl: 'https://server-a.example.test', serverIdentityId: 'srv_server_a',
            accountId: 'account-a', request,
        });
        await waitForHomeGovernance(() => {
            const state = storage.getState();
            expect(state.settingsScope).toEqual({ serverId: 'srv_server_a', accountId: 'account-a' });
            expect(state.profileScope).toEqual({ serverId: 'srv_server_a', accountId: 'account-a' });
            expect(state.profile.id).toBe('account-a');
            expect(state.isDataReady).toBe(true);
        });
        home.requests.length = 0;
        pinnedSessionKeysV1 = [];
        sessionListGroupOrderV1 = {};
        sessionTagsV1 = {};
        workspaceRefsV1 = [];
        setWorkspaceRefsV1.mockClear();
        modalAlertSpy.mockClear();
        routerPushSpy.mockReset();
        mockAllowedServerIds = ['srv_server_a'];
        legendListState.current?.reset();
        hideInactiveSessions = false;
        readMachineTargetForSessionMock.mockReset();
        mockMachinesState.current = [];
        resetVisibleSessionListViewData();
    });

    afterEach(async () => {
        standardCleanup();
        await connection?.dispose();
        await home.reset();
        const { storage } = await import('@/sync/domains/state/storageStore');
        storage.setState(previousStorageState, true);
    });

    it('leaves Archived to the list title\'s scope menu instead of a footer card', async () => {
        const screen = await renderSessionsList();

        expect(findTestInstanceByTypeContainingText(screen.root, 'Pressable', 'sessionInfo.archivedSessions')).toBeUndefined();
        expect(findTestInstanceByTypeContainingText(screen.root, 'Pressable', 'sessionInfo.inactiveAndArchivedSessions')).toBeUndefined();

        // The scope menu itself is covered by the filter control's DOM test; here the list offers it.
        expect(screen.findByTestId('session-list-space-title')).toBeTruthy();
    });

    it('exposes stable test ids on primary section headers', async () => {
        mockVisibleSessionListViewData = [
            { type: 'header', title: 'Pinned', headerKind: 'pinned', groupKey: 'pinned-v1', serverId: 'srv_server_a', serverName: 'Server A' },
            { type: 'session', session: sessionA, groupKey: 'pinned-v1', groupKind: 'pinned', serverId: 'srv_server_a', serverName: 'Server A' },
            { type: 'header', title: 'Active', headerKind: 'active', serverId: 'srv_server_a', serverName: 'Server A' },
            { type: 'session', session: sessionLive1, groupKey, groupKind: 'date', serverId: 'srv_server_a', serverName: 'Server A' },
        ];

        const screen = await renderSessionsList();

        expect(screen.findByTestId('session-list-header:pinned-v1')).toBeTruthy();
        expect(screen.findByTestId('session-list-header:active')).toBeTruthy();
    });

    it('stops wheel event propagation on web so session list scrolling is not blocked by document scroll-lock listeners', async () => {
        const screen = await renderSessionsList();

        expect(screen.root).toBeTruthy();
        expect(legendListState.current?.props).toBeTruthy();
        expect(typeof legendListState.current?.props?.onWheel).toBe('function');

        const stopPropagation = vi.fn();
        legendListState.current?.props?.onWheel?.({ stopPropagation });
        expect(stopPropagation).toHaveBeenCalledTimes(1);
    });

    it('uses coarser web scroll events for session-list scrolling', async () => {
        await renderSessionsList();

        expect(legendListState.current?.props?.scrollEventThrottle).toBe(32);
    });

    it('uses the canonical virtualized list for large web lists', async () => {
        const header = expectPresent(
            mockVisibleSessionListViewData.find((item) => item.type === 'header'),
            'expected header item',
        );
        mockVisibleSessionListViewData = [
            header,
            ...Array.from({ length: 130 }, (_, index) => ({
                type: 'session',
                session: {
                    ...sessionA,
                    id: `sess_large_${index}`,
                    updatedAt: sessionA.updatedAt + index,
                },
                groupKey,
                groupKind: 'date',
                serverId: 'srv_server_a',
                serverName: 'Server A',
            })),
        ];

        await renderSessionsList();

        expect(legendListState.current?.props).toBeTruthy();
        expect(legendListState.current?.props?.scrollEventThrottle).toBe(32);
    });

    it('passes session tags from organization projection into session items when enabled', async () => {
        sessionTagsV1 = { 'srv_server_a:sess_a': ['important'] };
        const screen = await renderSessionsList();

        const row = expectPresent(
            findSessionItem(screen, 'sess_a'),
            'expected sess_a session row',
        );
        expect(row.props.tags).toEqual(['important']);
        expect(row.props.allKnownTags).toContain('important');
        expect(row.props.tagsEnabled).toBe(true);
    });

    it('reuses the same known-tag array when rerendered with identical tag contents', async () => {
        const { SessionsListView: SessionsListComponent } = await import('./SessionsList');
        sessionTagsV1 = {
            'srv_server_a:sess_a': ['important', 'review'],
            'srv_server_a:sess_b': ['review', 'blocked'],
        };
        const screen = await renderSessionsList();

        const firstRow = expectPresent(
            findSessionItem(screen, 'sess_a'),
            'expected sess_a session row',
        );
        const firstKnownTags = firstRow.props.allKnownTags;

        sessionTagsV1 = {
            'srv_server_a:sess_a': ['important', 'review'],
            'srv_server_a:sess_b': ['review', 'blocked'],
        };

        await applySessionOrganizationLegacyTestSettings({ serverId: 'srv_server_a', sessionTagsV1 });
        await screen.update(<SessionsListComponent paneState={createPaneState()} />);

        const updatedRow = expectPresent(
            findSessionItem(screen, 'sess_a'),
            'expected updated sess_a session row',
        );
        expect(updatedRow.props.allKnownTags).toBe(firstKnownTags);
        expect(updatedRow.props.allKnownTags).toEqual(['blocked', 'important', 'review']);
    });

    it('keeps every mounted row out of a redraw when one Session only moves in its group', async () => {
        // An agent-state update moves its Session to the top of its group. Only that row's own
        // cell may redraw (Legend re-renders every mounted cell when extraData changes identity).
        const { SessionsListView: SessionsListComponent } = await import('./SessionsList');
        const screen = await renderSessionsList();
        const firstExtraData = legendListState.current?.props?.extraData;
        expect(firstExtraData).toBeTruthy();

        const [header, rowA, rowB] = mockVisibleSessionListViewData;
        mockVisibleSessionListViewData = [header, rowB, rowA];
        await screen.update(<SessionsListComponent paneState={createPaneState()} />);

        expect(legendListState.current?.props?.data.map((node: { id: string }) => node.id).join(','))
            .toMatch(/sess_b.*sess_a/);
        expect(legendListState.current?.props?.extraData).toBe(firstExtraData);
    });

    it('keeps every mounted cell out of a redraw when a scroll step changes which rows are viewable', async () => {
        const screen = await renderSessionsList();
        const props = legendListState.current?.props;
        const firstExtraData = props?.extraData;
        const nodes: Array<{ id: string }> = props?.data ?? [];
        const sessionNode = (id: string) => nodes.find((node) => node.id.includes(id));
        expect(sessionNode('sess_a') && sessionNode('sess_b')).toBeTruthy();

        for (const visible of [['sess_a'], ['sess_b'], ['sess_a', 'sess_b']]) {
            await act(async () => {
                legendListState.current?.props?.onViewableItemsChanged?.({
                    viewableItems: visible.map((id) => ({ item: sessionNode(id), isViewable: true })),
                });
            });
        }

        expect(screen).toBeTruthy();
        expect(legendListState.current?.props?.extraData).toBe(firstExtraData);
    });

    it('adds a tag to the existing session organization assignments', async () => {
        sessionTagsV1 = { 'srv_server_a:sess_a': ['important'], 'srv_server_a:sess_b': ['urgent'] };
        home.answer(homeA, organizationBatchPath, { body: { results: [{ sessionId: 'sess_a', ok: true,
            result: { sessionId: 'sess_a', tagIds: ['fixture-tag-1', 'fixture-tag-2'] } }] } });
        homeOrganization = buildSessionOrganizationSnapshotFromLegacyTestSettings({ serverId: 'srv_server_a', sessionTagsV1 });
        const screen = await renderSessionsList();

        const row = expectPresent(
            findSessionItem(screen, 'sess_a'),
            'expected sess_a session row',
        );

        await act(async () => {
            row.props.onSetTags(['urgent'], 'add');
            await Promise.resolve();
        });

        await waitForHomeGovernance(() => expect(organizationRequestsFor('tags')).toEqual([expect.objectContaining({
            serverId: homeA, serverUrl: 'https://server-a.example.test', input: { sessionIds: ['sess_a'], op: { kind: 'tags', request: { addTagIds: ['fixture-tag-2'], removeTagIds: [] } } },
            token: connection!.credentials.token,
        })]));
        const { storage } = await import('@/sync/domains/state/storageStore');
        await waitForHomeGovernance(() => expect(storage.getState().sessionOrganizationTagAssignmentsBySessionKey[buildSessionOrganizationSessionKey('srv_server_a', 'sess_a')]).toEqual({
            sessionId: 'sess_a', tagIds: ['fixture-tag-1', 'fixture-tag-2'],
        }));
    });

    it('removes only the requested tag from the existing session organization assignments', async () => {
        sessionTagsV1 = { 'srv_server_a:sess_a': ['important', 'urgent'] };
        homeOrganization = buildSessionOrganizationSnapshotFromLegacyTestSettings({ serverId: 'srv_server_a', sessionTagsV1 });
        const screen = await renderSessionsList();
        const row = expectPresent(findSessionItem(screen, 'sess_a'), 'expected sess_a session row');

        await act(async () => { row.props.onSetTags(['important'], 'remove'); });
        await waitForHomeGovernance(() => expect(organizationRequestsFor('tags')).toEqual([expect.objectContaining({
            serverId: homeA, serverUrl: 'https://server-a.example.test', input: { sessionIds: ['sess_a'],
                op: { kind: 'tags', request: { addTagIds: [], removeTagIds: ['fixture-tag-1'] } } },
        })]));

        const { storage } = await import('@/sync/domains/state/storageStore');
        await waitForHomeGovernance(() => expect(storage.getState().sessionOrganizationTagAssignmentsBySessionKey[
            buildSessionOrganizationSessionKey('srv_server_a', 'sess_a')
        ]).toEqual({ sessionId: 'sess_a', tagIds: ['fixture-tag-2'] }));
    });

    it('shows pinned server badges only when multiple servers are selected', async () => {
        pinnedSessionKeysV1 = ['srv_server_a:sess_a'];
        sessionTagsV1 = {};
        const screen = await renderSessionsList();

        const pinnedRow = expectPresent(
            findSessionItem(screen, 'sess_a'),
            'expected pinned sess_a row',
        );
        expect(pinnedRow.props.pinned).toBe(true);
        expect(pinnedRow.props.showServerBadge).toBe(false);

        mockAllowedServerIds = ['srv_server_a', 'srv_server_b'];
        const { SessionsListView } = await import('./SessionsList');
        await screen.update(<SessionsListView paneState={createPaneState()} />);

        const pinnedRow2 = expectPresent(
            findSessionItem(screen, 'sess_a'),
            'expected updated pinned sess_a row',
        );
        expect(pinnedRow2.props.showServerBadge).toBe(true);
    });

    it('wires pin toggling through organization pins', async () => {

        const screen = await renderSessionsList();

        const row = expectPresent(
            findSessionItem(screen, 'sess_a'),
            'expected sess_a session row',
        );

        await act(async () => {
            invokeTestInstanceHandler(row, 'onTogglePinned', undefined, 'expected sess_a session row');
            await Promise.resolve();
            await Promise.resolve();
        });

        await waitForHomeGovernance(() => expect(organizationRequestsFor('pin')).toEqual([expect.objectContaining({
            serverId: homeA, serverUrl: 'https://server-a.example.test', input: { sessionIds: ['sess_a'], op: { kind: 'pin', request: { pinned: true } } },
            token: connection!.credentials.token,
        })]));
        const { storage } = await import('@/sync/domains/state/storageStore');
        await waitForHomeGovernance(() => expect(storage.getState().sessionOrganizationPinsBySessionKey[buildSessionOrganizationSessionKey('srv_server_a', 'sess_a')]).toEqual({
            sessionId: 'sess_a', sortKey: null, pinnedAt: 1, listPinned: true, railPinned: false,
        }));
    });

    it('keeps the exact URL-shaped Home identity when pinning a qualified Session row', async () => {
        const serverId = 'https://home.example.test:8443';
        const exactHome = await home.addHome({ name: 'Remote Home', serverUrl: serverId, serverIdentityId: 'srv_home_url', accountId: 'account-url' });
        mockAllowedServerIds = [serverId];
        home.answer(exactHome, organizationBatchPath, { body: { results: [{ sessionId: 'sess_a', ok: true, result: { pin: { sessionId: 'sess_a', sortKey: null, pinnedAt: 2, listPinned: true, railPinned: false } } }] } });
        await connection?.dispose();
        connection = await restoreServerAccountForTest({
            serverUrl: serverId, serverIdentityId: 'srv_home_url', accountId: 'account-url', request,
        });
        // The Home's first Session list answer is in, so it cannot replace the rows this test publishes.
        const { storage: accountStorage } = await import('@/sync/domains/state/storageStore');
        await waitForHomeGovernance(() => {
            expect(accountStorage.getState().profileScope).toEqual({ serverId: 'srv_home_url', accountId: 'account-url' });
            expect(accountStorage.getState().isDataReady).toBe(true);
        });
        // A retained URL-shaped profile alias comes from device persistence, not a published Home identity.
        const { MMKV } = await import('react-native-mmkv');
        const { scopedStorageId, readStorageScopeFromEnv } = await import('@/utils/system/storageScope');
        const profiles = new MMKV({ id: scopedStorageId('server-profiles', readStorageScopeFromEnv()) });
        const storedProfiles: unknown = JSON.parse(profiles.getString('server-state-v1') ?? 'null');
        if (!storedProfiles || typeof storedProfiles !== 'object') throw new Error('Missing stored Home fixture');
        const servers: unknown = Reflect.get(storedProfiles, 'servers');
        if (!servers || typeof servers !== 'object') throw new Error('Missing stored Home profiles');
        const remote: unknown = Reflect.get(servers, exactHome);
        if (!remote || typeof remote !== 'object') throw new Error('Missing remote Home profile');
        const aliases: unknown = Reflect.get(remote, 'legacyServerIds');
        Reflect.set(remote, 'legacyServerIds', [...(Array.isArray(aliases) ? aliases : []), serverId]);
        profiles.set('server-state-v1', JSON.stringify(storedProfiles));
        home.requests.length = 0;
        mockVisibleSessionListViewData = [
            {
                type: 'header',
                title: 'Today',
                headerKind: 'date',
                groupKey,
                serverId,
                serverName: 'Remote Home',
            },
            {
                type: 'session',
                session: sessionA,
                groupKey,
                groupKind: 'date',
                serverId,
                serverName: 'Remote Home',
            },
        ];
        const screen = await renderSessionsList();
        const row = expectPresent(
            findSessionItem(screen, 'sess_a'),
            'expected URL-scoped sess_a row',
        );

        await act(async () => {
            invokeTestInstanceHandler(row, 'onTogglePinned', undefined, 'expected URL-scoped sess_a row');
            await Promise.resolve();
        });

        await waitForHomeGovernance(() => expect(organizationRequestsFor('pin')).toEqual([expect.objectContaining({
            serverId: exactHome, serverUrl: serverId, input: { sessionIds: ['sess_a'], op: { kind: 'pin', request: { pinned: true } } }, token: connection!.credentials.token,
        })]));
        const { storage } = await import('@/sync/domains/state/storageStore');
        await waitForHomeGovernance(() => expect(storage.getState().sessionOrganizationPinsBySessionKey[buildSessionOrganizationSessionKey('srv_home_url', 'sess_a')]).toEqual({
            sessionId: 'sess_a', sortKey: null, pinnedAt: 2, listPinned: true, railPinned: false,
        }));
        expect(storage.getState().sessionOrganizationPinsBySessionKey[buildSessionOrganizationSessionKey('srv_server_a', 'sess_a')]).toBeUndefined();
    });

    it('shows actionable pin errors instead of silently rolling the row back', async () => {
        home.answer(homeA, organizationBatchPath, { body: { results: [{ sessionId: 'sess_a', ok: false, error: 'session-pin-limit-exceeded' }] } });
        const screen = await renderSessionsList();
        const row = expectPresent(findSessionItem(screen, 'sess_a'), 'expected sess_a session row');

        await act(async () => {
            invokeTestInstanceHandler(row, 'onTogglePinned', undefined, 'expected sess_a session row');
            await Promise.resolve();
            await Promise.resolve();
        });

        await waitForHomeGovernance(() => expect(modalAlertSpy).toHaveBeenCalledWith(
            'common.error',
            'sessionInfo.pinLimitExceeded',
        ));
        const { storage } = await import('@/sync/domains/state/storageStore');
        expect(storage.getState().sessionOrganizationPinsBySessionKey[buildSessionOrganizationSessionKey('srv_server_a', 'sess_a')]).toBeUndefined();
    });

    it('surfaces the exact Home scope failure instead of silently dropping the list action', async () => {
        const { TokenStorage } = await import('@/auth/storage/tokenStorage');
        sessionTagsV1 = { 'srv_server_a:sess_a': ['important'], 'srv_server_a:sess_b': ['urgent'] };
        const credentials = vi.spyOn(TokenStorage, 'getCredentialsForServerUrl').mockResolvedValue(null);
        try {
            const screen = await renderSessionsList();
            const row = expectPresent(
                findSessionItem(screen, 'sess_a'),
                'expected sess_a session row',
            );

            await act(async () => {
                row.props.onSetTags(['urgent'], 'add');
                await Promise.resolve();
            });

            expect(organizationRequestsFor('tags')).toEqual([]);
            await waitForHomeGovernance(() => expect(modalAlertSpy).toHaveBeenCalled());
            expect(modalAlertSpy).toHaveBeenCalledWith(
                'common.error',
                expect.stringContaining('srv_server_a'),
            );
        } finally {
            credentials.mockRestore();
        }
    });

    it('does not render project headers and forces path/machine subtitles into rows', async () => {
        const sess1 = {
            ...sessionA,
            id: 'sess_p1',
            active: true,
            presence: 'online',
            metadata: { machineId: 'm1', host: 'Mac 1', path: '/home/u/repoA', homeDir: '/home/u' },
        } as any;

        const sess2 = {
            ...sessionA,
            id: 'sess_p2',
            active: true,
            presence: 'online',
            metadata: { machineId: 'm2', host: 'Mac 2', path: '/home/u/repoA', homeDir: '/home/u' },
        } as any;

        mockVisibleSessionListViewData = [
            { type: 'header', title: 'Active', headerKind: 'active', serverId: 'srv_server_a', serverName: 'Server A' },
            {
                type: 'header',
                title: '~/repoA',
                headerKind: 'project',
                groupKey: projectGroupKey,
                serverId: 'srv_server_a',
                serverName: 'Server A',
            },
            { type: 'session', session: sess1, groupKey: projectGroupKey, groupKind: 'project', variant: 'no-path', serverId: 'srv_server_a', serverName: 'Server A' },
            { type: 'session', session: sess2, groupKey: projectGroupKey, groupKind: 'project', variant: 'no-path', serverId: 'srv_server_a', serverName: 'Server A' },
        ];

        const screen = await renderSessionsList();

        expect(screen.findAllHostsByTestId(`session-list-project-header:${projectGroupKey}`)).toHaveLength(1);

        const row1 = expectPresent(
            findSessionItem(screen, 'sess_p1'),
            'expected sess_p1 session row',
        );
        expect(row1.props.rowViewModel.subtitleOverride ?? null).toBe(null);
    });

    it('takes a pinned Session to the heading of its own project and marks that heading', async () => {
        const project = (key: string) => ({ projectKey: { serverId: 'srv_server_a', projectKey: key } });
        const { projectGroupIdentityKey } = await import('@/sync/domains/workspaces/projectGroupDisplay');
        const heading = (key: string) => {
            const projectGroup = projectGroupIdentityKey(project(key).projectKey);
            return { type: 'header', title: key, headerKind: 'project', groupKey: projectGroup, workspaceKey: projectGroup,
                ...project(key), serverId: 'srv_server_a', serverName: 'Server A' };
        };
        const row = (id: string, groupKind: string, group: string, key?: string) => ({ type: 'session', session: { ...sessionA, id },
            groupKind, groupKey: group, ...(key ? project(key) : {}), serverId: 'srv_server_a', serverName: 'Server A' });
        const [one, two] = [heading('one'), heading('two')];
        mockVisibleSessionListViewData = [
            { type: 'header', title: 'Pinned', headerKind: 'pinned', groupKey: 'pinned', serverId: 'srv_server_a', serverName: 'Server A' },
            row('sess_pinned', 'pinned', 'pinned', 'two'),
            row('sess_elsewhere', 'pinned', 'pinned', 'not-listed'),
            one, row('sess_one', 'project', one.groupKey, 'one'),
            two, row('sess_two', 'project', two.groupKey, 'two'),
        ];
        const screen = await renderSessionsList();
        const goToProject = (id: string) => expectPresent(findSessionItem(screen, id), id).props.goToProject;

        expect(goToProject('sess_elsewhere').isAvailable()).toBe(false);
        expect(goToProject('sess_pinned').isAvailable()).toBe(true);

        const list = expectPresent(legendListState.current, 'virtualized list');
        list.refHandle.scrollToIndex.mockClear();
        await act(async () => goToProject('sess_pinned').go());

        const target = list.props.data.findIndex((node: { headerItem?: { groupKey?: string } }) => node.headerItem?.groupKey === two.groupKey);
        expect(list.refHandle.scrollToIndex).toHaveBeenCalledOnce();
        expect(list.refHandle.scrollToIndex.mock.calls[0]![0]).toMatchObject({ index: target, viewPosition: 0 });
        const mark = (key: string) => screen.findByTestId(`session-list-project-header:${key}:highlight`);
        expect(mark(two.groupKey)).toBeTruthy();
        expect(mark(one.groupKey)).toBeNull();
    });

    it('derives row subtitles from reachable machine targets when session metadata is stale after handoff', async () => {
        mockMachinesState.current = [
            { id: 'machine-live-1', metadata: { displayName: 'Rebound workstation' } },
            { id: 'machine-live-2', metadata: { host: 'rebound-2.local' } },
        ];

        const sess1 = {
            ...sessionA,
            id: 'sess_live_1',
            active: true,
            presence: 'online',
            metadata: { machineId: 'machine-stale-1', host: 'Old workstation', path: '/home/u/stale-a', homeDir: '/home/u' },
        } as any;

        const sess2 = {
            ...sessionA,
            id: 'sess_live_2',
            active: true,
            presence: 'online',
            metadata: { machineId: 'machine-stale-2', host: 'Old workstation 2', path: '/home/u/stale-b', homeDir: '/home/u' },
        } as any;

        readMachineTargetForSessionMock.mockImplementation((sessionId: string) => {
            if (sessionId === 'sess_live_1') {
                return { machineId: 'machine-live-1', basePath: '/home/u/live-a' };
            }
            if (sessionId === 'sess_live_2') {
                return { machineId: 'machine-live-2', basePath: '/home/u/live-b' };
            }
            return null;
        });

        mockVisibleSessionListViewData = [
            {
                type: 'header',
                title: 'Today',
                headerKind: 'date',
                groupKey,
                serverId: 'srv_server_a',
                serverName: 'Server A',
            },
            { type: 'session', session: sess1, groupKey, groupKind: 'date', serverId: 'srv_server_a', serverName: 'Server A' },
            { type: 'session', session: sess2, groupKey, groupKind: 'date', serverId: 'srv_server_a', serverName: 'Server A' },
        ];

        const screen = await renderSessionsList();

        const row1 = expectPresent(
            findSessionItem(screen, 'sess_live_1'),
            'expected sess_live_1 session row',
        );
        const row2 = expectPresent(
            findSessionItem(screen, 'sess_live_2'),
            'expected sess_live_2 session row',
        );

        expect(row1.props.rowViewModel.subtitleOverride).toBe('live-a');
        expect(row2.props.rowViewModel.subtitleOverride).toBe('live-b');
    });

    it('uses renamed workspace labels for inactive date-grouped row subtitles', async () => {
        workspaceRefsV1 = [
            {
                id: 'workspace-ref-live-1',
                serverId: 'srv_server_a',
                machineId: 'machine-live-1',
                rootPath: '/home/u/live-a',
                label: 'Renamed Workspace',
                createdAtMs: 1,
                lastOpenedAtMs: null,
            },
        ];

        const sess = {
            ...sessionA,
            id: 'sess_renamed_workspace',
            active: false,
            presence: 'offline',
            metadata: { machineId: 'machine-stale', host: 'Old workstation', path: '/home/u/stale-a', homeDir: '/home/u' },
        } as any;

        readMachineTargetForSessionMock.mockImplementation((sessionId: string) => {
            if (sessionId === 'sess_renamed_workspace') {
                return { machineId: 'machine-live-1', basePath: '/home/u/live-a' };
            }
            return null;
        });

        mockVisibleSessionListViewData = [
            {
                type: 'header',
                title: 'Today',
                headerKind: 'date',
                groupKey,
                serverId: 'srv_server_a',
                serverName: 'Server A',
            },
            { type: 'session', session: sess, groupKey, groupKind: 'date', serverId: 'srv_server_a', serverName: 'Server A' },
        ];

        const screen = await renderSessionsList();
        const row = expectPresent(
            findSessionItem(screen, 'sess_renamed_workspace'),
            'expected renamed workspace session row',
        );

        expect(row.props.rowViewModel.subtitleOverride).toBe('Renamed Workspace');
        expect(row.props.rowViewModel.subtitleEllipsizeMode).toBe('tail');
    });
});
