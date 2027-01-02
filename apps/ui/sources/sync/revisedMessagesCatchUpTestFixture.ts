// Load the Account fixture before modules that depend on its platform boundaries.
import { ACCOUNT_ID, type SyncAccountChangeCatchUpHarness, type SyncAccountChangeWakeSchedulingHarness, account, changesResponse, domainHttp, jsonResponse, restoreTestAccount, syncRuntime } from './accountChangeCatchUpTestFixture';
import { expect } from 'vitest';
import { SESSION_MESSAGES_PAGE_SIZE } from '@happier-dev/protocol/sessions/messages/sessionMessagesPageV1';
import type { ReactionFactV1 } from '@happier-dev/protocol/expressions/reactionsV1';
import { createPlainSessionCurrentProjectionRecordFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { createCompactSessionListRowFixture } from '@/dev/testkit/harness/sessionReadBatchHttpBoundary';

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
type Runtime = SyncAccountChangeCatchUpHarness & Pick<SyncAccountChangeWakeSchedulingHarness, 'handleUpdate'> & Readonly<{
    refreshSessionMessages(sessionId: string): Promise<void>;
    loadOlderMessagesFromCursor(sessionId: string, beforeSeq: number): Promise<{ loaded: number }>;
    onSessionVisible(sessionId: string): void;
    consumeSessionRealtimeEphemeralForHome(input: unknown): Promise<void>;
}> & { lastSocketOfflineDurationMs: number | null; liveRevisionsMissedSinceMs: number | null; socketOfflineCatchUpConsumedTranscriptKeys: Set<string> };

/** An open or retained Session whose first page came from a transcript the test then changes. */
export async function openSession(options: { rowCount?: number; initialReaction?: ReactionFactV1 } = {}) {
    const rowCount = options.rowCount ?? 3;
    const rows = new Map<number, Row>(Array.from({ length: rowCount }, (_, index) => {
        const seq = index + 1;
        const reactions = options.initialReaction?.targetId === `m${seq}` ? [options.initialReaction] : undefined;
        return [seq, { seq, text: `row ${seq}`, updatedAt: seq, reactions }];
    }));
    const reads: string[] = [];
    let failReads: boolean | 'all' = false;
    let feedCursor: number | null = null;
    let pendingVersion: number | null = null;
    const runPending = new Map<string, readonly object[]>();
    const sessionRecord = () => createPlainSessionCurrentProjectionRecordFixture({ id, seq: Math.max(...rows.keys()) });
    domainHttp.mockImplementation(async ({ url }) => new URL(url).pathname === `/v2/sessions/${id}`
        ? jsonResponse({ session: sessionRecord() })
        : Response.json({}, { status: 404 }));
    await restoreTestAccount({ connectedSocket: true, physicalRequest: raw => {
        const url = new URL(raw);
        if (url.pathname === '/v2/sessions') {
            return Promise.resolve(jsonResponse({
                sessions: [createCompactSessionListRowFixture(sessionRecord())], nextCursor: null, hasNext: false,
            }));
        }
        if (feedCursor !== null && url.pathname === '/v2/cursor') {
            return Promise.resolve(Response.json({ cursor: feedCursor, changesFloor: feedCursor }));
        }
        if (feedCursor !== null && url.pathname === '/v2/changes' && Number(url.searchParams.get('after')) < feedCursor) {
            return Promise.resolve(Response.json({ error: 'cursor-gone', currentCursor: feedCursor }, { status: 410 }));
        }
        if (pendingVersion !== null && url.pathname === `/v2/sessions/${id}/pending`) {
            return Promise.resolve(Response.json({ pending: [], pendingVersion }));
        }
        const waitingForRun = runPending.get(new RegExp(`^/v2/sessions/${id}/execution-runs/([^/]+)/pending$`).exec(url.pathname)?.[1] ?? '');
        if (waitingForRun) return Promise.resolve(Response.json({ pending: waitingForRun, pendingVersion: pendingVersion ?? 0 }));
        if (url.pathname !== `/v1/sessions/${id}/messages`) return undefined;
        reads.push(url.search);
        const after = url.searchParams.get('afterSeq');
        const before = url.searchParams.get('beforeSeq');
        const limit = Number(url.searchParams.get('limit') ?? SESSION_MESSAGES_PAGE_SIZE);
        // Only the read of the oldest rows fails; later ranges and the tail still answer.
        if (failReads === 'all' || (failReads && Number(after) < 3)) {
            return Promise.resolve(Response.json({ error: 'unavailable' }, { status: 503 }));
        }
        const forward = after !== null;
        const matching = [...rows.values()].filter(row => forward ? row.seq > Number(after) : before === null || row.seq < Number(before));
        const page = forward ? matching.slice(0, limit) : matching.slice(-limit);
        const hasMore = matching.length > page.length;
        return Promise.resolve(Response.json({
            messages: (forward ? page : [...page].reverse()).map(wireRow),
            hasMore,
            nextAfterSeq: forward && hasMore ? page.at(-1)?.seq : null,
            nextBeforeSeq: !forward && hasMore ? page[0]?.seq : null,
        }));
    } });
    if (!syncRuntime || !account) throw new Error('Expected restored Account');
    const { serverId } = account;
    const { storage } = await import('./domains/state/storage');
    const { markSessionSurfaceHidden, markSessionSurfaceVisible } = await import('./domains/session/sessionSurfaceVisibility');
    const { readStoredSessionMessages } = await import('@happier-dev/session-core/messages');
    const runtime = syncRuntime as unknown as Runtime;
    markSessionSurfaceVisible(id, serverId);
    await expect(syncRuntime.ensureSessionVisibleForMessageRoute(id, { serverId, awaitMessageHydration: true }))
        .resolves.toMatchObject({ kind: 'available' });
    runtime.onSessionVisible(id);
    await runtime.refreshSessionMessages(id);
    const texts = () => readStoredSessionMessages(storage.getState(), id)
        .map(message => message.kind === 'user-text' || message.kind === 'agent-text' ? message.text : message.kind);
    for (let before = rowCount - SESSION_MESSAGES_PAGE_SIZE + 1; before > 1; before -= SESSION_MESSAGES_PAGE_SIZE) {
        const result = await runtime.loadOlderMessagesFromCursor(id, before);
        expect(result.loaded, `Older Session page before ${before}: ${JSON.stringify(result)}`)
            .toBe(Math.min(before - 1, SESSION_MESSAGES_PAGE_SIZE));
    }
    await expect.poll(texts).toEqual([...rows.values()].map(row => row.text));
    reads.length = 0;
    const publishChanges = (cursor: number, hint: Record<string, unknown>) => {
        changesResponse.mockImplementation(async ({ url }) => {
            const pending = Number(new URL(url).searchParams.get('after')) < cursor;
            return { changes: pending ? [{ cursor, changedAt: cursor, kind: 'session', entityId: id, hint }] : [], nextCursor: cursor };
        });
    };
    return {
        publishChanges,
        id, reads, texts, runtime, serverId,
        setReaction: (seq: number, fact: ReactionFactV1 | null) => {
            const row = rows.get(seq);
            if (!row) throw new Error(`Expected message at ${seq}`);
            rows.set(seq, { ...row, reactions: fact === null ? [] : [fact] });
        },
        setPendingVersion: (version: number) => { pendingVersion = version; },
        setRunPending: (runId: string, rows: readonly object[]) => { runPending.set(runId, rows); },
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
            runtime.socketOfflineCatchUpConsumedTranscriptKeys = new Set();
        },
        /** The feed was pruned while this device was away: it starts again from a snapshot. */
        catchUpPruned: async (cursor: number) => {
            feedCursor = cursor;
            changesResponse.mockImplementation(async () => ({ changes: [], nextCursor: cursor }));
            return await runtime.resumeViaChanges({ accountId: ACCOUNT_ID, waitController: new AbortController() });
        },
        /** The Home keeps one coalesced change per Session: its latest write and the last revision's cursor. */
        catchUp: async (cursor: number, hint: Record<string, unknown>) => {
            publishChanges(cursor, hint);
            return await runtime.resumeViaChanges({ accountId: ACCOUNT_ID, waitController: new AbortController() });
        },
    };
}
