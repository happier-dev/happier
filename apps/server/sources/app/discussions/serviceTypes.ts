import type { DiscussionErrorCodeV1, DISCUSSION_NOT_TRACKED_CODE_V1 } from '@happier-dev/protocol/discussions/api';

export type DiscussionFailureCode =
    | DiscussionErrorCodeV1
    | typeof DISCUSSION_NOT_TRACKED_CODE_V1;

/**
 * `signInTeamId` names the Team whose sign-in alone keeps this active member out;
 * `missingAccountIds` names people who need access to the Discussion: an
 * invalid mention needs a participant, and forbidden Session disclosure needs readers.
 */
export type DiscussionFailure = Readonly<{ ok: false; error: DiscussionFailureCode; signInTeamId?: string; missingAccountIds?: readonly string[] }>;

export type DiscussionResult<TValue> =
    | Readonly<{ ok: true; value: TValue }>
    | DiscussionFailure;

export function discussionFailure(error: DiscussionFailureCode, signInTeamId?: string): DiscussionFailure {
    return { ok: false, error, ...(signInTeamId === undefined ? {} : { signInTeamId }) };
}

/** The refusal a caller reads: its code and what that code names. */
export function discussionFailureBody({ error, signInTeamId, missingAccountIds }: DiscussionFailure) {
    return { error, ...(signInTeamId === undefined ? {} : { signInTeamId }),
        ...(missingAccountIds === undefined ? {} : { missingAccountIds: [...missingAccountIds] }) };
}

export function discussionSuccess<TValue>(value: TValue): DiscussionResult<TValue> {
    return { ok: true, value };
}
