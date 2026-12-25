import { readSessionRuntimeFailureCause } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';
import { projectSessionRuntimeIssueMetadataV1 } from '@happier-dev/protocol/sessions/control/runtimeIssueMetadataV1';
import type { ExternalSessionOperationRecordV1 } from '@happier-dev/protocol';

import { projectSessionSpawnFailure } from '@/session/creation/projectSessionSpawnFailure';
import type { SpawnSessionResult } from '@/session/shared/spawnSessionContract';

/** What a takeover's record says about an Agent that didn't start. */
export type TakeoverStartFailureCause = Partial<Pick<NonNullable<ExternalSessionOperationRecordV1['error']>, 'failureCause' | 'runtimeIssueV1'>>;

/** Why the Agent didn't start, as the takeover's record keeps it for the person. */
export function projectTakeoverSpawnFailure(
  result: Extract<SpawnSessionResult, { type: 'error' }>,
  occurredAt: number,
): Pick<NonNullable<ExternalSessionOperationRecordV1['error']>, 'retryable' | 'runtimeIssueV1'> {
  const failure = projectSessionSpawnFailure(result);
  const cause = 'launchError' in failure
    ? readSessionRuntimeFailureCause(failure.launchError, 'client_start')
    : 'providerError' in failure ? readSessionRuntimeFailureCause(failure.providerError, 'client_start') : undefined;
  return {
    retryable: failure.retryable,
    ...(cause ? { runtimeIssueV1: projectSessionRuntimeIssueMetadataV1({
      v: 1, scope: 'primary_session', status: 'failed',
      code: cause.code ?? 'spawn_failed',
      source: cause.failureReason === 'usage_limit' ? 'usage_limit' : 'unknown',
      occurredAt, failureCause: cause,
    }) } : {}),
  };
}
