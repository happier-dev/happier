// Load the Account fixture before modules that depend on its platform boundaries.
import { ACCOUNT_TOKEN, type SyncAccountChangeWakeSchedulingHarness, account, changesResponse, configureNextTestSocket, jsonResponse, restoreTestAccount, sockets, syncRuntime } from './accountChangeCatchUpTestFixture';
import { describe, expect, it, vi } from 'vitest';
import type { Socket } from 'socket.io-client';
import { createPlainSessionCurrentProjectionRecordFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';

describe('sync AccountChange catch-up projection · Session socket handover', () => {
    it('coalesces socket hints and paces refused or unapplied feed pages without delaying a healthy wake', async () => {
        const { storage } = await import('./domains/state/storage');
        const { PROJECT_ACCOUNT_ROWS_KV_PREFIX_V1 } = await import('@happier-dev/protocol/projects/projectAccountRowsV1');
        const { loadSyncTuning } = await import('@/sync/runtime/syncTuning');
        const { createDeferred } = await import('@/dev/testkit/hooks/createDeferred');
        const { clearRouteAnchorSessionId, markSessionSurfaceHidden, markSessionSurfaceVisible, setRouteAnchorSessionId } =
            await import('./domains/session/sessionSurfaceVisibility');
        const firstPage = createDeferred<Response>();
        const sessionId = 'feed-paced-live-transcript';
        const reads: { after: number; at: number }[] = [];
        const empty = (nextCursor: number) => Response.json({ changes: [], nextCursor });
        let answer: ((after: number) => Response | Promise<Response>) | undefined;
        let messageReads = 0;
        await restoreTestAccount({
            connectedSocket: true,
            runtimeRequest: (path) => {
                if (path === '/v2/sessions/' + sessionId) {
                    return jsonResponse({ session: createPlainSessionCurrentProjectionRecordFixture({ id: sessionId, seq: 0 }) });
                }
                if (path === '/v1/sessions/' + sessionId + '/messages') {
                    messageReads++;
                    return jsonResponse({ messages: [], hasMore: false });
                }
                if (path === '/v1/sessions/' + sessionId + '/turns') {
                    return jsonResponse({ v: 1, sessionId, updatedAt: 1, turns: [] });
                }
                return undefined;
            },
            physicalRequest: (input) => {
                const url = new URL(input);
                if (!answer || url.pathname !== '/v2/changes') return undefined;
                const after = Number(url.searchParams.get('after'));
                reads.push({ after, at: Date.now() });
                return Promise.resolve(answer(after));
            },
        });
        if (!account || !syncRuntime) throw new Error('Expected the restored Account');
        const { serverId } = account;
        const sync = syncRuntime;
        const runtime = sync as unknown as SyncAccountChangeWakeSchedulingHarness;
        const socket = sockets.findLast(socket => socket.connected && socket.listenersAny().length > 0);
        if (!socket) throw new Error('Expected the connected transport');
        const send = (update: unknown) => {
            for (const listener of socket.listenersAny()) listener('update', update);
        };
        setRouteAnchorSessionId(sessionId, serverId);
        markSessionSurfaceVisible(sessionId, serverId);
        try {
            await expect(sync.ensureSessionVisibleForMessageRoute(sessionId, {
                serverId: serverId, hydrateMessages: true, includeTurnsProjection: true,
            })).resolves.toMatchObject({ kind: 'available', sessionId });
            const wake = (seq: number) => send({
                id: `feed-wake-${seq}`, seq, createdAt: seq, body: { t: 'account-change' },
            });
            const join = async () => { await runtime.resumeInFlight?.catch(() => undefined); };
            const flush = async (count: number) => vi.waitFor(() => expect(reads.length).toBeGreaterThanOrEqual(count), { timeout: 3_000, interval: 10 });
            await join();
            expect(runtime.changesCursor).toBe('0');
            answer = () => reads.length === 1 ? firstPage.promise : empty(12);
            wake(1);
            await flush(1);
            const burst = join();
            for (let seq = 2; seq <= 12; seq++) wake(seq);
            firstPage.resolve(empty(0));
            await burst;
            await flush(2);
            await join();
            expect.soft(reads.map(read => read.after), 'one healthy read and one trailing read').toEqual([0, 0]);

            reads.length = 0;
            let blockedAt = 0;
            const blockedChange = { cursor: 13, changedAt: 13, kind: 'account',
                entityId: `${PROJECT_ACCOUNT_ROWS_KV_PREFIX_V1}unrecognized`, hint: null };
            answer = () => {
                if (reads.length !== 1) return empty(14);
                blockedAt = Date.now();
                return Response.json({ changes: [blockedChange], nextCursor: 13 });
            };
            expect(storage.getState().syncError).toBeNull();
            wake(13);
            await flush(1);
            await join();
            expect.soft(storage.getState().syncError, 'a blocked page does not mark the Home unavailable').toBeNull();
            wake(14);
            await flush(2);
            await join();
            expect.soft(reads.map(read => read.after), 'unapplied page retains the safe cursor').toEqual([12, 12]);
            const blockedDelay = reads[1]!.at - blockedAt;
            expect.soft(blockedDelay, 'unapplied page uses the existing sync retry floor')
                .toBeGreaterThanOrEqual(loadSyncTuning().invalidateSyncBackoffMinDelayMs);

            reads.length = 0;
            let refusedAt = 0;
            answer = () => {
                if (reads.length !== 1) return empty(22);
                refusedAt = Date.now();
                return new Response(null, { status: 429, headers: { 'Retry-After': '1' } });
            };
            wake(19);
            await flush(1);
            await join();
            wake(20);
            let deliveredAt: number | undefined;
            const messageReadsBeforePush = messageReads;
            const stop = storage.subscribe(state => {
                const messages = Object.values(state.sessionMessages[sessionId]?.messagesById ?? {});
                if (messages.some(message => message.kind === 'user-text' && message.text === 'Live message')) {
                    deliveredAt ??= Date.now();
                }
            });
            const sentAt = Date.now();
            send({
                id: 'feed-live-delivery', seq: 21, createdAt: 21,
                body: { t: 'new-message', sid: sessionId, delivery: 'full', message: {
                    id: 'feed-live-message', seq: 1, localId: null, createdAt: 1, updatedAt: 1,
                    content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'Live message' } } },
                } },
            });
            try {
                await vi.waitFor(() => expect(deliveredAt).toBeDefined(), { timeout: 1_000, interval: 10 }).catch(() => undefined);
            } finally { stop(); }
            const messageLatency = deliveredAt === undefined ? null : deliveredAt - sentAt;
            expect.soft(messageLatency, 'live socket content arrives during the retry wait').toBeLessThan(1_000);
            expect.soft(messageReads, 'live delivery needs no transcript read').toBe(messageReadsBeforePush);
            await flush(2);
            await join();
            expect.soft(reads.map(read => read.after), '429 retains the applied cursor').toEqual([14, 14]);
            const refusedDelay = reads[1]!.at - refusedAt;
            expect.soft(refusedDelay, 'Retry-After from Home').toBeGreaterThanOrEqual(1_000);

            reads.length = 0;
            const freshWakeAt = Date.now();
            answer = () => empty(23);
            wake(24);
            await flush(1);
            await join();
            const healthyLatency = reads[0]!.at - freshWakeAt;
            console.info(JSON.stringify({ healthyWakeToReadMs: healthyLatency, refusalToReadMs: refusedDelay,
                blockedToReadMs: blockedDelay, socketToTranscriptMs: messageLatency, finalHealthyReads: reads.length }));
            expect.soft(reads.map(read => read.after), 'new healthy wake needs one immediate read').toEqual([22]);
        } finally {
            firstPage.resolve(empty(0));
            markSessionSurfaceHidden(sessionId, serverId);
            clearRouteAnchorSessionId(sessionId);
        }
    }, 10_000);

    it('replays a durable outbox row once when reconnect joins a rate-limited feed wake', async () => {
        const { getActiveServerAccountScope } = await import('./domains/scope/activeServerAccountScope');
        const { loadPendingOutboxForSession, savePendingOutboxMessage } = await import('./domains/state/pendingOutboxPersistence');
        const { createRootLayoutFeaturesResponse } = await import('@/dev/testkit/fixtures/featureFixtures');
        const sessionId = 'outbox-during-changes-wait';
        const localId = 'outbox-on-reconnect';
        const rawRecord = { role: 'user' as const, content: { type: 'text' as const, text: 'Send after reconnect' }, meta: {} };
        const content = { t: 'plain', v: rawRecord };
        const pendingPath = `/v2/sessions/${sessionId}/pending`;
        const feedReads: number[] = [];
        const posted: Array<{ at: number; body: unknown }> = [];
        let armed = false;
        await restoreTestAccount({
            connectedSocket: true,
            physicalRequest: (url, init) => {
                const { pathname } = new URL(url);
                if (pathname === '/v1/features' || pathname === '/v1/features/authenticated') {
                    return Promise.resolve(jsonResponse(createRootLayoutFeaturesResponse({
                        capabilities: { session: { pendingInput: { protocolVersion: 1 } } },
                    })));
                }
                if (pathname === pendingPath) {
                    if (init?.method !== 'POST') return Promise.resolve(jsonResponse({ pending: [], pendingVersion: 0 }));
                    posted.push({ at: Date.now(), body: JSON.parse(String(init.body)) });
                    return Promise.resolve(jsonResponse({ pending: { localId }, requestedAction: { v: 1, kind: 'enqueue' } }));
                }
                if (pathname !== '/v2/changes' || !armed) return undefined;
                feedReads.push(Date.now());
                return Promise.resolve(feedReads.length === 1
                    ? new Response(null, { status: 429, headers: { 'Retry-After': '4' } })
                    : jsonResponse({ changes: [], nextCursor: 2 }));
            },
            runtimeRequest: path => path === `/v2/sessions/${sessionId}`
                ? jsonResponse({ session: createPlainSessionCurrentProjectionRecordFixture({ id: sessionId, seq: 0 }) })
                : path === `/v1/sessions/${sessionId}/messages` ? jsonResponse({ messages: [], hasMore: false }) : undefined,
        });
        const sync = syncRuntime as unknown as SyncAccountChangeWakeSchedulingHarness;
        const scope = getActiveServerAccountScope();
        if (!scope) throw new Error('Expected the active Account');
        expect(await savePendingOutboxMessage({
            sessionId, localId, createdAt: 1, text: rawRecord.content.text, rawRecord,
            request: { v: 1, body: JSON.stringify({ localId, content, messageRole: 'user' }) },
        }, scope)).toMatchObject({ localId, operation: 'enqueue' });
        const wake = (seq: number) => sync.handleUpdate({
            id: `outbox-feed-wake-${seq}`, seq, createdAt: seq, body: { t: 'account-change' },
        });
        armed = true;
        await wake(1);
        await vi.waitFor(() => expect(feedReads).toHaveLength(1));
        await sync.resumeInFlight?.catch(() => undefined);

        await wake(2);
        const waitingFeed = sync.resumeInFlight;
        expect(waitingFeed).not.toBeNull();
        const reconnect = sync.resumeSync('socket-reconnect');
        await vi.waitFor(async () => {
            expect(posted).toHaveLength(1);
            expect(await loadPendingOutboxForSession(sessionId, scope)).toEqual([]);
        }, { timeout: 3_000 }).catch(() => undefined);
        const sentBeforeFeedContinued = posted.length === 1 && feedReads.length === 1;
        await reconnect;
        expect(sentBeforeFeedContinued).toBe(true);
        expect(posted.map(row => row.body)).toEqual([expect.objectContaining({ localId, content })]);
        expect(feedReads).toHaveLength(2);
        expect(posted[0]!.at).toBeLessThan(feedReads[1]!);
        expect(await loadPendingOutboxForSession(sessionId, scope)).toEqual([]);
        console.info(JSON.stringify({ replayPosts: posted.length, replayBeforeFeedMs: feedReads[1]! - posted[0]!.at }));
    }, 10_000);

    it('honors a snapshot cursor refusal before retrying either feed endpoint', async () => {
        const { createDeferred } = await import('@/dev/testkit/hooks/createDeferred');
        const cursorRefusal = createDeferred<Response>();
        const requests: { path: string; at: number }[] = [];
        let armed = false;
        let pageReads = 0;
        let cursorReads = 0;
        await restoreTestAccount({
            connectedSocket: true,
            physicalRequest: (url) => {
                const { pathname } = new URL(url);
                if (!armed || (pathname !== '/v2/cursor' && pathname !== '/v2/changes')) return undefined;
                requests.push({ path: pathname, at: Date.now() });
                if (pathname === '/v2/cursor') {
                    return ++cursorReads === 1
                        ? cursorRefusal.promise
                        : Promise.resolve(jsonResponse({ cursor: 12, changesFloor: 0 }));
                }
                return Promise.resolve(++pageReads <= 2
                    ? Response.json({ error: 'cursor-gone', currentCursor: 12 }, { status: 410 })
                    : jsonResponse({ changes: [], nextCursor: 12 }));
            },
        });
        const sync = syncRuntime as unknown as SyncAccountChangeWakeSchedulingHarness;
        const wake = (seq: number) => sync.handleUpdate({
            id: `snapshot-cursor-wake-${seq}`, seq, createdAt: seq, body: { t: 'account-change' },
        });
        armed = true;
        await wake(11);
        await vi.waitFor(() => expect(cursorReads).toBe(1));
        const firstResume = sync.resumeInFlight;
        const refusedAt = Date.now();
        cursorRefusal.resolve(new Response(null, { status: 429, headers: { 'Retry-After': '1' } }));
        await expect(firstResume).rejects.toMatchObject({ kind: 'server', status: 429 });
        expect(sync.changesCursor).toBe('0');
        await wake(12);
        await vi.waitFor(() => expect(sync.changesCursor).toBe('12'), { timeout: 3_000 });
        await sync.resumeInFlight;
        expect(requests.map(({ path }) => path)).toEqual([
            '/v2/changes', '/v2/cursor', '/v2/changes', '/v2/cursor', '/v2/changes',
        ]);
        const refusedDelay = requests[2]!.at - refusedAt;
        console.info(JSON.stringify({ cursorRefusalToNextReadMs: refusedDelay }));
        expect(refusedDelay).toBeGreaterThanOrEqual(1_000);
    });

    it('applies each Session message once and resumes Changes from the retained cursor during socket handover', async () => {
        const { apiSocket } = await import('./api/session/apiSocket');
        const { storage } = await import('./domains/state/storage');
        const { clearRouteAnchorSessionId, markSessionSurfaceHidden, markSessionSurfaceVisible, setRouteAnchorSessionId } =
            await import('./domains/session/sessionSurfaceVisibility');
        const { createDeferred } = await import('@/dev/testkit/hooks/createDeferred');
        const sessionId = 'resume-handoff-transcript';
        const oldPing = createDeferred<Record<string, never>>();
        const newPing = createDeferred<Record<string, never>>();
        const candidateDials = createDeferred<Socket>();
        const rows = [1, 2, 3].map(seq => ({
            id: 'resume-message-' + seq, seq, localId: null, createdAt: seq, updatedAt: seq,
            content: { t: 'plain' as const, v: { role: 'user', content: { type: 'text', text: 'Message ' + seq } } },
        }));
        let head = 0;
        const changesAfter: string[] = [];
        await restoreTestAccount({
            connectedSocket: true,
            runtimeRequest: (path) => {
                if (path === '/v2/sessions/' + sessionId) {
                    return jsonResponse({ session: createPlainSessionCurrentProjectionRecordFixture({ id: sessionId, seq: head }) });
                }
                if (path === '/v1/sessions/' + sessionId + '/messages') {
                    return jsonResponse({ messages: rows.slice(0, head), hasMore: false });
                }
                if (path === '/v1/sessions/' + sessionId + '/turns') {
                    return jsonResponse({ v: 1, sessionId, updatedAt: 1, turns: [] });
                }
                return undefined;
            },
        });
        if (!account || !syncRuntime) throw new Error('Expected the restored Account');
        const { serverId } = account;
        const sync = syncRuntime;
        const state = sync as unknown as SyncAccountChangeWakeSchedulingHarness;
        const incumbent = sockets.findLast(socket => socket.connected && socket.listenersAny().length > 0);
        if (!incumbent) throw new Error('Expected the incumbent transport');
        const send = (socket: Socket, index: number) => {
            for (const listener of socket.listenersAny()) {
                listener('update', { id: 'resume-delivery-' + index, seq: index + 1, createdAt: index + 1,
                    body: { t: 'new-message', sid: sessionId, delivery: 'full', message: rows[index] } });
            }
        };
        const delivered: string[] = [];
        const incumbentListenersDuringDelivery: number[] = [];
        const stop = apiSocket.onMessage('update', (update) => {
            const id = (update as { id?: string }).id;
            if (id?.startsWith('resume-delivery-')) {
                delivered.push(id);
                incumbentListenersDuringDelivery.push(incumbent.listenersAny().length);
            }
        });
        const transcript = () => Object.values(storage.getState().sessionMessages[sessionId]?.messagesById ?? {})
            .flatMap(message => message.kind === 'user-text' ? [message.text] : []).sort();
        setRouteAnchorSessionId(sessionId, serverId);
        markSessionSurfaceVisible(sessionId, serverId);
        try {
            await expect(sync.ensureSessionVisibleForMessageRoute(sessionId, {
                serverId, hydrateMessages: true, includeTurnsProjection: true,
            })).resolves.toMatchObject({ kind: 'available', sessionId });
            expect(state.changesCursor).toBe('0');
            changesResponse.mockImplementation(async ({ url }: { url: string }) => {
                const after = new URL(url).searchParams.get('after') ?? '';
                changesAfter.push(after);
                return { changes: after === '0' ? [{ cursor: 2, kind: 'session', entityId: sessionId, changedAt: 2 }] : [],
                    nextCursor: 2 };
            });
            const incumbentEmit = incumbent.emitWithAck.bind(incumbent);
            vi.spyOn(incumbent, 'emitWithAck').mockImplementation((event, ...args) =>
                event === 'ping' ? oldPing.promise : incumbentEmit(event, ...args));
            configureNextTestSocket(socket => {
                const emit = socket.emitWithAck.bind(socket);
                vi.spyOn(socket, 'emitWithAck').mockImplementation((event, ...args) =>
                    event === 'ping' ? newPing.promise : emit(event, ...args));
                candidateDials.resolve(socket);
            });
            apiSocket.connect({ verifyExisting: true });
            const candidate = await candidateDials.promise;
            head = 1;
            send(incumbent, 0);
            send(candidate, 0);
            await waitForHomeGovernance(() => expect(transcript()).toEqual(['Message 1']));
            head = 2;
            send(candidate, 1);
            expect(delivered).toEqual(['resume-delivery-0']);
            expect(state.changesCursor).toBe('0');

            const handovers: number[] = [];
            const stopReconnect = apiSocket.onReconnected(() => { handovers.push(incumbent.listenersAny().length); });
            try {
                newPing.resolve({});
                await waitForHomeGovernance(() => expect(state.changesCursor).toBe('2'));
                expect(handovers).toEqual([0]);
                expect(changesAfter[0]).toBe('0');
                await waitForHomeGovernance(() => expect(transcript()).toEqual(['Message 1', 'Message 2']));
                send(incumbent, 1);
                head = 3;
                send(candidate, 2);
                expect(delivered).toEqual(['resume-delivery-0', 'resume-delivery-2']);
                expect(incumbentListenersDuringDelivery).toEqual([1, 0]);
                await waitForHomeGovernance(() => expect(transcript()).toEqual(['Message 1', 'Message 2', 'Message 3']));
            } finally { stopReconnect(); }
        } finally {
            configureNextTestSocket(undefined);
            stop();
            markSessionSurfaceHidden(sessionId, serverId);
            clearRouteAnchorSessionId(sessionId);
        }
    });
});
