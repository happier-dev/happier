import type { MessageReactionMutationError } from '@/app/expressions/messageReactions';

const reactionMutationStatus = {
    reaction_content_mode_mismatch: 409,
    reaction_invalid_content: 400,
    reaction_equality_token_mismatch: 400,
    reaction_replacement_source_missing: 409,
    reaction_replacement_target_exists: 409,
} as const satisfies Record<MessageReactionMutationError, 400 | 409>;

export function isMessageReactionMutationError<Error extends string>(error: Error): error is Extract<Error, MessageReactionMutationError> {
    return Object.hasOwn(reactionMutationStatus, error);
}

export function statusForMessageReactionMutationError(error: MessageReactionMutationError) {
    return reactionMutationStatus[error];
}
