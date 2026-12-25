import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
    createDeferred,
    createSessionFixture,
    flushHookEffects,
    invokeTestInstanceHandler,
    renderHook,
    renderScreen,
    standardCleanup,
} from '@/dev/testkit';
import { desktopHttpFrame } from '@/dev/testkit/harness/desktopHttpHost';
import { settingsDefaults } from '@/sync/domains/settings/settings';
import { localSettingsDefaults } from '@/sync/domains/settings/localSettings';
import { storage } from '@/sync/domains/state/storageStore';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const desktopHostMock = vi.hoisted(() => ({
    isDesktop: true,
    hostKind: 'tauri' as 'tauri' | 'electron' | 'none',
    windowLabel: 'main' as string | null,
    invoke: vi.fn<(command: string, args?: Record<string, unknown>) => Promise<unknown>>(),
    listen: vi.fn<(event: string, handler: (payload: unknown) => void) => Promise<() => void>>(),
    eventListeners: new Map<string, Set<(payload: unknown) => void>>(),
    unlistenCount: 0,
    reset() {
        this.isDesktop = true;
        this.hostKind = 'tauri';
        this.windowLabel = 'main';
        this.invoke.mockReset();
        this.listen.mockReset();
        this.eventListeners.clear();
        this.unlistenCount = 0;
        this.listen.mockImplementation(async (event, handler) => {
            let set = this.eventListeners.get(event);
            if (!set) {
                set = new Set();
                this.eventListeners.set(event, set);
            }
            set.add(handler);
            return () => {
                set?.delete(handler);
                if (set?.size === 0) this.eventListeners.delete(event);
                this.unlistenCount += 1;
            };
        });
    },
    emit(event: string, payload: unknown) {
        for (const handler of [...(this.eventListeners.get(event) ?? [])]) {
            handler(payload);
        }
    },
}));

const windowBridgeMock = vi.hoisted(() => ({
    listenDesktopWindowState: vi.fn<(cb: (s: { isMaximized: boolean; isFullscreen: boolean }) => void) => Promise<() => Promise<void>>>(
        async () => async () => {},
    ),
}));

const chromePolicyMock = vi.hoisted(() => ({
    strategy: 'native-windows-frame' as 'none' | 'native-windows-frame' | 'custom-controls' | 'macos-traffic-lights',
    dragMode: 'command' as 'none' | 'css' | 'command',
    titlebarMouseAction: vi.fn((..._args: Parameters<typeof import('@/components/navigation/desktopWindowChrome/DesktopWindowDragRegion').handleDesktopWindowTitlebarMouseAction>) => 'none' as const),
}));

const browserHistoryMock = vi.hoisted(() => ({
    canNavigateBack: true,
    canNavigateForward: false,
}));

const activeScopeMock = vi.hoisted(() => {
    const state = {
        value: { serverId: 'server-w31f', accountId: 'account-w31f' } as { serverId: string; accountId: string } | null,
        cachedFor: null as { serverId: string; accountId: string } | null,
        cachedLifetime: null as Readonly<{
            scope: { serverId: string; accountId: string };
            isCurrent: () => boolean;
            onRetire: () => { dispose: () => void };
        }> | null,
    };
    return state;
});

const sessionRpcMock = vi.hoisted(() => vi.fn(async (..._args: unknown[]) => ({ status: 'rejected' })));
const ENABLED_FEATURE_DECISION = Object.freeze({ state: 'enabled' as const });

vi.mock('@/hooks/server/useFeatureDecision', () => ({
    useFeatureDecision: () => ENABLED_FEATURE_DECISION,
}));

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock({
        Platform: {
            OS: 'web',
            select: (spec: Record<string, unknown>) => spec.web ?? spec.default,
        },
    });
});

vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock();
});

vi.mock('@/utils/platform/desktopHost', () => ({
    isDesktopHost: () => desktopHostMock.isDesktop,
    desktopHostKind: () => desktopHostMock.hostKind,
    getDesktopHostWindowLabel: () => desktopHostMock.windowLabel,
    requireDesktopHostRole: async () => {},
    invokeDesktopHost: (command: string, args?: Record<string, unknown>) => desktopHostMock.invoke(command, args),
    listenDesktopHostEvent: (event: string, handler: (payload: unknown) => void) => desktopHostMock.listen(event, handler),
}));

vi.mock('@/utils/platform/desktopWindowBridge', () => ({
    listenDesktopWindowState: (cb: (s: { isMaximized: boolean; isFullscreen: boolean }) => void) =>
        windowBridgeMock.listenDesktopWindowState(cb),
    minimizeDesktopWindow: vi.fn(async () => {}),
    toggleDesktopWindowMaximize: vi.fn(async () => {}),
    closeDesktopWindow: vi.fn(async () => {}),
}));

vi.mock('@/hooks/ui/useDesktopWindowChromePolicy', () => ({
    useDesktopWindowChromePolicy: () => ({ strategy: chromePolicyMock.strategy }),
}));

vi.mock('@/components/navigation/desktopWindowChrome/DesktopWindowDragRegion', () => ({
    useDesktopWindowDragMode: (enabled: boolean) => (enabled ? chromePolicyMock.dragMode : 'none'),
    handleDesktopWindowTitlebarMouseAction: (...args: Parameters<typeof chromePolicyMock.titlebarMouseAction>) => chromePolicyMock.titlebarMouseAction(...args),
}));

vi.mock('@/components/appShell/workspace/workspaceBrowserTransport', () => ({
    installWorkspaceBrowserHistory: vi.fn(),
}));

vi.mock('@/utils/navigation/browserHistoryNavigation', () => ({
    BROWSER_HISTORY_NAVIGATION_CHANGED: 'happier:browser-history-navigation-changed',
    readBrowserHistoryNavigationAvailability: () => ({
        canNavigateBack: browserHistoryMock.canNavigateBack,
        canNavigateForward: browserHistoryMock.canNavigateForward,
    }),
}));

vi.mock('@/sync/domains/scope/activeServerAccountScope', () => ({
    getActiveServerAccountScope: () => activeScopeMock.value,
    captureActiveServerAccountScopeLifetime: () => {
        const captured = activeScopeMock.value;
        if (!captured) return null;
        if (activeScopeMock.cachedFor === captured && activeScopeMock.cachedLifetime) {
            return activeScopeMock.cachedLifetime;
        }
        activeScopeMock.cachedFor = captured;
        activeScopeMock.cachedLifetime = {
            scope: captured,
            isCurrent: () =>
                activeScopeMock.value?.serverId === captured.serverId
                && activeScopeMock.value?.accountId === captured.accountId,
            onRetire: () => ({ dispose: () => {} }),
        };
        return activeScopeMock.cachedLifetime;
    },
}));

vi.mock('@/sync/runtime/orchestration/serverScopedRpc/sessionRpcWithPreferredSessionScope', () => ({
    sessionRpcWithPreferredSessionScope: (...args: unknown[]) => sessionRpcMock(...args),
}));

vi.mock('@/components/appShell/runtime/mountedClientActionAddresses', () => ({
    useMountedClientActionMethods: () => ['method.a'],
}));

describe('W31-F Desktop Tauri Pass 4 Performance Cost Contracts', () => {
    beforeEach(() => {
        desktopHostMock.reset();
        windowBridgeMock.listenDesktopWindowState.mockClear();
        chromePolicyMock.strategy = 'native-windows-frame';
        chromePolicyMock.dragMode = 'command';
        chromePolicyMock.titlebarMouseAction.mockClear();
        browserHistoryMock.canNavigateBack = true;
        browserHistoryMock.canNavigateForward = false;
        activeScopeMock.value = { serverId: 'server-w31f', accountId: 'account-w31f' };
        sessionRpcMock.mockClear();
    });

    afterEach(async () => {
        await standardCleanup();
        vi.useRealTimers();
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
    });

    it('1. useHostActivelyViewed: 20 desktop focus/blur transitions while visible wake 0 viewed subscribers while focused subscribers update', async () => {
        const docListeners = new Map<string, Set<() => void>>();
        const viewListeners = new Map<string, Set<() => void>>();
        const state = { visibility: 'visible' as 'visible' | 'hidden', focused: true };
        const add = (map: Map<string, Set<() => void>>) => (event: string, listener: () => void) => {
            let set = map.get(event);
            if (!set) { set = new Set(); map.set(event, set); }
            set.add(listener);
        };
        const remove = (map: Map<string, Set<() => void>>) => (event: string, listener: () => void) => {
            map.get(event)?.delete(listener);
        };
        const emit = (map: Map<string, Set<() => void>>, event: string) => {
            for (const fn of [...(map.get(event) ?? [])]) fn();
        };

        vi.stubGlobal('document', {
            get visibilityState() { return state.visibility; },
            hasFocus: () => state.focused,
            addEventListener: add(docListeners),
            removeEventListener: remove(docListeners),
        });
        vi.stubGlobal('addEventListener', add(viewListeners));
        vi.stubGlobal('removeEventListener', remove(viewListeners));
        desktopHostMock.invoke.mockResolvedValue(true);

        const {
            subscribeToHostActivelyViewed,
            useHostActivelyFocused,
            useHostActivelyViewed,
        } = await import('@/utils/runtime/useHostActivelyViewed');

        let viewedNotifications = 0;
        let viewedRenders = 0;
        let focusedRenders = 0;
        const stopDirect = subscribeToHostActivelyViewed(() => { viewedNotifications += 1; });

        function ViewedConsumer() {
            viewedRenders += 1;
            useHostActivelyViewed();
            return null;
        }
        function FocusedConsumer() {
            focusedRenders += 1;
            useHostActivelyFocused();
            return null;
        }

        const screen = await renderScreen(
            <>
                <ViewedConsumer />
                <FocusedConsumer />
            </>,
        );
        const baselineViewedRenders = viewedRenders;
        const baselineFocusedRenders = focusedRenders;
        viewedNotifications = 0;

        for (let i = 0; i < 20; i += 1) {
            await act(async () => {
                state.focused = i % 2 === 1;
                desktopHostMock.emit(state.focused ? 'tauri://focus' : 'tauri://blur', undefined);
                emit(viewListeners, state.focused ? 'focus' : 'blur');
            });
        }

        expect(viewedNotifications).toBe(0);
        expect(viewedRenders - baselineViewedRenders).toBe(0);
        expect(focusedRenders - baselineFocusedRenders).toBe(20);

        // Real visibility hide still reaches viewed subscribers once.
        await act(async () => {
            state.focused = false;
            desktopHostMock.emit('tauri://blur', undefined);
            state.visibility = 'hidden';
            emit(docListeners, 'visibilitychange');
        });
        expect(viewedNotifications).toBe(1);
        expect(viewedRenders - baselineViewedRenders).toBe(1);

        stopDirect();
        await screen.unmount();
    });

    it('2. transferFetch: 15 bodyless GET requests allocate 0 Request/TextEncoder/TextDecoder instances and reuse cached payload framing', async () => {
        // Pre-build the raw response frame before counting allocations so harness encoding is excluded.
        const prebuiltResponseFrame = desktopHttpFrame({
            status: 200,
            statusText: 'OK',
            url: 'https://api.example.test/v1/sessions',
            headers: [['content-type', 'application/json']],
            streamed: false,
        }, '{"ok":true}');
        desktopHostMock.invoke.mockImplementation(async (command) => {
            if (command !== 'desktop_http_fetch') throw new Error(`Unexpected command: ${command}`);
            return prebuiltResponseFrame;
        });

        const { resolveTauriRuntimeFetch } = await import('@/utils/platform/tauri/transferFetch');
        const runtimeFetch = await resolveTauriRuntimeFetch('https://api.example.test/v1/sessions');
        expect(runtimeFetch).not.toBeNull();

        // Warm one call so any lazy singleton init is settled before counting hot-path allocations.
        const warm = await runtimeFetch!('https://api.example.test/v1/sessions', {
            headers: { authorization: 'Bearer tok' },
        });
        expect(await warm.json()).toEqual({ ok: true });

        let requestConstructions = 0;
        let textEncoderConstructions = 0;
        let textDecoderConstructions = 0;
        const OriginalRequest = globalThis.Request;
        const OriginalTextEncoder = globalThis.TextEncoder;
        const OriginalTextDecoder = globalThis.TextDecoder;

        vi.stubGlobal('Request', class TrackedRequest extends OriginalRequest {
            constructor(input: RequestInfo | URL, init?: RequestInit) {
                requestConstructions += 1;
                super(input, init);
            }
        });
        vi.stubGlobal('TextEncoder', class TrackedTextEncoder extends OriginalTextEncoder {
            constructor() {
                textEncoderConstructions += 1;
                super();
            }
        });
        vi.stubGlobal('TextDecoder', class TrackedTextDecoder extends OriginalTextDecoder {
            constructor(...args: ConstructorParameters<typeof OriginalTextDecoder>) {
                textDecoderConstructions += 1;
                super(...args);
            }
        });

        for (let i = 0; i < 15; i += 1) {
            const res = await runtimeFetch!(`https://api.example.test/v1/sessions?page=${i}`, {
                method: 'GET',
                headers: { 'x-request-seq': String(i) },
            });
            expect(res.status).toBe(200);
            expect(await res.json()).toEqual({ ok: true });
        }

        expect(requestConstructions).toBe(0);
        expect(textEncoderConstructions).toBe(0);
        expect(textDecoderConstructions).toBe(0);
    });

    it('3. desktopWindowActionBridge: 6 concurrent actions share 1 native action-result listener and clean up when last settles', async () => {
        desktopHostMock.windowLabel = 'capture';
        desktopHostMock.invoke.mockResolvedValue(undefined);
        const { executeDesktopWindowActionWithResult } = await import('@/utils/platform/desktopWindowActionBridge');

        const pending = Array.from({ length: 6 }, (_, i) =>
            executeDesktopWindowActionWithResult({
                windowLabel: 'capture',
                requestId: `req-${i}`,
                actionIdentifier: 'screenCapture.send',
                data: { index: i },
            }),
        );
        await flushHookEffects();

        expect(desktopHostMock.listen).toHaveBeenCalledTimes(1);
        expect(desktopHostMock.invoke).toHaveBeenCalledTimes(6);

        for (let i = 0; i < 6; i += 1) {
            desktopHostMock.emit('desktopWindow://action-result', {
                windowLabel: 'capture',
                requestId: `req-${i}`,
                phase: 'settled',
                ok: true,
                result: { index: i },
            });
        }

        const results = await Promise.all(pending);
        expect(results.map((r) => (r.result as { index: number }).index)).toEqual([0, 1, 2, 3, 4, 5]);
        expect(desktopHostMock.eventListeners.size).toBe(0);
        expect(desktopHostMock.unlistenCount).toBe(1);
    });

    it('4. desktopWebViewBridge: 5 views multiplex 1 desktop-browser-view listener and 5 concurrent availability reads coalesce to 1 IPC', async () => {
        const availDeferred = createDeferred<Record<string, unknown>>();
        desktopHostMock.invoke.mockImplementation(async (command) => {
            if (command === 'desktop_browser_get_availability') return availDeferred.promise;
            return { ok: true };
        });

        const {
            readDesktopWebViewNativeAvailability,
            subscribeDesktopBrowserView,
        } = await import('@/sync/domains/browser/adapters/desktopWebViewBridge');

        // 5 concurrent availability probes coalesce onto 1 IPC.
        const probes = Array.from({ length: 5 }, () => readDesktopWebViewNativeAvailability());
        availDeferred.resolve({
            available: true,
            platform: 'macos',
            primitive: 'macosNsViewWebKit',
            renderEngine: 'desktopWebView',
            producer: 'tauriWryNativeChildView',
            privilegedIpc: false,
            supports: {
                navigation: true,
                goBackForward: true,
                reload: true,
                stop: true,
                pageInfoDiagnostics: true,
                nativeDevtools: true,
                capture: true,
                recording: false,
                automation: true,
            },
            disabledReasons: [],
        });
        const settled = await Promise.all(probes);
        expect(settled.every((item) => item.available === true)).toBe(true);
        expect(
            desktopHostMock.invoke.mock.calls.filter(([cmd]) => cmd === 'desktop_browser_get_availability'),
        ).toHaveLength(1);

        // 5 subscribed browser views share 1 native listener and route O(1) to the target view only.
        const listeners = Array.from({ length: 5 }, () => vi.fn());
        const unsubs = await Promise.all(
            listeners.map((fn, i) =>
                subscribeDesktopBrowserView({ browserSessionId: 'bs-1', viewId: `view-${i}` }, fn),
            ),
        );
        expect(
            desktopHostMock.listen.mock.calls.filter(([ev]) => ev === 'desktop-browser-view'),
        ).toHaveLength(1);

        desktopHostMock.emit('desktop-browser-view', {
            kind: 'diagnosticsAvailable',
            browserSessionId: 'bs-1',
            viewId: 'view-3',
        });
        expect(listeners[3]).toHaveBeenCalledTimes(1);
        expect(listeners[0]).not.toHaveBeenCalled();
        expect(listeners[4]).not.toHaveBeenCalled();

        for (const unsub of unsubs) unsub();
        expect(desktopHostMock.eventListeners.size).toBe(0);
        expect(desktopHostMock.unlistenCount).toBe(1);
    });

    it('5. useDesktopSidebarHistoryNavigationAvailability: 15 unchanged history events cause 0 sidebar chrome re-renders', async () => {
        const eventListeners = new Map<string, Set<() => void>>();
        vi.stubGlobal('history', { pushState: vi.fn(), replaceState: vi.fn() });
        vi.stubGlobal('addEventListener', (event: string, fn: () => void) => {
            let set = eventListeners.get(event);
            if (!set) { set = new Set(); eventListeners.set(event, set); }
            set.add(fn);
        });
        vi.stubGlobal('removeEventListener', (event: string, fn: () => void) => {
            eventListeners.get(event)?.delete(fn);
        });

        const { useDesktopSidebarHistoryNavigationAvailability } = await import(
            '@/components/navigation/shell/desktopChrome/useDesktopSidebarHistoryNavigationAvailability'
        );

        let renders = 0;
        const hook = await renderHook(() => {
            renders += 1;
            return useDesktopSidebarHistoryNavigationAvailability();
        });
        await flushHookEffects();
        const baselineRenders = renders;
        expect(baselineRenders).toBe(1);

        for (let i = 0; i < 15; i += 1) {
            await act(async () => {
                for (const fn of [...(eventListeners.get('happier:browser-history-navigation-changed') ?? [])]) fn();
            });
        }
        expect(renders - baselineRenders).toBe(0);

        // Real transition commits once.
        browserHistoryMock.canNavigateForward = true;
        await act(async () => {
            for (const fn of [...(eventListeners.get('happier:browser-history-navigation-changed') ?? [])]) fn();
        });
        expect(renders - baselineRenders).toBe(1);
        expect(hook.getCurrent()?.canNavigateForward).toBe(true);
        await hook.unmount();
    });

    it('6. useResolvedDesktopWindowControls: native-windows-frame registers 0 window-state listeners', async () => {
        chromePolicyMock.strategy = 'native-windows-frame';
        const { useResolvedDesktopWindowControls } = await import(
            '@/components/navigation/shell/desktopChrome/useResolvedDesktopWindowControls'
        );

        const hook = await renderHook(() => useResolvedDesktopWindowControls({ variant: 'expanded' }));
        await flushHookEffects();

        expect(hook.getCurrent()).toBeNull();
        expect(windowBridgeMock.listenDesktopWindowState).not.toHaveBeenCalled();
        await hook.unmount();
    });

    it('7. DesktopMainContentDragSurface: 15 leftOffsetPx resize updates keep 1 document mousedown listener', async () => {
        const addListener = vi.fn();
        const removeListener = vi.fn();
        vi.stubGlobal('document', {
            addEventListener: addListener,
            removeEventListener: removeListener,
        });
        const { DesktopMainContentDragSurface } = await import(
            '@/components/navigation/desktopWindowChrome/DesktopMainContentDragSurface'
        );

        const screen = await renderScreen(
            <DesktopMainContentDragSurface enabled leftOffsetPx={240}>
                <React.Fragment />
            </DesktopMainContentDragSurface>,
        );
        await flushHookEffects();
        expect(addListener).toHaveBeenCalledTimes(1);

        for (let width = 244; width <= 300; width += 4) {
            await screen.update(
                <DesktopMainContentDragSurface enabled leftOffsetPx={width}>
                    <React.Fragment />
                </DesktopMainContentDragSurface>,
            );
        }

        expect(addListener).toHaveBeenCalledTimes(1);
        expect(removeListener).toHaveBeenCalledTimes(0);

        // Verify latest leftOffsetPx (300) is honored by the single stable listener.
        const handler = addListener.mock.calls[0]![1] as (e: { clientX: number; clientY: number }) => void;
        handler({ clientX: 280, clientY: 10 });
        expect(chromePolicyMock.titlebarMouseAction).not.toHaveBeenCalled();
        handler({ clientX: 320, clientY: 10 });
        expect(chromePolicyMock.titlebarMouseAction).toHaveBeenCalledTimes(1);

        await screen.unmount();
        expect(removeListener).toHaveBeenCalledTimes(1);
    });

    it('8. desktopPetOverlayBridge: starting a new drag or reset cancels pending momentum timers (0 stale momentum IPCs)', async () => {
        vi.useFakeTimers();
        desktopHostMock.invoke.mockImplementation(async (command) => {
            if (command === 'desktop_pet_overlay_release_drag_velocity') {
                return {
                    generation: 1,
                    tickMs: 16,
                    deltas: [
                        { dx: 10, dy: 0, delayMs: 16 },
                        { dx: 8, dy: 0, delayMs: 16 },
                        { dx: 5, dy: 0, delayMs: 16 },
                    ],
                };
            }
            return undefined;
        });

        const {
            releaseDesktopPetOverlayDragVelocity,
            startDesktopPetOverlayDragSession,
        } = await import('@/components/pets/desktop/bridge/desktopPetOverlayBridge');

        await releaseDesktopPetOverlayDragVelocity({
            pointerId: 1,
            vx: 500,
            vy: 0,
            sampleWindowMs: 100,
        });

        // Start a new drag immediately before any momentum tick fires.
        await startDesktopPetOverlayDragSession({
            pointerId: 2,
            screenX: 100,
            screenY: 100,
            startedAtMs: 1000,
        });

        await vi.advanceTimersByTimeAsync(200);
        const momentumCalls = desktopHostMock.invoke.mock.calls.filter(
            ([cmd]) => cmd === 'desktop_pet_overlay_apply_momentum_delta',
        );
        expect(momentumCalls).toHaveLength(0);
    });

    it('9. useDesktopActivityOverlayState: skips redundant second catch-up IPC when a live native state event already landed', async () => {
        const initialRead = createDeferred<Record<string, unknown>>();
        const listenDeferred = createDeferred<() => void>();
        let liveHandler: ((payload: unknown) => void) | undefined;

        desktopHostMock.invoke.mockReturnValue(initialRead.promise);
        desktopHostMock.listen.mockImplementation(async (_event, handler) => {
            liveHandler = handler;
            return listenDeferred.promise;
        });
        vi.stubGlobal('window', { location: { href: 'https://happier.test/desktop/activity-overlay' } });

        const { useDesktopActivityOverlayState } = await import(
            '@/activity/adapters/desktop/runtime/useDesktopActivityOverlayState'
        );
        const { resolveDesktopOverlayPolicy } = await import(
            '@/activity/adapters/desktop/runtime/resolveDesktopOverlayPolicy'
        );

        const sample = (title: string) => ({
            visible: true,
            surface: 'collapsed' as const,
            model: {
                visible: true,
                generatedAt: 1,
                faces: { faces: [], overflowCount: 0 },
                conversation: null,
                collapsed: { title, statusText: null, defaultTarget: 'open-primary-session', sessionCount: 1, activity: 'quiet' as const },
                expanded: { title, rows: [] },
            },
            policy: resolveDesktopOverlayPolicy({ desktopOverlayEnabled: true }),
        });

        const hook = await renderHook(useDesktopActivityOverlayState);
        // Native event arrives while initial read and subscription are settling.
        await act(async () => {
            liveHandler?.(sample('LivePush'));
        });
        listenDeferred.resolve(() => {});
        initialRead.resolve(sample('InitialStale'));
        await flushHookEffects();

        expect(hook.getCurrent()?.model.collapsed.title).toBe('LivePush');
        expect(
            desktopHostMock.invoke.mock.calls.filter(([cmd]) => cmd === 'desktop_activity_overlay_get_window_state'),
        ).toHaveLength(1);
        await hook.unmount();
    });

    it('10. CurrentSessionPresentationRuntime: 10 equal profileScope echoes issue 1 surface IPC and 20 streaming ticks over 25 background sessions do 0 RPC/async bind churn', async () => {
        desktopHostMock.invoke.mockResolvedValue([]);
        const { CurrentSessionPresentationRuntime } = await import(
            '@/components/sessions/presentation/CurrentSessionPresentationRuntime'
        );

        const initial = storage.getState();
        const sessions: Record<string, ReturnType<typeof createSessionFixture>> = {};
        for (let i = 0; i < 25; i += 1) {
            sessions[`bg-session-${i}`] = createSessionFixture({
                id: `bg-session-${i}`,
                serverId: 'server-w31f',
                active: true,
            });
        }
        storage.setState({
            ...initial,
            profileScope: { serverId: 'server-w31f', accountId: 'account-w31f' },
            sessions,
        });

        const screen = await renderScreen(<CurrentSessionPresentationRuntime />);
        await flushHookEffects();

        const surfaceCallsBefore = desktopHostMock.invoke.mock.calls.filter(
            ([cmd]) => cmd === 'desktop_app_window_surface',
        ).length;
        expect(surfaceCallsBefore).toBe(1);

        // Emit 10 fresh profileScope objects with identical serverId/accountId.
        for (let i = 0; i < 10; i += 1) {
            await act(async () => {
                storage.setState({
                    profileScope: { serverId: 'server-w31f', accountId: 'account-w31f' },
                });
            });
        }
        await flushHookEffects();

        const surfaceCallsAfter = desktopHostMock.invoke.mock.calls.filter(
            ([cmd]) => cmd === 'desktop_app_window_surface',
        ).length;
        expect(surfaceCallsAfter).toBe(1);

        // 20 streaming session ticks over 25 background sessions with no mounted composer/adapter:
        // Before fix, syncAll scheduled async syncSession for all 25 sessions on every tick (500+ extra
        // storage.getState() reads inside syncSession/isCurrentSessionRowAtAddress).
        // After fix, syncAll checks mounted targets synchronously and skips all 25 background sessions.
        const getStateSpy = vi.spyOn(storage, 'getState');
        for (let tick = 0; tick < 20; tick += 1) {
            await act(async () => {
                storage.setState((prev) => ({
                    sessions: {
                        ...prev.sessions,
                        'bg-session-0': {
                            ...prev.sessions['bg-session-0']!,
                            updatedAt: 1_000 + tick,
                        },
                    },
                }));
            });
        }
        await flushHookEffects();
        // Each tick should read storage.getState() at most a small constant number of times (<= 3 per tick),
        // never O(sessions) = 25+ per tick.
        expect(getStateSpy.mock.calls.length).toBeLessThanOrEqual(60);

        await screen.unmount();
        storage.setState(initial);
    });

    it('11. DesktopPetOverlayRoute: retains structurally equal native layout/activity (0 ResizeObserver churn) and coalesces queued drag moves into 1 summed IPC', async () => {
        let resizeObserverConstructions = 0;
        class FakeResizeObserver {
            observe = vi.fn();
            disconnect = vi.fn();
            constructor(_cb: () => void) {
                resizeObserverConstructions += 1;
            }
        }
        class TestPointerEvent extends Event {
            clientX: number;
            clientY: number;
            screenX: number;
            screenY: number;
            pointerId: number;
            button: number;
            constructor(type: string, init: { clientX: number; clientY: number; screenX: number; screenY: number; pointerId: number; button?: number; timeStamp: number; target?: unknown }) {
                super(type);
                this.clientX = init.clientX;
                this.clientY = init.clientY;
                this.screenX = init.screenX;
                this.screenY = init.screenY;
                this.pointerId = init.pointerId;
                this.button = init.button ?? 0;
                Object.defineProperty(this, 'timeStamp', { value: init.timeStamp, configurable: true });
                Object.defineProperty(this, 'target', { value: init.target, configurable: true });
            }
        }
        const fakeWindow = Object.assign(new EventTarget(), { innerWidth: 320, innerHeight: 260 });
        vi.stubGlobal('window', fakeWindow);
        vi.stubGlobal('ResizeObserver', FakeResizeObserver);
        vi.stubGlobal('PointerEvent', TestPointerEvent);

        const makePayload = () => ({
            visible: true,
            inputLocked: false,
            monitorId: 'm1',
            logicalPosition: { x: 100, y: 100 },
            logicalSize: { width: 120, height: 120 },
            scaleFactor: 2,
            lastPlacementRecoveryCode: null,
            activity: {
                state: 'quiet' as const,
                sessionId: null,
                trayItems: [],
            },
            layout: {
                placement: 'bottomEnd',
                window: { width: 120, height: 120 },
                mascot: { x: 0, y: 0, width: 96, height: 96 },
                tray: null,
                controls: { x: 80, y: 10, width: 30, height: 30 },
            },
        });

        const dragStartDeferred = createDeferred<void>();
        desktopHostMock.invoke.mockImplementation(async (command) => {
            if (command === 'desktop_pet_overlay_read_window_state') return makePayload();
            if (command === 'desktop_pet_overlay_start_drag_session') return dragStartDeferred.promise;
            return undefined;
        });

        const initialStorage = storage.getState();
        storage.setState({
            ...initialStorage,
            settings: {
                ...settingsDefaults,
                petsEnabled: true,
                petsSelectedPetRef: { kind: 'builtIn', petId: 'blink' },
            },
            localSettings: {
                ...localSettingsDefaults,
                petsEnabledOverride: 'enabled',
                petsCompanionSizeScale: 1,
            },
        });

        const { DesktopPetOverlayRoute } = await import(
            '@/components/pets/desktop/route/DesktopPetOverlayRoute'
        );

        const screen = await renderScreen(<DesktopPetOverlayRoute activitySource="native" />);
        await flushHookEffects();

        const observersAfterMount = resizeObserverConstructions;
        expect(observersAfterMount).toBeGreaterThanOrEqual(1);

        // Push 12 structurally identical native window-state events.
        for (let i = 0; i < 12; i += 1) {
            await act(async () => {
                desktopHostMock.emit('desktop_pet_overlay_window_state_changed', makePayload());
            });
        }
        await flushHookEffects();
        expect(resizeObserverConstructions - observersAfterMount).toBe(0);

        // Now drag with 10 rapid pointermove events while startDragSession is in flight:
        // all 10 moves must coalesce into ONE desktop_pet_overlay_apply_drag_delta IPC with exact total delta.
        const target = {
            closest: (selector: string) =>
                selector.includes('data-pet-mascot') || selector.includes('data-avatar-mascot') ? {} : null,
        };
        await act(async () => {
            invokeTestInstanceHandler(screen.findByTestId('desktop-pet-overlay-hitbox'), 'onPointerDown', {
                button: 0,
                clientX: 50,
                clientY: 50,
                screenX: 500,
                screenY: 600,
                pointerId: 91,
                timeStamp: 1_000,
                target,
                currentTarget: {},
                preventDefault: vi.fn(),
                stopPropagation: vi.fn(),
            });
        });
        await act(async () => {
            // Move past drag slop (+20, +10), then 9 more (+5, +2) steps -> total dx = 65, dy = 28.
            fakeWindow.dispatchEvent(new TestPointerEvent('pointermove', {
                clientX: 70, clientY: 60, screenX: 520, screenY: 610, pointerId: 91, timeStamp: 1_010, target,
            }));
            for (let step = 1; step <= 9; step += 1) {
                fakeWindow.dispatchEvent(new TestPointerEvent('pointermove', {
                    clientX: 70 + step * 5,
                    clientY: 60 + step * 2,
                    screenX: 520 + step * 5,
                    screenY: 610 + step * 2,
                    pointerId: 91,
                    timeStamp: 1_010 + step * 4,
                    target,
                }));
            }
        });
        dragStartDeferred.resolve();
        await flushHookEffects();

        const dragDeltaCalls = desktopHostMock.invoke.mock.calls.filter(
            ([cmd]) => cmd === 'desktop_pet_overlay_apply_drag_delta',
        );
        expect(dragDeltaCalls).toHaveLength(1);
        expect(dragDeltaCalls[0]![1]).toEqual({
            payload: {
                pointerId: '91',
                dx: 65,
                dy: 28,
                coordinateSpace: 'screen',
            },
        });

        await screen.unmount();
        storage.setState(initialStorage);
    });
});
