import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import {
    createMachineFixture,
    createSessionFixture,
    renderHook,
    renderScreen,
    standardCleanup,
} from '@/dev/testkit';
import { AppPaneProvider, useAppPaneContext } from '@/components/appShell/panes/AppPaneProvider';
import { createWorkspaceFileDetailsTab } from '@/components/appShell/panes/details/fileDetailsTab';
import { PanePresentationProvider } from '@/components/appShell/panes/panePresentation';
import { createSessionPaneScopeId } from '@/components/sessions/panes/sessionPaneScopeId';
import { SESSION_DETAILS_SCM_REVIEW_TAB_KEY } from '@/components/sessions/panes/details/sessionDetailsTabBuilders';
import { storage } from '@/sync/domains/state/storage';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { deleteServerFeaturesSnapshot, primeServerFeaturesSnapshot } from '@/sync/api/capabilities/serverFeaturesClient';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';

vi.mock('socket.io-client', async (importOriginal) =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal),
);
vi.mock('react-native', async () =>
    (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock({
        Platform: { OS: 'web' },
        useWindowDimensions: () => ({ width: 1440, height: 900, scale: 1, fontScale: 1 }),
        Dimensions: { get: () => ({ width: 1440, height: 900, scale: 1, fontScale: 1 }) },
    }),
);
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('expo-router', async () =>
    (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({
        pathname: () => '/session/s-w30n',
    }).module,
);
vi.mock('@/text', async () =>
    (await import('@/dev/testkit/mocks/text')).createTextModuleMock({ translate: (key) => key }),
);
vi.mock('@expo/vector-icons', async () => (await import('@/dev/testkit/mocks/icons')).createExpoVectorIconsMock());
vi.mock('expo-image', () => ({ Image: 'Image' }));
vi.mock('@/utils/platform/responsive', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@/utils/platform/responsive')>()),
    useDeviceType: () => 'desktop',
    getDeviceType: () => 'desktop',
}));

installDisconnectedServerSocketBoundary();
await loadSyncSingletonForTests();

import { SessionViewerScope } from './SessionViewerScope';
import { useOptionalSessionViewerController, type SessionViewerController } from './SessionViewerController';
import { useServicesOpenInBrowser } from '@/components/sessions/localServices/useServicesOpenInBrowser';
import { ChangesGlance } from '@/components/sessions/companion/glances/ChangesGlance';
import { PaneLinkRow, useOpenSessionCompanionPane } from '@/components/sessions/companion/glances/PaneLinkRow';
import { useOpenSessionAgentConversation } from '@/components/sessions/conversations/useOpenSessionAgentConversation';
import { SessionCapturedScmReviewDetailsView } from '@/components/sessions/files/views/SessionCapturedScmReviewDetailsView';
import { SessionScmReviewDetailsView } from '@/components/sessions/files/views/SessionScmReviewDetailsView';
import { SessionWorkView } from '@/components/sessions/work/SessionWorkView';
import { SessionViewerSourceAccountScopeProvider } from '@/components/sessions/viewer/SessionViewerSourceAccountScope';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const originalStorageState = storage.getState();

afterEach(async () => {
    vi.restoreAllMocks();
    storage.setState(originalStorageState, true);
    await standardCleanup();
});

function createPaneDispatchHarness() {
    let dispatchRef: ReturnType<typeof useAppPaneContext>['dispatch'] | null = null;
    let getReadStateRef: ReturnType<typeof useAppPaneContext>['getReadState'] | null = null;
    function DispatchCapture() {
        dispatchRef = useAppPaneContext((value) => value.dispatch);
        getReadStateRef = useAppPaneContext((value) => value.getReadState);
        return null;
    }
    return {
        DispatchCapture,
        dispatch: (action: Parameters<ReturnType<typeof useAppPaneContext>['dispatch']>[0]) => {
            if (!dispatchRef) throw new Error('AppPaneProvider not mounted');
            return dispatchRef(action);
        },
        readState: () => {
            if (!getReadStateRef) throw new Error('AppPaneProvider not mounted');
            return getReadStateRef();
        },
    };
}

function seedSession(sessionId: string, serverId = 'srv-w30n') {
    const machine = createMachineFixture({ id: 'm-w30n', active: true });
    const session = createSessionFixture({
        id: sessionId,
        serverId,
        createdAt: 1_700_000_000_000,
        latestTurnId: 'turn-1',
        metadata: { path: '/repo', host: 'devbox', machineId: 'm-w30n' },
    });
    storage.setState((state) => ({
        ...state,
        isDataReady: true,
        sessions: { ...state.sessions, [sessionId]: session },
        machineListByServerId: { ...state.machineListByServerId, [serverId]: [machine] },
        machineListStatusByServerId: { ...state.machineListStatusByServerId, [serverId]: 'idle' },
    }));
    return session;
}

describe('W30-N pane & SCM subscription isolation cost contracts', () => {
    it('SessionViewerScope does 0 renders across pane mutations while openDocked/closeDocked still preserve prior right pane', async () => {
        const sessionId = 's-viewer';
        const serverId = 'srv-w30n';
        seedSession(sessionId, serverId);
        // The viewer offers the Browser only when the Session's own Home has it.
        primeServerFeaturesSnapshot({ serverId, snapshot: { status: 'ready',
            features: createRootLayoutFeaturesResponse({ features: { browser: { enabled: true } } }) } });
        onTestFinished(() => deleteServerFeaturesSnapshot({ serverId }));
        const scopeId = createSessionPaneScopeId(sessionId, serverId);
        const harness = createPaneDispatchHarness();
        let controller: SessionViewerController | null = null;
        let wrapperCommits = 0;

        const ChildProbe = React.memo(function ChildProbe() {
            controller = useOptionalSessionViewerController();
            return null;
        });

        await renderScreen(
            <AppPaneProvider>
                <PanePresentationProvider value={() => undefined}>
                    <harness.DispatchCapture />
                    <React.Profiler
                        id="session-viewer-scope"
                        onRender={() => {
                            wrapperCommits += 1;
                        }}
                    >
                        <SessionViewerScope sessionId={sessionId} serverId={serverId}>
                            <ChildProbe />
                        </SessionViewerScope>
                    </React.Profiler>
                </PanePresentationProvider>
            </AppPaneProvider>,
        );

        wrapperCommits = 0;
        const paneMutations: Array<Parameters<typeof harness.dispatch>[0]> = [
            { type: 'openRight', scopeId, tabId: 'git' },
            { type: 'openDetailsTab', scopeId, openAs: 'pinned', tab: createWorkspaceFileDetailsTab('src/a.ts') },
            { type: 'patchDetailsTabState', scopeId, tabKey: 'file:src/a.ts', patch: { scrollTop: 90 } },
            { type: 'openBottom', scopeId, tabId: 'terminal' },
            { type: 'setMainTab', scopeId, tabId: 'chat' },
            { type: 'setRightTabState', scopeId, tabId: 'git', nextState: { filter: 'modified' } },
        ];
        for (const action of paneMutations) {
            await act(async () => { harness.dispatch(action); });
        }

        expect(wrapperCommits).toBe(0);

        // Command-time read still remembers right pane ('git') before browser dock and restores it on float/close.
        expect(controller).not.toBeNull();
        await act(async () => {
            controller!.port.apply({ kind: 'viewer.open', source: 'browser' });
        });
        await act(async () => {
            controller!.apply({ kind: 'viewer.dock' });
        });
        expect(harness.readState().scopes[scopeId]?.right.isOpen).toBe(true);
        expect(harness.readState().scopes[scopeId]?.right.activeTabId).toBe('browser');

        await act(async () => {
            controller!.apply({ kind: 'viewer.float' });
        });
        expect(harness.readState().scopes[scopeId]?.right.isOpen).toBe(true);
        expect(harness.readState().scopes[scopeId]?.right.activeTabId).toBe('git');
    });

    it('useServicesOpenInBrowser does 0 renders and keeps opener identity across unrelated pane mutations', async () => {
        const scopeId = createSessionPaneScopeId('s-services', 'srv-w30n');
        const harness = createPaneDispatchHarness();
        const lifetime: ServerAccountScopeLifetime = {
            scope: { serverId: 'srv-w30n', accountId: 'acct-1' },
            isCurrent: () => true,
            onRetire: () => ({ dispose() {} }),
        };
        let renders = 0;
        const openers: Array<ReturnType<typeof useServicesOpenInBrowser>> = [];

        function Wrapper({ children }: { children?: React.ReactNode }) {
            return (
                <AppPaneProvider>
                    <SessionViewerSourceAccountScopeProvider accountLifetime={lifetime}>
                        <harness.DispatchCapture />
                        {children}
                    </SessionViewerSourceAccountScopeProvider>
                </AppPaneProvider>
            );
        }

        await renderHook(
            () => {
                renders += 1;
                const open = useServicesOpenInBrowser({
                    scopeId,
                    scope: 'sessionDetails',
                    machineId: 'm-w30n',
                    serverId: 'srv-w30n',
                    sessionId: 's-services',
                });
                openers.push(open);
                return open;
            },
            { wrapper: Wrapper },
        );

        const baselineRenders = renders;
        const baselineOpener = openers[openers.length - 1];

        const actions: Array<Parameters<typeof harness.dispatch>[0]> = [
            { type: 'openRight', scopeId, tabId: 'files' },
            { type: 'openDetailsTab', scopeId, openAs: 'pinned', tab: createWorkspaceFileDetailsTab('src/b.ts') },
            { type: 'patchDetailsTabState', scopeId, tabKey: 'file:src/b.ts', patch: { line: 42 } },
            { type: 'openBottom', scopeId, tabId: 'terminal' },
            { type: 'setMainTab', scopeId, tabId: 'work' },
        ];
        for (const action of actions) {
            await act(async () => { harness.dispatch(action); });
        }

        expect(renders - baselineRenders).toBe(0);
        expect(openers[openers.length - 1]).toBe(baselineOpener);
    });

    it('ChangesGlance, PaneLinkRow/useOpenSessionCompanionPane, and useOpenSessionAgentConversation do 0 renders on pane mutations', async () => {
        const sessionId = 's-companion';
        const serverId = 'srv-w30n';
        seedSession(sessionId, serverId);
        const scopeId = createSessionPaneScopeId(sessionId, serverId);
        const harness = createPaneDispatchHarness();
        let changesCommits = 0;
        let paneLinkCommits = 0;
        let openCompanionRenders = 0;
        let openConvRenders = 0;
        const convHandles: Array<ReturnType<typeof useOpenSessionAgentConversation>> = [];

        const address = { sessionId, serverId };
        function HooksProbe() {
            openCompanionRenders += 1;
            useOpenSessionCompanionPane(sessionId, serverId);
            openConvRenders += 1;
            convHandles.push(useOpenSessionAgentConversation({ address }));
            return null;
        }

        await renderScreen(
            <AppPaneProvider>
                <harness.DispatchCapture />
                <React.Profiler id="changes-glance" onRender={() => { changesCommits += 1; }}>
                    <ChangesGlance
                        sessionId={sessionId}
                        serverId={serverId}
                        frameStyle="plain"
                        measurementOnly={false}
                        testID="w30n-changes-glance"
                    />
                </React.Profiler>
                <React.Profiler id="pane-link-row" onRender={() => { paneLinkCommits += 1; }}>
                    <PaneLinkRow
                        paneId="files"
                        sessionId={sessionId}
                        serverId={serverId}
                        frameStyle="plain"
                        measurementOnly={false}
                        testID="w30n-pane-link"
                    />
                </React.Profiler>
                <HooksProbe />
            </AppPaneProvider>,
        );

        changesCommits = 0;
        paneLinkCommits = 0;
        const baseComp = openCompanionRenders;
        const baseConv = openConvRenders;
        const baselineConvHandle = convHandles[convHandles.length - 1];

        const actions: Array<Parameters<typeof harness.dispatch>[0]> = [
            { type: 'openRight', scopeId, tabId: 'git' },
            { type: 'openDetailsTab', scopeId, openAs: 'pinned', tab: createWorkspaceFileDetailsTab('src/c.ts') },
            { type: 'patchDetailsTabState', scopeId, tabKey: 'file:src/c.ts', patch: { scrollTop: 50 } },
            { type: 'openBottom', scopeId, tabId: 'terminal' },
            { type: 'setMainTab', scopeId, tabId: 'chat' },
        ];
        for (const action of actions) {
            await act(async () => { harness.dispatch(action); });
        }

        expect(changesCommits).toBe(0);
        expect(paneLinkCommits).toBe(0);
        expect(openCompanionRenders - baseComp).toBe(0);
        expect(openConvRenders - baseConv).toBe(0);
        expect(convHandles[convHandles.length - 1]).toBe(baselineConvHandle);
    });

    it('SessionWorkView does 0 renders on right/bottom/main and details.tabState pane mutations', async () => {
        const sessionId = 's-work';
        const serverId = 'srv-w30n';
        seedSession(sessionId, serverId);
        const scopeId = createSessionPaneScopeId(sessionId, serverId);
        const harness = createPaneDispatchHarness();
        let workCommits = 0;

        await renderScreen(
            <AppPaneProvider>
                <harness.DispatchCapture />
                <React.Profiler id="session-work-view" onRender={() => { workCommits += 1; }}>
                    <SessionWorkView
                        sessionId={sessionId}
                        serverId={serverId}
                        scopeId={scopeId}
                    />
                </React.Profiler>
            </AppPaneProvider>,
        );

        workCommits = 0;
        const actions: Array<Parameters<typeof harness.dispatch>[0]> = [
            { type: 'openRight', scopeId, tabId: 'files' },
            { type: 'setRightTabState', scopeId, tabId: 'files', nextState: { expanded: ['src'] } },
            { type: 'openBottom', scopeId, tabId: 'terminal' },
            { type: 'setMainTab', scopeId, tabId: 'chat' },
            {
                type: 'patchDetailsTabState',
                scopeId,
                tabKey: SESSION_DETAILS_SCM_REVIEW_TAB_KEY,
                patch: { scrollTop: 320 },
            },
        ];
        for (const action of actions) {
            await act(async () => { harness.dispatch(action); });
        }

        expect(workCommits).toBe(0);
    });

    it('SessionScmReviewDetailsView and SessionCapturedScmReviewDetailsView do 0 renders on unrelated pane mutations and streaming session ticks', async () => {
        const sessionId = 's-scm';
        const serverId = 'srv-w30n';
        seedSession(sessionId, serverId);
        const scopeId = createSessionPaneScopeId(sessionId, serverId);
        const harness = createPaneDispatchHarness();
        let workingCommits = 0;
        let capturedCommits = 0;

        const capturedComparison = { kind: 'turnCheckpoint' as const, comparisonId: 'cmp-1', turnId: 'turn-1' };

        await renderScreen(
            <AppPaneProvider>
                <harness.DispatchCapture />
                <React.Profiler id="scm-working-review" onRender={() => { workingCommits += 1; }}>
                    <SessionScmReviewDetailsView
                        sessionId={sessionId}
                        serverId={serverId}
                        scopeId={scopeId}
                        active={false}
                    />
                </React.Profiler>
                <React.Profiler id="scm-captured-review" onRender={() => { capturedCommits += 1; }}>
                    <SessionCapturedScmReviewDetailsView
                        sessionId={sessionId}
                        serverId={serverId}
                        scopeId={scopeId}
                        active={false}
                        comparison={capturedComparison}
                    />
                </React.Profiler>
            </AppPaneProvider>,
        );

        workingCommits = 0;
        capturedCommits = 0;

        // Unrelated pane mutations (right, bottom, main, another details tab's state).
        const paneActions: Array<Parameters<typeof harness.dispatch>[0]> = [
            { type: 'openRight', scopeId, tabId: 'files' },
            { type: 'openBottom', scopeId, tabId: 'terminal' },
            { type: 'setMainTab', scopeId, tabId: 'chat' },
            {
                type: 'patchDetailsTabState',
                scopeId,
                tabKey: 'file:unrelated.ts',
                patch: { scrollTop: 123 },
            },
        ];
        for (const action of paneActions) {
            await act(async () => { harness.dispatch(action); });
        }
        // High-frequency streaming session ticks (thinking, thinkingAt, activeAt, seq).
        for (let i = 1; i <= 5; i += 1) {
            await act(async () => {
                storage.setState((state) => {
                    const prev = state.sessions[sessionId];
                    if (!prev) return state;
                    return {
                        ...state,
                        sessions: {
                            ...state.sessions,
                            [sessionId]: {
                                ...prev,
                                thinking: i % 2 === 1,
                                thinkingAt: 1_700_000_000_000 + i * 1000,
                                activeAt: 1_700_000_000_000 + i * 1000,
                                seq: (prev.seq ?? 0) + 1,
                            },
                        },
                    };
                });
            });
        }

        expect(workingCommits).toBe(0);
        expect(capturedCommits).toBe(0);
    });
});
