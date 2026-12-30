import { isActionApprovalDeclinedErrorCode, type ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { PublicProfileOwnerRecordV1 } from '@happier-dev/protocol/account/publicProfilePublication';
import { PublicProfilePreparedMutationResultV1Schema, PublicProfilePreparationUnavailableReasonV1Schema } from '@happier-dev/protocol/account/publicProfileIntents';

import { t } from '@/text';

export type PublicProfileOperation =
  | 'refresh'
  | 'pause'
  | 'resume'
  | 'unpublish'
  | 'update';

/**
 * One line for an acknowledged answer that did not do what was asked: the typed reason, never a code.
 * A completed change says nothing; the acknowledged edition shows it.
 */
export function publicProfileMutationNotice(result: unknown): string | null {
  return settlePublicProfileMutation(result);
}

/** A lost reply leaves the effect unknown. Refresh the captured owner once without replaying it. */
export async function reportPublicProfileMutationFailure(failure: ActionExecuteFailure | undefined,
  setNotice: (notice: string | null) => void, reload: () => Promise<unknown>): Promise<void> {
  if (!failure || failure.errorCode === 'outcome_unknown') {
    setNotice(t('publicIdentity.profile.actionUncertain'));
    await reload();
  } else if (!isActionApprovalDeclinedErrorCode(failure.errorCode)) {
    setNotice(publicProfileMutationNotice(failure));
  }
}

/** Keep typed causes from the Action without parsing host annotations as part of its result. */
export function publicProfileActionRefusalNotice(failure: Readonly<{ errorCode: string; details?: unknown }>): string | null {
  const details = failure.details;
  if (failure.errorCode === 'repository_unavailable') {
    const message = t('publicIdentity.profile.reasons.project_visibility_unavailable');
    const repository = details !== null && typeof details === 'object' && 'repository' in details ? details.repository : undefined;
    return typeof repository === 'string' ? `${message}\n${repository}` : message;
  }
  const reason = failure.errorCode === 'public_profile_preparation_unavailable'
    && details !== null && typeof details === 'object' && 'reason' in details
    ? PublicProfilePreparationUnavailableReasonV1Schema.safeParse(details.reason) : null;
  return reason?.success ? t(`publicIdentity.profile.reasons.${reason.data}`) : null;
}

/** Settle a confirmed write through the existing read owner, without another invalidation. */
export function settlePublicProfileMutation(result: unknown,
  onAcknowledged?: (record: PublicProfileOwnerRecordV1 | null, omittedPrivateProjectCount: number) => void): string | null {
  if (result !== null && typeof result === 'object' && 'ok' in result && result.ok === false) {
    const errorCode = 'errorCode' in result && typeof result.errorCode === 'string' ? result.errorCode : '';
    const details = 'details' in result ? result.details : undefined;
    return publicProfileActionRefusalNotice({ errorCode, details }) ?? t('publicIdentity.profile.actionFailed');
  }
  const mutation = PublicProfilePreparedMutationResultV1Schema.safeParse(result);
  if (!mutation.success) return t('publicIdentity.profile.actionFailed');
  if (mutation.data.kind === 'unavailable') return t(`publicIdentity.profile.reasons.${mutation.data.reason}`);
  onAcknowledged?.(mutation.data.record, mutation.data.omittedPrivateProjectCount ?? 0);
  return null;
}
