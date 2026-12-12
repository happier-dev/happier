import * as React from 'react';
import { describe, expect, it, vi } from 'vitest';

import { renderScreen } from '@/dev/testkit';
import type { CompactAppDestination } from '@/components/appShell/destinations/compactAppDestinationCatalog';
import {
    CurrentRouteLocationProvider,
    useCurrentRoutePathnameSelector,
} from '@/components/appShell/workspace/currentRouteLocation';
import { WorkspaceNavigationProvider, type WorkspaceNavigationContextValue } from '@/components/appShell/workspace/WorkspaceNavigationContext';
import type { WorkspaceState } from '@/components/appShell/workspace/workspaceState';
import { isTerminalConnectWebPathname } from '@/utils/path/terminalConnectUrl';
import type { AppShellLocation } from './appRailModel';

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
        id: 'projects',
        title: 'Projects',
        icon: 'folder',
        routePath: '/projects',
        column: 'projects',
        placement: { kind: 'rail', region: 'app' },
        activation: 'navigate',
        matchesPathname: (pathname: string) => pathname.startsWith('/projects'),
    } as unknown as MockCatalogEntry,
]);

vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({
    pathname: () => '/session/s1',
    params: () => ({ id: 's1' }),
}).module);

vi.mock('@/components/appShell/destinations/compactAppDestinationCatalog', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/components/appShell/destinations/compactAppDestinationCatalog')>();
    return {
        ...actual,
        useCompactAppDestinations: () => mockCatalog,
        hrefForDestinationRef: (_catalog: unknown, ref: { kind: string; params?: Record<string, string> }) => {
            if (ref.kind === 'session' && ref.params?.id) return `/session/${ref.params.id}`;
            if (ref.kind === 'projects') return '/projects';
            return '/';
        },
        resolveCurrentAppDestination: (catalog: readonly CompactAppDestination[], pathname: string) => (
            (catalog as readonly MockCatalogEntry[]).find((entry) => entry.matchesPathname(pathname)) ?? null
        ),
    };
});

const { useAppShellLocation } = await import('./useAppShellLocation');

function createWorkspaceValue(params: Readonly<{
    sessionId: string;
    sectionPathname: string | null;
}>): WorkspaceNavigationContextValue {
    const tabId = `tab:${params.sessionId}`;
    const state: WorkspaceState = {
        version: 1,
        focusedGroupId: 'group-1',
        maximizedGroupId: null,
        root: { kind: 'leaf', id: 'group-1' },
        groups: {
            'group-1': {
                id: 'group-1',
                tabIds: [tabId],
                mru: [tabId],
                activeTabId: tabId,
            },
        },
        tabs: {
            [tabId]: {
                id: tabId,
                target: { kind: 'session', params: { id: params.sessionId } },
                isPinned: false,
                isPreview: false,
            },
        },
    } as unknown as WorkspaceState;

    return {
        active: true,
        sectionPathname: params.sectionPathname,
        catalog: mockCatalog,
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
            navigate: () => {},
            back: () => {},
            dismissTo: () => {},
            canGoBack: () => false,
            setParams: () => {},
        }),
        registerBackStep: () => () => {},
        back: () => {},
        forward: () => {},
    };
}

describe('shell navigation & session-switch render cost', () => {
    it('triggers 0 useAppShellLocation re-renders across session switches when sectionPathname stays in the same section', async () => {
        let renders = 0;
        const observed: { location: AppShellLocation | null } = { location: null };
        const ShellReader = React.memo(function ShellReader() {
            const { location } = useAppShellLocation();
            renders += 1;
            observed.location = location;
            return null;
        });
        const reader = <ShellReader />;

        const renderTree = (sessionId: string, sectionPathname: string | null) => (
            <WorkspaceNavigationProvider
                value={createWorkspaceValue({ sessionId, sectionPathname })}
                routePathname={`/session/${sessionId}`}
            >
                {reader}
            </WorkspaceNavigationProvider>
        );

        const screen = await renderScreen(renderTree('s1', '/'));
        const rendersAfterMount = renders;
        const initialLocation = observed.location;
        expect(initialLocation).toMatchObject({
            railEntryId: 'sessions',
            selectedRailEntryId: null,
            column: { kind: 'builtin', id: 'sessions' },
        });

        for (const sessionId of ['s2', 's3', 's4', 's5', 's6']) {
            await screen.update(renderTree(sessionId, '/'));
        }

        expect(renders).toBe(rendersAfterMount);
        expect(observed.location).toBe(initialLocation);

        await screen.update(renderTree('s6', '/projects'));
        expect(observed.location?.railEntryId).toBe('projects');
        expect(observed.location?.column).toEqual({ kind: 'builtin', id: 'projects' });
    });

    it('retains stable AppShellLocation and triggers 0 re-renders across session switches when sectionPathname is null', async () => {
        let renders = 0;
        const observed: { location: AppShellLocation | null } = { location: null };
        const ShellReader = React.memo(function ShellReader() {
            const { location } = useAppShellLocation();
            renders += 1;
            observed.location = location;
            return null;
        });
        const reader = <ShellReader />;

        const renderTree = (sessionId: string) => (
            <WorkspaceNavigationProvider
                value={createWorkspaceValue({ sessionId, sectionPathname: null })}
                routePathname={`/session/${sessionId}`}
            >
                {reader}
            </WorkspaceNavigationProvider>
        );

        const screen = await renderScreen(renderTree('s1'));
        const rendersAfterMount = renders;
        const initialLocation = observed.location;
        expect(initialLocation).toMatchObject({
            railEntryId: 'sessions',
            selectedRailEntryId: null,
            column: { kind: 'builtin', id: 'sessions' },
        });

        for (const sessionId of ['s2', 's3', 's4', 's5']) {
            await screen.update(renderTree(sessionId));
        }

        expect(renders).toBe(rendersAfterMount);
        expect(observed.location).toBe(initialLocation);
    });

    it('triggers 0 useCurrentRoutePathnameSelector re-renders across session/screen switches when selected boolean is unchanged', async () => {
        let renders = 0;
        let seen = false;
        function TerminalConnectReader() {
            seen = useCurrentRoutePathnameSelector(isTerminalConnectWebPathname);
            renders += 1;
            return null;
        }
        const reader = <TerminalConnectReader />;
        const renderTree = (pathname: string) => (
            <CurrentRouteLocationProvider value={{ pathname, params: {} }}>
                {reader}
            </CurrentRouteLocationProvider>
        );

        const screen = await renderScreen(renderTree('/session/s1'));
        const rendersAfterMount = renders;
        expect(seen).toBe(false);

        for (const pathname of ['/session/s2', '/session/s3', '/projects', '/settings', '/session/s4']) {
            await screen.update(renderTree(pathname));
        }

        expect(renders).toBe(rendersAfterMount);
        expect(seen).toBe(false);

        await screen.update(renderTree('/terminal/connect'));
        expect(seen).toBe(true);
        expect(renders).toBe(rendersAfterMount + 1);
    });
});
