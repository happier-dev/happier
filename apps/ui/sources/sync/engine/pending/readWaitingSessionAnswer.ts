import { PendingNativeAnswerRefusalV1Schema } from '@happier-dev/protocol/sessions/pending/pendingRequestedActionV1';

import type { DiscardedPendingMessage, PendingMessage, PendingNativeAnswerContent } from '@/sync/domains/state/storageTypes';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';

import { isPendingOutboxProjectionVisible } from './pendingOutboxProjectionIdentity';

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

export function readWaitingSessionAnswer(
    messages: readonly PendingMessage[] | undefined,
    request: Readonly<{ id: string; turnId?: string; createdAt?: number | null }> | null,
    scope?: ServerAccountScope | null,
): PendingNativeAnswerContent | null {
    return readWaitingSessionAnswerMessage(messages, request, scope)?.pendingNativeAnswer ?? null;
}

export function readWaitingSessionAnswerMessage(
    messages: readonly PendingMessage[] | undefined,
    request: Readonly<{ id: string; turnId?: string; createdAt?: number | null }> | null,
    scope?: ServerAccountScope | null,
): PendingMessage | null {
    if (!request) return null;
    return messages?.find(message => {
        const answer = message.pendingNativeAnswer;
        return answer?.id === request.id
            && (request.turnId === undefined || answer.turnId === request.turnId)
            && (request.createdAt == null || answer.requestCreatedAt === undefined || answer.requestCreatedAt === request.createdAt)
            && isPendingOutboxProjectionVisible(message, scope);
    }) ?? null;
}

/** Of these waiting requests, the ids whose answer the Home already keeps: nobody is asked for them again. */
export function listWaitingSessionAnswerIds(
    messages: readonly PendingMessage[] | undefined,
    requests: readonly Readonly<{ id: string; turnId?: string }>[],
    scope?: ServerAccountScope | null,
): readonly string[] {
    return requests.flatMap(request => readWaitingSessionAnswer(messages, request, scope) ? [request.id] : []);
}
