import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createSessionFixture, renderHook, renderScreen, standardCleanup } from '@/dev/testkit';
import { InjectedAuthProvider } from '@/auth/context/AuthContext';
import { AppPaneProvider, useAppPaneContext } from '@/components/appShell/panes/AppPaneProvider';
import { createWorkspaceFileDetailsTab } from '@/components/appShell/panes/details/fileDetailsTab';
import { DestinationInstanceHost } from '@/components/appShell/workspace/DestinationInstanceHost';
import { AppShellPluginUiProjectionValueProvider } from '@/components/appShell/plugins/AppShellPluginUiProjection';
import {
    RightSidebarActionsContext,
    useRightSidebarTabAvailable,
    type RightSidebarActions,
} from '@/components/appShell/rightSidebar/rightSidebarActions';
import { KeyboardShortcutProvider } from '@/keyboard/KeyboardShortcutProvider';
import { storage } from '@/sync/domains/state/storage';
import { createSessionPaneScopeId } from '@/components/sessions/panes/sessionPaneScopeId';
import { installSessionOpsNetworkBoundary } from '@/dev/testkit/harness/sessionOpsNetworkBoundary';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import type { ToolCall } from '@happier-dev/session-core/messages';

vi.mock('socket.io-client', async (importOriginal) => (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock({
    Platform: { OS: 'web' },
    useWindowDimensions: () => ({ width: 1440, height: 900, scale: 1, fontScale: 1 }),
    Dimensions: { get: () => ({ width: 1440, height: 900, scale: 1, fontScale: 1 }) },
}));
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({
    pathname: () => '/session/s-tr',
}).module);
vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock({ translate: (key) => key }));
vi.mock('@expo/vector-icons', async () => (await import('@/dev/testkit/mocks/icons')).createExpoVectorIconsMock());
vi.mock('expo-image', () => ({ Image: 'Image' }));

const network = await installSessionOpsNetworkBoundary();
afterAll(() => network.dispose());
await loadSyncSingletonForTests();
// The host loads the Session scope lazily; without it the first commit is still empty.
await import('@/components/sessions/viewer/SessionViewerDestinationScope');

const { AppSessionTranscriptSourceProvider } = await import('@/components/sessions/transcript/source/appSessionTranscriptSource');

import {
    AppScopeRightSidebarActionRail,
    AppScopeRightSidebarProvider,
} from './AppScopeRightSidebar';
import { useTrackAgentEdits } from '@/components/sessions/files/track/useTrackAgentEdits';
import { useTerminalJumpShortcut } from '@/components/sessions/terminal/jump/useTerminalJumpShortcut';
import { useResolveSessionCompanionPlacementForDensity } from '@/components/sessions/companion/layout/useSessionCompanionPlacement';
import { useSessionWorkOpeners } from '@/components/sessions/work/useSessionWorkOpeners';
import { SessionReportsChip } from '@/components/sessions/transcript/SessionReportsChip';
import { TranscriptCodeAskControls } from '@/components/sessions/transcript/messageSelection/TranscriptCodeAskControls';
import { BrowserActionResultReference } from '@/components/sessions/transcript/references/BrowserActionResultReference';
import { WorkerUpdateCard } from '@/components/sessions/work/WorkerUpdateCard';
import { TerminalAskSelectionControls } from '@/components/terminal/embedded/TerminalAskSelectionControls';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const originalStorageState = storage.getState();

function installMinimalDomGlobals() {
    const prevWindow = (globalThis as Record<string, unknown>).window;
    const prevDocument = (globalThis as Record<string, unknown>).document;
    const fakeTarget = {
        addEventListener: () => {},
        removeEventListener: () => {},
    };
    if (typeof prevWindow === 'undefined') {
        (globalThis as Record<string, unknown>).window = {
            ...fakeTarget,
            getSelection: () => null,
        };
    }
    if (typeof prevDocument === 'undefined') {
        (globalThis as Record<string, unknown>).document = {
            ...fakeTarget,
            activeElement: null,
            getElementById: () => null,
            createElement: () => ({}),
            head: { appendChild: () => {} },
        };
    }
    return () => {
        if (typeof prevWindow === 'undefined') delete (globalThis as Record<string, unknown>).window;
        if (typeof prevDocument === 'undefined') delete (globalThis as Record<string, unknown>).document;
    };
}

afterEach(async () => {
    vi.restoreAllMocks();
    storage.setState(originalStorageState, true);
    await standardCleanup();
});

function createPaneDispatchHarness() {
    let dispatchRef: ReturnType<typeof useAppPaneContext>['dispatch'] | null = null;
    function DispatchCapture() {
        dispatchRef = useAppPaneContext((value) => value.dispatch);
        return null;
    }
    return {
        DispatchCapture,
        dispatch: (action: Parameters<ReturnType<typeof useAppPaneContext>['dispatch']>[0]) => {
            if (!dispatchRef) throw new Error('AppPaneProvider not mounted');
            return dispatchRef(action);
        },
    };
}

describe('W30-G pane subscription & shell isolation cost contracts', () => {
    let homeId: string;
    beforeEach(async () => {
        homeId = (await network.addHome('https://pane-cost.test', 'viewer')).id;
    });

    it('AppScopeRightSidebarProvider and ActionRail do 0 commits on unrelated details/bottom/main pane mutations', async () => {
        const scopeId = 'app';
        const harness = createPaneDispatchHarness();
        const actionsOwnerRef: React.MutableRefObject<RightSidebarActions | null> = { current: null };
        let providerAndRailCommits = 0;

        function TabAvailSpy() {
            useRightSidebarTabAvailable('plugin:demo:panel');
            return null;
        }

        const projectionValue = {
            pluginUiProjection: null,
            pluginBrowserProjection: null,
            phase: 'current' as const,
            interactionEnabled: true,
            machineId: 'machine-1',
            serverId: 'server-1',
            platform: 'web' as const,
            accountLifetime: null,
            clientExecutableActivation: { status: 'ready' as const },
            reloadClientExecutables: () => {},
            reloadConnectedAccountProjection: () => {},
        };

        await renderScreen(
            <AppPaneProvider>
                <harness.DispatchCapture />
                <AppShellPluginUiProjectionValueProvider value={projectionValue}>
                    <RightSidebarActionsContext.Provider value={actionsOwnerRef}>
                        <React.Profiler
                            id="app-rail-provider"
                            onRender={() => { providerAndRailCommits += 1; }}
                        >
                            <AppScopeRightSidebarProvider scopeId={scopeId}>
                                <AppScopeRightSidebarActionRail scopeId={scopeId} />
                                <TabAvailSpy />
                            </AppScopeRightSidebarProvider>
                        </React.Profiler>
                    </RightSidebarActionsContext.Provider>
                </AppShellPluginUiProjectionValueProvider>
            </AppPaneProvider>,
        );

        await act(async () => {
            harness.dispatch({
                type: 'openDetailsTab',
                scopeId,
                tab: createWorkspaceFileDetailsTab('src/app.ts'),
                openAs: 'pinned',
            });
        });

        providerAndRailCommits = 0;

        await act(async () => { harness.dispatch({ type: 'patchDetailsTabState', scopeId, tabKey: 'file:src/app.ts', patch: { scrollTop: 100 } }); });
        await act(async () => { harness.dispatch({ type: 'patchDetailsTabState', scopeId, tabKey: 'file:src/app.ts', patch: { scrollTop: 200 } }); });
        await act(async () => { harness.dispatch({ type: 'openBottom', scopeId, tabId: 'terminal' }); });
        await act(async () => { harness.dispatch({ type: 'setBottomTabState', scopeId, tabId: 'terminal', nextState: { tick: 1 } }); });
        await act(async () => { harness.dispatch({ type: 'setMainTab', scopeId, tabId: 'chat' }); });
        await act(async () => { harness.dispatch({ type: 'setRightTabState', scopeId, tabId: 'other', nextState: { scroll: 42 } }); });

        expect(providerAndRailCommits).toBe(0);

        // Real control: opening the right sidebar updates the provider & action rail.
        await act(async () => { harness.dispatch({ type: 'openRight', scopeId, tabId: 'plugin-tab' }); });
        expect(providerAndRailCommits).toBeGreaterThanOrEqual(1);
    });

    it('useTrackAgentEdits does 0 renders on right/bottom/details-tabState mutations and still tracks active/preview file path changes', async () => {
        const scopeId = 'session:track-cost';
        const harness = createPaneDispatchHarness();
        const writes = new Map();
        const dirtyPaths = new Set<string>();
        const openFile = vi.fn();
        const revealRegion = vi.fn();
        let hookRenders = 0;

        const hook = await renderHook(
            () => {
                hookRenders += 1;
                return useTrackAgentEdits({
                    scopeId,
                    sessionAddress: { serverId: 'home-1', sessionId: 's-1' },
                    active: false,
                    sessionActive: true,
                    writes,
                    dirtyPaths,
                    reducedMotion: false,
                    revealRegion,
                    openFile,
                });
            },
            {
                wrapper: ({ children }) => React.createElement(
                    AppPaneProvider,
                    null,
                    React.createElement(harness.DispatchCapture),
                    children,
                ),
            },
        );

        await act(async () => {
            harness.dispatch({
                type: 'openDetailsTab',
                scopeId,
                tab: createWorkspaceFileDetailsTab('src/index.ts'),
                openAs: 'preview',
            });
        });

        hookRenders = 0;

        await act(async () => { harness.dispatch({ type: 'openRight', scopeId, tabId: 'files' }); });
        await act(async () => { harness.dispatch({ type: 'setRightTab', scopeId, tabId: 'git' }); });
        await act(async () => { harness.dispatch({ type: 'openBottom', scopeId, tabId: 'terminal' }); });
        await act(async () => { harness.dispatch({ type: 'setBottomTabState', scopeId, tabId: 'terminal', nextState: { tick: 2 } }); });
        await act(async () => { harness.dispatch({ type: 'patchDetailsTabState', scopeId, tabKey: 'file:src/index.ts', patch: { scrollTop: 55 } }); });
        await act(async () => { harness.dispatch({ type: 'patchDetailsTabState', scopeId, tabKey: 'file:src/index.ts', patch: { scrollTop: 95 } }); });

        expect(hookRenders).toBe(0);

        await act(async () => {
            harness.dispatch({
                type: 'openDetailsTab',
                scopeId,
                tab: createWorkspaceFileDetailsTab('src/next.ts'),
                openAs: 'preview',
            });
        });
        expect(hookRenders).toBeGreaterThanOrEqual(1);
        await hook.unmount();
    });

    it('useTerminalJumpShortcut does 0 renders on details/right/bottom-tabState mutations', async () => {
        const restoreDom = installMinimalDomGlobals();
        try {
            const scopeId = 'session:s-term';
            const harness = createPaneDispatchHarness();
            let hookRenders = 0;

            const hook = await renderHook(
                () => {
                    hookRenders += 1;
                    useTerminalJumpShortcut(scopeId);
                },
                {
                    wrapper: ({ children }) => (
                        <InjectedAuthProvider credentials={null}><KeyboardShortcutProvider handlers={{}}>
                            <AppPaneProvider>
                                <harness.DispatchCapture />
                                <DestinationInstanceHost
                                    tabId="t1"
                                    ref={{ kind: 'session', params: { id: 's-term', serverId: homeId } }}
                                    pathname="/session/s-term"
                                    focused
                                    visible
                                    navigation={{ push: () => {}, replace: () => {}, back: () => {} }}
                                >
                                    {children}
                                </DestinationInstanceHost>
                            </AppPaneProvider>
                        </KeyboardShortcutProvider></InjectedAuthProvider>
                    ),
                },
            );

            await act(async () => {
                harness.dispatch({
                    type: 'openDetailsTab',
                    scopeId,
                    tab: createWorkspaceFileDetailsTab('src/a.ts'),
                    openAs: 'pinned',
                });
            });

            hookRenders = 0;

            await act(async () => { harness.dispatch({ type: 'openRight', scopeId, tabId: 'files' }); });
            await act(async () => { harness.dispatch({ type: 'setRightTab', scopeId, tabId: 'git' }); });
            await act(async () => { harness.dispatch({ type: 'patchDetailsTabState', scopeId, tabKey: 'file:src/a.ts', patch: { scrollTop: 10 } }); });
            await act(async () => { harness.dispatch({ type: 'setBottomTabState', scopeId, tabId: 'terminal', nextState: { tick: 1 } }); });
            await act(async () => { harness.dispatch({ type: 'setMainTab', scopeId, tabId: 'chat' }); });

            expect(hookRenders).toBe(0);

            await act(async () => {
                harness.dispatch({ type: 'openBottom', scopeId, tabId: 'terminal' });
            });
            expect(hookRenders).toBeGreaterThanOrEqual(1);
            await hook.unmount();
        } finally {
            restoreDom();
        }
    });

    it('useResolveSessionCompanionPlacementForDensity does 0 renders on details/non-companion-right/bottom-tabState mutations', async () => {
        const scopeId = 'session:s-comp';
        const harness = createPaneDispatchHarness();
        let hookRenders = 0;

        const hook = await renderHook(
            () => {
                hookRenders += 1;
                return useResolveSessionCompanionPlacementForDensity(
                    { sessionId: 's-comp', serverId: 'home-1', paneScopeId: scopeId },
                    'compact',
                );
            },
            {
                wrapper: ({ children }) => React.createElement(
                    AppPaneProvider,
                    null,
                    React.createElement(harness.DispatchCapture),
                    children,
                ),
            },
        );

        await act(async () => {
            harness.dispatch({
                type: 'openDetailsTab',
                scopeId,
                tab: createWorkspaceFileDetailsTab('src/b.ts'),
                openAs: 'pinned',
            });
        });

        hookRenders = 0;

        await act(async () => { harness.dispatch({ type: 'openRight', scopeId, tabId: 'files' }); });
        await act(async () => { harness.dispatch({ type: 'setRightTab', scopeId, tabId: 'git' }); });
        await act(async () => { harness.dispatch({ type: 'setRightTabState', scopeId, tabId: 'git', nextState: { filter: 'modified' } }); });
        await act(async () => { harness.dispatch({ type: 'patchDetailsTabState', scopeId, tabKey: 'file:src/b.ts', patch: { scrollTop: 120 } }); });
        await act(async () => { harness.dispatch({ type: 'setBottomTabState', scopeId, tabId: 'terminal', nextState: { tick: 3 } }); });
        await act(async () => { harness.dispatch({ type: 'setMainTab', scopeId, tabId: 'chat' }); });

        expect(hookRenders).toBe(0);

        await act(async () => {
            harness.dispatch({ type: 'openRight', scopeId, tabId: 'companion' });
        });
        expect(hookRenders).toBeGreaterThanOrEqual(1);
        await hook.unmount();
    });

    it('useSessionWorkOpeners does 0 renders and keeps callback identity stable across pane mutations', async () => {
        const scopeId = 'session:lead-cost';
        const harness = createPaneDispatchHarness();
        let hookRenders = 0;
        const subagents: never[] = [];

        const hook = await renderHook(
            () => {
                hookRenders += 1;
                return useSessionWorkOpeners({
                    sessionId: 'lead-cost',
                    serverId: homeId,
                    scopeId,
                    subagents,
                });
            },
            {
                wrapper: ({ children }) => (
                    <InjectedAuthProvider credentials={null}><AppPaneProvider>
                        <harness.DispatchCapture />
                        <DestinationInstanceHost
                            tabId="lead-cost"
                            ref={{ kind: 'session', params: { id: 'lead-cost', serverId: homeId } }}
                            pathname="/session/lead-cost"
                            focused
                            visible
                            navigation={{ push: () => {}, replace: () => {}, back: () => {} }}
                        >
                            {children}
                        </DestinationInstanceHost>
                    </AppPaneProvider></InjectedAuthProvider>
                ),
            },
        );

        const initialOpenItem = hook.getCurrent().openItem;
        const initialOpenSubagentPreview = hook.getCurrent().openSubagentPreview;
        hookRenders = 0;

        await act(async () => { harness.dispatch({ type: 'openRight', scopeId, tabId: 'files' }); });
        await act(async () => {
            harness.dispatch({
                type: 'openDetailsTab',
                scopeId,
                tab: createWorkspaceFileDetailsTab('src/c.ts'),
                openAs: 'pinned',
            });
        });
        await act(async () => { harness.dispatch({ type: 'patchDetailsTabState', scopeId, tabKey: 'file:src/c.ts', patch: { scrollTop: 300 } }); });
        await act(async () => { harness.dispatch({ type: 'openBottom', scopeId, tabId: 'terminal' }); });

        expect(hookRenders).toBe(0);
        expect(hook.getCurrent().openItem).toBe(initialOpenItem);
        expect(hook.getCurrent().openSubagentPreview).toBe(initialOpenSubagentPreview);
        await hook.unmount();
    });

    it('TranscriptCodeAskControls, TerminalAskSelectionControls, SessionReportsChip, BrowserActionResultReference, and WorkerUpdateCard do 0 commits on pane mutations', async () => {
        const restoreDom = installMinimalDomGlobals();
        try {
            const sessionId = 's-tr';
            const serverId = 'srv-1';
            const scopeId = createSessionPaneScopeId(sessionId, serverId);
            const harness = createPaneDispatchHarness();

            const sessionFixture = createSessionFixture({
                id: sessionId,
                serverId,
                managedSessions: { total: 3, working: 3, needsYou: 0, stalled: 0, finished: 0, attentionPrimary: null },
            });
            storage.getState().applySessions([sessionFixture]);

            const browserTool = {
                name: 'mcp__happier__action_execute',
                state: 'completed',
                input: {
                    actionId: 'browser.view.open',
                    input: {
                        browserSessionId: 'bs-1',
                        viewId: 'bv-1',
                        target: { kind: 'externalUrl', targetId: 't-1', url: 'https://example.com' },
                    },
                },
                createdAt: 1,
                startedAt: 1,
                completedAt: 2,
                description: null,
                result: null,
            } as unknown as ToolCall;

            const terminalRef = { current: null };
            const subscribeSelection = () => () => {};

            let askCommits = 0;
            let terminalAskCommits = 0;
            let reportsCommits = 0;
            let browserRefCommits = 0;
            let workerCardCommits = 0;

            const screen = await renderScreen(
                <AppPaneProvider>
                    <harness.DispatchCapture />
                    <AppSessionTranscriptSourceProvider sessionId={sessionId} serverId={serverId}>
                        <React.Profiler id="ask" onRender={() => { askCommits += 1; }}>
                            <TranscriptCodeAskControls
                                sessionId={sessionId}
                                serverId={serverId}
                                scopeId={scopeId}
                                active
                            />
                        </React.Profiler>
                        <React.Profiler id="terminal-ask" onRender={() => { terminalAskCommits += 1; }}>
                            <TerminalAskSelectionControls
                                target={{
                                    scopeId,
                                    workspaceScope: { serverId, machineId: 'm-1', rootPath: '/repo' },
                                    sessionId,
                                }}
                                terminalRef={terminalRef}
                                subscribeSelection={subscribeSelection}
                                active
                            />
                        </React.Profiler>
                        <React.Profiler id="reports" onRender={() => { reportsCommits += 1; }}>
                            <SessionReportsChip sessionId={sessionId} serverId={serverId} />
                        </React.Profiler>
                        <React.Profiler id="browser-ref" onRender={() => { browserRefCommits += 1; }}>
                            <BrowserActionResultReference
                                sessionId={sessionId}
                                serverId={serverId}
                                tool={browserTool}
                            />
                        </React.Profiler>
                        <React.Profiler id="worker-card" onRender={() => { workerCardCommits += 1; }}>
                            <WorkerUpdateCard
                                update={{
                                    v: 1,
                                    workerKind: 'session',
                                    workerId: 'worker-child-1',
                                    ownerState: 'needs_input',
                                    wake: 'needs_you',
                                    headline: 'Waiting for approval',
                                    result: 'Needs confirmation',
                                    canInspect: true,
                                    transcriptPointer: { kind: 'session', sessionId: 'worker-child-1' },
                                    deliverables: [],
                                } as never}
                                serverId={serverId}
                            />
                        </React.Profiler>
                    </AppSessionTranscriptSourceProvider>
                </AppPaneProvider>,
            );

            expect(screen.findByTestId('transcript-session-reports-chip')).not.toBeNull();
            expect(screen.findByTestId('worker-update-peek')).not.toBeNull();

            askCommits = 0;
            terminalAskCommits = 0;
            reportsCommits = 0;
            browserRefCommits = 0;
            workerCardCommits = 0;

            await act(async () => { harness.dispatch({ type: 'openRight', scopeId, tabId: 'files' }); });
            await act(async () => {
                harness.dispatch({
                    type: 'openDetailsTab',
                    scopeId,
                    tab: createWorkspaceFileDetailsTab('src/d.ts'),
                    openAs: 'pinned',
                });
            });
            await act(async () => { harness.dispatch({ type: 'patchDetailsTabState', scopeId, tabKey: 'file:src/d.ts', patch: { scrollTop: 99 } }); });
            await act(async () => { harness.dispatch({ type: 'openBottom', scopeId, tabId: 'terminal' }); });
            await act(async () => { harness.dispatch({ type: 'setMainTab', scopeId, tabId: 'chat' }); });

            expect(askCommits).toBe(0);
            expect(terminalAskCommits).toBe(0);
            expect(reportsCommits).toBe(0);
            expect(browserRefCommits).toBe(0);
            expect(workerCardCommits).toBe(0);
        } finally {
            restoreDom();
        }
    });
});
