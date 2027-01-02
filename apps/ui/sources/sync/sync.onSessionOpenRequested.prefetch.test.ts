import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import 'fake-indexeddb/auto';
import { createDeferred } from '@/dev/testkit';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createPlainSessionCurrentProjectionRecordFixture, createSessionFixture, createSessionOwnerViewerFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { installSessionOpsNetworkBoundary } from '@/dev/testkit/harness/sessionOpsNetworkBoundary';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { readStoredSessionMessages } from '@happier-dev/session-core/messages';
import type { NormalizedMessage } from '@happier-dev/session-core/raw';
import { markSessionSurfaceHidden, markSessionSurfaceVisible } from './domains/session/sessionSurfaceVisibility';

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock();
});

const preloadNetwork = await installSessionOpsNetworkBoundary();
await loadSyncSingletonForTests();
await preloadNetwork.dispose();

function buildMessage(id: string, seq: number): NormalizedMessage {
    return {
        id,
        localId: null,
        createdAt: seq,
        role: 'user',
        content: { type: 'text', text: id },
        seq,
        isSidechain: false,
    };
}

describe('sync.onSessionOpenRequested click-time prefetch (Piece 2)', () => {
    beforeEach(() => {
        vi.resetModules();
    });

    it('starts read-batch?initialTranscript=main at click time for a cold list-only Session and coalesces with route mount', async () => {
        const network = await installSessionOpsNetworkBoundary();
        onTestFinished(() => network.dispose());
        const home = await network.addHome('https://prefetch-cold.example.test', 'acct-cold');

        const batchGate = createDeferred<void>();
        const readBatchUrls: string[] = [];
        const coldRecord = {
            ...createPlainSessionCurrentProjectionRecordFixture({ id: 's-cold-list', seq: 2, active: true }),
            viewer: createSessionOwnerViewerFixture(createSessionFixture({ id: 's-cold-list', serverId: home.id })),
        };
        const { profileDefaults } = await import('./domains/profiles/profile');
        network.setHttpResponder(async (input) => {
            const url = new URL(String(input));
            const path = url.pathname;
            if (path === '/v1/account/encryption/currentness') return Response.json(createPlainAccountEncryptionCurrentnessFixture());
            if (path === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 1 });
            if (path === '/v1/features' || path === '/v1/features/authenticated') return Response.json(createRootLayoutFeaturesResponse());
            if (path === '/v1/account/profile') return Response.json({ ...profileDefaults, id: home.accountId });
            if (path === '/v2/account/settings') return Response.json({ content: { t: 'plain', v: {} }, version: 1 });
            if (path === '/v2/cursor') return Response.json({ cursor: 0, changesFloor: 0 });
            if (path === '/v2/changes') return Response.json({ changes: [], nextCursor: 0 });
            if (path === '/v2/sessions' || path === '/v2/sessions/active') return Response.json({ sessions: [], nextCursor: null, hasNext: false });
            if (path === '/v1/machines' || path === '/v1/artifacts') return Response.json([]);
            if (path === '/v2/sessions/read-batch') {
                readBatchUrls.push(url.toString());
                await batchGate.promise;
                return Response.json({
                    results: [{
                        sessionId: 's-cold-list',
                        detail: { status: 200, body: { session: coldRecord } },
                        turns: {
                            status: 200,
                            body: {
                                v: 1,
                                sessionId: 's-cold-list',
                                updatedAt: 100,
                                turns: [],
                                totalTurnCount: 0,
                                rollbackEligibleTurnStarts: [],
                            },
                        },
                        messages: {
                            status: 200,
                            body: {
                                messages: [{
                                    id: 'm1',
                                    seq: 1,
                                    localId: null,
                                    sidechainId: null,
                                    content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'prefetched cold msg' } } },
                                    createdAt: 100,
                                    updatedAt: 100,
                                }],
                                hasMore: false,
                                nextBeforeSeq: null,
                                nextAfterSeq: null,
                            },
                        },
                    }],
                });
            }
            if (path === '/v1/sessions/s-cold-list/messages') {
                return Response.json({ messages: [], hasMore: false, nextAfterSeq: null, nextBeforeSeq: null });
            }
            return null;
        });

        await loadSyncSingletonForTests();
        const { upsertAndActivateServer } = await import('./domains/server/serverRuntime');
        const { restoreConnectionToActiveServer, disconnectActiveServerConnection } = await import('./runtime/orchestration/connectionManager');
        const { storage } = await import('./domains/state/storage');
        const { sync } = await import('./sync');
        onTestFinished(() => disconnectActiveServerConnection());

        await upsertAndActivateServer({ serverUrl: home.serverUrl, name: 'Prefetch Cold' });
        await restoreConnectionToActiveServer({ token: home.token });

        expect(storage.getState().sessions['s-cold-list']).toBeUndefined();
        sync.onSessionOpenRequested('s-cold-list', home.id);

        await vi.waitFor(() => expect(readBatchUrls).toHaveLength(1));
        expect(readBatchUrls[0]).toContain('initialTranscript=main');

        // Route mount coalesces onto the click-time in-flight read-batch (1 read-batch, not 2).
        const routeHydration = sync.ensureSessionVisibleForMessageRoute('s-cold-list', {
            serverId: home.id,
            includeTurnsProjection: true,
        });
        batchGate.resolve();
        const result = await routeHydration;
        expect(result.kind).toBe('available');
        expect(readBatchUrls).toHaveLength(1);
        expect(storage.getState().sessions['s-cold-list']).toBeDefined();
        await expect.poll(() => readStoredSessionMessages(storage.getState(), 's-cold-list')).toEqual(
            expect.arrayContaining([expect.objectContaining({ realID: 'm1', text: 'prefetched cold msg' })]),
        );
    });

    it('starts catch-up at click time for a warm loaded Session whose seq advanced, and issues 0 requests when caught up', async () => {
        const network = await installSessionOpsNetworkBoundary();
        onTestFinished(() => network.dispose());
        const home = await network.addHome('https://prefetch-warm.example.test', 'acct-warm');

        const messageRequests: string[] = [];
        const { profileDefaults } = await import('./domains/profiles/profile');
        network.setHttpResponder(async (input) => {
            const url = new URL(String(input));
            const path = url.pathname;
            if (path === '/v1/account/encryption/currentness') return Response.json(createPlainAccountEncryptionCurrentnessFixture());
            if (path === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 1 });
            if (path === '/v1/features' || path === '/v1/features/authenticated') return Response.json(createRootLayoutFeaturesResponse());
            if (path === '/v1/account/profile') return Response.json({ ...profileDefaults, id: home.accountId });
            if (path === '/v2/account/settings') return Response.json({ content: { t: 'plain', v: {} }, version: 1 });
            if (path === '/v2/cursor') return Response.json({ cursor: 0, changesFloor: 0 });
            if (path === '/v2/changes') return Response.json({ changes: [], nextCursor: 0 });
            if (path === '/v2/sessions' || path === '/v2/sessions/active') return Response.json({ sessions: [], nextCursor: null, hasNext: false });
            if (path === '/v1/machines' || path === '/v1/artifacts') return Response.json([]);
            if (path === '/v1/sessions/s-warm/messages') {
                messageRequests.push(url.toString());
                return Response.json({
                    messages: [{
                        id: 'm3',
                        seq: 3,
                        localId: null,
                        sidechainId: null,
                        content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'warm catch-up msg' } } },
                        createdAt: 3,
                        updatedAt: 3,
                    }],
                    hasMore: false,
                    nextAfterSeq: null,
                    nextBeforeSeq: null,
                });
            }
            return null;
        });

        await loadSyncSingletonForTests();
        const { upsertAndActivateServer } = await import('./domains/server/serverRuntime');
        const { restoreConnectionToActiveServer, disconnectActiveServerConnection } = await import('./runtime/orchestration/connectionManager');
        const { storage } = await import('./domains/state/storage');
        const { sync } = await import('./sync');
        onTestFinished(() => disconnectActiveServerConnection());

        await upsertAndActivateServer({ serverUrl: home.serverUrl, name: 'Prefetch Warm' });
        await restoreConnectionToActiveServer({ token: home.token });

        const warmSession = createSessionFixture({ id: 's-warm', serverId: home.id, seq: 2, encryptionMode: 'plain', active: true });
        storage.getState().applySessions([warmSession]);
        storage.getState().applyMessages('s-warm', [buildMessage('m1', 1), buildMessage('m2', 2)]);
        storage.getState().applyMessagesLoaded('s-warm');
        const syncAccess = sync as unknown as {
            activeServerSessionIds: Set<string>;
            sessionMaterializedMaxSeqById: Record<string, number>;
            sessionReceivedMessages: Map<string, Map<string, number>>;
        };
        syncAccess.activeServerSessionIds.add('s-warm');
        syncAccess.sessionMaterializedMaxSeqById['s-warm'] = 2;
        syncAccess.sessionReceivedMessages.set('s-warm', new Map([['m1', 1], ['m2', 2]]));

        // Already caught up (seq 2 === materializedMaxSeq 2): 0 HTTP requests.
        sync.onSessionOpenRequested('s-warm', home.id);
        await new Promise((resolve) => setTimeout(resolve, 30));
        expect(messageRequests).toHaveLength(0);

        // Seq advances to 3 while away: click-time open request fetches m3 BEFORE onSessionVisible.
        storage.getState().applySessions([{ ...warmSession, seq: 3, updatedAt: warmSession.updatedAt + 1 }]);
        sync.onSessionOpenRequested('s-warm', home.id);
        await expect.poll(() => readStoredSessionMessages(storage.getState(), 's-warm').some((m) => m.realID === 'm3')).toBe(true);
        expect(messageRequests).toHaveLength(1);

        // Mounting/visibility afterwards joins cleanly without a redundant fetch.
        markSessionSurfaceVisible('s-warm', home.id);
        try {
            sync.onSessionVisible('s-warm');
            await sync.refreshSessionMessages('s-warm');
            expect(messageRequests).toHaveLength(1);
        } finally {
            markSessionSurfaceHidden('s-warm', home.id);
        }
    });
});
