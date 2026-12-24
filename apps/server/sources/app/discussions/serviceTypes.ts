import type { DiscussionErrorCodeV1, DISCUSSION_NOT_TRACKED_CODE_V1 } from '@happier-dev/protocol/discussions/api';

export type DiscussionFailureCode =
    | DiscussionErrorCodeV1
    | typeof DISCUSSION_NOT_TRACKED_CODE_V1;

/** `signInTeamId` names the Team whose sign-in alone keeps this active member out. */
export type DiscussionFailure = Readonly<{ ok: false; error: DiscussionFailureCode; signInTeamId?: string }>;

export type DiscussionResult<TValue> =
    | Readonly<{ ok: true; value: TValue }>
    | DiscussionFailure;

export function discussionFailure(error: DiscussionFailureCode, signInTeamId?: string): DiscussionFailure {
    return { ok: false, error, ...(signInTeamId === undefined ? {} : { signInTeamId }) };
}

export function discussionSuccess<TValue>(value: TValue): DiscussionResult<TValue> {
    return { ok: true, value };
}
