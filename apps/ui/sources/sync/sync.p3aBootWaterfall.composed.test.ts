import { beforeEach, describe, expect, it, vi } from 'vitest';
import 'fake-indexeddb/auto';

import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import { createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createPlainProjectAccountRowListFixture } from '@/dev/testkit/fixtures/projectAccountRows';
import { installSessionOpsNetworkBoundary } from '@/dev/testkit/harness/sessionOpsNetworkBoundary';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { InitialChangesCursor } from './runtime/orchestration/initialChangesCursor';

const protectedHomeOrigin = 'https://p3a-protected-home.example.test';
const protectedLoopbackOrigin = 'http://127.0.0.1:49151';
const loopbackAdmission = 'test-loopback-admission';

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock();
});

// Only substitute the OS certificate store and native listener. The connection
// manager and endpoint supervisor acquire and publish the real scoped endpoint.
vi.mock('./runtime/homeClientCertificates/native', () => ({
    homeClientCertificateNative: {
        async prepareBinding(origin: string) {
            return origin === protectedHomeOrigin ? { status: 'ready', bindingId: 'approved' } : { status: 'unbound' };
        },
        async startEndpoint() { return { handle: 'protected-home-listener', port: 49_151, capability: loopbackAdmission }; },
        async stopEndpoint() {},
        async isEndpointListening() { return true; },
    },
}));

const initialNetwork = await installSessionOpsNetworkBoundary();
await loadSyncSingletonForTests();
await initialNetwork.dispose();

const legacySecret = Buffer.alloc(32, 7).toString('base64url');
const makeCredentials = (token: string) => ({ token, secret: legacySecret, custody: 'historical' as const });

describe('P3a (cursor-only): parallel /v2/cursor prefetch, strict cursor <= snapshot ordering, and owner-bound cancellation', () => {
    beforeEach(() => vi.resetModules());

    it('sends the first cold Account cursor read through the admitted certificate endpoint', async () => {
        const network = await installSessionOpsNetworkBoundary();
        const home = await network.addHome(protectedHomeOrigin, 'p3a-protected-account');
        const currentnessGate = createDeferred<void>();
        let firstCursor: { origin: string; admission: string | null; authenticated: boolean } | undefined;
        network.setHttpResponder(async (input, init) => {
            const url = new URL(String(input));
            const headers = new Headers(init?.headers);
            if (url.pathname === '/v2/cursor') {
                const admission = headers.get('x-happier-home-client-certificate-admission');
                const authenticated = headers.get('authorization') === `Bearer ${home.token}`;
                firstCursor ??= { origin: url.origin, admission, authenticated };
                if (url.origin !== protectedLoopbackOrigin || admission !== loopbackAdmission || !authenticated) {
                    return new Response(null, { status: 400 });
                }
                return Response.json({ cursor: 42, changesFloor: 0 });
            }
            if (url.pathname === '/v1/account/encryption/currentness') {
                await currentnessGate.promise;
                return Response.json(createPlainAccountEncryptionCurrentnessFixture());
            }
            if (url.pathname === '/v1/features' || url.pathname === '/v1/features/authenticated') {
                return Response.json(createRootLayoutFeaturesResponse());
            }
            if (url.origin !== protectedLoopbackOrigin) return null;
            if (url.pathname === '/health' || url.pathname === '/v1/auth/ping') return Response.json({ ok: true });
            return new Response(null, { status: 404 });
        });

        await loadSyncSingletonForTests();
        const { setActiveServer } = await import('./domains/server/serverRuntime');
        const { disconnectActiveServerConnection, restoreConnectionToActiveServer } = await import('./runtime/orchestration/connectionManager');
        let restore: Promise<void> | undefined;
        try {
            await setActiveServer({ serverId: home.id });
            restore = restoreConnectionToActiveServer({ token: home.token });
            await vi.waitFor(() => expect(firstCursor).toBeDefined(), { timeout: 5_000 });
            expect(firstCursor).toEqual({ origin: protectedLoopbackOrigin, admission: loopbackAdmission, authenticated: true });
        } finally {
            currentnessGate.resolve();
            await restore?.catch(() => undefined);
            await disconnectActiveServerConnection();
            await network.dispose();
        }
    }, 60_000);

    it('overlaps /v2/cursor with /v1/account/encryption/currentness while keeping profile/settings/sessions/machines strictly after /v2/cursor', async () => {
        const network = await installSessionOpsNetworkBoundary();
        const home = await network.addHome('https://p3a-boot-waterfall.example.test', 'p3a-boot-account');
        const currentnessGate = createDeferred<void>();
        const cursorStarted = createDeferred<void>();
        const cursorGate = createDeferred<void>();
        const sessionsStarted = createDeferred<void>();
        const { profileDefaults } = await import('./domains/profiles/profile');

        let currentnessResolved = false;
        let cursorStartedBeforeCurrentnessResolved = false;
        let cursorResolved = false;
        let settingsStartedBeforeCursor = false;
        let profileStartedBeforeCursor = false;
        let sessionsStartedBeforeCursor = false;
        let machinesStartedBeforeCursor = false;

        network.setHttpResponder(async (input) => {
            const path = new URL(String(input)).pathname;
            if (path === '/v1/auth/ping') return Response.json({ ok: true });
            if (path === '/v1/account/encryption/currentness') {
                await currentnessGate.promise;
                currentnessResolved = true;
                return Response.json(createPlainAccountEncryptionCurrentnessFixture());
            }
            if (path === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 1 });
            if (path === '/v1/features' || path === '/v1/features/authenticated') return Response.json(createRootLayoutFeaturesResponse());
            if (path === '/v2/cursor') {
                if (!currentnessResolved) cursorStartedBeforeCurrentnessResolved = true;
                cursorStarted.resolve();
                await cursorGate.promise;
                cursorResolved = true;
                return Response.json({ cursor: 42, changesFloor: 0 });
            }
            if (path === '/v2/changes') return Response.json({ changes: [], nextCursor: 42 });
            if (path === '/v2/account/settings') {
                if (!cursorResolved) settingsStartedBeforeCursor = true;
                return Response.json({ content: { t: 'plain', v: {} }, version: 1 });
            }
            if (path === '/v1/account/profile') {
                if (!cursorResolved) profileStartedBeforeCursor = true;
                return Response.json({ ...profileDefaults, id: home.accountId });
            }
            if (path === '/v1/account/authoring-memory') return Response.json({ rows: [] });
            if (path === '/v1/account/project-rows/list') return Response.json(createPlainProjectAccountRowListFixture());
            if (path === '/v2/sessions' || path === '/v2/sessions/active') {
                if (!cursorResolved) sessionsStartedBeforeCursor = true;
                if (path === '/v2/sessions') sessionsStarted.resolve();
                return Response.json({ sessions: [], nextCursor: null, hasNext: false });
            }
            if (path === '/v1/machines') {
                if (!cursorResolved) machinesStartedBeforeCursor = true;
                return Response.json([]);
            }
            if (path === '/v1/artifacts') return Response.json([]);
            if (path === '/v1/kv') return Response.json({ items: [] });
            if (path === '/v1/feed') return Response.json({ items: [], hasMore: false });
            return null;
        });

        await loadSyncSingletonForTests();
        const { TokenStorage } = await import('@/auth/storage/tokenStorage');
        const { getActiveServerSnapshot, upsertAndActivateServer } = await import('./domains/server/serverRuntime');
        const { restoreConnectionToActiveServer, disconnectActiveServerConnection } = await import('./runtime/orchestration/connectionManager');
        const { storage } = await import('./domains/state/storage');
        const { sync, syncSwitchServer } = await import('./sync');
        await syncSwitchServer(null);

        try {
            await upsertAndActivateServer({ serverUrl: home.serverUrl });
            const credentials = makeCredentials(home.token);
            await TokenStorage.setCredentialsForServerUrl(home.serverUrl, { serverId: getActiveServerSnapshot().serverId }, credentials);
            const restorePromise = restoreConnectionToActiveServer(credentials);

            // /v2/cursor MUST start concurrently with /v1/account/encryption/currentness (before currentness resolves).
            await Promise.race([
                cursorStarted.promise,
                new Promise<never>((_, reject) => setTimeout(() => reject(new Error('/v2/cursor did not start in parallel with /v1/account/encryption/currentness')), 3_000)),
            ]);
            expect(cursorStartedBeforeCurrentnessResolved).toBe(true);

            // Release currentness while holding /v2/cursor: restore finishes, but ALL Account/entity snapshots
            // MUST wait for /v2/cursor to resolve so `cursor <= snapshot` holds strictly for every entity.
            currentnessGate.resolve();
            await restorePromise;
            await new Promise((resolve) => setTimeout(resolve, 50));

            expect(storage.getState().isDataReady).toBe(false);
            expect(settingsStartedBeforeCursor).toBe(false);
            expect(profileStartedBeforeCursor).toBe(false);
            expect(sessionsStartedBeforeCursor).toBe(false);
            expect(machinesStartedBeforeCursor).toBe(false);

            // Release /v2/cursor -> cursor installs, settings + profile + sessions proceed with ZERO duplicate /v2/cursor.
            cursorGate.resolve();
            await vi.waitFor(() => expect(storage.getState().isDataReady).toBe(true), { timeout: 5_000 });
            await sessionsStarted.promise;

            expect(storage.getState().profile.id).toBe(home.accountId);
            expect(Reflect.get(sync, 'changesCursor')).toBe('42');
            expect(settingsStartedBeforeCursor).toBe(false);
            expect(profileStartedBeforeCursor).toBe(false);
            expect(sessionsStartedBeforeCursor).toBe(false);
            expect(machinesStartedBeforeCursor).toBe(false);

            const paths = network.httpRequests.map(({ url }) => new URL(url).pathname);
            expect(paths.filter((path) => path === '/v2/cursor')).toHaveLength(1);
        } finally {
            currentnessGate.resolve();
            cursorGate.resolve();
            await disconnectActiveServerConnection();
            await network.dispose();
            vi.restoreAllMocks();
        }
    }, 60_000);

    it('P03 independent replay preserves an Account change immediately before the initial cursor sample', async () => {
        const network = await installSessionOpsNetworkBoundary();
        const home = await network.addHome('https://p3a-boot-waterfall.example.test', 'p3a-boot-account');
        const cursorStarted = createDeferred<void>();
        const cursorGate = createDeferred<void>();
        const accountReadsStarted = createDeferred<void>();
        let committed = false;
        const output: string[] = [];
        const sessionsStarted = createDeferred<void>();
        const { profileDefaults } = await import('./domains/profiles/profile');

        let cursorResolved = false;
        let settingsCompletedBeforeCursor = false;
        let profileCompletedBeforeCursor = false;
        let sessionsStartedBeforeCursor = false;
        let machinesStartedBeforeCursor = false;

        network.setHttpResponder(async (input) => {
            const url = new URL(String(input));
            const path = url.pathname;
            if (['/v1/auth/ping', '/v1/account/encryption/currentness', '/v1/features/authenticated', '/v2/account/settings', '/v1/account/profile', '/v2/cursor', '/v2/changes'].includes(path)) output.push(path);
            if (path === '/v1/auth/ping') return Response.json({ ok: true });
            if (path === '/v1/account/encryption/currentness') return Response.json(createPlainAccountEncryptionCurrentnessFixture());
            if (path === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 1 });
            if (path === '/v1/features' || path === '/v1/features/authenticated') return Response.json(createRootLayoutFeaturesResponse());
            if (path === '/v2/cursor') {
                cursorStarted.resolve();
                await cursorGate.promise;
                cursorResolved = true;
                return Response.json({ cursor: committed ? 43 : 42, changesFloor: 0 });
            }
            if (path === '/v2/changes') return Response.json({ changes: [], nextCursor: Number(url.searchParams.get('after') ?? 0) });
            if (path === '/v2/account/settings') {
                if (!cursorResolved) settingsCompletedBeforeCursor = true;
                if (settingsCompletedBeforeCursor && profileCompletedBeforeCursor) accountReadsStarted.resolve();
                return Response.json({ content: { t: 'plain', v: {} }, version: committed ? 2 : 1 });
            }
            if (path === '/v1/account/profile') {
                if (!cursorResolved) profileCompletedBeforeCursor = true;
                if (settingsCompletedBeforeCursor && profileCompletedBeforeCursor) accountReadsStarted.resolve();
                return Response.json({ ...profileDefaults, id: home.accountId, username: committed ? 'after-commit' : 'before-commit' });
            }
            if (path === '/v1/account/authoring-memory') return Response.json({ rows: [] });
            if (path === '/v1/account/project-rows/list') return Response.json(createPlainProjectAccountRowListFixture());
            if (path === '/v2/sessions' || path === '/v2/sessions/active') {
                if (!cursorResolved) sessionsStartedBeforeCursor = true;
                if (path === '/v2/sessions') sessionsStarted.resolve();
                return Response.json({ sessions: [], nextCursor: null, hasNext: false });
            }
            if (path === '/v1/machines') {
                if (!cursorResolved) machinesStartedBeforeCursor = true;
                return Response.json([]);
            }
            if (path === '/v1/artifacts') return Response.json([]);
            if (path === '/v1/kv') return Response.json({ items: [] });
            if (path === '/v1/feed') return Response.json({ items: [], hasMore: false });
            return null;
        });

        await loadSyncSingletonForTests();
        const { upsertAndActivateServer } = await import('./domains/server/serverRuntime');
        const { restoreConnectionToActiveServer, disconnectActiveServerConnection } = await import('./runtime/orchestration/connectionManager');
        const { storage } = await import('./domains/state/storage');
        const { sync, syncSwitchServer } = await import('./sync');
        await syncSwitchServer(null);

        try {
            await upsertAndActivateServer({ serverUrl: home.serverUrl });
            const credentials = makeCredentials(home.token);
            const { TokenStorage } = await import('@/auth/storage/tokenStorage');
            const { getActiveServerSnapshot } = await import('./domains/server/serverRuntime');
            await TokenStorage.setCredentialsForServerUrl(home.serverUrl, { serverId: getActiveServerSnapshot().serverId }, credentials);
            await restoreConnectionToActiveServer(credentials);

            await cursorStarted.promise;
            const budget = setTimeout(() => accountReadsStarted.resolve(), 1_500);
            await accountReadsStarted.promise;
            clearTimeout(budget);
            committed = true;
            cursorGate.resolve();
            await sessionsStarted.promise;
            await vi.waitFor(() => expect(storage.getState().isDataReady).toBe(true), { timeout: 5_000 });
            const cursor = Reflect.get(sync, 'changesCursor');
            const username = storage.getState().profile.username;
            console.log('P03_BOOT', JSON.stringify({
                arm: process.env.P03_ARM, cursor, username, output,
                settingsCompletedBeforeCursor, profileCompletedBeforeCursor,
                sessionsStartedBeforeCursor, machinesStartedBeforeCursor,
            }));
            expect(cursor).toBe('43');
            expect(settingsCompletedBeforeCursor).toBe(false);
            expect(profileCompletedBeforeCursor).toBe(false);
            expect(sessionsStartedBeforeCursor).toBe(false);
            expect(machinesStartedBeforeCursor).toBe(false);
            expect(username).toBe('after-commit');
        } finally {
            cursorGate.resolve();
            await disconnectActiveServerConnection();
            await network.dispose();
            vi.restoreAllMocks();
        }
    }, 60_000);

    it('cancels stale in-flight prefetched /v2/cursor and profile/settings applications across an account/Home switch', async () => {
        const network = await installSessionOpsNetworkBoundary();
        const homeA = await network.addHome('https://p3a-switch-a.example.test', 'p3a-account-a');
        const homeB = await network.addHome('https://p3a-switch-b.example.test', 'p3a-account-b');
        const homeACursorStarted = createDeferred<void>();
        const homeAGate = createDeferred<void>();
        let homeACursorSignal: AbortSignal | null | undefined;
        const { profileDefaults } = await import('./domains/profiles/profile');

        network.setHttpResponder(async (input, init) => {
            const url = new URL(String(input));
            const isA = url.origin === homeA.serverUrl;
            const path = url.pathname;
            if (path === '/v1/auth/ping') return Response.json({ ok: true });
            if (path === '/v1/account/encryption/currentness') return Response.json(createPlainAccountEncryptionCurrentnessFixture());
            if (path === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 1 });
            if (path === '/v1/features' || path === '/v1/features/authenticated') return Response.json(createRootLayoutFeaturesResponse());
            if (path === '/v2/cursor') {
                if (isA) {
                    homeACursorSignal = init?.signal;
                    homeACursorStarted.resolve();
                    await homeAGate.promise;
                }
                return Response.json({ cursor: isA ? 999 : 7, changesFloor: 0 });
            }
            if (path === '/v2/changes') return Response.json({ changes: [], nextCursor: isA ? 999 : 7 });
            if (path === '/v2/account/settings') {
                if (isA) await homeAGate.promise;
                return Response.json({ content: { t: 'plain', v: {} }, version: 1 });
            }
            if (path === '/v1/account/profile') {
                if (isA) {
                    await homeAGate.promise;
                    return Response.json({ ...profileDefaults, id: homeA.accountId, username: 'stale-a' });
                }
                return Response.json({ ...profileDefaults, id: homeB.accountId, username: 'fresh-b' });
            }
            if (path === '/v1/account/authoring-memory') return Response.json({ rows: [] });
            if (path === '/v1/account/project-rows/list') return Response.json(createPlainProjectAccountRowListFixture());
            if (path === '/v2/sessions' || path === '/v2/sessions/active') return Response.json({ sessions: [], nextCursor: null, hasNext: false });
            if (path === '/v1/machines' || path === '/v1/artifacts') return Response.json([]);
            if (path === '/v1/kv') return Response.json({ items: [] });
            if (path === '/v1/feed') return Response.json({ items: [], hasMore: false });
            return null;
        });

        await loadSyncSingletonForTests();
        const { TokenStorage } = await import('@/auth/storage/tokenStorage');
        const { getActiveServerSnapshot, upsertAndActivateServer } = await import('./domains/server/serverRuntime');
        const {
            restoreConnectionToActiveServer,
            switchConnectionToActiveServer,
            disconnectActiveServerConnection,
        } = await import('./runtime/orchestration/connectionManager');
        const { storage } = await import('./domains/state/storage');
        const { sync, syncSwitchServer } = await import('./sync');
        await syncSwitchServer(null);

        try {
            await upsertAndActivateServer({ serverUrl: homeA.serverUrl });
            await TokenStorage.setCredentialsForServerUrl(homeA.serverUrl, { serverId: getActiveServerSnapshot().serverId }, makeCredentials(homeA.token));
            await restoreConnectionToActiveServer(makeCredentials(homeA.token));

            await homeACursorStarted.promise;

            // Switch to Home B while Home A's prefetched /v2/cursor is still in flight.
            await upsertAndActivateServer({ serverUrl: homeB.serverUrl });
            await TokenStorage.setCredentialsForServerUrl(homeB.serverUrl, { serverId: getActiveServerSnapshot().serverId }, makeCredentials(homeB.token));
            await switchConnectionToActiveServer();

            await vi.waitFor(() => expect(storage.getState().isDataReady).toBe(true), { timeout: 10_000 });
            expect(storage.getState().profile.id).toBe(homeB.accountId);
            expect(homeACursorSignal?.aborted).toBe(true);

            // Release Home A's stale in-flight responses — none may overwrite Home B's profile or cursor.
            homeAGate.resolve();
            await new Promise((resolve) => setTimeout(resolve, 50));
            expect(storage.getState().profile.id).toBe(homeB.accountId);
            expect(Reflect.get(sync, 'changesCursor')).toBe('7');
        } finally {
            homeAGate.resolve();
            await disconnectActiveServerConnection();
            await network.dispose();
            vi.restoreAllMocks();
        }
    }, 60_000);

    it('owner-bound cursor cancellation: failing attempt 1 does NOT retire attempt 2 active prefetch or force a duplicate /v2/cursor', async () => {
        const network = await installSessionOpsNetworkBoundary();
        const homeA = await network.addHome('https://p3a-owner-a.example.test', 'p3a-owner-account-a');
        const homeB = await network.addHome('https://p3a-owner-b.example.test', 'p3a-owner-account-b');
        const currentnessAStarted = createDeferred<void>();
        const currentnessAGate = createDeferred<void>();
        const cursorAStarted = createDeferred<void>();
        const cursorAGate = createDeferred<void>();
        const currentnessBStarted = createDeferred<void>();
        const currentnessBGate = createDeferred<void>();
        const cursorBStarted = createDeferred<void>();
        const cursorBGate = createDeferred<void>();
        let homeACursorSignal: AbortSignal | null | undefined;
        let homeBCursorSignal: AbortSignal | null | undefined;
        const { profileDefaults } = await import('./domains/profiles/profile');

        network.setHttpResponder(async (input, init) => {
            const url = new URL(String(input));
            const isA = url.origin === homeA.serverUrl;
            const path = url.pathname;
            if (path === '/v1/auth/ping') return Response.json({ ok: true });
            if (path === '/v1/account/encryption/currentness') {
                if (isA) {
                    currentnessAStarted.resolve();
                    await currentnessAGate.promise;
                    return Response.json(createPlainAccountEncryptionCurrentnessFixture());
                }
                currentnessBStarted.resolve();
                await currentnessBGate.promise;
                return Response.json(createPlainAccountEncryptionCurrentnessFixture());
            }
            if (path === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 1 });
            if (path === '/v1/features' || path === '/v1/features/authenticated') return Response.json(createRootLayoutFeaturesResponse());
            if (path === '/v2/cursor') {
                if (isA) {
                    homeACursorSignal = init?.signal;
                    cursorAStarted.resolve();
                    await cursorAGate.promise;
                    return Response.json({ cursor: 999, changesFloor: 0 });
                }
                homeBCursorSignal = init?.signal;
                cursorBStarted.resolve();
                await cursorBGate.promise;
                return Response.json({ cursor: 77, changesFloor: 0 });
            }
            if (path === '/v2/changes') return Response.json({ changes: [], nextCursor: 77 });
            if (path === '/v2/account/settings') return Response.json({ content: { t: 'plain', v: {} }, version: 1 });
            if (path === '/v1/account/profile') {
                return Response.json({ ...profileDefaults, id: isA ? homeA.accountId : homeB.accountId, username: isA ? 'stale-a' : 'owner-b' });
            }
            if (path === '/v1/account/authoring-memory') return Response.json({ rows: [] });
            if (path === '/v1/account/project-rows/list') return Response.json(createPlainProjectAccountRowListFixture());
            if (path === '/v2/sessions' || path === '/v2/sessions/active') return Response.json({ sessions: [], nextCursor: null, hasNext: false });
            if (path === '/v1/machines' || path === '/v1/artifacts') return Response.json([]);
            if (path === '/v1/kv') return Response.json({ items: [] });
            if (path === '/v1/feed') return Response.json({ items: [], hasMore: false });
            return null;
        });

        await loadSyncSingletonForTests();
        const { TokenStorage } = await import('@/auth/storage/tokenStorage');
        const { getActiveServerSnapshot, upsertAndActivateServer } = await import('./domains/server/serverRuntime');
        const { disconnectActiveServerConnection } = await import('./runtime/orchestration/connectionManager');
        const { storage } = await import('./domains/state/storage');
        const { sync, syncRestore, syncSwitchServer } = await import('./sync');
        await syncSwitchServer(null);

        let attempt1: Promise<unknown> | undefined;
        let attempt2: Promise<unknown> | undefined;

        try {
            // Attempt 1 (Home A): starts /v2/cursor prefetch in parallel with /v1/account/encryption/currentness.
            await upsertAndActivateServer({ serverUrl: homeA.serverUrl });
            const targetA = getActiveServerSnapshot();
            const credsA = makeCredentials(homeA.token);
            await TokenStorage.setCredentialsForServerUrl(homeA.serverUrl, { serverId: targetA.serverId }, credsA);
            attempt1 = syncRestore(credsA, targetA);

            await Promise.all([
                Promise.race([
                    cursorAStarted.promise,
                    new Promise<never>((_, reject) => setTimeout(() => reject(new Error('Attempt 1 /v2/cursor prefetch did not start')), 3_000)),
                ]),
                currentnessAStarted.promise,
            ]);

            // Attempt 2 (Home B): supersedes Home A while Attempt 1 is still awaiting currentness.
            await upsertAndActivateServer({ serverUrl: homeB.serverUrl });
            const targetB = getActiveServerSnapshot();
            const credsB = makeCredentials(homeB.token);
            await TokenStorage.setCredentialsForServerUrl(homeB.serverUrl, { serverId: targetB.serverId }, credsB);
            attempt2 = syncSwitchServer(credsB, targetB);

            await Promise.all([
                Promise.race([
                    cursorBStarted.promise,
                    new Promise<never>((_, reject) => setTimeout(() => reject(new Error('Attempt 2 /v2/cursor prefetch did not start')), 3_000)),
                ]),
                currentnessBStarted.promise,
            ]);
            expect(homeACursorSignal?.aborted).toBe(true);
            expect(homeBCursorSignal?.aborted).toBe(false);

            // Fail Attempt 1 while Attempt 2's /v2/cursor prefetch is STILL active (before Attempt 2's bootstrapSync runs).
            // Attempt 1's catch block invokes its cancelCursorPrefetch() — it MUST retire ONLY Attempt 1's capture!
            currentnessAGate.resolve();
            await expect(attempt1).rejects.toThrow(/Active Home changed/);
            expect(homeBCursorSignal?.aborted).toBe(false);

            // Release Attempt 2's currentness and /v2/cursor -> bootstrapSync MUST coalesce onto Attempt 2's
            // still-intact prefetched capture (1 total /v2/cursor request for Home B, NOT 2).
            currentnessBGate.resolve();
            cursorBGate.resolve();
            await attempt2;
            await vi.waitFor(() => expect(storage.getState().isDataReady).toBe(true), { timeout: 10_000 });

            expect(storage.getState().profile.id).toBe(homeB.accountId);
            expect(Reflect.get(sync, 'changesCursor')).toBe('77');
            const homeBCursorRequests = network.httpRequests.filter(({ url }) => {
                const parsed = new URL(url);
                return parsed.origin === homeB.serverUrl && parsed.pathname === '/v2/cursor';
            });
            expect(homeBCursorRequests).toHaveLength(1);
        } finally {
            currentnessAGate.resolve();
            cursorAGate.resolve();
            currentnessBGate.resolve();
            cursorBGate.resolve();
            await attempt1?.catch(() => undefined);
            await attempt2?.catch(() => undefined);
            await disconnectActiveServerConnection();
            await network.dispose();
            vi.restoreAllMocks();
        }
    }, 60_000);

    it('owner-bound cursor cancellation: failing attempt 1 alone retires its own resolved prefetch so retry captures a fresh cursor', async () => {
        const network = await installSessionOpsNetworkBoundary();
        const home = await network.addHome('https://p3a-self-retire.example.test', 'p3a-self-retire-account');
        const currentnessGate = createDeferred<void>();
        const cursor1Done = createDeferred<void>();
        let attempt = 1;
        const { profileDefaults } = await import('./domains/profiles/profile');

        network.setHttpResponder(async (input) => {
            const path = new URL(String(input)).pathname;
            if (path === '/v1/auth/ping') return Response.json({ ok: true });
            if (path === '/v1/account/encryption/currentness') {
                if (attempt === 1) {
                    await currentnessGate.promise;
                    return new Response('unavailable', { status: 503 });
                }
                return Response.json(createPlainAccountEncryptionCurrentnessFixture());
            }
            if (path === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 1 });
            if (path === '/v1/features' || path === '/v1/features/authenticated') return Response.json(createRootLayoutFeaturesResponse());
            if (path === '/v2/cursor') {
                if (attempt === 1) {
                    cursor1Done.resolve();
                    return Response.json({ cursor: 42, changesFloor: 0 });
                }
                return Response.json({ cursor: 45, changesFloor: 0 });
            }
            if (path === '/v2/changes') return Response.json({ changes: [], nextCursor: 45 });
            if (path === '/v2/account/settings') return Response.json({ content: { t: 'plain', v: {} }, version: 1 });
            if (path === '/v1/account/profile') return Response.json({ ...profileDefaults, id: home.accountId });
            if (path === '/v1/account/authoring-memory') return Response.json({ rows: [] });
            if (path === '/v1/account/project-rows/list') return Response.json(createPlainProjectAccountRowListFixture());
            if (path === '/v2/sessions' || path === '/v2/sessions/active') return Response.json({ sessions: [], nextCursor: null, hasNext: false });
            if (path === '/v1/machines' || path === '/v1/artifacts') return Response.json([]);
            if (path === '/v1/kv') return Response.json({ items: [] });
            if (path === '/v1/feed') return Response.json({ items: [], hasMore: false });
            return null;
        });

        await loadSyncSingletonForTests();
        const { TokenStorage } = await import('@/auth/storage/tokenStorage');
        const { getActiveServerSnapshot, upsertAndActivateServer } = await import('./domains/server/serverRuntime');
        const { disconnectActiveServerConnection } = await import('./runtime/orchestration/connectionManager');
        const { storage } = await import('./domains/state/storage');
        const { sync, syncRestore, syncSwitchServer } = await import('./sync');
        await syncSwitchServer(null);

        let failedAttempt: Promise<unknown> | undefined;

        try {
            await upsertAndActivateServer({ serverUrl: home.serverUrl });
            const target = getActiveServerSnapshot();
            const credentials = makeCredentials(home.token);
            await TokenStorage.setCredentialsForServerUrl(home.serverUrl, { serverId: target.serverId }, credentials);

            // Attempt 1: /v2/cursor resolves fast to 42, then /v1/account/encryption/currentness fails with 503.
            failedAttempt = syncRestore(credentials, target);
            await Promise.race([
                cursor1Done.promise,
                new Promise<never>((_, reject) => setTimeout(() => reject(new Error('/v2/cursor prefetch did not start on attempt 1')), 3_000)),
            ]);
            await new Promise((resolve) => setTimeout(resolve, 25));
            currentnessGate.resolve();
            await expect(failedAttempt).rejects.toThrow();

            // Attempt 2: retry MUST NOT reuse stale cursor 42 from failed attempt 1 — it must capture fresh 45.
            attempt = 2;
            await syncSwitchServer(credentials, target);
            await vi.waitFor(() => expect(storage.getState().isDataReady).toBe(true), { timeout: 10_000 });
            expect(Reflect.get(sync, 'changesCursor')).toBe('45');
            expect(
                network.httpRequests.filter(({ url }) => new URL(url).pathname === '/v2/cursor'),
            ).toHaveLength(2);
        } finally {
            currentnessGate.resolve();
            await failedAttempt?.catch(() => undefined);
            await disconnectActiveServerConnection();
            await network.dispose();
            vi.restoreAllMocks();
        }
    }, 60_000);

    it('InitialChangesCursor.retireOwner retires only its own pending or resolved capture and leaves another owner intact', async () => {
        const owner = new InitialChangesCursor();
        const ownerA = {};
        const ownerB = {};
        const scopeBase = {
            serverId: 'owner-home',
            serverUrl: 'https://owner-unit.example.test',
            accountId: 'owner-account',
            credentials: makeCredentials('owner-token'),
            currentCursor: null,
            isCurrent: () => true,
        };

        // 1) Owner A captures cursor 41; retiring Owner B is a no-op; retiring Owner A clears it.
        let reads = 0;
        const first = await owner.capture({
            ...scopeBase,
            owner: ownerA,
            request: async () => Response.json({ cursor: ++reads === 1 ? 41 : 42, changesFloor: 0 }),
        });
        expect(first).toBe('41');
        owner.retireOwner(ownerB);
        expect(await owner.capture({
            ...scopeBase,
            owner: ownerB,
            request: async () => Response.json({ cursor: 999, changesFloor: 0 }),
        })).toBe('41');
        owner.retireOwner(ownerA);

        // 2) Owner B starts a pending capture; retiring Owner A leaves Owner B's pending capture intact.
        const deferredB = createDeferred<Response>();
        const pendingB = owner.capture({
            ...scopeBase,
            owner: ownerB,
            request: async () => deferredB.promise,
        });
        owner.retireOwner(ownerA);
        deferredB.resolve(Response.json({ cursor: 88, changesFloor: 0 }));
        expect(await pendingB).toBe('88');
        expect(await owner.capture({
            ...scopeBase,
            request: async () => Response.json({ cursor: 999, changesFloor: 0 }),
        })).toBe('88');
    });
});
