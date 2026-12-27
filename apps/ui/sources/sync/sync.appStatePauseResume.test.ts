import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { PauseController } from '@/utils/timing/pauseController';
import { installBrowserNotificationApiStub } from '@/dev/testkit/mocks/browserNotification';
import type { ServerAccountScope } from './domains/scope/serverAccountScope';
import { createAccountSettingsScope } from './domains/settings/scope/accountSettingsScope';
import { loadSessionMaterializedMaxSeqById } from './domains/state/persistence';

const appStateHandlers = vi.hoisted(() => new Set<(state: string) => void>());
const appStateAddListener = vi.hoisted(() => vi.fn((_event: string, handler: (state: string) => void) => {
    appStateHandlers.add(handler);
    return { remove: vi.fn(() => appStateHandlers.delete(handler)) };
}));
const appStateCurrentState = vi.hoisted(() => ({ value: 'active' }));
const isTauriDesktopState = vi.hoisted(() => ({ value: false }));

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock(
        {
                        Platform: { OS: 'web' },
                        AppState: {
                            get currentState() {
                                return appStateCurrentState.value;
                            },
                            addEventListener: appStateAddListener as any,
                        },
                    }
    );
});

vi.mock('@/utils/platform/tauri', () => ({
    isTauriDesktop: () => isTauriDesktopState.value,
}));

const apiSocketDisconnect = vi.hoisted(() => vi.fn());
const apiSocketConnect = vi.hoisted(() => vi.fn());
const checkpointScope = createAccountSettingsScope('server-a', 'account-a');

if (!checkpointScope) {
    throw new Error('Expected valid checkpoint scope test fixture');
}

vi.mock('@/sync/api/session/apiSocket', () => ({
    apiSocket: {
        onMessage: vi.fn(),
        onError: vi.fn(),
        onReconnected: vi.fn(),
        onStatusChange: vi.fn(() => () => {}),
        onConnectionStateChange: vi.fn(() => () => {}),
        connect: apiSocketConnect,
        disconnect: apiSocketDisconnect,
        initialize: vi.fn(),
        request: vi.fn(async () => new Response('ok', { status: 200 })),
    },
}));

const invalidateAllServerReachabilitySupervisorsMock = vi.hoisted(() => vi.fn(async () => {}));
const stopServerReachabilitySupervisorsMock = vi.hoisted(() => vi.fn(async () => {}));

vi.mock('@/sync/runtime/connectivity/serverReachabilitySupervisorPool', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/sync/runtime/connectivity/serverReachabilitySupervisorPool')>();
    return {
        ...actual,
        invalidateAllServerReachabilitySupervisors: invalidateAllServerReachabilitySupervisorsMock,
        stopServerReachabilitySupervisors: stopServerReachabilitySupervisorsMock,
    };
});

vi.mock('@/log', () => ({
    log: { log: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

describe('sync AppState pause/resume', () => {
    const resolveTestSettingsScope = () => {
        const scope = createAccountSettingsScope('server-appstate-test', 'account-appstate-test');
        expect(scope).toBeTruthy();
        return scope!;
    };

    beforeEach(() => {
        vi.resetModules();
        appStateHandlers.clear();
        appStateAddListener.mockClear();
        apiSocketDisconnect.mockClear();
        apiSocketConnect.mockClear();
        invalidateAllServerReachabilitySupervisorsMock.mockClear();
        stopServerReachabilitySupervisorsMock.mockClear();
        appStateCurrentState.value = 'active';
        isTauriDesktopState.value = false;
    });

    afterEach(() => {
        vi.unstubAllGlobals();
    });

    it('rearms only current-scope durable outbox sessions once without mounting a session route', async () => {
        const { upsertAndActivateServer, getActiveServerSnapshot } = await import('@/sync/domains/server/serverRuntime');
        const { storage } = await import('./domains/state/storage');
        const { savePendingOutboxMessage } = await import('./domains/state/pendingOutboxPersistence');
        const profile = upsertAndActivateServer({ serverUrl: 'http://localhost:53288', scope: 'tab' });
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

        const { sync } = await import('./sync');
        let releaseReplay!: () => void;
        const replayBarrier = new Promise<void>((resolve) => {
            releaseReplay = resolve;
        });
        let markBothReplaysStarted!: () => void;
        const bothReplaysStarted = new Promise<void>((resolve) => {
            markBothReplaysStarted = resolve;
        });
        const fetchPendingMessages = vi.spyOn(sync, 'fetchPendingMessages')
            .mockImplementation(async () => {
                if (fetchPendingMessages.mock.calls.length === 2) markBothReplaysStarted();
                await replayBarrier;
            });

        const first = (sync as any).rearmPendingOutboxForActiveScope() as Promise<void>;
        const second = (sync as any).rearmPendingOutboxForActiveScope() as Promise<void>;

        expect(second).toBe(first);
        await bothReplaysStarted;
        expect(fetchPendingMessages.mock.calls).toEqual([
            ['session-a', activeScope],
            ['session-b', activeScope],
        ]);

        releaseReplay();
        await first;
    });

    it('invokes durable outbox rearm from both bootstrap and the foreground resume pipeline', async () => {
        const { upsertAndActivateServer, getActiveServerSnapshot } = await import('@/sync/domains/server/serverRuntime');
        const { storage } = await import('./domains/state/storage');
        upsertAndActivateServer({ serverUrl: 'http://localhost:53288', scope: 'tab' });
        storage.getState().activateProfileScope({
            serverId: String(getActiveServerSnapshot().serverId ?? ''),
            accountId: 'account-a',
        });

        const { sync } = await import('./sync');
        (sync as any).credentials = { token: 'token', secret: 'secret' };
        (sync as any).serverID = 'account-a';
        const rearm = vi.spyOn(sync as any, 'rearmPendingOutboxForActiveScope').mockResolvedValue(undefined);
        const syncUnit = {
            invalidateCoalesced: vi.fn(),
            awaitQueue: vi.fn(async () => undefined),
        };
        for (const field of [
            'settingsSync',
            'profileSync',
            'sessionsSync',
            'machinesSync',
            'purchasesSync',
            'artifactsSync',
            'automationsSync',
            'todosSync',
            'friendsSync',
            'friendRequestsSync',
            'feedSync',
            'pushTokenSync',
            'nativeUpdateSync',
        ]) {
            (sync as any)[field] = syncUnit;
        }

        await (sync as any).bootstrapSync();
        expect(rearm).toHaveBeenCalledTimes(1);

        vi.spyOn(sync as any, 'resumeViaChanges').mockResolvedValue({
            status: 'aborted',
            refreshedByCatchUp: { sessions: false, machines: false },
        });
        await sync.resumeSync('app-foreground');
        expect(rearm).toHaveBeenCalledTimes(2);
    });

    it('resumes a paused bootstrap and exposes hydrated artifacts when draft hydration is unavailable', async () => {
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
            'sessionsSync',
            'machinesSync',
            'purchasesSync',
            'automationsSync',
            'todosSync',
            'friendsSync',
            'friendRequestsSync',
            'feedSync',
            'pushTokenSync',
            'nativeUpdateSync',
        ]) {
            (sync as any)[field] = {
                invalidateCoalesced: vi.fn(() => events.push(field)),
                awaitQueue: vi.fn(async () => undefined),
            };
        }
        (sync as any).artifactsSync = {
            invalidateCoalesced: vi.fn(() => events.push('artifacts')),
            awaitQueue: vi.fn(async () => undefined),
        };

        pauseController.pause();
        const bootstrap = (sync as any).bootstrapSync() as Promise<void>;
        await Promise.resolve();
        expect(events).toEqual([]);

        pauseController.resume();
        await bootstrap;

        expect(events).toContain('artifacts');
        expect(events.indexOf('artifacts')).toBeLessThan(events.indexOf('ready'));
    });

    it('pauses on background and resumes on active (disconnect/connect socket + invalidate reachability)', async () => {
        const { sync } = await import('./sync');

        expect(appStateAddListener).toHaveBeenCalled();
        const handler = Array.from(appStateHandlers)[0];
        expect(handler).toBeTruthy();

        const pauseController = (sync as unknown as { pauseController: PauseController }).pauseController;
        expect(pauseController.isPaused()).toBe(false);

        handler!('background');
        expect(apiSocketDisconnect).toHaveBeenCalledTimes(1);
        expect(stopServerReachabilitySupervisorsMock).toHaveBeenCalledTimes(1);
        expect(pauseController.isPaused()).toBe(true);

        handler!('active');
        expect(apiSocketConnect).toHaveBeenCalledTimes(1);
        expect(invalidateAllServerReachabilitySupervisorsMock).toHaveBeenCalledTimes(1);
        expect(pauseController.isPaused()).toBe(false);
    });

    it('keeps Tauri desktop sync active when AppState reports background', async () => {
        isTauriDesktopState.value = true;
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

    it('quiesces native crypto worker dispatch on background and resumes it on active', async () => {
        const { Encryption } = await import('./encryption/encryption');
        const markQuiescentSpy = vi.spyOn(Encryption, 'markNativeCryptoWorkerQueueQuiescent');
        const markActiveSpy = vi
            .spyOn(Encryption, 'markNativeCryptoWorkerQueueActive')
            .mockResolvedValue();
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

    it('debounces inactive before flushing durable checkpoints', async () => {
        vi.useFakeTimers();
        try {
            const { sync } = await import('./sync');
            const scope = resolveTestSettingsScope();

            const handler = Array.from(appStateHandlers)[0];
            expect(handler).toBeTruthy();

            (sync as any).pendingSettingsScope = scope;
            (sync as any).sessionMaterializedMaxSeqById = { s1: 5 };
            (sync as any).sessionMaterializedMaxSeqDirty = true;

            handler!('inactive');

            expect(apiSocketDisconnect).toHaveBeenCalledTimes(1);
            expect(loadSessionMaterializedMaxSeqById(scope)).toEqual({});

            await vi.advanceTimersByTimeAsync(299);
            expect(loadSessionMaterializedMaxSeqById(scope)).toEqual({});

            await vi.advanceTimersByTimeAsync(1);
            expect(loadSessionMaterializedMaxSeqById(scope)).toEqual({ s1: 5 });
        } finally {
            vi.useRealTimers();
        }
    });

    it('cancels inactive checkpoint debounce when active returns quickly', async () => {
        vi.useFakeTimers();
        try {
            const { sync } = await import('./sync');
            const scope = resolveTestSettingsScope();

            const handler = Array.from(appStateHandlers)[0];
            expect(handler).toBeTruthy();

            (sync as any).pendingSettingsScope = scope;
            (sync as any).sessionMaterializedMaxSeqById = { s1: 5 };
            (sync as any).sessionMaterializedMaxSeqDirty = true;

            handler!('inactive');
            handler!('active');
            await vi.advanceTimersByTimeAsync(300);

            expect(loadSessionMaterializedMaxSeqById(scope)).toEqual({});
        } finally {
            vi.useRealTimers();
        }
    });

    it('does not flush inactive checkpoints after the server scope changes', async () => {
        vi.useFakeTimers();
        try {
            const { sync } = await import('./sync');
            const scope = resolveTestSettingsScope();

            const handler = Array.from(appStateHandlers)[0];
            expect(handler).toBeTruthy();

            (sync as any).pendingSettingsScope = scope;
            (sync as any).sessionMaterializedMaxSeqById = { s_old: 5 };
            (sync as any).sessionMaterializedMaxSeqDirty = true;

            handler!('inactive');
            (sync as any).serverScopeGeneration += 1;

            await vi.advanceTimersByTimeAsync(300);

            expect(loadSessionMaterializedMaxSeqById(scope)).toEqual({});
        } finally {
            vi.useRealTimers();
        }
    });

    it('does not flush materialized seq checkpoints after the server scope changes', async () => {
        vi.useFakeTimers();
        try {
            const { sync } = await import('./sync');
            const scope = resolveTestSettingsScope();

            (sync as any).pendingSettingsScope = scope;
            (sync as any).markSessionMaterializedMaxSeq('s_old', 5);
            (sync as any).serverScopeGeneration += 1;

            await vi.advanceTimersByTimeAsync(2_000);

            expect(loadSessionMaterializedMaxSeqById(scope)).toEqual({});
        } finally {
            vi.useRealTimers();
        }
    });

    it('seeds initial web visibility hidden as backgrounded (pauses immediately on startup)', async () => {
        const globalWithDocument = globalThis as unknown as { document?: unknown };
        const originalDocument = globalWithDocument.document;
        const handlers = new Map<string, Set<() => void>>();
        const documentStub = {
            visibilityState: 'hidden',
            addEventListener: (event: string, listener: () => void) => {
                const set = handlers.get(event) ?? new Set<() => void>();
                set.add(listener);
                handlers.set(event, set);
            },
            removeEventListener: (event: string, listener: () => void) => {
                handlers.get(event)?.delete(listener);
            },
            dispatchEvent: (_event: unknown) => {},
        };
        globalWithDocument.document = documentStub;

        try {
            const { sync } = await import('./sync');
            const { isServerReachabilityNetworkAllowed } = await import('./runtime/connectivity/serverReachabilitySupervisorPool');

            const pauseController = (sync as unknown as { pauseController: PauseController }).pauseController;
            expect(pauseController.isPaused()).toBe(true);
            expect(apiSocketDisconnect).toHaveBeenCalledTimes(1);
            expect(isServerReachabilityNetworkAllowed()).toBe(false);
        } finally {
            globalWithDocument.document = originalDocument;
        }
    });

    it('keeps Tauri desktop sync active when document visibility is hidden', async () => {
        isTauriDesktopState.value = true;
        const globalWithDocument = globalThis as unknown as { document?: unknown };
        const originalDocument = globalWithDocument.document;
        const handlers = new Map<string, Set<() => void>>();
        const documentStub = {
            visibilityState: 'hidden',
            addEventListener: (event: string, listener: () => void) => {
                const set = handlers.get(event) ?? new Set<() => void>();
                set.add(listener);
                handlers.set(event, set);
            },
            removeEventListener: (event: string, listener: () => void) => {
                handlers.get(event)?.delete(listener);
            },
            dispatchEvent: (_event: unknown) => {},
        };
        globalWithDocument.document = documentStub;

        try {
            const { sync } = await import('./sync');
            const pauseController = (sync as unknown as { pauseController: PauseController }).pauseController;

            expect(pauseController.isPaused()).toBe(false);
            expect(apiSocketDisconnect).not.toHaveBeenCalled();
            expect(handlers.has('visibilitychange')).toBe(false);
        } finally {
            globalWithDocument.document = originalDocument;
        }
    });

    it('pauses on web visibility hidden and resumes on visible', async () => {
        const globalWithDocument = globalThis as unknown as { document?: unknown };
        const originalDocument = globalWithDocument.document;
        const handlers = new Map<string, Set<() => void>>();
        const documentStub = {
            visibilityState: 'visible',
            addEventListener: (event: string, listener: () => void) => {
                const set = handlers.get(event) ?? new Set<() => void>();
                set.add(listener);
                handlers.set(event, set);
            },
            removeEventListener: (event: string, listener: () => void) => {
                handlers.get(event)?.delete(listener);
            },
            dispatchEvent: (_event: unknown) => {},
        };
        globalWithDocument.document = documentStub;

        try {
            const { sync } = await import('./sync');
            const scope = resolveTestSettingsScope();

            const pauseController = (sync as unknown as { pauseController: PauseController }).pauseController;
            expect(pauseController.isPaused()).toBe(false);
            expect(apiSocketDisconnect).toHaveBeenCalledTimes(0);

            (sync as any).pendingSettingsScope = scope;
            (sync as any).sessionMaterializedMaxSeqById = { s1: 7 };
            (sync as any).sessionMaterializedMaxSeqDirty = true;

            documentStub.visibilityState = 'hidden';
            for (const handler of handlers.get('visibilitychange') ?? []) {
                handler();
            }
            expect(apiSocketDisconnect).toHaveBeenCalledTimes(1);
            expect(pauseController.isPaused()).toBe(true);
            expect(loadSessionMaterializedMaxSeqById(scope)).toEqual({ s1: 7 });

            documentStub.visibilityState = 'visible';
            for (const handler of handlers.get('visibilitychange') ?? []) {
                handler();
            }
            expect(apiSocketConnect).toHaveBeenCalledTimes(1);
            expect(invalidateAllServerReachabilitySupervisorsMock).toHaveBeenCalledTimes(1);
            expect(pauseController.isPaused()).toBe(false);
        } finally {
            globalWithDocument.document = originalDocument;
        }
    });

    it('defers routine hidden teardown only until every in-flight user request lease is released', async () => {
        const globalWithDocument = globalThis as unknown as { document?: unknown };
        const originalDocument = globalWithDocument.document;
        const handlers = new Map<string, Set<() => void>>();
        const documentStub = {
            visibilityState: 'visible',
            addEventListener: (event: string, listener: () => void) => {
                const set = handlers.get(event) ?? new Set<() => void>();
                set.add(listener);
                handlers.set(event, set);
            },
            removeEventListener: (event: string, listener: () => void) => {
                handlers.get(event)?.delete(listener);
            },
            dispatchEvent: (_event: unknown) => {},
        };
        globalWithDocument.document = documentStub;

        try {
            const { sync } = await import('./sync');
            const { isServerReachabilityNetworkAllowed } = await import('./runtime/connectivity/serverReachabilitySupervisorPool');
            const pauseController = (sync as unknown as { pauseController: PauseController }).pauseController;
            const releaseFirst = sync.acquireUserRequestLease();
            const releaseSecond = sync.acquireUserRequestLease();

            documentStub.visibilityState = 'hidden';
            for (const handler of handlers.get('visibilitychange') ?? []) handler();

            expect(apiSocketDisconnect).not.toHaveBeenCalled();
            expect(isServerReachabilityNetworkAllowed()).toBe(true);
            expect(pauseController.isPaused()).toBe(false);

            releaseFirst();
            expect(apiSocketDisconnect).not.toHaveBeenCalled();

            releaseSecond();
            expect(apiSocketDisconnect).toHaveBeenCalledTimes(1);
            expect(isServerReachabilityNetworkAllowed()).toBe(false);
            expect(pauseController.isPaused()).toBe(true);
        } finally {
            globalWithDocument.document = originalDocument;
        }
    });

    it.each(['pagehide', 'freeze'] as const)('keeps %s as a hard boundary while a user request lease exists', async (eventName) => {
        const fixtures = installWebBackgroundFixtures({ permission: 'granted' });
        const { sync } = await import('./sync');
        const { isServerReachabilityNetworkAllowed } = await import('./runtime/connectivity/serverReachabilitySupervisorPool');
        const release = sync.acquireUserRequestLease();

        fixtures.emitVisibility('hidden');
        if (eventName === 'pagehide') {
            fixtures.emitWindowEvent('pagehide');
        } else {
            fixtures.emitDocumentEvent('freeze');
        }

        expect(apiSocketDisconnect).toHaveBeenCalledTimes(1);
        expect(isServerReachabilityNetworkAllowed()).toBe(false);
        release();
        expect(apiSocketDisconnect).toHaveBeenCalledTimes(1);
    });

    it('resumes once on document resume and BFCache pageshow even when visibility did not change', async () => {
        const fixtures = installWebBackgroundFixtures();
        await import('./sync');

        fixtures.emitWindowEvent('pagehide');
        fixtures.emitDocumentEvent('freeze');
        fixtures.emitDocumentEvent('resume');
        fixtures.emitWindowEvent('pageshow', { persisted: true });

        expect(apiSocketDisconnect).toHaveBeenCalledTimes(1);
        expect(apiSocketConnect).toHaveBeenCalledTimes(1);
        expect(invalidateAllServerReachabilitySupervisorsMock).toHaveBeenCalledTimes(1);
    });

    it('resumes on web startup when the browser reports the page was discarded', async () => {
        const globalWithDocument = globalThis as unknown as { document?: unknown };
        const originalDocument = globalWithDocument.document;
        const documentStub = {
            visibilityState: 'visible',
            wasDiscarded: true,
            addEventListener: () => {},
            removeEventListener: () => {},
            dispatchEvent: (_event: unknown) => {},
        };
        globalWithDocument.document = documentStub;

        try {
            await import('./sync');

            expect(apiSocketConnect).toHaveBeenCalledTimes(1);
        } finally {
            globalWithDocument.document = originalDocument;
        }
    });

    it('resumes once when the web lifecycle heartbeat detects a forward clock jump', async () => {
        vi.useFakeTimers();
        vi.setSystemTime(1_000);
        const globalWithDocument = globalThis as unknown as { document?: unknown };
        const originalDocument = globalWithDocument.document;
        const documentStub = {
            visibilityState: 'visible',
            addEventListener: () => {},
            removeEventListener: () => {},
            dispatchEvent: (_event: unknown) => {},
        };
        globalWithDocument.document = documentStub;

        try {
            await import('./sync');
            apiSocketConnect.mockClear();
            invalidateAllServerReachabilitySupervisorsMock.mockClear();

            vi.setSystemTime(91_000);
            await vi.advanceTimersByTimeAsync(30_000);

            expect(apiSocketConnect).toHaveBeenCalledTimes(1);
            expect(invalidateAllServerReachabilitySupervisorsMock).toHaveBeenCalledTimes(1);
        } finally {
            globalWithDocument.document = originalDocument;
            vi.useRealTimers();
        }
    });

    it('does not enter a resume loop when the web lifecycle heartbeat sees a backwards clock jump', async () => {
        vi.useFakeTimers();
        vi.setSystemTime(100_000);
        const globalWithDocument = globalThis as unknown as { document?: unknown };
        const originalDocument = globalWithDocument.document;
        const documentStub = {
            visibilityState: 'visible',
            addEventListener: () => {},
            removeEventListener: () => {},
            dispatchEvent: (_event: unknown) => {},
        };
        globalWithDocument.document = documentStub;

        try {
            await import('./sync');
            apiSocketConnect.mockClear();

            vi.setSystemTime(1_000);
            await vi.advanceTimersByTimeAsync(30_000);
            await vi.advanceTimersByTimeAsync(30_000);

            expect(apiSocketConnect).toHaveBeenCalledTimes(0);
        } finally {
            globalWithDocument.document = originalDocument;
            vi.useRealTimers();
        }
    });

    function installWebBackgroundFixtures(params: Readonly<{
        initialVisibility?: 'visible' | 'hidden';
        permission?: NotificationPermission;
        userAgent?: string;
        permissionStatus?: EventTarget;
    }> = {}) {
        if (params.permission) {
            installBrowserNotificationApiStub(params.permission);
        }
        vi.stubGlobal('navigator', {
            userAgent: params.userAgent ?? 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/128.0.0.0 Safari/537.36',
            maxTouchPoints: 0,
            ...(params.permissionStatus
                ? {
                    permissions: {
                        query: vi.fn(async () => params.permissionStatus),
                    },
                }
                : {}),
        });

        const doc = Object.assign(new EventTarget(), { visibilityState: params.initialVisibility ?? 'visible' });
        const window = Object.assign(new EventTarget(), { localStorage: globalThis.localStorage });
        vi.stubGlobal('document', doc);
        vi.stubGlobal('window', window);
        vi.stubGlobal('addEventListener', window.addEventListener.bind(window));
        vi.stubGlobal('removeEventListener', window.removeEventListener.bind(window));

        return {
            emitVisibility: (state: 'visible' | 'hidden') => {
                doc.visibilityState = state;
                // React Native Web derives AppState from the same document visibility transition.
                for (const handle of appStateHandlers) handle(state === 'visible' ? 'active' : 'background');
                doc.dispatchEvent(new Event('visibilitychange'));
            },
            emitDocumentEvent: (type: 'freeze' | 'resume') => doc.dispatchEvent(new Event(type)),
            emitWindowEvent: (type: 'pagehide' | 'pageshow' | 'storage', fields?: { persisted?: boolean; key?: string }) => {
                const event = Object.assign(new Event(type), fields);
                if (type === 'storage') Object.assign(event, { storageArea: window.localStorage });
                window.dispatchEvent(event);
            },
        };
    }

    it('keeps desktop web sync connected on hide with browser notifications granted and flushes checkpoints', async () => {
        const fixtures = installWebBackgroundFixtures({ permission: 'granted' });
        const { storage } = await import('./domains/state/storage');
        storage.getState().applyLocalSettings({ localNotificationsEnabled: true });
        const { sync } = await import('./sync');
        const { isServerReachabilityNetworkAllowed } = await import('./runtime/connectivity/serverReachabilitySupervisorPool');
        const scope = resolveTestSettingsScope();

        (sync as any).pendingSettingsScope = scope;
        (sync as any).sessionMaterializedMaxSeqById = { s1: 9 };
        (sync as any).sessionMaterializedMaxSeqDirty = true;

        fixtures.emitVisibility('hidden');

        expect(apiSocketDisconnect).not.toHaveBeenCalled();
        expect(stopServerReachabilitySupervisorsMock).not.toHaveBeenCalled();
        expect(isServerReachabilityNetworkAllowed()).toBe(true);
        expect(loadSessionMaterializedMaxSeqById(scope)).toEqual({ s1: 9 });
    });

    it('keeps granted desktop web sync connected on hidden startup and reconnects only when a frozen document resumes', async () => {
        appStateCurrentState.value = 'background';
        const fixtures = installWebBackgroundFixtures({ initialVisibility: 'hidden', permission: 'granted' });
        const { storage } = await import('./domains/state/storage');
        storage.getState().applyLocalSettings({ localNotificationsEnabled: true });
        await import('./sync');
        const { isServerReachabilityNetworkAllowed } = await import('./runtime/connectivity/serverReachabilitySupervisorPool');

        expect(apiSocketDisconnect).not.toHaveBeenCalled();
        expect(isServerReachabilityNetworkAllowed()).toBe(true);

        fixtures.emitDocumentEvent('freeze');
        expect(apiSocketDisconnect).toHaveBeenCalledTimes(1);
        expect(isServerReachabilityNetworkAllowed()).toBe(false);

        storage.getState().applyLocalSettings({ localNotificationsEnabled: false });
        storage.getState().applyLocalSettings({ localNotificationsEnabled: true });
        expect(apiSocketConnect).not.toHaveBeenCalled();

        fixtures.emitDocumentEvent('resume');
        expect(apiSocketConnect).toHaveBeenCalledTimes(1);
        expect(isServerReachabilityNetworkAllowed()).toBe(true);
    });

    it('keeps mobile web request leases effective through the real visibility transition', async () => {
        const fixtures = installWebBackgroundFixtures({
            userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1',
        });
        const { sync } = await import('./sync');
        const release = sync.acquireUserRequestLease();

        fixtures.emitVisibility('hidden');

        expect(apiSocketDisconnect).not.toHaveBeenCalled();
        release();
        expect(apiSocketDisconnect).toHaveBeenCalledTimes(1);
    });

    it('pauses desktop web on visibility hidden when local notifications are disabled even if browser permission is granted', async () => {
        const fixtures = installWebBackgroundFixtures({ initialVisibility: 'visible', permission: 'granted' });
        const { storage } = await import('./domains/state/storage');
        storage.getState().applyLocalSettings({ localNotificationsEnabled: false });
        const { sync } = await import('./sync');
        const pauseController = (sync as unknown as { pauseController: PauseController }).pauseController;

        fixtures.emitVisibility('hidden');

        expect(pauseController.isPaused()).toBe(true);
        expect(apiSocketDisconnect).toHaveBeenCalledTimes(1);
    });

    it('pauses mobile web on visibility hidden even when browser notifications are enabled and granted', async () => {
        const fixtures = installWebBackgroundFixtures({
            initialVisibility: 'visible',
            permission: 'granted',
            userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1',
        });
        const { storage } = await import('./domains/state/storage');
        storage.getState().applyLocalSettings({ localNotificationsEnabled: true });
        const { sync } = await import('./sync');
        const pauseController = (sync as unknown as { pauseController: PauseController }).pauseController;

        fixtures.emitVisibility('hidden');

        expect(pauseController.isPaused()).toBe(true);
        expect(apiSocketDisconnect).toHaveBeenCalledTimes(1);
    });

    it('rechecks a deferred disconnect if notification permission returns before the lease ends', async () => {
        const permissionStatus = new EventTarget();
        const fixtures = installWebBackgroundFixtures({ permission: 'granted', permissionStatus });
        const { storage } = await import('./domains/state/storage');
        storage.getState().applyLocalSettings({ localNotificationsEnabled: true });
        const { sync } = await import('./sync');
        const { isServerReachabilityNetworkAllowed } = await import('./runtime/connectivity/serverReachabilitySupervisorPool');
        const changePermission = (permission: NotificationPermission) => {
            installBrowserNotificationApiStub(permission);
            permissionStatus.dispatchEvent(new Event('change'));
        };
        await Promise.resolve();

        const release = sync.acquireUserRequestLease();
        fixtures.emitVisibility('hidden');
        changePermission('denied');
        expect(apiSocketDisconnect).not.toHaveBeenCalled();

        changePermission('granted');
        release();
        expect(apiSocketDisconnect).not.toHaveBeenCalled();
        expect(isServerReachabilityNetworkAllowed()).toBe(true);

        changePermission('denied');
        expect(apiSocketDisconnect).toHaveBeenCalledTimes(1);
        expect(isServerReachabilityNetworkAllowed()).toBe(false);

        changePermission('granted');
        expect(apiSocketConnect).toHaveBeenCalledTimes(1);
        expect(isServerReachabilityNetworkAllowed()).toBe(true);
    });

    it('applies local notification changes while hidden immediately without waiting for a browser event', async () => {
        const fixtures = installWebBackgroundFixtures({ permission: 'granted' });
        const { storage } = await import('./domains/state/storage');
        storage.getState().applyLocalSettings({ localNotificationsEnabled: true });
        await import('./sync');
        const { isServerReachabilityNetworkAllowed } = await import('./runtime/connectivity/serverReachabilitySupervisorPool');

        fixtures.emitVisibility('hidden');
        storage.getState().applyLocalSettings({ localNotificationsEnabled: false });
        expect(apiSocketDisconnect).toHaveBeenCalledTimes(1);
        expect(isServerReachabilityNetworkAllowed()).toBe(false);

        storage.getState().applyLocalSettings({ localNotificationsEnabled: true });
        expect(apiSocketConnect).toHaveBeenCalledTimes(1);
        expect(isServerReachabilityNetworkAllowed()).toBe(true);
    });

    it('disconnects an already-hidden desktop web tab on lifecycle heartbeat when permission observation is unavailable', async () => {
        vi.useFakeTimers();
        const fixtures = installWebBackgroundFixtures({ initialVisibility: 'visible', permission: 'granted' });
        try {
            const { storage } = await import('./domains/state/storage');
            storage.getState().applyLocalSettings({ localNotificationsEnabled: true });
            const { sync } = await import('./sync');
            const pauseController = (sync as unknown as { pauseController: PauseController }).pauseController;

            fixtures.emitVisibility('hidden');
            expect(pauseController.isPaused()).toBe(false);
            expect(apiSocketDisconnect).not.toHaveBeenCalled();

            installBrowserNotificationApiStub('denied');
            await vi.advanceTimersByTimeAsync(30_000);

            expect(pauseController.isPaused()).toBe(true);
            expect(apiSocketDisconnect).toHaveBeenCalledTimes(1);
        } finally {
            vi.useRealTimers();
        }
    });

    it('disconnects an already-hidden desktop web tab when another tab disables localNotificationsEnabled via storage event', async () => {
        const fixtures = installWebBackgroundFixtures({ initialVisibility: 'visible', permission: 'granted' });
        const { storage } = await import('./domains/state/storage');
        const { saveLocalSettings } = await import('./domains/state/persistence');
        const { localSettingsDefaults } = await import('./domains/settings/localSettings');
        storage.getState().applyLocalSettings({ localNotificationsEnabled: true });
        const { sync } = await import('./sync');
        const pauseController = (sync as unknown as { pauseController: PauseController }).pauseController;

        fixtures.emitVisibility('hidden');
        expect(pauseController.isPaused()).toBe(false);
        expect(apiSocketDisconnect).not.toHaveBeenCalled();

        saveLocalSettings({ ...localSettingsDefaults, localNotificationsEnabled: false });
        fixtures.emitWindowEvent('storage', { key: 'mmkv.default\\unrelated-setting' });
        expect(pauseController.isPaused()).toBe(false);
        expect(storage.getState().localSettings.localNotificationsEnabled).toBe(true);

        fixtures.emitWindowEvent('storage', { key: 'mmkv.default\\local-settings' });
        expect(storage.getState().localSettings.localNotificationsEnabled).toBe(false);
        expect(pauseController.isPaused()).toBe(true);
        expect(apiSocketDisconnect).toHaveBeenCalledTimes(1);
    });

    it('preserves a persisted cross-tab notification disable when a stale tab edits another preference', async () => {
        const fixtures = installWebBackgroundFixtures({ initialVisibility: 'visible', permission: 'granted' });
        const { storage } = await import('./domains/state/storage');
        const { loadLocalSettings, saveLocalSettings } = await import('./domains/state/persistence');
        storage.getState().applyLocalSettings({ localNotificationsEnabled: true, activityBadgeShowUnread: true });
        const { sync } = await import('./sync');
        const pauseController = (sync as unknown as { pauseController: PauseController }).pauseController;
        fixtures.emitVisibility('hidden');
        expect(pauseController.isPaused()).toBe(false);

        // The other tab has persisted Off and this runtime has yet to receive its storage event.
        saveLocalSettings({ ...loadLocalSettings(), localNotificationsEnabled: false });
        expect(storage.getState().localSettings.localNotificationsEnabled).toBe(true);

        storage.getState().applyLocalSettings({ activityBadgeShowUnread: false });

        expect(loadLocalSettings()).toMatchObject({ localNotificationsEnabled: false, activityBadgeShowUnread: false });
        expect(storage.getState().localSettings.localNotificationsEnabled).toBe(false);
        expect(pauseController.isPaused()).toBe(true);
    });

    it('preserves a peer notification opt-out committed during an unrelated preference write', async () => {
        const fixtures = installWebBackgroundFixtures();
        const locks = new Map<string, Promise<unknown>>();
        Object.assign(navigator, {
            locks: {
                request<T>(name: string, callback: () => T): Promise<T> {
                    const held = (locks.get(name) ?? Promise.resolve()).then(callback);
                    locks.set(name, held.catch(() => undefined));
                    return held;
                },
            },
        });
        const { storage } = await import('./domains/state/storage');
        const { getPersistenceStorage, loadLocalSettings, saveLocalSettings } = await import('./domains/state/persistence');
        await storage.getState().applyLocalSettings({ localNotificationsEnabled: true, activityBadgeShowUnread: true });

        const accountStorage = getPersistenceStorage();
        const write = accountStorage.set.bind(accountStorage);
        let peerSave: Promise<void> | void = undefined;
        let peerStarted = false;
        const interleave = vi.spyOn(accountStorage, 'set').mockImplementation((key, value) => {
            if (key === 'local-settings' && !peerStarted) {
                peerStarted = true;
                peerSave = saveLocalSettings({ localNotificationsEnabled: false });
            }
            write(key, value);
        });
        try {
            await storage.getState().applyLocalSettings({ activityBadgeShowUnread: false });
            await peerSave;
        } finally {
            interleave.mockRestore();
        }

        expect(peerStarted).toBe(true);
        expect(loadLocalSettings()).toMatchObject({ localNotificationsEnabled: false, activityBadgeShowUnread: false });
        fixtures.emitWindowEvent('storage', { key: 'mmkv.default\\local-settings' });
        expect(storage.getState().localSettings.localNotificationsEnabled).toBe(false);
    });

    it('updates device notification preview privacy in an already-hidden tab', async () => {
        const fixtures = installWebBackgroundFixtures({ initialVisibility: 'visible', permission: 'granted' });
        const { storage } = await import('./domains/state/storage');
        const { loadLocalSettings, saveLocalSettings } = await import('./domains/state/persistence');
        storage.getState().applyLocalSettings({
            localNotificationsEnabled: true,
            localNotificationsShowReadyMessageText: true,
            localNotificationsShowRequestMessageText: true,
        });
        const { sync } = await import('./sync');
        const pauseController = (sync as unknown as { pauseController: PauseController }).pauseController;
        fixtures.emitVisibility('hidden');

        saveLocalSettings({
            ...loadLocalSettings(),
            localNotificationsShowReadyMessageText: false,
            localNotificationsShowRequestMessageText: false,
        });
        fixtures.emitWindowEvent('storage', { key: 'mmkv.default\\local-settings' });

        expect(storage.getState().localSettings).toMatchObject({
            localNotificationsEnabled: true,
            localNotificationsShowReadyMessageText: false,
            localNotificationsShowRequestMessageText: false,
        });
        expect(pauseController.isPaused()).toBe(false);
    });
});
