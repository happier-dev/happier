// Load the Account fixture before modules that depend on its platform boundaries.
import { ACCOUNT_ID, type SyncAccountChangeCatchUpHarness, account, changesResponse, domainHttp, jsonResponse, restoreTestAccount, syncRuntime } from './accountChangeCatchUpTestFixture';
import { describe, expect, it, vi } from 'vitest';
import { deriveMessageReactionEqualityTokenV1 } from '@happier-dev/protocol/expressions/reactionEqualityV1';
import type { ReactionFactV1 } from '@happier-dev/protocol/expressions/reactionsV1';
import { createPlainSessionCurrentProjectionRecordFixture, createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';

describe('sync AccountChange catch-up projection · messages changed while the Home was away', () => {
    const id = 'revised-while-away';
    type Row = Readonly<{ seq: number; text: string; updatedAt: number; fromAgent?: true;
        reactions?: readonly ReactionFactV1[];
        /** The Agent's own id for this text while it streams; the Home gives the stored row another one. */
        segment?: Readonly<{ localId: string; state: 'streaming' | 'complete' }> }>;
    const wireRow = (row: Row) => ({
        id: `m${row.seq}`, seq: row.seq, localId: row.segment?.localId ?? null, sidechainId: null, createdAt: row.seq, updatedAt: row.updatedAt,
        ...(row.reactions ? { reactions: row.reactions } : {}),
        content: { t: 'plain' as const, v: row.fromAgent
            ? { role: 'agent', content: { type: 'acp', agentId: 'test-agent', data: { type: 'message', message: row.text } },
                ...(row.segment ? { meta: { happierStreamSegmentV1: { v: 1, segmentKind: 'assistant', segmentLocalId: row.segment.localId,
                    segmentState: row.segment.state, updatedAtMs: row.updatedAt } } } : {}) }
            : { role: 'user', content: { type: 'text', text: row.text } } },
    });
    type Runtime = SyncAccountChangeCatchUpHarness & Readonly<{
        refreshSessionMessages(sessionId: string): Promise<void>;
        onSessionVisible(sessionId: string): void;
        consumeSessionRealtimeEphemeralForHome(input: unknown): Promise<void>;
    }> & { lastSocketOfflineDurationMs: number | null; liveRevisionsMissedSinceMs: number | null; socketOfflineCatchUpConsumedSessionIds: Set<string> };

    /** An open or retained Session whose first page came from a transcript the test then changes. */
    async function openSession() {
        const rows = new Map<number, Row>([1, 2, 3].map(seq => [seq, { seq, text: `row ${seq}`, updatedAt: seq }]));
        const reads: string[] = [];
        let failReads: boolean | 'all' = false;
        let feedCursor: number | null = null;
        let pendingVersion: number | null = null;
        await restoreTestAccount({ connectedSocket: true, physicalRequest: raw => {
            const url = new URL(raw);
            if (feedCursor !== null && url.pathname === '/v2/cursor') {
                return Promise.resolve(Response.json({ cursor: feedCursor, changesFloor: feedCursor }));
            }
            if (feedCursor !== null && url.pathname === '/v2/changes' && Number(url.searchParams.get('after')) < feedCursor) {
                return Promise.resolve(Response.json({ error: 'cursor-gone', currentCursor: feedCursor }, { status: 410 }));
            }
            if (pendingVersion !== null && url.pathname === `/v2/sessions/${id}/pending`) {
                return Promise.resolve(Response.json({ pending: [], pendingVersion }));
            }
            if (url.pathname !== `/v1/sessions/${id}/messages`) return undefined;
            reads.push(url.search);
            const after = Number(url.searchParams.get('afterSeq') ?? 0);
            // Only the read of rows already on the page fails; the read of newer rows still answers.
            if (failReads === 'all' || (failReads && after < 3)) return Promise.resolve(Response.json({ error: 'unavailable' }, { status: 503 }));
            const messages = [...rows.values()].filter(row => row.seq > after).map(wireRow);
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
            .map(message => message.kind === 'user-text' || message.kind === 'agent-text' ? message.text : message.kind);
        await expect.poll(texts).toEqual(['row 1', 'row 2', 'row 3']);
        reads.length = 0;
        return {
            reads, texts, runtime, serverId,
            setReaction: (seq: number, fact: ReactionFactV1) => {
                const row = rows.get(seq);
                if (!row) throw new Error(`Expected message at ${seq}`);
                rows.set(seq, { ...row, reactions: [fact] });
            },
            setPendingVersion: (version: number) => { pendingVersion = version; },
            readPendingVersion: () => storage.getState().sessionPending[id]?.mainSnapshot?.version,
            hide: () => markSessionSurfaceHidden(id, serverId),
            show: () => { markSessionSurfaceVisible(id, serverId); runtime.onSessionVisible(id); },
            failReads: (fail: boolean | 'all') => { failReads = fail; },
            revise: (seq: number, text: string, updatedAt: number, segment?: Row['segment']) => {
                rows.set(seq, { ...rows.get(seq), seq, text, updatedAt, ...(segment ? { segment } : {}) });
            },
            /** The Agent's row reaches the open page over its socket; no read ever brought it. */
            arriveLive: async (seq: number, text: string) => {
                const row: Row = { seq, text, updatedAt: seq, fromAgent: true };
                rows.set(seq, row);
                await runtime.handleUpdate({ id: `live-${seq}`, seq, createdAt: seq,
                    body: { t: 'new-message', sid: id, delivery: 'full', message: wireRow(row) } });
                await expect.poll(() => texts().at(-1)).toBe(text);
                reads.length = 0;
            },
            /** The Agent's text streams into the open page under its own id, before any stored row. */
            streamLive: async (seq: number, text: string) => {
                const row: Row = { seq, text, updatedAt: seq, fromAgent: true,
                    segment: { localId: 'agent:conversation:message', state: 'streaming' } };
                rows.set(seq, row);
                await runtime.consumeSessionRealtimeEphemeralForHome({ serverId, encryption: null, isCurrent: () => true, update: {
                    type: 'transcript-stream-segment', sessionId: id, message: { localId: row.segment!.localId,
                        content: wireRow(row).content, createdAt: seq, updatedAt: seq } } });
                await expect.poll(() => texts().at(-1)).toBe(text);
                reads.length = 0;
            },
            /** Messages the Home pushes one after another, faster than the page draws. */
            push: (seq: number, text: string, fromAgent?: true) => {
                const row: Row = { seq, text, updatedAt: seq, ...(fromAgent ? { fromAgent } : {}) };
                rows.set(seq, row);
                return runtime.handleUpdate({ id: `live-${seq}`, seq, createdAt: seq,
                    body: { t: 'new-message', sid: id, delivery: 'full', message: wireRow(row) } });
            },
            /** A Home sends the changed message, or only that it changed while this page isn't open for it. */
            pushChange: (seq: number, delivery: 'full' | 'hint') => {
                const { content, ...row } = wireRow(rows.get(seq)!);
                const facts = { ...row, attentionImpact: { affectsUnread: true, affectsMeaningfulActivity: true } };
                return runtime.handleUpdate({ id: `change-${seq}`, seq: 90 + seq, createdAt: 90 + seq,
                    body: { t: 'message-updated', sid: id, delivery, message: delivery === 'full' ? { ...facts, content } : facts } });
            },
            storeLive: async (seq: number) => {
                await runtime.handleUpdate({ id: `live-${seq}`, seq, createdAt: seq,
                    body: { t: 'new-message', sid: id, delivery: 'full', message: wireRow(rows.get(seq)!) } });
            },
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

    it.each([
        ['after a short absence', 73_000, false],
        ['after a long absence', 3 * 60 * 60 * 1000, false],
        ['when the feed no longer reaches back', 30 * 24 * 60 * 60 * 1000, true],
    ] as const)('shows the finished answer whose first half came live and in no read, %s', async (_when, offlineMs, pruned) => {
        const session = await openSession();
        try {
            if (pruned) await session.catchUp(1, { metadataVersion: 2 });
            await session.arriveLive(4, 'Local turn active.');
            session.reconnectAfterOutage(offlineMs);
            session.revise(4, 'Local turn active. The whole answer.', 40);
            await session.runtime.refreshSessionMessages(id);
            if (pruned) await session.catchUpPruned(900);
            else await session.catchUp(9, { transcriptSeq: 4, transcriptRevisedAtCursor: 8 });
            await expect.poll(session.texts).toEqual(['row 1', 'row 2', 'row 3', 'Local turn active. The whole answer.']);
        } finally { session.hide(); }
    });

    it.each([
        ['before the Home stored it', false],
        ['and as a stored row', true],
    ])('shows the finished answer whose first half streamed in under the Agent\'s own id %s', async (_when, stored) => {
        const session = await openSession();
        try {
            await session.streamLive(4, 'Local turn active.');
            if (stored) await session.storeLive(4);
            session.reconnectAfterOutage();
            session.revise(4, 'Local turn active. The whole answer.', 40, { localId: 'agent:conversation:message', state: 'complete' });
            await session.runtime.refreshSessionMessages(id);
            await session.catchUp(9, { transcriptSeq: 4, transcriptRevisedAtCursor: 8 });
            await expect.poll(session.texts).toEqual(['row 1', 'row 2', 'row 3', 'Local turn active. The whole answer.']);
        } finally { session.hide(); }
    });

    it.each([
        ['the changed message', 'full', false],
        ['only that it changed', 'hint', false],
        ['the changed message while the page is away for a moment', 'full', true],
        ['only that it changed while the page is away for a moment', 'hint', true],
    ] as const)('keeps a pushed message the page has not drawn yet when the Home sends %s', async (_what, delivery, away) => {
        const session = await openSession();
        const frames: Array<() => void> = [];
        const draw = () => { while (frames.length) frames.shift()!(); };
        vi.stubGlobal('requestAnimationFrame', (frame: () => void) => { frames.push(frame); return frames.length; });
        const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
        try {
            await session.push(4, 'row 4');
            await session.push(5, 'the prompt');
            await session.push(6, 'started', true);
            expect(session.texts()).not.toContain('the prompt');
            // What was pushed is there without another read.
            session.failReads('all');
            if (away) session.hide();
            await session.pushChange(5, delivery);
            if (away) session.show();
            draw();
            await session.push(7, 'the answer', true);
            draw();
            await expect.poll(session.texts).toEqual(['row 1', 'row 2', 'row 3', 'row 4', 'the prompt', 'started', 'the answer']);
        } finally { vi.unstubAllGlobals(); consoleError.mockRestore(); session.hide(); }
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

    it('replays a coalesced transcript revision when the queue converges but the repair read fails', async () => {
        const session = await openSession();
        const { loadChangesCursor } = await import('./domains/state/persistence');
        const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
        try {
            await session.catchUp(1, { metadataVersion: 2 });
            const cursorScope = session.runtime.getChangesCursorScope();
            expect(loadChangesCursor(cursorScope)).toBe('1');
            session.reconnectAfterOutage();
            session.revise(3, 'the whole answer', 31);
            session.setPendingVersion(4);
            session.failReads(true);
            const hint = { pendingVersion: 4, pendingCount: 0, transcriptRevisedAtCursor: 8 };

            await session.catchUp(9, hint);
            expect(session.readPendingVersion()).toBe(4);
            expect(session.texts()).toEqual(['row 1', 'row 2', 'row 3']);
            expect(loadChangesCursor(cursorScope)).toBe('1');

            session.failReads(false);
            await session.catchUp(9, hint);
            expect(session.texts()).toEqual(['row 1', 'row 2', 'the whole answer']);
            expect(loadChangesCursor(cursorScope)).toBe('9');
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

    it('shows a retained reaction from one repair read and does not replay it after its cursor', async () => {
        const session = await openSession();
        try {
            const { readSessionMessageReactions } = await import('./api/session/sessionMessageReactions');
            const scope = { accountId: ACCOUNT_ID, serverId: session.serverId };
            const reaction = { kind: 'unicode', emoji: '😂' } as const;
            const target = { targetKind: 'session_message', targetId: 'm2', actorId: ACCOUNT_ID } as const;
            const equalityToken = deriveMessageReactionEqualityTokenV1(target, reaction, null);
            session.setReaction(2, { ...target, equalityToken, encryptedPayload: { t: 'plain', v: reaction } });
            const hint = { metadataVersion: 2, transcriptRevisedAtCursor: 8, retainedTranscriptRevision: { messageId: 'm2', seq: 2 } };
            await session.catchUp(9, hint);
            await expect.poll(() => readSessionMessageReactions(scope, id, 'm2')).toEqual([
                { actorId: ACCOUNT_ID, equalityToken, reaction },
            ]);
            expect(session.reads.map(query => new URLSearchParams(query).get('afterSeq'))).toEqual(['1']);
            session.reads.length = 0;
            await session.catchUp(10, { ...hint, metadataVersion: 3 });
            expect(session.reads).toEqual([]);
        } finally { session.hide(); }
    });

    it('does not read a retained edit that arrived in a live message frame', async () => {
        const session = await openSession();
        try {
            session.revise(2, 'row 2 changed live', 40);
            await session.pushChange(2, 'full');
            await expect.poll(session.texts).toEqual(['row 1', 'row 2 changed live', 'row 3']);
            await session.catchUp(9, {
                metadataVersion: 2,
                transcriptRevisedAtCursor: 8,
                retainedTranscriptRevision: { messageId: 'm2', seq: 2, updatedAt: 40 },
            });
            expect(session.reads).toEqual([]);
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
