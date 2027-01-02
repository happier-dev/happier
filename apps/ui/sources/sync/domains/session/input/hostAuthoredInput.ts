import type { SessionFollowInputV1 } from '@happier-dev/protocol/sessions/follow/sessionFollowInputV1';
import { isHostAuthoredInput, readHostFollowInput } from '@happier-dev/session-core/messages';
import { isSessionToolAnswerDeliveryMeta } from '@happier-dev/protocol/sessions/messages/sessionMessageMeta';
import type { PendingMessage } from '@/sync/domains/state/storageTypes';
import { readReturnedAnswerInputMeta } from './returnedAnswer';

export {
    isAgentSentInput,
    isHostOnboardingInput,
    isHostWrittenInput,
    readDiscussionInputOrigin,
    readHostFollowInput,
    isHostAuthoredInput,
    type DiscussionInputOrigin,
} from '@happier-dev/session-core/messages';

/** An admitted Follow that asks the person for something: a session request, or a run/workflow needs-you event. */
export function followInputNeedsYou(input: SessionFollowInputV1): boolean {
    return 'requestEvents' in input || input.event.kind === 'needs_you';
}

/** That a person wrote to a helper is told to the Agent; the person who did reads it in the App's own line. */
export function isPersonWroteFollowInput(input: SessionFollowInputV1 | null): boolean {
    return input !== null && 'event' in input && input.event.kind === 'person_wrote';
}

/** What the App already says in a row of its own waits without a second one, until it can't be delivered. */
export function isPendingToldElsewhere(message: PendingMessage, ownerAccountId: string | undefined): boolean {
    return (isSessionToolAnswerDeliveryMeta(message.rawRecord?.meta)
            || isPersonWroteFollowInput(readHostFollowInput({ ...message, meta: message.rawRecord?.meta }, message.pendingHostFollowInput, ownerAccountId)))
        && message.pendingDeliveryStatus !== 'blocked'
        && message.sendState !== 'failed';
}

/** An answer that goes along with the next turn and starts none itself. */
export function isNextTurnReturnedAnswer(message: PendingMessage): boolean {
    return readReturnedAnswerInputMeta(message.rawRecord?.meta)?.delivery === 'next_turn';
}

/**
 * A Follow update the host queued for this Session is retained until its next turn (a worker's finish
 * is told quietly, never by waking the lead), and so is an answer returned as information: it is waiting,
 * not on its way. A blocked or failed row says its own problem instead.
 */
export function isNextTurnHostInput(message: PendingMessage, ownerAccountId: string | undefined): boolean {
    return message.pendingDecryption?.kind !== 'loading' && message.pendingDecryptFailure?.kind !== 'decrypt_failed'
        && message.pendingDeliveryStatus !== 'blocked' && message.sendState !== 'failed'
        && (message.pendingHostFollowInput
            ? message.pendingHostFollowInput.delivery === 'next_turn'
            : isNextTurnReturnedAnswer(message)
                || isHostAuthoredInput({ ...message, meta: message.rawRecord?.meta }, undefined, ownerAccountId));
}

/** How many inputs in this queue only go along with the next turn: nobody's message is waiting for the Agent in them. */
export function countNextTurnHostInputs(messages: readonly PendingMessage[], ownerAccountId: string | undefined): number {
    return messages.reduce((count, message) => isNextTurnHostInput(message, ownerAccountId) ? count + 1 : count, 0);
}
