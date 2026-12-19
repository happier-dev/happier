// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { normalizePluginUiDestinationBindingV1, type PluginUiLaunchInputV1 } from '@happier-dev/protocol/plugins/ui';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import type { PluginUiSurfacePlacementProjection } from '@/sync/domains/plugins/ui/projection';
import { storage } from '@/sync/domains/state/storageStore';
import {
    captureActiveServerAccountScopeLifetime,
    retireActiveServerAccountScopeLifetime,
} from '@/sync/domains/scope/activeServerAccountScope';
import {
    getAppliedActiveServerSnapshot,
    isAppliedActiveServerRuntimeAvailable,
    publishAppliedActiveServerSnapshot,
} from '@/sync/runtime/orchestration/appliedActiveServerRuntime';
import { resolvePluginPages } from './pluginPages';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const routeRuntime = vi.hoisted(() => {
    let platform: 'web' | 'ios' = 'web';
    let pathname = '/session/s1';
    const listeners = new Set<() => void>();
    return {
        getPlatform: () => platform,
        setPlatform: (next: 'web' | 'ios') => { platform = next; },
        getPathname: () => pathname,
        setPathname: (next: string) => {
            if (pathname === next) return;
            pathname = next;
            if (platform === 'web' && typeof window !== 'undefined') {
                window.history.replaceState(null, '', next);
            }
            for (const listener of listeners) listener();
        },
        subscribe: (listener: () => void) => {
            listeners.add(listener);
            return () => { listeners.delete(listener); };
        },
        reset: () => {
            platform = 'web';
            pathname = '/session/s1';
        },
    };
});

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock({
        Platform: {
            get OS() {
                return routeRuntime.getPlatform();
            },
        },
        Linking: {
            getInitialURL: async () => null,
            addEventListener: () => ({ remove: () => {} }),
        },
    });
});

vi.mock('expo-router', async () => {
    const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
    const mock = createExpoRouterMock({
        pathname: () => routeRuntime.getPathname(),
    });
    return {
        ...mock.module,
        usePathname: () => React.useSyncExternalStore(
            routeRuntime.subscribe,
            routeRuntime.getPathname,
            routeRuntime.getPathname,
        ),
    };
});

const usePluginPagesSpy = vi.hoisted(() => vi.fn());

vi.mock('./pluginPages', async (importOriginal) => {
    const actual = await importOriginal<typeof import('./pluginPages')>();
    return {
        ...actual,
        usePluginPages: (...args: Parameters<typeof actual.usePluginPages>) => {
            usePluginPagesSpy(...args);
            return actual.usePluginPages(...args);
        },
    };
});

const {
    createPluginPageOpenSurfaceHandler,
    PluginPageLaunchInputScope,
    usePluginPageLaunch,
    usePluginPageLaunchInputStaging,
} = await import('./pluginPageNavigation');

const pluginId = 'acme.notes';
const localId = 'notes';
const subPath = 'entries/42';
const binding = normalizePluginUiDestinationBindingV1({
    pluginId,
    destinationId: localId,
    rendererId: 'notes-renderer',
    container: 'appPage',
    target: { kind: 'app' },
});
if (!binding) throw new Error('Expected an admitted app-page binding');

const placement: PluginUiSurfacePlacementProjection = {
    id: `surfacePlacement:${pluginId}:${localId}`,
    pluginId,
    occurrenceId: 'notes-occurrence',
    contributionKind: 'surfacePlacement',
    descriptorId: localId,
    binding,
    target: binding.target,
    renderer: { kind: 'reactNative', contributionId: 'notes-renderer' },
    display: { developerFallback: 'Notes' },
    headerActions: [],
    availability: { state: 'available', reason: 'available', diagnostics: [] },
    hostOrigin: {
        serverId: 'server-1',
        machineId: 'machine-1',
        phase: 'current',
        interactionEnabled: true,
        executionOrigin: null,
    },
};
const pages = resolvePluginPages({ target: { kind: 'app' }, placements: [placement] });

const initialStorage = storage.getState();
const initialAppliedServer = getAppliedActiveServerSnapshot();
const initialRuntimeAvailable = isAppliedActiveServerRuntimeAvailable();

describe('W7-3 PluginPageLaunchInputScope root route-scope cost contract', () => {
    beforeEach(() => {
        routeRuntime.reset();
        usePluginPagesSpy.mockClear();
        storage.setState({ profileScope: { serverId: 'server-1', accountId: 'root-route-account' } });
        publishAppliedActiveServerSnapshot({ serverId: 'server-1', serverUrl: 'https://root-route.test', generation: 1 });
        window.history.replaceState(null, '', '/session/s1');
    });

    afterEach(async () => {
        await standardCleanup();
        vi.restoreAllMocks();
        retireActiveServerAccountScopeLifetime();
        storage.setState(initialStorage, true);
        publishAppliedActiveServerSnapshot(initialAppliedServer, initialRuntimeAvailable);
    });

    it('keeps PluginPageLaunchInputScope at 0 Profiler commits on session-to-session navigation on web while still retiring staged launch inputs upon departure', async () => {
        let rootCommits = 0;
        let childCommits = 0;
        let stage: ReturnType<typeof usePluginPageLaunchInputStaging> | null = null;
        let currentSubPath = subPath;
        let latestLaunch: ReturnType<typeof usePluginPageLaunch> = null;

        const AppShellChild = React.memo(function AppShellChild() {
            stage = usePluginPageLaunchInputStaging();
            latestLaunch = usePluginPageLaunch({ pluginId, localId, subPath: currentSubPath });
            return null;
        });

        const renderTree = () => (
            <React.Profiler id="plugin-page-root-scope" onRender={() => { rootCommits += 1; }}>
                <PluginPageLaunchInputScope target={{ kind: 'app' }} pages={pages} pluginUiProjection={null}>
                    <React.Profiler id="plugin-page-root-child" onRender={() => { childCommits += 1; }}>
                        <AppShellChild />
                    </React.Profiler>
                </PluginPageLaunchInputScope>
            </React.Profiler>
        );

        const screen = await renderScreen(renderTree());
        expect(latestLaunch).toBeNull();
        rootCommits = 0;
        childCommits = 0;
        usePluginPagesSpy.mockClear();

        // 5 session-to-session navigations with no staged plugin page launch input: 0 root commits and 0 child commits.
        for (const nextPath of ['/session/s2', '/session/s3', '/session/s4', '/settings/appearance', '/session/s5']) {
            await act(async () => {
                routeRuntime.setPathname(nextPath);
            });
        }
        expect(rootCommits).toBe(0);
        expect(childCommits).toBe(0);
        expect(usePluginPagesSpy).toHaveBeenCalledTimes(0);

        // Positive control: stage a plugin page launch input for `entries/55`, navigate away to `/session/s6`,
        // then arrive at `entries/55` and verify the staged input was retired immediately on departure.
        const input: PluginUiLaunchInputV1 = { entryRef: { entryId: '55' } };
        const openHandler = createPluginPageOpenSurfaceHandler({
            pages,
            placements: [placement],
            accountLifetime: captureActiveServerAccountScopeLifetime(),
            stageLaunchInput: stage!,
            navigate: () => {},
        });
        await act(async () => {
            expect(await openHandler({ destination: placement.binding.destination, subPath: 'entries/55', input })).toEqual({ ok: true });
        });
        await act(async () => {
            routeRuntime.setPathname('/session/s6');
        });
        currentSubPath = 'entries/55';
        await act(async () => {
            routeRuntime.setPathname(`/plugins/${pluginId}/${localId}/entries/55`);
        });
        await screen.update(renderTree());
        expect(latestLaunch, 'Navigating away to /session/s6 must retire the staged plugin launch input immediately').toBeNull();

        // After retirement, subsequent session-to-session switches return to 0 root commits.
        rootCommits = 0;
        childCommits = 0;
        for (const nextPath of ['/session/s7', '/session/s8', '/session/s9']) {
            await act(async () => {
                routeRuntime.setPathname(nextPath);
            });
        }
        expect(rootCommits).toBe(0);
        expect(childCommits).toBe(0);
        await screen.unmount();
    });

    it('keeps PluginPageLaunchInputScope children and authority reconciliation idle on native session switches while retiring staged inputs on departure', async () => {
        routeRuntime.setPlatform('ios');
        let childCommits = 0;
        let stage: ReturnType<typeof usePluginPageLaunchInputStaging> | null = null;
        let currentSubPath = subPath;
        let latestLaunch: ReturnType<typeof usePluginPageLaunch> = null;

        const AppShellChild = React.memo(function AppShellChild() {
            stage = usePluginPageLaunchInputStaging();
            latestLaunch = usePluginPageLaunch({ pluginId, localId, subPath: currentSubPath });
            return null;
        });

        const childElement = (
            <React.Profiler id="plugin-page-native-child" onRender={() => { childCommits += 1; }}>
                <AppShellChild />
            </React.Profiler>
        );
        const renderTree = () => (
            <PluginPageLaunchInputScope target={{ kind: 'app' }} pages={pages} pluginUiProjection={null}>
                {childElement}
            </PluginPageLaunchInputScope>
        );

        const screen = await renderScreen(renderTree());
        childCommits = 0;
        usePluginPagesSpy.mockClear();

        for (const nextPath of ['/session/s2', '/session/s3', '/session/s4']) {
            await act(async () => {
                routeRuntime.setPathname(nextPath);
            });
        }
        expect(childCommits).toBe(0);
        expect(usePluginPagesSpy).toHaveBeenCalledTimes(0);

        const input: PluginUiLaunchInputV1 = { entryRef: { entryId: '77' } };
        const openHandler = createPluginPageOpenSurfaceHandler({
            pages,
            placements: [placement],
            accountLifetime: captureActiveServerAccountScopeLifetime(),
            stageLaunchInput: stage!,
            navigate: () => {},
        });
        await act(async () => {
            expect(await openHandler({ destination: placement.binding.destination, subPath: 'entries/77', input })).toEqual({ ok: true });
        });
        await act(async () => {
            routeRuntime.setPathname('/session/s5');
        });
        currentSubPath = 'entries/77';
        await act(async () => {
            routeRuntime.setPathname(`/plugins/${pluginId}/${localId}/entries/77`);
        });
        await screen.update(
            <PluginPageLaunchInputScope target={{ kind: 'app' }} pages={pages} pluginUiProjection={null}>
                <AppShellChild />
            </PluginPageLaunchInputScope>,
        );
        expect(latestLaunch, 'Native departure to /session/s5 must retire the staged plugin launch input').toBeNull();
        await screen.unmount();
    });
});
