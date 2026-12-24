import type {
    Update,
    UserMessage,
} from '../types';
import { SessionMessageContentSchema, UserMessageSchema } from '../types';
import { AgentSessionRuntimeEventSchema } from '@happier-dev/protocol/runtime/agentSessionV1';
import { SessionInputAdmissionReceiptV1Schema, readSessionInputAuthority } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { deriveSessionInputActionRequestAttributionV1 } from '@happier-dev/protocol/actions/actionRequestAttributionV1';
import { coerceSessionUserPromptV1 } from '@happier-dev/protocol/sessions/messages/coerceSessionUserPromptV1';
import { readPendingLocalId } from '@happier-dev/protocol/sessions/pending/pendingLocalId';
import { summarizeValueShapeForLog } from '@/diagnostics/eventShapeForLog';
import {
    detectSessionTurnLifecycleEvent,
    isBareSessionReadyEvent,
} from '@/session/shared/sessionTurnLifecycle';
import { readSessionHistoryReplayProvenance } from './sessionMessageCatchUp';
import { openSessionMessageContent, type SessionStoredContentCryptoContext } from '@/session/transport/encryption/sessionEncryptionContext';

type ConnectedServiceTurnLifecycleEvent = 'prompt_or_steer' | 'task_started' | 'assistant_message_end' | 'turn_cancelled';

function readCommittedUserMessageSeq(value: unknown): number | null {
    return Number.isSafeInteger(value) && (value as number) >= 0 ? value as number : null;
}

function readCommittedUserMessageLocalId(message: UserMessage, transportLocalId: string | null): string | null {
    return readPendingLocalId(transportLocalId) ?? readPendingLocalId(message.localId);
}

function observeCommittedUserMessageSeq(params: Readonly<{
    message: UserMessage;
    transportLocalId: string | null;
    msgSeq: unknown;
    observe?: (params: { localId: string | null | undefined; seq: number }) => void;
}>): void {
    const seq = readCommittedUserMessageSeq(params.msgSeq);
    if (seq === null) return;
    params.observe?.({
        localId: readCommittedUserMessageLocalId(params.message, params.transportLocalId),
        seq,
    });
}

function mapSessionTurnLifecycleToConnectedServiceEvent(value: unknown): ConnectedServiceTurnLifecycleEvent | null {
    const event = detectSessionTurnLifecycleEvent(value);
    if (event === 'task_started') return 'task_started';
    if (event === 'ready') {
        return isBareSessionReadyEvent(value) ? 'turn_cancelled' : 'assistant_message_end';
    }
    if (event === 'turn_cancelled' || event === 'turn_aborted' || event === 'turn_failed') {
        return 'turn_cancelled';
    }
    if (event === 'task_complete') {
        return 'assistant_message_end';
    }
    if (value !== null && typeof value === 'object' && typeof (value as { kind?: unknown }).kind === 'string') {
        const runtimeEvent = AgentSessionRuntimeEventSchema.safeParse(value);
        if (runtimeEvent.success) {
            if (runtimeEvent.data.kind === 'turn-start') return 'prompt_or_steer';
            if (runtimeEvent.data.kind === 'turn-cancelled'
                || runtimeEvent.data.kind === 'turn-failed'
                || runtimeEvent.data.kind === 'runtime-ended') {
                return 'turn_cancelled';
            }
            if (runtimeEvent.data.kind === 'turn-complete') {
                return 'assistant_message_end';
            }
        }
    }
    return null;
}

export function handleSessionNewMessageUpdate(params: {
    update: Update;
    /** Canonical bound Home; undefined is unavailable, null is a legacy Home. */
    serverId: string | null | undefined;
    sessionId: string;
    receivedMessageIds: Set<string>;
    lastObservedMessageSeq: number;
    lastObservedUserMessageSeq: number;
    emit: (event: 'user-message' | 'message', payload: unknown) => void;
    observeMessage?: (message: unknown, seq: number | null) => void;
    observeCommittedUserMessageSeq?: (params: { localId: string | null | undefined; seq: number }) => void;
    consumeLocallyAuthoredTranscriptObservationLocalId?: (localId: string) => boolean;
    onConnectedServiceTurnLifecycleEvent?: (event: 'prompt_or_steer' | 'task_started' | 'assistant_message_end' | 'turn_cancelled') => void;
    debug: (message: string, data?: unknown) => void;
    debugLargeJson: (message: string, data: unknown) => void;
} & SessionStoredContentCryptoContext): {
    handled: boolean;
    lastObservedMessageSeq: number;
    lastObservedUserMessageSeq: number;
} {
    if (params.update.body?.t !== 'new-message') {
        return {
            handled: false,
            lastObservedMessageSeq: params.lastObservedMessageSeq,
            lastObservedUserMessageSeq: params.lastObservedUserMessageSeq,
        };
    }
    if (params.update.body.sid !== params.sessionId) {
        return {
            handled: true,
            lastObservedMessageSeq: params.lastObservedMessageSeq,
            lastObservedUserMessageSeq: params.lastObservedUserMessageSeq,
        };
    }
    if (params.update.body.delivery !== 'full') {
        throw new Error('Session runtime requires full message delivery');
    }

    const rawInputAdmissionReceipt = params.update.body.message.inputAdmissionReceipt;
    const inputAdmissionReceipt = rawInputAdmissionReceipt == null
        ? null
        : SessionInputAdmissionReceiptV1Schema.safeParse(rawInputAdmissionReceipt);
    if (inputAdmissionReceipt !== null && !inputAdmissionReceipt.success) {
        return {
            handled: true,
            lastObservedMessageSeq: params.lastObservedMessageSeq,
            lastObservedUserMessageSeq: params.lastObservedUserMessageSeq,
        };
    }
    const messageId = params.update.body.message.id;
    const hasMessageId = typeof messageId === 'string' && messageId.length > 0;
    const markMessageIdAsReceived = () => {
        if (hasMessageId) {
            params.receivedMessageIds.add(messageId);
        }
    };
    if (hasMessageId && params.receivedMessageIds.has(messageId)) {
        return {
            handled: true,
            lastObservedMessageSeq: params.lastObservedMessageSeq,
            lastObservedUserMessageSeq: params.lastObservedUserMessageSeq,
        };
    }

    const parsedContent = SessionMessageContentSchema.safeParse(params.update.body.message.content);
    if (!parsedContent.success) {
        const rawContent = params.update.body.message.content;
        params.debug('[SOCKET] [UPDATE] Ignoring new-message with invalid content envelope', {
            issues: parsedContent.error.issues.map((i) => ({
                code: i.code,
                path: i.path,
                expected: 'expected' in i ? i.expected : undefined,
                received: 'received' in i ? i.received : undefined,
            })),
            contentShape: summarizeValueShapeForLog(rawContent),
        });
        markMessageIdAsReceived();
        return {
            handled: true,
            lastObservedMessageSeq: params.lastObservedMessageSeq,
            lastObservedUserMessageSeq: params.lastObservedUserMessageSeq,
        };
    }

    let body: unknown;
    try {
        body = openSessionMessageContent({ ...params, content: parsedContent.data });
    } catch (error) {
        params.debug('[SOCKET] [UPDATE] Rejected unavailable Session message content', { error, messageId });
        return {
            handled: true,
            lastObservedMessageSeq: params.lastObservedMessageSeq,
            lastObservedUserMessageSeq: params.lastObservedUserMessageSeq,
        };
    }

    let nextLastObservedMessageSeq = params.lastObservedMessageSeq;
    if (params.serverId === undefined && (params.update.body.message.messageRole === 'user'
        || body !== null && typeof body === 'object' && 'role' in body && body.role === 'user')) {
        params.debug('[SOCKET] [UPDATE] Session Home identity unavailable; retaining original observation', { messageId });
        return {
            handled: true,
            lastObservedMessageSeq: params.lastObservedMessageSeq,
            lastObservedUserMessageSeq: params.lastObservedUserMessageSeq,
        };
    }
    let nextLastObservedUserMessageSeq = params.lastObservedUserMessageSeq;
    const msgSeq = params.update.body.message.seq;
    const isStrictlyNewMessageSeq = typeof msgSeq === 'number'
        && Number.isFinite(msgSeq)
        && msgSeq > params.lastObservedMessageSeq;
    if (typeof msgSeq === 'number' && Number.isFinite(msgSeq)) {
        nextLastObservedMessageSeq = Math.max(nextLastObservedMessageSeq, msgSeq);
    }

    const localId = params.update.body.message.localId ?? null;
    const bodyWithLocalId =
        params.update.body.message.localId === undefined
            ? body
            : {
                ...(body as any),
                localId: params.update.body.message.localId,
            };
    const transportCreatedAt =
        typeof params.update.body.message.createdAt === 'number' && Number.isFinite(params.update.body.message.createdAt)
            ? params.update.body.message.createdAt
            : typeof params.update.createdAt === 'number' && Number.isFinite(params.update.createdAt)
                ? params.update.createdAt
                : undefined;
    const historyReplayProvenance = readSessionHistoryReplayProvenance(params.update);
    const isLocallyAuthoredTranscriptObservation = localId !== null
        && params.consumeLocallyAuthoredTranscriptObservationLocalId?.(localId) === true;
    const admittedReceipt = inputAdmissionReceipt?.success ? inputAdmissionReceipt.data : undefined;
    const bodyWithTransportFields = {
        ...(bodyWithLocalId as any),
        inputAdmissionReceipt: admittedReceipt,
        callerInputConstraints: admittedReceipt?.callerInputConstraints,
        // Authored plaintext/E2EE body fields never establish requester identity.
        actionRequestAttributionV1: admittedReceipt === undefined
            ? undefined
            : deriveSessionInputActionRequestAttributionV1({
                requestRef: readPendingLocalId(localId),
                persona: params.serverId ? { serverId: params.serverId, sessionId: params.sessionId } : null,
                messageRole: params.update.body.message.messageRole,
                inputAdmissionReceipt: admittedReceipt,
                inputAuthority: readSessionInputAuthority(body && typeof body === 'object' && 'meta' in body ? body.meta : undefined, 'stored'),
                origin: params.serverId && hasMessageId && readCommittedUserMessageSeq(msgSeq) !== null
                    ? { kind: 'session', session: { serverId: params.serverId, sessionId: params.sessionId }, messageId }
                    : null,
            }),
        // Attach server timestamps so downstream consumers can make clock-safe decisions.
        ...(transportCreatedAt === undefined ? {} : {
            createdAt: historyReplayProvenance?.sourceCreatedAt ?? transportCreatedAt,
            serverCreatedAt: transportCreatedAt,
        }),
    };
    const isTranscriptObservation = historyReplayProvenance !== null || isLocallyAuthoredTranscriptObservation;
    if (!isTranscriptObservation && params.onConnectedServiceTurnLifecycleEvent) {
        const messageType = (bodyWithTransportFields as { type?: unknown }).type;
        if (
            messageType === 'task_started'
            || messageType === 'assistant_message_end'
            || messageType === 'turn_cancelled'
        ) {
            params.onConnectedServiceTurnLifecycleEvent(messageType);
        }
    }
    if (!isTranscriptObservation) {
        params.observeMessage?.(
            bodyWithTransportFields,
            typeof msgSeq === 'number' && Number.isFinite(msgSeq) ? msgSeq : null,
        );
    }
    // Recovery proof must come from a provider outcome observed after this runtime's
    // initial/catch-up watermark. Replayed socket rows are transcript state, not a new
    // provider outcome for the currently selected credential epoch.
    if (!isTranscriptObservation && isStrictlyNewMessageSeq && params.onConnectedServiceTurnLifecycleEvent) {
        const connectedServiceTurnLifecycleEvent = mapSessionTurnLifecycleToConnectedServiceEvent(bodyWithTransportFields);
        if (connectedServiceTurnLifecycleEvent) {
            params.onConnectedServiceTurnLifecycleEvent(connectedServiceTurnLifecycleEvent);
        }
    }

    params.debugLargeJson('[SOCKET] [UPDATE] Received update:', bodyWithTransportFields);
    let shouldMarkReceivedMessageId = !hasMessageId;

    // The Home admitted this row as something other than input, so its body can't make it input here.
    const storedRole = params.update.body.message.messageRole;
    const isAdmittedAsOther = admittedReceipt !== undefined && (storedRole === 'event' || storedRole === 'agent');
    // Try to parse as user message first (UserMessageSchema requires role === 'user').
    const rawRole = isAdmittedAsOther ? undefined : (bodyWithTransportFields as { role?: unknown })?.role;
    const userResult = rawRole === 'user' ? UserMessageSchema.safeParse(bodyWithTransportFields) : null;
    if (userResult?.success) {
        if (!isTranscriptObservation) {
            params.onConnectedServiceTurnLifecycleEvent?.('prompt_or_steer');
        }
        shouldMarkReceivedMessageId = true;
        if (!isTranscriptObservation) {
            observeCommittedUserMessageSeq({
                message: userResult.data,
                transportLocalId: localId,
                msgSeq,
                observe: params.observeCommittedUserMessageSeq,
            });
        }
        if (typeof msgSeq === 'number' && Number.isFinite(msgSeq)) {
            nextLastObservedUserMessageSeq = Math.max(nextLastObservedUserMessageSeq, msgSeq);
        }
        if (!isTranscriptObservation) {
            params.emit('user-message', userResult.data);
        }
    } else {
        const coerced = isAdmittedAsOther ? null : coerceSessionUserPromptV1(bodyWithTransportFields);
        if (coerced) {
            const candidate = {
                role: 'user' as const,
                inputAdmissionReceipt: bodyWithTransportFields.inputAdmissionReceipt,
                callerInputConstraints: bodyWithTransportFields.callerInputConstraints,
                actionRequestAttributionV1: bodyWithTransportFields.actionRequestAttributionV1,
                content: { type: 'text' as const, text: coerced.text },
                createdAt: (bodyWithTransportFields as any).createdAt,
                localId: (bodyWithTransportFields as any).localId,
                localKey: (bodyWithTransportFields as any).localKey,
                meta: (bodyWithTransportFields as any).meta,
            };
            const parsedCandidate = UserMessageSchema.safeParse(candidate);
            if (parsedCandidate.success) {
                if (!isTranscriptObservation) {
                    params.onConnectedServiceTurnLifecycleEvent?.('prompt_or_steer');
                }
                shouldMarkReceivedMessageId = true;
                if (!isTranscriptObservation) {
                    observeCommittedUserMessageSeq({
                        message: parsedCandidate.data,
                        transportLocalId: localId,
                        msgSeq,
                        observe: params.observeCommittedUserMessageSeq,
                    });
                }
                if (typeof msgSeq === 'number' && Number.isFinite(msgSeq)) {
                    nextLastObservedUserMessageSeq = Math.max(nextLastObservedUserMessageSeq, msgSeq);
                }
                if (!isTranscriptObservation) {
                    params.emit('user-message', parsedCandidate.data);
                }
                return {
                    handled: true,
                    lastObservedMessageSeq: nextLastObservedMessageSeq,
                    lastObservedUserMessageSeq: nextLastObservedUserMessageSeq,
                };
            }
        }

        if (rawRole === 'user' && userResult && !userResult.success) {
            params.debug('[SOCKET] [UPDATE] Dropping user prompt delivery: unable to coerce into a UserMessage', {
                issues: userResult.error.issues.map((i) => ({
                    code: i.code,
                    path: i.path,
                    expected: 'expected' in i ? (i as any).expected : undefined,
                    received: 'received' in i ? (i as any).received : undefined,
                })),
                bodyShape: summarizeValueShapeForLog(bodyWithTransportFields),
            });
        }
        params.emit('message', bodyWithTransportFields);
    }

    if (shouldMarkReceivedMessageId) {
        markMessageIdAsReceived();
    }

    return {
        handled: true,
        lastObservedMessageSeq: nextLastObservedMessageSeq,
        lastObservedUserMessageSeq: nextLastObservedUserMessageSeq,
    };
}
