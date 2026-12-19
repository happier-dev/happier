import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IDBFactory } from 'fake-indexeddb';

import { SOCKET_RPC_EVENTS } from '@happier-dev/protocol/socketRpc';
import { RPC_ERROR_CODES, RPC_METHODS } from '@happier-dev/protocol/rpc';
import { currentUiContextReadClientRpcMethod } from '@happier-dev/protocol/actions/clientDispatchV1';
import { SystemTaskResultSchema, SystemTaskSpecSchema, type SystemTaskSpec } from '@happier-dev/protocol/system/tasks/spec';
import { AccountProfileSchema } from '@happier-dev/protocol/account/profile';

const host = vi.hoisted(() => ({
    platform: 'web',
    desktop: true,
    windowLabel: 'destination_responder',
    responderWindowId: 'responder' as string | null,
}));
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
vi.mock('@/utils/web/radixCjs', async () =>
    (await import('@/dev/testkit/mocks/radixCjs')).createRadixCjsModuleMock());
vi.mock('@expo/vector-icons', async () =>
    (await import('@/dev/testkit/mocks/icons')).createExpoVectorIconsMock());
vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock());
vi.mock('expo-router', async () =>
    (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({
        pathname: () => '/',
        segments: () => [],
        params: () => ({}),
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
type NativeDaemonStatus = import('@/components/settings/machines/localControl/useLocalDaemonControl').LocalDaemonStatusData;

let homes: HomeHarness;
let connection: AccountConnection | undefined;
let secureStorage: ReturnType<typeof import('@/dev/testkit/mocks/desktopSecureStorage').createDesktopSecureStorageBoundary>;
let homeId = '';
const emissions: Array<Readonly<{ event: string; payload: unknown }>> = [];
const nativeTasks = new Map<string, SystemTaskSpec>();
let nextNativeTaskId = 0;
const nativeEventHandles = new Map<number, Readonly<{ event: string; handler: (event: unknown) => void }>>();
let nativeStatus: NativeDaemonStatus;
const homeUrl = 'https://runtime-machine-scope.example.test';
const accountId = 'account-runtime-machine-scope';

vi.stubGlobal('indexedDB', new IDBFactory());
vi.stubGlobal('__TAURI_INTERNALS__', { get invoke() { return host.desktop ? invokeNative : undefined; } });
vi.stubEnv('EXPO_PUBLIC_SYSTEM_TASKS_RUNNER_MODE', 'tauri');
const bootstrapHomes = await import('@/dev/testkit/harness/homeGovernanceHarness');
bootstrapHomes.installHomeGovernanceBoundaries(bootstrapHomes.createHomeGovernanceHarness());
const { installDisconnectedServerSocketBoundary } = await import('@/dev/testkit/harness/serverAccountConnectionHarness');
installDisconnectedServerSocketBoundary();
await (await import('@/dev/testkit/harness/syncSingletonLoader')).loadSyncSingletonForTests();

const [runtime, auth, pane, tabs, currentUi, actionHost] = await Promise.all([
    import('./AuthenticatedAppRuntimeMounts'),
    import('@/auth/context/AuthContext'),
    import('@/components/appShell/providers/AppPaneModalProvider'),
    import('@/components/navigation/mobile/chrome/MainAppTabStateProvider'),
    import('@/components/appShell/currentUiContext/CurrentUiContextProvider'),
    import('@/components/appShell/currentUiContext/currentUiContextVoiceToolPort'),
]);

async function invokeNative(command: string, args?: Record<string, unknown>): Promise<unknown> {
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
    if (command === 'desktop_host_get_availability') {
        return { activity: { kind: 'available' }, pet: { kind: 'available' }, windows: { kind: 'available' } };
    }
    if (command === 'desktop_app_window_responders') {
        return host.responderWindowId === null ? []
            : [{ homeId: connection?.serverId ?? homeId, accountId, windowId: host.responderWindowId }];
    }
    if (command === 'desktop_secure_storage_read' || command === 'desktop_secure_storage_write'
        || command === 'desktop_secure_storage_remove') return await secureStorage.invoke(command, args);
    if (command === 'start_system_task') {
        const spec = SystemTaskSpecSchema.parse(JSON.parse(String(args?.specJson)));
        const taskId = 'runtime-scope-task-' + (++nextNativeTaskId);
        nativeTasks.set(taskId, spec);
        return { taskId };
    }
    if (command === 'get_system_task_snapshot') {
        const taskId = String(args?.taskId);
        const spec = nativeTasks.get(taskId);
        if (!spec) throw new Error('Unknown native test task');
        return {
            events: [],
            result: SystemTaskResultSchema.parse({
                protocolVersion: 1,
                taskId,
                ok: true,
                data: spec.kind === 'daemon.service.status.v1' ? nativeStatus : {},
            }),
        };
    }
    return null;
}

function emittedMethods(event: string): string[] {
    return emissions.filter(emission => emission.event === event).flatMap(({ payload }) =>
        payload && typeof payload === 'object' && 'method' in payload && typeof payload.method === 'string'
            ? [payload.method] : []);
}

beforeEach(async () => {
    host.platform = 'web';
    host.desktop = true;
    host.windowLabel = 'destination_responder';
    host.responderWindowId = 'responder';
    emissions.length = 0;
    nativeTasks.clear();
    nativeListeners.clear();
    nativeEventHandles.clear();
    nativeStatus = {
        serviceInstalled: true,
        daemonRunning: true,
        needsAuth: false,
        machineId: 'machine-local-capture',
        daemonComparableKey: homeUrl,
        daemonAccountId: accountId,
        daemonMachineRegistered: true,
    };
    secureStorage = (await import('@/dev/testkit/mocks/desktopSecureStorage')).createDesktopSecureStorageBoundary();
    vi.stubGlobal('indexedDB', new IDBFactory());
    vi.stubGlobal('__TAURI_INTERNALS__', {
        metadata: { currentWindow: { get label() { return host.windowLabel; } } },
        get invoke() { return invokeNative; },
    });
    vi.stubEnv('EXPO_PUBLIC_SYSTEM_TASKS_RUNNER_MODE', 'tauri');
    vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 404 })));
    const { createHomeGovernanceHarness, installHomeGovernanceBoundaries } = await import('@/dev/testkit/harness/homeGovernanceHarness');
    homes = createHomeGovernanceHarness();
    installHomeGovernanceBoundaries(homes);
    homeId = await homes.addHome({
        name: 'Runtime Scope Home',
        serverUrl: homeUrl,
        serverIdentityId: 'srv_runtime_machine_scope',
        accountId,
    });
    homes.answer(homeId, '/v1/kv/bulk', { body: { values: [] } });
    homes.answer(homeId, '/v1/account/activity/badge-snapshot', { body: { badgeCount: 0 } });
});

afterEach(async () => {
    await (await import('@/dev/testkit')).standardCleanup();
    await connection?.dispose();
    connection = undefined;
    await homes?.reset();
    const { getSystemTasksRunner } = await import('@/components/systemTasks/systemTasksRuntime');
    const { publishLocalDaemonStatus } = await import('@/components/settings/machines/localControl/localDaemonSharedState');
    publishLocalDaemonStatus(getSystemTasksRunner(), null);
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
});

describe('AuthenticatedAppRuntimeMounts desktop reverse-capture machine scope cost contract', () => {
    it('keeps desktop reverse-capture machine subscription quiet on unrelated publications while preserving changed-row, recovery, and scope-switch controls', async () => {
        const localMachine = 'machine-local-capture';
        const localMachine2 = 'machine-local-capture-2';
        const remoteMachine = 'machine-remote-capture';

        // Mount in the real secondary-full desktop realm so unrelated primary-only
        // AppWideRuntimeMounts deferred imports do not race Profiler commits while
        // AuthenticatedAppRuntimeMounts still mounts the real AppReverseRuntimeMounts
        // (DesktopBrowserRecordingReverseCaptureRuntimeMount + ClientActionReverseRuntime).
        vi.stubGlobal('window', {
            location: new URL('https://runtime-machine-scope.example.test/desktop/app-window'),
            crypto: globalThis.crypto,
            addEventListener() {},
            removeEventListener() {},
        });
        const { mockIPC } = await import('@tauri-apps/api/mocks');
        mockIPC((command, args) => invokeNative(command, args as Record<string, unknown> | undefined));
        const nativeWindow = window as unknown as { __TAURI_INTERNALS__: {
            metadata?: { currentWindow: { readonly label: string } };
        } };
        nativeWindow.__TAURI_INTERNALS__.metadata = { currentWindow: { get label() { return host.windowLabel; } } };
        vi.stubGlobal('__TAURI_INTERNALS__', nativeWindow.__TAURI_INTERNALS__);

        const { createPlainMachineRowFixture } = await import('@/dev/testkit/fixtures/machineFixtures');
        const { createEmptyAccountBootstrapHttpResponse } = await import('@/dev/testkit/fixtures/accountBootstrapHttpBoundary');
        homes.answer(homeId, '/v1/account/profile', { body: AccountProfileSchema.parse({ id: accountId }) });
        const machineRows = [localMachine, localMachine2, remoteMachine].map(id => createPlainMachineRowFixture({ id, accountId }));
        homes.answer(homeId, '/v1/machines', { body: machineRows });
        for (const path of ['/v2/sessions', '/v2/sessions/active', '/v2/sessions/metadata-upgrades']) {
            homes.answer(homeId, `GET ${path}`, {
                select: async () => ({ body: await createEmptyAccountBootstrapHttpResponse(path)!.json() }),
            });
        }
        const { configureConnectedServerSocketBoundary, restoreServerAccountForTest } = await import('@/dev/testkit/harness/serverAccountConnectionHarness');
        connection = await restoreServerAccountForTest({
            serverUrl: homeUrl,
            serverIdentityId: 'srv_runtime_machine_scope',
            accountId,
            request: homes.request,
            configureSocket: socket => {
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
        const { flushHookEffects, renderScreen } = await import('@/dev/testkit');
        const releaseInventory = sync.acquireAccountInventories(['machines']);
        try {
            await waitForHomeGovernance(() => {
                expect(storage.getState().profile?.id).toBe(accountId);
                expect(storage.getState().machines[localMachine]).toBeDefined();
                expect(storage.getState().machines[localMachine2]).toBeDefined();
                expect(storage.getState().machines[remoteMachine]).toBeDefined();
            });
        } finally {
            releaseInventory();
        }
        await act(async () => {
            storage.setState(state => ({ localSettings: { ...state.localSettings, desktopOverlayEnabled: false } }));
            storage.getState().applyMachineActivityUpdates(
                machineRows.map(({ id, active, activeAt }) => ({ id, active, activeAt })),
                { sourceServerId: connection!.serverId },
            );
        });

        let commits = 0;
        const renderTree = (isDesktopShell: boolean) => (
            <auth.InjectedAuthProvider credentials={connection!.credentials}>
                <pane.AppPaneModalProvider>
                    <tabs.MainAppTabStateProvider>
                        <currentUi.CurrentUiContextProvider>
                            <actionHost.CurrentUiContextActionHost />
                            <React.Profiler id="authenticated-runtime-mounts" onRender={() => { commits += 1; }}>
                                <runtime.AuthenticatedAppRuntimeMounts isAuthenticated isDesktopShell={isDesktopShell} />
                            </React.Profiler>
                        </currentUi.CurrentUiContextProvider>
                    </tabs.MainAppTabStateProvider>
                </pane.AppPaneModalProvider>
            </auth.InjectedAuthProvider>
        );

        // Settle sibling authenticated runtime mounts (ActionOperationRuntime, ClientActionReverseRuntime)
        // before observing the desktop reverse-capture runtime's own storage-path subscription.
        const screen = await renderScreen(renderTree(false));
        const storageSubscriptions = await import('@/sync/domains/state/storageSubscriptions');
        const originalSubscribeStoragePaths = storageSubscriptions.subscribeStoragePaths;
        let subscribeSpy: { mockRestore(): void } | undefined;
        try {
            const currentUiMethod = localMachine + ':' + currentUiContextReadClientRpcMethod();
            await waitForHomeGovernance(async () => {
                await flushHookEffects();
                expect(emittedMethods(SOCKET_RPC_EVENTS.REGISTER)).toContain(currentUiMethod);
            });
            await flushHookEffects();

            let capturingRegistrations = true;
            let countingWakes = false;
            let desktopCaptureMachineWakes = 0;
            const capturedMachinePaths: Array<readonly (readonly PropertyKey[])[]> = [];
            subscribeSpy = vi.spyOn(storageSubscriptions, 'subscribeStoragePaths').mockImplementation((paths, listener) => {
                const tracksMachineScope = capturingRegistrations && paths.some(
                    (path) => path[0] === 'state' && (
                        path[1] === 'machines'
                        || path[1] === 'machineListByServerId'
                        || path[1] === 'machineRecordsByServerId'
                    ),
                );
                if (tracksMachineScope) {
                    capturedMachinePaths.push(paths);
                }
                return originalSubscribeStoragePaths(paths, (event) => {
                    if (countingWakes && tracksMachineScope && event.kind === 'state') {
                        desktopCaptureMachineWakes += 1;
                    }
                    listener(event);
                });
            });

            await screen.update(renderTree(true));
            const captureMethod = localMachine + ':' + RPC_METHODS.UI_BROWSER_RECORDING_CAPTURE_FRAME;
            const captureMethod2 = localMachine2 + ':' + RPC_METHODS.UI_BROWSER_RECORDING_CAPTURE_FRAME;
            await waitForHomeGovernance(async () => {
                await flushHookEffects();
                expect(emittedMethods(SOCKET_RPC_EVENTS.REGISTER)).toContain(captureMethod);
            });
            await flushHookEffects({ cycles: 8, turns: 6 });
            expect(capturedMachinePaths.length).toBeGreaterThan(0);

            // 1. Unrelated store mutations -> 0 owner wakes and 0 re-renders on mounted component.
            capturingRegistrations = false;
            countingWakes = true;
            desktopCaptureMachineWakes = 0;
            commits = 0;
            const serverId = connection.serverId;

            for (let step = 1; step <= 15; step += 1) {
                await act(async () => {
                    const currentRemote = storage.getState().machines[remoteMachine]!;
                    storage.getState().applyMachines(
                        [{
                            ...currentRemote,
                            seq: (currentRemote.seq ?? 1) + 1,
                            daemonStateVersion: (currentRemote.daemonStateVersion ?? 1) + 1,
                            updatedAt: (currentRemote.updatedAt ?? 100) + step * 1000,
                        }],
                        false,
                        { sourceServerId: serverId },
                    );
                });
            }
            expect(desktopCaptureMachineWakes).toBe(0);
            expect(commits).toBe(0);

            // 2. Changed-row positive control -> revoking local machine immediately unregisters capture RPC.
            await act(async () => {
                const currentLocal = storage.getState().machines[localMachine]!;
                storage.getState().applyMachines(
                    [{
                        ...currentLocal,
                        revokedAt: Date.now(),
                        seq: (currentLocal.seq ?? 1) + 10,
                    }],
                    false,
                    { sourceServerId: serverId },
                );
            });
            await flushHookEffects();
            expect(desktopCaptureMachineWakes).toBeGreaterThan(0);
            expect(emittedMethods(SOCKET_RPC_EVENTS.UNREGISTER)).toContain(captureMethod);

            // 3. Recovery control -> re-seeding local machine as visible recovers capture RPC and stays quiet on unrelated writes.
            await act(async () => {
                const currentLocal = storage.getState().machines[localMachine]!;
                const currentLocal2 = storage.getState().machines[localMachine2]!;
                const currentRemote = storage.getState().machines[remoteMachine]!;
                storage.getState().applyMachines(
                    [
                        {
                            ...currentLocal,
                            revokedAt: null,
                            seq: (currentLocal.seq ?? 1) + 20,
                        },
                        currentLocal2,
                        currentRemote,
                    ],
                    true,
                    { sourceServerId: serverId },
                );
            });
            await waitForHomeGovernance(async () => {
                await flushHookEffects();
                expect(emittedMethods(SOCKET_RPC_EVENTS.REGISTER).filter(m => m === captureMethod).length).toBeGreaterThanOrEqual(2);
            });

            desktopCaptureMachineWakes = 0;
            commits = 0;
            for (let step = 1; step <= 5; step += 1) {
                await act(async () => {
                    const currentRemote = storage.getState().machines[remoteMachine]!;
                    storage.getState().applyMachines(
                        [{
                            ...currentRemote,
                            seq: (currentRemote.seq ?? 1) + 1,
                            daemonStateVersion: (currentRemote.daemonStateVersion ?? 1) + 1,
                            updatedAt: (currentRemote.updatedAt ?? 100) + step * 1000,
                        }],
                        false,
                        { sourceServerId: serverId },
                    );
                });
            }
            expect(desktopCaptureMachineWakes).toBe(0);
            expect(commits).toBe(0);

            // 4. Scope switch control -> switch daemon target machine & switch active Account scope with zero stale bindings.
            const { getSystemTasksRunner } = await import('@/components/systemTasks/systemTasksRuntime');
            const { publishLocalDaemonStatus } = await import('@/components/settings/machines/localControl/localDaemonSharedState');
            await act(async () => {
                publishLocalDaemonStatus(getSystemTasksRunner(), {
                    ...nativeStatus,
                    machineId: localMachine2,
                });
            });
            await waitForHomeGovernance(async () => {
                await flushHookEffects();
                expect(emittedMethods(SOCKET_RPC_EVENTS.UNREGISTER).filter(m => m === captureMethod).length).toBeGreaterThanOrEqual(2);
                expect(emittedMethods(SOCKET_RPC_EVENTS.REGISTER)).toContain(captureMethod2);
            });

            await act(async () => {
                const currentLocal = storage.getState().machines[localMachine]!;
                storage.getState().applyMachines(
                    [{
                        ...currentLocal,
                        revokedAt: Date.now(),
                        seq: (currentLocal.seq ?? 1) + 30,
                    }],
                    false,
                    { sourceServerId: serverId },
                );
            });
            await flushHookEffects();
            expect(emittedMethods(SOCKET_RPC_EVENTS.UNREGISTER)).not.toContain(captureMethod2);

            await act(async () => {
                storage.setState(state => ({
                    profile: { ...state.profile, id: 'account-other' },
                }));
            });
            await waitForHomeGovernance(async () => {
                await flushHookEffects();
                expect(emittedMethods(SOCKET_RPC_EVENTS.UNREGISTER)).toContain(captureMethod2);
            });

            await act(async () => {
                storage.setState(state => ({
                    profile: { ...state.profile, id: accountId },
                }));
            });
            await waitForHomeGovernance(async () => {
                await flushHookEffects();
                expect(emittedMethods(SOCKET_RPC_EVENTS.REGISTER).filter(m => m === captureMethod2).length).toBeGreaterThanOrEqual(2);
            });
        } finally {
            subscribeSpy?.mockRestore();
            await screen.unmount();
        }
    });
});
