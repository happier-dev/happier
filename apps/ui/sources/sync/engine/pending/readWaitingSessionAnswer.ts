import { PENDING_NATIVE_ANSWER_REQUESTED_ACTION, PendingNativeAnswerRefusalV1Schema } from '@happier-dev/protocol/sessions/pending/pendingRequestedActionV1';
import type { SessionUserActionHandoverRpcParamsV1 } from '@happier-dev/protocol/sessions/permissions/respondRpcParamsV1';

import type { DiscardedPendingMessage, PendingMessage, PendingNativeAnswerContent } from '@/sync/domains/state/storageTypes';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';

import { isPendingOutboxProjectionVisible } from './pendingOutboxProjectionIdentity';

export type SessionAnswerRequest = Readonly<{ id: string; turnId?: string; createdAt?: number | null; requestCreatedAt?: number | null; createdAtIsTranscriptOnly?: true }>;
export type RetainedSessionAnswer = Readonly<{
    state: 'waiting' | 'notSent';
    answer: PendingNativeAnswerContent;
}>;

export function matchesRetainedSessionAnswer(message: PendingMessage, request: SessionAnswerRequest): boolean {
    const answer = message.pendingNativeAnswer;
    if (answer?.id !== request.id) return false;
    if ('discardedAt' in message) {
        // A handover that came too late answered nothing, so its own row says so.
        return !('disposition' in answer) && 'discardedReason' in message && message.discardedReason === 'permission_request_not_found'
            && request.turnId === answer.turnId
            && request.createdAtIsTranscriptOnly !== true
            && request.createdAt != null && request.createdAt === answer.requestCreatedAt;
    }
    return (request.turnId === undefined || answer.turnId === request.turnId)
        && (request.createdAtIsTranscriptOnly === true
            || request.createdAt == null
            || answer.requestCreatedAt === undefined
            || answer.requestCreatedAt === request.createdAt);
}

/** Match the local receipt before reading the durable queue's refusal for it. */
export function readRetainedSessionAnswerOutcome(
    discarded: readonly DiscardedPendingMessage[] | undefined,
    localId: string | undefined,
    scope: ServerAccountScope,
    completed: 'approved' | 'denied' | 'canceled' | null | undefined,
) {
    const refused = localId === undefined ? undefined : discarded?.find(
        message => message.localId === localId && isPendingOutboxProjectionVisible(message, scope),
    );
    if (refused) {
        const refusal = PendingNativeAnswerRefusalV1Schema.safeParse(refused.discardedReason);
        if (refusal.success) return refusal.data;
    }
    return completed === 'approved' ? 'applied' : completed ? 'permission_request_not_found' : null;
}

export type WaitingSessionAnswer = PendingNativeAnswerContent | 'loading';

function hasOpeningSessionAnswer(
    messages: readonly PendingMessage[] | undefined,
    scope: ServerAccountScope | null | undefined,
): boolean {
    // The row id is the RPC call id. Until the payload opens, its request id is
    // unknown, so defer this Session's answer controls until the row settles.
    return messages?.some(message => message.pendingDecryption?.kind === 'loading'
        && message.pendingRequestedAction?.kind === PENDING_NATIVE_ANSWER_REQUESTED_ACTION.kind
        && isPendingOutboxProjectionVisible(message, scope)) ?? false;
}

export function readWaitingSessionAnswer(
    messages: readonly PendingMessage[] | undefined,
    request: SessionAnswerRequest | null,
    scope?: ServerAccountScope | null,
): WaitingSessionAnswer | null {
    if (!request) return null;
    return readWaitingSessionAnswerMessage(messages, request, scope)?.pendingNativeAnswer
        ?? (hasOpeningSessionAnswer(messages, scope) ? 'loading' : null);
}

type KeptMessage<Kept = NonNullable<PendingMessage['pendingNativeAnswer']>> = PendingMessage & Readonly<{ pendingNativeAnswer: Kept }>;

function listKept(
    messages: readonly PendingMessage[] | undefined,
    request: SessionAnswerRequest | null,
    scope?: ServerAccountScope | null,
): readonly KeptMessage[] {
    if (!request) return [];
    return (messages ?? []).filter((message): message is KeptMessage => matchesRetainedSessionAnswer(message, request)
        && isPendingOutboxProjectionVisible(message, scope));
}

export function readWaitingSessionAnswerMessage(
    messages: readonly PendingMessage[] | undefined,
    request: SessionAnswerRequest | null,
    scope?: ServerAccountScope | null,
): KeptMessage<PendingNativeAnswerContent> | null {
    return listKept(messages, request, scope)
        .find((message): message is KeptMessage<PendingNativeAnswerContent> => !('disposition' in message.pendingNativeAnswer)) ?? null;
}

/** The newest kept give or take back of this question. It waits for the asker's computer and answers nothing. */
export function readWaitingQuestionHandover(
    messages: readonly PendingMessage[] | undefined,
    request: Readonly<{ id: string; turnId?: string }> | null,
    scope?: ServerAccountScope | null,
): SessionUserActionHandoverRpcParamsV1 | null {
    let newest: SessionUserActionHandoverRpcParamsV1 | null = null;
    for (const { pendingNativeAnswer } of listKept(messages, request, scope)) if ('disposition' in pendingNativeAnswer) newest = pendingNativeAnswer;
    return newest;
}

export function readRetainedSessionAnswerMessage(
    queue: Readonly<{ messages: readonly PendingMessage[]; discarded: readonly DiscardedPendingMessage[] }> | undefined,
    request: SessionAnswerRequest | null,
    scope?: ServerAccountScope | null,
): KeptMessage<PendingNativeAnswerContent> | (DiscardedPendingMessage & Readonly<{ pendingNativeAnswer: PendingNativeAnswerContent }>) | null {
    if (!request) return null;
    return readWaitingSessionAnswerMessage(queue?.messages, request, scope)
        ?? queue?.discarded.filter((message): message is DiscardedPendingMessage & Readonly<{ pendingNativeAnswer: PendingNativeAnswerContent }> =>
            matchesRetainedSessionAnswer(message, request) && isPendingOutboxProjectionVisible(message, scope)).at(-1)
        ?? null;
}

/** Requests whose controls wait for the Home’s kept answers to open or reach the computer. */
export function listWaitingSessionAnswerIds(
    messages: readonly PendingMessage[] | undefined,
    requests: readonly SessionAnswerRequest[],
    scope?: ServerAccountScope | null,
): readonly string[] {
    if (requests.length > 0 && hasOpeningSessionAnswer(messages, scope)) return requests.map(request => request.id);
    return requests.flatMap(request => readWaitingSessionAnswerMessage(messages, request, scope) ? [request.id] : []);
}
