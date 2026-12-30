import * as React from 'react';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import type { Settings } from '@/sync/domains/settings/settings';
import type { UniversalSearchRuntime } from '@/components/appShell/search/UniversalSearchRuntimeContext';
import type { WorkspaceSymbolSearchInput } from '@/components/appShell/search/workspaceSymbolSearchSource';
import type { NativeHardwareKeyboardEvent } from '@/components/sessions/agentInput/subscribeToIosHardwareShiftEnter';
import { act } from 'react-test-renderer';
import { Platform } from 'react-native';

const buildCommandPaletteCommands = vi.hoisted(() => vi.fn(() => []));

const routerPushSpy = vi.hoisted(() => vi.fn());
const capturedNative = vi.hoisted(() => ({
    listeners: new Set<(event: NativeHardwareKeyboardEvent) => void>(),
    presenceListeners: new Set<() => void>(),
    keyboardPresent: null as boolean | null,
}));

const testState = vi.hoisted(() => ({
    segments: [] as string[],
    routeParams: {} as Record<string, string>,
    settings: {
        keyboardSingleKeyShortcutsEnabled: false,
        keyboardShortcutOverridesV1: {},
        keyboardShortcutDisabledCommandIdsV1: [],
    } as Partial<Settings>,
}));

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock({ Platform: { OS: 'ios' } });
});

vi.mock('expo-router', async () => {
    const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
    return createExpoRouterMock({ segments: () => testState.segments, params: () => testState.routeParams, router: { push: routerPushSpy } }).module;
});

vi.mock('@/sync/domains/state/storage', async () => {
    const { settingsDefaults } = await import('@/sync/domains/settings/settings');
    const { createStorageModuleStub } = await import('@/dev/testkit/mocks/storage');
    const readSnapshot = () => ({
        sessions: {},
        settings: {
            ...settingsDefaults,
            ...testState.settings,
        },
    });
    const storage = Object.assign(
        ((selector?: (value: ReturnType<typeof readSnapshot>) => unknown) => {
            const snapshot = readSnapshot();
            return typeof selector === 'function' ? selector(snapshot) : snapshot;
        }),
        {
            getState: readSnapshot,
            getInitialState: readSnapshot,
            setState: () => undefined,
            subscribe: () => () => undefined,
            destroy: () => undefined,
        },
    );
    return createStorageModuleStub({ storage });
});

// Replace only OS delivery; the real keyboard provider and bridge own dispatch and lifetime.
vi.mock('expo-modules-core', async (importOriginal) => ({
    ...await importOriginal<typeof import('expo-modules-core')>(),
    requireOptionalNativeModule: (name: string) => name === 'HappierHardwareKeyboardShortcuts' ? {
        ...(capturedNative.keyboardPresent === null ? {} : {
            hasPhysicalKeyboard: () => capturedNative.keyboardPresent,
        }),
        addListener: (...[event, listener]: ['hardwareKey', (event: NativeHardwareKeyboardEvent) => void]
            | ['hardwareKeyboardPresenceChanged', () => void]) => {
            if (event === 'hardwareKey') {
                capturedNative.listeners.add(listener);
                return { remove: () => capturedNative.listeners.delete(listener) };
            }
            capturedNative.presenceListeners.add(listener);
            return { remove: () => capturedNative.presenceListeners.delete(listener) };
        },
        setHardwareKeyEventsEnabled: () => {},
        setHardwareKeyConsumableEventSignatures: () => {},
    } : null,
}));

vi.mock('./buildCommandPaletteCommands', async () => {
    const actual = await vi.importActual<typeof import('./buildCommandPaletteCommands')>('./buildCommandPaletteCommands');
    return {
        ...actual,
        buildCommandPaletteCommands,
    };
});

vi.mock('@/auth/context/AuthContext', () => ({
    useAuth: () => ({ logout: vi.fn(async () => {}) }),
}));

vi.mock('@/hooks/session/useNavigateToSession', () => ({
    useNavigateToSession: () => vi.fn(),
}));

vi.mock('@/hooks/server/useFeatureEnabled', () => ({
    useFeatureEnabled: () => false,
}));
vi.mock('@/hooks/server/useFeatureDecision', async () => {
    const { createServerFeatureDecisionMock } = await import('@/dev/testkit/mocks/serverFeatureDecisions');
    return createServerFeatureDecisionMock();
});

vi.mock('@/sync/ops/actions/defaultActionExecutor', () => ({
    createDefaultActionExecutor: () => ({
        execute: vi.fn(async () => ({ ok: true, result: {} })),
    }),
}));

vi.mock('@/sync/runtime/orchestration/serverScopedRpc/resolvePreferredServerIdForSessionId', () => ({
    resolvePreferredServerIdForSessionId: () => null,
}));

vi.mock('@/utils/platform/desktopHost', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@/utils/platform/desktopHost')>()),
    isDesktopHost: () => false,
}));

vi.mock('@/activity/adapters/desktop/runtime/desktopActivityOverlayBridge', () => ({
    resetDesktopActivityOverlayPosition: vi.fn(async () => {}),
}));

vi.mock('@/components/settings/pets/petSettingsCommandEvents', () => ({
    requestCodexPetRefresh: vi.fn(),
}));

describe('CommandPaletteProvider native', () => {
    // Warm this large import graph outside the first case. Keep module identity stable so the
    // testkit's afterEach cleanup unmounts every real keyboard provider and its native listener.
    beforeAll(async () => {
        await import('./CommandPaletteProvider');
    }, 180_000);

    beforeEach(() => {
        vi.clearAllMocks();
        testState.segments.splice(0);
        testState.routeParams = {};
    });

    it('opens the native Search route from the canonical commandPalette.open shortcut', async () => {
        const { renderScreen } = await import('@/dev/testkit');
        const { CommandPaletteProvider } = await import('./CommandPaletteProvider');

        await renderScreen(
            <CommandPaletteProvider>
                <Child />
            </CommandPaletteProvider>,
        );

        // Same persisted command identity as web — no `search.open` id, no migration, and no
        // empty handler that silently swallows a hardware keyboard shortcut.
        await openFromNativeKeyboard();
        expect(routerPushSpy).toHaveBeenCalledWith({ pathname: '/search', params: {} });
    });

    it('only registers Android shortcut delivery while a physical keyboard is present and preserves touch Search', async () => {
        const { renderScreen } = await import('@/dev/testkit');
        const { CommandPaletteProvider } = await import('./CommandPaletteProvider');
        const { useUniversalSearchRuntime } = await import('@/components/appShell/search/UniversalSearchRuntimeContext');
        let childMounts = 0;
        function SearchButton() {
            const search = useUniversalSearchRuntime();
            React.useEffect(() => { childMounts += 1; }, []);
            return React.createElement('SearchButton', { onPress: () => search.open() });
        }
        const originalPlatform = Platform.OS;
        Platform.OS = 'android';
        capturedNative.keyboardPresent = false;
        try {
            const screen = await renderScreen(<CommandPaletteProvider><SearchButton /></CommandPaletteProvider>);
            expect(capturedNative.listeners.size).toBe(0);
            expect(capturedNative.presenceListeners.size).toBe(1);

            await act(async () => {
                capturedNative.keyboardPresent = true;
                for (const listener of capturedNative.presenceListeners) listener();
            });
            await openFromNativeKeyboard('ctrl');
            expect(routerPushSpy).toHaveBeenCalledWith({ pathname: '/search', params: {} });

            await act(async () => {
                capturedNative.keyboardPresent = false;
                for (const listener of capturedNative.presenceListeners) listener();
            });
            expect(capturedNative.listeners.size).toBe(0);
            expect(childMounts).toBe(1);
            await screen.unmount();
            expect(capturedNative.presenceListeners.size).toBe(0);

            routerPushSpy.mockClear();
            const touchScreen = await renderScreen(<CommandPaletteProvider><SearchButton /></CommandPaletteProvider>);
            await act(async () => touchScreen.findByType('SearchButton')?.props.onPress());
            expect(routerPushSpy).toHaveBeenCalledWith({ pathname: '/search', params: {} });
            await touchScreen.unmount();
        } finally {
            Platform.OS = originalPlatform;
            capturedNative.keyboardPresent = null;
        }
    });

    it('coalesces repeated native Search opens until the route lifecycle catches up', async () => {
        const { renderScreen } = await import('@/dev/testkit');
        const { CommandPaletteProvider } = await import('./CommandPaletteProvider');

        await renderScreen(
            <CommandPaletteProvider>
                <Child />
            </CommandPaletteProvider>,
        );

        await openFromNativeKeyboard();
        await openFromNativeKeyboard();

        expect(routerPushSpy).toHaveBeenCalledTimes(1);
    });

    it('keeps native symbols in invocation memory rather than the URL and clears them on route exit', async () => {
        const { renderScreen } = await import('@/dev/testkit');
        const { useUniversalSearchRuntime } = await import('@/components/appShell/search/UniversalSearchRuntimeContext');
        const { CommandPaletteProvider } = await import('./CommandPaletteProvider');
        let runtime: UniversalSearchRuntime | null = null;
        function Probe() { runtime = useUniversalSearchRuntime(); return <Child />; }
        const readRuntime = () => {
            if (!runtime) throw new Error('Search runtime is not mounted');
            return runtime;
        };
        const scope = { accountId: 'account-a', serverId: 'home-a', sessionId: null, machineId: 'machine-a', rootPath: '/repo' };
        const symbols: WorkspaceSymbolSearchInput = {
            target: { kind: 'workspaceFile', scope, path: 'src/a.ts', accountId: scope.accountId,
                serverId: scope.serverId, workspaceRefId: 'workspace-a', sessionId: null },
            resolverKey: 'native-holder', language: 'typescript', isDark: false, unavailableHint: 'Unavailable',
            getText: () => 'class PrivateUnsavedSymbol {}', flushPendingChange() {}, isCurrent: () => true,
            accountLifetime: { scope, isCurrent: () => true, onRetire: () => ({ dispose() {} }) },
        };
        const element = <CommandPaletteProvider><Probe /></CommandPaletteProvider>;
        const screen = await renderScreen(element);
        await act(async () => { readRuntime().open(undefined, scope, { source: 'symbols', symbols }); });
        expect(readRuntime().routeSymbols).toBe(symbols);
        expect(routerPushSpy).toHaveBeenCalledWith({ pathname: '/search', params: {
            source: 'symbols', accountId: scope.accountId, serverId: scope.serverId,
            machineId: scope.machineId, rootPath: scope.rootPath,
        } });
        expect(JSON.stringify(routerPushSpy.mock.calls)).not.toContain('PrivateUnsavedSymbol');
        testState.segments = ['(app)', 'search'];
        await screen.update(<CommandPaletteProvider><Probe /></CommandPaletteProvider>);
        expect(readRuntime().routeSymbols).toBe(symbols);
        testState.segments = ['(app)', 'session', '[id]'];
        await screen.update(<CommandPaletteProvider><Probe /></CommandPaletteProvider>);
        expect(readRuntime().routeSymbols).toBeUndefined();
    });

    it.each(['machine', 'managed'] as const)('serializes an explicit %s scope instead of the ambient active Session', async (kind) => {
        testState.segments.push('(app)', 'session', '[id]');
        testState.routeParams = { id: 'ambient-session' };
        const { renderScreen } = await import('@/dev/testkit');
        const { useUniversalSearchRuntime } = await import('@/components/appShell/search/UniversalSearchRuntimeContext');
        const { CommandPaletteProvider } = await import('./CommandPaletteProvider');
        const workspace = { v: 2 as const, kind: 'managed' as const, serverId: 'home-b', workspaceId: 'checkout', managedId: 'guest',
            controller: { machineId: 'machine-b', installationId: 'installation' }, rootPath: '/repo/b' };

        function ExplicitScopeOpener(): React.ReactElement {
            const search = useUniversalSearchRuntime();
            return React.createElement('ExplicitScopeOpener', {
                onPress: () => search.open('needle', {
                    accountId: 'account-b',
                    serverId: 'home-b',
                    sessionId: 'requested-session',
                    machineId: 'machine-b',
                    rootPath: '/repo/b',
                    ...(kind === 'managed' ? { workspace } : {}),
                }),
            });
        }

        const screen = await renderScreen(
            <CommandPaletteProvider><ExplicitScopeOpener /></CommandPaletteProvider>,
        );
        screen.findByType('ExplicitScopeOpener')?.props.onPress();

        expect(routerPushSpy).toHaveBeenCalledWith({
            pathname: '/search',
            params: {
                q: 'needle',
                accountId: 'account-b',
                serverId: 'home-b',
                sessionId: 'requested-session',
                machineId: 'machine-b',
                rootPath: '/repo/b',
                ...(kind === 'managed' ? { workspace: JSON.stringify(workspace) } : {}),
            },
        });
        const { resolveUniversalSearchRouteInitialScope } = await import('@/components/appShell/search/universalSearchScope');
        expect(resolveUniversalSearchRouteInitialScope(routerPushSpy.mock.lastCall?.[0].params)).toMatchObject({
            accountId: 'account-b', serverId: 'home-b', machineId: 'machine-b', rootPath: '/repo/b',
            ...(kind === 'managed' ? { workspace } : {}),
        });
    });

    it('treats an explicit scope as complete and never fills its null fields from the ambient Session', async () => {
        testState.segments.push('(app)', 'session', '[id]');
        testState.routeParams = { id: 'ambient-session' };
        const { renderScreen } = await import('@/dev/testkit');
        const { useUniversalSearchRuntime } = await import('@/components/appShell/search/UniversalSearchRuntimeContext');
        const { CommandPaletteProvider } = await import('./CommandPaletteProvider');

        function ExplicitHomeOpener(): React.ReactElement {
            const search = useUniversalSearchRuntime();
            return React.createElement('ExplicitHomeOpener', {
                onPress: () => search.open('needle', {
                    accountId: 'account-b',
                    serverId: 'home-b',
                    sessionId: null,
                    machineId: null,
                    rootPath: null,
                }),
            });
        }

        const screen = await renderScreen(
            <CommandPaletteProvider><ExplicitHomeOpener /></CommandPaletteProvider>,
        );
        screen.findByType('ExplicitHomeOpener')?.props.onPress();

        expect(routerPushSpy).toHaveBeenCalledWith({
            pathname: '/search',
            params: {
                q: 'needle',
                accountId: 'account-b',
                serverId: 'home-b',
            },
        });
    });

    it('does not stack another native Search route while Search is already active', async () => {
        testState.segments.push('(app)', 'search');
        const { renderScreen } = await import('@/dev/testkit');
        const { CommandPaletteProvider } = await import('./CommandPaletteProvider');

        await renderScreen(
            <CommandPaletteProvider>
                <Child />
            </CommandPaletteProvider>,
        );

        await openFromNativeKeyboard();

        expect(routerPushSpy).not.toHaveBeenCalled();
    });

    it('opens Search when the retired command palette setting is off', async () => {
        testState.settings = { ...testState.settings, ...{ commandPaletteEnabled: false } };
        const { renderScreen } = await import('@/dev/testkit');
        const { CommandPaletteProvider } = await import('./CommandPaletteProvider');

        await renderScreen(
            <CommandPaletteProvider>
                <Child />
            </CommandPaletteProvider>,
        );

        await openFromNativeKeyboard();
        expect(routerPushSpy).toHaveBeenCalledWith({ pathname: '/search', params: {} });
    });

    it('defers command construction to the native Universal Search route', async () => {
        const { renderScreen } = await import('@/dev/testkit');
        const { CommandPaletteProvider } = await import('./CommandPaletteProvider');

        await renderScreen(
            <CommandPaletteProvider>
                <Child />
            </CommandPaletteProvider>,
        );

        expect(buildCommandPaletteCommands).not.toHaveBeenCalled();
    });
});

function Child() {
    return React.createElement('Child');
}

async function openFromNativeKeyboard(modifier: 'meta' | 'ctrl' = 'meta'): Promise<void> {
    expect(capturedNative.listeners.size).toBe(1);
    await act(async () => {
        for (const listener of capturedNative.listeners) listener({
            key: 'k',
            code: 'KeyK',
            modifiers: { shift: false, ctrl: modifier === 'ctrl', meta: modifier === 'meta', alt: false },
            repeat: false,
            target: 'native-search',
            isEditableTarget: false,
        });
    });
}
