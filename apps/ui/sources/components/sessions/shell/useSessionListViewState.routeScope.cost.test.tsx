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
    reset: () => {
        capturedSelection.sessionId = null;
        capturedSelection.bodyCommits = 0;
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
    SessionListVirtualizedContent: function MockSessionListVirtualizedContent() {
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
});
