import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import 'fake-indexeddb/auto';

import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { installBrowserRuntimeForTests } from '@/dev/testkit/harness/browserRuntimeHarness';

import type { PauseController } from '@/utils/timing/pauseController';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';

// Sync imports persistence, which instantiates MMKV. Mock it for deterministic tests.
const kvStore = vi.hoisted(() => new Map<string, string>());
vi.mock('react-native-mmkv', () => {
    class MMKV {
        getString(key: string) {
            return kvStore.get(key);
        }
        set(key: string, value: string) {
            kvStore.set(key, value);
        }
        delete(key: string) {
            kvStore.delete(key);
        }
        clearAll() {
            kvStore.clear();
        }
    }

    return { MMKV };
});

const appStateHandlers = vi.hoisted(() => new Set<(state: string) => void>());
const appStateCurrentState = vi.hoisted(() => ({ value: 'active' as string }));
const appStateAddListener = vi.hoisted(() => vi.fn((_event: string, handler: (state: string) => void) => {
    appStateHandlers.add(handler);
    return { remove: vi.fn(() => appStateHandlers.delete(handler)) };
}));

const tauriDesktopState = vi.hoisted(() => ({ value: false }));
const platformOs = vi.hoisted(() => ({ value: 'web' as 'web' | 'ios' | 'android' }));

vi.mock('@/utils/platform/desktopHost', () => ({
    isDesktopHost: () => tauriDesktopState.value,
    desktopHostKind: () => tauriDesktopState.value ? 'tauri' : null,
}));

const jsThreadLagTelemetrySummary = vi.hoisted(() => ({
    count: 1,
    p50Ms: 5,
    p99Ms: 5,
    maxMs: 5,
    thresholdExceededCount: 0,
    lastSampleAtMs: 10,
}));

const jsThreadLagTelemetryRuntime = vi.hoisted(() => ({
    start: vi.fn(() => true),
    stop: vi.fn(),
    reset: vi.fn(),
    isRunning: vi.fn(() => true),
    recordSample: vi.fn(),
    snapshot: vi.fn(() => jsThreadLagTelemetrySummary),
    flushSummary: vi.fn(() => jsThreadLagTelemetrySummary),
}));

const createJsThreadLagTelemetryMock = vi.hoisted(() => vi.fn(() => jsThreadLagTelemetryRuntime));

vi.mock('@/sync/runtime/performance/jsThreadLagTelemetry', () => ({
    createJsThreadLagTelemetry: createJsThreadLagTelemetryMock,
}));

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock(
        {
            Platform: {
                get OS() {
                    return platformOs.value;
                },
            },
            AppState: {
                get currentState() {
                    return appStateCurrentState.value;
                },
                addEventListener: appStateAddListener as any,
            },
        },
    );
});

const socketStatusHandlers = vi.hoisted(() => new Set<(status: 'disconnected' | 'connecting' | 'connected' | 'error') => void>());
const apiSocketDisconnect = vi.hoisted(() => vi.fn(() => {
    for (const handler of socketStatusHandlers) handler('disconnected');
}));
const apiSocketConnect = vi.hoisted(() => vi.fn());
const socketReconnectHandlers = vi.hoisted(() => new Set<() => void>());

vi.mock('@/sync/api/session/apiSocket', () => ({
    apiSocket: {
        onMessage: vi.fn(),
        onError: vi.fn(),
        onReconnected: vi.fn((handler: () => void) => {
            socketReconnectHandlers.add(handler);
            return () => socketReconnectHandlers.delete(handler);
        }),
        onStatusChange: vi.fn((handler: (status: 'disconnected' | 'connecting' | 'connected' | 'error') => void) => {
            socketStatusHandlers.add(handler);
            return () => socketStatusHandlers.delete(handler);
        }),
        onConnectionStateChange: vi.fn(() => () => {}),
        onSessionConsumptionAdmitted: vi.fn(() => () => {}),
        connect: apiSocketConnect,
        disconnect: apiSocketDisconnect,
        initialize: vi.fn(),
        invalidateRequests: vi.fn(),
        request: vi.fn(async () => new Response('ok', { status: 200 })),
    },
}));

vi.mock('@/log', () => ({
    log: { log: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

await loadSyncSingletonForTests();

describe('sync AppState pause/resume', () => {
    beforeEach(() => {
        vi.resetModules();
        kvStore.clear();
        appStateHandlers.clear();
        socketStatusHandlers.clear();
        socketReconnectHandlers.clear();
        appStateAddListener.mockClear();
        appStateCurrentState.value = 'active';
        platformOs.value = 'web';
        tauriDesktopState.value = false;
        apiSocketDisconnect.mockClear();
        apiSocketConnect.mockClear();
        createJsThreadLagTelemetryMock.mockClear();
        jsThreadLagTelemetryRuntime.start.mockClear();
        jsThreadLagTelemetryRuntime.stop.mockClear();
        jsThreadLagTelemetryRuntime.reset.mockClear();
        jsThreadLagTelemetryRuntime.isRunning.mockClear();
        jsThreadLagTelemetryRuntime.recordSample.mockClear();
        jsThreadLagTelemetryRuntime.snapshot.mockClear();
        jsThreadLagTelemetryRuntime.flushSummary.mockClear();
    });

    it('keeps native socket connectivity during routine background while a Voice activity lease is active', async () => {
        platformOs.value = 'ios';
        await loadSyncSingletonForTests();
        const { sync } = await import('./sync');
        const { isServerReachabilityNetworkAllowed } = await import('./runtime/connectivity/serverReachabilitySupervisorPool');
        const releaseActivityLease = sync.acquireUserRequestLease();
        apiSocketDisconnect.mockClear();

        for (const handler of appStateHandlers) handler('background');

        expect(apiSocketDisconnect).not.toHaveBeenCalled();
        expect(isServerReachabilityNetworkAllowed()).toBe(true);

        releaseActivityLease();

        expect(apiSocketDisconnect).toHaveBeenCalledTimes(1);
        expect(isServerReachabilityNetworkAllowed()).toBe(false);
    });

    it('lets the foreground run cover a connection restored before the changes read', async () => {
        platformOs.value = 'ios';
        await loadSyncSingletonForTests();
        const { sync } = await import('./sync');
        (sync as unknown as { subscribeToUpdates(): void }).subscribeToUpdates();
        const resumeSync = vi.spyOn(sync, 'resumeSync').mockResolvedValue(undefined);
        apiSocketDisconnect.mockClear();

        for (const handler of socketStatusHandlers) handler('connected');
        for (const handler of appStateHandlers) handler('background');
        // The kept socket's own liveness reports it gone while away.
        for (const handler of socketStatusHandlers) handler('disconnected');
        expect(apiSocketDisconnect).toHaveBeenCalledTimes(1);

        for (const handler of appStateHandlers) handler('active');
        expect(resumeSync).toHaveBeenCalledWith('app-foreground');

        for (const handler of socketStatusHandlers) handler('connected');
        for (const handler of socketStatusHandlers) handler('connected');

        expect(resumeSync.mock.calls.map(([reason]) => reason)).toEqual(['app-foreground']);
    });

    afterEach(() => {
        vi.unstubAllGlobals();
    });

    describe('native short pauses (deep link, notification tap, system dialog)', () => {
        const startConnectedNativeSync = async (os: 'android' | 'ios') => {
            platformOs.value = os;
            await loadSyncSingletonForTests();
            const { sync } = await import('./sync');
            const { isServerReachabilityNetworkAllowed } = await import('./runtime/connectivity/serverReachabilitySupervisorPool');
            (sync as unknown as { subscribeToUpdates(): void }).subscribeToUpdates();
            for (const handler of socketStatusHandlers) handler('connected');
            const resumeSync = vi.spyOn(sync, 'resumeSync').mockResolvedValue(undefined);
            apiSocketDisconnect.mockClear();
            apiSocketConnect.mockClear();
            return { sync, resumeSync, isServerReachabilityNetworkAllowed };
        };

        it.each(['android', 'ios'] as const)('verifies the retained %s socket without a full sync resume', async (os) => {
            const { sync, resumeSync, isServerReachabilityNetworkAllowed } = await startConnectedNativeSync(os);
            const pauseController = (sync as unknown as { pauseController: PauseController }).pauseController;

            for (const handler of appStateHandlers) handler('background');
            expect(apiSocketDisconnect).not.toHaveBeenCalled();
            expect(isServerReachabilityNetworkAllowed()).toBe(true);
            expect(pauseController.isPaused()).toBe(true);

            for (const handler of appStateHandlers) handler('active');
            expect(pauseController.isPaused()).toBe(false);
            expect(resumeSync).not.toHaveBeenCalled();
            expect(apiSocketConnect).toHaveBeenCalledExactlyOnceWith({ verifyExisting: true, signal: expect.any(AbortSignal) });
            const signal = apiSocketConnect.mock.lastCall?.[0]?.signal;
            expect(signal?.aborted).toBe(false);

            for (const handler of appStateHandlers) handler('background');
            expect(signal?.aborted).toBe(true);
            expect(apiSocketDisconnect).not.toHaveBeenCalled();
        });

        it('tears connectivity down when the kept socket is lost while away and resumes fully on return', async () => {
            const { resumeSync, isServerReachabilityNetworkAllowed } = await startConnectedNativeSync('android');

            for (const handler of appStateHandlers) handler('background');
            for (const handler of socketStatusHandlers) handler('disconnected');
            expect(apiSocketDisconnect).toHaveBeenCalledTimes(1);
            expect(isServerReachabilityNetworkAllowed()).toBe(false);

            for (const handler of appStateHandlers) handler('active');
            expect(resumeSync.mock.calls.map(([reason]) => reason)).toEqual(['app-foreground']);
            expect(apiSocketConnect).toHaveBeenCalledTimes(1);
        });

        it('runs one changes catch-up on return for a change wake that arrived while away', async () => {
            const { sync, resumeSync } = await startConnectedNativeSync('android');
            const requestChangesCatchUp = (sync as unknown as { requestChangesCatchUp(): void }).requestChangesCatchUp;

            for (const handler of appStateHandlers) handler('background');
            requestChangesCatchUp();
            requestChangesCatchUp();
            expect(resumeSync).not.toHaveBeenCalled();

            for (const handler of appStateHandlers) handler('active');
            expect(resumeSync.mock.calls.map(([reason]) => reason)).toEqual(['changes-catch-up']);
        });
    });


    it('rearms only current-scope durable outbox sessions without mounting a session route, also while earlier queue reads hang', async () => {
        const { upsertAndActivateServer, getActiveServerSnapshot } = await import('@/sync/domains/server/serverRuntime');
        const { storage } = await import('./domains/state/storage');
        const { savePendingOutboxMessage } = await import('./domains/state/pendingOutboxPersistence');
        const profile = await upsertAndActivateServer({ serverUrl: 'http://localhost:53288', scope: 'tab' });
        const activeScope = {
            serverId: String(getActiveServerSnapshot().serverId ?? profile.id),
            accountId: 'account-a',
        } as const;
        const otherScope = { ...activeScope, accountId: 'account-b' } as const;
        storage.getState().activateProfileScope(activeScope);

        const save = async (sessionId: string, localId: string, scope: ServerAccountScope) => {
            (await savePendingOutboxMessage({
                sessionId,
                localId,
                createdAt: 100,
                text: localId,
                rawRecord: { role: 'user' },
                request: {
                    v: 1,
                    body: JSON.stringify({
                        localId,
                        content: { t: 'plain', v: { role: 'user' } },
                        messageRole: 'user',
                    }),
                },
            }, scope));
        };
        (await save('session-b', 'local-b', activeScope));
        (await save('session-a', 'local-a', activeScope));
        (await save('other-account-session', 'other-local', otherScope));

        await loadSyncSingletonForTests();

        const { sync } = await import('./sync');
        const { publishAppliedActiveServerSnapshot } = await import('./runtime/orchestration/appliedActiveServerRuntime');
        const { getActiveServerAccountScope } = await import('./domains/scope/activeServerAccountScope');
        // Configured Home selection alone does not establish a serving runtime.
        publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
        expect(getActiveServerAccountScope()).toEqual(activeScope);
        Object.assign(sync, { appliedServerTarget: getActiveServerSnapshot(), serverID: activeScope.accountId });
        let releaseReads!: () => void;
        const readBarrier = new Promise<void>((resolve) => {
            releaseReads = resolve;
        });
        const owner = sync as unknown as {
            rearmPendingOutboxForActiveScope(): Promise<void>;
            refreshPendingQueues(sessionId: string, recipients: readonly unknown[], scope?: ServerAccountScope): Promise<void>;
            schedulePendingOutboxOperationRetry(row: { sessionId: string; localId: string }, wakeAfter?: Promise<void>): Promise<void> | undefined;
        };
        const reads = vi.spyOn(owner, 'refreshPendingQueues').mockImplementation(async () => readBarrier);
        const wakes = vi.spyOn(owner, 'schedulePendingOutboxOperationRetry').mockResolvedValue(undefined);
        const wokenRows = () => wakes.mock.calls.map(([row]) => `${row.sessionId}/${row.localId}`).sort();
        try {
            await owner.rearmPendingOutboxForActiveScope();
            expect(wokenRows()).toEqual(['session-a/local-a', 'session-b/local-b']);
            expect(reads.mock.calls.map(([sessionId, , scope]) => [sessionId, scope])).toEqual(expect.arrayContaining([
                ['session-a', activeScope], ['session-b', activeScope],
            ]));

            // The first recovery's queue reads still hang. The next recovery wakes a row saved since then.
            await save('session-c', 'local-c', activeScope);
            wakes.mockClear();
            await owner.rearmPendingOutboxForActiveScope();
            expect(wokenRows()).toEqual(['session-a/local-a', 'session-b/local-b', 'session-c/local-c']);
        } finally {
            releaseReads();
        }
    });

    it('invokes durable outbox rearm from both bootstrap and the foreground resume pipeline', async () => {
        const { InvalidateSync } = await import('@/utils/sessions/sync');
        const { upsertAndActivateServer, getActiveServerSnapshot } = await import('@/sync/domains/server/serverRuntime');
        const { storage } = await import('./domains/state/storage');
        upsertAndActivateServer({ serverUrl: 'http://localhost:53288', scope: 'tab' });
        storage.getState().activateProfileScope({
            serverId: String(getActiveServerSnapshot().serverId ?? ''),
            accountId: 'account-a',
        });

        await loadSyncSingletonForTests();

        const { sync } = await import('./sync');
        (sync as any).credentials = { token: 'token', secret: 'secret' };
        (sync as any).serverID = 'account-a';
        const rearm = vi.spyOn(sync as any, 'rearmPendingOutboxForActiveScope').mockResolvedValue(undefined);
        const syncUnit = new InvalidateSync(async () => {});
        for (const field of [
            'settingsSync',
            'profileSync',
            'accountPetsSync',
            'sessionsSync',
            'machinesSync',
            'artifactsSync',
            'automationsSync',
            'todosSync',
            'friendsSync',
            'feedSync',
            'nativeUpdateSync',
        ]) {
            (sync as any)[field] = syncUnit;
        }

        await (sync as any).bootstrapSync();
        expect(rearm).toHaveBeenCalledTimes(1);

        storage.setState((state) => ({
            ...state,
            profile: { ...(state.profile ?? {}), id: 'account-a' },
        }), true);
        vi.spyOn(sync as any, 'resumeViaChanges').mockResolvedValue({
            status: 'aborted',
            refreshedByCatchUp: { sessions: false, machines: false },
        });
        await sync.resumeSync('app-foreground');
        expect(rearm).toHaveBeenCalledTimes(2);
    });

    it('resumes a paused bootstrap after core readiness when draft hydration is unavailable', async () => {
        const { InvalidateSync } = await import('@/utils/sessions/sync');
        await loadSyncSingletonForTests();
        const { sync } = await import('./sync');
        const { storage } = await import('./domains/state/storage');
        const events: string[] = [];
        const pauseController = (sync as unknown as { pauseController: PauseController }).pauseController;

        (sync as any).credentials = { token: 'token', secret: 'secret' };
        (sync as any).serverID = 'account-a';
        vi.spyOn(sync as any, 'ensureSessionDraftRepositoryRuntimeReady').mockRejectedValue(new Error('draft snapshot unavailable'));
        vi.spyOn(sync as any, 'rearmPendingOutboxForActiveScope').mockResolvedValue(undefined);
        vi.spyOn(storage.getState(), 'applyReady').mockImplementation(() => {
            events.push('ready');
        });

        for (const field of [
            'settingsSync',
            'profileSync',
            'accountPetsSync',
            'sessionsSync',
            'machinesSync',
            'automationsSync',
            'todosSync',
            'friendsSync',
            'feedSync',
            'nativeUpdateSync',
        ]) {
            (sync as any)[field] = new InvalidateSync(async () => { events.push(field); });
        }
        (sync as any).artifactsSync = new InvalidateSync(async () => { events.push('artifacts'); });

        pauseController.pause();
        const bootstrap = (sync as any).bootstrapSync() as Promise<void>;
        await Promise.resolve();
        expect(events).toEqual([]);

        pauseController.resume();
        await bootstrap;

        expect(events).toContain('ready');
        // With no mounted inventory consumer, bootstrap does not schedule an Artifact read.
        expect(events).not.toContain('artifacts');
    });

    it('pauses on background and resumes on active (disconnect/connect socket)', async () => {
        await loadSyncSingletonForTests();
        const { sync } = await import('./sync');

        expect(appStateAddListener).toHaveBeenCalled();
        const handler = Array.from(appStateHandlers)[0];
        expect(handler).toBeTruthy();

        const pauseController = (sync as unknown as { pauseController: PauseController }).pauseController;
        expect(pauseController.isPaused()).toBe(false);

        handler!('background');
        expect(apiSocketDisconnect).toHaveBeenCalledTimes(1);
        expect(pauseController.isPaused()).toBe(true);

        handler!('active');
        expect(apiSocketConnect).toHaveBeenCalledTimes(1);
        expect(pauseController.isPaused()).toBe(false);
    });

    it('keeps Tauri desktop sync active when AppState reports background', async () => {
        tauriDesktopState.value = true;
        await loadSyncSingletonForTests();
        const { sync } = await import('./sync');

        expect(appStateAddListener).toHaveBeenCalled();
        const handler = Array.from(appStateHandlers)[0];
        expect(handler).toBeTruthy();

        const pauseController = (sync as unknown as { pauseController: PauseController }).pauseController;
        expect(pauseController.isPaused()).toBe(false);

        handler!('background');

        expect(apiSocketDisconnect).not.toHaveBeenCalled();
        expect(pauseController.isPaused()).toBe(false);
    });

    it('re-reads nothing when a Tauri desktop window is shown again after a hide: its socket stayed connected', async () => {
        tauriDesktopState.value = true;
        await loadSyncSingletonForTests();
        const { sync } = await import('./sync');
        // Use the Sync owner's socket subscribers and drive the transport boundary.
        const subscribeToUpdates: unknown = Reflect.get(sync, 'subscribeToUpdates');
        if (typeof subscribeToUpdates !== 'function') throw new Error('Expected Sync socket subscription');
        subscribeToUpdates.call(sync);
        for (const handler of socketStatusHandlers) handler('connected');
        const resumeSync = vi.spyOn(sync, 'resumeSync');
        apiSocketConnect.mockClear();
        apiSocketDisconnect.mockClear();

        for (let i = 0; i < 3; i++) {
            for (const handler of appStateHandlers) handler('background');
            for (const handler of appStateHandlers) handler('active');
        }

        expect(resumeSync).toHaveBeenCalledTimes(0);
        expect(apiSocketConnect).not.toHaveBeenCalled();
        expect(apiSocketDisconnect).not.toHaveBeenCalled();

        // A genuine socket gap still reconciles on reconnect while hidden.
        for (const handler of appStateHandlers) handler('background');
        for (const handler of socketStatusHandlers) handler('disconnected');
        for (const handler of socketStatusHandlers) handler('connected');
        for (const handler of socketReconnectHandlers) handler();
        for (const handler of appStateHandlers) handler('active');

        expect(resumeSync).toHaveBeenCalledExactlyOnceWith('socket-reconnect');
    });

    it('quiesces native crypto worker dispatch on background and resumes it on active', async () => {
        const { Encryption } = await import('./encryption/encryption');
        const markQuiescentSpy = vi.spyOn(Encryption, 'markNativeCryptoWorkerQueueQuiescent');
        const markActiveSpy = vi
            .spyOn(Encryption, 'markNativeCryptoWorkerQueueActive')
            .mockResolvedValue();
        await loadSyncSingletonForTests();
        const { sync } = await import('./sync');

        try {
            const handler = Array.from(appStateHandlers)[0];
            expect(handler).toBeTruthy();

            handler!('background');

            expect(markQuiescentSpy).toHaveBeenCalledTimes(1);
            expect(markQuiescentSpy).toHaveBeenCalledWith({
                telemetryEnabled: false,
            });

            handler!('active');

            expect(markActiveSpy).toHaveBeenCalledTimes(1);
            expect(markActiveSpy).toHaveBeenCalledWith({
                telemetryEnabled: false,
                capabilityStalenessMs: 300_000,
                revalidationTimeoutMs: 5_000,
                revalidateCapabilities: undefined,
            });
            expect(sync).toBeTruthy();
        } finally {
            markActiveSpy.mockRestore();
            markQuiescentSpy.mockRestore();
        }
    });

    it('ties JS-thread lag telemetry to the sync performance lifecycle', async () => {
        const existingWindow = (globalThis as unknown as { window?: object }).window ?? {};
        const localStorage = {
            getItem: (key: string) => {
                if (key !== 'HAPPIER_SYNC_TUNING_JSON') return null;
                return JSON.stringify({
                    syncPerformanceTelemetryEnabled: true,
                    jsThreadLagTelemetrySampleIntervalMs: 7,
                    jsThreadLagTelemetryThresholdMs: 9,
                    jsThreadLagTelemetryMaxSamples: 11,
                });
            },
            setItem: vi.fn(),
            removeItem: vi.fn(),
            clear: vi.fn(),
        };
        vi.stubGlobal('window', { ...existingWindow, localStorage, addEventListener: vi.fn(), removeEventListener: vi.fn() });

        await loadSyncSingletonForTests();

        const { sync } = await import('./sync');

        expect(createJsThreadLagTelemetryMock).toHaveBeenCalledWith(expect.objectContaining({
            sampleIntervalMs: 7,
            thresholdMs: 9,
            maxSamples: 11,
        }));
        expect(jsThreadLagTelemetryRuntime.start).toHaveBeenCalledTimes(1);

        sync.disconnectServer();

        expect(jsThreadLagTelemetryRuntime.snapshot).toHaveBeenCalledTimes(1);
        expect(jsThreadLagTelemetryRuntime.stop).toHaveBeenCalledTimes(1);
        expect(jsThreadLagTelemetryRuntime.flushSummary).toHaveBeenCalledTimes(1);
        expect(jsThreadLagTelemetryRuntime.reset).toHaveBeenCalledTimes(1);
    });

    it('seeds initial web visibility hidden as backgrounded (pauses immediately on startup)', async () => {
        const browser = await installBrowserRuntimeForTests({ url: 'http://localhost/' });
        vi.spyOn(browser.document, 'visibilityState', 'get').mockReturnValue('hidden');

        try {
            await loadSyncSingletonForTests();
            const { sync } = await import('./sync');
            const { isServerReachabilityNetworkAllowed } = await import('./runtime/connectivity/serverReachabilitySupervisorPool');

            const pauseController = (sync as unknown as { pauseController: PauseController }).pauseController;
            expect(pauseController.isPaused()).toBe(true);
            expect(apiSocketDisconnect).toHaveBeenCalledTimes(1);
            expect(isServerReachabilityNetworkAllowed()).toBe(false);
        } finally {
            browser.restore();
        }
    });

    it('does not treat Tauri desktop "hidden" visibility as backgrounded (keeps sync unpaused)', async () => {
        tauriDesktopState.value = true;

        const browser = await installBrowserRuntimeForTests({ url: 'http://localhost/' });
        vi.spyOn(browser.document, 'visibilityState', 'get').mockReturnValue('hidden');

        try {
            await loadSyncSingletonForTests();
            const { sync } = await import('./sync');
            const { isServerReachabilityNetworkAllowed } = await import('./runtime/connectivity/serverReachabilitySupervisorPool');

            const pauseController = (sync as unknown as { pauseController: PauseController }).pauseController;
            expect(pauseController.isPaused()).toBe(false);
            expect(apiSocketDisconnect).toHaveBeenCalledTimes(0);
            expect(isServerReachabilityNetworkAllowed()).toBe(true);
        } finally {
            browser.restore();
        }
    });

    it('treats Tauri desktop as foreground even when AppState is not active (keeps reachability enabled)', async () => {
        tauriDesktopState.value = true;
        appStateCurrentState.value = 'background';

        await loadSyncSingletonForTests();

        const { sync } = await import('./sync');
        const { isServerReachabilityNetworkAllowed } = await import('./runtime/connectivity/serverReachabilitySupervisorPool');

        const pauseController = (sync as unknown as { pauseController: PauseController }).pauseController;
        expect(pauseController.isPaused()).toBe(false);
        expect(isServerReachabilityNetworkAllowed()).toBe(true);
    });

    it('resumes on web startup when the browser reports the page was discarded', async () => {
        const browser = await installBrowserRuntimeForTests({ url: 'http://localhost/' });
        Object.defineProperty(browser.document, 'wasDiscarded', { value: true });

        try {
            await loadSyncSingletonForTests();

            expect(apiSocketConnect).toHaveBeenCalledTimes(1);
        } finally {
            browser.restore();
        }
    });

    it('pauses on web visibility hidden and resumes on visible', async () => {
        const browser = await installBrowserRuntimeForTests({ url: 'http://localhost/' });
        const visibility = vi.spyOn(browser.document, 'visibilityState', 'get').mockReturnValue('visible');

        try {
            await loadSyncSingletonForTests();
            const { sync } = await import('./sync');

            const pauseController = (sync as unknown as { pauseController: PauseController }).pauseController;
            expect(pauseController.isPaused()).toBe(false);
            expect(apiSocketDisconnect).toHaveBeenCalledTimes(0);

            visibility.mockReturnValue('hidden');
            browser.document.dispatchEvent(new browser.window.Event('visibilitychange'));
            expect(apiSocketDisconnect).toHaveBeenCalledTimes(1);
            expect(pauseController.isPaused()).toBe(true);

            visibility.mockReturnValue('visible');
            browser.document.dispatchEvent(new browser.window.Event('visibilitychange'));
            expect(apiSocketConnect).toHaveBeenCalledTimes(1);
            expect(pauseController.isPaused()).toBe(false);
        } finally {
            browser.restore();
        }
    });

    it('checks the connection a web tab kept when a person comes back to it', async () => {
        const browser = await installBrowserRuntimeForTests({ url: 'http://localhost/' });
        const visibility = vi.spyOn(browser.document, 'visibilityState', 'get').mockReturnValue('visible');
        const show = (state: DocumentVisibilityState) => {
            visibility.mockReturnValue(state);
            browser.document.dispatchEvent(new browser.window.Event('visibilitychange'));
        };
        try {
            await loadSyncSingletonForTests();
            const { sync } = await import('./sync');
            (sync as unknown as { subscribeToUpdates(): void }).subscribeToUpdates();
            for (const handler of socketStatusHandlers) handler('connected');
            const resumeSync = vi.spyOn(sync, 'resumeSync').mockResolvedValue(undefined);
            apiSocketDisconnect.mockClear();
            apiSocketConnect.mockClear();

            show('hidden');
            show('visible');
            expect(apiSocketConnect).toHaveBeenCalledExactlyOnceWith({ verifyExisting: true, signal: expect.any(AbortSignal) });
            expect(apiSocketDisconnect).not.toHaveBeenCalled();
            expect(resumeSync).not.toHaveBeenCalled();
        } finally {
            browser.restore();
        }
    });

    it('keeps the Home\'s list observation through a connected tab hide, and publishes a real socket loss', async () => {
        // P03-REOPEN/JOURNEYS-2: the visibility pause's own disconnect published the Home "offline", so
        // every mounted Session list cell redrew on hide (1.2–1.5k renders) and again on show.
        const browser = await installBrowserRuntimeForTests({ url: 'http://localhost/' });
        const visibility = vi.spyOn(browser.document, 'visibilityState', 'get').mockReturnValue('visible');
        try {
            await loadSyncSingletonForTests();
            const { sync } = await import('./sync');
            const { storage } = await import('./domains/state/storageStore');
            // The Sync target is the observation's key; this harness never signs in.
            (sync as unknown as { appliedServerTarget: unknown }).appliedServerTarget = { serverId: 'srv_pause', serverUrl: 'http://localhost:1' };
            (sync as unknown as { subscribeToUpdates(): void }).subscribeToUpdates();
            for (const handler of socketStatusHandlers) handler('connected');
            vi.spyOn(sync, 'resumeSync').mockResolvedValue(undefined);
            apiSocketDisconnect.mockClear();
            apiSocketConnect.mockClear();
            const phase = () => storage.getState().concurrentSessionListCacheByServerId.srv_pause?.listObservation?.phase ?? null;

            visibility.mockReturnValue('hidden');
            browser.document.dispatchEvent(new browser.window.Event('visibilitychange'));
            expect(apiSocketDisconnect).not.toHaveBeenCalled();
            expect(phase()).toBe(null);

            visibility.mockReturnValue('visible');
            browser.document.dispatchEvent(new browser.window.Event('visibilitychange'));
            expect(phase()).toBe(null);
            for (const handler of socketStatusHandlers) handler('error');
            expect(phase()).toBe('offline');
        } finally {
            browser.restore();
        }
    });

    it('keeps socket reachability through routine hidden visibility until pre-accept leases settle', async () => {
        const browser = await installBrowserRuntimeForTests({ url: 'http://localhost/' });
        const visibility = vi.spyOn(browser.document, 'visibilityState', 'get').mockReturnValue('visible');

        try {
            await loadSyncSingletonForTests();
            const { sync } = await import('./sync');
            const { isServerReachabilityNetworkAllowed } = await import('./runtime/connectivity/serverReachabilitySupervisorPool');
            const releaseAcceptanceLease = sync.acquireUserRequestLease();

            visibility.mockReturnValue('hidden');
            browser.document.dispatchEvent(new browser.window.Event('visibilitychange'));

            expect(apiSocketDisconnect).not.toHaveBeenCalled();
            expect(isServerReachabilityNetworkAllowed()).toBe(true);

            releaseAcceptanceLease();

            expect(apiSocketDisconnect).toHaveBeenCalledTimes(1);
            expect(isServerReachabilityNetworkAllowed()).toBe(false);
        } finally {
            browser.restore();
        }
    });

    it('does not publish a connectivity teardown when the browser discards the document', async () => {
        const browser = await installBrowserRuntimeForTests({ url: 'http://localhost/' });
        const visibility = vi.spyOn(browser.document, 'visibilityState', 'get').mockReturnValue('visible');
        vi.stubGlobal('addEventListener', browser.window.addEventListener.bind(browser.window));

        try {
            await loadSyncSingletonForTests();
            const { isServerReachabilityNetworkAllowed } = await import('./runtime/connectivity/serverReachabilitySupervisorPool');

            browser.window.dispatchEvent(new browser.window.PageTransitionEvent('pagehide', { persisted: false }));
            visibility.mockReturnValue('hidden');
            browser.document.dispatchEvent(new browser.window.Event('visibilitychange'));

            expect(apiSocketDisconnect).not.toHaveBeenCalled();
            expect(isServerReachabilityNetworkAllowed()).toBe(true);
        } finally {
            browser.restore();
            vi.unstubAllGlobals();
        }
    });

    it.each(['pagehide', 'freeze'] as const)('%s can suspend a retained page immediately during pre-accept', async (eventName) => {
        const browser = await installBrowserRuntimeForTests({ url: 'http://localhost/' });
        vi.stubGlobal('addEventListener', browser.window.addEventListener.bind(browser.window));

        try {
            await loadSyncSingletonForTests();
            const { sync } = await import('./sync');
            const { isServerReachabilityNetworkAllowed } = await import('./runtime/connectivity/serverReachabilitySupervisorPool');
            sync.acquireUserRequestLease();

            if (eventName === 'pagehide') {
                browser.window.dispatchEvent(new browser.window.PageTransitionEvent(eventName, { persisted: true }));
            } else {
                browser.document.dispatchEvent(new browser.window.Event(eventName));
            }

            expect(apiSocketDisconnect).toHaveBeenCalledTimes(1);
            expect(isServerReachabilityNetworkAllowed()).toBe(false);
        } finally {
            browser.restore();
        }
    });
});
