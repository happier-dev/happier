// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import { installReactNativeWebMock } from '@/dev/testkit/mocks/reactNative';
import { installOptionalNativeModuleForTests } from '@/dev/expoModulesCoreStub';
import type { CompactAppDestination } from '@/components/appShell/destinations/compactAppDestinationCatalog';
import type { WorkspaceNavigationContextValue } from '@/components/appShell/workspace/WorkspaceNavigationContext';
import type { WorkspaceState } from '@/components/appShell/workspace/workspaceState';
import { installNavigationShellCommonModuleMocks } from './navigationShellTestHelpers';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const expoRouteStore = vi.hoisted(() => {
    let pathname = '/session/s1';
    const listeners = new Set<() => void>();
    return {
        getPathname: () => pathname,
        setPathname: (next: string) => {
            if (pathname === next) return;
            pathname = next;
            for (const listener of listeners) listener();
        },
        subscribePathname: (listener: () => void) => {
            listeners.add(listener);
            return () => { listeners.delete(listener); };
        },
        reset: () => {
            pathname = '/session/s1';
        },
    };
});

const capturedFrame = vi.hoisted(() => ({
    columnShown: false,
    columnId: null as string | null,
}));

type MockCatalogEntry = CompactAppDestination & Readonly<{ matchesPathname: (pathname: string) => boolean }>;

const mockCatalog: readonly MockCatalogEntry[] = Object.freeze([
    {
        kind: 'builtin',
        id: 'sessions',
        title: 'Sessions',
        icon: 'chat-circle',
        routePath: '/',
        column: 'sessions',
        placement: { kind: 'rail', region: 'app' },
        activation: 'navigate',
        matchesPathname: (pathname: string) => pathname === '/' || pathname.startsWith('/session/'),
    } as unknown as MockCatalogEntry,
    {
        kind: 'builtin',
        id: 'workflows',
        title: 'Workflows',
        icon: 'git-branch',
        routePath: '/workflows',
        column: 'workflows',
        placement: { kind: 'rail', region: 'app' },
        activation: 'navigate',
        matchesPathname: (pathname: string) => pathname.startsWith('/workflows'),
    } as unknown as MockCatalogEntry,
]);

installNavigationShellCommonModuleMocks({
    reactNative: installReactNativeWebMock({
        Dimensions: {
            get: () => ({ width: 1920, height: 1080, scale: 1, fontScale: 1 }),
        },
        useWindowDimensions: () => ({ width: 1920, height: 1080, scale: 1, fontScale: 1 }),
    }),
    router: async () => {
        const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
        const mock = createExpoRouterMock({
            pathname: () => expoRouteStore.getPathname(),
        });
        return {
            ...mock.module,
            usePathname: () => React.useSyncExternalStore(
                expoRouteStore.subscribePathname,
                expoRouteStore.getPathname,
                expoRouteStore.getPathname,
            ),
        };
    },
    storage: importOriginal => importOriginal(),
});

const restoreFoldModule = installOptionalNativeModuleForTests('HappierWindowFoldMetrics', {});
afterAll(restoreFoldModule);

vi.mock('@/components/appShell/workspace/useWorkspaceShellEnabled', () => ({
    useWorkspaceShellEnabled: () => true,
}));

vi.mock('@/components/approvals/useMountedActionExecution', () => ({
    useMountedActionExecution: () => ({
        execute: vi.fn(),
        isCurrent: () => true,
    }),
}));

vi.mock('@/components/appShell/destinations/compactAppDestinationCatalog', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/components/appShell/destinations/compactAppDestinationCatalog')>();
    return {
        ...actual,
        useCompactAppDestinations: () => mockCatalog,
        hrefForDestinationRef: (_catalog: unknown, ref: { kind: string; params?: Record<string, string> }) => {
            if (ref.kind === 'session' && ref.params?.id) return `/session/${ref.params.id}`;
            if (ref.kind === 'workflowNew') return '/workflows/new';
            if (ref.kind === 'workflows') return '/workflows';
            return '/';
        },
        resolveCurrentAppDestination: (catalog: readonly CompactAppDestination[], pathname: string) => (
            (catalog as readonly MockCatalogEntry[]).find((entry) => entry.matchesPathname(pathname)) ?? null
        ),
    };
});

vi.mock('./AppShellMaterialFrame', () => ({
    AppShellMaterialFrame: React.memo(function MockAppShellMaterialFrame(props: Readonly<{
        columnShown?: boolean;
        children?: React.ReactNode;
        column?: React.ReactNode;
    }>) {
        capturedFrame.columnShown = Boolean(props.columnShown);
        return React.createElement('AppShellMaterialFrame', null, props.column, props.children);
    }),
    resolveColumnDrawnWidthPx: (width: number) => width,
}));

vi.mock('@/components/appShell/workspace/WorkspaceShell', () => ({
    WorkspaceShell: () => null,
}));

vi.mock('./appRail/AppRail', () => ({
    AppRail: () => null,
}));

vi.mock('./appRail/AppShellColumn', () => ({
    AppShellColumn: React.memo(function MockAppShellColumn(props: Readonly<{ column?: { kind: string; id?: string } }>) {
        capturedFrame.columnId = props.column?.kind === 'builtin' ? (props.column.id ?? null) : null;
        return null;
    }),
}));

vi.mock('./appRail/AppShellTitleStrip', () => ({
    AppShellTitleStrip: () => null,
}));

vi.mock('./appRail/AppShellPeek', () => ({
    AppShellPeekCovered: (props: Readonly<{ children?: React.ReactNode }>) => React.createElement(React.Fragment, null, props.children),
    AppShellPeekLayer: () => null,
    AppShellPeekProvider: (props: Readonly<{ children?: React.ReactNode }>) => React.createElement(React.Fragment, null, props.children),
}));

vi.mock('./appRail/AppSidebarNavigation', () => ({
    AppSidebarNavigation: () => null,
    AppSidebarNavigationFoot: () => null,
    AppSidebarNavigationTop: () => null,
    createAppSidebarNavigationModelStore: () => ({
        getSnapshot: () => null,
        setSnapshot: () => {},
        subscribe: () => () => {},
    }),
}));

vi.mock('@/components/voice/presence/VoiceTopBarPresence', () => ({
    VoiceTopBarPresenceMount: () => null,
}));

vi.mock('@/components/sessions/sideChat/sideChatLauncherReserve', () => ({
    SideChatTitleStripLauncherSlot: () => null,
}));

vi.mock('@/components/navigation/mobile/chrome/DeferredMobileBottomChromeShellPortal', () => ({
    DeferredMobileBottomChromeShellPortal: () => null,
}));

vi.mock('@/components/projects/projectsColumnModelContext', () => ({
    ProjectsColumnModelProvider: (props: Readonly<{ children?: React.ReactNode }>) => React.createElement(React.Fragment, null, props.children),
}));

vi.mock('@/hooks/inbox/useInboxSummary', () => ({
    InboxSummaryProvider: (props: Readonly<{ children?: React.ReactNode }>) => React.createElement(React.Fragment, null, props.children),
}));

vi.mock('@/hooks/inbox/AccountNoticeInvestigationProvider', () => ({
    AccountNoticeInvestigationBoundary: (props: Readonly<{ children?: React.ReactNode }>) => React.createElement(React.Fragment, null, props.children),
}));

const { WorkspaceNavigationProvider } = await import('@/components/appShell/workspace/WorkspaceNavigationContext');
const { createWorkspaceState } = await import('@/components/appShell/workspace/workspaceState');
const { storage } = await import('@/sync/domains/state/storageStore');
const { SidebarNavigator } = await import('./SidebarNavigator');

const initialStorageState = storage.getState();

function createWorkspaceValue(params: Readonly<{
    state: WorkspaceState;
    sectionPathname?: string | null;
}>): WorkspaceNavigationContextValue {
    return {
        active: true,
        sectionPathname: params.sectionPathname ?? '/',
        catalog: mockCatalog,
        state: params.state,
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

function sessionState(sessionId: string): WorkspaceState {
    return createWorkspaceState({
        id: `tab:${sessionId}`,
        target: { kind: 'session', params: { id: sessionId } },
        pinned: false,
        preview: false,
    });
}

describe('W7-2 SidebarNavigator route-scope cost contract', () => {
    beforeEach(() => {
        expoRouteStore.reset();
        capturedFrame.columnShown = false;
        capturedFrame.columnId = null;
        storage.setState({
            profileScope: { serverId: 'server-1', accountId: 'account-1' },
            ordinarySessionListMembershipByServerId: { 'server-1': ['s1', 's2', 's3'] },
        });
    });

    afterEach(async () => {
        await standardCleanup();
        storage.setState(initialStorageState, true);
    });

    it('keeps SidebarNavigator at 0 Profiler commits across session switches and Expo pathname mirrors while still switching to the workflows editor column', async () => {
        let commits = 0;
        const profiled = (
            <React.Profiler id="sidebar-navigator" onRender={() => { commits += 1; }}>
                <SidebarNavigator />
            </React.Profiler>
        );
        const renderTree = (state: WorkspaceState, sectionPathname: string, routePathname: string) => (
            <WorkspaceNavigationProvider
                value={createWorkspaceValue({ state, sectionPathname })}
                routePathname={routePathname}
            >
                {profiled}
            </WorkspaceNavigationProvider>
        );

        const screen = await renderScreen(renderTree(sessionState('s1'), '/', '/session/s1'));
        expect(capturedFrame.columnShown).toBe(true);
        expect(capturedFrame.columnId).toBe('sessions');
        commits = 0;

        for (const id of ['s2', 's3', 's4']) {
            await act(async () => {
                expoRouteStore.setPathname(`/session/${id}`);
            });
            await screen.update(renderTree(sessionState(id), '/', `/session/${id}`));
        }
        expect(commits).toBe(0);

        // Positive control: navigating to `/workflows/new` activates workflowEditor and switches the column.
        const workflowEditorState = createWorkspaceState({
            id: 'tab:workflow-new',
            target: { kind: 'workflowNew', params: {} },
            pinned: false,
            preview: false,
        });
        await act(async () => {
            expoRouteStore.setPathname('/workflows/new');
        });
        await screen.update(renderTree(workflowEditorState, '/', '/workflows/new'));
        expect(commits).toBeGreaterThanOrEqual(1);
        expect(capturedFrame.columnId).toBe('workflows');
        await screen.unmount();
    });
});
