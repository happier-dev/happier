import { answerReader } from '@happier-dev/protocol/json/storedReadSchema';
import type {
    FileBackedTranscriptPageResult,
    FileBackedTranscriptReadAfterResult,
    FileBackedTranscriptSessionStore,
    FileBackedTranscriptSubscriptionListener,
} from './fileBackedTranscripts/store';
import { SessionMessagePageRowV1Schema } from '@happier-dev/protocol/sessions/messages/sessionMessagesPageV1';
import type { TranscriptFollowChangeV1 } from '@happier-dev/protocol';
import { createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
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
import { extractSemanticTranscriptItemFromDecryptedPayload } from '@/session/services/transcript/extractSemanticTranscriptItem';
import { fetchSessionTurnsProjection } from '@/session/transport/http/sessionsHttp';
import {
    createTranscriptHistoryNormalizationSequenceState,
    extractCompactRow,
    isMemoryArtifactDecryptedRow,
    shouldSuppressTranscriptItemForEmptyCanonicalTurnDiff,
    tryResolveDecryptedTranscriptPayload,
    type TranscriptHistoryNormalizationSequenceState,
} from '@/session/services/transcript/transcriptHistoryRows';

const sessionMessageAnswer = answerReader(SessionMessagePageRowV1Schema);
const updateReader = answerReader(UpdateContainerSchema);

type ServerBackedSessionTranscriptStoreParams = Readonly<{
    token: string;
    sessionId: string;
    readOpenedSessionState?: (versions: OpenedSessionStateVersions) => Promise<OpenedSessionStateSnapshot>;
    settledHistoryFollow?: SettledTranscriptHistoryFollow;
    /** Given for a conversation the Home doesn't keep: no message reaches the Home, so the running Session says when one was added. */
    observeOutsideContent?: (listener: () => void) => () => void;
    readOutsideTranscriptChange?: (value: unknown) => TranscriptFollowChangeV1 | undefined;
}> & SessionStoredContentCryptoContext;

type HistoryFollowItem = SessionTranscriptActionItem & Readonly<{ deferredHistoryId?: string }>;
type ObserveChanges = NonNullable<FileBackedTranscriptSessionStore['observeChanges']>;

// The command owns this projection across its finite reads. The transcript
// cursor advances through stored rows, while unfinished rows remain eligible
// for an exact read on a revision or a recorded end. A lost connection alone
// cannot settle them: the same turn can still resume on its computer.
export function createSettledTranscriptHistoryFollow(onHomeConnectionChange?: (connected: boolean) => void) {
    const pending = new Set<string>();
    const revised = new Set<string>();
    let refreshPending = false;
    return {
        onHomeConnectionChange,
        onChange(change: TranscriptFollowChangeV1): void {
            if (change.kind === 'revision') revised.add(change.messageId);
            if (change.kind === 'reset' || change.kind === 'session') refreshPending = true;
        },
        seedCheckpoint(items: readonly HistoryFollowItem[]): void {
            for (const row of items) {
                if (row.deferredHistoryId) pending.add(row.deferredHistoryId);
            }
        },
        async selectItems(
            items: readonly HistoryFollowItem[],
            readRow: (id: string) => Promise<HistoryFollowItem | null>,
            readCutOffAnswers: () => Promise<ReturnType<typeof projectCutOffAnswers>>,
        ): Promise<readonly SessionTranscriptActionItem[]> {
            const refresh = refreshPending;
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
            return settled;
        },
    };
}

export type SettledTranscriptHistoryFollow = ReturnType<typeof createSettledTranscriptHistoryFollow>;

function rowToOpenedMessage(row: RawTranscriptRow, params: ServerBackedSessionTranscriptStoreParams) {
    const parsed = sessionMessageAnswer.safeParse(row);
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
    const unfinished = deferStreaming && readStreamSegmentMetaV1(readRecord(decrypted).meta)?.segmentState === 'streaming';
    const deferred = unfinished && typeof row.id === 'string' ? { deferredHistoryId: row.id } : {};
    if (deferStreaming) {
        // The signed-in terminal can open the same semantic row as its snapshot.
        // Store and RPC consumers still receive their existing envelope projection.
        const { item } = extractSemanticTranscriptItemFromDecryptedPayload({
            decrypted, row, index,
            options: {
                mode: 'transcript', includeTools: true, includeReasoning: true, includeEvents: true,
                includeRaw: true, maxPayloadChars: null,
            },
        });
        if (item) return { ...item, ...deferred };
    }
    const compact = decrypted && !isMemoryArtifactDecryptedRow(decrypted)
        ? extractCompactRow({
            decrypted,
            createdAt: typeof row.createdAt === 'number' ? row.createdAt : 0,
            fallbackId: typeof seq === 'number' ? String(seq) : String(index),
        })
        : null;
    return {
        id: typeof seq === 'number' ? String(seq) : String(index),
        ...(typeof seq === 'number' ? { seq } : {}),
        ...(typeof row.createdAt === 'number' ? { createdAt: row.createdAt } : {}),
        ...(compact?.text ? { text: compact.text } : {}),
        ...deferred,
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
): FileBackedTranscriptSessionStore<SessionTranscriptActionItem> & { observeChanges: ObserveChanges } {
    let tailCursor: string | null = null;
    const sequenceState = createTranscriptHistoryNormalizationSequenceState();

    const rowsToTranscriptItems = (
        rows: readonly RawTranscriptRow[],
        deferStreaming = false,
    ): HistoryFollowItem[] => rows.flatMap((row, index) => {
        const item = rowToTranscriptItem(row, index, params.ctx, sequenceState, deferStreaming);
        return item ? [item] : [];
    });

    const store: ReturnType<typeof createServerBackedSessionTranscriptStore> = {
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
                if (!openedProjection && params.settledHistoryFollow) {
                    params.settledHistoryFollow.seedCheckpoint(rowsToTranscriptItems(page.messages, true));
                }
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
                    ? await params.settledHistoryFollow.selectItems(limited.items, async (id) => {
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
            const changed = (change: TranscriptFollowChangeV1) => {
                params.settledHistoryFollow?.onChange(change);
                listener(change);
            };
            if (params.observeOutsideContent) {
                const onContent = () => changed({ kind: 'append' });
                const stop = params.observeOutsideContent(onContent);
                onContent(); // Reconcile changes that arrived before the subscription started.
                return { ready: Promise.resolve(), dispose: async () => { stop(); } };
            }
            // Capture the exact configured Home under the invocation's server scope.
            const serverUrl = resolveServerHttpBaseUrl();
            let connected = false;
            let resolveReady!: () => void;
            let rejectReady!: (error: unknown) => void;
            const ready = new Promise<void>((resolve, reject) => { resolveReady = resolve; rejectReady = reject; });
            void ready.catch(() => undefined); // Retain failures until the Action awaits readiness.
            const observation = observeSessionSocketEvents({ token: params.token, sessionId: params.sessionId, serverUrl,
                ...(params.settledHistoryFollow ? { scope: 'user' as const } : {}),
            }, {
                onEphemeral: (value) => {
                    const change = params.readOutsideTranscriptChange?.(value);
                    if (change) changed(change);
                },
                onUpdate: (value) => {
                    const parsed = updateReader.safeParse(value);
                    if (!parsed.success) return;
                    const body = parsed.data.body;
                    if ((body.t === 'delete-session' && body.sid === params.sessionId)
                        || (body.t === 'session-share-revoked' && body.sessionId === params.sessionId)) {
                        onError(createActionExecuteFailureError({ ok: false, errorCode: 'session_not_found',
                            error: 'This Session was deleted or you no longer have permission to read it.' }));
                    } else if (body.t === 'new-message' && body.sid === params.sessionId) changed({ kind: 'append' });
                    else if (body.t === 'message-updated' && body.sid === params.sessionId) {
                        changed({ kind: 'revision', messageId: body.message.id, seq: body.message.seq });
                    } else if ((body.t === 'update-session' && body.id === params.sessionId)
                        || (body.t === 'pending-changed' && (body.sid ?? body.sessionId) === params.sessionId)) changed({ kind: 'session' });
                    else if (body.t === 'account-change' && body.changeKinds?.includes('session')
                        && body.entityIds?.includes(params.sessionId)) {
                        // Team and Group access changes wake the Account's Session projection.
                        // The next transcript read gets the authoritative access result.
                        changed({ kind: 'session' });
                    }
                },
                onConnected: () => {
                    if (connected) {
                        params.settledHistoryFollow?.onHomeConnectionChange?.(true);
                        changed({ kind: 'reset' });
                    }
                    else params.settledHistoryFollow?.onChange({ kind: 'reset' });
                    connected = true;
                    resolveReady();
                },
                onDisconnected: () => {
                    if (connected) params.settledHistoryFollow?.onHomeConnectionChange?.(false);
                },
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
