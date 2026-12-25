import { createPredecessorSessionOwnerWriteContentFixture } from '@/dev/testkit/fixtures/sessionDisplayFixtures';
// Load the Account fixture before modules that depend on its platform boundaries.
import { ACCOUNT_ID, ACCOUNT_TOKEN, type SyncAccountChangeCatchUpHarness, type SyncAccountChangeWakeSchedulingHarness, account, changesResponse, domainHttp, jsonResponse, restoreTestAccount, syncRuntime } from './accountChangeCatchUpTestFixture';
import { describe, expect, it, vi } from 'vitest';
import { createPlainSessionCurrentProjectionRecordFixture, createSessionFixture, createSessionViewerFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import type { ApiChangeEntry } from '@/sync/api/types/apiTypes';
import { SessionReadBatchRequestV1Schema } from '@happier-dev/protocol/sessions/read/sessionReadBatchV1';
import { createCompactSessionListRowFixture } from '@/dev/testkit/harness/sessionReadBatchHttpBoundary';

describe('sync AccountChange catch-up projection · Session change rows', () => {
    it.each([false, true])('reads 400 listed Session changes as one set (connected identity: %s)', async connectedSocket => {
        const ids = Array.from({ length: 400 }, (_, index) => `currentness-pass-${index}`);
        let currentnessReads = 0;
        const physicalBatches: string[][] = [];
        await restoreTestAccount({ connectedSocket, onRequest: path => {
            if (path === '/v1/account/encryption/currentness') currentnessReads++;
        }, physicalRequest: (url, init) => {
            if (new URL(url).pathname === '/v2/sessions/read-batch') {
                const input = SessionReadBatchRequestV1Schema.parse(JSON.parse(String(init?.body)));
                if (input.sessionIds.some(id => ids.includes(id))) physicalBatches.push(input.sessionIds);
            }
            return undefined;
        } });
        const runtime = syncRuntime as unknown as SyncAccountChangeWakeSchedulingHarness & {
            refreshListedSessionRows(serverId: string, sessionIds: readonly string[]): Promise<void>;
        };
        const { storage } = await import('./domains/state/storage');
        const { getActiveServerAccountScope } = await import('./domains/scope/activeServerAccountScope');
        const scope = getActiveServerAccountScope();
        if (!scope) throw new Error('Expected restored Account scope');
        domainHttp.mockImplementation(async ({ url }) => {
            const id = new URL(url).pathname.split('/').at(-1)!;
            return ids.includes(id) ? jsonResponse({ session: createPlainSessionCurrentProjectionRecordFixture({ id }) })
                : Response.json({}, { status: 404 });
        });
        const before = currentnessReads;
        await runtime.refreshListedSessionRows(scope.serverId, ids);
        expect(physicalBatches).toEqual([ids]);
        expect(currentnessReads - before).toBe(connectedSocket ? 0 : 1);
        for (const id of ids) {
            expect(storage.getState().sessionListRowsByServerId[scope.serverId]?.[id]?.id).toBe(id);
            expect(storage.getState().sessions[id]).toBeUndefined();
        }
        // Connected identity is reused; an unbound pass owns a fresh witness.
        await runtime.refreshListedSessionRows(scope.serverId, ids.slice(0, 2));
        expect(physicalBatches).toEqual([ids, ids.slice(0, 2)]);
        expect(currentnessReads - before).toBe(connectedSocket ? 0 : 2);
    });

    it('sends one AccountChange snapshot batch while opening visible Session keys with one worker', async () => {
        vi.stubEnv('EXPO_PUBLIC_HAPPIER_SYNC_TUNING_JSON', JSON.stringify({ sessionListHydrationConcurrencyLimit: 1 }));
        const [visibleA, visibleB, offscreen] = ['visible-change-a', 'visible-change-b', 'offscreen-change'] as const;
        const ids = [visibleA, visibleB, offscreen] as readonly string[];
        const physicalBatches: string[][] = [];
        await restoreTestAccount({ connectedSocket: true, physicalRequest: (url, init) => {
            if (new URL(url).pathname === '/v2/sessions/read-batch') {
                const input = SessionReadBatchRequestV1Schema.parse(JSON.parse(String(init?.body)));
                if (input.sessionIds.some(id => ids.includes(id))) physicalBatches.push(input.sessionIds);
            }
            return undefined;
        }, runtimeRequest: path => {
            const id = path.split('/').at(-1)!;
            return ids.includes(id) ? jsonResponse({ session: createPlainSessionCurrentProjectionRecordFixture({ id }) }) : undefined;
        } });
        if (!syncRuntime || !account) throw new Error('Expected restored Sync');
        const { serverId } = account;
        const { storage } = await import('./domains/state/storage');
        const { retainVisibleSessionListSurfaces } = await import('./domains/session/sessionSurfaceVisibility');
        const release = retainVisibleSessionListSurfaces(ids.slice(0, 2).map(sessionId => ({ serverId, sessionId })));
        const runtime = syncRuntime as unknown as {
            refreshListedSessionRows(serverId: string, sessionIds: readonly string[]): Promise<void>;
        };
        try {
            await runtime.refreshListedSessionRows(serverId, ids);
            expect(storage.getState().sessions[visibleA]?.id).toBe(visibleA);
            expect(storage.getState().sessions[visibleB]?.id).toBe(visibleB);
            expect(storage.getState().sessions[offscreen]).toBeUndefined();
            expect(storage.getState().sessionListRowsByServerId[serverId]?.[offscreen]?.id).toBe(offscreen);
            expect(physicalBatches.map(batch => batch.slice().sort())).toEqual([ids.slice().sort()]);
        } finally { release(); }
    });

    it.each([1, 2])('reuses only a socket row that covers AccountChange cursor %s', async (changeCursor) => {
        const id = 'socket-row-before-account-change';
        const row = {
            ...createPlainSessionCurrentProjectionRecordFixture({ id, seq: 1 }),
            viewer: createSessionViewerFixture({ relevance: { relevant: true, reasons: ['owned_by_me'] } }),
        };
        let publishedRow = row;
        let observedCursor = 1;
        const batches: string[][] = [];
        await restoreTestAccount({ connectedSocket: true, physicalRequest: (url, init) => {
            if (new URL(url).pathname === '/v2/sessions/read-batch') {
                const input = SessionReadBatchRequestV1Schema.parse(JSON.parse(String(init?.body)));
                if (input.sessionIds.includes(id)) batches.push(input.sessionIds);
            }
            return undefined;
        }, runtimeRequest: path => path === `/v2/sessions/${id}`
            ? jsonResponse({ session: publishedRow, observationCursor: observedCursor }) : undefined });
        if (!syncRuntime || !account) throw new Error('Expected restored Sync');
        const { storage } = await import('./domains/state/storage');
        const runtime = syncRuntime as unknown as SyncAccountChangeCatchUpHarness & {
            refreshListedSessionRows(serverId: string, sessionIds: readonly string[]): Promise<void>;
        };
        await runtime.refreshListedSessionRows(account.serverId, [id]);
        const original = storage.getState().sessionListRowsByServerId[account.serverId]?.[id];
        expect(original).toBeDefined();
        expect(batches).toEqual([[id]]);

        if (changeCursor > observedCursor) {
            observedCursor = changeCursor;
            publishedRow = { ...row, metadataVersion: row.metadataVersion + 1, updatedAt: row.updatedAt + 1 };
        }
        changesResponse.mockResolvedValueOnce({
            changes: [{ cursor: changeCursor, changedAt: 1, kind: 'session', entityId: id, hint: { metadataVersion: publishedRow.metadataVersion } }],
            nextCursor: changeCursor,
        });
        await expect(runtime.resumeViaChanges({ accountId: ACCOUNT_ID })).resolves.toMatchObject({ status: 'ok' });
        expect(runtime.changesCursor).toBe(String(changeCursor));
        const current = storage.getState().sessionListRowsByServerId[account.serverId]?.[id];
        if (changeCursor === 1) {
            expect(current).toBe(original);
            expect(batches).toEqual([[id]]);
        } else {
            expect(current?.metadataVersion).toBe(publishedRow.metadataVersion);
            expect(batches).toEqual([[id], [id]]);
        }
    });

    it('materializes coalesced Session row changes without a census', async () => {
        const ids = ['agent-state-row', 'metadata-row', 'runtime-activity-row'];
        const requests: string[] = [];
        const batches: string[][] = [];
        await restoreTestAccount({ connectedSocket: true, physicalRequest: (url, init) => {
            const path = new URL(url).pathname;
            requests.push(path);
            if (path === '/v2/sessions/read-batch') {
                batches.push(SessionReadBatchRequestV1Schema.parse(JSON.parse(String(init?.body))).sessionIds);
            }
            return undefined;
        } });
        if (!syncRuntime || !account) throw new Error('Expected restored Account');
        const { storage } = await import('./domains/state/storage');
        domainHttp.mockImplementation(async ({ url }) => {
            const id = new URL(url).pathname.split('/').at(-1)!;
            return ids.includes(id) ? jsonResponse({ session: createPlainSessionCurrentProjectionRecordFixture({ id }) })
                : Response.json({}, { status: 404 });
        });
        const changes = ids.map((entityId, index): ApiChangeEntry => ({
            cursor: index + 1, kind: 'session', entityId, changedAt: index + 1,
            hint: {
                ...[{ agentStateVersion: 2 }, { metadataVersion: 3 }, { runtimeActivityRevision: 4 }][index],
                followReceiverAvailabilityChanged: false,
                workflowOriginUnchangedSinceCursor: index,
            },
        }));
        changesResponse.mockResolvedValueOnce({ changes, nextCursor: changes.length });
        requests.length = 0;
        batches.length = 0;
        const runtime = syncRuntime as unknown as SyncAccountChangeCatchUpHarness;
        await expect(runtime.resumeViaChanges({ accountId: ACCOUNT_ID })).resolves.toMatchObject({ status: 'ok' });

        expect(requests.filter(path => path === '/v2/changes')).toHaveLength(1);
        const coarseReads = ['/v2/cursor', '/v2/sessions', '/v2/sessions/query', '/v1/account/profile',
            '/v2/account/settings', '/v1/artifacts', '/v3/automations/query'];
        expect(requests.filter(path => coarseReads.includes(path))).toEqual([]);
        expect(batches).toEqual([ids]);
        expect(runtime.changesCursor).toBe(String(changes.length));
        for (const id of ids) {
            expect(storage.getState().sessionListRowsByServerId[account.serverId]?.[id]?.id).toBe(id);
        }
    });

    describe('messages changed while the Home was away', () => {
        const id = 'revised-while-away';
        type Row = Readonly<{ seq: number; text: string; updatedAt: number }>;
        type Runtime = SyncAccountChangeCatchUpHarness & Readonly<{
            refreshSessionMessages(sessionId: string): Promise<void>;
            onSessionVisible(sessionId: string): void;
        }> & { lastSocketOfflineDurationMs: number | null; liveRevisionsMissedSinceMs: number | null; socketOfflineCatchUpConsumedSessionIds: Set<string> };

        /** An open or retained Session whose first page came from a transcript the test then changes. */
        async function openSession() {
            const rows = new Map<number, Row>([1, 2, 3].map(seq => [seq, { seq, text: `row ${seq}`, updatedAt: seq }]));
            const reads: string[] = [];
            let failReads = false;
            let feedCursor: number | null = null;
            await restoreTestAccount({ connectedSocket: true, physicalRequest: raw => {
                const url = new URL(raw);
                if (feedCursor !== null && url.pathname === '/v2/cursor') {
                    return Promise.resolve(Response.json({ cursor: feedCursor, changesFloor: feedCursor }));
                }
                if (feedCursor !== null && url.pathname === '/v2/changes' && Number(url.searchParams.get('after')) < feedCursor) {
                    return Promise.resolve(Response.json({ error: 'cursor-gone', currentCursor: feedCursor }, { status: 410 }));
                }
                if (url.pathname !== `/v1/sessions/${id}/messages`) return undefined;
                reads.push(url.search);
                const after = Number(url.searchParams.get('afterSeq') ?? 0);
                // Only the read of rows already on the page fails; the read of newer rows still answers.
                if (failReads && after < 3) return Promise.resolve(Response.json({ error: 'unavailable' }, { status: 503 }));
                const messages = [...rows.values()].filter(row => row.seq > after).map(row => ({
                    id: `m${row.seq}`, seq: row.seq, localId: null, sidechainId: null, createdAt: row.seq, updatedAt: row.updatedAt,
                    content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: row.text } } },
                }));
                return Promise.resolve(Response.json({ messages, hasMore: false, nextAfterSeq: null }));
            } });
            if (!syncRuntime || !account) throw new Error('Expected restored Account');
            const { serverId } = account;
            const { storage } = await import('./domains/state/storage');
            const { markSessionSurfaceHidden, markSessionSurfaceVisible } = await import('./domains/session/sessionSurfaceVisibility');
            const { readStoredSessionMessages } = await import('@happier-dev/session-core/messages');
            domainHttp.mockImplementation(async ({ url }) => new URL(url).pathname.endsWith(`/${id}`)
                ? jsonResponse({ session: createPlainSessionCurrentProjectionRecordFixture({ id, seq: Math.max(...rows.keys()) }) })
                : Response.json({}, { status: 404 }));
            storage.getState().applySessions([createSessionFixture({ id, seq: 3, serverId, encryptionMode: 'plain' })]);
            const runtime = syncRuntime as unknown as Runtime;
            markSessionSurfaceVisible(id, serverId);
            runtime.onSessionVisible(id);
            await runtime.refreshSessionMessages(id);
            const texts = () => readStoredSessionMessages(storage.getState(), id)
                .map(message => message.kind === 'user-text' ? message.text : message.kind);
            await expect.poll(texts).toEqual(['row 1', 'row 2', 'row 3']);
            reads.length = 0;
            return {
                reads, texts, runtime,
                hide: () => markSessionSurfaceHidden(id, serverId),
                show: () => { markSessionSurfaceVisible(id, serverId); runtime.onSessionVisible(id); },
                failReads: (fail: boolean) => { failReads = fail; },
                revise: (seq: number, text: string, updatedAt: number) => { rows.set(seq, { seq, text, updatedAt }); },
                /** The socket closed and came back: the same facts its status owner records. */
                reconnectAfterOutage: (offlineMs = 73_000) => {
                    runtime.lastSocketOfflineDurationMs = offlineMs;
                    runtime.liveRevisionsMissedSinceMs = Date.now() - offlineMs;
                    runtime.socketOfflineCatchUpConsumedSessionIds = new Set();
                },
                /** The feed was pruned while this device was away: it starts again from a snapshot. */
                catchUpPruned: async (cursor: number) => {
                    feedCursor = cursor;
                    changesResponse.mockImplementation(async () => ({ changes: [], nextCursor: cursor }));
                    return await runtime.resumeViaChanges({ accountId: ACCOUNT_ID });
                },
                /** The Home keeps one coalesced change per Session: its latest write and the last revision's cursor. */
                catchUp: async (cursor: number, hint: Record<string, unknown>) => {
                    changesResponse.mockImplementation(async ({ url }) => {
                        const pending = Number(new URL(url).searchParams.get('after')) < cursor;
                        return { changes: pending ? [{ cursor, changedAt: cursor, kind: 'session', entityId: id, hint }] : [], nextCursor: cursor };
                    });
                    return await runtime.resumeViaChanges({ accountId: ACCOUNT_ID });
                },
            };
        }

        it('shows the finished answer when a later Session change replaced the changed message in the feed', async () => {
            const session = await openSession();
            try {
                session.reconnectAfterOutage();
                // The answer changed twice and an earlier row once; then the Session ended.
                session.revise(2, 'row 2 done', 20);
                session.revise(3, 'the whole answer', 31);
                // The page's own read of newer messages may come first; it brings no changed one.
                await session.runtime.refreshSessionMessages(id);
                expect(session.texts()).toEqual(['row 1', 'row 2', 'row 3']);
                await expect(session.catchUp(9, { metadataVersion: 2, transcriptRevisedAtCursor: 8 })).resolves.toMatchObject({ status: 'ok' });
                expect(session.texts()).toEqual(['row 1', 'row 2 done', 'the whole answer']);
                expect(session.runtime.changesCursor).toBe('9');
                // The page is current again: later live changes of the same kind read nothing.
                session.reads.length = 0;
                await session.catchUp(11, { metadataVersion: 3, transcriptRevisedAtCursor: 10 });
                expect(session.reads).toEqual([]);
            } finally { session.hide(); }
        });

        it('also shows an earlier changed message when the feed names only the last one', async () => {
            const session = await openSession();
            try {
                session.reconnectAfterOutage();
                session.revise(1, 'row 1 done', 20);
                session.revise(3, 'the whole answer', 31);
                await session.catchUp(9, { updatedMessageSeq: 3, updatedMessageId: 'm3', updatedMessageUpdatedAt: 31, transcriptRevisedAtCursor: 9 });
                expect(session.texts()).toEqual(['row 1 done', 'row 2', 'the whole answer']);
            } finally { session.hide(); }
        });

        it('shows changed and new messages after a long absence, reading each range once', async () => {
            const session = await openSession();
            try {
                session.reconnectAfterOutage(3 * 60 * 60 * 1000);
                session.revise(3, 'the whole answer', 31);
                session.revise(4, 'row 4', 40);
                await session.catchUp(9, { lastMessageSeq: 4, transcriptRevisedAtCursor: 7 });
                expect(session.texts()).toEqual(['row 1', 'row 2', 'the whole answer', 'row 4']);
                expect(session.reads).toHaveLength(2);
                const reads = session.reads.length;
                expect(new Set(session.reads).size).toBe(reads);
                await session.catchUp(9, { lastMessageSeq: 4, transcriptRevisedAtCursor: 7 });
                expect(session.reads).toHaveLength(reads);
            } finally { session.hide(); }
        });

        it('shows the changed message when the feed no longer reaches back to the start of the absence', async () => {
            const session = await openSession();
            try {
                await session.catchUp(1, { metadataVersion: 2 });
                session.reconnectAfterOutage(30 * 24 * 60 * 60 * 1000);
                session.revise(3, 'the whole answer', 31);
                await expect(session.catchUpPruned(900)).resolves.toMatchObject({ status: 'ok' });
                await expect.poll(session.texts).toEqual(['row 1', 'row 2', 'the whole answer']);
            } finally { session.hide(); }
        });

        it('keeps the change unread after a failed read and shows the answer with the next catch-up', async () => {
            const session = await openSession();
            const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
            try {
                session.reconnectAfterOutage();
                session.revise(3, 'the whole answer', 31);
                const before = session.runtime.changesCursor;
                session.failReads(true);
                await session.catchUp(9, { metadataVersion: 2, transcriptRevisedAtCursor: 8 }).catch(() => undefined);
                expect(session.texts()).toEqual(['row 1', 'row 2', 'row 3']);
                expect(session.runtime.changesCursor).toBe(before);
                session.failReads(false);
                await session.catchUp(9, { metadataVersion: 2, transcriptRevisedAtCursor: 8 });
                expect(session.texts()).toEqual(['row 1', 'row 2', 'the whole answer']);
                expect(session.runtime.changesCursor).toBe('9');
            } finally { consoleError.mockRestore(); session.hide(); }
        });

        it('reads a Session nobody looks at only when it is opened again', async () => {
            const session = await openSession();
            try {
                session.hide();
                session.reconnectAfterOutage();
                session.revise(3, 'the whole answer', 31);
                await session.catchUp(9, { metadataVersion: 2, transcriptRevisedAtCursor: 8 });
                expect(session.reads).toEqual([]);
                session.show();
                await expect.poll(session.texts).toEqual(['row 1', 'row 2', 'the whole answer']);
            } finally { session.hide(); }
        });

        it('reads nothing more on a device that was connected all along', async () => {
            const session = await openSession();
            try {
                await session.catchUp(9, { metadataVersion: 2, transcriptRevisedAtCursor: 8 });
                expect(session.reads).toEqual([]);
            } finally { session.hide(); }
        });
    });

    it('borrows current identity across 400 separate Session query and listed-row arrivals over 180 seconds', async () => {
        let currentnessReads = 0;
        let row = createPlainSessionCurrentProjectionRecordFixture({ id: 'busy-arrival' });
        const { projectSessionDisplayV1, SessionDisplayProjectionV1Schema} = await import('@happier-dev/protocol/sessions');
        const { SessionOwnerMetadataV1Schema, SessionSharedMetadataV1Schema } = await import('@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1');
        const { createSessionDisplayCrypto } = await import('./encryption/sessionDisplayCrypto');
        if (row.ownerMetadata?.t !== 'plain' || typeof row.metadata !== 'string') throw new Error('Expected plain Session metadata');
        const display = projectSessionDisplayV1({
            sharedMetadata: SessionSharedMetadataV1Schema.parse(JSON.parse(row.metadata)),
            ownerMetadata: SessionOwnerMetadataV1Schema.parse(row.ownerMetadata.v),
        });
        const crypto = createSessionDisplayCrypto({ accountOwnerContent: createPredecessorSessionOwnerWriteContentFixture('plain', { token: ACCOUNT_TOKEN }), sessionMode: 'plain', accountMode: 'plain', credentials: { token: ACCOUNT_TOKEN } });
        const shared = await crypto.encodeSharedDisplay(display.shared);
        const owner = crypto.encodeOwnerDisplay(display.owner!);
        // Current list wire already carries display facts. A full tuple instead
        // asks the maintenance owner for a fresh mutation witness on every page.
        const queryRow = () => ({ ...createCompactSessionListRowFixture(row),
            displayProjectionV1: SessionDisplayProjectionV1Schema.parse({ v: 1,
                sourceMetadataVersion: row.metadataVersion, metadataLayoutVersion: row.metadataLayoutVersion, shared, owner }),
            viewer: createSessionViewerFixture() });
        await restoreTestAccount({ connectedSocket: true, onRequest: path => {
            if (path === '/v1/account/encryption/currentness') currentnessReads++;
        }, runtimeRequest: path => path === '/v2/sessions/query'
            ? jsonResponse({ sessions: [queryRow()], nextCursor: null, hasNext: false,
                attentionNextCursor: null, attentionHasNext: false }) : undefined });
        domainHttp.mockImplementation(async ({ url }) => new URL(url).pathname === '/v2/sessions/busy-arrival'
            ? jsonResponse({ session: row }) : Response.json({}, { status: 404 }));
        const runtime = syncRuntime as unknown as SyncAccountChangeWakeSchedulingHarness & {
            refreshListedSessionRows(serverId: string, sessionIds: readonly string[]): Promise<void>;
        };
        const { storage } = await import('./domains/state/storage');
        const { getActiveServerAccountScope } = await import('./domains/scope/activeServerAccountScope');
        const scope = getActiveServerAccountScope();
        if (!scope || !account || !syncRuntime) throw new Error('Expected restored Account scope');
        const binding = syncRuntime.getAccountEncryptionObservationBinding(account.credentials);
        expect(binding?.isCurrent()).toBe(true);
        expect(binding?.peek()?.mode).toBe('plain');
        const before = currentnessReads;
        const startedAt = Date.now();
        const clock = vi.spyOn(Date, 'now');
        try {
            for (let index = 0; index < 400; index++) {
                clock.mockReturnValue(startedAt + (index + 1) * 450);
                row = createPlainSessionCurrentProjectionRecordFixture({ id: 'busy-arrival', metadataVersion: index + 1 });
                await syncRuntime.fetchSessionListQueryPage(scope.serverId, {
                    source: { kind: 'query', allowV1Fallback: false, body: { v: 1, storage: 'active',
                        includeInactive: false, scope: 'all_accessible', attention: 'any' } },
                    signal: new AbortController().signal,
                    membership: 'query',
                });
                await runtime.refreshListedSessionRows(scope.serverId, [row.id]);
            }
            expect(Date.now() - startedAt).toBe(180_000);
            expect(storage.getState().sessionListRowsByServerId[scope.serverId]?.[row.id]?.metadataVersion).toBe(400);
            // Bootstrap is outside this window. A current observation needs zero
            // additional GETs regardless of the number or spacing of read passes.
            expect(currentnessReads - before).toBe(0);
        } finally { clock.mockRestore(); }
    });

    it('shares one Session-parts read when concurrent list query pages demand the same row', async () => {
        // P03-RECONNECT-REST: after a return, three list corpora re-read at the catch-up wake and each
        // fetched the same Session's parts (3 identical concurrent read-batch requests).
        const id = 'shared-query-row';
        const row = createPlainSessionCurrentProjectionRecordFixture({ id });
        // Exercise the fallback for a Home row that has no stored display sidecar.
        const compact = { ...createCompactSessionListRowFixture(row), displayProjectionV1: undefined };
        const physicalBatches: string[][] = [];
        await restoreTestAccount({ connectedSocket: true, physicalRequest: (url, init) => {
            if (new URL(url).pathname === '/v2/sessions/read-batch') {
                const input = SessionReadBatchRequestV1Schema.parse(JSON.parse(String(init?.body)));
                if (input.sessionIds.includes(id)) physicalBatches.push(input.sessionIds);
            }
            return undefined;
        }, runtimeRequest: path => path === '/v2/sessions/query'
            ? jsonResponse({ sessions: [{ ...compact, viewer: createSessionViewerFixture() }], nextCursor: null, hasNext: false,
                attentionNextCursor: null, attentionHasNext: false }) : undefined });
        domainHttp.mockImplementation(async ({ url }) => new URL(url).pathname === `/v2/sessions/${id}`
            ? jsonResponse({ session: row }) : Response.json({}, { status: 404 }));
        const { storage } = await import('./domains/state/storage');
        const { getActiveServerAccountScope } = await import('./domains/scope/activeServerAccountScope');
        const scope = getActiveServerAccountScope();
        if (!scope || !syncRuntime) throw new Error('Expected restored Account scope');
        const runtime = syncRuntime;
        const page = (attention: 'any' | 'needs_attention') => runtime.fetchSessionListQueryPage(scope.serverId, {
            source: { kind: 'query', allowV1Fallback: false, body: { v: 1, storage: 'active',
                includeInactive: false, scope: 'all_accessible', attention } },
            signal: new AbortController().signal,
            membership: 'query',
            hydration: 'required',
        });
        await Promise.all([page('any'), page('any'), page('needs_attention')]);
        expect(physicalBatches).toEqual([[id]]);
        expect(storage.getState().sessionListRowsByServerId[scope.serverId]?.[id]?.id).toBe(id);
    });

    it('places a socket-created Session from its exact batch without reading the Home list', async () => {
        const id = 'socket-created-session-placement';
        const row = {
            ...createPlainSessionCurrentProjectionRecordFixture({ id, seq: 1, active: true, updatedAt: 2 }),
            viewer: createSessionViewerFixture({ relevance: { relevant: true, reasons: ['owned_by_me'] } }),
        };
        const batches: string[][] = [];
        const listReads: string[] = [];
        await restoreTestAccount({ connectedSocket: true, onRequest: path => {
            if (path === '/v2/sessions' || path === '/v2/sessions/active' || path === '/v2/sessions/query') listReads.push(path);
        }, physicalRequest: (url, init) => {
            if (new URL(url).pathname === '/v2/sessions/read-batch') {
                const input = SessionReadBatchRequestV1Schema.parse(JSON.parse(String(init?.body)));
                batches.push(input.sessionIds);
            }
            return undefined;
        }, runtimeRequest: path => path === `/v2/sessions/${id}`
            ? jsonResponse({ session: row, observationCursor: 2 }) : undefined });
        if (!syncRuntime || !account) throw new Error('Expected restored Sync');
        const serverId = account.serverId;
        const runtime = syncRuntime as unknown as {
            hydrateSessionFromSocketUpdate(sessionId: string, reason: 'socket-new-session-reconcile', sourceServerId: string): Promise<void>;
        };
        const { storage } = await import('./domains/state/storage');
        batches.length = 0;
        listReads.length = 0;

        await runtime.hydrateSessionFromSocketUpdate(id, 'socket-new-session-reconcile', serverId);

        expect(storage.getState().sessions[id]).toMatchObject({ id, serverId });
        expect(storage.getState().ordinarySessionListMembershipByServerId[serverId]).toContain(id);
        expect(batches).toEqual([[id]]);
        expect(listReads).toEqual([]);
    });

    it('shares the set reader and admitted identity when a change page requires list-membership repair', async () => {
        const ids = Array.from({ length: 12 }, (_, index) => `coldhome-repair-${index}`).sort();
        const physicalBatches: string[][] = [];
        let currentnessReads = 0;
        await restoreTestAccount({ connectedSocket: true, onRequest: path => {
            if (path === '/v1/account/encryption/currentness') currentnessReads++;
        }, physicalRequest: (url, init) => {
            if (new URL(url).pathname === '/v2/sessions/read-batch') {
                const input = SessionReadBatchRequestV1Schema.parse(JSON.parse(String(init?.body)));
                if (input.sessionIds.some(id => ids.includes(id))) physicalBatches.push(input.sessionIds);
            }
            return undefined;
        } });
        domainHttp.mockImplementation(async ({ url }) => {
            const id = new URL(url).pathname.split('/').at(-1)!;
            return ids.includes(id) ? jsonResponse({ session: createPlainSessionCurrentProjectionRecordFixture({ id }) })
                : Response.json({}, { status: 404 });
        });
        // These are absent from the admitted membership, so the real planner
        // selects list repair followed by exact changed-row projections.
        changesResponse.mockResolvedValueOnce({
            changes: ids.map((entityId, index) => ({ cursor: index + 1, changedAt: 1, kind: 'session', entityId })),
            nextCursor: ids.length,
        });
        const runtime = syncRuntime as unknown as SyncAccountChangeCatchUpHarness;
        const before = currentnessReads;
        await expect(runtime.resumeViaChanges({ accountId: ACCOUNT_ID })).resolves.toMatchObject({ status: 'ok' });
        expect(runtime.changesCursor).toBe(String(ids.length));
        expect(physicalBatches).toEqual([ids]);
        expect(currentnessReads - before).toBe(0);
        const { storage } = await import('./domains/state/storage');
        const { getActiveServerAccountScope } = await import('./domains/scope/activeServerAccountScope');
        const scope = getActiveServerAccountScope();
        if (!scope) throw new Error('Expected restored Account scope');
        for (const id of ids) {
            expect(storage.getState().sessionListRowsByServerId[scope.serverId]?.[id]).toBeDefined();
            expect(storage.getState().sessions[id]).toBeUndefined();
        }
    });
});
