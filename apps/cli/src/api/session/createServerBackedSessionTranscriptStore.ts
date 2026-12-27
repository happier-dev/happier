import type {
    FileBackedTranscriptPageResult,
    FileBackedTranscriptReadAfterResult,
    FileBackedTranscriptSessionStore,
    FileBackedTranscriptSubscriptionListener,
} from './fileBackedTranscripts/store';
import { SessionMessageV1Schema } from '@happier-dev/protocol/sessions/messages/sessionMessagesPageV1';
import { UpdateContainerSchema } from '@happier-dev/protocol/updates';
import { readStreamSegmentMetaV1 } from '@happier-dev/session-core/reducer';
import { observeSessionSocketEvents } from '@/session/transport/socket/sessionSocketAgentState';
import { resolveServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import type { OpenedSessionStateSnapshot, OpenedSessionStateVersions } from './snapshotSync';
import { createSessionTranscriptStoredContentUnavailableError } from './sessionTranscriptStoredContentUnavailable';
import { openSessionMessageContent, SessionStoredContentError, type SessionStoredContentCryptoContext } from '@/session/transport/encryption/sessionEncryptionContext';
import { readRecord, normalizeBoundedInt, type SessionTranscriptActionItem } from './sessionTranscriptActionInput';
import { fetchEncryptedTranscriptMessagesPage, type RawTranscriptRow } from '@/session/replay/fetchEncryptedTranscriptMessages';
import { projectCutOffAnswers } from '@/session/services/transcript/cutOffAnswerItems';
import { fetchSessionTurnsProjection } from '@/session/transport/http/sessionsHttp';
import {
    createTranscriptHistoryNormalizationSequenceState,
    extractCompactRow,
    isMemoryArtifactDecryptedRow,
    shouldSuppressTranscriptItemForEmptyCanonicalTurnDiff,
    tryResolveDecryptedTranscriptPayload,
    type TranscriptHistoryNormalizationSequenceState,
} from '@/session/services/transcript/transcriptHistoryRows';

type ServerBackedSessionTranscriptStoreParams = Readonly<{
    token: string;
    sessionId: string;
    readOpenedSessionState?: (versions: OpenedSessionStateVersions) => Promise<OpenedSessionStateSnapshot>;
    settledHistoryFollow?: SettledTranscriptHistoryFollow;
    /** Given for a conversation the Home doesn't keep: no message reaches the Home, so the running Session says when one was added. */
    observeOutsideContent?: (listener: () => void) => () => void;
}> & SessionStoredContentCryptoContext;

type HistoryFollowItem = SessionTranscriptActionItem & Readonly<{ deferredHistoryId?: string }>;
type ObserveChanges = NonNullable<FileBackedTranscriptSessionStore['observeChanges']>;

// The command owns this projection across its finite reads. The transcript
// cursor advances through stored rows, while unfinished rows remain eligible
// for an exact read on a revision or a recorded end. A lost connection alone
// cannot settle them: the same turn can still resume on its computer.
export function createSettledTranscriptHistoryFollow() {
    const pending = new Set<string>();
    const revised = new Set<string>();
    let refreshPending = false;
    let observation: ReturnType<ObserveChanges> | undefined;
    let observationFailed: { error: unknown } | undefined;

    return {
        async selectItems(
            items: readonly HistoryFollowItem[],
            observe: ObserveChanges,
            readRow: (id: string) => Promise<HistoryFollowItem | null>,
            readCutOffAnswers: () => Promise<ReturnType<typeof projectCutOffAnswers>>,
        ): Promise<readonly SessionTranscriptActionItem[]> {
            if (observationFailed) {
                const { error } = observationFailed;
                observationFailed = undefined;
                const failedObservation = observation;
                observation = undefined;
                await failedObservation?.dispose().catch(() => undefined);
                throw error;
            }
            const refresh = refreshPending || (observation !== undefined
                && items.some(({ deferredHistoryId }) => deferredHistoryId && !pending.has(deferredHistoryId)));
            const hints = [...revised];
            refreshPending = false;
            revised.clear();
            const nextPending = new Set(pending);
            const settled: SessionTranscriptActionItem[] = [];
            for (const row of items) {
                if (row.deferredHistoryId) nextPending.add(row.deferredHistoryId);
                else settled.push(row);
            }
            const updated = refresh ? nextPending : hints.filter(id => nextPending.has(id));
            try {
                const unfinished: { id: string; row: SessionTranscriptActionItem }[] = [];
                for (const id of updated) {
                    const row = await readRow(id);
                    if (row?.deferredHistoryId) {
                        const { deferredHistoryId, ...item } = row;
                        unfinished.push({ id: deferredHistoryId, row: item });
                        continue;
                    }
                    nextPending.delete(id);
                    if (row) settled.push(row);
                }
                if (refresh && unfinished.length) {
                    // A host that died cannot revise its last segment. The same
                    // recorded Turn that explains it in snapshot history settles it here.
                    for (const { contains, marker } of await readCutOffAnswers()) {
                        const rows = unfinished.filter(({ row }) => contains(row.seq));
                        if (!rows.length) continue;
                        for (const { id, row } of rows) {
                            nextPending.delete(id);
                            settled.push(row);
                        }
                        settled.push(marker);
                    }
                }
            } catch (error) {
                refreshPending ||= refresh;
                for (const id of hints) revised.add(id);
                throw error;
            }
            pending.clear();
            for (const id of nextPending) pending.add(id);
            if (pending.size && !observation) {
                observation = observe((change) => {
                    if (change.kind === 'revision') revised.add(change.messageId);
                    if (change.kind === 'reset' || change.kind === 'session') refreshPending = true;
                }, (error) => { observationFailed = { error }; });
                // A row may settle between its first read and socket readiness.
                void observation.ready.then(() => { refreshPending = true; }, () => undefined);
            }
            return settled;
        },
        async dispose(): Promise<void> {
            await observation?.dispose();
        },
    };
}

export type SettledTranscriptHistoryFollow = ReturnType<typeof createSettledTranscriptHistoryFollow>;

function rowToOpenedMessage(row: RawTranscriptRow, params: ServerBackedSessionTranscriptStoreParams) {
    const parsed = SessionMessageV1Schema.safeParse(row);
    if (!parsed.success) throw createSessionTranscriptStoredContentUnavailableError();
    let opened: unknown;
    try {
        opened = openSessionMessageContent({ ...params, content: parsed.data.content });
    } catch (error) {
        if (error instanceof SessionStoredContentError) {
            // Content failure belongs to this row, not the page or lease. Keep
            // its cursor witness without forwarding mismatched/plain content
            // or the unopenable ciphertext through the opened projection.
            return { ...parsed.data, content: { t: 'plain', v: null },
                openFailure: error.code === 'session_content_mode_mismatch' ? 'mode_mismatch' : 'corrupt_or_unopenable' };
        }
        throw error;
    }
    if (!opened || typeof opened !== 'object' || Array.isArray(opened)) {
        return { ...parsed.data, content: { t: 'plain', v: null }, openFailure: 'corrupt_or_unopenable' };
    }
    return { ...parsed.data, content: { t: 'plain', v: opened } };
}

function parseSeqCursor(value: unknown): number | undefined {
    if (typeof value === 'number' && Number.isFinite(value)) {
        return Math.max(0, Math.floor(value));
    }
    if (typeof value !== 'string' || value.trim().length === 0) {
        return undefined;
    }
    const parsed = Number.parseInt(value.trim(), 10);
    return Number.isFinite(parsed) ? Math.max(0, parsed) : undefined;
}

function isTailCursor(value: unknown): boolean {
    return typeof value === 'string' && value.trim() === 'tail';
}

function rowToTranscriptItem(
    row: RawTranscriptRow,
    index: number,
    ctx: ServerBackedSessionTranscriptStoreParams['ctx'],
    sequenceState: TranscriptHistoryNormalizationSequenceState,
    deferStreaming = false,
): HistoryFollowItem | null {
    const seq = typeof row.seq === 'number' && Number.isFinite(row.seq) ? Math.floor(row.seq) : undefined;
    const decrypted = tryResolveDecryptedTranscriptPayload({ content: row.content, ctx });
    if (decrypted && shouldSuppressTranscriptItemForEmptyCanonicalTurnDiff(decrypted, sequenceState)) {
        return null;
    }
    const compact = decrypted && !isMemoryArtifactDecryptedRow(decrypted)
        ? extractCompactRow({
            decrypted,
            createdAt: typeof row.createdAt === 'number' ? row.createdAt : 0,
            fallbackId: typeof seq === 'number' ? String(seq) : String(index),
        })
        : null;
    const unfinished = deferStreaming && readStreamSegmentMetaV1(readRecord(decrypted).meta)?.segmentState === 'streaming';
    return {
        id: typeof seq === 'number' ? String(seq) : String(index),
        ...(typeof seq === 'number' ? { seq } : {}),
        ...(typeof row.createdAt === 'number' ? { createdAt: row.createdAt } : {}),
        ...(compact?.text ? { text: compact.text } : {}),
        ...(unfinished && typeof row.id === 'string' ? { deferredHistoryId: row.id } : {}),
        content: row.content,
    };
}

function limitItemsByEncodedBytes<T extends SessionTranscriptActionItem>(
    items: readonly T[],
    maxBytes: number,
): Readonly<{ items: readonly T[]; truncated: boolean }> {
    const limited: T[] = [];
    let bytes = 0;
    for (const item of items) {
        const itemBytes = Buffer.byteLength(JSON.stringify(item), 'utf8');
        if (limited.length > 0 && bytes + itemBytes > maxBytes) {
            return { items: limited, truncated: true };
        }
        limited.push(item);
        bytes += itemBytes;
        if (bytes >= maxBytes) {
            return { items: limited, truncated: items.length > limited.length };
        }
    }
    return { items: limited, truncated: false };
}

function cursorForSequence(seq: unknown): string | null {
    return typeof seq === 'number' && Number.isFinite(seq) ? String(seq) : null;
}

function cursorForLastEmittedItem(items: readonly SessionTranscriptActionItem[]): string | null {
    return cursorForSequence(items.at(-1)?.seq);
}

export function createServerBackedSessionTranscriptStore(
    params: ServerBackedSessionTranscriptStoreParams,
): FileBackedTranscriptSessionStore<SessionTranscriptActionItem> {
    let tailCursor: string | null = null;
    const sequenceState = createTranscriptHistoryNormalizationSequenceState();

    const rowsToTranscriptItems = (
        rows: readonly RawTranscriptRow[],
        deferStreaming = false,
    ): HistoryFollowItem[] => rows.flatMap((row, index) => {
        const item = rowToTranscriptItem(row, index, params.ctx, sequenceState, deferStreaming);
        return item ? [item] : [];
    });

    const store: FileBackedTranscriptSessionStore<SessionTranscriptActionItem> & { observeChanges: ObserveChanges } = {
        warm: async () => undefined,
        dispose: async () => undefined,
        setLifecycleState: async () => undefined,
        async pageOlder(rawParams?: unknown): Promise<FileBackedTranscriptPageResult<SessionTranscriptActionItem>> {
            const input = readRecord(rawParams);
            const maxItems = normalizeBoundedInt(input.maxItems, 100, 500);
            const maxBytes = normalizeBoundedInt(input.maxBytes, 64 * 1024, 1_000_000);
            const page = await fetchEncryptedTranscriptMessagesPage({
                token: params.token,
                sessionId: params.sessionId,
                limit: maxItems,
                ...(parseSeqCursor(input.cursor) !== undefined ? { beforeSeq: parseSeqCursor(input.cursor) } : {}),
            });
            tailCursor = typeof page.nextAfterSeq === 'number' ? String(page.nextAfterSeq) : tailCursor;
            const limited = limitItemsByEncodedBytes(
                rowsToTranscriptItems(page.messages),
                maxBytes,
            );
            const emittedCursor = cursorForLastEmittedItem(limited.items);
            return {
                items: limited.items,
                nextCursor: limited.truncated
                    ? emittedCursor ?? (typeof page.nextBeforeSeq === 'number' ? String(page.nextBeforeSeq) : null)
                    : typeof page.nextBeforeSeq === 'number' ? String(page.nextBeforeSeq) : null,
                hasMore: page.hasMore || limited.truncated,
                tailCursor,
                truncated: page.hasMore || limited.truncated,
            };
        },
        async readAfter(rawParams?: unknown): Promise<FileBackedTranscriptReadAfterResult<SessionTranscriptActionItem>> {
            const input = readRecord(rawParams);
            const signal = input.signal instanceof AbortSignal ? input.signal : undefined;
            const openedProjection = input.projection === 'openedMessagesV1';
            const readSessionState = async () => {
                if (!params.readOpenedSessionState) throw createSessionTranscriptStoredContentUnavailableError();
                return await params.readOpenedSessionState({
                    agentStateVersion: typeof input.agentStateVersion === 'number' ? input.agentStateVersion : -1,
                    sharedMetadataVersion: typeof input.sharedMetadataVersion === 'number' ? input.sharedMetadataVersion : -1,
                });
            };
            const maxItems = normalizeBoundedInt(input.maxItems, 100, 500);
            const maxBytes = normalizeBoundedInt(input.maxBytes, 64 * 1024, 1_000_000);
            if (isTailCursor(input.cursor)) {
                const page = await fetchEncryptedTranscriptMessagesPage({
                    token: params.token,
                    sessionId: params.sessionId,
                    limit: 1,
                    ...(signal ? { signal } : {}),
                });
                tailCursor = cursorForSequence(page.messages[0]?.seq) ?? '0';
                return {
                    items: [],
                    nextCursor: tailCursor,
                    truncated: false,
                    ...(openedProjection ? { projection: 'openedMessagesV1' as const, ...await readSessionState() } : {}),
                };
            }
            const afterSeq = parseSeqCursor(input.cursor);
            const page = await fetchEncryptedTranscriptMessagesPage({
                token: params.token,
                sessionId: params.sessionId,
                limit: maxItems,
                ...(afterSeq !== undefined ? { afterSeq } : {}),
                ...(signal ? { signal } : {}),
            });
            tailCursor = typeof page.nextAfterSeq === 'number' ? String(page.nextAfterSeq) : tailCursor;
            const limited = limitItemsByEncodedBytes<HistoryFollowItem>(
                openedProjection ? page.messages.map((row) => rowToOpenedMessage(row, params))
                    : rowsToTranscriptItems(page.messages, params.settledHistoryFollow !== undefined),
                maxBytes,
            );
            const emittedCursor = cursorForLastEmittedItem(limited.items);
            return {
                items: params.settledHistoryFollow && !openedProjection
                    ? await params.settledHistoryFollow.selectItems(limited.items, store.observeChanges, async (id) => {
                        const exact = await fetchEncryptedTranscriptMessagesPage({
                            token: params.token, sessionId: params.sessionId, messageId: id, limit: 1,
                            ...(signal ? { signal } : {}),
                        });
                        return rowsToTranscriptItems(exact.messages, true)[0] ?? null;
                    }, async () => {
                        const projection = await fetchSessionTurnsProjection({
                            token: params.token, sessionId: params.sessionId, ...(signal ? { signal } : {}),
                        });
                        return projectCutOffAnswers(projection?.turns ?? [], true);
                    })
                    : limited.items,
                nextCursor: limited.truncated
                    ? emittedCursor ?? (typeof page.nextAfterSeq === 'number' ? String(page.nextAfterSeq) : null)
                    : typeof page.nextAfterSeq === 'number' ? String(page.nextAfterSeq) : emittedCursor,
                truncated: page.hasMore || limited.truncated,
                ...(openedProjection ? { projection: 'openedMessagesV1' as const, ...await readSessionState() } : {}),
            };
        },
        getTailCursor: () => tailCursor,
        subscribe: (_listener?: FileBackedTranscriptSubscriptionListener<SessionTranscriptActionItem>) => () => undefined,
        observeChanges: (listener, onError) => {
            if (params.observeOutsideContent) {
                const changed = () => listener({ kind: 'append' });
                const stop = params.observeOutsideContent(changed);
                changed(); // What came before this wait was accepted: its reader looks once more, now that nothing is missed.
                return { ready: Promise.resolve(), dispose: async () => { stop(); } };
            }
            // Capture the exact configured Home under the invocation's server scope.
            const serverUrl = resolveServerHttpBaseUrl();
            let connected = false;
            let resolveReady!: () => void;
            let rejectReady!: (error: unknown) => void;
            const ready = new Promise<void>((resolve, reject) => { resolveReady = resolve; rejectReady = reject; });
            void ready.catch(() => undefined); // Retain failures until the Action awaits readiness.
            const observation = observeSessionSocketEvents({ token: params.token, sessionId: params.sessionId, serverUrl }, {
                onUpdate: (value) => {
                    const parsed = UpdateContainerSchema.safeParse(value);
                    if (!parsed.success) return;
                    const body = parsed.data.body;
                    if (body.t === 'new-message' && body.sid === params.sessionId) listener({ kind: 'append' });
                    else if (body.t === 'message-updated' && body.sid === params.sessionId) {
                        listener({ kind: 'revision', messageId: body.message.id, seq: body.message.seq });
                    } else if ((body.t === 'update-session' && body.id === params.sessionId)
                        || (body.t === 'pending-changed' && (body.sid ?? body.sessionId) === params.sessionId)) listener({ kind: 'session' });
                },
                onConnected: () => { if (connected) listener({ kind: 'reset' }); connected = true; resolveReady(); },
                onError: (error) => { rejectReady(error); onError(error); },
            });
            return { ready, dispose: async () => {
                rejectReady(new DOMException('Transcript observation cancelled', 'AbortError'));
                await observation.dispose();
            } };
        },
        getTitle: async () => null,
        getWorkingDirectory: async () => null,
        getActivity: async () => null,
        getPreview: async () => null,
    };
    return store;
}
