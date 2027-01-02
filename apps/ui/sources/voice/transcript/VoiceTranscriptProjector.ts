import { REALTIME_CONVERSATION_VOICE_TURN_ORIGIN_V1, type ConversationTurnOriginV1, type ConversationTurnV1 } from '@happier-dev/protocol/messages/structured/conversationTurnOriginV1';
import { deriveVoiceAgentTurnLocalId, deriveVoiceAgentTurnProvisionalLocalId, readVoiceAgentTurnPayloadFromMeta, readVoiceAgentTurnProvisionalLocalId } from '@happier-dev/protocol/messages/structured/voiceAgentTurnLocalId';
import type { VoiceAgentTurnV1 } from '@happier-dev/protocol/messages/structured/voiceAgentTurnV1';
import type { VoiceTranscriptCanonicalEventV1 } from '@happier-dev/protocol/voice/realtime/events';
import type { BackendTargetRefV1 } from '@happier-dev/protocol/backends/targets/backendTargetRef';
import { resolveVoiceAgentRunBackendId } from '@happier-dev/protocol/voice/voiceAgentRunMetadataV1';

import {
    readStoredSessionMessages,
    type SessionMessagesStateLike,
} from "@happier-dev/session-core/messages";
import type { PersistSessionTranscriptMessageInput } from "@happier-dev/session-core/messages";
import { storage } from '@/sync/domains/state/storage';
import Constants from 'expo-constants';
import { Platform } from 'react-native';
import { resolveLocalDeviceLabel } from '@/utils/platform/resolveLocalDeviceLabel';
import type { NormalizedMessage, RawRecord } from "@happier-dev/session-core/raw";
import { fireAndForget } from '@/utils/system/fireAndForget';
import {
    readSafeVoiceRuntimeFailureCode,
    readSafeVoiceRuntimeFailureFacts,
    recordVoiceRuntimeFailure,
    type VoiceRuntimeFailureCause,
} from '@/voice/runtime/voiceRuntimeFailureCode';
import { normalizeNonEmptyString } from '@/voice/shared/normalizeNonEmptyString';
import type { VoiceTranscriptTurn } from './voiceTranscriptEvents';
import { readVoiceTranscriptMessageText } from './voiceTranscriptMessageText';
import { buildVoiceTranscriptNoteMeta, readVoiceContinuationProvenance, type VoiceContinuationProvenance } from './voiceTranscriptNoteMeta';
import { randomUUID } from '@/platform/randomUUID';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import {
    createCanonicalVoiceTranscriptProjector,
    deriveCanonicalVoiceTranscriptEntryId,
    type CanonicalVoiceTranscriptAttempt,
    type CanonicalVoiceTranscriptPersistenceAdmission,
    type CanonicalVoiceTranscriptItem,
    isCanonicalVoiceTranscriptPersistenceEvent,
} from './canonicalProjector';
export { deriveCanonicalVoiceTranscriptEntryId } from './canonicalProjector';

type VoiceTranscriptStateLike = Readonly<{
    sessionMessages?: Record<string, SessionMessagesStateLike<unknown>>;
    applyMessages?: (sessionId: string, messages: NormalizedMessage[]) => void;
}>;

type VoiceTranscriptProjectorDeps = Readonly<{
    getState: () => VoiceTranscriptStateLike;
    persistFinal?: (input: PersistSessionTranscriptMessageInput, accountLifetime?: ServerAccountScopeLifetime) => void | Promise<unknown>;
    nowMs?: () => number;
}>;

export type RealtimeConversationTurnSource =
    NonNullable<Extract<
        ConversationTurnOriginV1,
        { channel: 'realtime_conversation' }
    >['source']>;

/** Opaque exact persistence-event custody owned by this canonical transcript projector. */
declare const admittedCanonicalVoiceTranscriptPersistenceEvent: unique symbol;
export type AdmittedCanonicalVoiceTranscriptPersistenceEvent = Readonly<{
    readonly [admittedCanonicalVoiceTranscriptPersistenceEvent]: true;
}>;

function readRecord(value: unknown): Readonly<Record<string, unknown>> | null {
    if (!value || typeof value !== 'object') return null;
    return value as Readonly<Record<string, unknown>>;
}

function normalizeText(value: unknown): string | null {
    return normalizeNonEmptyString(typeof value === 'string' ? value : String(value ?? ''));
}

function buildVoiceTurnMeta(turn: VoiceTranscriptTurn | null): NormalizedMessage['meta'] {
    if (!turn) return buildRealtimeConversationTurnMeta();
    const runId = normalizeNonEmptyString(turn.runId);
    const streamId = normalizeNonEmptyString(turn.streamId);
    const requestId = normalizeNonEmptyString(turn.requestId);
    const deviceDisplayName = resolveLocalDeviceLabel({ deviceName: Constants.deviceName, platform: Platform.OS });
    return {
        happier: {
            kind: 'voice_agent_turn.v1',
            payload: {
                v: 1,
                epoch: turn.epoch,
                role: turn.role,
                ts: turn.ts,
                voiceAgentId: turn.voiceAgentId,
                ...(runId ? { runId } : {}),
                ...(streamId ? { streamId } : {}),
                ...(requestId ? { requestId } : {}),
                ...(deviceDisplayName ? { deviceDisplayName } : {}),
            } satisfies VoiceAgentTurnV1,
        },
    };
}

export function buildRealtimeConversationTurnMeta(
    source?: RealtimeConversationTurnSource,
): NormalizedMessage['meta'] {
    const deviceDisplayName = resolveLocalDeviceLabel({ deviceName: Constants.deviceName, platform: Platform.OS });
    return {
        happier: {
            kind: 'conversation_turn.v1',
            payload: { v: 1, ...(deviceDisplayName ? { deviceDisplayName } : {}) } satisfies ConversationTurnV1,
            conversationTurnOriginV1: {
                ...REALTIME_CONVERSATION_VOICE_TURN_ORIGIN_V1,
                ...(source ? { source } : {}),
            },
        },
    };
}

export function buildRealtimeConversationRawRecord(params: Readonly<{
    id: string;
    role: 'user' | 'assistant';
    text: string;
    source?: RealtimeConversationTurnSource;
    backendTarget?: BackendTargetRefV1;
}>): RawRecord {
    const meta = buildRealtimeConversationTurnMeta(params.source);
    return params.role === 'user'
        ? {
            role: 'user',
            content: { type: 'text', text: params.text },
            meta,
        }
        : params.backendTarget ? {
            role: 'agent',
            content: { type: 'acp', agentId: resolveVoiceAgentRunBackendId(params.backendTarget),
                data: { type: 'message', message: params.text } },
            meta,
        } : {
            role: 'agent',
            content: {
                type: 'output',
                data: {
                    type: 'assistant',
                    uuid: params.id,
                    message: {
                        role: 'assistant',
                        content: [{ type: 'text', text: params.text }],
                        usage: undefined,
                    },
                },
            },
            meta,
        };
}

export function deriveVoiceTranscriptOptimisticId(params: Readonly<{
    conversationSessionId: string;
    role: 'user' | 'assistant' | 'note';
    text: string;
    turn?: VoiceTranscriptTurn | null;
    localSequence?: number | null;
}>): string {
    const conversationSessionId = normalizeNonEmptyString(params.conversationSessionId) ?? 'unknown';
    const text = normalizeText(params.text) ?? 'empty';
    const turn = params.turn ?? null;
    if (turn) {
        return deriveVoiceAgentTurnLocalId(turn);
    }
    const localSequence = Number.isFinite(params.localSequence) ? Math.trunc(params.localSequence ?? 0) : 0;
    if (params.role === 'user' || params.role === 'assistant') {
        return deriveVoiceAgentTurnProvisionalLocalId({
            transcriptSessionId: conversationSessionId,
            role: params.role,
            sequence: localSequence,
        });
    }
    return [
        'voice-local',
        conversationSessionId,
        params.role,
        localSequence,
    ].join(':');
}

function messageMatchesTurn(message: unknown, nextText: string, nextTurn: VoiceTranscriptTurn | null): boolean {
    if (!nextTurn) return false;
    const record = readRecord(message);
    if (!record) return false;
    const payload = readVoiceAgentTurnPayloadFromMeta(record.meta) as Partial<VoiceAgentTurnV1> | null;
    if (!payload) return false;
    if (payload.voiceAgentId !== nextTurn.voiceAgentId) return false;
    if (payload.epoch !== nextTurn.epoch) return false;
    if (payload.role !== nextTurn.role) return false;
    if (payload.ts !== nextTurn.ts) return false;
    if (nextTurn.runId && payload.runId !== nextTurn.runId) return false;
    if (nextTurn.streamId && payload.streamId !== nextTurn.streamId) return false;
    if (nextTurn.requestId && payload.requestId !== nextTurn.requestId) return false;
    return readVoiceTranscriptMessageText(record) === nextText;
}

function messageMatchesProvisionalTurn(
    message: unknown,
    conversationSessionId: string,
    nextText: string,
    nextTurn: VoiceTranscriptTurn | null,
): boolean {
    if (!nextTurn) return false;
    const record = readRecord(message);
    if (!record) return false;
    if (readVoiceAgentTurnPayloadFromMeta(record.meta)) return false;

    const provisionalId = readVoiceAgentTurnProvisionalLocalId(
        typeof record.localId === 'string'
            ? record.localId
            : typeof record.id === 'string'
                ? record.id
                : null,
    );
    if (!provisionalId) return false;
    if (provisionalId.transcriptSessionId !== conversationSessionId) return false;
    if (provisionalId.role !== nextTurn.role) return false;
    return readVoiceTranscriptMessageText(record) === nextText;
}

function promoteProvisionalMessage(existing: unknown, message: NormalizedMessage): void {
    const record = readRecord(existing);
    if (!record) return;
    if (typeof message.id === 'string' && message.id.trim()) {
        (record as Record<string, unknown>).realID = message.id;
    }
    if (message.meta !== undefined) {
        (record as Record<string, unknown>).meta = message.meta;
    }
}

type TranscriptLocalIdIndex = {
    byLocalId: Map<string, string>;
    indexedIds: readonly string[];
    indexedCount: number;
    firstId: string | undefined;
    lastId: string | undefined;
};

const localIdIndexByMessagesById = new WeakMap<object, TranscriptLocalIdIndex>();

function findExistingProjectedMessage(
    state: VoiceTranscriptStateLike,
    conversationSessionId: string,
    message: NormalizedMessage,
    text: string,
    turn: VoiceTranscriptTurn | null,
): unknown {
    const slice = state.sessionMessages?.[conversationSessionId] as (SessionMessagesStateLike<unknown> & {
        messageIdsOldestFirst?: readonly string[];
        messagesById?: Record<string, unknown>;
        reducerState?: { localIds?: Map<string, string> };
    }) | undefined;

    if (slice && slice.messagesById && typeof slice.messagesById === "object") {
        const messagesById = slice.messagesById;
        const directById = Object.prototype.hasOwnProperty.call(messagesById, message.id)
            ? messagesById[message.id]
            : undefined;
        if (directById !== undefined && turn === null && message.localId === message.id) {
            return directById;
        }

        const localId = typeof message.localId === "string" && message.localId.length > 0 ? message.localId : null;
        if (turn === null) {
            if (directById !== undefined) return directById;
            if (localId !== null) {
                const reducerMappedId = slice.reducerState?.localIds?.get(localId);
                if (reducerMappedId !== undefined && Object.prototype.hasOwnProperty.call(messagesById, reducerMappedId)) {
                    return messagesById[reducerMappedId];
                }
                const ids = slice.messageIdsOldestFirst;
                if (Array.isArray(ids)) {
                    const len = ids.length;
                    const populateIndex = (target: TranscriptLocalIdIndex, start: number): void => {
                        for (let i = start; i < len; i += 1) {
                            const candidateId = ids[i]!;
                            const candidate = messagesById[candidateId];
                            const candidateRecord = readRecord(candidate);
                            const candidateLocalId = typeof candidateRecord?.localId === "string" ? candidateRecord.localId : null;
                            if (candidateLocalId && !target.byLocalId.has(candidateLocalId)) {
                                target.byLocalId.set(candidateLocalId, candidateId);
                            }
                        }
                        target.indexedIds = ids;
                        target.indexedCount = len;
                        target.firstId = len > 0 ? ids[0] : undefined;
                        target.lastId = len > 0 ? ids[len - 1] : undefined;
                    };
                    let index = localIdIndexByMessagesById.get(messagesById);
                    const canExtend = index !== undefined
                        && index.indexedIds === ids
                        && index.indexedCount <= len
                        && (index.indexedCount === 0 || (ids[0] === index.firstId && ids[index.indexedCount - 1] === index.lastId));
                    if (!canExtend) {
                        index = {
                            byLocalId: new Map(),
                            indexedIds: ids,
                            indexedCount: 0,
                            firstId: len > 0 ? ids[0] : undefined,
                            lastId: undefined,
                        };
                        localIdIndexByMessagesById.set(messagesById, index);
                    }
                    populateIndex(index!, index!.indexedCount);
                    let matchedId = index!.byLocalId.get(localId);
                    if (matchedId !== undefined) {
                        const matched = Object.prototype.hasOwnProperty.call(messagesById, matchedId)
                            ? messagesById[matchedId]
                            : undefined;
                        if (readRecord(matched)?.localId === localId) {
                            return matched;
                        }
                        index!.byLocalId.clear();
                        populateIndex(index!, 0);
                        matchedId = index!.byLocalId.get(localId);
                        if (matchedId !== undefined && Object.prototype.hasOwnProperty.call(messagesById, matchedId)) {
                            const rebuiltMatch = messagesById[matchedId];
                            if (readRecord(rebuiltMatch)?.localId === localId) {
                                return rebuiltMatch;
                            }
                        }
                    }
                    return undefined;
                }
            }
        }
    }

    const existingMessages = readStoredSessionMessages(state, conversationSessionId);
    for (let i = 0; i < existingMessages.length; i += 1) {
        const candidate = existingMessages[i];
        const candidateRecord = readRecord(candidate);
        if (
            candidateRecord?.id === message.id
            || (message.localId !== null && candidateRecord?.localId === message.localId)
            || (turn !== null && (
                messageMatchesTurn(candidate, text, turn)
                || messageMatchesProvisionalTurn(candidate, conversationSessionId, text, turn)
            ))
        ) {
            return candidate;
        }
    }
    return undefined;
}

function upsertProjectedMessage(
    state: VoiceTranscriptStateLike,
    conversationSessionId: string,
    message: NormalizedMessage,
    text: string,
    turn: VoiceTranscriptTurn | null,
    replaceExisting: boolean,
): NormalizedMessage {
    const existing = findExistingProjectedMessage(state, conversationSessionId, message, text, turn);
    if (existing) {
        const existingRecord = readRecord(existing);
        if (messageMatchesProvisionalTurn(existing, conversationSessionId, text, turn)) {
            promoteProvisionalMessage(existing, message);
            return message;
        }
        if (replaceExisting && readVoiceTranscriptMessageText(existingRecord) !== text) {
            const replacement = typeof existingRecord?.createdAt === 'number' && Number.isFinite(existingRecord.createdAt)
                ? { ...message, createdAt: existingRecord.createdAt } as NormalizedMessage
                : message;
            state.applyMessages?.(conversationSessionId, [replacement]);
            return replacement;
        }
        return message;
    }
    state.applyMessages?.(conversationSessionId, [message]);
    return message;
}

export function createVoiceTranscriptProjector(deps: VoiceTranscriptProjectorDeps) {
    const nowMs = deps.nowMs ?? (() => Date.now());
    let localProjectionSequence = 0;
    let lastLocalProjectionCreatedAt = Number.NEGATIVE_INFINITY;
    // The server assigns transcript sequence in request-arrival order, so one
    // attempt-local tail must order every final row, not only corrections that
    // share a local id. Keeping only the tail also bounds projector bookkeeping
    // while End Voice can still drain exactly the attempt it releases.
    const pendingCanonicalPersistenceTailByAttempt = new Map<string, Promise<void>>();

    const canonicalPersistenceAttemptKey = (input: Readonly<{
        sessionId: string;
        attemptIdentity: string;
    }>): string => `${input.sessionId.length}:${input.sessionId}${input.attemptIdentity}`;

    const persistCanonicalFinal = (
        input: PersistSessionTranscriptMessageInput,
        attemptIdentity: string,
        source: RealtimeConversationTurnSource | null | undefined,
        accountLifetime: ServerAccountScopeLifetime | undefined,
    ): void => {
        if (!deps.persistFinal) return;
        const attemptKey = canonicalPersistenceAttemptKey({
            sessionId: input.sessionId,
            attemptIdentity,
        });
        const invoke = (): Promise<void> => {
            try {
                return Promise.resolve(accountLifetime ? deps.persistFinal?.(input, accountLifetime) : deps.persistFinal?.(input)).then(() => undefined);
            } catch (error) {
                return Promise.reject(error);
            }
        };
        const previous = pendingCanonicalPersistenceTailByAttempt.get(attemptKey);
        const pending = previous
            ? previous.catch(() => undefined).then(invoke)
            : invoke();
        pendingCanonicalPersistenceTailByAttempt.set(attemptKey, pending);
        const retireSettledTail = (): void => {
            if (pendingCanonicalPersistenceTailByAttempt.get(attemptKey) === pending) {
                pendingCanonicalPersistenceTailByAttempt.delete(attemptKey);
            }
        };
        void pending.then(
            retireSettledTail,
            retireSettledTail,
        );
        fireAndForget(pending, {
            tag: 'VoiceTranscriptProjector.persistFinal',
            // A rejected write leaves no row anywhere: a canonical final is never
            // projected optimistically, so the authoritative turn simply vanishes.
            onError: (error) => nameCanonicalTranscriptDrop(
                input.sessionId,
                'transcript_persist_failed',
                readSafeVoiceRuntimeFailureCode(error) ?? 'voice_transcript_persist_failed',
                source,
                readSafeVoiceRuntimeFailureFacts(error).failureCause,
            ),
        });
    };

    const settleCanonicalAttempt = async (input: Readonly<{
        conversationSessionId: string;
        attemptIdentity: string;
    }>): Promise<void> => {
        const attemptKey = canonicalPersistenceAttemptKey({
            sessionId: input.conversationSessionId,
            attemptIdentity: input.attemptIdentity,
        });
        for (;;) {
            const admittedTail = pendingCanonicalPersistenceTailByAttempt.get(attemptKey);
            if (!admittedTail) return;
            // Loop so a same-attempt final admitted while the observed tail is
            // settling is included without waiting on another attempt.
            await Promise.allSettled([admittedTail]);
            if (pendingCanonicalPersistenceTailByAttempt.get(attemptKey) === admittedTail) {
                pendingCanonicalPersistenceTailByAttempt.delete(attemptKey);
                return;
            }
        }
    };

    const settleAdmittedCanonicalPersistence = async (input: Readonly<{
        conversationSessionId: string;
        attemptIdentity: string;
    }>): Promise<void> => {
        const attemptKey = canonicalPersistenceAttemptKey({
            sessionId: input.conversationSessionId,
            attemptIdentity: input.attemptIdentity,
        });
        // Capture the tail synchronously after projection. Later finals must not
        // indefinitely postpone an identity notification for the row whose
        // persistence was already admitted.
        const admittedTail = pendingCanonicalPersistenceTailByAttempt.get(attemptKey);
        if (!admittedTail) return;
        await Promise.allSettled([admittedTail]);
    };

    const projectTextMessage = (params: Readonly<{
        conversationSessionId: string;
        text: string;
        role: 'user' | 'assistant' | 'note';
        turn?: VoiceTranscriptTurn | null;
        canonicalItem?: Pick<
            CanonicalVoiceTranscriptItem,
            'attemptIdentity' | 'itemId' | 'revision'
        > | null;
        source?: RealtimeConversationTurnSource | null;
        continuation?: VoiceContinuationProvenance;
        localId?: string;
        createdAt?: number;
        persistBeforeProjection?: boolean;
        accountLifetime?: ServerAccountScopeLifetime;
    }>): NormalizedMessage | null => {
        const conversationSessionId = normalizeNonEmptyString(params.conversationSessionId);
        // The ordinary transcript format requires a text body. Its non-relative
        // fallback is not UI copy: current viewers render the stored provenance.
        const text = params.continuation ? 'Voice continued.' : normalizeText(params.text);
        if (params.continuation && (params.role !== 'note' || params.continuation.conversation.sessionId !== conversationSessionId)) return null;
        if (!conversationSessionId || !text) {
            // An authoritative final with no text is the last silent way a turn
            // can vanish: no row is written and no other owner observes it.
            if (conversationSessionId && params.canonicalItem && params.role !== 'note') {
                nameCanonicalTranscriptDrop(
                    conversationSessionId,
                    'transcript_final_text_empty',
                    'voice_transcript_final_text_empty',
                    params.source,
                );
            }
            return null;
        }
        const turn = params.turn ?? null;
        const createdAt = params.continuation && params.createdAt !== undefined ? params.createdAt
            : turn?.ts ?? Math.max(nowMs(), lastLocalProjectionCreatedAt + 1);
        if (!turn) lastLocalProjectionCreatedAt = createdAt;
        const localSequence = turn ? null : ++localProjectionSequence;
        const canonicalItem = params.canonicalItem ?? null;
        const id = params.localId ?? (params.continuation ? `voice-note:${randomUUID()}` : canonicalItem && params.role !== 'note'
            ? deriveCanonicalVoiceTranscriptEntryId({
                attemptIdentity: canonicalItem.attemptIdentity,
                itemId: canonicalItem.itemId,
                role: params.role,
            })
            : deriveVoiceTranscriptOptimisticId({
                conversationSessionId,
                role: params.role,
                text,
                turn,
                localSequence,
            }));
        const message: NormalizedMessage = params.role === 'user'
            ? {
                id,
                localId: id,
                createdAt,
                isSidechain: false,
                role: 'user',
                content: { type: 'text', text },
                meta: canonicalItem
                    ? buildRealtimeConversationTurnMeta(params.source ?? undefined)
                    : buildVoiceTurnMeta(turn),
            }
            : {
                id,
                localId: id,
                createdAt,
                isSidechain: false,
                role: 'agent',
                content: [{ type: 'text', text, uuid: id, parentUUID: null }],
                meta: canonicalItem
                    ? buildRealtimeConversationTurnMeta(params.source ?? undefined)
                    : params.role === 'note'
                        ? buildVoiceTranscriptNoteMeta(params.continuation ? { continuation: params.continuation } : undefined)
                        : buildVoiceTurnMeta(turn),
        };
        if (params.continuation || params.persistBeforeProjection) {
            // Durable host text enters the timeline only through its ordinary
            // acknowledged, Account-encrypted transcript row from the sync owner.
            return message;
        }
        if (canonicalItem && params.role !== 'note' && deps.persistFinal) {
            persistCanonicalFinal({
                sessionId: conversationSessionId,
                localId: id,
                createdAt: message.createdAt,
                rawRecord: buildRealtimeConversationRawRecord({
                    id,
                    role: params.role,
                    text,
                    source: params.source ?? undefined,
                }),
                messageRole: params.role === 'user' ? 'user' : 'agent',
            }, canonicalItem.attemptIdentity, params.source, params.accountLifetime);
            return message;
        }
        return upsertProjectedMessage(
            deps.getState(),
            conversationSessionId,
            message,
            text,
            turn,
            canonicalItem !== null,
        );

    };

    const EMPTY_CANONICAL_ITEMS: readonly CanonicalVoiceTranscriptItem[] = Object.freeze([]);
    const canonicalProjectors = new Map<string, ReturnType<typeof createCanonicalVoiceTranscriptProjector>>();
    const canonicalSnapshots = new Map<string, readonly CanonicalVoiceTranscriptItem[]>();
    // The local runtime has one admitted microphone. Its draft overlays the
    // same transcript snapshot and never passes through durable finalization.
    let localCapture: Readonly<{ sessionId: string; item: CanonicalVoiceTranscriptItem }> | null = null;
    const canonicalListeners = new Map<string, Set<() => void>>();
    const canonicalSourceByConversation = new Map<string, RealtimeConversationTurnSource>();
    type CanonicalWriteContext = Readonly<{
        source?: RealtimeConversationTurnSource | null;
        accountLifetime?: ServerAccountScopeLifetime;
    }>;
    const canonicalAttemptByConversation = new Map<string, CanonicalVoiceTranscriptAttempt & Pick<CanonicalWriteContext, 'accountLifetime'>>();
    type AdmittedCanonicalPersistenceEvent = Readonly<{
        canonicalAdmission: CanonicalVoiceTranscriptPersistenceAdmission;
        conversationSessionId: string;
        projector: ReturnType<typeof createCanonicalVoiceTranscriptProjector>;
        sourceKey: string;
        writeContext: CanonicalWriteContext;
    }>;
    const admittedCanonicalPersistenceEvents = new WeakMap<
        AdmittedCanonicalVoiceTranscriptPersistenceEvent,
        AdmittedCanonicalPersistenceEvent
    >();
    // Commit temporarily projects the admission's exact captured source onto
    // its durable row identity so the synchronous low-level persistence
    // callback cannot accidentally read a newer generation's mutable source.
    // Keeping this scoped to commit also lets a pending final and correction
    // share one row without overwriting each other's custody.
    const admittedCanonicalPersistenceEventWriteContextByKey = new Map<
        string,
        CanonicalWriteContext
    >();
    const admittedCanonicalPersistenceEventSourceKey = (
        conversationSessionId: string,
        item: Pick<CanonicalVoiceTranscriptItem, 'attemptIdentity' | 'itemId' | 'role'>,
    ): string => `${conversationSessionId.length}:${conversationSessionId}${deriveCanonicalVoiceTranscriptEntryId({
        attemptIdentity: item.attemptIdentity,
        itemId: item.itemId,
        role: item.role,
    })}`;
    /**
     * Guards already named for the current attempt of each conversation.
     *
     * A refused or unwritable authoritative final repeats for every later event
     * of the same turn, so the record is bounded to one line per guard per
     * attempt — the same discipline the provider runtime uses — and is cleared
     * when the next attempt begins.
     */
    const namedCanonicalDropsByConversation = new Map<string, Set<string>>();

    /**
     * Name an authoritative transcript event this owner refused or failed to
     * write. Nothing else observes these outcomes: a rejected projection and a
     * failed write both leave the conversation running with no row and no
     * distinction from a provider that never spoke.
     */
    const nameCanonicalTranscriptDrop = (
        conversationSessionId: string,
        kind: string,
        reason: string,
        sourceOverride?: RealtimeConversationTurnSource | null,
        failureCause?: VoiceRuntimeFailureCause,
    ): void => {
        let named = namedCanonicalDropsByConversation.get(conversationSessionId);
        if (!named) {
            named = new Set();
            namedCanonicalDropsByConversation.set(conversationSessionId, named);
        }
        if (named.has(kind)) return;
        named.add(kind);
        const source = sourceOverride === undefined
            ? canonicalSourceByConversation.get(conversationSessionId)
            : sourceOverride;
        recordVoiceRuntimeFailure(
            source ? `${source.pluginId}/${source.contributionId}` : 'voice.transcript',
            'transcript_dropped',
            kind,
            reason,
            undefined,
            undefined,
            failureCause,
        );
    };

    const writeContextForCanonicalItem = (
        conversationSessionId: string,
        item: CanonicalVoiceTranscriptItem,
    ): CanonicalWriteContext => {
        const sourceKey = admittedCanonicalPersistenceEventSourceKey(conversationSessionId, item);
        return admittedCanonicalPersistenceEventWriteContextByKey.get(sourceKey) ?? {
            source: canonicalSourceByConversation.get(conversationSessionId),
            accountLifetime: canonicalAttemptByConversation.get(conversationSessionId)?.accountLifetime,
        };
    };

    const publishCanonicalSnapshot = (conversationSessionId: string): void => {
        const projector = canonicalProjectors.get(conversationSessionId);
        const canonical = projector?.snapshot() ?? EMPTY_CANONICAL_ITEMS;
        const next = localCapture?.sessionId === conversationSessionId
            ? Object.freeze([...canonical, localCapture.item])
            : canonical;
        if (next === EMPTY_CANONICAL_ITEMS) canonicalSnapshots.delete(conversationSessionId);
        else canonicalSnapshots.set(conversationSessionId, next);
        for (const listener of canonicalListeners.get(conversationSessionId) ?? []) listener();
    };

    const getCanonicalProjector = (conversationSessionId: string) => {
        const existing = canonicalProjectors.get(conversationSessionId);
        if (existing) return existing;
        const created = createCanonicalVoiceTranscriptProjector({
            nowMs,
            persistFinal: (item) => {
                projectTextMessage({
                    conversationSessionId,
                    text: item.text,
                    role: item.role,
                    canonicalItem: item,
                    ...writeContextForCanonicalItem(conversationSessionId, item),
                });
            },
            onDiagnostic: (diagnostic) => {
                nameCanonicalTranscriptDrop(
                    conversationSessionId,
                    `transcript_projection_${diagnostic.code}`,
                    'voice_transcript_projection_rejected',
                );
            },
        });
        canonicalProjectors.set(conversationSessionId, created);
        canonicalSnapshots.set(conversationSessionId, EMPTY_CANONICAL_ITEMS);
        return created;
    };

    type NoteTextInput = Readonly<{ conversationSessionId: string; text: string; continuation?: VoiceContinuationProvenance;
        backendTarget?: BackendTargetRefV1; localId?: string; createdAt?: number; persist?: boolean;
        accountLifetime?: ServerAccountScopeLifetime }>;
    function projectNoteText(params: NoteTextInput & { continuation: VoiceContinuationProvenance }): Promise<NormalizedMessage>;
    function projectNoteText(params: NoteTextInput & { continuation?: undefined }): NormalizedMessage | null;
    function projectNoteText(params: NoteTextInput): NormalizedMessage | null | Promise<NormalizedMessage>;
    function projectNoteText(params: NoteTextInput) {
        const message = projectTextMessage({
            ...params,
            role: 'note',
            ...(params.persist ? { persistBeforeProjection: true } : {}),
        });
        if (!params.continuation && !params.persist) return message;
        return (async () => {
            try {
                const localId = message?.localId;
                if (!message || !localId || !deps.persistFinal) throw new Error('voice_continuation_persist_unavailable');
                const input: PersistSessionTranscriptMessageInput = {
                    sessionId: params.conversationSessionId, localId, createdAt: message.createdAt,
                    messageRole: 'agent', rawRecord: { ...buildRealtimeConversationRawRecord({ id: localId, role: 'assistant',
                        text: params.continuation ? 'Voice continued.' : params.text,
                        backendTarget: params.backendTarget }), meta: message.meta },
                };
                if (params.accountLifetime) await deps.persistFinal(input, params.accountLifetime);
                else await deps.persistFinal(input);
                return message;
            } catch (error) {
                recordVoiceRuntimeFailure('voice.transcript', 'transcript_dropped', 'continuation_persist_failed',
                    readSafeVoiceRuntimeFailureCode(error) ?? 'voice_continuation_persist_failed',
                    undefined, undefined, readSafeVoiceRuntimeFailureFacts(error).failureCause);
                throw error;
            }
        })();
    }

    return {
        persistSpokenAssistantText: async (params: Readonly<{ conversationSessionId: string; text: string }>): Promise<NormalizedMessage | null> => {
            const conversationSessionId = normalizeNonEmptyString(params.conversationSessionId);
            if (!conversationSessionId) return null;
            const text = params.text.trim();
            const message = projectTextMessage({ conversationSessionId, text, role: 'assistant',
                localId: `voice-spoken:${randomUUID()}`, persistBeforeProjection: true });
            if (!message) return null;
            try {
                if (!deps.persistFinal || !message.localId) throw new Error('voice_transcript_persist_failed');
                await deps.persistFinal({
                    sessionId: conversationSessionId,
                    localId: message.localId,
                    createdAt: message.createdAt,
                    messageRole: 'agent',
                    rawRecord: buildRealtimeConversationRawRecord({ id: message.id, role: 'assistant', text }),
                });
                return message;
            } catch (error) {
                nameCanonicalTranscriptDrop(conversationSessionId, 'transcript_persist_failed',
                    readSafeVoiceRuntimeFailureCode(error) ?? 'voice_transcript_persist_failed',
                    undefined, readSafeVoiceRuntimeFailureFacts(error).failureCause);
                throw error;
            }
        },
        projectUserText: (params: Readonly<{ conversationSessionId: string; text: string; turn?: VoiceTranscriptTurn | null }>) =>
            projectTextMessage({ ...params, role: 'user' }),
        projectAssistantText: (params: Readonly<{ conversationSessionId: string; text: string; turn?: VoiceTranscriptTurn | null }>) =>
            projectTextMessage({ ...params, role: 'assistant' }),
        projectNoteText,
        projectCanonicalEvent: (params: Readonly<{
            conversationSessionId: string;
            event: VoiceTranscriptCanonicalEventV1;
            source?: RealtimeConversationTurnSource;
        }>) => {
            if (params.source) {
                canonicalSourceByConversation.set(params.conversationSessionId, params.source);
            } else {
                canonicalSourceByConversation.delete(params.conversationSessionId);
            }
            const result = getCanonicalProjector(params.conversationSessionId).project(params.event);
            if (result.status === 'applied') {
                if (result.item) {
                    canonicalAttemptByConversation.set(params.conversationSessionId, Object.freeze({
                        epoch: result.item.epoch,
                        attemptIdentity: result.item.attemptIdentity,
                        accountLifetime: canonicalAttemptByConversation.get(params.conversationSessionId)?.accountLifetime,
                    }));
                }
                publishCanonicalSnapshot(params.conversationSessionId);
            }
            return result;
        },
        admitCanonicalPersistenceEvent: (params: Readonly<{
            conversationSessionId: string;
            event: VoiceTranscriptCanonicalEventV1;
            source?: RealtimeConversationTurnSource;
        }>): AdmittedCanonicalVoiceTranscriptPersistenceEvent | null => {
            if (!isCanonicalVoiceTranscriptPersistenceEvent(params.event)) return null;
            if (params.source) {
                canonicalSourceByConversation.set(params.conversationSessionId, params.source);
            } else {
                canonicalSourceByConversation.delete(params.conversationSessionId);
            }
            const projector = getCanonicalProjector(params.conversationSessionId);
            const canonicalAdmission = projector.admitPersistenceEvent(params.event);
            if (!canonicalAdmission) return null;
            const attempt = projector.currentAttempt();
            if (!attempt || attempt.epoch !== params.event.epoch) {
                projector.releaseAdmittedPersistenceEvent(canonicalAdmission);
                return null;
            }
            const sourceKey = admittedCanonicalPersistenceEventSourceKey(
                params.conversationSessionId,
                {
                    attemptIdentity: attempt.attemptIdentity,
                    itemId: params.event.itemId,
                    role: params.event.role,
                },
            );
            const admission = Object.freeze({}) as AdmittedCanonicalVoiceTranscriptPersistenceEvent;
            admittedCanonicalPersistenceEvents.set(admission, Object.freeze({
                canonicalAdmission,
                conversationSessionId: params.conversationSessionId,
                projector,
                sourceKey,
                writeContext: {
                    source: params.source ?? null,
                    accountLifetime: canonicalAttemptByConversation.get(params.conversationSessionId)?.accountLifetime,
                },
            }));
            return admission;
        },
        commitAdmittedCanonicalPersistenceEvent: (
            admission: AdmittedCanonicalVoiceTranscriptPersistenceEvent,
        ): string | null => {
            const admitted = admittedCanonicalPersistenceEvents.get(admission);
            if (!admitted) return null;
            const previousContext = admittedCanonicalPersistenceEventWriteContextByKey.get(admitted.sourceKey);
            admittedCanonicalPersistenceEventWriteContextByKey.set(admitted.sourceKey, admitted.writeContext);
            try {
                const committed = admitted.projector.commitAdmittedPersistenceEvent(
                    admitted.canonicalAdmission,
                );
                if (!committed) return null;
                if (
                    committed.appliedToCurrentSnapshot
                    && canonicalProjectors.get(admitted.conversationSessionId) === admitted.projector
                ) {
                    canonicalAttemptByConversation.set(admitted.conversationSessionId, Object.freeze({
                        epoch: committed.item.epoch,
                        attemptIdentity: committed.item.attemptIdentity,
                        accountLifetime: admitted.writeContext.accountLifetime,
                    }));
                    publishCanonicalSnapshot(admitted.conversationSessionId);
                }
                return deriveCanonicalVoiceTranscriptEntryId({
                    attemptIdentity: committed.item.attemptIdentity,
                    itemId: committed.item.itemId,
                    role: committed.item.role,
                });
            } finally {
                admittedCanonicalPersistenceEvents.delete(admission);
                if (previousContext) {
                    admittedCanonicalPersistenceEventWriteContextByKey.set(
                        admitted.sourceKey,
                        previousContext,
                    );
                } else {
                    admittedCanonicalPersistenceEventWriteContextByKey.delete(admitted.sourceKey);
                }
            }
        },
        releaseAdmittedCanonicalPersistenceEvent: (
            admission: AdmittedCanonicalVoiceTranscriptPersistenceEvent,
        ): boolean => {
            const admitted = admittedCanonicalPersistenceEvents.get(admission);
            if (!admitted) return false;
            admittedCanonicalPersistenceEvents.delete(admission);
            return admitted.projector.releaseAdmittedPersistenceEvent(admitted.canonicalAdmission);
        },
        setLocalCapturePartial: (sessionId: string, text: string): void => {
            const previousSessionId = localCapture?.sessionId;
            if (previousSessionId === sessionId && localCapture?.item.text === text) return;
            localCapture = { sessionId, item: {
                epoch: 0, attemptIdentity: 'local-capture', itemId: 'input', role: 'user',
                text, final: false, corrected: false, revision: 1,
                createdAt: localCapture?.sessionId === sessionId ? localCapture.item.createdAt : nowMs(),
                firstSequence: 0, lastSequence: 0, provenance: 'live', announce: 'none',
            } };
            if (previousSessionId && previousSessionId !== sessionId) publishCanonicalSnapshot(previousSessionId);
            publishCanonicalSnapshot(sessionId);
        },
        readLocalCapturePartial: (sessionId: string): CanonicalVoiceTranscriptItem | null =>
            localCapture?.sessionId === sessionId ? localCapture.item : null,
        clearLocalCapturePartial: (): void => {
            const previousSessionId = localCapture?.sessionId;
            if (!previousSessionId) return;
            localCapture = null;
            publishCanonicalSnapshot(previousSessionId);
        },
        beginCanonicalAttempt: (conversationSessionId: string, accountLifetime?: ServerAccountScopeLifetime): CanonicalVoiceTranscriptAttempt => {
            const attempt = getCanonicalProjector(conversationSessionId).beginAttempt();
            namedCanonicalDropsByConversation.delete(conversationSessionId);
            canonicalAttemptByConversation.set(conversationSessionId, { ...attempt, accountLifetime });
            publishCanonicalSnapshot(conversationSessionId);
            return attempt;
        },
        resetCanonicalEpoch: (conversationSessionId: string, epoch: number): boolean => {
            const projector = getCanonicalProjector(conversationSessionId);
            const reset = projector.resetEpoch(epoch);
            if (reset) {
                const attempt = projector.currentAttempt();
                if (attempt) canonicalAttemptByConversation.set(conversationSessionId, {
                    ...attempt,
                    accountLifetime: canonicalAttemptByConversation.get(conversationSessionId)?.accountLifetime,
                });
                publishCanonicalSnapshot(conversationSessionId);
            }
            return reset;
        },
        releaseCanonicalConversation: async (
            conversationSessionId: string,
            attemptIdentity: string,
        ): Promise<boolean> => {
            await settleCanonicalAttempt({ conversationSessionId, attemptIdentity });
            if (
                canonicalAttemptByConversation.get(conversationSessionId)?.attemptIdentity
                !== attemptIdentity
            ) {
                return false;
            }
            const listeners = canonicalListeners.get(conversationSessionId);
            canonicalProjectors.delete(conversationSessionId);
            canonicalSnapshots.delete(conversationSessionId);
            canonicalListeners.delete(conversationSessionId);
            canonicalSourceByConversation.delete(conversationSessionId);
            canonicalAttemptByConversation.delete(conversationSessionId);
            namedCanonicalDropsByConversation.delete(conversationSessionId);
            for (const listener of listeners ?? []) listener();
            return true;
        },
        settleAdmittedCanonicalPersistence,
        canonicalSnapshot: (conversationSessionId: string): readonly CanonicalVoiceTranscriptItem[] => {
            return canonicalSnapshots.get(conversationSessionId) ?? EMPTY_CANONICAL_ITEMS;
        },
        subscribeCanonical: (conversationSessionId: string, listener: () => void): (() => void) => {
            let listeners = canonicalListeners.get(conversationSessionId);
            if (!listeners) {
                listeners = new Set();
                canonicalListeners.set(conversationSessionId, listeners);
            }
            listeners.add(listener);
            return () => {
                const current = canonicalListeners.get(conversationSessionId);
                current?.delete(listener);
                if (current?.size === 0) canonicalListeners.delete(conversationSessionId);
            };
        },
        canonicalProjectorCount: (): number => canonicalProjectors.size,
    };
}

export const voiceTranscriptProjector = createVoiceTranscriptProjector({
    getState: () => storage.getState(),
    persistFinal: async (input, admittedLifetime) => {
        const continuation = readVoiceContinuationProvenance(input.rawRecord.meta);
        const lifetime = admittedLifetime ?? (continuation ? captureActiveServerAccountScopeLifetime() : null);
        if (continuation && lifetime?.scope.serverId !== continuation.conversation.serverId) {
            throw new Error('Voice continuation Home unavailable');
        }
        const { sync } = await import('@/sync/sync');
        if (lifetime) await sync.persistSessionTranscriptMessage(input, lifetime);
        else await sync.persistSessionTranscriptMessage(input);
        if (input.rawRecord.role === 'user' && input.rawRecord.content.type === 'text') {
            const text = input.rawRecord.content.text;
            fireAndForget(import('@/voice/persistence/voiceConversationTitle').then(({ publishVoiceConversationFirstHumanTitle }) =>
                publishVoiceConversationFirstHumanTitle(input.sessionId, text, lifetime ?? undefined)), { tag: 'voice.firstHumanTitle' });
        }
    },
});
