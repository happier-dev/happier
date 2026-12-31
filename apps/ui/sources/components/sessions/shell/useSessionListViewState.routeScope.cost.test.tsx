// @vitest-environment jsdom
import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import type { WorkspaceNavigationContextValue } from '@/components/appShell/workspace/WorkspaceNavigationContext';
import type { WorkspaceState } from '@/components/appShell/workspace/workspaceState';
import type { SessionListIndexItem } from '@/sync/domains/sessionList/sessionListIndex';
import type { VisibleSessionListPaneState } from '@/hooks/session/useVisibleSessionListPaneState';
import { installSessionShellCommonModuleMocks } from './sessionShellTestHelpers';
import type { SessionListAttentionInteraction } from './useSessionListAttentionInteraction';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const capturedSelection = vi.hoisted(() => ({
    sessionId: null as string | null,
    bodyCommits: 0,
    nodes: [] as ReadonlyArray<{ id?: string; kind?: string; rowViewModel?: { sessionId?: string } | null; olderSessions?: { groupKey: string; count: number; expanded: boolean } }>,
    reset: () => {
        capturedSelection.sessionId = null;
        capturedSelection.bodyCommits = 0;
        capturedSelection.nodes = [];
    },
}));

installSessionShellCommonModuleMocks({
    router: async () => {
        const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
        return createExpoRouterMock({ pathname: '/session/s1' }).module;
    },
    text: async () => {
        const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
        return createTextModuleMock({ translate: (key) => key });
    },
});

vi.mock('./sessionListVirtualizedContent', () => ({
    SessionListVirtualizedContent: function MockSessionListVirtualizedContent(props: { nodes?: typeof capturedSelection.nodes }) {
        capturedSelection.nodes = props.nodes ?? [];
        return React.createElement(React.Profiler, {
            id: 'sessions-list-virtualized-content',
            onRender: () => {
                capturedSelection.bodyCommits += 1;
            },
        });
    },
}));

vi.mock('./sessionListRowFacts', async (importOriginal) => {
    const actual = await importOriginal<typeof import('./sessionListRowFacts')>();
    return {
        ...actual,
        SessionListRowFactsProvider: (props: Readonly<{
            value: { selection: { sessionId: string | null } };
            children?: React.ReactNode;
        }>) => {
            capturedSelection.sessionId = props.value.selection.sessionId;
            return React.createElement(actual.SessionListRowFactsProvider, props as never);
        },
    };
});

vi.mock('@/auth/context/AuthContext', () => ({
    getCurrentAuth: () => null,
    useAuth: () => ({ refreshFromActiveServer: async () => undefined }),
    useOptionalAuth: () => null,
}));

const { UniversalSearchRuntimeProvider } = await import('@/components/appShell/search/UniversalSearchRuntimeContext');
const { WorkspaceNavigationProvider } = await import('@/components/appShell/workspace/WorkspaceNavigationContext');
const { createWorkspaceState } = await import('@/components/appShell/workspace/workspaceState');
const { SessionsListView } = await import('./SessionsList');
const { SessionListAttentionInteractionContext } = await import('./useSessionListAttentionInteraction');
const { storage } = await import('@/sync/domains/state/storage');
const {
    isAppliedActiveServerRuntimeAvailable,
    publishAppliedActiveServerRuntimeAvailability,
} = await import('@/sync/runtime/orchestration/appliedActiveServerRuntime');

const initialRuntimeAvailable = isAppliedActiveServerRuntimeAvailable();
const initialConnectionState = {
    endpointStatus: storage.getState().endpointStatus,
    endpointReason: storage.getState().endpointReason,
    socketStatus: storage.getState().socketStatus,
    syncError: storage.getState().syncError,
};

function sessionRow(sessionId: string): SessionListIndexItem {
    return {
        type: 'session',
        sessionId,
        serverId: 'server_a',
        groupKey: 'group-a',
        groupKind: 'date',
    };
}

const ORDERED_LIST: readonly SessionListIndexItem[] = Object.freeze([
    { type: 'header', title: 'Today', headerKind: 'date', groupKey: 'group-a', serverId: 'server_a' },
    sessionRow('s1'),
    sessionRow('s2'),
    sessionRow('s3'),
]);

const PANE_STATE: VisibleSessionListPaneState = Object.freeze({
    summary: { sessionsReady: true, sessionCount: 3 },
    visibleSessionListIndex: ORDERED_LIST,
    hasHiddenInactiveSessions: false,
    folderFeatureEnabledServerIds: [],
    showLoading: false,
    showEmptyState: false,
});

const SIDEBAR_OWNERSHIP = Object.freeze({
    ownerKey: 'sidebar',
    visible: true,
    dataActive: true,
    interactive: true,
});

const PHONE_OWNERSHIP = Object.freeze({
    ownerKey: 'phone-root',
    visible: true,
    dataActive: true,
    interactive: true,
});

const SEARCH_RUNTIME = Object.freeze({ open: () => {}, buildCommands: () => [] });

function createWorkspaceValue(): WorkspaceNavigationContextValue {
    const state: WorkspaceState = createWorkspaceState({
        id: 'tab:inactive',
        target: { kind: 'newTab', params: {} },
        pinned: false,
        preview: false,
    });
    return {
        active: false,
        state,
        canGoBack: false,
        canGoForward: false,
        openHref: () => false,
        activateTab: () => {},
        closeTab: () => {},
        closeTabs: () => {},
        dispatch: () => {},
        navigationForTab: () => ({
            push: () => {},
            replace: () => {},
            back: () => {},
        }),
        registerBackStep: () => () => {},
        back: () => {},
        forward: () => {},
    };
}

function createAttentionInteractionSpy(): Readonly<{
    interaction: SessionListAttentionInteraction;
    releaseKeyboard: ReturnType<typeof vi.fn>;
    reset: ReturnType<typeof vi.fn>;
}> {
    const releaseKeyboard = vi.fn();
    const reset = vi.fn();
    const interaction: SessionListAttentionInteraction = {
        subscribe: () => () => {},
        getSnapshot: () => false,
        setActivity: () => {},
        releaseKeyboard,
        reset,
        zoneProps: {
            onPointerEnter: () => {},
            onPointerLeave: () => {},
            onPointerDownCapture: () => {},
            onFocus: () => {},
            onBlur: () => {},
            onKeyDownCapture: () => {},
            onTouchStart: () => {},
            onTouchEnd: () => {},
            onTouchCancel: () => {},
        },
    };
    return { interaction, releaseKeyboard, reset };
}

describe('W7-6 useSessionListViewState route session-id scope cost contract', () => {
    beforeEach(() => {
        capturedSelection.reset();
    });

    afterEach(async () => {
        await standardCleanup();
        publishAppliedActiveServerRuntimeAvailability(initialRuntimeAvailable);
        storage.setState(initialConnectionState);
    });

    it('keeps sidebar SessionsListView at 0 Profiler commits across within-session sub-routes and non-session routes while updating selection on session switches and preserving releaseKeyboard parity', async () => {
        let commits = 0;
        const { interaction, releaseKeyboard } = createAttentionInteractionSpy();
        const workspaceValue = createWorkspaceValue();

        const MemoList = React.memo(function MemoList() {
            return (
                <SessionsListView
                    storageKind="all"
                    paneState={PANE_STATE}
                    surfaceOwnership={SIDEBAR_OWNERSHIP}
                />
            );
        });

        const profiled = (
            <UniversalSearchRuntimeProvider value={SEARCH_RUNTIME}>
                <SessionListAttentionInteractionContext.Provider value={interaction}>
                    <React.Profiler id="sessions-list-route-scope" onRender={() => { commits += 1; }}>
                        <MemoList />
                    </React.Profiler>
                </SessionListAttentionInteractionContext.Provider>
            </UniversalSearchRuntimeProvider>
        );

        const renderTree = (routePathname: string) => (
            <WorkspaceNavigationProvider value={workspaceValue} routePathname={routePathname}>
                {profiled}
            </WorkspaceNavigationProvider>
        );

        const screen = await renderScreen(renderTree('/session/s1'));
        expect(capturedSelection.sessionId).toBe('s1');
        expect(releaseKeyboard).toHaveBeenCalledTimes(1);

        // Within-session sub-route changes: 0 commits, selection stays 's1', releaseKeyboard fires on every transition.
        commits = 0;
        capturedSelection.bodyCommits = 0;
        releaseKeyboard.mockClear();
        for (const subRoute of ['/session/s1/details', '/session/s1/files', '/session/s1/terminal', '/session/s1']) {
            await screen.update(renderTree(subRoute));
        }
        expect(capturedSelection.bodyCommits).toBe(0);
        expect(commits).toBe(0);
        expect(capturedSelection.sessionId).toBe('s1');
        expect(releaseKeyboard).toHaveBeenCalledTimes(4);

        // Positive control 1: switching to a different session ID commits and updates selection immediately.
        commits = 0;
        capturedSelection.bodyCommits = 0;
        releaseKeyboard.mockClear();
        await screen.update(renderTree('/session/s2'));
        expect(capturedSelection.bodyCommits).toBeGreaterThanOrEqual(1);
        expect(commits).toBeGreaterThanOrEqual(1);
        expect(capturedSelection.sessionId).toBe('s2');
        expect(releaseKeyboard).toHaveBeenCalledTimes(1);

        // Leaving session routes clears selection once, then subsequent non-session navigations cause 0 commits.
        commits = 0;
        capturedSelection.bodyCommits = 0;
        releaseKeyboard.mockClear();
        await screen.update(renderTree('/settings/appearance'));
        expect(capturedSelection.bodyCommits).toBeGreaterThanOrEqual(1);
        expect(commits).toBeGreaterThanOrEqual(1);
        expect(capturedSelection.sessionId).toBeNull();
        expect(releaseKeyboard).toHaveBeenCalledTimes(1);

        commits = 0;
        capturedSelection.bodyCommits = 0;
        releaseKeyboard.mockClear();
        for (const nonSessionRoute of ['/projects', '/inbox', '/workflows', '/workflows/events', '/machines']) {
            await screen.update(renderTree(nonSessionRoute));
        }
        expect(capturedSelection.bodyCommits).toBe(0);
        expect(commits).toBe(0);
        expect(capturedSelection.sessionId).toBeNull();
        expect(releaseKeyboard).toHaveBeenCalledTimes(5);

        await screen.unmount();
    });

    it('skips workspace route re-renders when explicit options.pathname is supplied', async () => {
        let commits = 0;
        const { interaction, releaseKeyboard } = createAttentionInteractionSpy();
        const workspaceValue = createWorkspaceValue();

        const MemoPhoneList = React.memo(function MemoPhoneList() {
            return (
                <SessionsListView
                    storageKind="all"
                    paneState={PANE_STATE}
                    pathname="/"
                    surfaceOwnership={PHONE_OWNERSHIP}
                />
            );
        });

        const profiled = (
            <UniversalSearchRuntimeProvider value={SEARCH_RUNTIME}>
                <SessionListAttentionInteractionContext.Provider value={interaction}>
                    <React.Profiler id="sessions-list-explicit-pathname" onRender={() => { commits += 1; }}>
                        <MemoPhoneList />
                    </React.Profiler>
                </SessionListAttentionInteractionContext.Provider>
            </UniversalSearchRuntimeProvider>
        );

        const renderTree = (routePathname: string) => (
            <WorkspaceNavigationProvider value={workspaceValue} routePathname={routePathname}>
                {profiled}
            </WorkspaceNavigationProvider>
        );

        const screen = await renderScreen(renderTree('/session/s1'));
        commits = 0;
        capturedSelection.bodyCommits = 0;
        releaseKeyboard.mockClear();

        for (const routePathname of ['/session/s2', '/session/s3', '/settings/appearance']) {
            await screen.update(renderTree(routePathname));
        }
        expect(capturedSelection.bodyCommits).toBe(0);
        expect(commits).toBe(0);
        expect(releaseKeyboard).toHaveBeenCalledTimes(3);
        await screen.unmount();
    });

    it('skips root re-renders on active-session heartbeats while immediately releasing a newly running session from Older', async () => {
        const { act } = await import('react-test-renderer');
        const { createSessionFixture, createSessionViewerFixture } = await import('@/dev/testkit/fixtures/sessionFixtures');
        const { buildSessionListRenderableFromSession } = await import('@/sync/domains/session/listing/sessionListRenderable');

        const nowMs = Date.now();
        const oldAt = nowMs - 48 * 60 * 60 * 1_000;
        const makeRow = (id: string, active: boolean, updatedAt: number, thinking = false) =>
            buildSessionListRenderableFromSession(createSessionFixture({
                id,
                serverId: 'server_a',
                active,
                updatedAt,
                activeAt: updatedAt,
                presence: active ? 'online' : updatedAt,
                thinking,
                lastViewedSessionSeq: 1,
                viewer: createSessionViewerFixture(),
                ...(active ? {} : { latestTurnStatus: 'completed', latestTurnStatusObservedAt: oldAt, lastTurnCompletedAt: oldAt }),
                metadata: { path: `/repo/${id}`, host: 'box' } as never,
            }))!;

        const prevRowsByServer = storage.getState().sessionListRowsByServerId;
        const prevDelta = storage.getState().sessionListRenderableDelta;
        const prevRevision = prevDelta?.revision ?? 0;

        const fourList: readonly SessionListIndexItem[] = Object.freeze([
            { type: 'header', title: 'Main', headerKind: 'project', groupKey: 'project:main', serverId: 'server_a' },
            { type: 'session', sessionId: 's_active', serverId: 'server_a', groupKey: 'project:main', groupKind: 'project' },
            { type: 'session', sessionId: 's_old_1', serverId: 'server_a', groupKey: 'project:main', groupKind: 'project' },
            { type: 'session', sessionId: 's_old_2', serverId: 'server_a', groupKey: 'project:main', groupKind: 'project' },
            { type: 'session', sessionId: 's_old_3', serverId: 'server_a', groupKey: 'project:main', groupKind: 'project' },
        ]);
        const fourPaneState: VisibleSessionListPaneState = Object.freeze({
            summary: { sessionsReady: true, sessionCount: 4 },
            visibleSessionListIndex: fourList,
            hasHiddenInactiveSessions: false,
            folderFeatureEnabledServerIds: [],
            showLoading: false,
            showEmptyState: false,
        });

        try {
            let revision = prevRevision + 1;
            const rows: Record<string, ReturnType<typeof makeRow>> = {
                s_active: makeRow('s_active', true, nowMs),
                s_old_1: makeRow('s_old_1', false, oldAt),
                s_old_2: makeRow('s_old_2', false, oldAt),
                s_old_3: makeRow('s_old_3', false, oldAt),
            };
            storage.setState({
                sessionListRowsByServerId: { ...prevRowsByServer, server_a: { ...rows } },
                sessionListRenderableDelta: {
                    revision,
                    changedSessionIds: Object.keys(rows),
                    removedSessionIds: [],
                    rebuiltSessionListIndex: true,
                },
            });

            let commits = 0;
            const { interaction } = createAttentionInteractionSpy();
            const workspaceValue = createWorkspaceValue();

            const MemoList = React.memo(function MemoList() {
                return (
                    <SessionsListView
                        storageKind="all"
                        paneState={fourPaneState}
                        surfaceOwnership={SIDEBAR_OWNERSHIP}
                    />
                );
            });

            const screen = await renderScreen(
                <WorkspaceNavigationProvider value={workspaceValue} routePathname="/projects">
                    <UniversalSearchRuntimeProvider value={SEARCH_RUNTIME}>
                        <SessionListAttentionInteractionContext.Provider value={interaction}>
                            <React.Profiler id="sessions-list-la1" onRender={() => { commits += 1; }}>
                                <MemoList />
                            </React.Profiler>
                        </SessionListAttentionInteractionContext.Provider>
                    </UniversalSearchRuntimeProvider>
                </WorkspaceNavigationProvider>,
            );

            // Initially, the 3 settled >24h inactive rows are collapsed behind the Older disclosure.
            const hasVisibleRow = (id: string) => capturedSelection.nodes.some(
                (node) => node.kind === 'session' && (node.rowViewModel?.sessionId === id || (node.id?.includes(id) ?? false)),
            );
            const olderDisclosure = () => capturedSelection.nodes.find((node) => node.kind === 'older_sessions')?.olderSessions;
            expect(hasVisibleRow('s_active')).toBe(true);
            expect(hasVisibleRow('s_old_1')).toBe(false);
            expect(hasVisibleRow('s_old_2')).toBe(false);
            expect(hasVisibleRow('s_old_3')).toBe(false);
            expect(olderDisclosure()?.count).toBe(3);

            // Cost contract: 10 heartbeats on already-active s_active must cause 0 root commits.
            commits = 0;
            capturedSelection.bodyCommits = 0;
            for (let i = 1; i <= 10; i += 1) {
                revision += 1;
                rows.s_active = makeRow('s_active', true, nowMs + i * 1_000, i % 2 === 0);
                await act(async () => {
                    storage.setState({
                        sessionListRowsByServerId: { ...storage.getState().sessionListRowsByServerId, server_a: { ...rows } },
                        sessionListRenderableDelta: {
                            revision,
                            changedSessionIds: ['s_active'],
                            removedSessionIds: [],
                            rebuiltSessionListIndex: false,
                        },
                    });
                });
            }
            expect(commits).toBe(0);
            expect(capturedSelection.bodyCommits).toBe(0);

            // Behavioral invariant: when an Older session starts running, it leaves Older at once.
            revision += 1;
            rows.s_old_1 = makeRow('s_old_1', true, nowMs + 20_000);
            await act(async () => {
                storage.setState({
                    sessionListRowsByServerId: { ...storage.getState().sessionListRowsByServerId, server_a: { ...rows } },
                    sessionListRenderableDelta: {
                        revision,
                        changedSessionIds: ['s_old_1'],
                        removedSessionIds: [],
                        rebuiltSessionListIndex: false,
                    },
                });
            });
            expect(commits).toBeGreaterThanOrEqual(1);
            expect(hasVisibleRow('s_old_1')).toBe(true);
            expect(hasVisibleRow('s_old_2')).toBe(false);
            expect(hasVisibleRow('s_old_3')).toBe(false);
            expect(olderDisclosure()?.count).toBe(2);

            await screen.unmount();
        } finally {
            storage.setState({
                sessionListRowsByServerId: prevRowsByServer,
                sessionListRenderableDelta: prevDelta,
            });
        }
    });
});
