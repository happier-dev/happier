import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createDeferred, flushHookEffects, renderHook, renderScreen, standardCleanup } from '@/dev/testkit';
import { createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { createManualSystemTaskRunner } from '@/dev/testkit/harness/manualSystemTaskRunner';
import { profileDefaults } from '@/sync/domains/profiles/profile';
import type { Session } from '@/sync/domains/state/storageTypes';
import { publishLocalDaemonStatus, subscribeLocalDaemonSharedState } from '@/components/settings/machines/localControl/localDaemonSharedState';
import type { LocalDaemonStatusData } from '@/components/settings/machines/localControl/useLocalDaemonControl';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock({
        Platform: { OS: 'web' },
    });
});

vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock();
});

vi.mock('@tauri-apps/plugin-notification', () => ({
    isPermissionGranted: async () => true,
    requestPermission: async () => 'granted',
    sendNotification: vi.fn(),
}));

const tauriEventListenMock = vi.hoisted(() =>
    vi.fn<(event: string, handler: (hostEvent: { payload: unknown }) => void, options?: unknown) => Promise<() => void>>(),
);
vi.mock('@tauri-apps/api/event', () => ({
    listen: (event: string, handler: (hostEvent: { payload: unknown }) => void, options?: unknown) =>
        tauriEventListenMock(event, handler, options),
}));

const hostInvokeMock = vi.hoisted(() => vi.fn<(command: string, args?: Record<string, unknown>) => Promise<unknown>>());

function installTauriHost(label = 'main') {
    const listeners = new Map<string, Array<(payload: unknown) => void>>();
    const unlistenSpies: ReturnType<typeof vi.fn>[] = [];

    tauriEventListenMock.mockImplementation(async (event, handler) => {
        const list = listeners.get(event) ?? [];
        const wrapped = (payload: unknown) => handler({ payload });
        list.push(wrapped);
        listeners.set(event, list);
        const unlisten = vi.fn(() => {
            const current = listeners.get(event);
            if (!current) return;
            const index = current.indexOf(wrapped);
            if (index >= 0) current.splice(index, 1);
            if (current.length === 0) listeners.delete(event);
        });
        unlistenSpies.push(unlisten);
        return unlisten;
    });

    const internals = {
        metadata: { currentWindow: { label } },
        invoke: (command: string, args?: Record<string, unknown>) => hostInvokeMock(command, args),
    };
    vi.stubGlobal('__TAURI_INTERNALS__', internals);
    vi.stubGlobal('navigator', { userAgent: 'Mozilla/5.0 (Tauri)' });
    vi.stubGlobal('window', {
        location: { href: 'https://happier.test/' },
        __TAURI_INTERNALS__: internals,
        addEventListener: () => {},
        removeEventListener: () => {},
    });

    return {
        listeners,
        unlistenSpies,
        emit(event: string, payload: unknown) {
            for (const handler of [...(listeners.get(event) ?? [])]) {
                handler(payload);
            }
        },
        countCommand(command: string) {
            return hostInvokeMock.mock.calls.filter(([name]) => name === command).length;
        },
        countListen(event: string) {
            return tauriEventListenMock.mock.calls.filter(([name]) => name === event).length;
        },
    };
}

describe('W26-I Desktop Tauri host performance cost contracts', () => {
    beforeEach(() => {
        hostInvokeMock.mockReset();
        tauriEventListenMock.mockReset();
    });

    afterEach(async () => {
        standardCleanup();
        await act(async () => {
            await Promise.resolve();
        });
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
    });

    it('shares one chrome policy and window state acquisition across mounted controls, drag surfaces, and window gestures', async () => {
        const host = installTauriHost('main');
        let nativeTitleBar = false;
        hostInvokeMock.mockImplementation(async (command, args) => {
            if (command === 'desktop_set_native_title_bar') {
                nativeTitleBar = args?.useNativeTitleBar === true;
                return {
                    strategy: nativeTitleBar ? 'native-windows-frame' : 'custom-controls',
                    canSetNativeTitleBar: true,
                    useNativeTitleBar: nativeTitleBar,
                };
            }
            if (command === 'desktop_get_window_chrome_policy') {
                return {
                    strategy: nativeTitleBar ? 'native-windows-frame' : 'custom-controls',
                    canSetNativeTitleBar: true,
                    useNativeTitleBar: nativeTitleBar,
                };
            }
            if (command === 'desktop_get_window_state') {
                return { isMaximized: false, isFullscreen: false };
            }
            return true;
        });

        const { useDesktopWindowChromePolicy } = await import('@/hooks/ui/useDesktopWindowChromePolicy');
        const { useDesktopWindowDragMouseProps } = await import('@/components/navigation/desktopWindowChrome/DesktopWindowDragRegion');
        const { useResolvedDesktopWindowControls } = await import('@/components/navigation/shell/desktopChrome/useResolvedDesktopWindowControls');
        const {
            setDesktopNativeTitleBar,
            startDesktopWindowDragging,
            toggleDesktopWindowMaximize,
        } = await import('@/utils/platform/desktopWindowBridge');

        let latestPolicyStrategy = 'none';
        function DesktopWindowChromeConsumers() {
            const controlsA = useResolvedDesktopWindowControls({ variant: 'expanded' });
            const controlsB = useResolvedDesktopWindowControls({ variant: 'collapsed' });
            useDesktopWindowDragMouseProps(true);
            useDesktopWindowDragMouseProps(true);
            useDesktopWindowDragMouseProps(false);
            const policy = useDesktopWindowChromePolicy();
            latestPolicyStrategy = policy.strategy;
            return (
                <>
                    {controlsA}
                    {controlsB}
                </>
            );
        }

        const screen = await renderScreen(<DesktopWindowChromeConsumers />);
        await act(async () => {
            await flushHookEffects({ cycles: 3, turns: 3 });
        });

        // One shared policy read, one shared window state read, and one shared native state listener.
        expect(latestPolicyStrategy).toBe('custom-controls');
        expect(host.countCommand('desktop_get_window_chrome_policy')).toBe(1);
        expect(host.countCommand('desktop_get_window_state')).toBe(1);
        expect(host.countListen('desktopWindow://state')).toBe(1);

        // Window gestures consume the already-owned policy with zero extra policy IPC round-trips.
        for (let i = 0; i < 5; i += 1) {
            await startDesktopWindowDragging();
        }
        await toggleDesktopWindowMaximize();
        await toggleDesktopWindowMaximize();
        expect(host.countCommand('desktop_get_window_chrome_policy')).toBe(1);
        expect(host.countCommand('desktop_start_window_dragging')).toBe(5);
        expect(host.countCommand('desktop_toggle_window_maximize')).toBe(2);

        // Real-change control: writer updates every subscriber immediately without re-reading policy.
        await act(async () => {
            await setDesktopNativeTitleBar(true);
        });
        expect(latestPolicyStrategy).toBe('native-windows-frame');
        expect(host.countCommand('desktop_get_window_chrome_policy')).toBe(1);

        await screen.unmount();
    });

    it('overlaps host availability event listener setup in parallel at cold open', async () => {
        vi.resetModules();
        installTauriHost('main');
        const firstListen = createDeferred<() => void>();
        const secondListen = createDeferred<() => void>();
        const startedEvents: string[] = [];
        tauriEventListenMock.mockImplementation((event) => {
            startedEvents.push(event);
            return startedEvents.length === 1 ? firstListen.promise : secondListen.promise;
        });
        hostInvokeMock.mockResolvedValue({
            activity: { kind: 'available' },
            pet: { kind: 'available' },
            windows: { kind: 'available' },
        });

        const desktopHost = await import('@/utils/platform/desktopHost');
        const pending = desktopHost.getDesktopHostAvailability();

        // Both native listeners must start concurrently before the first resolves.
        await vi.waitFor(() => expect(startedEvents).toEqual([
            'activityOverlay://state',
            'desktop_pet_overlay_window_state_changed',
        ]));

        firstListen.resolve(() => {});
        secondListen.resolve(() => {});
        const availability = await pending;
        expect(availability.windows.kind).toBe('available');
        expect(hostInvokeMock).toHaveBeenCalledTimes(1);
        expect(hostInvokeMock).toHaveBeenCalledWith('desktop_host_get_availability', undefined);
    });

    it('skips redundant desktop_get_glass_state on main cold open and suppresses focus/blur root commits', async () => {
        const host = installTauriHost('main');
        const liveState = {
            supported: true,
            materialLive: true,
            reduceTransparency: false,
            highContrast: false,
            windowActive: true,
        };
        hostInvokeMock.mockResolvedValue(liveState);

        const { GlassMaterialRuntime, useGlassRuntimeEnvironment } = await import('@/components/ui/glass/GlassMaterialRuntime');
        let observedReduceTransparency: boolean | undefined = false;
        function Probe() {
            const env = useGlassRuntimeEnvironment();
            observedReduceTransparency = env.reduceTransparency;
            return null;
        }

        let commits = 0;
        const onRender = () => {
            commits += 1;
        };

        const screen = await renderScreen(
            <React.Profiler id="glass-root" onRender={onRender}>
                <GlassMaterialRuntime>
                    <Probe />
                </GlassMaterialRuntime>
            </React.Profiler>,
        );
        await act(async () => {
            await flushHookEffects({ cycles: 3, turns: 3 });
        });

        // Main window applies material and receives live state from that single IPC (no redundant get_glass_state).
        expect(host.countCommand('desktop_get_glass_state')).toBe(0);
        expect(host.countCommand('desktop_apply_glass_material')).toBe(1);

        const commitsAfterSettle = commits;
        // Ten focus/blur cycles only flip `windowActive`, which GlassMaterialRuntime does not consume.
        for (let i = 0; i < 10; i += 1) {
            await act(async () => {
                host.emit('desktopGlass://state', {
                    ...liveState,
                    windowActive: i % 2 === 0,
                });
            });
        }
        expect(commits).toBe(commitsAfterSettle);

        // Real-change control: Reduce Transparency propagates immediately.
        await act(async () => {
            host.emit('desktopGlass://state', {
                ...liveState,
                materialLive: false,
                reduceTransparency: true,
            });
        });
        expect(observedReduceTransparency).toBe(true);
        expect(commits).toBe(commitsAfterSettle + 1);

        await screen.unmount();
    });

    it('suppresses unchanged local daemon status publications and scopes useAppAccountIdentity to profile changes', async () => {
        const manual = createManualSystemTaskRunner();
        const listener = vi.fn();
        const unsubscribe = subscribeLocalDaemonSharedState(manual.runner, listener);

        const buildStatus = (daemonRunning: boolean): LocalDaemonStatusData => ({
            serviceInstalled: true,
            daemonRunning,
            needsAuth: false,
            machineId: 'machine-1',
            daemonServerUrl: 'https://home.example.test',
            daemonAccountId: 'acct-1',
            serviceAutostart: 'at-login',
            runningManagedServiceCount: daemonRunning ? 1 : 0,
            serviceRowsComplete: true,
            serviceRows: [
                {
                    relayUrl: 'https://home.example.test',
                    state: daemonRunning ? 'connected' : 'offline',
                    appManaged: true,
                    serviceTargetMode: 'default-following',
                    actions: daemonRunning ? ['restart', 'stop'] : ['start'],
                },
            ],
        });

        publishLocalDaemonStatus(manual.runner, buildStatus(true));
        expect(listener).toHaveBeenCalledTimes(1);

        // Ten fresh semantically-identical status payloads must emit 0 notifications.
        for (let i = 0; i < 10; i += 1) {
            publishLocalDaemonStatus(manual.runner, buildStatus(true));
        }
        expect(listener).toHaveBeenCalledTimes(1);

        // Real change emits once.
        publishLocalDaemonStatus(manual.runner, buildStatus(false));
        expect(listener).toHaveBeenCalledTimes(2);
        unsubscribe();

        // Scoped profile selector: unrelated store writes must not trigger commits; real profile change commits once.
        const { storage } = await import('@/sync/domains/state/storageStore');
        const { useAppAccountIdentity } = await import('@/components/settings/machines/localControl/useThisComputerConnection');
        const previousStorage = storage.getState();
        try {
            storage.setState({ profile: { ...profileDefaults, id: 'acct-1', firstName: 'Ada' } });
            let accountId: string | null = null;
            let commits = 0;
            function IdentityProbe() {
                accountId = useAppAccountIdentity().accountId;
                return null;
            }
            const screen = await renderScreen(
                <React.Profiler id="account-identity" onRender={() => { commits += 1; }}>
                    <IdentityProbe />
                </React.Profiler>,
            );
            expect(accountId).toBe('acct-1');
            const commitsAfterMount = commits;

            for (let i = 0; i < 20; i += 1) {
                await act(async () => {
                    storage.setState({
                        sessionMessages: {
                            ...storage.getState().sessionMessages,
                        },
                    });
                });
            }
            expect(commits).toBe(commitsAfterMount);

            await act(async () => {
                storage.setState({ profile: { ...profileDefaults, id: 'acct-2', firstName: 'Grace' } });
            });
            expect(accountId).toBe('acct-2');
            expect(commits).toBe(commitsAfterMount + 1);
            await screen.unmount();
        } finally {
            storage.setState(previousStorage, true);
        }
    });

    it('keeps GuardStopWarningDesktopBanners from re-parsing unchanged session metadata during streaming updates', async () => {
        installTauriHost('main');
        hostInvokeMock.mockImplementation(async (command) => {
            if (command === 'desktop_capture_read_state') return { status: 'idle' };
            return undefined;
        });
        const { storage } = await import('@/sync/domains/state/storageStore');
        const previousStorage = storage.getState();

        let guardFieldReads = 0;
        const sessions: Record<string, Session> = {};
        for (let i = 0; i < 25; i += 1) {
            const metadata = { path: `/w/${i}`, host: 'host', homeDir: '/u', machineId: 'm-1' };
            Object.defineProperty(metadata, 'sessionGuardStateV1', {
                configurable: true,
                enumerable: true,
                get() {
                    guardFieldReads += 1;
                    return undefined;
                },
            });
            const fixture = createSessionFixture({
                id: `session-${i}`,
                active: true,
                serverId: 'home-1',
                metadata: metadata as Session['metadata'],
            });
            sessions[fixture.id] = fixture;
        }
        try {
            storage.setState({
                profileScope: { serverId: 'home-1', accountId: 'owner-1' },
                sessions,
            });

            const { GuardStopWarningDesktopBanners } = await import('@/activity/notifications/runtime/GuardStopWarningDesktopBanners');
            const screen = await renderScreen(<GuardStopWarningDesktopBanners />);
            await act(async () => {
                await flushHookEffects({ cycles: 2, turns: 2 });
            });

            // Initial mount parsed each session's metadata once; streaming updates that touch session
            // presence/thinking without replacing metadata must trigger 0 metadata guard re-reads.
            guardFieldReads = 0;
            for (let i = 0; i < 20; i += 1) {
                await act(async () => {
                    const current = storage.getState().sessions;
                    storage.setState({
                        sessions: {
                            ...current,
                            'session-0': {
                                ...current['session-0']!,
                                updatedAt: 1000 + i,
                                thinking: i % 2 === 0,
                            },
                        },
                    });
                });
            }
            expect(guardFieldReads).toBe(0);
            await screen.unmount();
        } finally {
            storage.setState(previousStorage, true);
        }
    });

    it('suppresses duplicate sync_desktop_pet_overlay_state IPC pushes across structurally equal activity updates', async () => {
        vi.resetModules();
        const host = installTauriHost('main');
        hostInvokeMock.mockImplementation(async (command) => {
            if (command === 'desktop_host_get_availability') {
                return { activity: { kind: 'available' }, pet: { kind: 'available' }, windows: { kind: 'available' } };
            }
            return undefined;
        });
        const { getDesktopHostAvailability } = await import('@/utils/platform/desktopHost');
        await getDesktopHostAvailability();
        hostInvokeMock.mockClear();

        const { DesktopPetOverlayRuntime } = await import('@/components/pets/desktop/runtime/DesktopPetOverlayRuntime');
        const makeProps = (state: 'quiet' | 'working') => ({
            visible: true,
            expanded: false,
            window: { width: 192, height: 208 },
            nativeMouseTrackingEnabled: false,
            activity: {
                state,
                address: null,
                sessionId: null,
                trayItems: [],
            } as const,
            policy: {
                enabled: true,
                alwaysOnTop: true,
                inputLocked: false,
                anchor: 'bottomRight' as const,
            },
        });

        const screen = await renderScreen(<DesktopPetOverlayRuntime {...makeProps('quiet')} />);
        await act(async () => {
            await flushHookEffects({ cycles: 2, turns: 2 });
        });
        expect(host.countCommand('sync_desktop_pet_overlay_state')).toBe(1);

        // Ten re-renders with fresh structurally identical activity/window objects must emit 0 IPC pushes.
        for (let i = 0; i < 10; i += 1) {
            await act(async () => {
                screen.update(<DesktopPetOverlayRuntime {...makeProps('quiet')} />);
            });
        }
        expect(host.countCommand('sync_desktop_pet_overlay_state')).toBe(1);

        // Real change pushes once.
        await act(async () => {
            screen.update(<DesktopPetOverlayRuntime {...makeProps('working')} />);
        });
        expect(host.countCommand('sync_desktop_pet_overlay_state')).toBe(2);

        await screen.unmount();
        await act(async () => {
            await flushHookEffects({ cycles: 2, turns: 2 });
        });
        expect(host.countCommand('sync_desktop_pet_overlay_state')).toBe(3);
    });

    it('suppresses no-op app-window subscriber wakes, responder commits, and new-window listener churn', async () => {
        vi.resetModules();
        const host = installTauriHost('main');
        const activeRestore = createDeferred<readonly unknown[]>();
        const fullRestore = createDeferred<readonly unknown[]>();
        const restoreActiveFlags: boolean[] = [];

        hostInvokeMock.mockImplementation((command, args) => {
            if (command === 'desktop_host_get_availability') {
                return Promise.resolve({ activity: { kind: 'available' }, pet: { kind: 'available' }, windows: { kind: 'available' } });
            }
            if (command === 'desktop_app_window_restore') {
                const activeOnly = args?.activeOnly === true;
                restoreActiveFlags.push(activeOnly);
                return activeOnly ? activeRestore.promise : fullRestore.promise;
            }
            if (command === 'desktop_app_window_responders') {
                return Promise.resolve([{ homeId: 'home-1', accountId: 'acct-1', windowId: 'main' }]);
            }
            return Promise.resolve(undefined);
        });

        const { TokenStorage } = await import('@/auth/storage/tokenStorage');
        vi.spyOn(TokenStorage, 'listHomeCredentialContexts').mockResolvedValue([{ serverId: 'home-1', accountId: 'acct-1' }]);

        const { registerDesktopAppWindowWorkspace, subscribeDesktopAppWindows } = await import('@/desktop/window/appWindowRuntime');
        const onWindowChange = vi.fn();
        const unsubWindows = subscribeDesktopAppWindows(onWindowChange);
        const stopWorkspace = registerDesktopAppWindowWorkspace({
            windowId: 'main',
            layoutId: 'main',
            scope: { serverId: 'home-1', accountId: 'acct-1' },
            getState: () => ({ groups: {}, tabs: {}, splits: {}, rootNodeId: '', focusedGroupId: '', maximizedGroupId: null, fallbackTitlesByTabId: {} } as never),
            dispatch: () => {},
            catalog: [],
            activateTab: () => {},
            placementMetrics: { cascadeOffset: 24, screenInset: 24 },
        });

        await vi.waitFor(() => expect(restoreActiveFlags).toEqual([true, false]));
        activeRestore.resolve([]);
        fullRestore.resolve([]);
        await act(async () => {
            await flushHookEffects({ cycles: 3, turns: 3 });
        });
        // Empty -> empty adoption on cold open must emit 0 subscriber notifications.
        expect(onWindowChange).toHaveBeenCalledTimes(0);
        unsubWindows();
        stopWorkspace();

        // useDesktopHomeResponder must not commit on unrelated responder broadcasts that keep the boolean unchanged.
        const { storage } = await import('@/sync/domains/state/storageStore');
        const previousStorage = storage.getState();
        storage.setState({ profileScope: { serverId: 'home-1', accountId: 'acct-1' } });
        const { useDesktopHomeResponder } = await import('@/desktop/window/useDesktopHomeResponder');
        let responderValue = false;
        let responderCommits = 0;
        function ResponderProbe() {
            responderValue = useDesktopHomeResponder();
            return null;
        }
        const responderScreen = await renderScreen(
            <React.Profiler id="home-responder" onRender={() => { responderCommits += 1; }}>
                <ResponderProbe />
            </React.Profiler>,
        );
        await act(async () => {
            await flushHookEffects({ cycles: 3, turns: 3 });
        });
        expect(responderValue).toBe(true);
        const commitsAfterResponderSettle = responderCommits;

        for (let i = 0; i < 10; i += 1) {
            await act(async () => {
                host.emit('desktopAppWindow://responders', [
                    { homeId: 'home-1', accountId: 'acct-1', windowId: 'main' },
                    { homeId: `other-home-${i}`, accountId: 'acct-2', windowId: `win-${i}` },
                ]);
            });
        }
        expect(responderCommits).toBe(commitsAfterResponderSettle);

        // Real-change control: another window takes over home-1.
        await act(async () => {
            host.emit('desktopAppWindow://responders', [
                { homeId: 'home-1', accountId: 'acct-1', windowId: 'win-2' },
            ]);
        });
        expect(responderValue).toBe(false);
        expect(responderCommits).toBe(commitsAfterResponderSettle + 1);
        await responderScreen.unmount();

        // useDesktopAppWindowCommands must not tear down and re-register desktop_new_window_requested when callback identity changes.
        const { useDesktopAppWindowCommands, DESKTOP_NEW_WINDOW_REQUESTED_EVENT } = await import('@/desktop/window/useDesktopAppWindowCommands');
        function CommandsProbe(props: Readonly<{ openWindow: () => Promise<boolean> }>) {
            useDesktopAppWindowCommands(props.openWindow);
            return null;
        }
        const commandsScreen = await renderScreen(<CommandsProbe openWindow={async () => true} />);
        await act(async () => {
            await flushHookEffects({ cycles: 3, turns: 3 });
        });
        expect(host.countListen(DESKTOP_NEW_WINDOW_REQUESTED_EVENT)).toBe(1);

        for (let i = 0; i < 5; i += 1) {
            await act(async () => {
                commandsScreen.update(<CommandsProbe openWindow={async () => true} />);
            });
        }
        expect(host.countListen(DESKTOP_NEW_WINDOW_REQUESTED_EVENT)).toBe(1);
        await commandsScreen.unmount();
        storage.setState(previousStorage, true);
    });
});
