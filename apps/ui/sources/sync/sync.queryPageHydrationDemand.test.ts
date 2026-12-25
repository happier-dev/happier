import { afterEach, describe, expect, it, vi } from 'vitest';
import { AccountSettingsV2GetResponseSchema } from '@happier-dev/protocol/account/settings/accountSettingsApiV2';
import { SESSION_OWNER_METADATA_BATCH_MEDIA_TYPE } from '@happier-dev/protocol/sessions/read/sessionOwnerMetadataBatchV1';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createEmptyAccountBootstrapHttpResponse } from '@/dev/testkit/fixtures/accountBootstrapHttpBoundary';
import { createPlainSessionCurrentProjectionRecordFixture, createSessionFixture, createSessionOwnerViewerFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { configureConnectedServerSocketBoundary, installDisconnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { createCompactSessionListFetchBoundary, createCompactSessionListRowFixture } from '@/dev/testkit/harness/sessionReadBatchHttpBoundary';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { retainVisibleSessionListSurfaces } from '@/sync/domains/session/sessionSurfaceVisibility';

vi.mock('socket.io-client', async importOriginal =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
installDisconnectedServerSocketBoundary();
await loadSyncSingletonForTests();
let disposeHome: (() => Promise<void>) | undefined;
afterEach(async () => { await disposeHome?.(); disposeHome = undefined; });

const ROWS = 40;
const features = createRootLayoutFeaturesResponse({ features: {
    sessions: { enabled: true, filteredListing: { enabled: true, membershipSelectorVersion: 1, ordinaryPageVersion: 1 } },
    workflows: { enabled: false }, automations: { enabled: false },
    social: { friends: { enabled: false } },
    encryption: { plaintextStorage: { enabled: true } },
} });
const OWNER_VIEWER = createSessionOwnerViewerFixture(createSessionFixture({ id: 'viewer-template' }));
const record = (index: number) => ({ ...createPlainSessionCurrentProjectionRecordFixture({ id: `demand-${String(index).padStart(3, '0')}`,
    createdAt: 200_000 - index, updatedAt: 200_000 - index, activeAt: 200_000 - index, archivedAt: null,
    metadata: { path: '/workspace', host: 'host', name: `Session ${index}` } }), viewer: OWNER_VIEWER });

/** Legacy-shaped compact rows: no display sidecar, so only an exact Session read can name them. */
async function openHomeWithSidecarlessRows() {
    const records = Array.from({ length: ROWS }, (_, index) => record(index));
    const full = new Map(records.map(row => [row.id, row]));
    const compact = records.map(row => {
        const { displayProjectionV1: _sidecar, ...rest } = createCompactSessionListRowFixture(row as never) as Record<string, unknown>;
        return { ...rest, viewer: OWNER_VIEWER };
    });
    const readBatches: string[][] = [];
    const page = { sessions: compact, nextCursor: null, hasNext: false, attentionNextCursor: null, attentionHasNext: false };
    const restored = await restoreServerAccountForTest({ serverUrl: 'https://query-page-demand.test', accountId: 'query-page-demand',
        configureSocket: configureConnectedServerSocketBoundary,
        request: createCompactSessionListFetchBoundary(async (input, init) => {
            const path = new URL(String(input), 'https://query-page-demand.test').pathname;
            const body = typeof init?.body === 'string' ? init.body : '';
            if (path === '/v2/sessions/read-batch') {
                // An owner's older row asks only for the owner's own facts, to know whether it belongs in the list at all.
                const ownerFactsOnly = new Headers(init?.headers).get('accept') === SESSION_OWNER_METADATA_BATCH_MEDIA_TYPE;
                if (!ownerFactsOnly) readBatches.push(JSON.parse(body).sessionIds);
            }
            if (path === '/v1/features' || path === '/v1/features/authenticated') return Response.json(features);
            if (path === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 0 });
            if (path === '/v1/account/encryption/currentness') return Response.json(createPlainAccountEncryptionCurrentnessFixture());
            if (path === '/v2/account/settings') return Response.json(AccountSettingsV2GetResponseSchema.parse({ content: { t: 'plain', v: {} }, version: 1 }));
            if (path === '/v1/account/profile') return Response.json({ id: 'query-page-demand' });
            if (path === '/v2/sessions/query') {
                const request = JSON.parse(body) as { ordinaryPage?: unknown };
                return Response.json(request.ordinaryPage ? { ...page, ordinary: { sessions: [], sessionIds: records.map(row => row.id),
                    observationCursor: 1, nextCursor: null, hasNext: false, attentionNextCursor: null, attentionHasNext: false } } : page);
            }
            const byId = /^\/v2\/sessions\/([^/]+)$/.exec(path);
            if (byId && full.has(decodeURIComponent(byId[1]!))) return Response.json({ session: full.get(decodeURIComponent(byId[1]!)), observationCursor: 1 });
            if (path === '/v2/sessions') return Response.json({ ...page, observationCursor: 1 });
            return createEmptyAccountBootstrapHttpResponse(path, init);
        }),
    });
    disposeHome = restored.dispose;
    const { sync } = await import('./syncEngine');
    await sync.awaitBootstrapForegroundAcquisition();
    await vi.waitFor(() => expect(sync.readOrdinarySessionListLifecycle().fetchInFlight).toBe(false));
    const { HOME_PERSONAL_SESSION_LIST_QUERY } = await import('./engine/sessions/sessionListPageOneRead');
    const readPage = async (hydration?: 'inline' | 'required') => {
        const before = readBatches.length;
        await sync.fetchSessionListQueryPage(restored.serverId, { source: { kind: 'query', body: HOME_PERSONAL_SESSION_LIST_QUERY, allowV1Fallback: false },
            membership: 'rowOnly', ...(hydration ? { hydration } : {}), signal: new AbortController().signal });
        return readBatches.slice(before);
    };
    return { serverId: restored.serverId, ids: records.map(row => row.id), readBatches, readPage };
}

describe('query page Session snapshot demand', () => {
    it('reads no Session snapshots for off-screen rows when the page declares no hydration', async () => {
        const home = await openHomeWithSidecarlessRows();
        expect(home.readBatches).toEqual([]);
        expect(await home.readPage()).toEqual([]);
        expect(await home.readPage('inline')).toEqual([]);
    });

    it('reads only the rows a surface shows when the page declares no hydration', async () => {
        const home = await openHomeWithSidecarlessRows();
        const visible = home.ids[3]!;
        const release = retainVisibleSessionListSurfaces([{ serverId: home.serverId, sessionId: visible }], 'list-display');
        try {
            const batches = await home.readPage();
            // The shown row may be read by its own surface as well as by the page; no other row is read.
            expect([...new Set(batches.flat())]).toEqual([visible]);
        } finally { release(); }
    });

    it('reads every row once in one batch when the caller declares required hydration', async () => {
        const home = await openHomeWithSidecarlessRows();
        const batches = await home.readPage('required');
        expect(batches).toHaveLength(1);
        expect([...batches[0]!].sort()).toEqual([...home.ids].sort());
    });
});
