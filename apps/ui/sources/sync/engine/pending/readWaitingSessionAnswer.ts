import type { PendingMessage, PendingNativeAnswerContent } from '@/sync/domains/state/storageTypes';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';

import { isPendingOutboxProjectionVisible } from './pendingOutboxProjectionIdentity';

export function readWaitingSessionAnswer(
    messages: readonly PendingMessage[] | undefined,
    request: Readonly<{ id: string; turnId?: string }> | null,
    scope?: ServerAccountScope | null,
): PendingNativeAnswerContent | null {
    if (!request) return null;
    return messages?.find(message => {
        const answer = message.pendingNativeAnswer;
        return answer?.id === request.id
            && (request.turnId === undefined || answer.turnId === request.turnId)
            && isPendingOutboxProjectionVisible(message, scope);
    })?.pendingNativeAnswer ?? null;
}

/** Of these waiting requests, the ids whose answer the Home already keeps: nobody is asked for them again. */
export function listWaitingSessionAnswerIds(
    messages: readonly PendingMessage[] | undefined,
    requests: readonly Readonly<{ id: string; turnId?: string }>[],
    scope?: ServerAccountScope | null,
): readonly string[] {
    return requests.flatMap(request => readWaitingSessionAnswer(messages, request, scope) ? [request.id] : []);
}
