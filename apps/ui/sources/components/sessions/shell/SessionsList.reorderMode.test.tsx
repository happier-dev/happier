import React, { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import type { Settings } from '@/sync/domains/settings/settings';
import type { Session } from '@/sync/domains/state/storageTypes';
import { installSessionShellCommonModuleMocks } from './sessionShellTestHelpers';
import type { SessionListIndexItem } from '@/sync/domains/sessionList/sessionListIndex';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const sessionStoreFixture = vi.hoisted(() => {
    const sessionA = {
        id: 'sess_a',
        createdAt: 1,
        active: true,
        presence: 'online',
        metadata: { host: 'h', path: '/p', homeDir: '/h' },
    } satisfies Partial<Session>;
    const sessionB = {
        id: 'sess_b',
        createdAt: 2,
        active: false,
        presence: 0,
        metadata: { host: 'h', path: '/p', homeDir: '/h' },
    } satisfies Partial<Session>;
    return {
        sessionA,
        sessionB,
    };
});

vi.mock('@/sync/domains/state/browserRecordStorage', async () => {
    const { createBrowserRecordStorageModuleMock } = await import('@/dev/testkit/mocks/browserRecordStorage');
    return createBrowserRecordStorageModuleMock();
});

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
    return {
        ...actual,
        SafeAreaInsetsContext: actual.SafeAreaInsetsContext ?? React.createContext({ top: 0, bottom: 0, left: 0, right: 0 }),
        useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
    };
});

const routerPushSpy = vi.fn();
const openUniversalSearchSpy = vi.hoisted(() => vi.fn());
const recoveryBannerMountSpy = vi.fn();
const recoveryBannerUnmountSpy = vi.fn();
let homeA: string;
let storage: typeof import('@/sync/domains/state/storageStore').storage;
let previousStorageState: ReturnType<typeof import('@/sync/domains/state/storageStore').storage.getState>;
let restoredCredentials: import('@/auth/storage/tokenStorage').AuthCredentials;
const folderAssignmentPath = '/v2/session-organization/batch';

const searchRuntime = { open: openUniversalSearchSpy, buildCommands: () => [] };

let pinnedSessionKeysV1: string[] = [];
let sessionListGroupOrderV1: Record<string, string[]> = {};
let sessionListLayoutV1: Settings['sessionListLayoutV1'] = 'projects';
let hideInactiveSessions = false;
let sessionTagsV1: Record<string, string[]> = {};
const workspaceA = {
    t: 'workspaceScope' as const,
    serverId: 'srv_server_a',
    machineId: 'machine_a',
    rootPath: '/p',
};
let sessionFoldersV1 = {
    v: 1 as const,
    folders: [] as Array<{
        id: string;
        workspace: typeof workspaceA;
        parentId: string | null;
        name: string;
        createdAt: number;
        updatedAt: number;
    }>,
};
type DropdownMenuTriggerParams = {
    open: boolean;
    toggle: ReturnType<typeof vi.fn>;
    openMenu: ReturnType<typeof vi.fn>;
    closeMenu: ReturnType<typeof vi.fn>;
    selectedItem: unknown;
};

type DropdownMenuCapturedItem = {
    id?: string;
    category?: string;
    subtitle?: string;
    rightElement?: unknown;
    disabled?: boolean;
    submenu?: { items?: DropdownMenuCapturedItem[] };
};

type DropdownMenuCapture = {
    open?: boolean;
    onOpenChange?: (open: boolean) => void;
    items?: DropdownMenuCapturedItem[];
    selectedId?: string;
    showCategoryTitles?: boolean;
    onSelect?: (id: string) => void;
    trigger?: (params: DropdownMenuTriggerParams) => unknown;
    triggerParams?: DropdownMenuTriggerParams;
};

const dropdownMenuCaptures: DropdownMenuCapture[] = [];

installSessionShellCommonModuleMocks({
    reactNative: async () => {
        const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
        return createReactNativeWebMock({
            Dimensions: { get: () => ({ width: 390, height: 844, scale: 1, fontScale: 1 }) },
            Platform: {
                OS: 'web',
            },
        });
    },
    router: async () => {
        const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
        return createExpoRouterMock({
            router: { push: routerPushSpy, replace: vi.fn(), back: vi.fn() },
            pathname: '',
        }).module;
    },
    text: async () => {
        const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
        return createTextModuleMock({ translate: (key) => key });
    },
});
// Runtime-bearing fixtures must load after the phone SDK boundary is configured.
const { createSessionFixture, createSessionListRenderableSessionFixture } = await import('@/dev/testkit/fixtures/sessionFixtures');
const { createMachineFixture } = await import('@/dev/testkit/fixtures/machineFixtures');
const { createRootLayoutFeaturesResponse } = await import('@/dev/testkit/fixtures/featureFixtures');
const { buildSessionOrganizationSessionKey } = await import('@/sync/domains/session/organization/keys');
const { buildSessionListIndexFromViewData } = await import('@/sync/domains/sessionList/sessionListIndex');
const { applySessionOrganizationLegacyTestSettings } = await import('./sessionOrganizationProjectionTestFixture');
const { renderScreen } = await import('@/dev/testkit/render/renderScreen');
const { createAccountTokenForTests, createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } = await import('@/dev/testkit/harness/homeGovernanceHarness');
const { installDisconnectedServerSocketBoundary } = await import('@/dev/testkit/harness/serverAccountConnectionHarness');
const home = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(home);
installDisconnectedServerSocketBoundary();
vi.mock('@legendapp/list/react-native', async () => {
    const legendListModule = await import('@/dev/testkit/mocks/legendList');
    return { LegendList: legendListModule.createCapturingLegendListMock({ renderItems: true }).module.LegendList };
});
vi.doUnmock('@/sync/domains/state/storage');
vi.doUnmock('@/hooks/session/useDraft');
vi.doUnmock('@/agents/registry/registryUiBehavior');

vi.mock('@/components/ui/forms/dropdown/DropdownMenu', () => ({
    DropdownMenu: (props: any) => {
        const triggerParams: DropdownMenuTriggerParams = {
            open: Boolean(props.open),
            toggle: vi.fn(),
            openMenu: vi.fn(),
            closeMenu: vi.fn(),
            selectedItem: null,
        };
        dropdownMenuCaptures.push({ ...props, triggerParams });
        const triggerResult = typeof props.trigger === 'function'
            ? props.trigger(triggerParams)
            : null;
        return React.createElement('DropdownMenu', props, triggerResult);
    },
}));



vi.mock('@/components/account/RecoveryKeyReminderBanner', () => ({
    RecoveryKeyReminderBanner: () => {
        React.useEffect(() => {
            recoveryBannerMountSpy();
            return () => {
                recoveryBannerUnmountSpy();
            };
        }, []);
        return React.createElement('RecoveryKeyReminderBanner');
    },
}));


vi.mock('@/components/ui/text/Text', () => ({
    Text: 'Text',
    TextInput: 'TextInput',
}));

const groupKey = 'active:srv_server_a';
const inactiveGroupKey = 'inactive:srv_server_a';
const storedSessionA = createSessionFixture({ ...sessionStoreFixture.sessionA, owner: 'u1' });
const storedSessionB = createSessionFixture({ ...sessionStoreFixture.sessionB, owner: 'u1' });
const sessionA = createSessionListRenderableSessionFixture(storedSessionA);
const sessionB = createSessionListRenderableSessionFixture(storedSessionB);

const mockVisibleSessionListViewData: any[] = [
    { type: 'header', title: 'Active', headerKind: 'active', groupKey, serverId: 'srv_server_a', serverName: 'Server A' },
    { type: 'session', session: sessionA, groupKey, groupKind: 'project', serverId: 'srv_server_a', serverName: 'Server A' },
    { type: 'header', title: 'Inactive', headerKind: 'inactive', groupKey: inactiveGroupKey, serverId: 'srv_server_a', serverName: 'Server A' },
    { type: 'session', session: sessionB, groupKey: inactiveGroupKey, groupKind: 'date', serverId: 'srv_server_a', serverName: 'Server A' },
];
const defaultVisibleSessionListIndex = buildSessionListIndexFromViewData(mockVisibleSessionListViewData) ?? [];
if (defaultVisibleSessionListIndex?.[1]?.type === 'session') {
    (defaultVisibleSessionListIndex[1] as any).workspace = workspaceA;
}
let mockVisibleSessionListIndex = defaultVisibleSessionListIndex;

const requestReviewSpy = vi.hoisted(() => vi.fn());
vi.mock('@/utils/system/requestReview', () => ({
    requestReview: requestReviewSpy,
}));

vi.mock('./SessionItem', () => ({
    SessionItem: (props: any) => React.createElement('SessionItem', props),
}));

const { SessionsListView } = await import('./SessionsList');
const { InjectedAuthProvider } = await import('@/auth/context/AuthContext');
const { UniversalSearchRuntimeProvider } = await import('@/components/appShell/search/UniversalSearchRuntimeContext');
const paneState = {
    summary: { sessionsReady: true, sessionCount: 2 },
    visibleSessionListIndex: mockVisibleSessionListIndex,
    hasHiddenInactiveSessions: false,

    folderFeatureEnabledServerIds: ['srv_server_a'],
    showLoading: false,
    showEmptyState: false,
} satisfies import('@/hooks/session/useVisibleSessionListPaneState').VisibleSessionListPaneState;
function SessionsList(props: React.ComponentProps<typeof SessionsListView>) {
    return <InjectedAuthProvider credentials={restoredCredentials}>
        <UniversalSearchRuntimeProvider value={searchRuntime}>
            <SessionsListView {...props} paneState={{ ...paneState, visibleSessionListIndex: mockVisibleSessionListIndex }} />
        </UniversalSearchRuntimeProvider>
    </InjectedAuthProvider>;
}
async function renderSessionsList() {
    storage.getState().applySettingsLocal({
        collectionDisplayPreferencesV1: { sessionWork: { rowLayout: { preset: 'detailed' } } }, sessionTagsEnabled: true,
        sessionListLayoutV1, hideInactiveSessions,
    });
    await applySessionOrganizationLegacyTestSettings({
        serverId: 'srv_server_a', pinnedSessionKeysV1, sessionListGroupOrderV1, sessionFoldersV1, sessionTagsV1,
    });
    return renderScreen(<SessionsList />);
}

describe('SessionsList (inline reorder)', () => {
    beforeEach(async () => {
        storage = (await import('@/sync/domains/state/storageStore')).storage;
        previousStorageState = storage.getState();
        await (await import('@/sync/ops/sessionDrafts/sessionDraftPersistenceStorage')).prepareSessionDraftPersistenceStorage();
        await home.reset();
        homeA = await home.addHome({ name: 'Server A', serverUrl: 'https://server-a.example.test', serverIdentityId: 'srv_server_a', accountId: 'u1' });
        const { createAccountSettingsHttpBoundary } = await import('@/dev/testkit/harness/actionHomesHttpHarness');
        const accountSettings = createAccountSettingsHttpBoundary({ serverUrl: 'https://server-a.example.test',
            initialAccounts: [{ accountId: 'u1', snapshot: { content: null, version: 0 } }] });
        home.answer(homeA, '/v2/account/settings', { select: async (_input, request) => {
            const response = accountSettings.handle(request.url, request.init);
            if (!response) throw new Error('Expected the Account settings HTTP boundary');
            return { status: response.status, body: await response.json() };
        } });
        const { loadSyncSingletonForTests } = await import('@/dev/testkit/harness/syncSingletonLoader');
        await loadSyncSingletonForTests();
        await (await import('@/sync/runtime/orchestration/connectionManager')).restoreConnectionToActiveServer({ token: createAccountTokenForTests('u1') });
        await waitForHomeGovernance(() => expect(storage.getState().isDataReady).toBe(true));
        const { TokenStorage } = await import('@/auth/storage/tokenStorage');
        const credentials = await TokenStorage.getCredentialsForServerUrl('https://server-a.example.test');
        if (!credentials) throw new Error('expected restored Home credentials');
        restoredCredentials = credentials;
        await home.selectHomes(['srv_server_a']);
        home.answer(homeA, folderAssignmentPath, { body: { results: [{ sessionId: 'sess_a', ok: true, result: { sessionId: 'sess_a', folderId: 'folder-a' } }] } });
        const machine = createMachineFixture({ id: 'machine_a' });
        if (!machine.metadata) throw new Error('Expected canonical Machine fixture metadata');
        storage.setState({
            sessions: { sess_a: storedSessionA, sess_b: storedSessionB },
            machines: { machine_a: { ...machine, metadata: { ...machine.metadata, host: 'h', homeDir: '/h' } } },
            ordinarySessionListMembershipByServerId: { srv_server_a: ['sess_a', 'sess_b'] },
            sessionListRowsByServerId: { srv_server_a: { sess_a: sessionA, sess_b: sessionB } },
        });
        const { primeServerFeaturesSnapshot, resetServerFeaturesClientForTests } = await import('@/sync/api/capabilities/serverFeaturesClient');
        resetServerFeaturesClientForTests();
        primeServerFeaturesSnapshot({ serverId: 'srv_server_a', snapshot: { status: 'ready', features: createRootLayoutFeaturesResponse({
            features: { sessions: { enabled: true, folders: { enabled: true } } },
        }) } });
        mockVisibleSessionListIndex = defaultVisibleSessionListIndex;
        sessionListLayoutV1 = 'projects';
        hideInactiveSessions = false;
        pinnedSessionKeysV1 = [];
        sessionListGroupOrderV1 = {};
        sessionTagsV1 = {};
        sessionFoldersV1 = { v: 1, folders: [] };
        dropdownMenuCaptures.length = 0;
        requestReviewSpy.mockClear();
        recoveryBannerMountSpy.mockClear();
        recoveryBannerUnmountSpy.mockClear();
    });

    afterEach(async () => {
        standardCleanup();
        await (await import('@/sync/runtime/orchestration/connectionManager')).disconnectActiveServerConnection();
        await home.reset();
        const { storage } = await import('@/sync/domains/state/storageStore');
        storage.setState(previousStorageState, true);
        const { resetServerFeaturesClientForTests } = await import('@/sync/api/capabilities/serverFeaturesClient');
        resetServerFeaturesClientForTests();
    });

    it('does not trigger store-review prompts automatically when the list renders', async () => {
        requestReviewSpy.mockClear();

        await renderSessionsList();

        expect(requestReviewSpy).not.toHaveBeenCalled();
    });

    it('keeps active and inactive rows available as carry sources across their ordering modes', async () => {
        pinnedSessionKeysV1 = [];
        sessionListGroupOrderV1 = {};
        sessionTagsV1 = {};

        const screen = await renderSessionsList();

        const items = screen.findAll((node) => String(node.type) === 'SessionItem');
        expect(items.length).toBe(2);
        // The whole desktop row is the carry source (E1); SessionListRow tells the row whether it can move.
        expect(items[0].props.dragEnabled).toBe(true);
        expect(items[1].props.dragEnabled).toBe(true);
        // isBeingDragged is passed from SessionListRow
        expect(items[0].props.isBeingDragged).toBe(false);
    });

    it('keeps the carry source available in Recent activity', async () => {
        sessionListLayoutV1 = 'recent_activity';

        const screen = await renderSessionsList();

        const items = screen.findAll((node) => String(node.type) === 'SessionItem');
        expect(items.length).toBe(2);
        expect(items[0].props.dragEnabled).toBe(true);
    });

    it('keeps Recent activity rows available for carry while preserving custom project ordering', async () => {
        sessionListLayoutV1 = 'recent_activity';

        const screen = await renderSessionsList();

        const rowBoundaries = screen.findAll((node) => String(node.type) === 'SessionItem');
        expect(rowBoundaries).toHaveLength(2);
        expect(rowBoundaries[0].props.dragEnabled).toBe(true);
        expect(storage.getState().settings.sessionListLayoutV1).toBe('recent_activity');
    });

    it('does not write organization order when mounting Recent activity', async () => {
        sessionListLayoutV1 = 'recent_activity';
        sessionListGroupOrderV1 = {};
        sessionTagsV1 = {};

        const screen = await renderSessionsList();

        const firstRow = screen.findAll((node) => String(node.type) === 'SessionItem')[0];
        expect(firstRow.props.dragEnabled).toBe(true);
        expect(storage.getState().sessionOrganizationOrderEntriesByScopeKey).toEqual({});
    });

    it('preserves carry availability when returning to Projects', async () => {
        sessionListLayoutV1 = 'recent_activity';

        const screen = await renderSessionsList();
        const disabledItems = screen.findAll((node) => String(node.type) === 'SessionItem');
        expect(disabledItems[0].props.dragEnabled).toBe(true);

        sessionListLayoutV1 = 'projects';
        const updatedScreen = await renderSessionsList();

        const reorderedItems = updatedScreen.findAll((node) => String(node.type) === 'SessionItem');
        expect(reorderedItems.length).toBe(2);
        expect(reorderedItems[0].props.dragEnabled).toBe(true);
    });

    it('exposes View options and writes canonical settings atomically on select', async () => {

        await renderSessionsList();

        const menuProps = [...dropdownMenuCaptures].reverse().find((captured) => {
            const items = captured.items ?? [];
            return items.some((item) => item?.id === 'layout:projects')
                && items.some((item) => item?.id === 'layout:recent_activity');
        });
        expect(menuProps).toBeTruthy();
        expect(menuProps?.showCategoryTitles).toBe(true);
        expect(menuProps?.items?.filter((item) => item.id?.startsWith('layout:') || item.id?.startsWith('attention:')).map((item) => item.id)).toEqual([
            'layout:projects',
            'layout:recent_activity',
            'attention:both',
            'attention:top',
            'attention:inPlace',
        ]);
        expect(menuProps?.items?.some((item) => ['hideInactiveSessions', 'activeGrouping', 'inactiveGrouping', 'folderDisplay', 'folderSort'].includes(item.id ?? '')
            || item.id?.startsWith('ordering:') || item.id?.startsWith('working:'))).toBe(false);
        await act(async () => menuProps?.onSelect?.('attention:top'));
        expect(storage.getState().settings.sessionListAttentionPlacementV1).toBe('top');
        const layoutTransitions: unknown[] = [];
        const unsubscribe = storage.subscribe((state, previous) => {
            if (state.settings.sessionListLayoutV1 !== previous.settings.sessionListLayoutV1) {
                layoutTransitions.push(state.settings.sessionListLayoutV1);
            }
        });
        const sessionReadsBefore = home.requests.filter(request => /^\/v[12]\/sessions(?:\?|$)/.test(request.path)).length;
        await act(async () => menuProps?.onSelect?.('layout:recent_activity'));
        unsubscribe();
        expect(layoutTransitions).toEqual(['recent_activity']);
        expect(home.requests.filter(request => /^\/v[12]\/sessions(?:\?|$)/.test(request.path))).toHaveLength(sessionReadsBefore);
    });

    it('keeps View options open when it is reopened while the last choice is still being saved', async () => {
        await renderSessionsList();
        const menu = () => [...dropdownMenuCaptures].reverse().find(captured => captured.items?.some(item => item?.id === 'layout:projects'));
        await act(async () => menu()?.onOpenChange?.(true));
        let saved: unknown;
        act(() => { saved = menu()?.onSelect?.('layout:recent_activity'); });
        expect(menu()?.open).toBe(false);
        act(() => { menu()?.onOpenChange?.(true); });
        await act(async () => { await saved; });
        expect(storage.getState().settings.sessionListLayoutV1).toBe('recent_activity');
        expect(menu()?.open).toBe(true);
    });

    it('refuses retired view option choices without writing settings', async () => {
        await renderSessionsList();

        const menuProps = [...dropdownMenuCaptures].reverse().find((captured) => {
            const items = captured.items ?? [];
            return items.some((item) => item?.id === 'layout:projects');
        });
        const settingsBeforeSelection = storage.getState().settings;
        for (const id of ['folderSort:mixed', 'ordering:created', 'grouping:active:date', 'layout:active_inactive']) {
            await act(async () => menuProps?.onSelect?.(id));
        }
        expect(storage.getState().settings).toBe(settingsBeforeSelection);
    });


    it('renders one View options trigger in search chrome and keeps stopPropagation bound', async () => {

        const screen = await renderSessionsList();

        const menuProps = [...dropdownMenuCaptures].reverse().find((captured) => {
            const items = captured.items ?? [];
            return items.some((item) => item?.id === 'layout:projects');
        });
        expect(menuProps).toBeTruthy();

        expect(screen.findAllByProps({ testID: 'session-list-ordering-menu-trigger' })).toHaveLength(0);
        const triggers = screen.findAllHostsByTestId('session-list-view-options-trigger');
        expect(triggers).toHaveLength(1);

        const event = {
            nativeEvent: {},
            stopPropagation(this: { nativeEvent?: unknown }) {
                if (!this?.nativeEvent) {
                    throw new Error('stopPropagation lost event binding');
                }
            },
        };
        await act(async () => {
            triggers[0].props.onPress(event);
        });
        expect(menuProps?.triggerParams?.toggle).toHaveBeenCalledTimes(1);
    });

    it('keeps the phone recovery banner mounted across SessionsList rerenders', async () => {
        recoveryBannerMountSpy.mockClear();
        recoveryBannerUnmountSpy.mockClear();

        const screen = await renderSessionsList();

        expect((await import('react-native')).Dimensions.get('window').width).toBe(390);
        expect(recoveryBannerMountSpy).toHaveBeenCalledTimes(1);
        expect(recoveryBannerUnmountSpy).not.toHaveBeenCalled();

        await screen.update(<SessionsList />);

        expect(recoveryBannerMountSpy).toHaveBeenCalledTimes(1);
        expect(recoveryBannerUnmountSpy).not.toHaveBeenCalled();
    });
});
