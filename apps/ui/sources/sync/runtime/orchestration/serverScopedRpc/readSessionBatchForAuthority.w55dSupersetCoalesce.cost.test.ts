import { afterEach, describe, expect, it, vi } from 'vitest';
import { SessionReadBatchRequestV1Schema } from '@happier-dev/protocol/sessions/read/sessionReadBatchV1';
import { createDeferred } from '@/dev/testkit';
import { createPlainSessionCurrentProjectionRecordFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import type { ServerAccountRequestAuthority } from './createServerRequestWithServerScope';
import { createCapturedServerReadTransport } from './capturedServerReadTransport';
import { readSessionBatchForAuthority, resetSessionPartsReadsForTests } from './readSessionBatchForAuthority';
import { readSessionByIdHttp } from '@/sync/engine/sessions/sessionByIdHttp';

const runtimeFetch = vi.hoisted(() => vi.fn());
vi.mock('@/utils/system/runtimeFetch', () => {
    const mocked = {
        runtimeFetch: (...args: unknown[]) => runtimeFetch(...args),
        get runtimeFetchManualResponse() { return this.runtimeFetch; },
    };
    return mocked;
});

afterEach(() => {
    vi.restoreAllMocks();
    runtimeFetch.mockReset();
    resetSessionPartsReadsForTests();
});

function fixtureAuthority(request: ServerAccountRequestAuthority['request'], accountId = 'account-a'): ServerAccountRequestAuthority {
    runtimeFetch.mockImplementation(async (input: unknown, init?: RequestInit) => {
        const url = new URL(String(input));
        if (url.pathname === '/health' || url.pathname === '/v1/auth/ping') return Response.json({});
        return await request(`${url.pathname}${url.search}`, init);
    });
    return {
        scope: { serverId: 'home', accountId },
        context: {
            scope: 'scoped',
            targetServerId: 'home',
            targetServerUrl: 'https://home.example.test',
            targetAccountId: accountId,
            token: `token-${accountId}`,
            credentials: { token: `token-${accountId}` },
            encryption: null,
            timeoutMs: 30_000,
        },
        request,
        release: async () => {},
        readTransport: createCapturedServerReadTransport({
            serverId: 'home',
            profile: { serverUrl: 'https://home.example.test' },
            credentials: { token: `token-${accountId}` },
        }),
    };
}

function responseFor(path: string, init?: RequestInit) {
    const input = SessionReadBatchRequestV1Schema.parse(JSON.parse(String(init?.body)));
    const initialMain = path.includes('initialTranscript=main');
    return Response.json({
        results: input.sessionIds.map(sessionId => ({
            sessionId,
            ...(path.includes('projection=decision-history') ? { questionCorrections: [] } : {}),
            detail: { status: 200, body: { session: createPlainSessionCurrentProjectionRecordFixture({ id: sessionId }) } },
            ...(input.includeSnapshot && input.includeTurns !== false
                ? { turns: { status: 200, body: { v: 1, sessionId, updatedAt: 1, turns: [] } } }
                : {}),
            ...(initialMain ? { messages: { status: 200, body: { messages: [], hasMore: false } } } : {}),
        })),
    });
}

describe('W55-D POST /v2/sessions/read-batch cross-projection superset coalescing', () => {
    it.each([true, false])('keeps History and owner metadata reads distinct with History first = %s', async historyFirst => {
        const firstStarted = createDeferred<void>();
        const release = createDeferred<void>();
        const paths: string[] = [];
        const authority = fixtureAuthority(async (path, init) => {
            paths.push(path);
            if (paths.length === 1) {
                firstStarted.resolve();
                await release.promise;
            }
            return responseFor(path, init);
        });
        const read = (history: boolean) => readSessionBatchForAuthority({
            authority,
            sessionIds: ['s1'],
            includeSnapshot: true,
            includeTurns: false,
            includeMessages: false,
            accessProjectionVersion: 1,
            ...(history ? { decisionHistory: true } : { ownerMetadataOnly: true }),
            assertCurrent: () => {},
        });

        const first = read(historyFirst);
        await firstStarted.promise;
        const second = read(!historyFirst);
        release.resolve();
        const results = await Promise.all([first, second]);

        expect(results.map(result => result.get('s1')?.detail?.status)).toEqual([200, 200]);
        expect(results.map(result => result.get('s1')?.questionCorrections)).toEqual(historyFirst ? [[], undefined] : [undefined, []]);
        expect(new Set(paths).size).toBe(2);
    });

    it('coalesces overlapping detail/no-turns reads onto an in-flight snapshot+turns+initialTranscript read', async () => {
        const release = createDeferred<void>();
        const request = vi.fn(async (path: string, init?: RequestInit) => {
            await release.promise;
            return responseFor(path, init);
        });
        const authority = fixtureAuthority(request);

        // Route hydration starts superset read (snapshot + turns + initialTranscript=main).
        const superset = readSessionByIdHttp({
            sessionId: 's1',
            serverId: 'home',
            token: 'token-account-a',
            request: authority.request,
            readTransport: authority.readTransport,
            accessProjectionVersion: 1,
            projection: 'snapshot',
            initialTranscript: 'main',
        });

        await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(1));

        // While superset is in flight, subset readers (list-projection / display backfill / detail) arrive for s1.
        const onBatchResult = vi.fn();
        const subsetBatch = readSessionBatchForAuthority({
            authority,
            sessionIds: ['s1'],
            includeSnapshot: true,
            includeTurns: false,
            includeMessages: false,
            accessProjectionVersion: 1,
            onResult: onBatchResult,
            assertCurrent: () => {},
        });
        const subsetDetail = readSessionByIdHttp({
            sessionId: 's1',
            serverId: 'home',
            token: 'token-account-a',
            request: authority.request,
            readTransport: authority.readTransport,
            accessProjectionVersion: 1,
            projection: 'detail',
        });

        release.resolve();
        const [supersetRes, subsetBatchRes, subsetDetailRes] = await Promise.all([superset, subsetBatch, subsetDetail]);

        expect(request).toHaveBeenCalledTimes(1);
        expect(supersetRes.ok).toBe(true);
        expect(supersetRes.turns?.status).toBe(200);
        expect(supersetRes.initialMessagesPage).toEqual({ messages: [], hasMore: false });
        expect(subsetBatchRes.get('s1')?.detail?.status).toBe(200);
        expect(subsetDetailRes).toMatchObject({ ok: true, body: { session: { id: 's1' } } });
        expect(onBatchResult).toHaveBeenCalledTimes(1);
    });

    it('borrows already-in-flight superset ids and only dispatches uncovered ids in a partial-overlap batch', async () => {
        const releaseFirst = createDeferred<void>();
        const dispatchedIds: string[][] = [];
        const request = vi.fn(async (path: string, init?: RequestInit) => {
            const input = SessionReadBatchRequestV1Schema.parse(JSON.parse(String(init?.body)));
            dispatchedIds.push([...input.sessionIds]);
            if (dispatchedIds.length === 1) await releaseFirst.promise;
            return responseFor(path, init);
        });
        const authority = fixtureAuthority(request);

        const superset = readSessionBatchForAuthority({
            authority,
            sessionIds: ['s1'],
            includeSnapshot: true,
            includeTurns: true,
            includeMessages: false,
            accessProjectionVersion: 1,
            assertCurrent: () => {},
        });

        await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(1));

        const partialSubset = readSessionBatchForAuthority({
            authority,
            sessionIds: ['s1', 's2'],
            includeSnapshot: true,
            includeTurns: false,
            includeMessages: false,
            accessProjectionVersion: 1,
            assertCurrent: () => {},
        });

        await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(2));
        releaseFirst.resolve();

        const [res1, res2] = await Promise.all([superset, partialSubset]);
        expect(res1.get('s1')?.turns?.status).toBe(200);
        expect([...res2.keys()].sort()).toEqual(['s1', 's2']);
        expect(dispatchedIds).toEqual([['s1'], ['s2']]);
    });

    it.each([true, false])('keeps the full snapshot available when owner metadata starts first: %s', async metadataFirst => {
        const release = createDeferred<void>();
        const request = vi.fn(async (path: string, init?: RequestInit) => {
            await release.promise;
            return responseFor(path, init);
        });
        const authority = fixtureAuthority(request);
        const read = (ownerMetadataOnly: boolean) => readSessionBatchForAuthority({ authority,
            sessionIds: ['s1'], includeSnapshot: true, includeTurns: false, includeMessages: false,
            ...(ownerMetadataOnly ? { ownerMetadataOnly: true as const } : {}), assertCurrent: () => {} });
        const first = read(metadataFirst);
        await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(1));
        const second = read(!metadataFirst);
        release.resolve();
        await Promise.all([first, second]);
        expect(request.mock.calls.map(([path]) => path)).toEqual(metadataFirst
            ? ['/v2/sessions/read-batch?projection=owner-metadata', '/v2/sessions/read-batch']
            : ['/v2/sessions/read-batch']);
    });

    it('never shares across fresh witnesses, distinct Accounts, or distinct underSessionId scopes, and preserves post-settlement freshness', async () => {
        const release = createDeferred<void>();
        const request = vi.fn(async (path: string, init?: RequestInit) => {
            await release.promise;
            return responseFor(path, init);
        });
        const authA = fixtureAuthority(request, 'account-a');
        const authB = fixtureAuthority(request, 'account-b');

        const supersetA = readSessionBatchForAuthority({
            authority: authA,
            sessionIds: ['s1'],
            includeSnapshot: true,
            includeTurns: true,
            includeMessages: false,
            assertCurrent: () => {},
        });
        await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(1));

        const freshA = readSessionBatchForAuthority({
            authority: authA,
            sessionIds: ['s1'],
            includeSnapshot: true,
            includeTurns: false,
            includeMessages: false,
            fresh: true,
            assertCurrent: () => {},
        });
        const otherAccount = readSessionBatchForAuthority({
            authority: authB,
            sessionIds: ['s1'],
            includeSnapshot: true,
            includeTurns: false,
            includeMessages: false,
            assertCurrent: () => {},
        });
        const scopedSubtree = readSessionBatchForAuthority({
            authority: authA,
            sessionIds: ['s1'],
            underSessionId: 'lead-1',
            includeSnapshot: true,
            includeTurns: false,
            includeMessages: false,
            assertCurrent: () => {},
        });

        await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(4));
        release.resolve();
        await Promise.all([supersetA, freshA, otherAccount, scopedSubtree]);

        // After settlement, a subsequent read issues a fresh HTTP batch (no TTL cache).
        await readSessionBatchForAuthority({
            authority: authA,
            sessionIds: ['s1'],
            includeSnapshot: true,
            includeTurns: false,
            includeMessages: false,
            assertCurrent: () => {},
        });
        expect(request).toHaveBeenCalledTimes(5);
    });

    it('never satisfies full or disjoint turn demands from an in-flight windowed or targeted turnIds read, while full turns satisfies targeted turnIds', async () => {
        const releaseWindowed = createDeferred<void>();
        const releaseFull = createDeferred<void>();
        const bodies: Array<{ path: string; body: ReturnType<typeof SessionReadBatchRequestV1Schema.parse> }> = [];
        const request = vi.fn(async (path: string, init?: RequestInit) => {
            const body = SessionReadBatchRequestV1Schema.parse(JSON.parse(String(init?.body)));
            bodies.push({ path, body });
            if (path.includes('initialTranscript=main') || body.turnIds?.includes('turn-5')) {
                await releaseWindowed.promise;
            } else if (body.includeTurns !== false && !body.turnIds) {
                await releaseFull.promise;
            }
            return responseFor(path, init);
        });
        const authority = fixtureAuthority(request);

        // Start a windowed initialTranscript=main read and a targeted turn-5 read.
        const windowed = readSessionBatchForAuthority({
            authority,
            sessionIds: ['s1'],
            includeSnapshot: true,
            includeTurns: true,
            includeMessages: false,
            initialTranscript: 'main',
            assertCurrent: () => {},
        });
        await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(1));

        // Disjoint targeted turn-5 read MUST NOT coalesce onto windowed initialTranscript=main.
        const targeted5 = readSessionBatchForAuthority({
            authority,
            sessionIds: ['s1'],
            includeSnapshot: true,
            includeTurns: true,
            turnIds: ['turn-5'],
            includeMessages: false,
            assertCurrent: () => {},
        });
        await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(2));

        // Unwindowed full-turns read MUST NOT coalesce onto windowed or targeted turn-5.
        const full = readSessionBatchForAuthority({
            authority,
            sessionIds: ['s1'],
            includeSnapshot: true,
            includeTurns: true,
            includeMessages: false,
            assertCurrent: () => {},
        });
        await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(3));

        // A targeted turn-9 read CAN coalesce onto the in-flight unwindowed full-turns read!
        const targeted9 = readSessionBatchForAuthority({
            authority,
            sessionIds: ['s1'],
            includeSnapshot: true,
            includeTurns: true,
            turnIds: ['turn-9'],
            includeMessages: false,
            assertCurrent: () => {},
        });
        releaseWindowed.resolve();
        releaseFull.resolve();
        await Promise.all([windowed, targeted5, full, targeted9]);

        expect(request).toHaveBeenCalledTimes(3);
        expect(bodies.some(entry => entry.body.turnIds?.includes('turn-5'))).toBe(true);
    });
});
