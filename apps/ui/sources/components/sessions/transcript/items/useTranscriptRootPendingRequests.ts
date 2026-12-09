import * as React from 'react';
import type { Message } from "@happier-dev/session-core/messages";
import { buildPendingSessionRequestsSourceSignature } from '@/sync/domains/session/pending/listPendingSessionRequests';
import { readRegisteredStorageState } from '@/sync/domains/state/storageStateReaderBridge';
import { isTranscriptRenderableAggregate } from '@/sync/domains/session/listing/transcriptRenderableAggregateReuse';
import { listPendingUserActionRequests } from '@/utils/sessions/sessionUtils';
import { EMPTY_PENDING_USER_ACTION_REQUESTS } from '@/components/sessions/transcript/chatListEmptyValues';
import type { ChatListProps } from '@/components/sessions/transcript/chatListTypes';
import { useStableValueBySignature } from '@/components/sessions/transcript/items/stableValueBySignature';

export type PendingRequestTranscriptMessagesCache = {
    ids: readonly string[];
    messagesById: Readonly<Record<string, Message>> | null;
    permissionMessages: Message[];
};

const EMPTY_PERMISSION_MESSAGES: Message[] = [];

function messageHasTranscriptRequestState(message: Message | undefined): boolean {
    if (!message || message.kind !== 'tool-call') return false;
    if (typeof message.tool?.permission?.status === 'string') return true;
    const children = message.children;
    if (Array.isArray(children) && children.length > 0) {
        for (const child of children) {
            if (messageHasTranscriptRequestState(child)) return true;
        }
    }
    return false;
}

/**
 * Selects only the subset of committed transcript messages that can affect
 * `collectTranscriptRequestStates` (`tool-call` rows with a permission status or
 * matching children). On append-only streaming arrivals this inspects only the
 * newly appended message(s) plus already-tracked permission rows and preserves
 * the previous array identity when nothing request-relevant changed.
 */
export function selectPendingRequestTranscriptMessagesIncremental(
    cache: PendingRequestTranscriptMessagesCache,
    messageIdsOldestFirst: readonly string[],
    messagesById: Readonly<Record<string, Message>>,
): Message[] {
    if (cache.ids === messageIdsOldestFirst && cache.messagesById === messagesById) {
        return cache.permissionMessages;
    }

    const prevIds = cache.ids;
    const prevLen = prevIds.length;
    const nextLen = messageIdsOldestFirst.length;
    const isAppendOnlyExtension =
        cache.messagesById !== null
        && nextLen > prevLen
        && (prevLen === 0 || (
            messageIdsOldestFirst[0] === prevIds[0]
            && messageIdsOldestFirst[prevLen - 1] === prevIds[prevLen - 1]
        ));

    if (isAppendOnlyExtension) {
        let changed = false;
        let nextTracked: Message[] | null = null;
        if (cache.permissionMessages.length > 0) {
            nextTracked = [];
            for (const prevMsg of cache.permissionMessages) {
                const current = messagesById[prevMsg.id];
                if (current === prevMsg) {
                    nextTracked.push(prevMsg);
                } else if (messageHasTranscriptRequestState(current)) {
                    nextTracked.push(current!);
                    changed = true;
                } else {
                    changed = true;
                }
            }
        }

        for (let index = prevLen; index < nextLen; index += 1) {
            const message = messagesById[messageIdsOldestFirst[index]!];
            if (messageHasTranscriptRequestState(message)) {
                if (!nextTracked) nextTracked = cache.permissionMessages.slice();
                nextTracked.push(message!);
                changed = true;
            }
        }

        cache.ids = messageIdsOldestFirst;
        cache.messagesById = messagesById;
        if (!changed) {
            return cache.permissionMessages;
        }
        cache.permissionMessages = nextTracked && nextTracked.length > 0 ? nextTracked : EMPTY_PERMISSION_MESSAGES;
        return cache.permissionMessages;
    }

    let nextPermissionMessages: Message[] | null = null;
    for (let index = 0; index < nextLen; index += 1) {
        const message = messagesById[messageIdsOldestFirst[index]!];
        if (messageHasTranscriptRequestState(message)) {
            (nextPermissionMessages ??= []).push(message!);
        }
    }

    cache.ids = messageIdsOldestFirst;
    cache.messagesById = messagesById;
    if (!nextPermissionMessages) {
        if (cache.permissionMessages.length > 0) {
            cache.permissionMessages = EMPTY_PERMISSION_MESSAGES;
        }
        return cache.permissionMessages;
    }
    if (
        nextPermissionMessages.length === cache.permissionMessages.length
        && nextPermissionMessages.every((message, index) => message === cache.permissionMessages[index])
    ) {
        return cache.permissionMessages;
    }
    cache.permissionMessages = nextPermissionMessages;
    return cache.permissionMessages;
}

export function useTranscriptRootPendingRequests(params: Readonly<{
    messageIdsOldestFirst: readonly string[];
    messagesById: Readonly<Record<string, Message>>;
    session: ChatListProps['session'];
}>) {
    const { messageIdsOldestFirst, messagesById, session } = params;
    const incrementalCacheRef = React.useRef<PendingRequestTranscriptMessagesCache>({
        ids: [],
        messagesById: null,
        permissionMessages: EMPTY_PERMISSION_MESSAGES,
    });
    const storedSessionMessages = readRegisteredStorageState()?.sessionMessages?.[session.id];
    const storedAggregate = storedSessionMessages?.renderableAggregate;
    const canReuseStoredAggregate =
        storedSessionMessages?.messagesById === messagesById
        && storedSessionMessages?.messageIdsOldestFirst === messageIdsOldestFirst
        && isTranscriptRenderableAggregate(storedAggregate);
    const storedRequestStates = canReuseStoredAggregate
        ? storedAggregate.requestStates
        : null;

    const committedMessagesForPendingRequests = React.useMemo(
        () => (canReuseStoredAggregate
            ? undefined
            : selectPendingRequestTranscriptMessagesIncremental(
                incrementalCacheRef.current,
                messageIdsOldestFirst,
                messagesById,
            )),
        [canReuseStoredAggregate, messageIdsOldestFirst, messagesById],
    );
    const pendingRequestsSessionSignature = React.useMemo(
        () => buildPendingSessionRequestsSourceSignature(session),
        [
            session.active,
            session.archivedAt,
            session.sessionTurns,
            session.latestTurnId,
            session.latestTurnStatus,
            session.agentState,
            session.id,
            session.pendingPermissionRequestCount,
            session.pendingRequestObservedAt,
            session.pendingUserActionRequestCount,
        ],
    );
    const pendingRequestsSession = useStableValueBySignature(session, pendingRequestsSessionSignature);

    return React.useMemo(
        () => {
            const requests = listPendingUserActionRequests(pendingRequestsSession, committedMessagesForPendingRequests);
            return requests.length === 0 ? EMPTY_PENDING_USER_ACTION_REQUESTS : requests;
        },
        [committedMessagesForPendingRequests, pendingRequestsSession, storedRequestStates],
    );
}
