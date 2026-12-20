import * as React from 'react';
import { act } from 'react-test-renderer';
import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
    createMachineFixture,
    createSessionFixture,
    createSessionListRenderableSessionFixture,
    renderScreen,
    standardCleanup,
} from '@/dev/testkit';
import { installShippedNativeFrameScheduler } from '@/dev/testkit/legend/shippedNativeLegendRuntime';
import {
    installDisconnectedServerSocketBoundary,
    restoreServerAccountForTest,
} from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import '@/sync/syncEngine';
import { prepareSessionDraftPersistenceStorage } from '@/sync/ops/sessionDrafts/sessionDraftPersistenceStorage';
import { resetSessionSurfaceVisibilityForTests } from '@/sync/domains/session/sessionSurfaceVisibility';
import { AppPaneProvider } from '@/components/appShell/panes/AppPaneProvider';
import { DestinationInstanceHost } from '@/components/appShell/workspace/DestinationInstanceHost';
import { InjectedAuthProvider } from '@/auth/context/AuthContext';
import { storage } from '@/sync/domains/state/storageStore';
import { markChangedStorageKeys } from '@/sync/domains/state/storageSubscriptions';
import type { SessionListIndexItem } from '@/sync/domains/sessionList/sessionListIndex';
import * as syncSelectors from '@/sync/state/selectors';
import * as sessionListRowStateLookup from '@/sync/domains/session/listing/sessionListRowStateLookup';
import * as sessionListLookupState from '@/sync/domains/session/listing/sessionListLookupState';
import * as sessionViewStableSessionModule from '@/components/sessions/shell/sessionViewStableSession';
import { SessionDestinationBody } from '@/components/sessions/shell/SessionDestinationBody';
import {
    useTranscriptSessionIdentity,
    useTranscriptSessionReferenceIdentities,
} from '../transcript/references/useTranscriptSessionIdentity';
import { SideChatWindowTitle } from '../sideChat/SideChatWindowChrome';
import { getSessionName } from '@/utils/sessions/sessionUtils';
import { t } from '@/text';

vi.mock('@/components/atmosphere/BackdropCanvas', async () => import('@/components/atmosphere/BackdropCanvas.web'));
vi.mock('@/components/atmosphere/WallpaperHaze', async () => import('@/components/atmosphere/WallpaperHaze.web'));
vi.mock('@/components/atmosphere/pictureStore', async () => import('@/components/atmosphere/pictureStore.web'));
vi.mock('socket.io-client', async (importOriginal) =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));

installDisconnectedServerSocketBoundary();

const viewport = vi.hoisted(() => ({ width: 1440, height: 900 }));
vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock({ Platform: { OS: 'web' }, useWindowDimensions: () => viewport });
});
vi.mock('expo-router', async () => {
    const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
    return createExpoRouterMock({ pathname: () => '/session/S1', params: () => ({ id: 'S1' }) }).module;
});
vi.mock('expo-router/build/react-navigation/native/index', async () => {
    const { createReactNavigationNativeMock } = await import('@/dev/testkit/mocks/reactNavigation');
    return createReactNavigationNativeMock({ renderInitialNavigatorScreen: true });
});
vi.mock('@react-navigation/native', async () => {
    const { createReactNavigationNativeMock } = await import('@/dev/testkit/mocks/reactNavigation');
    return createReactNavigationNativeMock({ renderInitialNavigatorScreen: true });
});
vi.mock('react-native-safe-area-context', async (importOriginal) => ({
    ...await importOriginal<typeof import('react-native-safe-area-context')>(),
    useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
    useSafeAreaFrame: () => ({ x: 0, y: 0, width: 1440, height: 900 }),
}));

afterEach(async () => {
    await standardCleanup();
    vi.restoreAllMocks();
});

const credentials = {
    token: `e30.${Buffer.from(JSON.stringify({ sub: 'account-w102-1' })).toString('base64url')}.signature`,
};

const noopNavigation = {
    push: () => {},
    replace: () => {},
    back: () => {},
    setParams: () => {},
};

async function withRealSplitViewStore(run: (homeA: string, homeB: string) => Promise<void>) {
    await prepareSessionDraftPersistenceStorage();
    await loadSyncSingletonForTests();
    const previousState = storage.getState();
    const account = await restoreServerAccountForTest({
        serverUrl: 'https://w102-1-home-a.example',
        credentials,
        request: async () => Response.json({ error: 'fixture_home_offline' }, { status: 503 }),
    });
    const homeA = account.home.id;
    const homeB = 'home-b-remote';
    const frameGlobals = ['requestAnimationFrame', 'cancelAnimationFrame'] as const;
    const previousFrameGlobals = frameGlobals.map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
    resetSessionSurfaceVisibilityForTests();
    storage.getState().applyMachines([createMachineFixture({ activeAt: Date.now() })]);
    storage.setState({
        isDataReady: true,
        settings: { ...storage.getState().settings, mobileWorkspaceExperienceV1: 'classic' },
        settingsScope: { serverId: homeA, accountId: 'account-w102-1' },
        profileScope: { serverId: homeA, accountId: 'account-w102-1' },
    });
    try {
        installShippedNativeFrameScheduler();
        await run(homeA, homeB);
    } finally {
        try {
            await standardCleanup();
        } finally {
            await account.dispose();
            storage.setState(previousState, true);
            resetSessionSurfaceVisibilityForTests();
            for (const [key, descriptor] of previousFrameGlobals) {
                if (descriptor) Object.defineProperty(globalThis, key, descriptor);
                else Reflect.deleteProperty(globalThis, key);
            }
        }
    }
}

describe('W102-1 session list scope leaks on real split view', () => {
    it('eliminates same-Home leaks for hydrated/titled shells and cross-Home leaks across all 4 owners while preserving own-row, title fallback, and deleted-transcript parity', async () => {
        await withRealSplitViewStore(async (homeA, homeB) => {
            const now = Date.now();
            // S1: hydrated + titled via metadata.summary.text (Split Pane 1)
            const s1 = createSessionFixture({
                id: 'S1',
                serverId: homeA,
                active: true,
                activeAt: now,
                metadata: {
                    path: '/repo/s1',
                    host: 'devbox',
                    machineId: 'machine-1',
                    flavor: 'codex',
                    summary: { text: 'Split Pane One', updatedAt: 10 },
                },
            });
            // S2: hydrated + titled via explicit metadata.name (Split Pane 2)
            const s2 = createSessionFixture({
                id: 'S2',
                serverId: homeA,
                active: true,
                activeAt: now,
                metadata: {
                    name: 'Split Pane Two',
                    path: '/repo/s2',
                    host: 'devbox',
                    machineId: 'machine-1',
                    flavor: 'codex',
                },
            });
            // S_titled_probe: standalone hydrated titled session to isolate useSessionViewShellSession row-lookup calls
            const sTitledProbe = createSessionFixture({
                id: 'S_titled_probe',
                serverId: homeA,
                active: true,
                activeAt: now,
                metadata: {
                    path: '/repo/probe',
                    host: 'devbox',
                    summary: { text: 'Standalone Titled Shell', updatedAt: 10 },
                },
            });
            // S_untitled: hydrated WITHOUT name/summary -> needs list-row title fallback on homeA
            const sUntitled = createSessionFixture({
                id: 'S_untitled',
                serverId: homeA,
                active: true,
                activeAt: now,
                metadata: {
                    path: '/tmp/untitled-dir',
                    host: 'devbox',
                    version: '1',
                },
            });
            // S_identity & S_ref live in sessionListRowsByServerId[homeA] (like real transcript references
            // to other Sessions that are listed on the Home rather than hydrated in state.sessions).
            // List rows on homeA (including S_unloaded which is absent from state.sessions, S_sidechat, and unrelated S3)
            const rowS1 = createSessionListRenderableSessionFixture({
                id: 'S1',
                active: true,
                activeAt: now,
                metadata: { path: '/repo/s1', host: 'devbox', summaryText: 'Split Pane One' },
            });
            const rowS2 = createSessionListRenderableSessionFixture({
                id: 'S2',
                active: true,
                activeAt: now,
                metadata: { name: 'Split Pane Two', path: '/repo/s2', host: 'devbox' },
            });
            const rowTitledProbe = createSessionListRenderableSessionFixture({
                id: 'S_titled_probe',
                active: true,
                activeAt: now,
                metadata: { path: '/repo/probe', host: 'devbox', summaryText: 'Standalone Titled Shell' },
            });
            const rowUntitled = createSessionListRenderableSessionFixture({
                id: 'S_untitled',
                active: true,
                activeAt: now,
                metadata: { path: '/tmp/untitled-dir', host: 'devbox', summaryText: null },
            });
            const rowUnloaded = createSessionListRenderableSessionFixture({
                id: 'S_unloaded',
                active: true,
                activeAt: now,
                metadata: { name: 'Unloaded Report', path: '/repo/unloaded', host: 'devbox' },
            });
            const rowIdentity = createSessionListRenderableSessionFixture({
                id: 'S_identity',
                active: true,
                activeAt: now,
                metadata: { name: 'Quoted Origin Session', path: '/repo/id', host: 'devbox' },
            });
            const rowNullServer = createSessionListRenderableSessionFixture({
                id: 'S_null_server',
                active: true,
                activeAt: now,
                metadata: { name: 'Bare List Title', path: '/repo/bare', host: 'devbox' },
            });
            const rowRef = createSessionListRenderableSessionFixture({
                id: 'S_ref',
                active: true,
                activeAt: now,
                metadata: { name: 'Inline Referenced Session', path: '/repo/ref', host: 'devbox' },
            });
            const rowSidechat = createSessionListRenderableSessionFixture({
                id: 'S_sidechat',
                active: true,
                activeAt: now,
                thinking: true,
                thinkingAt: now,
                metadata: { name: 'Minimized Side Chat', path: '/repo/sc', host: 'devbox' },
            });
            const rowS3 = createSessionListRenderableSessionFixture({
                id: 'S3',
                active: true,
                activeAt: now,
                metadata: { name: 'Unrelated Same Home', path: '/repo/s3', host: 'devbox' },
            });
            const rowS9 = createSessionListRenderableSessionFixture({
                id: 'S9',
                active: true,
                activeAt: now,
                metadata: { name: 'Unrelated Other Home', path: '/repo/s9', host: 'devbox' },
            });

            const homeAIndex: SessionListIndexItem[] = [
                { type: 'session', serverId: homeA, sessionId: 'S1', groupKey: 'g', groupKind: 'project' } as SessionListIndexItem,
                { type: 'session', serverId: homeA, sessionId: 'S2', groupKey: 'g', groupKind: 'project' } as SessionListIndexItem,
                { type: 'session', serverId: homeA, sessionId: 'S_identity', groupKey: 'g', groupKind: 'project' } as SessionListIndexItem,
                { type: 'session', serverId: homeA, sessionId: 'S_ref', groupKey: 'g', groupKind: 'project' } as SessionListIndexItem,
                { type: 'session', serverId: homeA, sessionId: 'S3', groupKey: 'g', groupKind: 'project' } as SessionListIndexItem,
            ];
            const homeBIndex: SessionListIndexItem[] = [
                { type: 'session', serverId: homeB, sessionId: 'S9', groupKey: 'g', groupKind: 'project' } as SessionListIndexItem,
            ];

            storage.setState({
                sessions: {
                    S1: s1,
                    S2: s2,
                    S_titled_probe: sTitledProbe,
                    S_untitled: sUntitled,
                },
                sessionListRowsByServerId: {
                    [homeA]: {
                        S1: rowS1,
                        S2: rowS2,
                        S_titled_probe: rowTitledProbe,
                        S_untitled: rowUntitled,
                        S_unloaded: rowUnloaded,
                        S_identity: rowIdentity,
                        S_null_server: rowNullServer,
                        S_ref: rowRef,
                        S_sidechat: rowSidechat,
                        S3: rowS3,
                    },
                    [homeB]: {
                        S9: rowS9,
                    },
                },
                ordinarySessionListMembershipByServerId: {
                    [homeA]: ['S_null_server'],
                },
                sessionListIndexByServerId: {
                    [homeA]: homeAIndex,
                    [homeB]: homeBIndex,
                },
                deletedSessionIds: {
                    S_deleted: homeA,
                },
            });

            const observed: {
                s1ShellRenders: number;
                s2ShellRenders: number;
                s1ShellName: string | null;
                s2ShellName: string | null;
                sUntitledName: string | null;
                sUnloadedSession: ReturnType<typeof sessionViewStableSessionModule.useSessionViewShellSession>;
                s1ShellSession: ReturnType<typeof sessionViewStableSessionModule.useSessionViewShellSession>;
                identity: ReturnType<typeof useTranscriptSessionIdentity> | null;
                identityRenders: number;
                nullServerIdentity: ReturnType<typeof useTranscriptSessionIdentity> | null;
                nullServerIdentityRenders: number;
                refIdentities: ReturnType<typeof useTranscriptSessionReferenceIdentities>;
            } = {
                s1ShellRenders: 0,
                s2ShellRenders: 0,
                s1ShellName: null,
                s2ShellName: null,
                sUntitledName: null,
                sUnloadedSession: null,
                s1ShellSession: null,
                identity: null,
                identityRenders: 0,
                nullServerIdentity: null,
                nullServerIdentityRenders: 0,
                refIdentities: [],
            };

            const refIds = ['S_ref', 'S_deleted'];

            function SplitPaneShellProbe(props: Readonly<{ sessionId: 'S1' | 'S2' }>) {
                const session = sessionViewStableSessionModule.useSessionViewShellSession(props.sessionId, homeA);
                if (props.sessionId === 'S1') {
                    observed.s1ShellRenders += 1;
                    observed.s1ShellSession = session;
                    observed.s1ShellName = session ? getSessionName(session, homeA) : null;
                } else {
                    observed.s2ShellRenders += 1;
                    observed.s2ShellName = session ? getSessionName(session, homeA) : null;
                }
                return null;
            }

            function TitledShellProbe() {
                sessionViewStableSessionModule.useSessionViewShellSession('S_titled_probe', homeA);
                return null;
            }

            function UntitledFallbackProbe() {
                const session = sessionViewStableSessionModule.useSessionViewShellSession('S_untitled', homeA);
                observed.sUntitledName = session ? getSessionName(session, homeA) : null;
                return null;
            }

            function UnloadedFallbackProbe() {
                observed.sUnloadedSession = sessionViewStableSessionModule.useSessionViewShellSession('S_unloaded', homeA);
                return null;
            }

            function TranscriptIdentityProbe() {
                observed.identityRenders += 1;
                observed.identity = useTranscriptSessionIdentity('S_identity', homeA);
                observed.refIdentities = useTranscriptSessionReferenceIdentities(refIds, homeA);
                return null;
            }

            function NullServerIdentityProbe() {
                observed.nullServerIdentityRenders += 1;
                observed.nullServerIdentity = useTranscriptSessionIdentity('S_null_server', null);
                return null;
            }

            const routeSelectorSpy = vi.spyOn(
                sessionViewStableSessionModule,
                'selectSessionViewShellSessionForRouteState',
            );
            const titleFieldSpy = vi.spyOn(syncSelectors, 'readSessionDisplayTitleField');
            const origListSessionLookup = sessionListLookupState.findSessionListLookupSession;
            let findLookupDepth = 0;
            const listSessionLookupSpy = vi.spyOn(sessionListLookupState, 'findSessionListLookupSession').mockImplementation((...args) => {
                findLookupDepth += 1;
                try {
                    return origListSessionLookup(...args);
                } finally {
                    findLookupDepth -= 1;
                }
            });
            const origListRowLookup = sessionListRowStateLookup.readSessionListRowForServerId;
            const directRowLookupIds: string[] = [];
            const listRowLookupSpy = vi.spyOn(sessionListRowStateLookup, 'readSessionListRowForServerId').mockImplementation((...args) => {
                if (findLookupDepth === 0 && typeof args[2] === 'string') {
                    directRowLookupIds.push(args[2]);
                }
                return origListRowLookup(...args);
            });

            const screen = await renderScreen(
                <InjectedAuthProvider credentials={credentials}>
                    <AppPaneProvider>
                        <DestinationInstanceHost
                            tabId="split-pane-1"
                            ref={{ kind: 'session', params: { id: 'S1', serverId: homeA } }}
                            pathname="/session/S1"
                            focused
                            visible
                            navigation={noopNavigation}
                        >
                            <SessionDestinationBody />
                            <SplitPaneShellProbe sessionId="S1" />
                        </DestinationInstanceHost>
                        <DestinationInstanceHost
                            tabId="split-pane-2"
                            ref={{ kind: 'session', params: { id: 'S2', serverId: homeA } }}
                            pathname="/session/S2"
                            focused={false}
                            visible
                            navigation={noopNavigation}
                        >
                            <SessionDestinationBody />
                            <SplitPaneShellProbe sessionId="S2" />
                        </DestinationInstanceHost>
                        <DestinationInstanceHost
                            tabId="split-pane-unloaded"
                            ref={{ kind: 'session', params: { id: 'S_unloaded', serverId: homeA } }}
                            pathname="/session/S_unloaded"
                            focused={false}
                            visible
                            navigation={noopNavigation}
                        >
                            <SessionDestinationBody />
                            <UnloadedFallbackProbe />
                        </DestinationInstanceHost>
                        <TitledShellProbe />
                        <UntitledFallbackProbe />
                        <TranscriptIdentityProbe />
                        <NullServerIdentityProbe />
                        <SideChatWindowTitle
                            address={{ serverId: homeA, sessionId: 'S_sidechat' }}
                            compact
                            title="Side Chat S_sidechat"
                        />
                    </AppPaneProvider>
                </InjectedAuthProvider>,
            );

            try {
                // Verify initial mounted state across all 4 owners, including real mounted SessionView surfaces.
                expect(screen.findHostByTestId('session-view-retained-surface:S1')).not.toBeNull();
                expect(screen.findHostByTestId('session-view-retained-surface:S2')).not.toBeNull();
                expect(screen.findHostByTestId('session-view-retained-surface:S_unloaded')).not.toBeNull();
                expect(observed.s1ShellName).toBe('Split Pane One');
                expect(observed.s2ShellName).toBe('Split Pane Two');
                expect(observed.sUntitledName).toBe('untitled-dir');
                expect(observed.sUnloadedSession?.id).toBe('S_unloaded');
                expect(observed.identity?.name).toBe('Quoted Origin Session');
                expect(observed.nullServerIdentity?.name).toBe('Bare List Title');
                expect(observed.refIdentities).toEqual([
                    { title: 'Inline Referenced Session', agentId: null, deleted: false },
                    { title: null, agentId: null, deleted: true },
                ]);
                expect(JSON.stringify(screen.tree.toJSON())).toContain(t('status.working'));

                const resetSpies = () => {
                    routeSelectorSpy.mockClear();
                    titleFieldSpy.mockClear();
                    listRowLookupSpy.mockClear();
                    listSessionLookupSpy.mockClear();
                    directRowLookupIds.length = 0;
                };

                const countRouteCalls = (id: string) =>
                    routeSelectorSpy.mock.calls.filter((call) => call[1] === id).length;
                const countTitleCalls = (id: string) =>
                    titleFieldSpy.mock.calls.filter((call) => (call[0] as { id?: string } | null)?.id === id).length;
                const countDirectRowLookupCalls = (id: string) =>
                    directRowLookupIds.filter((sessionId) => sessionId === id).length;
                const countRowLookupCalls = (id: string) =>
                    listRowLookupSpy.mock.calls.filter((call) => call[2] === id).length;
                const countListSessionLookupCalls = (id: string) =>
                    listSessionLookupSpy.mock.calls.filter((call) => {
                        const target = call[1];
                        return typeof target === 'string' ? target === id : target?.sessionId === id;
                    }).length;

                const TICKS = 20;

                // =========================================================================
                // MUTATION 2: Unrelated row change in SAME Home (S3 on home-a, 20 ticks)
                // =========================================================================
                resetSpies();
                const s1RendersBeforeSameHome = observed.s1ShellRenders;
                const s2RendersBeforeSameHome = observed.s2ShellRenders;

                for (let tick = 1; tick <= TICKS; tick += 1) {
                    await act(async () => {
                        const state = storage.getState();
                        const prevRowsByServer = state.sessionListRowsByServerId;
                        const prevHomeRows = prevRowsByServer[homeA]!;
                        const nextHomeRows = markChangedStorageKeys(
                            {
                                ...prevHomeRows,
                                S3: {
                                    ...prevHomeRows.S3!,
                                    seq: tick + 10,
                                    updatedAt: now + tick * 100,
                                    activeAt: now + tick * 100,
                                },
                            },
                            prevHomeRows,
                            ['S3'],
                        );
                        const nextRowsByServer = markChangedStorageKeys(
                            { ...prevRowsByServer, [homeA]: nextHomeRows },
                            prevRowsByServer,
                            [homeA],
                        );
                        const prevIndexByServer = state.sessionListIndexByServerId;
                        const nextHomeIndex = [...(prevIndexByServer[homeA] ?? homeAIndex)];
                        const nextIndexByServer = markChangedStorageKeys(
                            { ...prevIndexByServer, [homeA]: nextHomeIndex },
                            prevIndexByServer,
                            [homeA],
                        );
                        storage.setState({
                            sessionListRowsByServerId: nextRowsByServer,
                            sessionListIndexByServerId: nextIndexByServer,
                        });
                    });
                }

                const sameHomeMetrics = {
                    destBodyS1: countRouteCalls('S1'),
                    destBodyS2: countRouteCalls('S2'),
                    shellTitleS1: countTitleCalls('S1'),
                    shellTitleS2: countTitleCalls('S2'),
                    shellTitleProbe: countTitleCalls('S_titled_probe'),
                    shellRowLookupProbe: countDirectRowLookupCalls('S_titled_probe'),
                    sideChatRowLookups: countRowLookupCalls('S_sidechat'),
                    s1Renders: observed.s1ShellRenders - s1RendersBeforeSameHome,
                    s2Renders: observed.s2ShellRenders - s2RendersBeforeSameHome,
                };
                console.info(`W102_1_SAME_HOME_METRICS ${JSON.stringify(sameHomeMetrics)}`);

                // =========================================================================
                // MUTATION 3: Unrelated row change in ANOTHER Home (S9 on home-b, 20 ticks)
                // =========================================================================
                resetSpies();
                const s1RendersBeforeOtherHome = observed.s1ShellRenders;
                const s2RendersBeforeOtherHome = observed.s2ShellRenders;

                for (let tick = 1; tick <= TICKS; tick += 1) {
                    await act(async () => {
                        const state = storage.getState();
                        const prevRowsByServer = state.sessionListRowsByServerId;
                        const prevOtherRows = prevRowsByServer[homeB]!;
                        const nextOtherRows = markChangedStorageKeys(
                            {
                                ...prevOtherRows,
                                S9: {
                                    ...prevOtherRows.S9!,
                                    seq: tick + 50,
                                    updatedAt: now + tick * 200,
                                    activeAt: now + tick * 200,
                                },
                            },
                            prevOtherRows,
                            ['S9'],
                        );
                        const nextRowsByServer = markChangedStorageKeys(
                            { ...prevRowsByServer, [homeB]: nextOtherRows },
                            prevRowsByServer,
                            [homeB],
                        );
                        const prevIndexByServer = state.sessionListIndexByServerId;
                        const nextOtherIndex = [...(prevIndexByServer[homeB] ?? homeBIndex)];
                        const nextIndexByServer = markChangedStorageKeys(
                            { ...prevIndexByServer, [homeB]: nextOtherIndex },
                            prevIndexByServer,
                            [homeB],
                        );
                        storage.setState({
                            sessionListRowsByServerId: nextRowsByServer,
                            sessionListIndexByServerId: nextIndexByServer,
                        });
                    });
                }

                const otherHomeMetrics = {
                    destBodyS1: countRouteCalls('S1'),
                    destBodyS2: countRouteCalls('S2'),
                    destBodyUnloaded: countRouteCalls('S_unloaded'),
                    shellTitleS1: countTitleCalls('S1'),
                    shellTitleS2: countTitleCalls('S2'),
                    shellTitleUntitled: countTitleCalls('S_untitled'),
                    shellTitleUnloaded: countTitleCalls('S_unloaded'),
                    transcriptIdentity: countListSessionLookupCalls('S_identity'),
                    transcriptRefIdentities: countListSessionLookupCalls('S_ref'),
                    sideChatMinimizedStatus: countRowLookupCalls('S_sidechat'),
                    s1Renders: observed.s1ShellRenders - s1RendersBeforeOtherHome,
                    s2Renders: observed.s2ShellRenders - s2RendersBeforeOtherHome,
                };
                console.info(`W102_1_OTHER_HOME_METRICS ${JSON.stringify(otherHomeMetrics)}`);

                // =========================================================================
                // MUTATION 1: Own row change (S1 on home-a, plus S_ref & S_sidechat)
                // =========================================================================
                resetSpies();
                const s1RendersBeforeOwn = observed.s1ShellRenders;
                const s2RendersBeforeOwn = observed.s2ShellRenders;

                await act(async () => {
                    const state = storage.getState();
                    const prevSessions = state.sessions;
                    const updatedS1 = {
                        ...prevSessions.S1!,
                        metadataVersion: prevSessions.S1!.metadataVersion + 1,
                        metadata: {
                            ...prevSessions.S1!.metadata!,
                            summary: { text: 'Split Pane One Renamed', updatedAt: 200 },
                        },
                    };
                    const nextSessions = markChangedStorageKeys(
                        { ...prevSessions, S1: updatedS1 },
                        prevSessions,
                        ['S1'],
                    );
                    storage.setState({ sessions: nextSessions });
                });

                const ownRowMetrics = {
                    destBodyS1: countRouteCalls('S1'),
                    destBodyS2: countRouteCalls('S2'),
                    shellTitleS1: countTitleCalls('S1'),
                    shellTitleS2: countTitleCalls('S2'),
                    s1Renders: observed.s1ShellRenders - s1RendersBeforeOwn,
                    s2Renders: observed.s2ShellRenders - s2RendersBeforeOwn,
                };
                console.info(`W102_1_OWN_ROW_METRICS ${JSON.stringify(ownRowMetrics)}`);

                expect(observed.s1ShellName).toBe('Split Pane One Renamed');
                expect(ownRowMetrics.s1Renders).toBe(1);
                expect(ownRowMetrics.s2Renders).toBe(0);

                // SideChatMinimizedStatus own-row change: thinking -> false clears working label.
                await act(async () => {
                    const state = storage.getState();
                    const prevRowsByServer = state.sessionListRowsByServerId;
                    const prevHomeRows = prevRowsByServer[homeA]!;
                    const nextHomeRows = markChangedStorageKeys(
                        {
                            ...prevHomeRows,
                            S_sidechat: { ...prevHomeRows.S_sidechat!, thinking: false, thinkingAt: now + 500 },
                        },
                        prevHomeRows,
                        ['S_sidechat'],
                    );
                    storage.setState({
                        sessionListRowsByServerId: markChangedStorageKeys(
                            { ...prevRowsByServer, [homeA]: nextHomeRows },
                            prevRowsByServer,
                            [homeA],
                        ),
                    });
                });
                expect(JSON.stringify(screen.tree.toJSON())).not.toContain(t('status.working'));

                // Transcript identity own-row update on home-a flows immediately.
                await act(async () => {
                    const state = storage.getState();
                    const prevRowsByServer = state.sessionListRowsByServerId;
                    const prevHomeRows = prevRowsByServer[homeA]!;
                    const nextHomeRows = markChangedStorageKeys(
                        {
                            ...prevHomeRows,
                            S_identity: {
                                ...prevHomeRows.S_identity!,
                                metadata: { ...prevHomeRows.S_identity!.metadata!, name: 'Quoted Origin Updated' },
                            },
                            S_ref: {
                                ...prevHomeRows.S_ref!,
                                metadata: { ...prevHomeRows.S_ref!.metadata!, name: 'Inline Ref Updated' },
                            },
                        },
                        prevHomeRows,
                        ['S_identity', 'S_ref'],
                    );
                    storage.setState({
                        sessionListRowsByServerId: markChangedStorageKeys(
                            { ...prevRowsByServer, [homeA]: nextHomeRows },
                            prevRowsByServer,
                            [homeA],
                        ),
                    });
                });
                expect(observed.identity?.name).toBe('Quoted Origin Updated');
                expect(observed.refIdentities[0]?.title).toBe('Inline Ref Updated');

                // =========================================================================
                // UNRELATED STORE WRITES & NULL-SERVERID LIST-CACHE TITLE PARITY
                // =========================================================================
                resetSpies();
                const identityRendersBeforeUnrelated = observed.identityRenders;
                const nullServerRendersBeforeUnrelated = observed.nullServerIdentityRenders;
                for (let tick = 1; tick <= 5; tick += 1) {
                    await act(async () => {
                        const state = storage.getState();
                        const prevSessions = state.sessions;
                        const nextSessions = markChangedStorageKeys(
                            {
                                ...prevSessions,
                                S2: {
                                    ...prevSessions.S2!,
                                    seq: 200 + tick,
                                    activeAt: now + tick * 300,
                                },
                            },
                            prevSessions,
                            ['S2'],
                        );
                        storage.setState({
                            sessions: nextSessions,
                            endpointStatus: tick % 2 === 0 ? 'online' : 'connecting',
                            lastSyncAt: now + tick,
                        });
                    });
                }
                const unrelatedStoreMetrics = {
                    identityCalls: countListSessionLookupCalls('S_identity'),
                    identityRenders: observed.identityRenders - identityRendersBeforeUnrelated,
                    nullServerCalls: countListSessionLookupCalls('S_null_server'),
                    nullServerRenders: observed.nullServerIdentityRenders - nullServerRendersBeforeUnrelated,
                };

                // With serverId: null, a list-cache title update MUST still update useSessionDisplayNameSource / useTranscriptSessionIdentity.
                await act(async () => {
                    const state = storage.getState();
                    const prevRowsByServer = state.sessionListRowsByServerId;
                    const prevHomeRows = prevRowsByServer[homeA]!;
                    const nextHomeRows = markChangedStorageKeys(
                        {
                            ...prevHomeRows,
                            S_null_server: {
                                ...prevHomeRows.S_null_server!,
                                metadata: { ...prevHomeRows.S_null_server!.metadata!, name: 'Bare List Title Updated' },
                            },
                        },
                        prevHomeRows,
                        ['S_null_server'],
                    );
                    storage.setState({
                        sessionListRowsByServerId: markChangedStorageKeys(
                            { ...prevRowsByServer, [homeA]: nextHomeRows },
                            prevRowsByServer,
                            [homeA],
                        ),
                    });
                });
                expect(observed.nullServerIdentity?.name).toBe('Bare List Title Updated');

                // =========================================================================
                // TITLE FALLBACK PARITY (S_untitled -> row title arrival -> direct title detaches)
                // =========================================================================
                await act(async () => {
                    const state = storage.getState();
                    const prevRowsByServer = state.sessionListRowsByServerId;
                    const prevHomeRows = prevRowsByServer[homeA]!;
                    const nextHomeRows = markChangedStorageKeys(
                        {
                            ...prevHomeRows,
                            S_untitled: {
                                ...prevHomeRows.S_untitled!,
                                metadata: {
                                    ...prevHomeRows.S_untitled!.metadata!,
                                    summaryText: 'Row Hydrated Title',
                                },
                            },
                        },
                        prevHomeRows,
                        ['S_untitled'],
                    );
                    storage.setState({
                        sessionListRowsByServerId: markChangedStorageKeys(
                            { ...prevRowsByServer, [homeA]: nextHomeRows },
                            prevRowsByServer,
                            [homeA],
                        ),
                    });
                });
                expect(observed.sUntitledName).toBe('Row Hydrated Title');

                // Once S_untitled gets a direct title in state.sessions, it detaches from same-Home row ticks.
                await act(async () => {
                    const state = storage.getState();
                    const prevSessions = state.sessions;
                    const nextSessions = markChangedStorageKeys(
                        {
                            ...prevSessions,
                            S_untitled: {
                                ...prevSessions.S_untitled!,
                                metadataVersion: prevSessions.S_untitled!.metadataVersion + 1,
                                metadata: {
                                    ...prevSessions.S_untitled!.metadata!,
                                    summary: { text: 'Direct Summary Title', updatedAt: 400 },
                                },
                            },
                        },
                        prevSessions,
                        ['S_untitled'],
                    );
                    storage.setState({ sessions: nextSessions });
                });
                expect(observed.sUntitledName).toBe('Direct Summary Title');

                resetSpies();
                for (let tick = 1; tick <= 5; tick += 1) {
                    await act(async () => {
                        const state = storage.getState();
                        const prevRowsByServer = state.sessionListRowsByServerId;
                        const prevHomeRows = prevRowsByServer[homeA]!;
                        const nextHomeRows = markChangedStorageKeys(
                            { ...prevHomeRows, S3: { ...prevHomeRows.S3!, seq: 100 + tick } },
                            prevHomeRows,
                            ['S3'],
                        );
                        storage.setState({
                            sessionListRowsByServerId: markChangedStorageKeys(
                                { ...prevRowsByServer, [homeA]: nextHomeRows },
                                prevRowsByServer,
                                [homeA],
                            ),
                        });
                    });
                }
                const postDirectTitleUntitledCalls = countTitleCalls('S_untitled');
                console.info(`W102_1_POST_DIRECT_TITLE_UNTITLED_CALLS=${postDirectTitleUntitledCalls}`);

                // =========================================================================
                // DELETED-TRANSCRIPT PARITY (S1 deleted & S_ref retired on home-b vs home-a)
                // =========================================================================
                await act(async () => {
                    const state = storage.getState();
                    const { S1: _removedSession, ...remainingSessions } = state.sessions;
                    const prevHomeRows = state.sessionListRowsByServerId[homeA]!;
                    const { S1: _removedRow, ...remainingHomeRows } = prevHomeRows;
                    storage.setState({
                        sessions: markChangedStorageKeys(remainingSessions, state.sessions, ['S1']),
                        sessionListRowsByServerId: markChangedStorageKeys(
                            { ...state.sessionListRowsByServerId, [homeA]: remainingHomeRows },
                            state.sessionListRowsByServerId,
                            [homeA],
                        ),
                        deletedSessionIds: {
                            ...state.deletedSessionIds,
                            S1: homeA,
                            S_ref: homeB, // retiring on ANOTHER Home must NOT mark homeA's S_ref deleted
                        },
                    });
                });
                expect(observed.s1ShellSession).toBeNull();
                expect(observed.refIdentities).toEqual([
                    { title: 'Inline Ref Updated', agentId: null, deleted: false },
                    { title: null, agentId: null, deleted: true },
                ]);

                // =========================================================================
                // STRICT COST CONTRACT ASSERTIONS (RED on HEAD -> GREEN with W102-1 patch)
                // =========================================================================
                // Same-Home unrelated S3 ticks: hydrated SessionDestinationBody & titled useSessionViewShellSession = 0!
                expect(sameHomeMetrics.destBodyS1).toBe(0);
                expect(sameHomeMetrics.destBodyS2).toBe(0);
                expect(sameHomeMetrics.shellTitleS1).toBe(0);
                expect(sameHomeMetrics.shellTitleS2).toBe(0);
                expect(sameHomeMetrics.shellTitleProbe).toBe(0);
                expect(sameHomeMetrics.shellRowLookupProbe).toBe(0);
                expect(sameHomeMetrics.sideChatRowLookups).toBe(0);

                // Other-Home unrelated S9 ticks: ALL 4 owners (including untitled & unloaded fallbacks) = 0!
                expect(otherHomeMetrics.destBodyS1).toBe(0);
                expect(otherHomeMetrics.destBodyS2).toBe(0);
                expect(otherHomeMetrics.destBodyUnloaded).toBe(0);
                expect(otherHomeMetrics.shellTitleS1).toBe(0);
                expect(otherHomeMetrics.shellTitleS2).toBe(0);
                expect(otherHomeMetrics.shellTitleUntitled).toBe(0);
                expect(otherHomeMetrics.shellTitleUnloaded).toBe(0);
                expect(otherHomeMetrics.transcriptIdentity).toBe(0);
                expect(otherHomeMetrics.transcriptRefIdentities).toBe(0);
                expect(otherHomeMetrics.sideChatMinimizedStatus).toBe(0);

                // Post-direct-title untitled session detached from same-Home row ticks!
                expect(postDirectTitleUntitledCalls).toBe(0);

                // Unrelated sessions[S2] + endpointStatus/lastSyncAt writes cause 0 wakes and 0 renders on both qualified & null-serverId display-name hooks!
                expect(unrelatedStoreMetrics.identityCalls).toBe(0);
                expect(unrelatedStoreMetrics.identityRenders).toBe(0);
                expect(unrelatedStoreMetrics.nullServerCalls).toBe(0);
                expect(unrelatedStoreMetrics.nullServerRenders).toBe(0);
            } finally {
                await screen.unmount();
            }
        });
    });
});
