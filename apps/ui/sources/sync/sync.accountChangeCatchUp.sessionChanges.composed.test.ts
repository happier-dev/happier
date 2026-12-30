import { createPredecessorSessionOwnerWriteContentFixture } from '@/dev/testkit/fixtures/sessionDisplayFixtures';
// Load the Account fixture before modules that depend on its platform boundaries.
import { ACCOUNT_ID, ACCOUNT_TOKEN, type SyncAccountChangeCatchUpHarness, type SyncAccountChangeWakeSchedulingHarness, account, changesResponse, domainHttp, jsonResponse, restoreTestAccount, syncRuntime } from './accountChangeCatchUpTestFixture';
import { describe, expect, it, vi } from 'vitest';
import { createPlainSessionCurrentProjectionRecordFixture, createSessionViewerFixture } from '@/dev/testkit/fixtures/sessionFixtures';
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
        await expect(runtime.resumeViaChanges({ accountId: ACCOUNT_ID, waitController: new AbortController() })).resolves.toMatchObject({ status: 'ok' });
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

    it('refreshes only visible Session previews whose rows advanced during catch-up', async () => {
        const [changed, unchanged, hidden] = ['displayed-new', 'displayed-steady', 'outside-viewport'] as const;
        const ids = [changed, unchanged, hidden];
        const rows = new Map<string, ReturnType<typeof createPlainSessionCurrentProjectionRecordFixture>>(
            ids.map(id => [id, createPlainSessionCurrentProjectionRecordFixture({ id, seq: 1, updatedAt: 10 })]),
        );
        const texts = new Map<string, string>(ids.map(id => [id, `Initial ${id}`]));
        const previewRequests: string[][] = [];
        await restoreTestAccount({
            connectedSocket: true,
            runtimeRequest: path => {
                const row = rows.get(path.slice('/v2/sessions/'.length));
                return path.startsWith('/v2/sessions/') && row ? jsonResponse({
                    session: { ...row, viewer: createSessionViewerFixture({ relevance: { relevant: true, reasons: ['owned_by_me'] } }) },
                }) : undefined;
            },
            physicalRequest: (url, init) => {
                if (new URL(url).pathname !== '/v2/sessions/read-batch') return undefined;
                const request = SessionReadBatchRequestV1Schema.parse(JSON.parse(String(init?.body)));
                if (!request.latestMessageOnly) return undefined;
                expect(request).toMatchObject({ includeSnapshot: false, includeMessages: true });
                previewRequests.push(request.sessionIds);
                return Promise.resolve(jsonResponse({ results: request.sessionIds.map(sessionId => {
                    const row = rows.get(sessionId)!;
                    return { sessionId, messages: { status: 200, body: { messages: [{
                        id: `${sessionId}-${row.seq}`, seq: row.seq, createdAt: row.updatedAt,
                        messageRole: 'user',
                        content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: texts.get(sessionId) } } },
                    }], hasMore: false } } };
                }) }));
            },
        });
        if (!syncRuntime || !account) throw new Error('Expected restored Sync');
        const { serverId } = account;
        const runtime = syncRuntime as unknown as SyncAccountChangeCatchUpHarness & {
            refreshListedSessionRows(serverId: string, sessionIds: readonly string[]): Promise<void>;
        };
        const { readSessionListLatestMessage, replaceSessionListLatestMessageViewport } = await import('./runtime/sessionListLatestMessage');
        const { storage } = await import('./domains/state/storage');
        const viewport = 'reconnecting-session-list';
        const visible = [changed, unchanged].map(sessionId => ({ serverId, sessionId }));
        try {
            await runtime.refreshListedSessionRows(serverId, ids);
            await syncRuntime.readSessionListLatestMessages(replaceSessionListLatestMessageViewport(viewport, visible), null);
            expect(previewRequests).toEqual([[changed, unchanged]]);
            expect(visible.map(readSessionListLatestMessage)).toEqual([`Initial ${changed}`, `Initial ${unchanged}`]);

            for (const id of [changed, hidden]) {
                rows.set(id, { ...rows.get(id)!, seq: 2, updatedAt: 20 });
                texts.set(id, `New ${id}`);
            }
            changesResponse.mockResolvedValueOnce({
                changes: ids.map((entityId, index) => {
                    const { seq } = rows.get(entityId)!;
                    return { cursor: index + 1, kind: 'session', entityId, changedAt: 20, hint: { lastMessageSeq: seq, lastMessageId: `${entityId}-${seq}` } };
                }),
                nextCursor: ids.length,
            });
            await expect(runtime.resumeViaChanges({ accountId: ACCOUNT_ID, waitController: new AbortController() })).resolves.toMatchObject({ status: 'ok' });
            expect(storage.getState().sessionListRowsByServerId[serverId]?.[changed]?.seq).toBe(2);

            await vi.waitFor(() => {
                expect(visible.map(readSessionListLatestMessage)).toEqual([`New ${changed}`, `Initial ${unchanged}`]);
                expect(previewRequests).toEqual([[changed, unchanged], [changed]]);
            });

            replaceSessionListLatestMessageViewport(viewport, [], true, { retainDeparted: true });
            await syncRuntime.readSessionListLatestMessages(replaceSessionListLatestMessageViewport(viewport, visible), null);
            expect(visible.map(readSessionListLatestMessage)).toEqual([`New ${changed}`, `Initial ${unchanged}`]);
            expect(previewRequests).toEqual([[changed, unchanged], [changed]]);
        } finally {
            replaceSessionListLatestMessageViewport(viewport, []);
        }
    });

    it('keeps a live Session preview when its viewport returns', async () => {
        const id = 'live-preview-session';
        const row = {
            ...createPlainSessionCurrentProjectionRecordFixture({ id, seq: 1, updatedAt: 10 }),
            viewer: createSessionViewerFixture({ relevance: { relevant: true, reasons: ['owned_by_me'] } }),
        };
        const message = (seq: number, createdAt: number, text: string) => ({
            id: `live-message-${seq}`, seq, createdAt, updatedAt: createdAt, localId: null, messageRole: 'user' as const,
            attentionImpact: { affectsUnread: true, affectsMeaningfulActivity: true },
            content: { t: 'plain' as const, v: { role: 'user', content: { type: 'text', text } } },
        });
        let latest = message(1, 10, 'Initial preview');
        const previewRequests: string[][] = [];
        await restoreTestAccount({
            connectedSocket: true,
            runtimeRequest: path => path === `/v2/sessions/${id}` ? jsonResponse({ session: row }) : undefined,
            physicalRequest: (url, init) => {
                if (new URL(url).pathname !== '/v2/sessions/read-batch') return undefined;
                const request = SessionReadBatchRequestV1Schema.parse(JSON.parse(String(init?.body)));
                if (!request.latestMessageOnly) return undefined;
                previewRequests.push(request.sessionIds);
                return Promise.resolve(jsonResponse({ results: [{ sessionId: id,
                    messages: { status: 200, body: { messages: [latest], hasMore: false } },
                }] }));
            },
        });
        if (!syncRuntime || !account) throw new Error('Expected restored Sync');
        const { serverId } = account;
        const runtime = syncRuntime as unknown as SyncAccountChangeWakeSchedulingHarness & {
            refreshListedSessionRows(serverId: string, sessionIds: readonly string[]): Promise<void>;
        };
        const { readSessionListLatestMessage, replaceSessionListLatestMessageViewport } = await import('./runtime/sessionListLatestMessage');
        const { retainVisibleSessionListSurfaces } = await import('./domains/session/sessionSurfaceVisibility');
        const { storage } = await import('./domains/state/storage');
        const viewport = 'live-preview-viewport';
        const address = { serverId, sessionId: id };
        const release = retainVisibleSessionListSurfaces([address]);
        try {
            await runtime.refreshListedSessionRows(serverId, [id]);
            await syncRuntime.readSessionListLatestMessages(replaceSessionListLatestMessageViewport(viewport, [address]), null);
            expect(previewRequests).toEqual([[id]]);
            expect(readSessionListLatestMessage(address)).toBe('Initial preview');

            latest = message(2, 20, 'Live preview');
            await runtime.handleUpdate({ id: 'live-preview-update', seq: 2, createdAt: 20,
                body: { t: 'new-message', sid: id, delivery: 'full', message: latest },
            } satisfies import('./api/types/apiTypes').ApiUpdateContainer);
            await vi.waitFor(() => {
                expect(storage.getState().sessionListRowsByServerId[serverId]?.[id]).toMatchObject({ seq: 2, updatedAt: 20 });
            });
            expect(readSessionListLatestMessage(address)).toBe('Live preview');

            replaceSessionListLatestMessageViewport(viewport, [], true, { retainDeparted: true });
            await syncRuntime.readSessionListLatestMessages(replaceSessionListLatestMessageViewport(viewport, [address]), null);
            expect(readSessionListLatestMessage(address)).toBe('Live preview');
            expect(previewRequests).toEqual([[id]]);
        } finally {
            replaceSessionListLatestMessageViewport(viewport, []);
            release();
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
        await expect(runtime.resumeViaChanges({ accountId: ACCOUNT_ID, waitController: new AbortController() })).resolves.toMatchObject({ status: 'ok' });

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

    it('refreshes a filtered archive when an exact row has moved into it', async () => {
        const ids = ['tagged-first', 'tagged-second'];
        const unloaded = 'beyond-the-loaded-pages';
        const rows = new Map([...ids, unloaded].map(id => [id, {
            ...createPlainSessionCurrentProjectionRecordFixture({ id, seq: 1, updatedAt: 10 }),
            viewer: createSessionViewerFixture({ relevance: { relevant: true, reasons: ['owned_by_me'] } }),
        }]));
        await restoreTestAccount({ connectedSocket: true, runtimeRequest: path => {
            const row = rows.get(path.slice('/v2/sessions/'.length));
            return path.startsWith('/v2/sessions/') && row ? jsonResponse({ session: row }) : undefined;
        } });
        if (!syncRuntime || !account) throw new Error('Expected restored Sync');
        const { serverId } = account;
        const runtime = syncRuntime as unknown as SyncAccountChangeCatchUpHarness & {
            refreshListedSessionRows(serverId: string, sessionIds: readonly string[]): Promise<void>;
        };
        const { storage } = await import('./domains/state/storage');
        const { createSessionListQueryHomeController } = await import('./domains/session/listing/sessionListQueryController');
        const { subscribeSessionListQueryHomeInvalidation } = await import('./domains/session/listing/sessionListQueryInvalidation');
        const fetchPage = vi.fn(async () => ({
            sessionIds: [...ids, unloaded].filter(id => rows.get(id)?.archivedAt != null),
            nextCursor: null, hasNext: false, attentionNextCursor: null, attentionHasNext: false, current: true, source: 'v2' as const,
        }));
        const controller = createSessionListQueryHomeController({ serverId, fetchPage });
        const unsubscribe = subscribeSessionListQueryHomeInvalidation(() => new Map([[serverId, controller]]));
        const consume = async (changes: ApiChangeEntry[]) => {
            changesResponse.mockResolvedValueOnce({ changes, nextCursor: changes.at(-1)!.cursor });
            await expect(runtime.resumeViaChanges({ accountId: ACCOUNT_ID, waitController: new AbortController() })).resolves.toMatchObject({ status: 'ok' });
        };
        const id = ids[0]!;
        try {
            await runtime.refreshListedSessionRows(serverId, ids);
            await controller.update({ query: {
                v: 1, storage: 'archived', scope: 'all_accessible', includeInactive: true, includeAttention: false,
                attention: 'any', audiences: { include: [], exclude: [] }, tagIds: { include: ['research'], exclude: [] }, limit: 10,
            }, selected: true, online: true, supported: true });
            expect(controller.getSnapshot().addresses).toEqual([]);

            await consume([{ cursor: 1, kind: 'session', entityId: id, changedAt: 10, hint: { lastViewedSessionSeq: 1 } }]);
            expect(fetchPage).toHaveBeenCalledTimes(1);

            for (let page = 0; page < 20; page++) {
                const seq = page + 2;
                const cursor = 3 + page * 4;
                const changes = ids.map((entityId, index): ApiChangeEntry => {
                    rows.set(entityId, { ...rows.get(entityId)!, seq, updatedAt: seq + 10 });
                    return { cursor: cursor + index * 2, kind: 'session', entityId, changedAt: seq + 10,
                        hint: { lastMessageSeq: seq, lastMessageId: `${entityId}-${seq}` } };
                });
                await consume(changes);
            }
            expect(fetchPage).toHaveBeenCalledTimes(1);

            rows.set(id, { ...rows.get(id)!, archivedAt: 40, updatedAt: 40 });
            await consume([{ cursor: 83, kind: 'session', entityId: id, changedAt: 40, hint: { lastViewedSessionSeq: 21 } }]);
            expect(storage.getState().sessionListRowsByServerId[serverId]?.[id]?.archivedAt).toBe(40);
            expect(fetchPage).toHaveBeenCalledTimes(2);
            expect(controller.getSnapshot().addresses.map(address => address.sessionId)).toEqual([id]);

            expect(storage.getState().sessionListRowsByServerId[serverId]?.[unloaded]).toBeUndefined();
            rows.set(unloaded, { ...rows.get(unloaded)!, archivedAt: 50, updatedAt: 50 });
            await consume([{ cursor: 85, kind: 'session', entityId: unloaded, changedAt: 50, hint: { lastViewedSessionSeq: 1 } }]);
            expect(storage.getState().sessionListRowsByServerId[serverId]?.[unloaded]?.archivedAt).toBe(50);
            expect(fetchPage).toHaveBeenCalledTimes(3);
            expect(controller.getSnapshot().addresses.map(address => address.sessionId)).toEqual([id, unloaded]);

            await consume([{ cursor: 87, kind: 'session', entityId: unloaded, changedAt: 51, hint: { lastViewedSessionSeq: 1 } }]);
            expect(fetchPage).toHaveBeenCalledTimes(3);
        } finally {
            unsubscribe();
            controller.dispose();
        }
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
        await expect(runtime.resumeViaChanges({ accountId: ACCOUNT_ID, waitController: new AbortController() })).resolves.toMatchObject({ status: 'ok' });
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
