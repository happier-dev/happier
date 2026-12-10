import { beforeEach, describe, expect, it, vi } from 'vitest';
import 'fake-indexeddb/auto';

import { createDeferred } from '@/dev/testkit';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createPlainProjectAccountRowListFixture } from '@/dev/testkit/fixtures/projectAccountRows';
import { installSessionOpsNetworkBoundary } from '@/dev/testkit/harness/sessionOpsNetworkBoundary';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock();
});

const initialNetwork = await installSessionOpsNetworkBoundary();
await loadSyncSingletonForTests();
await initialNetwork.dispose();

describe('B4: bootstrapSync decouples sessionsFirstAttempt from profileReady', () => {
    beforeEach(() => vi.resetModules());

    it('starts and completes sessionsFirstAttempt immediately after settingsReady while profileReady is still pending', async () => {
        const network = await installSessionOpsNetworkBoundary();
        const home = await network.addHome('https://b4-parallel-profile.example.test', 'b4-parallel-account');
        const profileStarted = createDeferred<void>();
        const profileGate = createDeferred<void>();
        const sessionsCompleted = createDeferred<void>();
        const { profileDefaults } = await import('./domains/profiles/profile');

        let profileSettled = false;
        let sessionsRequestedWhileProfilePending = false;
        let sessionsCompletedWhileProfilePending = false;

        network.setHttpResponder(async (input) => {
            const path = new URL(String(input)).pathname;
            if (path === '/v1/account/encryption/currentness') return Response.json(createPlainAccountEncryptionCurrentnessFixture());
            if (path === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 1 });
            if (path === '/v1/features' || path === '/v1/features/authenticated') return Response.json(createRootLayoutFeaturesResponse());
            if (path === '/v2/cursor') return Response.json({ cursor: 0 });
            if (path === '/v2/changes') return Response.json({ changes: [], nextCursor: 0 });
            if (path === '/v2/account/settings') return Response.json({ content: { t: 'plain', v: {} }, version: 1 });
            if (path === '/v1/account/authoring-memory') return Response.json({ rows: [] });
            if (path === '/v1/account/project-rows/list') return Response.json(createPlainProjectAccountRowListFixture());
            if (path === '/v1/account/profile') {
                profileStarted.resolve();
                await profileGate.promise;
                profileSettled = true;
                return Response.json({ ...profileDefaults, id: home.accountId });
            }
            if (path === '/v2/sessions' || path === '/v2/sessions/active') {
                if (!profileSettled) sessionsRequestedWhileProfilePending = true;
                if (path === '/v2/sessions') {
                    if (!profileSettled) sessionsCompletedWhileProfilePending = true;
                    sessionsCompleted.resolve();
                }
                return Response.json({ sessions: [], nextCursor: null, hasNext: false });
            }
            if (path === '/v1/machines' || path === '/v1/artifacts') return Response.json([]);
            if (path === '/v1/kv') return Response.json({ items: [] });
            if (path === '/v1/feed') return Response.json({ items: [], hasMore: false });
            return null;
        });

        await loadSyncSingletonForTests();
        const { upsertAndActivateServer } = await import('./domains/server/serverRuntime');
        const { restoreConnectionToActiveServer, disconnectActiveServerConnection } = await import('./runtime/orchestration/connectionManager');
        const { storage } = await import('./domains/state/storage');
        const { syncSwitchServer } = await import('./sync');
        await syncSwitchServer(null);

        try {
            await upsertAndActivateServer({ serverUrl: home.serverUrl });
            await restoreConnectionToActiveServer({ token: home.token });

            await profileStarted.promise;
            // Sessions MUST begin and finish without waiting for profileGate!
            await vi.waitFor(() => expect(sessionsRequestedWhileProfilePending).toBe(true), { timeout: 5_000 });
            await sessionsCompleted.promise;
            expect(sessionsCompletedWhileProfilePending).toBe(true);
            // Core readiness still waits for both settingsReady and profileReady.
            expect(storage.getState().isDataReady).toBe(false);

            profileGate.resolve();
            await vi.waitFor(() => expect(storage.getState().isDataReady).toBe(true), { timeout: 10_000 });
            expect(storage.getState().profile.id).toBe(home.accountId);
        } finally {
            profileGate.resolve();
            await disconnectActiveServerConnection();
            await network.dispose();
            vi.restoreAllMocks();
        }
    }, 60_000);

    it('still waits for settingsSync recovery before starting sessionsFirstAttempt when first settings attempt fails', async () => {
        const network = await installSessionOpsNetworkBoundary();
        const home = await network.addHome('https://b4-settings-retry.example.test', 'b4-settings-retry-account');
        const profileStarted = createDeferred<void>();
        const profileGate = createDeferred<void>();
        const settingsRetryGate = createDeferred<void>();
        const { profileDefaults } = await import('./domains/profiles/profile');

        let settingsAttempts = 0;
        let sessionsStarted = false;

        network.setHttpResponder(async (input) => {
            const path = new URL(String(input)).pathname;
            if (path === '/v1/account/encryption/currentness') return Response.json(createPlainAccountEncryptionCurrentnessFixture());
            if (path === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 1 });
            if (path === '/v1/features' || path === '/v1/features/authenticated') return Response.json(createRootLayoutFeaturesResponse());
            if (path === '/v2/cursor') return Response.json({ cursor: 0 });
            if (path === '/v2/changes') return Response.json({ changes: [], nextCursor: 0 });
            if (path === '/v2/account/settings') {
                settingsAttempts += 1;
                if (settingsAttempts === 1) {
                    return Response.json({ error: 'temporarily unavailable' }, { status: 503 });
                }
                await settingsRetryGate.promise;
                return Response.json({ content: { t: 'plain', v: {} }, version: 1 });
            }
            if (path === '/v1/account/authoring-memory') return Response.json({ rows: [] });
            if (path === '/v1/account/project-rows/list') return Response.json(createPlainProjectAccountRowListFixture());
            if (path === '/v1/account/profile') {
                profileStarted.resolve();
                await profileGate.promise;
                return Response.json({ ...profileDefaults, id: home.accountId });
            }
            if (path === '/v2/sessions' || path === '/v2/sessions/active') {
                sessionsStarted = true;
                return Response.json({ sessions: [], nextCursor: null, hasNext: false });
            }
            if (path === '/v1/machines' || path === '/v1/artifacts') return Response.json([]);
            if (path === '/v1/kv') return Response.json({ items: [] });
            if (path === '/v1/feed') return Response.json({ items: [], hasMore: false });
            return null;
        });

        await loadSyncSingletonForTests();
        const { upsertAndActivateServer } = await import('./domains/server/serverRuntime');
        const { restoreConnectionToActiveServer, disconnectActiveServerConnection } = await import('./runtime/orchestration/connectionManager');
        const { storage } = await import('./domains/state/storage');
        const { syncSwitchServer } = await import('./sync');
        await syncSwitchServer(null);

        try {
            await upsertAndActivateServer({ serverUrl: home.serverUrl });
            await restoreConnectionToActiveServer({ token: home.token });

            await profileStarted.promise;
            await vi.waitFor(() => expect(settingsAttempts).toBeGreaterThanOrEqual(1), { timeout: 5_000 });
            expect(sessionsStarted).toBe(false);

            // Release settings retry while profileGate is STILL held: sessions must now proceed!
            settingsRetryGate.resolve();
            await vi.waitFor(() => expect(sessionsStarted).toBe(true), { timeout: 10_000 });
            expect(storage.getState().isDataReady).toBe(false);

            profileGate.resolve();
            await vi.waitFor(() => expect(storage.getState().isDataReady).toBe(true), { timeout: 10_000 });
        } finally {
            settingsRetryGate.resolve();
            profileGate.resolve();
            await disconnectActiveServerConnection();
            await network.dispose();
            vi.restoreAllMocks();
        }
    }, 60_000);
});
