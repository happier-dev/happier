import { createSessionListSourceFixture } from '@/dev/testkit/harness/sessionReadBatchHttpBoundary';
import 'fake-indexeddb/auto';
import { SessionListQueryV1Schema } from '@happier-dev/protocol/sessions/listing/query';
import { encodeV2SessionListCursorV2 } from '@happier-dev/protocol/sessions/listing/cursor';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createPlainSessionCurrentProjectionRecordFixture, createSessionViewerFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TokenStorage } from '@/auth/storage/tokenStorage';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { configureConnectedServerSocketBoundary, installDisconnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';

const home = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(home);
vi.mock('socket.io-client', async original =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(original));
installDisconnectedServerSocketBoundary(configureConnectedServerSocketBoundary);
await loadSyncSingletonForTests();
const { getServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
const { storage } = await import('@/sync/domains/state/storage');
const { startConcurrentSessionCacheSync, stopConcurrentSessionCacheSync } = await import('@/sync/runtime/orchestration/concurrentSessionCache');
const { isSessionListQueryHomeOnline, resolveOrdinarySessionListHomeOwner } = await import('@/sync/domains/session/listing/sessionListQueryRuntime');
const { resetSessionListPaneRetentionForTests, retainSessionListPaneState } = await import('@/components/sessions/shell/sessionListPaneRetention');
const { setRuntimeFetch } = await import('@/utils/system/runtimeFetch');
const { acquireAdmittedSessionReferenceCorpusOptions } = await import('./admittedSessionReferenceCorpus');
const { resolveVoiceActionSessionReferenceFromAdmittedCorpus } = await import('./resolveVoiceActionSessionReference');
const initialState = storage.getState();
const initialConcurrentFlag = process.env.EXPO_PUBLIC_HAPPY_MULTI_SERVER_CONCURRENT;
const NO_ORDINARY_MEMBERSHIP = { ordinarySessionListMembershipByServerId: {} } as const;
let connection: Awaited<ReturnType<typeof restoreServerAccountForTest>> | undefined;

function page(sessionId: string, options: { hasNext?: boolean; metadataUpgradeRequiredCount?: number } = {}) {
    return createSessionListSourceFixture({
        sessions: [{
            id: sessionId, seq: 0, createdAt: 1, updatedAt: 2, active: true, activeAt: 2,
            encryptionMode: 'plain', metadata: JSON.stringify({ path: '/repo', host: 'test' }), metadataVersion: 1,
            agentState: null, agentStateVersion: 0, dataEncryptionKey: null,
        }],
        hasNext: options.hasNext ?? false, nextCursor: options.hasNext ? 'next' : null,
        ...(options.metadataUpgradeRequiredCount !== undefined ? { metadataUpgradeRequiredCount: options.metadataUpgradeRequiredCount } : {}),
    });
}

type ListedSession = Readonly<{ id: string; title?: string; unreadable?: boolean }>;

/** One Home's Sessions list, a page for each entry; the cursor is the next page's number. */
function answerPages(serverId: string, pages: readonly (readonly ListedSession[])[], beforePage?: (index: number) => void) {
    home.answer(serverId, '/v2/sessions', { select: (_input, request) => {
        const index = Number(new URL(request.url).searchParams.get('cursor') ?? 0);
        beforePage?.(index);
        const hasNext = index + 1 < pages.length;
        return { body: createSessionListSourceFixture({
            sessions: pages[index]!.map(({ id, title, unreadable }) => ({
                id, seq: 0, createdAt: 1, updatedAt: 2, active: true, activeAt: 2,
                ...(unreadable
                    ? { encryptionMode: 'e2ee' as const, metadata: 'cannot be opened here' }
                    : { encryptionMode: 'plain' as const, metadata: JSON.stringify({ path: '/repo', host: 'test',
                        ...(title ? { summary: { text: title, updatedAt: 1 } } : {}) }) }),
                metadataVersion: 1, agentState: null, agentStateVersion: 0, dataEncryptionKey: null,
            })),
            hasNext, nextCursor: hasNext ? String(index + 1) : null,
        }) };
    } });
}

async function resolveReference(reference: Readonly<{ sessionId?: string; sessionTitle?: string }>, signal?: AbortSignal) {
    return resolveVoiceActionSessionReferenceFromAdmittedCorpus({ ...reference, signal });
}

/** The Sessions page is open: with only its first rows read, or with everything its own filters let through. */
function retainPane(serverId: string, sessionIds: readonly string[], finished = false) {
    retainSessionListPaneState({
        storageKind: 'all', pathname: '/', sourceScopeKey: 'open-pane',
        paneState: {
            summary: { sessionsReady: true, sessionCount: sessionIds.length }, visibleSessionListIndex: [],
            hasHiddenInactiveSessions: false, folderFeatureEnabledServerIds: [], showLoading: false, showEmptyState: false,
            query: { active: true, byServerId: {}, source: null, coverageComplete: finished, hasContinuation: !finished,
                statesByServerId: { [serverId]: {
                    requestedQueryKey: 'q', appliedQueryKey: 'q', addresses: sessionIds.map(sessionId => ({ serverId, sessionId })),
                    nextCursor: finished ? null : '1', hasNext: !finished, attentionNextCursor: null, attentionHasNext: false, phase: 'ready', freshnessAt: 1,
                    homeObservation: { phase: 'ready', lastSuccessAt: 1 }, failureReason: null, failureCode: null, appliedSourceKind: 'query',
                } },
                loadNext: async () => {}, refresh: async () => {}, retry: async () => {} },
        },
        queryMembershipActive: true, referenceCorpusActive: true, selectedServerIds: [serverId],
    });
}

async function arrangeHomes(twoMounted = true) {
    const a = await home.addHome({ name: 'A', serverUrl: 'https://voice-corpus-a.test', accountId: 'account-a' });
    const b = await home.addHome({ name: 'B', serverUrl: 'https://voice-corpus-b.test', accountId: 'account-b', active: false });
    home.answer(a, '/v2/sessions', { body: createSessionListSourceFixture({ sessions: [], hasNext: false }) });
    home.answer(b, '/v2/sessions', { body: createSessionListSourceFixture({ sessions: [], hasNext: false }) });
    for (const serverId of [a, b]) home.answer(serverId, '/v1/auth/ping', { body: { ok: true } });
    connection = await restoreServerAccountForTest({
        serverUrl: 'https://voice-corpus-a.test', accountId: 'account-a',
        request: async (url, init) => home.request(url, init),
    });
    installHomeGovernanceBoundaries(home);
    // The real secondary reachability owner probes the same network port as
    // Account restoration, which otherwise admits only the restored Home.
    setRuntimeFetch(home.request);
    storage.setState({ socketStatus: 'connected' });
    startConcurrentSessionCacheSync();
    await home.selectHomes(twoMounted ? [a, b] : [a]);
    if (twoMounted) await waitForHomeGovernance(() => {
        expect(resolveOrdinarySessionListHomeOwner(b)).toBe('concurrent');
        expect(isSessionListQueryHomeOnline(b)).toBe(true);
    });
    return { a, b };
}

async function takeSecondaryHomeOffline(serverId: string) {
    const serverUrl = 'https://voice-corpus-b.test';
    const credentials = await TokenStorage.getCredentialsForServerUrl(serverUrl);
    if (!credentials) throw new Error('Expected the mounted secondary Home credentials');
    const { reportServerUnreachable } = await import('@/sync/runtime/connectivity/serverReachabilitySupervisorPool');
    home.answer(serverId, '/health', { status: 503, body: {} });
    home.answer(serverId, '/v1/auth/ping', { status: 503, body: {} });
    reportServerUnreachable(serverUrl, new Error('Home unreachable'), credentials.token);
    await waitForHomeGovernance(() => expect(isSessionListQueryHomeOnline(serverId)).toBe(false));
}

beforeEach(async () => {
    process.env.EXPO_PUBLIC_HAPPY_MULTI_SERVER_CONCURRENT = '1';
    await home.reset();
    storage.setState(initialState, true);
    resetSessionListPaneRetentionForTests();
});
afterEach(async () => {
    stopConcurrentSessionCacheSync();
    await connection?.dispose();
    connection = undefined;
    await home.reset();
    if (initialConcurrentFlag === undefined) delete process.env.EXPO_PUBLIC_HAPPY_MULTI_SERVER_CONCURRENT;
    else process.env.EXPO_PUBLIC_HAPPY_MULTI_SERVER_CONCURRENT = initialConcurrentFlag;
    storage.setState(initialState, true);
});

describe('acquireAdmittedSessionReferenceCorpusOptions', () => {
    it('acquires the authorized corpus through real row-only Home list reads when no pane owns one', async () => {
        const { a, b } = await arrangeHomes();
        home.answer(a, '/v2/sessions', { body: page('s-alpha') });
        home.answer(b, '/v2/sessions', { body: page('s-beta') });
        const ordinaryMembershipBefore = structuredClone(storage.getState().ordinarySessionListMembershipByServerId);
        const corpus = await acquireAdmittedSessionReferenceCorpusOptions(NO_ORDINARY_MEMBERSHIP);
        expect(corpus).toEqual({ knownServerIds: [a, b], coverage: 'complete', addresses: [
            { serverId: a, sessionId: 's-alpha' }, { serverId: b, sessionId: 's-beta' },
        ] });
        expect(storage.getState().sessionListRowsByServerId[a]?.['s-alpha']).toBeDefined();
        expect(storage.getState().sessionListRowsByServerId[b]?.['s-beta']).toBeDefined();
        expect(storage.getState().ordinarySessionListMembershipByServerId).toEqual(ordinaryMembershipBefore);
    });
    it.each([
        [false, 'no list open'], [true, 'no list open'],
        [false, 'My Work open and read to its end'], [true, 'My Work open and read to its end'],
    ] as const)('searches Team-only Sessions on a query-enabled Home (same-title personal Session: %s, %s)', async (collision, list) => {
        const { a } = await arrangeHomes(false);
        const title = 'Release notes';
        const features = createRootLayoutFeaturesResponse({ features: { sessions: { enabled: true, filteredListing: { enabled: true } } } });
        for (const path of ['/v1/features', '/v1/features/authenticated']) home.answer(a, path, { body: features });
        await getServerFeaturesSnapshot({ serverId: a, force: true });
        const personal = collision ? [{ id: 'outside-team', title }] : [];
        answerPages(a, [personal]);
        const pageCursor = encodeV2SessionListCursorV2({ sessionId: 'earlier-session', meaningfulActivityAt: 2 });
        home.answer(a, '/v2/sessions/query', { select: input => {
            const query = SessionListQueryV1Schema.parse(input);
            const rows = query.cursor ? [{ id: 'team-only', title }]
                : [{ id: 'earlier-session', title: 'Planning' }, ...personal];
            return { body: createSessionListSourceFixture({
                sessions: (query.scope === 'all_accessible' ? rows : personal).map(({ id, title }) => ({
                    ...createPlainSessionCurrentProjectionRecordFixture({ id, active: true, activeAt: 2,
                        metadata: { path: '/repo', host: 'test', summary: { text: title, updatedAt: 1 } } }),
                    viewer: createSessionViewerFixture(),
                })),
                hasNext: !query.cursor, nextCursor: query.cursor ? null : pageCursor,
                attentionNextCursor: null, attentionHasNext: false,
            }) };
        } });

        if (list !== 'no list open') retainPane(a, personal.map(session => session.id), true);
        const baseline = home.requests.length;
        const result = await resolveReference({ sessionTitle: title });
        const requestPaths = home.requests.slice(baseline).map(request => request.path.split('?')[0]);
        expect(result).toEqual(collision ? { kind: 'ambiguous', candidates: ['outside-team', 'team-only'].map(sessionId =>
            expect.objectContaining({ serverId: a, sessionId, title })) }
            : { kind: 'unique', address: { serverId: a, sessionId: 'team-only' } });
        expect(requestPaths.filter(path => path === '/v2/sessions/query' || path === '/v2/sessions')).toEqual([
            '/v2/sessions/query', '/v2/sessions/query',
        ]);
    });

    it.each([
        ['an id', { sessionId: 's-2' }, 's-2'],
        ['a name on page two', { sessionTitle: 'Release notes' }, 's-2'],
    ])('reads the list to its end and finds a Session by %s', async (_case, reference, sessionId) => {
        const { a } = await arrangeHomes(false);
        answerPages(a, [[{ id: 's-1', title: 'Shared delivery' }], [{ id: 's-2', title: 'Release notes' }], [{ id: 's-3', title: 'Harbour list' }]]);
        await expect(resolveReference(reference)).resolves.toEqual({ kind: 'unique', address: { serverId: a, sessionId } });
    });
    it('asks which Session is meant when pages one and three hold the same name', async () => {
        const { a } = await arrangeHomes(false);
        answerPages(a, [[{ id: 's-1', title: 'Release notes' }], [{ id: 's-2', title: 'Harbour list' }], [{ id: 's-3', title: 'Release notes' }]]);
        await expect(resolveReference({ sessionTitle: 'Release notes' })).resolves.toEqual({ kind: 'ambiguous',
            candidates: ['s-1', 's-3'].map(sessionId => expect.objectContaining({ serverId: a, sessionId, title: 'Release notes' })) });
    });
    it('does not call a name unique beside a row on a later page that cannot be read', async () => {
        const { a } = await arrangeHomes(false);
        answerPages(a, [[{ id: 's-1', title: 'Release notes' }], [{ id: 's-2', unreadable: true }]]);
        await expect(resolveReference({ sessionTitle: 'Release notes' })).resolves.toEqual({ kind: 'incomplete' });
    });
    it('reads the rest of an open Sessions page that is not finished', async () => {
        const { a } = await arrangeHomes(false);
        answerPages(a, [[{ id: 's-1', title: 'Shared delivery' }], [{ id: 's-2', title: 'Release notes' }]]);
        retainPane(a, ['s-1']);
        await expect(resolveReference({ sessionTitle: 'Release notes' })).resolves.toEqual({ kind: 'unique', address: { serverId: a, sessionId: 's-2' } });
    });
    it('keeps what an open Sessions page shows of a Home that cannot be read now', async () => {
        const { a } = await arrangeHomes(false);
        home.answer(a, '/v2/sessions', { status: 503, body: {} });
        retainPane(a, ['s-1']);
        await expect(acquireAdmittedSessionReferenceCorpusOptions(storage.getState())).resolves.toEqual({
            knownServerIds: [a], coverage: 'incomplete', addresses: [{ serverId: a, sessionId: 's-1' }],
        });
    });
    it.each([
        ['name', { sessionTitle: 'Release notes' }],
        ['id', { sessionId: 'release' }],
    ])('looks for a %s on every mounted Home while the open Sessions page shows only one of them', async (_case, reference) => {
        const { a, b } = await arrangeHomes();
        for (const serverId of [a, b]) answerPages(serverId, [[{ id: 'release', title: 'Release notes' }]]);
        retainPane(a, ['release', 'gone-since'], true);
        await expect(resolveReference(reference)).resolves.toEqual({ kind: 'ambiguous',
            candidates: [a, b].map(serverId => expect.objectContaining({ serverId, sessionId: 'release' })) });
    });
    it('no longer counts a Session the open page still shows once the list was read without it', async () => {
        const { a } = await arrangeHomes(false);
        answerPages(a, [[{ id: 's-1', title: 'Release notes' }]]);
        retainPane(a, ['s-1', 'gone-since']);
        await expect(resolveReference({ sessionTitle: 'Release notes' })).resolves.toEqual({ kind: 'unique', address: { serverId: a, sessionId: 's-1' } });
    });
    it('ends the reading when the person stops', async () => {
        const { a } = await arrangeHomes(false);
        const stop = new AbortController();
        const pagesRead: number[] = [];
        answerPages(a, [[{ id: 's-1', title: 'Release notes' }], [{ id: 's-2' }], [{ id: 's-3' }]], index => {
            pagesRead.push(index);
            if (index === 1) stop.abort();
        });
        await expect(resolveReference({ sessionTitle: 'Release notes' }, stop.signal)).resolves.toEqual({ kind: 'incomplete' });
        expect(pagesRead).toEqual([0, 1]);
    });
    it('reports incomplete coverage when a mounted Home read fails or another Home cannot reach its last page', async () => {
        const { a, b } = await arrangeHomes();
        // This Home answers every cursor with the same page and the same next cursor.
        home.answer(a, '/v2/sessions', { body: page('s-alpha', { hasNext: true }) });
        home.answer(b, '/v2/sessions', { status: 503, body: {} });
        await expect(acquireAdmittedSessionReferenceCorpusOptions(NO_ORDINARY_MEMBERSHIP)).resolves.toMatchObject({
            coverage: 'incomplete', addresses: [{ serverId: a, sessionId: 's-alpha' }],
        });
    });
    it('does not read an offline Home and reports no corpus when none is reachable', async () => {
        await arrangeHomes(false);
        storage.setState({ socketStatus: 'disconnected' });
        const readsBefore = home.requestsFor('/v2/sessions').length;
        await expect(acquireAdmittedSessionReferenceCorpusOptions(NO_ORDINARY_MEMBERSHIP)).resolves.toBeNull();
        expect(home.requestsFor('/v2/sessions')).toHaveLength(readsBefore);
    });
    it('keeps an offline mounted Home in the corpus as uncovered instead of dropping it', async () => {
        const { a, b } = await arrangeHomes();
        home.answer(a, '/v2/sessions', { body: page('deploy') });
        await takeSecondaryHomeOffline(b);
        expect(resolveOrdinarySessionListHomeOwner(b)).toBe('concurrent');
        await expect(acquireAdmittedSessionReferenceCorpusOptions(NO_ORDINARY_MEMBERSHIP)).resolves.toEqual({
            knownServerIds: [a, b], coverage: 'incomplete', addresses: [{ serverId: a, sessionId: 'deploy' }],
        });
    });
    it('resolves a Home-qualified title using only the named Home, even as the other Home goes offline', async () => {
        const { a, b } = await arrangeHomes();
        const reference = { sessionTitle: 'Release notes' };
        const qualified = { ...reference, serverId: a };
        const found = { kind: 'unique', address: { serverId: a, sessionId: 'release-a' } };
        const otherPagesRead: number[] = [];
        answerPages(a, [[{ id: 'release-a', title: reference.sessionTitle }]]);
        answerPages(b, [[{ id: 'release-b', title: reference.sessionTitle }]], index => otherPagesRead.push(index));

        await expect(resolveVoiceActionSessionReferenceFromAdmittedCorpus(qualified)).resolves.toEqual(found);
        expect(otherPagesRead).toEqual([]);
        await expect(resolveReference(reference)).resolves.toMatchObject({ kind: 'ambiguous' });
        expect(otherPagesRead).toEqual([0]);

        await takeSecondaryHomeOffline(b);
        await expect(resolveReference(reference)).resolves.toEqual({ kind: 'incomplete' });
        await expect(resolveVoiceActionSessionReferenceFromAdmittedCorpus(qualified)).resolves.toEqual(found);
        expect(otherPagesRead).toEqual([0]);
    });
    it('does not count a saved Home that no runtime mounts', async () => {
        const { a, b } = await arrangeHomes(false);
        home.answer(a, '/v2/sessions', { body: page('deploy') });
        expect(resolveOrdinarySessionListHomeOwner(b)).toBeNull();
        await expect(acquireAdmittedSessionReferenceCorpusOptions(NO_ORDINARY_MEMBERSHIP)).resolves.toEqual({
            knownServerIds: [a], coverage: 'complete', addresses: [{ serverId: a, sessionId: 'deploy' }],
        });
    });
    it('reports incomplete coverage when a Home withholds historical rows pending the owner upgrade', async () => {
        const { a } = await arrangeHomes(false);
        home.answer(a, '/v2/sessions', { body: page('deploy', { metadataUpgradeRequiredCount: 1 }) });
        await expect(acquireAdmittedSessionReferenceCorpusOptions(NO_ORDINARY_MEMBERSHIP)).resolves.toMatchObject({ coverage: 'incomplete' });
    });
});
