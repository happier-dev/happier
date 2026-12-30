import type { Message } from '@happier-dev/session-core/messages';
import { isAskUserQuestionToolName } from '@happier-dev/protocol/activity/agentRequestSummary';
import { isSessionToolAnswerDeliveryMeta } from '@happier-dev/protocol/sessions/messages/sessionMessageMeta';
import { matchesRetainedSessionAnswer, type SessionAnswerRequest } from '@/sync/engine/pending/readWaitingSessionAnswer';
import type { ChatListItem } from '@/components/sessions/chatListItems';
import type { WorkflowTranscriptTurnItem } from '@/components/sessions/transcript/turnGrouping/workflowTranscriptTurns';
import type { DiscardedPendingMessage, PendingMessage } from '@/sync/domains/state/storageTypes';
import {
    collectCommittedTranscriptLocalIds,
    isCommittedTranscriptMessageHiddenByCrossover,
    isPendingTranscriptMessageHiddenByCrossover,
    readLocalIdWaitingForComputer,
    resolvePendingTranscriptCrossover,
} from '@/sync/domains/pending/pendingTranscriptProjection';
import { isPersonWroteFollowInput, readHostFollowInputMeta } from '@/sync/domains/session/input/hostAuthoredInput';
import type { PendingPermissionRequest } from '@/utils/sessions/sessionUtils';
import { resolvePendingMessagesPresentationByRecipient } from '@/components/sessions/pending/pendingMessageVisualState';

type PendingQueueItem = Extract<ChatListItem, { kind: 'pending-queue' }>;

/** What the App already says in a row of its own waits without a second one, until it can't be delivered. */
function isPendingToldElsewhere(message: PendingMessage): boolean {
    return (isSessionToolAnswerDeliveryMeta(message.rawRecord?.meta)
            || isPersonWroteFollowInput(readHostFollowInputMeta(message.rawRecord?.meta, message.pendingHostFollowInput)))
        && message.pendingDeliveryStatus !== 'blocked'
        && message.sendState !== 'failed';
}

/** Shared Sessions may expose a running question under its tool row's own id. */
function readRunningQuestionRowRequestId(tool: Extract<Message, { kind: 'tool-call' }>['tool']) {
    return tool.state === 'running' && isAskUserQuestionToolName(tool.name) ? tool.id : undefined;
}

function buildPendingUserActionItems(
    requests: readonly PendingPermissionRequest[] | null | undefined,
    messageIds: readonly string[],
    messagesById: Readonly<Record<string, Message>>,
): Extract<ChatListItem, { kind: 'pending-user-action' }>[] {
    if (!requests?.length) return [];
    const transcriptRequestIds = new Set<string>();
    for (const messageId of messageIds) {
        const message = messagesById[messageId];
        if (message?.kind !== 'tool-call') continue;
        const { permission } = message.tool;
        if (permission?.kind === 'user_action' && permission.status === 'pending' && permission.id) {
            transcriptRequestIds.add(permission.id);
        }
        const questionId = readRunningQuestionRowRequestId(message.tool);
        if (questionId) transcriptRequestIds.add(questionId);
    }
    return requests.filter((request) => request.kind === 'user_action' && !transcriptRequestIds.has(request.id)).map((request) => ({
        kind: 'pending-user-action',
        id: `pending-user-action:${request.id}`,
        request,
        createdAt: typeof request.createdAt === 'number' && Number.isFinite(request.createdAt) ? request.createdAt : 0,
    }));
}

/**
 * Present the canonical crossover decision as ONE Pending section docked at the tail (owner 11-15).
 * Durable retry custody hides its committed user row; the replies after it (a failure, a partial
 * answer) stay where they landed, and the message itself joins every other pending and discarded
 * message in the single tail section, which reports each one's status and reason.
 */
export function projectPendingTranscriptItems<T extends ChatListItem | WorkflowTranscriptTurnItem>(params: Readonly<{
    items: readonly T[];
    messageIdsOldestFirst: readonly string[];
    messagesById: Readonly<Record<string, Message>>;
    pendingMessages: readonly PendingMessage[];
    discardedMessages?: readonly DiscardedPendingMessage[] | null;
    pendingUserActionRequests?: readonly PendingPermissionRequest[] | null;
    /** The Session's computer is out of reach, so a message still in delivery waits for it. */
    computerUnreachable?: boolean;
}>): Array<T | PendingQueueItem | Extract<ChatListItem, { kind: 'pending-user-action' }>> {
    const hasPendingOrDiscarded = params.pendingMessages.length > 0 || (params.discardedMessages?.length ?? 0) > 0;
    if (!hasPendingOrDiscarded) {
        const pendingUserActions = buildPendingUserActionItems(
            params.pendingUserActionRequests,
            params.messageIdsOldestFirst,
            params.messagesById,
        );
        if (pendingUserActions.length === 0) {
            return params.items as Array<T | PendingQueueItem | Extract<ChatListItem, { kind: 'pending-user-action' }>>;
        }
        return [...params.items, ...pendingUserActions];
    }

    const crossover = resolvePendingTranscriptCrossover({
        committedLocalIds: collectCommittedTranscriptLocalIds(params.messageIdsOldestFirst, params.messagesById),
        pendingMessages: params.pendingMessages,
        discardedMessages: params.discardedMessages,
        waitingLocalId: readLocalIdWaitingForComputer(params.computerUnreachable, params.messageIdsOldestFirst, params.messagesById),
    });
    const pendingUserActions = buildPendingUserActionItems(params.pendingUserActionRequests, params.messageIdsOldestFirst, params.messagesById);
    const cardRequests = new Map<string, SessionAnswerRequest[]>();
    const addCardRequest = (request: SessionAnswerRequest) => {
        const occurrences = cardRequests.get(request.id);
        if (occurrences) occurrences.push(request);
        else cardRequests.set(request.id, [request]);
    };
    if (params.pendingMessages.some(message => message.pendingNativeAnswer)
        || params.discardedMessages?.some(message => message.pendingNativeAnswer)) {
        const pendingRequestsById = new Map(
            params.pendingUserActionRequests?.filter(request => request.kind === 'user_action').map(request => [request.id, request]),
        );
        for (const id of params.messageIdsOldestFirst) {
            const message = params.messagesById[id];
            if (message?.kind !== 'tool-call') continue;
            const { permission } = message.tool;
            if (permission?.id) {
                addCardRequest({ id: permission.id, turnId: permission.turnId, createdAt: permission.requestCreatedAt });
            } else {
                const questionId = readRunningQuestionRowRequestId(message.tool);
                const request = questionId ? pendingRequestsById.get(questionId) : undefined;
                if (request) addCardRequest(request);
            }
        }
        for (const item of pendingUserActions) addCardRequest(item.request);
    }
    const answerHasCard = (message: PendingMessage) => message.pendingNativeAnswer
        && cardRequests.get(message.pendingNativeAnswer.id)?.some(request => matchesRetainedSessionAnswer(message, request));
    // A kept handover answers nothing; the question itself names who holds it.
    const pending = params.pendingMessages.filter((message) => !answerHasCard(message)
        && !(message.pendingNativeAnswer && 'disposition' in message.pendingNativeAnswer) && !isPendingToldElsewhere(message)
        && !isPendingTranscriptMessageHiddenByCrossover(message, crossover));
    const discarded = (params.discardedMessages ?? []).filter((message) => !answerHasCard(message)
        && !isPendingTranscriptMessageHiddenByCrossover(message, crossover));

    let items: Array<T | PendingQueueItem | Extract<ChatListItem, { kind: 'pending-user-action' }>>;
    if (crossover.pendingOwnedLocalIds.size === 0) {
        items = [...params.items];
    } else {
        items = [];
        for (const item of params.items) {
            const messageId = item.kind === 'message' ? item.messageId : item.kind === 'turn' ? item.turn.userMessageId : null;
            const message = messageId ? params.messagesById[messageId] : null;
            if (!message || !isCommittedTranscriptMessageHiddenByCrossover(message, crossover)) {
                items.push(item);
                continue;
            }
            if (item.kind === 'turn' && item.turn.content.length > 0) {
                items.push({ ...item, turn: { ...item.turn, userMessageId: null } });
            }
        }
    }
    if (pending.length > 0 || discarded.length > 0) {
        items.push({ kind: 'pending-queue', id: 'pending-queue', pendingMessages: pending,
            pendingQueueContexts: resolvePendingMessagesPresentationByRecipient(pending), discardedMessages: discarded });
    }
    items.push(...pendingUserActions);
    return items;
}
