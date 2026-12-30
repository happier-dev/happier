import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('socket.io-client', async (importOriginal) =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock({
        Platform: { OS: 'web' },
        AppState: { addEventListener: vi.fn(() => ({ remove: vi.fn() })) },
    });
});

const requestMock = vi.hoisted(() => vi.fn());
const agentTranscriptPage = vi.hoisted(() => vi.fn<typeof import('@/sync/ops/machineExternalSessions').machineExternalSessionTranscriptPage>());
vi.mock('@/sync/ops/machineExternalSessions', async (importOriginal) => ({
    ...await importOriginal<typeof import('@/sync/ops/machineExternalSessions')>(),
    machineExternalSessionTranscriptPage: agentTranscriptPage,
}));
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { createSessionReadBatchFetchBoundary } from '@/dev/testkit/harness/sessionReadBatchHttpBoundary';
import { installDisconnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { installWebLockManagerMock } from '@/auth/storage/tokenStorage.web.testHelpers';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { getPersistenceStorage } from './domains/state/persistenceStorage';
import { storage } from './domains/state/storage';

installDisconnectedServerSocketBoundary();
let account: Awaited<ReturnType<typeof restoreServerAccountForTest>> | undefined;
let webLocks: ReturnType<typeof installWebLockManagerMock>;

async function restoreTestHome(serverUrl = 'https://transcript-tests.example'): Promise<void> {
    await account?.dispose();
    account = await restoreServerAccountForTest({
        serverUrl,
        accountId: 'transcript-account',
        request: createSessionReadBatchFetchBoundary(async (url, init) => {
            const requestUrl = new URL(String(url));
            const path = requestUrl.pathname + requestUrl.search;
            if (requestUrl.pathname === '/v1/features') return Response.json(createRootLayoutFeaturesResponse());
            if (requestUrl.pathname === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 1 });
            if (requestUrl.pathname === '/v1/account/encryption/currentness') return Response.json({
                mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null,
                updatedAt: 1, recipientEnvelopeReadiness: { status: 'unavailable', reason: 'plain_account' },
            });
            if (requestUrl.pathname === '/v2/account/settings') return Response.json({ content: null, version: 0 });
            if (requestUrl.pathname === '/v2/cursor') return Response.json({ cursor: 0, changesFloor: 0 });
            if (requestUrl.pathname.includes('/messages') || requestUrl.pathname === '/v2/sessions/parent') {
                return await requestMock(path, init);
            }
            return Response.json({ error: 'not_found' }, { status: 404 });
        }),
    });
}
import type { Session } from './domains/state/storageTypes';
import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import type { NormalizedMessage } from "@happier-dev/session-core/raw";
import { getForkedTranscriptSnapshotCached } from './domains/sessionFork/forkedTranscriptSnapshot';
import { insertForkDividersIntoTranscriptItems } from '@/components/sessions/transcript/forkContext/insertForkDividersIntoTranscriptItems';
import { apiSocket } from './api/session/apiSocket';
import { runWithServerRequestAuthorityForServerAccountScope } from './runtime/orchestration/serverScopedRpc/createServerRequestWithServerScope';
import { createPlainSessionCurrentProjectionRecordFixture, createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';

function isMainMessagesPageRequest(path: string, params: {
    sessionId: string;
    beforeSeq: string;
    limit: string;
}): boolean {
    const prefix = `/v1/sessions/${encodeURIComponent(params.sessionId)}/messages?`;
    if (!path.startsWith(prefix)) return false;

    const [, query = ''] = path.split('?');
    const searchParams = new URLSearchParams(query);
    return searchParams.get('scope') === 'main'
        && searchParams.get('beforeSeq') === params.beforeSeq
        && searchParams.get('limit') === params.limit
        && !searchParams.has('afterSeq')
        && !searchParams.has('sidechainId');
}

type SyncForkPagingTestAccess = {
    activeServerSessionIds: Set<string>;
    hasFetchedSessionsSnapshotForActiveServer: boolean;
    sessionMessagesBeforeSeqByKey: Map<string, number>;
    sessionMessagesHasMoreOlderByKey: Map<string, boolean>;
    disconnectServer: () => void;
    fetchMessages: (sessionId: string) => Promise<void>;
    replaceWithServerTranscript: (session: Session, authority: { kind: 'hosted' }, read: unknown) => Promise<boolean>;
    withSessionTranscriptRead: <T>(sessionId: string, operation: (read: unknown) => Promise<T>) => Promise<T>;
    prefetchForkedTranscriptContext: (sessionId: string) => Promise<void>;
    loadOlderMessagesForkAware: (sessionId: string) => Promise<{
        loaded: number;
        hasMore: boolean;
        status: 'loaded' | 'no_more' | 'not_ready' | 'in_flight';
    }>;
};

const initialStorageState = storage.getState();

function createSession(sessionId: string, metadata: Session['metadata'] = null): Session {
    const now = Date.now();
    return createSessionFixture({
        id: sessionId,
        serverId: account?.serverId,
        seq: 0,
        encryptionMode: 'plain',
        createdAt: now,
        updatedAt: now,
        active: true,
        activeAt: now,
        metadata,
        metadataVersion: 1,
        agentState: null,
        agentStateVersion: 1,
        thinking: false,
        thinkingAt: 0,
        presence: 'online',
        optimisticThinkingAt: null,
    });
}

function forkMetadata(parentSessionId: string, parentCutoffSeqInclusive: number): Session['metadata'] {
    return {
        forkV1: {
            v: 1,
            parentSessionId,
            parentCutoffSeqInclusive,
            createdAtMs: 1,
            strategy: 'provider_native',
        },
    } as Session['metadata'];
}

function applyChildForkSession(): void {
    storage.getState().applySessions([
        createSession('child', forkMetadata('parent', 3)),
    ]);
    const childMessage: NormalizedMessage = {
        role: 'agent',
        content: [{ type: 'text', text: 'child latest page', uuid: 'child-text', parentUUID: null }],
        id: 'child-message',
        seq: 10,
        localId: null,
        createdAt: 10,
        isSidechain: false,
    };
    storage.getState().applyMessages('child', [childMessage]);
    storage.getState().applyMessagesLoaded('child');
}

describe('sync forked transcript paging', () => {
    beforeEach(async () => {
        webLocks = installWebLockManagerMock();
        await loadSyncSingletonForTests();
        getPersistenceStorage().clearAll();
        storage.setState(initialStorageState, true);
        requestMock.mockReset();
        agentTranscriptPage.mockReset();
        await restoreTestHome();

        const { sync } = await import('./syncEngine');
        const syncForTest = sync as unknown as SyncForkPagingTestAccess;
        syncForTest.activeServerSessionIds = new Set<string>(['child']);
        syncForTest.hasFetchedSessionsSnapshotForActiveServer = true;
    });

    afterEach(async () => {
        await account?.dispose();
        account = undefined;
        webLocks.restore();
        vi.unstubAllGlobals();
    });

    it('publishes initial-page coverage only once that page has materialized', async () => {
        applyChildForkSession();
        storage.setState((state) => ({
            sessionMessages: {
                ...state.sessionMessages,
                child: { ...state.sessionMessages.child!, isLoaded: false },
            },
        }));
        requestMock.mockResolvedValue(new Response(JSON.stringify({
            messages: [{
                id: 'child-start', seq: 2, localId: null, sidechainId: null, messageRole: 'user',
                content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'first visible row' } } },
                createdAt: 2, updatedAt: 2,
            }],
            hasMore: false, nextBeforeSeq: null,
        }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
        const observedFirstSeqs: Array<number | undefined> = [];
        const unsubscribe = storage.subscribe((state) => {
            if (state.sessionMessagesHistoryStartLoaded?.child !== true) return;
            const fork = getForkedTranscriptSnapshotCached(state, 'child')!;
            observedFirstSeqs.push(fork.combinedMessagesById[fork.combinedMessageIdsOldestFirst[0]!]?.seq);
        });
        try {
            const { sync } = await import('./syncEngine');
            await (sync as unknown as SyncForkPagingTestAccess).fetchMessages('child');
            expect(observedFirstSeqs.length).toBeGreaterThan(0);
            expect(observedFirstSeqs.every((seq) => seq === 2)).toBe(true);
        } finally {
            unsubscribe();
        }
    });

    it('publishes account-authority refresh coverage only after its first page materializes', async () => {
        await restoreTestHome('https://fork-coverage.example');
        if (!account) throw new Error('Expected the restored Account');
        const scope = { serverId: account.home.id, accountId: 'transcript-account' };
        applyChildForkSession();
        requestMock.mockResolvedValue(Response.json({
            messages: [{
                id: 'account-start', seq: 2, localId: null, sidechainId: null,
                content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'account start' } } },
                createdAt: 2, updatedAt: 2,
            }], hasMore: false, nextBeforeSeq: null,
        }));
        const observedFirstSeqs: Array<number | undefined> = [];
        const unsubscribe = storage.subscribe((state) => {
            if (state.sessionMessagesHistoryStartLoaded.child !== true) return;
            const transcript = state.sessionMessages.child!;
            observedFirstSeqs.push(transcript.messagesById[transcript.messageIdsOldestFirst[0]!]!.seq);
        });
        try {
            const { sync } = await import('./sync');
            await runWithServerRequestAuthorityForServerAccountScope({
                scope,
                activeRequest: (path, init, options) => apiSocket.request(path, init, options),
            }, async (authority) => await sync.refreshSessionMessages('child', { authority }));
            expect(observedFirstSeqs.length).toBeGreaterThan(0);
            expect(observedFirstSeqs.every((seq) => seq === 2)).toBe(true);
        } finally {
            unsubscribe();
        }
    });

    it.each([true, false])('publishes server-authority replacement coverage after materialization (hasMore=%s)', async (hasMore) => {
        applyChildForkSession();
        const previousCoverage = hasMore;
        if (previousCoverage) storage.getState().markSessionMessagesHistoryStartLoaded('child');
        const before = getForkedTranscriptSnapshotCached(storage.getState(), 'child')!;
        requestMock.mockResolvedValue(Response.json({
            messages: [{
                id: 'replacement', seq: 2, localId: null, sidechainId: null, messageRole: 'user',
                content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'replacement' } } },
                createdAt: 2, updatedAt: 2,
            }],
            hasMore, nextBeforeSeq: hasMore ? 2 : null,
        }));
        const firstSeqAtCoverage: Array<number | undefined> = [];
        const unsubscribe = storage.subscribe((state, previous) => {
            if (state.sessionMessagesHistoryStartLoaded.child !== true
                || previous.sessionMessagesHistoryStartLoaded.child === true) return;
            const transcript = state.sessionMessages.child!;
            firstSeqAtCoverage.push(transcript.messagesById[transcript.messageIdsOldestFirst[0]!]!.seq);
        });
        try {
            const { sync } = await import('./sync');
            const syncForTest = sync as unknown as SyncForkPagingTestAccess;
            await syncForTest.withSessionTranscriptRead('child', read => (
                syncForTest.replaceWithServerTranscript(storage.getState().sessions.child!, { kind: 'hosted' }, read)));
            expect(storage.getState().sessionMessagesHistoryStartLoaded.child === true).toBe(!hasMore);
            expect(firstSeqAtCoverage).toEqual(hasMore ? [] : [2]);
            expect(Object.values(storage.getState().sessionMessages.child!.messagesById).map((message) => message.seq)).toEqual([2]);
            const replaced = getForkedTranscriptSnapshotCached(storage.getState(), 'child')!;
            expect(replaced).not.toBe(before);
            expect(Object.values(replaced.combinedMessagesById).map((message) => message.seq)).toEqual([2]);
            if (hasMore) {
                storage.getState().replaceSessionMessages('child', [{
                    role: 'user', id: 'next-authority', seq: 3, localId: null, createdAt: 3,
                    isSidechain: false, content: { type: 'text', text: 'next authority' },
                }]);
                const nextAuthority = getForkedTranscriptSnapshotCached(storage.getState(), 'child')!;
                expect(Object.values(nextAuthority.combinedMessagesById).map((message) => message.seq)).toEqual([3]);
            }
        } finally {
            unsubscribe();
        }
    });

    it('retains reached history start when a later snapshot merges a partial tail into the cache', async () => {
        applyChildForkSession();
        const { sync } = await import('./sync');
        const syncForTest = sync as unknown as SyncForkPagingTestAccess;
        syncForTest.sessionMessagesHasMoreOlderByKey.set('child:main', true);
        syncForTest.sessionMessagesBeforeSeqByKey.set('child:main', 9);
        requestMock.mockResolvedValue(new Response(JSON.stringify({
            messages: [], hasMore: false, nextBeforeSeq: null,
        }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
        await syncForTest.loadOlderMessagesForkAware('child');
        expect(storage.getState().sessionMessagesHistoryStartLoaded?.child).toBe(true);

        storage.setState((state) => ({
            sessionMessages: {
                ...state.sessionMessages,
                child: { ...state.sessionMessages.child!, isLoaded: false },
            },
        }));
        requestMock.mockResolvedValue(new Response(JSON.stringify({
            messages: [{
                id: 'new-tail', seq: 100, localId: null, sidechainId: null, messageRole: 'user',
                content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'new tail' } } },
                createdAt: 100, updatedAt: 100,
            }],
            hasMore: true, nextBeforeSeq: 100,
        }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
        await syncForTest.fetchMessages('child');

        const cachedSeqs = Object.values(storage.getState().sessionMessages.child!.messagesById).map((message) => message.seq);
        expect(cachedSeqs).toContain(10);
        expect(cachedSeqs).toContain(100);
        expect(storage.getState().sessionMessagesHistoryStartLoaded?.child).toBe(true);
    });

    it.each(['reset', 'evict', 'delete', 'disconnect'] as const)('publishes empty-final-page coverage and clears it on %s', async (cleanup) => {
        applyChildForkSession();
        storage.getState().applySessions([createSession('child', forkMetadata('parent', 0))]);
        const { sync } = await import('./sync');
        const syncForTest = sync as unknown as SyncForkPagingTestAccess;
        syncForTest.sessionMessagesHasMoreOlderByKey.set('child:main', true);
        syncForTest.sessionMessagesBeforeSeqByKey.set('child:main', 9);
        const before = getForkedTranscriptSnapshotCached(storage.getState(), 'child')!;

        requestMock.mockResolvedValue(new Response(JSON.stringify({
            messages: [], hasMore: false, nextBeforeSeq: null,
        }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
        await syncForTest.loadOlderMessagesForkAware('child');

        const reached = getForkedTranscriptSnapshotCached(storage.getState(), 'child')!;
        expect(reached.segments.at(-1)).toMatchObject({ isHistoryStartLoaded: true });
        expect(reached).not.toBe(before);
        const items = reached.combinedMessageIdsOldestFirst.map((messageId) => ({
            kind: 'message' as const, id: messageId, messageId, createdAt: 10, seq: 10,
        }));
        expect(insertForkDividersIntoTranscriptItems({ items, fork: reached }).map((item) => item.kind))
            .toEqual(['fork-divider', 'message']);

        if (cleanup === 'reset') storage.getState().resetSessionMessages('child');
        if (cleanup === 'evict') storage.getState().evictSessionMessages('child');
        if (cleanup === 'delete') storage.getState().deleteSession('child');
        if (cleanup === 'disconnect') syncForTest.disconnectServer();
        expect(storage.getState().sessionMessagesHistoryStartLoaded.child).toBeUndefined();
    });

    it('does not prefetch ancestor context while the child still has older pages', async () => {
        applyChildForkSession();
        storage.getState().applySessions([createSession('parent')]);

        const { sync } = await import('./sync');
        const syncForTest = sync as unknown as SyncForkPagingTestAccess;
        syncForTest.activeServerSessionIds.add('parent');
        syncForTest.sessionMessagesHasMoreOlderByKey.set('child:main', true);
        syncForTest.sessionMessagesBeforeSeqByKey.set('child:main', 9);

        requestMock.mockResolvedValue(new Response(JSON.stringify({
            messages: [],
            hasMore: false,
            nextBeforeSeq: null,
        }), { status: 200, headers: { 'Content-Type': 'application/json' } }));

        await syncForTest.prefetchForkedTranscriptContext('child');

        expect(requestMock).not.toHaveBeenCalled();
    });

    it('pages from an empty child through a partial parent and known empty intermediate segment', async () => {
        storage.getState().applySessions([
            createSession('child', forkMetadata('parent', 3)),
            { ...createSession('parent', forkMetadata('empty', 0)), seq: 6 },
            createSession('empty', forkMetadata('root', 2)),
            { ...createSession('root', { path: '/tmp', host: 'h' }), seq: 2 },
        ]);
        storage.getState().applyMessages('root', [{
            role: 'user', content: { type: 'text', text: 'cached root' }, id: 'root-row',
            seq: 2, localId: null, createdAt: 2, isSidechain: false,
        }]);
        const { sync } = await import('./sync');
        const syncForTest = sync as unknown as SyncForkPagingTestAccess;
        for (const id of ['parent', 'empty', 'root']) syncForTest.activeServerSessionIds.add(id);
        const parentBeforeSeqs: (string | null)[] = [];
        requestMock.mockImplementation(async (path: string) => {
            const url = new URL(path, 'https://test.invalid');
            if (url.pathname === '/v1/sessions/child/messages') {
                return new Response(JSON.stringify({ messages: [], hasMore: false }), { status: 200 });
            }
            if (url.pathname === '/v1/sessions/parent/messages') {
                const beforeSeq = url.searchParams.get('beforeSeq');
                parentBeforeSeqs.push(beforeSeq);
                const seqs = beforeSeq === null ? [5, 6] : beforeSeq === '4' ? [3] : [1];
                return new Response(JSON.stringify({
                    messages: seqs.map(seq => ({
                        id: `parent-${seq}`, seq, localId: null, sidechainId: null, messageRole: 'user',
                        content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: `parent ${seq}` } } },
                        createdAt: seq, updatedAt: seq,
                    })),
                    hasMore: seqs[0]! > 1, nextBeforeSeq: seqs[0],
                }), { status: 200 });
            }
            throw new Error(`Unexpected request ${path}`);
        });

        await syncForTest.fetchMessages('child');
        expect(storage.getState().sessionMessages.child!.isLoaded).toBe(true);
        expect(storage.getState().sessionMessagesHistoryStartLoaded?.child).toBe(true);
        await syncForTest.prefetchForkedTranscriptContext('child');
        const partial = getForkedTranscriptSnapshotCached(storage.getState(), 'child')!;
        expect(partial.combinedMessageIdsOldestFirst.map(id => [partial.messageOriginById[id]?.sessionId, partial.combinedMessagesById[id]?.seq])).toEqual([['parent', 3]]);

        await syncForTest.loadOlderMessagesForkAware('child');
        const reached = getForkedTranscriptSnapshotCached(storage.getState(), 'child')!;
        expect(reached.segments.map((segment) => segment.sessionId)).toEqual(['root', 'empty', 'parent', 'child']);
        expect(reached.combinedMessageIdsOldestFirst.map(id => [reached.messageOriginById[id]?.sessionId, reached.combinedMessagesById[id]?.seq])).toEqual([['root', 2], ['parent', 1], ['parent', 3]]);
        expect(parentBeforeSeqs).toEqual(['4', '3']);
        expect(storage.getState().sessionMessages.root!.messageIdsOldestFirst).toHaveLength(1);
    });

    it.each(['tail', 'retained window', 'empty child'] as const)('starts paging a cold live Agent parent from a fork opened in %s mode', async (opening) => {
        const { sync } = await import('./sync');
        const syncForTest = sync as unknown as SyncForkPagingTestAccess;
        storage.getState().applySessions([createSession('child', forkMetadata('parent', 3))]);
        const machineId = 'machine-fork-parent';
        storage.getState().applyMachines([createMachineFixture({ id: machineId, activeAt: Date.now() })], false);
        requestMock.mockImplementation(async (path: string) => {
            const url = new URL(path, 'https://test.invalid');
            if (url.pathname === '/v2/sessions/parent') {
                return Response.json({ session: {
                    ...createPlainSessionCurrentProjectionRecordFixture({
                        id: 'parent',
                        seq: 3,
                        metadata: {
                            path: '/repo', host: 'test', machineId,
                            externalSessionV1: {
                                v: 1, agentId: 'codex', machineId, remoteSessionId: 'agent-parent',
                                source: { kind: 'codexHome', home: 'user' }, linkedAtMs: 1,
                                qualifiedIdentity: {
                                    v: 1, agent: { pluginId: 'happier.codex', localId: 'codex' },
                                    source: { kind: 'codexHome', contractVersion: 1 },
                                },
                            },
                        },
                    }),
                    currentStorageState: 'machine_only',
                    agentState: JSON.stringify({ controlledByUser: true }),
                } });
            }
            if (url.pathname === '/v1/sessions/child/messages') {
                if (opening === 'empty child') return Response.json({ messages: [], hasMore: false });
                const before = url.searchParams.get('beforeSeq');
                const after = url.searchParams.get('afterSeq');
                const seqs = opening === 'retained window' && before === '3' ? [2, 1]
                    : [before === '2' ? 1 : before === '3' ? 2 : 3];
                const lastSeq = seqs[seqs.length - 1]!;
                return Response.json({
                    messages: seqs.map(seq => ({
                        id: `child-${seq}`, seq, createdAt: seq, updatedAt: seq, messageRole: 'user',
                        content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: `child ${seq}` } } },
                    })),
                    hasMore: lastSeq > 1,
                    ...(after === null ? { nextBeforeSeq: lastSeq } : { nextAfterSeq: lastSeq }),
                });
            }
            return Response.json({ error: 'not_found' }, { status: 404 });
        });
        agentTranscriptPage.mockImplementation(async ({ cursor }) => {
            const latest = cursor === undefined;
            if (!latest) expect(cursor).toBe('parent-older');
            return {
                ok: true,
                items: [{
                    id: latest ? 'parent-latest' : 'parent-first',
                    createdAtMs: latest ? 3 : 1,
                    raw: { role: 'user', content: { type: 'text', text: latest ? 'parent latest' : 'parent first' } },
                }],
                nextCursor: latest ? 'parent-older' : null,
                tailCursor: 'happier_external_cursor_v1:cGFyZW50',
                hasMore: latest,
            };
        });

        if (opening === 'retained window') {
            await expect(sync.loadTargetWindowMessages('child', { kind: 'seq', seq: 2 })).resolves.toMatchObject({
                status: 'loaded', hasMoreOlder: false, hasMoreNewer: true,
            });
        } else {
            await syncForTest.fetchMessages('child');
            if (opening === 'tail') {
                await sync.prefetchForkedTranscriptContext('child');
                await expect(sync.loadOlderMessagesForkAware('child')).resolves.toMatchObject({ loaded: 1, hasMore: true });
                await expect(sync.loadOlderMessagesForkAware('child')).resolves.toMatchObject({ loaded: 1, hasMore: true });
            }
        }
        expect(storage.getState().sessions.parent).toBeUndefined();
        expect(agentTranscriptPage).not.toHaveBeenCalled();

        if (opening === 'empty child') {
            await sync.prefetchForkedTranscriptContext('child');
        } else {
            await expect(sync.loadOlderMessagesForkAware('child')).resolves.toMatchObject({
                loaded: 1, hasMore: false, status: 'no_more',
            });
        }
        expect(storage.getState().sessions.parent?.currentStorageState).toBe('machine_only');
        expect(storage.getState().getSessionTranscriptLoadIssue('parent')).toBeNull();
        expect(agentTranscriptPage.mock.calls.map(([request]) => request.cursor)).toEqual([undefined, 'parent-older']);
        const window = sync.getSessionTargetWindowState('child');
        const fork = getForkedTranscriptSnapshotCached(storage.getState(), 'child', {
            childWindowHasMoreOlder: window.isWindowMode ? window.hasMoreOlder : undefined,
        });
        expect(window.hasMoreNewer).toBe(opening === 'retained window' ? true : null);
        const inheritedMessages = fork?.segments[0]?.messageIdsOldestFirst.map(id => fork.combinedMessagesById[id]);
        expect(inheritedMessages).toMatchObject([{ text: 'parent first' }, { text: 'parent latest' }]);
    });

    it('hydrates an unknown parent before loading ancestor context after child pages are exhausted', async () => {
        applyChildForkSession();

        const { sync } = await import('./sync');
        const syncForTest = sync as unknown as SyncForkPagingTestAccess;
        syncForTest.sessionMessagesHasMoreOlderByKey.set('child:main', false);
        syncForTest.sessionMessagesHasMoreOlderByKey.set('parent:main', false);

        requestMock.mockImplementation(async (path: string) => {
            if (new URL(path, 'https://test.invalid').pathname === '/v2/sessions/parent') {
                return Response.json({
                    session: { ...createPlainSessionCurrentProjectionRecordFixture({
                        id: 'parent',
                        createdAt: 1,
                        updatedAt: 2,
                        seq: 3,
                        active: true,
                        activeAt: 2,
                        metadataVersion: 1,
                        metadata: { path: '/repo', host: 'test' },
                        agentStateVersion: 1,
                    }), agentState: JSON.stringify({ controlledByUser: true }) },
                });
            }

            if (path === '/v1/sessions/parent/turns') {
                return new Response(JSON.stringify({ error: 'not found' }), { status: 404 });
            }

            if (path === '/v1/sessions/parent/messages?scope=main') {
                return new Response(JSON.stringify({
                    messages: [],
                    hasMore: false,
                    nextBeforeSeq: null,
                }), { status: 200, headers: { 'Content-Type': 'application/json' } });
            }

            if (isMainMessagesPageRequest(path, { sessionId: 'parent', beforeSeq: '4', limit: '150' })) {
                return new Response(JSON.stringify({
                    messages: [
                        {
                            id: 'parent-message',
                            seq: 3,
                            localId: null,
                            sidechainId: null,
                            messageRole: 'user',
                            content: {
                                t: 'plain',
                                v: { role: 'user', content: { type: 'text', text: 'parent context' } },
                            },
                            createdAt: 3,
                            updatedAt: 3,
                        },
                    ],
                    hasMore: false,
                    nextBeforeSeq: 1,
                }), { status: 200, headers: { 'Content-Type': 'application/json' } });
            }

            return new Response(JSON.stringify({ error: `unexpected ${path}` }), { status: 500 });
        });

        const result = await syncForTest.loadOlderMessagesForkAware('child');

        const requestedPaths = requestMock.mock.calls.map((call) => call[0]);
        const parentRequest = new URL(String(requestedPaths[0]), 'https://test.invalid');
        expect(parentRequest.pathname).toBe('/v2/sessions/parent');
        expect(parentRequest.searchParams.get('accessProjectionVersion')).toBe('1');
        expect(requestedPaths.some((path) => isMainMessagesPageRequest(String(path), {
            sessionId: 'parent',
            beforeSeq: '4',
            limit: '150',
        }))).toBe(true);
        expect(result.loaded).toBe(1);
        expect(storage.getState().sessions.parent).toBeTruthy();
        const parentMessages = storage.getState().sessionMessages.parent?.messagesById ?? {};
        expect(Object.values(parentMessages).some((message) => message.kind === 'user-text' && message.text === 'parent context')).toBe(true);
    });
});
