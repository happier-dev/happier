import * as React from 'react';
import { createServer } from 'node:http';
import { Server } from 'socket.io';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IDBFactory } from 'fake-indexeddb';
import type { Socket } from 'socket.io-client';

import { SOCKET_RPC_EVENTS } from '@happier-dev/protocol/socketRpc';
import { RPC_ERROR_CODES, RPC_METHODS } from '@happier-dev/protocol/rpc';
import {
    BROWSER_CAPTURE_TARGET_CLIENT_RPC_METHOD,
    BrowserCaptureTargetResultV1Schema,
    currentUiContextReadClientRpcMethod,
    sessionUiActionClientRpcMethod,
    SIDE_CHAT_CURRENT_UI_CLIENT_RPC_METHOD,
    UiActionDispatchRequestV1Schema,
    UiActionDispatchResultV1Schema,
} from '@happier-dev/protocol/actions/clientDispatchV1';
import { CurrentUiContextSnapshotV1Schema } from '@happier-dev/protocol/plugins/ui';
import { SystemTaskResultSchema, SystemTaskSpecSchema, type SystemTaskSpec } from '@happier-dev/protocol/system/tasks/spec';
import { socketRpcCodec } from '@happier-dev/sync-client';
import { DaemonContributionRegistryProjectionDescribeResponseSchema } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { EphemeralUpdateSchema } from '@happier-dev/protocol/updates';
import { AccountProfileSchema } from '@happier-dev/protocol/account/profile';

const host = vi.hoisted(() => ({ platform: 'web', desktop: false, electron: false, realSocket: false, routeSessionId: '', windowLabel: 'main', responderWindowId: 'main' as string | null }));
const nativeListeners = vi.hoisted(() => new Map<string, Set<(event: unknown) => void>>());

vi.mock('socket.io-client', async importOriginal =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock({
    Platform: {
        get OS() { return host.platform; },
        select: (options: Record<string, unknown>) => options[host.platform] ?? options.default,
    },
    useWindowDimensions: () => ({ width: 1280, height: 900, scale: 1, fontScale: 1 }),
}));
vi.mock('react-native-unistyles', async () =>
    (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
// The host renderer has no DOM; preserve app mounts behind the shared Radix boundary.
vi.mock('@/utils/web/radixCjs', async () =>
    (await import('@/dev/testkit/mocks/radixCjs')).createRadixCjsModuleMock());
vi.mock('@expo/vector-icons', async () =>
    (await import('@/dev/testkit/mocks/icons')).createExpoVectorIconsMock());
vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock());
vi.mock('expo-router', async () =>
    (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({
        pathname: () => host.routeSessionId ? '/session/' + host.routeSessionId : '/',
        segments: () => host.routeSessionId ? ['session', '[id]'] : [],
        params: () => host.routeSessionId ? { id: host.routeSessionId } : {},
    }).module);
vi.mock('expo-router/build/react-navigation/native/index', async () =>
    (await import('@/dev/testkit/mocks/reactNavigation')).createReactNavigationNativeMock());
vi.mock('expo-file-system', async () =>
    (await import('@/dev/testkit/mocks/expoFileSystem')).createExpoFileSystemFileMock().module);
vi.mock('expo-widgets', () => ({
    addUserInteractionListener: vi.fn(() => ({ remove: vi.fn() })),
}));
vi.mock('@react-native-masked-view/masked-view', () => ({ default: 'MaskedView', MaskedView: 'MaskedView' }));
vi.mock('react-native-view-shot', () => ({
    default: 'ViewShot', ViewShot: 'ViewShot', captureRef: vi.fn(async () => ''), releaseCapture: vi.fn(),
}));
vi.mock('expo-video', () => ({ Video: 'Video', VideoView: 'VideoView', useVideoPlayer: () => null }));
vi.mock('expo-blur', () => ({ BlurView: 'BlurView' }));

type HomeHarness = ReturnType<typeof import('@/dev/testkit/harness/homeGovernanceHarness').createHomeGovernanceHarness>;
type AccountConnection = Awaited<ReturnType<typeof import('@/dev/testkit/harness/serverAccountConnectionHarness').restoreServerAccountForTest>>;
type RuntimeProps = Readonly<{ isAuthenticated: boolean; isDesktopShell: boolean; children?: React.ReactNode }>;
type NativeDaemonStatus = import('@/components/settings/machines/localControl/useLocalDaemonControl').LocalDaemonStatusData;

let homes: HomeHarness;
let connection: AccountConnection | undefined;
let secureStorage: ReturnType<typeof import('@/dev/testkit/mocks/desktopSecureStorage').createDesktopSecureStorageBoundary>;
let homeId = '';
const sockets: Socket[] = [];
const emissions: Array<Readonly<{ event: string; payload: unknown }>> = [];
const nativeCalls: Array<Readonly<{ command: string; args?: Record<string, unknown> }>> = [];
const nativeTasks = new Map<string, SystemTaskSpec>();
let nextNativeTaskId = 0;
const nativeEventHandles = new Map<number, Readonly<{ event: string; handler: (event: unknown) => void }>>();
let nativeStatus: NativeDaemonStatus;
let homeUrl = 'https://runtime.example.test';
const accountId = 'account-runtime';

// Prepare the real graph once, after its external boundaries. Cold transforms
// belong to suite collection, not each fixture's existing setup deadline.
vi.stubGlobal('indexedDB', new IDBFactory());
vi.stubGlobal('__TAURI_INTERNALS__', { get invoke() { return host.desktop ? invokeNative : undefined; } });
vi.stubEnv('EXPO_PUBLIC_SYSTEM_TASKS_RUNNER_MODE', 'tauri');
const bootstrapHomes = await import('@/dev/testkit/harness/homeGovernanceHarness');
bootstrapHomes.installHomeGovernanceBoundaries(bootstrapHomes.createHomeGovernanceHarness());
const { installDisconnectedServerSocketBoundary } = await import('@/dev/testkit/harness/serverAccountConnectionHarness');
installDisconnectedServerSocketBoundary();
await (await import('@/dev/testkit/harness/syncSingletonLoader')).loadSyncSingletonForTests();
const owners = await loadOwners();

async function invokeNative(command: string, args?: Record<string, unknown>): Promise<unknown> {
    nativeCalls.push({ command, args });
    if (command === 'plugin:event|listen') {
        const id = Number(args?.handler);
        const internals = (globalThis as unknown as { __TAURI_INTERNALS__: {
            callbacks: Map<number, (event: unknown) => void>;
        } }).__TAURI_INTERNALS__;
        const handler = internals.callbacks.get(id);
        if (!handler) throw new Error('Missing native callback');
        const event = String(args?.event);
        const listeners = nativeListeners.get(event) ?? new Set();
        nativeListeners.set(event, listeners);
        listeners.add(handler);
        nativeEventHandles.set(id, { event, handler });
        return id;
    }
    if (command === 'plugin:event|unlisten') {
        const id = Number(args?.eventId);
        const registration = nativeEventHandles.get(id);
        if (registration) nativeListeners.get(registration.event)?.delete(registration.handler);
        nativeEventHandles.delete(id);
        return null;
    }
    if (command === 'desktop_app_window_surfaces') return [];
    if (command === 'desktop_notification_list') return [];
    if (command === 'desktop_host_get_availability') return {
        activity: { kind: 'available' }, pet: { kind: 'available' }, windows: { kind: 'available' },
    };
    // Electron's native command boundary has no multiwindow responder command.
    if (command === 'desktop_app_window_responders' && host.electron) throw new Error('not_implemented: desktop_app_window_responders');
    if (command === 'desktop_app_window_responders') return host.responderWindowId === null ? []
        : [{ homeId: connection?.serverId ?? homeId, accountId, windowId: host.responderWindowId }];
    if (command === 'desktop_secure_storage_read' || command === 'desktop_secure_storage_write'
        || command === 'desktop_secure_storage_remove') return await secureStorage.invoke(command, args);
    if (command === 'start_system_task') {
        const spec = SystemTaskSpecSchema.parse(JSON.parse(String(args?.specJson)));
        const taskId = 'runtime-task-' + (++nextNativeTaskId);
        nativeTasks.set(taskId, spec);
        return { taskId };
    }
    if (command === 'get_system_task_snapshot') {
        const taskId = String(args?.taskId);
        const spec = nativeTasks.get(taskId);
        if (!spec) throw new Error('Unknown native test task');
        return { events: [], result: SystemTaskResultSchema.parse({
            protocolVersion: 1, taskId, ok: true,
            data: spec.kind === 'daemon.service.status.v1' ? nativeStatus : {},
        }) };
    }
    // Other consumers use the same native command port for badge/overlay publication.
    return null;
}

beforeEach(async () => {
    host.platform = 'web';
    host.desktop = false;
    host.electron = false;
    host.realSocket = false;
    host.routeSessionId = '';
    host.windowLabel = 'main';
    host.responderWindowId = 'main';
    homeUrl = 'https://runtime.example.test';
    sockets.length = 0;
    emissions.length = 0;
    nativeCalls.length = 0;
    nativeTasks.clear();
    nativeListeners.clear();
    nativeEventHandles.clear();
    nativeStatus = { serviceInstalled: true, daemonRunning: true, needsAuth: false, machineId: null,
        daemonComparableKey: homeUrl, daemonAccountId: accountId, daemonMachineRegistered: true };
    secureStorage = (await import('@/dev/testkit/mocks/desktopSecureStorage')).createDesktopSecureStorageBoundary();
    vi.stubGlobal('indexedDB', new IDBFactory());
    vi.stubGlobal('__TAURI_INTERNALS__', { metadata: { currentWindow: { get label() { return host.windowLabel; } } },
        get invoke() { return host.desktop ? invokeNative : undefined; } });
    vi.stubEnv('EXPO_PUBLIC_SYSTEM_TASKS_RUNNER_MODE', 'tauri');
    // Remote release-note assets are an independent external HTTP boundary.
    vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 404 })));
    const { createHomeGovernanceHarness, installHomeGovernanceBoundaries } = await import('@/dev/testkit/harness/homeGovernanceHarness');
    homes = createHomeGovernanceHarness();
    installHomeGovernanceBoundaries(homes);
    homeId = await homes.addHome({ name: 'Runtime Home', serverUrl: homeUrl,
        serverIdentityId: 'srv_authenticated_runtime', accountId });
    homes.answer(homeId, '/v1/kv/bulk', { body: { values: [] } });
    homes.answer(homeId, '/v1/account/activity/badge-snapshot', { body: { badgeCount: 0 } });
});

afterEach(async () => {
    (await import('@/dev/testkit')).standardCleanup();
    await connection?.dispose();
    connection = undefined;
    await homes?.reset();
    if (nativeTasks.size > 0) {
        // Each native fixture starts a fresh renderer with no retained daemon answer.
        const { getSystemTasksRunner } = await import('@/components/systemTasks/systemTasksRuntime');
        const { publishLocalDaemonStatus } = await import('@/components/settings/machines/localControl/localDaemonSharedState');
        publishLocalDaemonStatus(getSystemTasksRunner(), null);
    }
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
});

async function loadOwners() {
    const [runtime, auth, pane, tabs, currentUi, actionHost, attention, release, desktop, ios, badge, notifications, commands] = await Promise.all([
        import('./AuthenticatedAppRuntimeMounts'),
        import('@/auth/context/AuthContext'),
        import('@/components/appShell/providers/AppPaneModalProvider'),
        import('@/components/navigation/mobile/chrome/MainAppTabStateProvider'),
        import('@/components/appShell/currentUiContext/CurrentUiContextProvider'),
        import('@/components/appShell/currentUiContext/currentUiContextVoiceToolPort'),
        import('@/activity/attention/runtime/SessionAttentionReminderRuntime'),
        import('@/changelog/releaseNotes'),
        import('@/activity/adapters/desktop/runtime/DesktopActivityOverlayRuntime'),
        import('@/activity/adapters/ios/runtime/ActivitySurfacesRuntime'),
        import('@/activity/badges/ActivityBadgeRuntime'),
        import('@/activity/notifications/runtime/ActivityLocalNotificationRuntime'),
        import('@/components/appShell/currentUiContext/CurrentUiContextCommands'),
    ]);
    return { AuthenticatedAppRuntimeMounts: runtime.AuthenticatedAppRuntimeMounts,
        InjectedAuthProvider: auth.InjectedAuthProvider, AppPaneModalProvider: pane.AppPaneModalProvider,
        MainAppTabStateProvider: tabs.MainAppTabStateProvider, CurrentUiContextProvider: currentUi.CurrentUiContextProvider,
        CurrentUiContextActionHost: actionHost.CurrentUiContextActionHost,
        useCurrentUiContextLocalCommands: commands.useCurrentUiContextLocalCommands,
        SessionAttentionReminderRuntime: attention.SessionAttentionReminderRuntime,
        ReleaseNotesAutoShowMount: release.ReleaseNotesAutoShowMount,
        DesktopActivityOverlayRuntime: desktop.DesktopActivityOverlayRuntime,
        ActivitySurfacesRuntime: ios.ActivitySurfacesRuntime,
        ActivityBadgeRuntime: badge.ActivityBadgeRuntime,
        ActivityLocalNotificationRuntime: notifications.ActivityLocalNotificationRuntime };
}

// React Test Renderer exposes a simple memo's rendered function as its component type.
function renderedType(component: unknown): React.ElementType {
    return (typeof component === 'object' && component !== null && 'type' in component
        ? component.type : component) as React.ElementType;
}

function RuntimeComposition(props: RuntimeProps): React.ReactElement {
    return <owners.InjectedAuthProvider credentials={props.isAuthenticated ? connection!.credentials : null}>
        <owners.AppPaneModalProvider>
            <owners.MainAppTabStateProvider>
                <owners.CurrentUiContextProvider>
                    <owners.CurrentUiContextActionHost />
                    <owners.AuthenticatedAppRuntimeMounts {...props} />
                    {props.children}
                </owners.CurrentUiContextProvider>
            </owners.MainAppTabStateProvider>
        </owners.AppPaneModalProvider>
    </owners.InjectedAuthProvider>;
}

async function mount(
    props: RuntimeProps,
    machineIds: readonly string[] = [],
    serverIdentityId = 'srv_authenticated_runtime',
    { preloadMachineRoster = true }: Readonly<{ preloadMachineRoster?: boolean }> = {},
) {
    if (host.desktop) {
        // The sync singleton can load the real SDK outside Vitest's module graph.
        // Model its actual native IPC/callback boundary so both import paths agree.
        if (typeof window === 'undefined') vi.stubGlobal('window', {
            location: new URL('https://runtime.example.test/'),
            addEventListener() {}, removeEventListener() {},
        });
        Object.assign(window, { crypto: globalThis.crypto });
        const { mockIPC } = await import('@tauri-apps/api/mocks');
        // These renderer commands use named IPC arguments, never binary payloads.
        mockIPC((command, args) => invokeNative(command, args as Record<string, unknown> | undefined));
        const nativeWindow = window as unknown as { __TAURI_INTERNALS__: {
            metadata?: { currentWindow: { readonly label: string } };
        } };
        nativeWindow.__TAURI_INTERNALS__.metadata = { currentWindow: { get label() { return host.windowLabel; } } };
        vi.stubGlobal('__TAURI_INTERNALS__', nativeWindow.__TAURI_INTERNALS__);
    }
    const { createPlainMachineRowFixture } = await import('@/dev/testkit/fixtures/machineFixtures');
    const { createEmptyAccountBootstrapHttpResponse } = await import('@/dev/testkit/fixtures/accountBootstrapHttpBoundary');
    // Cover the deployment-arrival query for whichever Home this mount restores.
    homes.answer(homeId, '/v1/account/profile', { body: AccountProfileSchema.parse({ id: accountId }) });
    const machines = machineIds.map(id => createPlainMachineRowFixture({ id, accountId }));
    homes.answer(homeId, '/v1/machines', { body: machines });
    for (const path of ['/v2/sessions', '/v2/sessions/active', '/v2/sessions/metadata-upgrades']) {
        homes.answer(homeId, `GET ${path}`, { select: async () => ({
            body: await createEmptyAccountBootstrapHttpResponse(path)!.json(),
        }) });
    }
    if (host.realSocket) for (const machine of machines) {
        homes.answer(homeId, `/v1/machines/${machine.id}`, { body: { machine } });
    }
    const { configureConnectedServerSocketBoundary, restoreServerAccountForTest } = await import('@/dev/testkit/harness/serverAccountConnectionHarness');
    connection = await restoreServerAccountForTest({ serverUrl: homeUrl,
        serverIdentityId, accountId, request: homes.request,
        configureSocket: socket => {
            sockets.push(socket);
            if (host.realSocket) return;
            configureConnectedServerSocketBoundary(socket);
            const emit = socket.emit.bind(socket);
            socket.emit = vi.fn<typeof socket.emit>((event, ...args) => {
                emissions.push({ event, payload: args[0] });
                return emit(event, ...args);
            });
            socket.emitWithAck = vi.fn<typeof socket.emitWithAck>(async event => event === SOCKET_RPC_EVENTS.CALL
                ? { ok: false, error: 'Method not available in native fixture', errorCode: RPC_ERROR_CODES.METHOD_NOT_FOUND }
                : { v: 1, ok: true, admittedSessionIds: [] });
        },
    });
    const { waitForHomeGovernance } = await import('@/dev/testkit/harness/homeGovernanceHarness');
    const { storage } = await import('@/sync/domains/state/storage');
    const { sync } = await import('@/sync/sync');
    const initialMachineIds = preloadMachineRoster ? machineIds : [];
    const releaseInventory = initialMachineIds.length > 0 ? sync.acquireAccountInventories(['machines']) : undefined;
    try {
        await waitForHomeGovernance(() => {
            expect(storage.getState().profile?.id).toBe(accountId);
            for (const machineId of initialMachineIds) {
                expect(storage.getState().machines[machineId]).toMatchObject({
                    storageMode: 'plain', availability: { kind: 'available' },
                    access: { resourceMode: 'plain', accessState: 'ready' },
                });
            }
        });
    } finally {
        releaseInventory?.();
    }
    if (preloadMachineRoster) {
        // HTTP inventory and the daemon's first liveness push are different inputs.
        storage.getState().applyMachineActivityUpdates(machines.map(({ id, active, activeAt }) => ({ id, active, activeAt })), {
            sourceServerId: connection.serverId,
        });
    } else {
        // A heartbeat also introduces a Machine, so offer rows only at the HTTP boundary.
        expect(storage.getState().machines).toEqual({});
        expect(homes.requestsFor('/v1/machines')).toHaveLength(0);
    }
    const screen = await (await import('@/dev/testkit')).renderScreen(<RuntimeComposition {...props} />);
    return screen;
}

function emittedMethods(event: string): string[] {
    return emissions.filter(emission => emission.event === event).flatMap(({ payload }) =>
        payload && typeof payload === 'object' && 'method' in payload && typeof payload.method === 'string'
            ? [payload.method] : []);
}

async function waitForDaemonStatus() {
    const { getSystemTasksRunner } = await import('@/components/systemTasks/systemTasksRuntime');
    const { readLocalDaemonSharedState } = await import('@/components/settings/machines/localControl/localDaemonSharedState');
    const { flushHookEffects } = await import('@/dev/testkit');
    await vi.waitFor(async () => {
        await flushHookEffects();
        expect([...nativeTasks.values()].map(spec => spec.kind), nativeCalls.map(call => call.command).join(', ')).toContain('daemon.service.status.v1');
    });
    for (const [taskId, spec] of nativeTasks) {
        if (spec.kind === 'daemon.service.status.v1') {
            expect(getSystemTasksRunner().getSnapshot(taskId)?.result?.ok).not.toBe(false);
        }
    }
    await vi.waitFor(async () => {
        // Native subscription/snapshot promises settle after the initial render's act.
        // Commit the real hook's status projection before reading its dependent RPC registration.
        await flushHookEffects();
        expect(readLocalDaemonSharedState(getSystemTasksRunner()).status).toMatchObject(nativeStatus);
    });
}

describe('AuthenticatedAppRuntimeMounts', () => {
    // The role snapshot settles once in a renderer. Exercise native role delivery before
    // the other cases vary runtime props, renderer URL and bridge capabilities.
    it('mounts desktop runtime components only for Tauri desktop hosts', async () => {
        host.desktop = true;
        const screen = await mount({ isAuthenticated: true, isDesktopShell: false });
        expect(screen.findAllByType(owners.DesktopActivityOverlayRuntime)).toHaveLength(0);
        const { getDesktopHostAvailability } = await import('@/utils/platform/desktopHost');
        expect((await getDesktopHostAvailability()).activity).toEqual({ kind: 'available' });
        const { storage } = await import('@/sync/domains/state/storage');
        await act(async () => {
            storage.setState(state => ({ localSettings: { ...state.localSettings, desktopOverlayEnabled: true } }));
        });
        expect(storage.getState().localSettings.desktopOverlayEnabled).toBe(true);
        await screen.update(<RuntimeComposition isAuthenticated isDesktopShell />);
        expect(screen.findAllByType(owners.DesktopActivityOverlayRuntime)).toHaveLength(1);
        const { waitForHomeGovernance } = await import('@/dev/testkit/harness/homeGovernanceHarness');
        await waitForHomeGovernance(() =>
            expect(nativeCalls.some(call => call.command === 'desktop_activity_overlay_sync')).toBe(true));
    });

    it('reconciles the full secondary route locally without acquiring primary native ingress', async () => {
        host.desktop = true;
        const location = new URL('https://runtime.example.test/desktop/app-window');
        vi.stubGlobal('window', { location, addEventListener() {}, removeEventListener() {} });
        (await import('@/desktop/window/isDesktopAuxiliaryWindowContext')).resolveDesktopWindowContext();
        location.pathname = '/session/secondary/info';
        const { RootLayoutNavigationEffects } = await import('@/components/navigation/root/RootLayoutNavigationEffects');
        const { router } = await import('expo-router');
        const screen = await mount({ isAuthenticated: true, isDesktopShell: true,
            children: <RootLayoutNavigationEffects /> });
        await vi.waitFor(() => expect(router.replace).toHaveBeenCalledWith('/session/secondary/info'));
        expect(nativeCalls.some(call => call.command === 'desktop_set_window_mode')).toBe(false);
        expect(nativeListeners.has('deep-link://new-url')).toBe(false);
        await screen.unmount();
    });

    it('adds no app-wide native producers when a secondary full realm mounts and disposes its local handlers', async () => {
        host.desktop = true;
        host.windowLabel = 'destination_secondary';
        vi.stubGlobal('window', { location: { href: 'https://runtime.example.test/desktop/app-window' },
            addEventListener() {}, removeEventListener() {} });
        const screen = await mount({ isAuthenticated: true, isDesktopShell: true }, ['machine-secondary']);
        const { storage } = await import('@/sync/domains/state/storage');
        await act(async () => {
            storage.setState(state => ({ localSettings: { ...state.localSettings, desktopOverlayEnabled: true } }));
        });
        const { flushHookEffects } = await import('@/dev/testkit');
        await flushHookEffects();
        expect(nativeCalls.filter(call => call.command === 'desktop_activity_overlay_sync')).toHaveLength(0);
        expect([...nativeTasks.values()]).toHaveLength(0);
        const sideChatMethod = 'machine-secondary:' + SIDE_CHAT_CURRENT_UI_CLIENT_RPC_METHOD;
        expect(emittedMethods(SOCKET_RPC_EVENTS.REGISTER)).toEqual([sideChatMethod]);
        await screen.unmount();
        expect(emittedMethods(SOCKET_RPC_EVENTS.UNREGISTER)).toContain(sideChatMethod);
        expect([...nativeListeners.values()].every(listeners => listeners.size === 0)).toBe(true);
    });

    it.each([
        { isDesktopShell: false, label: 'mobile' },
        { isDesktopShell: true, label: 'desktop' },
    ])('mounts the authenticated attention-reminder runtime for $label consumers', async ({ isDesktopShell }) => {
        host.desktop = isDesktopShell;
        const screen = await mount({ isAuthenticated: false, isDesktopShell });
        expect(screen.findAllByType(owners.SessionAttentionReminderRuntime)).toHaveLength(0);
        await screen.update(<RuntimeComposition isAuthenticated isDesktopShell={isDesktopShell} />);
        expect(screen.findAllByType(owners.SessionAttentionReminderRuntime)).toHaveLength(1);
    });

    it('keeps release notes authenticated-only', async () => {
        const screen = await mount({ isAuthenticated: false, isDesktopShell: false });
        expect(screen.findAllByType(owners.ReleaseNotesAutoShowMount)).toHaveLength(0);
    });

    it('keeps runtime mount components stable across equivalent parent updates', async () => {
        const screen = await mount({ isAuthenticated: true, isDesktopShell: false });
        const retainedTypes = [owners.ActivityBadgeRuntime, owners.SessionAttentionReminderRuntime,
            owners.ActivityLocalNotificationRuntime, owners.ReleaseNotesAutoShowMount];
        const retained = retainedTypes.map(type => screen.findByType(renderedType(type)));
        await screen.update(<RuntimeComposition isAuthenticated isDesktopShell={false} />);
        retainedTypes.forEach((type, index) =>
            expect(screen.findByType(renderedType(type))).toBe(retained[index]));
    });

    it('installs browser recording reverse capture from the authenticated desktop runtime', async () => {
        host.desktop = true;
        const machineId = 'machine-desktop-recording';
        nativeStatus = { ...nativeStatus, machineId };
        const screen = await mount({ isAuthenticated: true, isDesktopShell: true }, [machineId]);
        await waitForDaemonStatus();
        const method = machineId + ':' + RPC_METHODS.UI_BROWSER_RECORDING_CAPTURE_FRAME;
        const { waitForHomeGovernance } = await import('@/dev/testkit/harness/homeGovernanceHarness');
        await waitForHomeGovernance(() => expect(emittedMethods(SOCKET_RPC_EVENTS.REGISTER)).toContain(method));
        await screen.update(<RuntimeComposition isAuthenticated={false} isDesktopShell />);
        expect(emittedMethods(SOCKET_RPC_EVENTS.UNREGISTER)).toContain(method);
    });

    it('waits for the authenticated Account identity before acquiring desktop daemon status', async () => {
        host.desktop = true;
        const machineId = 'machine-delayed-account';
        nativeStatus = { ...nativeStatus, machineId };
        const screen = await mount({ isAuthenticated: false, isDesktopShell: true }, [machineId]);
        const { flushHookEffects } = await import('@/dev/testkit');
        await flushHookEffects();
        expect.soft(nativeCalls.some(call => call.command === 'desktop_app_window_responders')).toBe(false);
        const { storage } = await import('@/sync/domains/state/storage');
        const { profileDefaults } = await import('@/sync/domains/profiles/profile');
        const profile = storage.getState().profile;
        await act(async () => storage.setState({ profile: profileDefaults }));
        await screen.update(<RuntimeComposition isAuthenticated isDesktopShell />);
        await flushHookEffects();
        expect([...nativeTasks.values()].map(spec => spec.kind)).not.toContain('daemon.service.status.v1');

        await act(async () => storage.setState({ profile }));
        const { waitForHomeGovernance } = await import('@/dev/testkit/harness/homeGovernanceHarness');
        await waitForHomeGovernance(() => expect(emittedMethods(SOCKET_RPC_EVENTS.REGISTER))
            .toContain(machineId + ':' + RPC_METHODS.UI_BROWSER_RECORDING_CAPTURE_FRAME));
        const callsBeforeLogout = nativeCalls.length;
        await screen.update(<RuntimeComposition isAuthenticated={false} isDesktopShell />);
        expect(nativeCalls.slice(callsBeforeLogout)).toContainEqual({
            command: 'desktop_app_window_responders',
            args: { homeId: null, accountId: null },
        });
        expect(nativeListeners.get('desktopAppWindow://responders')?.size ?? 0).toBe(0);
    });

    it('installs browser recording reverse capture only for the verified local desktop daemon machine', async () => {
        host.desktop = true;
        const localMachine = 'machine-local-desktop-recording';
        const remoteMachine = 'machine-remote-desktop-recording';
        nativeStatus = { ...nativeStatus, machineId: localMachine };
        const screen = await mount({ isAuthenticated: true, isDesktopShell: true }, [localMachine, remoteMachine]);
        await waitForDaemonStatus();
        const { waitForHomeGovernance } = await import('@/dev/testkit/harness/homeGovernanceHarness');
        await waitForHomeGovernance(() => expect(emittedMethods(SOCKET_RPC_EVENTS.REGISTER))
            .toContain(localMachine + ':' + RPC_METHODS.UI_BROWSER_RECORDING_CAPTURE_FRAME));
        expect(emittedMethods(SOCKET_RPC_EVENTS.REGISTER))
            .not.toContain(remoteMachine + ':' + RPC_METHODS.UI_BROWSER_RECORDING_CAPTURE_FRAME);

        const { DesktopBrowserRecordingReverseCaptureRuntime } = await import('@/sync/domains/browser/recording/DesktopBrowserRecordingReverseCaptureRuntime');
        const { storage } = await import('@/sync/domains/state/storage');
        // A render of this leaf reads a fresh props object from the mount above it.
        const capture = screen.findByType(DesktopBrowserRecordingReverseCaptureRuntime);
        const props = capture.props;
        await act(async () => {
            storage.setState(state => ({
                machines: {
                    ...state.machines,
                    [remoteMachine]: { ...state.machines[remoteMachine], active: false },
                },
            }));
        });
        expect(storage.getState().machines[remoteMachine]?.active).toBe(false);
        expect(capture.props).toBe(props);
    });

    it('does not install browser recording reverse capture when local daemon identity is not verified for the active server', async () => {
        host.desktop = true;
        const machineId = 'machine-local-desktop-recording';
        nativeStatus = { ...nativeStatus, machineId, daemonComparableKey: 'https://other-relay.example.test' };
        await mount({ isAuthenticated: true, isDesktopShell: true }, [machineId]);
        await waitForDaemonStatus();
        expect(emittedMethods(SOCKET_RPC_EVENTS.REGISTER))
            .not.toContain(machineId + ':' + RPC_METHODS.UI_BROWSER_RECORDING_CAPTURE_FRAME);
    });

    it('does not mount the iOS activity surface runtime on Android', async () => {
        host.platform = 'android';
        const screen = await mount({ isAuthenticated: true, isDesktopShell: false });
        expect(screen.findAllByType(owners.ActivitySurfacesRuntime)).toHaveLength(0);
    });

    it('serves a held unfocused Session through the fixed reverse method and refuses a Session this window does not hold', async () => {
        const machineId = 'machine-held-session';
        const sessionId = 'held-unfocused-session';
        const { useOptionalCurrentUiContextReader } = await import('@/components/appShell/currentUiContext/CurrentUiContextProvider');
        const probe: { reader: ReturnType<typeof useOptionalCurrentUiContextReader> } = { reader: null };
        function SessionScopeProbe() {
            probe.reader = useOptionalCurrentUiContextReader();
            return null;
        }
        const screen = await mount({ isAuthenticated: true, isDesktopShell: false,
            children: <SessionScopeProbe /> }, [machineId]);
        const method = machineId + ':' + sessionUiActionClientRpcMethod();
        const { waitForHomeGovernance } = await import('@/dev/testkit/harness/homeGovernanceHarness');
        await waitForHomeGovernance(() => expect(emittedMethods(SOCKET_RPC_EVENTS.REGISTER)).toContain(method));
        expect(probe.reader?.readCurrentSessionId?.()).toBe(null);
        const socket = sockets.find(candidate => candidate.listeners(SOCKET_RPC_EVENTS.REQUEST).length > 0);
        const receive = socket?.listeners(SOCKET_RPC_EVENTS.REQUEST)[0];
        if (!receive) throw new Error('The restored Account has no inbound Socket SDK listener');
        const invoke = async () => {
            const request = UiActionDispatchRequestV1Schema.parse({ v: 1, sessionId,
                actionId: 'ui.current_context.read', input: {},
                context: { surface: 'ui', authority: 'account_automation' } });
            const callId = '1123456789abcdef0123456789abcdef';
            const params = await socketRpcCodec.encodeParams({ mode: 'plain' }, request, { method, callId });
            const ack = await new Promise<unknown>(resolve => { receive({ method, params }, resolve); });
            return UiActionDispatchResultV1Schema.parse(await socketRpcCodec.decodeResult(
                { mode: 'plain' }, { ok: true, result: ack }, callId));
        };
        expect(await invoke()).toMatchObject({ execution: { ok: false, errorCode: 'target_unavailable' } });
        const { markSessionSurfaceVisible, markSessionSurfaceHidden, getVisibleSessionSurfaces } =
            await import('@/sync/domains/session/sessionSurfaceVisibility');
        await act(async () => { markSessionSurfaceVisible(sessionId, connection!.serverId); });
        try {
            expect(getVisibleSessionSurfaces()).toContainEqual({ serverId: connection!.serverId, sessionId });
            expect(probe.reader?.readCurrentSessionId?.()).toBe(null);
            expect(await invoke()).toMatchObject({ execution: { ok: true } });
        } finally {
            await act(async () => { markSessionSurfaceHidden(sessionId, connection!.serverId); });
        }
        expect(await invoke()).toMatchObject({ execution: { ok: false, errorCode: 'target_unavailable' } });
        await screen.unmount();
    });

    it('serves native Browser capture from the committed Home route when no Session has UI focus', async () => {
        const machineId = 'machine-browser-capture';
        const screen = await mount({ isAuthenticated: true, isDesktopShell: false }, [machineId]);
        const method = machineId + ':' + BROWSER_CAPTURE_TARGET_CLIENT_RPC_METHOD;
        const { getFocusedSessionId, setRouteAnchorSessionId, clearRouteAnchorSessionId } =
            await import('@/sync/domains/session/sessionSurfaceVisibility');
        const { waitForHomeGovernance } = await import('@/dev/testkit/harness/homeGovernanceHarness');
        await waitForHomeGovernance(() => expect(emittedMethods(SOCKET_RPC_EVENTS.REGISTER)).toContain(method));
        const receive = sockets.find(candidate => candidate.listeners(SOCKET_RPC_EVENTS.REQUEST).length > 0)
            ?.listeners(SOCKET_RPC_EVENTS.REQUEST)[0];
        if (!receive) throw new Error('The restored Account has no inbound Socket SDK listener');
        const invoke = async () => {
            const callId = '1123456789abcdef0123456789abcdef';
            const params = await socketRpcCodec.encodeParams({ mode: 'plain' }, { v: 1 }, { method, callId });
            const ack = await new Promise<unknown>(resolve => { receive({ method, params }, resolve); });
            return BrowserCaptureTargetResultV1Schema.parse(await socketRpcCodec.decodeResult(
                { mode: 'plain' }, { ok: true, result: ack }, callId));
        };
        expect(getFocusedSessionId()).toBeNull();
        expect(await invoke()).toEqual({ v: 1, sessionId: null });
        try {
            await act(async () => { setRouteAnchorSessionId('route-session', homeId); });
            expect(await invoke()).toEqual({ v: 1, sessionId: 'route-session' });
            await act(async () => { setRouteAnchorSessionId('next-route-session', homeId); });
            expect(await invoke()).toEqual({ v: 1, sessionId: 'next-route-session' });
            await act(async () => { clearRouteAnchorSessionId('next-route-session'); });
            expect(await invoke()).toEqual({ v: 1, sessionId: null });
            expect(emittedMethods(SOCKET_RPC_EVENTS.UNREGISTER)).not.toContain(method);
        } finally {
            await act(async () => { clearRouteAnchorSessionId('route-session'); clearRouteAnchorSessionId('next-route-session'); });
            await screen.unmount();
        }
        expect(emittedMethods(SOCKET_RPC_EVENTS.UNREGISTER)).toContain(method);
    });

    it('excludes the answering desktop window before refusing another Session window for Browser capture', async () => {
        host.desktop = true;
        const machineId = 'machine-window-capture';
        const sessionId = 'main-route-session';
        const screen = await mount({ isAuthenticated: true, isDesktopShell: true }, [machineId]);
        const method = machineId + ':' + BROWSER_CAPTURE_TARGET_CLIENT_RPC_METHOD;
        const { setRouteAnchorSessionId, clearRouteAnchorSessionId } =
            await import('@/sync/domains/session/sessionSurfaceVisibility');
        const { observeDesktopAppWindowSurfaces, getDesktopAppWindowMountedSurfaces } = await import('@/desktop/window/appWindowSurface');
        const stop = await observeDesktopAppWindowSurfaces();
        const { waitForHomeGovernance } = await import('@/dev/testkit/harness/homeGovernanceHarness');
        await act(async () => { setRouteAnchorSessionId(sessionId, homeId); });
        await waitForHomeGovernance(() => expect(emittedMethods(SOCKET_RPC_EVENTS.REGISTER)).toContain(method));
        const receive = sockets.find(candidate => candidate.listeners(SOCKET_RPC_EVENTS.REQUEST).length > 0)
            ?.listeners(SOCKET_RPC_EVENTS.REQUEST)[0];
        if (!receive) throw new Error('The restored Account has no inbound Socket SDK listener');
        const invoke = async () => {
            const callId = '1123456789abcdef0123456789abcdef';
            const params = await socketRpcCodec.encodeParams({ mode: 'plain' }, { v: 1 }, { method, callId });
            const ack = await new Promise<unknown>(resolve => { receive({ method, params }, resolve); });
            return BrowserCaptureTargetResultV1Schema.parse(await socketRpcCodec.decodeResult(
                { mode: 'plain' }, { ok: true, result: ack }, callId));
        };
        const presentOtherWindow = async (serverId: string, windowAccountId: string, windowId = 'another-window') => {
            const surface = { windowId, homeId: serverId, accountId: windowAccountId,
                sessionId: 'another-window-session', focused: windowId === 'main', methods: [currentUiContextReadClientRpcMethod()] };
            expect(nativeListeners.get('desktopAppWindow://surface')?.size).toBeGreaterThan(0);
            await act(async () => {
                for (const listener of nativeListeners.get('desktopAppWindow://surface') ?? []) listener({ payload: surface });
            });
            expect(getDesktopAppWindowMountedSurfaces()).toContainEqual(surface);
        };
        try {
            expect(await invoke()).toEqual({ v: 1, sessionId });
            // Native reports a focused Side Chat under this same answering window.
            await presentOtherWindow(connection!.serverId, accountId, 'main');
            expect(await invoke()).toEqual({ v: 1, sessionId });
            await presentOtherWindow(connection!.serverId, accountId);
            expect(await invoke()).toEqual({ v: 1, sessionId: null });
            await presentOtherWindow('another-home', accountId);
            expect(await invoke()).toEqual({ v: 1, sessionId });
            await presentOtherWindow(connection!.serverId, 'another-account');
            expect(await invoke()).toEqual({ v: 1, sessionId });
        } finally {
            stop();
            await act(async () => { clearRouteAnchorSessionId(sessionId); });
            await screen.unmount();
        }
    });

    it('keeps a fixed reverse RPC surface across 690 Machines and Session switches', async () => {
        // Retained Machine count from the QA Account census.
        const machineIds = Array.from({ length: 690 }, (_, index) => 'fanout-machine-' + index);
        const { useOptionalCurrentUiContextReader } = await import('@/components/appShell/currentUiContext/CurrentUiContextProvider');
        let currentUiReader: ReturnType<typeof useOptionalCurrentUiContextReader> = null;
        function SessionScopeProbe() {
            currentUiReader = useOptionalCurrentUiContextReader();
            return null;
        }
        const tree = () => <RuntimeComposition isAuthenticated isDesktopShell={false}>
            <SessionScopeProbe />
        </RuntimeComposition>;
        const screen = await mount({ isAuthenticated: true, isDesktopShell: false,
            children: <SessionScopeProbe /> }, machineIds);
        const { setFocusedSessionId, setRouteAnchorSessionId } = await import('@/sync/domains/session/sessionSurfaceVisibility');
        const { flushHookEffects } = await import('@/dev/testkit');
        const methods = (event: string) => emittedMethods(event).filter(method => method.startsWith('fanout-machine-'));
        await flushHookEffects();
        const ownedMethods = new Set([RPC_METHODS.UI_ACTION_EXECUTE,
            currentUiContextReadClientRpcMethod(), sessionUiActionClientRpcMethod(), BROWSER_CAPTURE_TARGET_CLIENT_RPC_METHOD]);
        const mountFrames = methods(SOCKET_RPC_EVENTS.REGISTER);
        const ownedMountRegistrations = mountFrames.filter(method => ownedMethods.has(method.slice(method.indexOf(':') + 1))).length;
        const select = async (sessionId: string | null) => {
            host.routeSessionId = sessionId ?? '';
            await act(async () => { setFocusedSessionId(sessionId, homeId); setRouteAnchorSessionId(sessionId, homeId); });
            await screen.update(tree());
            await flushHookEffects();
            expect(currentUiReader?.readCurrentSessionId?.()).toBe(sessionId);
        };
        await select('fanout-session-one');
        const beforeSwitch = {
            register: methods(SOCKET_RPC_EVENTS.REGISTER).length,
            unregister: methods(SOCKET_RPC_EVENTS.UNREGISTER).length,
        };
        await select('fanout-session-two');
        const measured = {
            machines: machineIds.length,
            ownedMountRegistrations,
            firstSessionRegistrations: beforeSwitch.register - mountFrames.length,
            switchRegistrations: methods(SOCKET_RPC_EVENTS.REGISTER).length - beforeSwitch.register,
            switchWithdrawals: methods(SOCKET_RPC_EVENTS.UNREGISTER).length - beforeSwitch.unregister,
        };
        await select(null);
        const leaveSessionFrames = {
            registrations: methods(SOCKET_RPC_EVENTS.REGISTER).length - beforeSwitch.register - measured.switchRegistrations,
            withdrawals: methods(SOCKET_RPC_EVENTS.UNREGISTER).length - beforeSwitch.unregister - measured.switchWithdrawals,
        };
        await screen.unmount();
        expect(measured).toEqual({
            machines: 690,
            ownedMountRegistrations: 4 * machineIds.length,
            firstSessionRegistrations: 0,
            switchRegistrations: 0,
            switchWithdrawals: 0,
        });
        expect(leaveSessionFrames).toEqual({ registrations: 0, withdrawals: 0 });
    });

    it('keeps one current UI room per Machine through a settled idle minute and a real command change', async () => {
        const machineId = 'machine-idle-current-ui';
        const machineMethods = (event: string) => emittedMethods(event).filter(method => method.startsWith(machineId + ':'));
        const readRoom = machineId + ':' + currentUiContextReadClientRpcMethod();
        function MountedControl({ title, value }: Readonly<{ title: string; value: number }>) {
            owners.useCurrentUiContextLocalCommands([{ key: 'details', title, invoke: () => { void value; } }]);
            return null;
        }
        const tree = (title: string, value: number) => <RuntimeComposition isAuthenticated isDesktopShell={false}>
            <MountedControl title={title} value={value} />
        </RuntimeComposition>;
        const screen = await mount({ isAuthenticated: true, isDesktopShell: false,
            children: <MountedControl title="Open details" value={0} /> }, [machineId]);
        const { waitForHomeGovernance } = await import('@/dev/testkit/harness/homeGovernanceHarness');
        const { storage } = await import('@/sync/domains/state/storage');
        await waitForHomeGovernance(() => expect(machineMethods(SOCKET_RPC_EVENTS.REGISTER)).toContain(readRoom));
        // An opaque command id is never its own Socket room.
        expect(machineMethods(SOCKET_RPC_EVENTS.REGISTER).filter(method => method.includes('.current-context.command.'))).toEqual([]);
        const initialRegistrations = machineMethods(SOCKET_RPC_EVENTS.REGISTER).length;
        vi.useFakeTimers();
        try {
            for (let second = 1; second <= 60; second++) {
                await act(async () => { await vi.advanceTimersByTimeAsync(1_000); });
                // Named Machine liveness is allowed at idle; it changes no command fact.
                if (second % 20 === 0) await act(async () => {
                    storage.getState().applyMachineActivityUpdates([{ id: machineId, active: true, activeAt: Date.now() }], {
                        sourceServerId: homeId,
                    });
                });
                await screen.update(tree('Open details', second));
            }
            expect(machineMethods(SOCKET_RPC_EVENTS.REGISTER).slice(initialRegistrations)).toEqual([]);
            await screen.update(tree('Close details', 61));
            expect({ registrations: machineMethods(SOCKET_RPC_EVENTS.REGISTER).slice(initialRegistrations),
                withdrawals: machineMethods(SOCKET_RPC_EVENTS.UNREGISTER) }).toEqual({ registrations: [], withdrawals: [] });
            await screen.unmount();
        } finally {
            vi.useRealTimers();
        }
    });

    it.each(['browser', 'secondary full', 'electron'] as const)('serves current UI context through the %s Home responder and retires it when authentication ends', async realm => {
        if (realm === 'electron') {
            host.desktop = true;
            host.electron = true;
            vi.stubGlobal('navigator', { userAgent: 'Happier Electron/43.4.0', locks: navigator.locks });
        }
        if (realm === 'secondary full') {
            host.desktop = true;
            host.windowLabel = 'destination_responder';
            host.responderWindowId = 'responder';
            vi.stubGlobal('window', { location: { href: 'https://runtime.example.test/desktop/app-window' },
                addEventListener() {}, removeEventListener() {} });
        }
        const machineId = 'machine-current-ui';
        const method = machineId + ':' + currentUiContextReadClientRpcMethod();
        const isDesktopShell = realm === 'electron';
        // This is a returning user's auth transition on the Sessions route.
        // Keep release cards from stealing its current UI.
        const { ONBOARDING_SHOWCASE_MANIFEST, setShowcaseSeenVersion } = await import('@/onboarding/showcase');
        const { getCurrentReleaseId } = await import('@/changelog/releaseNotes/manifestRuntime');
        const { setLastSeenReleaseId } = await import('@/changelog/releaseNotes/storage');
        setShowcaseSeenVersion(ONBOARDING_SHOWCASE_MANIFEST.showcaseVersion);
        const releaseId = getCurrentReleaseId();
        if (releaseId) setLastSeenReleaseId(releaseId);
        const screen = await mount({ isAuthenticated: false, isDesktopShell }, [machineId]);
        expect(emittedMethods(SOCKET_RPC_EVENTS.REGISTER)).not.toContain(method);
        await screen.update(<RuntimeComposition isAuthenticated isDesktopShell={isDesktopShell} />);
        const { waitForHomeGovernance } = await import('@/dev/testkit/harness/homeGovernanceHarness');
        if (realm === 'electron') {
            const { UpdateFactsBackgroundRuntime } = await import('@/updates/UpdateFactsBackgroundRuntime');
            const { DesktopBrowserRecordingReverseCaptureRuntime } = await import('@/sync/domains/browser/recording/DesktopBrowserRecordingReverseCaptureRuntime');
            expect(screen.findAllByType(UpdateFactsBackgroundRuntime)).toHaveLength(0);
            expect(screen.findAllByType(DesktopBrowserRecordingReverseCaptureRuntime)).toHaveLength(1);
            expect(nativeCalls.some(call => call.command === 'desktop_app_window_responders')).toBe(false);
        }
        await waitForHomeGovernance(() => expect(emittedMethods(SOCKET_RPC_EVENTS.REGISTER)).toContain(method));
        const socket = sockets.find(candidate => candidate.listeners(SOCKET_RPC_EVENTS.REQUEST).length > 0);
        const receive = socket?.listeners(SOCKET_RPC_EVENTS.REQUEST)[0];
        if (!socket || !receive) throw new Error('The restored Account has no inbound Socket SDK listener');
        const request = UiActionDispatchRequestV1Schema.parse({ v: 1, actionId: 'ui.current_context.read',
            input: {}, context: { surface: 'ui', authority: 'account_automation' } });
        const callId = '0123456789abcdef0123456789abcdef';
        const params = await socketRpcCodec.encodeParams({ mode: 'plain' }, request, { method, callId });
        const invoke = async () => {
            const ack = await new Promise<unknown>(resolve => { receive({ method, params }, resolve); });
            return await socketRpcCodec.decodeResult({ mode: 'plain' }, { ok: true, result: ack }, callId);
        };
        const result = UiActionDispatchResultV1Schema.parse(await invoke());
        expect(result.execution.ok).toBe(true);
        if (!result.execution.ok) throw new Error('The real reverse Action did not execute');
        const snapshot = CurrentUiContextSnapshotV1Schema.parse(result.execution.result);
        expect(snapshot.navigation).toEqual({ area: 'app', screen: 'home', title: 'common.home', presentation: 'screen' });
        if (realm === 'secondary full') {
            await act(async () => {
                for (const listener of nativeListeners.get('desktopAppWindow://responders') ?? []) listener({ payload: [] });
            });
            expect(await invoke()).toMatchObject({ errorCode: RPC_ERROR_CODES.METHOD_NOT_FOUND });
            await act(async () => {
                for (const listener of nativeListeners.get('desktopAppWindow://responders') ?? []) {
                    listener({ payload: [{ homeId: connection!.serverId, accountId, windowId: 'responder' }] });
                }
            });
            await waitForHomeGovernance(() => expect(emittedMethods(SOCKET_RPC_EVENTS.REGISTER).filter(candidate => candidate === method)).toHaveLength(2));
            expect(UiActionDispatchResultV1Schema.parse(await invoke()).execution.ok).toBe(true);
        }
        await screen.update(<RuntimeComposition isAuthenticated={false} isDesktopShell={isDesktopShell} />);
        expect(socket.connected).toBe(true);
        expect(emittedMethods(SOCKET_RPC_EVENTS.UNREGISTER)).toContain(method);
        expect(await invoke()).toMatchObject({ errorCode: RPC_ERROR_CODES.METHOD_NOT_FOUND });
    });

    it('keeps settled authenticated Home runtimes on their Account socket without scoped-pool churn or registration replay', async () => {
        const http = createServer();
        const relay = new Server(http, { path: '/v1/updates/' });
        const counts = { scopedAcquisitions: 0, connections: 0, disconnects: 0, polling: 0, upgrades: 0, postUpgradePolling: 0, registrations: 0 };
        const upgradedConnections = new Set<string>();
        http.prependListener('request', request => {
            const query = new URL(request.url ?? '/', 'http://127.0.0.1').searchParams;
            if (query.get('transport') !== 'polling') return;
            counts.polling++;
            if (upgradedConnections.has(query.get('sid') ?? '')) counts.postUpgradePolling++;
        });
        relay.engine.on('connection', engine => {
            counts.connections++;
            engine.on('upgrade', () => { counts.upgrades++; upgradedConnections.add(engine.id); });
            engine.on('close', () => { counts.disconnects++; });
        });
        relay.on('connection', socket => {
            socket.on(SOCKET_RPC_EVENTS.REGISTER, () => { counts.registrations++; });
            socket.onAny(async (event, ...args: unknown[]) => {
                const ack = args.at(-1);
                if (typeof ack !== 'function') return;
                const packet = args[0];
                if (event === SOCKET_RPC_EVENTS.CALL && packet && typeof packet === 'object'
                    && 'method' in packet && typeof packet.method === 'string' && 'params' in packet) {
                    const decoded = await socketRpcCodec.decodeRequestParams({ mode: 'plain' }, packet.params, packet.method);
                    const response = packet.method.endsWith(`:${RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE}`)
                        ? DaemonContributionRegistryProjectionDescribeResponseSchema.parse({ protocolVersion: 1,
                            projection: { v: 2, generation: 1, familiesById: {} } })
                        : packet.method.endsWith(`:${RPC_METHODS.CAPABILITIES_DETECT}`)
                            ? { protocolVersion: 1, results: {} } : null;
                    if (response) {
                        ack({ ok: true, result: await socketRpcCodec.encodeResponse({ mode: 'plain' }, response, decoded.callId) });
                        return;
                    }
                }
                ack(event === SOCKET_RPC_EVENTS.CALL
                    ? { ok: false, error: 'Method not available in idle fixture', errorCode: RPC_ERROR_CODES.METHOD_NOT_FOUND }
                    : { v: 1, ok: true, admittedSessionIds: [] });
            });
        });
        await new Promise<void>(resolve => http.listen(0, '127.0.0.1', resolve));
        const address = http.address();
        if (!address || typeof address === 'string') throw new Error('Missing idle Home address');
        homeUrl = `http://127.0.0.1:${address.port}`;
        host.realSocket = true;
        const { allowRealServerSocketBoundary } = await import('@/dev/testkit/harness/serverAccountConnectionHarness');
        const realSocketBoundary = allowRealServerSocketBoundary(homeUrl);
        homeId = await homes.addHome({ name: 'Real idle runtime', serverUrl: homeUrl,
            serverIdentityId: 'srv_authenticated_runtime_idle', accountId });
        homes.answer(homeId, '/v1/kv/bulk', { body: { values: [] } });
        homes.answer(homeId, '/v1/account/activity/badge-snapshot', { body: { badgeCount: 0 } });
        const { serverScopedRpcSocketPool } = await import('@/sync/runtime/orchestration/serverScopedRpc/serverScopedRpcSocketPool');
        const machineRpc = await import('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc');
        const calls = vi.spyOn(machineRpc, 'machineRpcWithServerScope');
        const acquire = serverScopedRpcSocketPool.acquire;
        vi.stubGlobal('__HAPPIER_PERF_DIAGNOSTICS__', true);
        const setupPhases: Array<Readonly<{ phase: string; atMs: number; connectionId: number }>> = [];
        const { syncPerformanceTelemetry } = await import('@/sync/runtime/syncPerformanceTelemetry');
        const detachSetup = syncPerformanceTelemetry.subscribeScopedRpcSetup(event => {
            setupPhases.push({ phase: event.phase, atMs: event.atMs, connectionId: event.connectionId });
        });
        const acquisition = vi.spyOn(serverScopedRpcSocketPool, 'acquire').mockImplementation(async params => {
            counts.scopedAcquisitions++;
            return await acquire(params);
        });
        try {
            const screen = await mount({ isAuthenticated: true, isDesktopShell: false }, ['machine-idle'], 'srv_authenticated_runtime_idle');
            const { loadDaemonMergedProjectionInputs, readDaemonMergedProjectionSummary } = await import('@/agents/backendCatalog/loadDaemonMergedProjectionInputs');
            // Demand the projection as a mounted plugin surface would. The app shell owns
            // the Account socket and stays idle after the finite Machine read settles.
            await act(async () => {
                await loadDaemonMergedProjectionInputs({ machineId: 'machine-idle', serverId: homeId, sections: ['agentsById'] });
            });
            await vi.waitFor(() => {
                expect(counts.registrations).toBeGreaterThan(0);
                expect(counts.upgrades).toBeGreaterThan(0);
                expect(readDaemonMergedProjectionSummary({ machineId: 'machine-idle', serverId: homeId }).current).toBe(true);
            });
            // Exercise a finite scoped read explicitly. The projection above can
            // already ride the active Account socket by the time it is requested.
            await act(async () => {
                await expect(machineRpc.machineRpcWithServerScope({
                    machineId: 'machine-idle',
                    serverId: homeId,
                    method: RPC_METHODS.CAPABILITIES_DETECT,
                    payload: {},
                    preferScoped: true,
                })).resolves.toEqual({ protocolVersion: 1, results: {} });
            });
            // Let the pool retire before measuring an otherwise unchanged Home.
            await vi.waitFor(() => expect(counts.disconnects).toBe(counts.connections - 1), { timeout: 10_000 });
            expect(setupPhases.map(event => event.phase)).toEqual(expect.arrayContaining(['acquire', 'connect', 'connected']));
            const settled = { ...counts };
            const settledMethods = calls.mock.calls.map(([request]) => request.method);
            // Keep the real Machine online with its named 20 s liveness push;
            // an expired fixture must not make a polling test pass by going offline.
            for (let heartbeat = 0; heartbeat < 3; heartbeat++) await act(async () => {
                await new Promise(resolve => setTimeout(resolve, 20_000));
                relay.emit('ephemeral', EphemeralUpdateSchema.parse({ type: 'machine-activity',
                    id: 'machine-idle', active: true, activeAt: Date.now() }));
            });
            const { storage } = await import('@/sync/domains/state/storage');
            const { isMachineSelectableForFleet } = await import('@/sync/domains/machines/administration/fleetUnion');
            const machine = storage.getState().machines['machine-idle'];
            if (!machine) throw new Error('The idle Machine left its Account inventory');
            expect(isMachineSelectableForFleet({ serverId: homeId, accountId }, machine)).toBe(true);
            expect({ counts, methods: calls.mock.calls.map(([request]) => request.method) })
                .toEqual({ counts: settled, methods: settledMethods });
            expect(counts.postUpgradePolling).toBe(0);
            console.info('[scoped-pool-churn-1025]', JSON.stringify({ idleMs: 60_000,
                idleDelta: { acquisitions: counts.scopedAcquisitions - settled.scopedAcquisitions,
                    connections: counts.connections - settled.connections, disconnects: counts.disconnects - settled.disconnects,
                    polling: counts.polling - settled.polling, registrations: counts.registrations - settled.registrations,
                    rpcCalls: calls.mock.calls.length - settledMethods.length },
                setup: setupPhases.map(event => ({ ...event, atMs: event.atMs - (setupPhases[0]?.atMs ?? 0) })) }));
            await screen.unmount();
        } finally {
            acquisition.mockRestore();
            calls.mockRestore();
            detachSetup();
            await connection?.dispose();
            connection = undefined;
            await serverScopedRpcSocketPool.stopAll();
            await new Promise<void>(resolve => relay.close(() => resolve()));
            realSocketBoundary.dispose();
        }
    }, 90_000);

    it('serves the CLI command palette on Home before another surface reads the Machine roster', async () => {
        vi.stubGlobal('window', { location: new URL('/', homeUrl), addEventListener() {}, removeEventListener() {} });
        const machineId = 'machine-home-command-palette';
        const method = machineId + ':' + RPC_METHODS.UI_ACTION_EXECUTE;
        const contextRoom = machineId + ':' + currentUiContextReadClientRpcMethod();
        const command = { id: 'home-command', title: 'Home command' };
        const { registerCommandPaletteActionCatalog } = await import('@/components/appShell/commandPalette/commandPaletteActionRuntime');
        const releaseCatalog = registerCommandPaletteActionCatalog(() => [{ ...command, action: () => {} }]);
        try {
            await mount({ isAuthenticated: true, isDesktopShell: false }, [machineId], undefined, { preloadMachineRoster: false });
            const { waitForHomeGovernance } = await import('@/dev/testkit/harness/homeGovernanceHarness');
            await waitForHomeGovernance(() => expect(emittedMethods(SOCKET_RPC_EVENTS.REGISTER)).toEqual(
                expect.arrayContaining([method, contextRoom])));

            const receive = sockets.find(socket => socket.listeners(SOCKET_RPC_EVENTS.REQUEST).length > 0)
                ?.listeners(SOCKET_RPC_EVENTS.REQUEST)[0];
            if (!receive) throw new Error('The restored Account has no inbound Socket SDK listener');
            const request = UiActionDispatchRequestV1Schema.parse({ v: 1, actionId: 'ui.command_palette.list', input: {},
                context: { surface: 'cli', authority: 'account_automation' } });
            const callId = '7423456789abcdef0123456789abcdef';
            const params = await socketRpcCodec.encodeParams({ mode: 'plain' }, request, { method, callId });
            const ack = await new Promise<unknown>(resolve => { receive({ method, params }, resolve); });
            const result = UiActionDispatchResultV1Schema.parse(await socketRpcCodec.decodeResult(
                { mode: 'plain' }, { ok: true, result: ack }, callId));
            expect(result.execution).toMatchObject({ ok: true, result: { commands: [command] } });
        } finally {
            releaseCatalog();
        }
    });
});
