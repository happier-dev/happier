import { SESSION_USAGE_LIMIT_RECOVERY_METADATA_KEY, SessionStateUsageLimitRecoveryValueSchema } from '@happier-dev/protocol/sessions/state/valueSchemas/usageLimitRecovery';
import type {
  DaemonUsageLimitRecoveryFieldMutation,
  RegisteredSessionStateFieldMutationV1,
} from '@/api/session/client/transport/mutations/sessionClientDurableMutationTypes';
import { deterministicStringify } from '@/utils/deterministicJson';
import { splitDurableRegisteredSessionStateMetadata } from '@/agent/runtime/registry/pluginMetadataDurability';
import { mergeUsageLimitRecoveryFieldIntoMetadata } from './mergeUsageLimitRecoveryFieldIntoMetadata';
export { mergeUsageLimitRecoveryFieldIntoMetadata } from './mergeUsageLimitRecoveryFieldIntoMetadata';

export type StageUsageLimitRecoveryMutation = (
  mutation: DaemonUsageLimitRecoveryFieldMutation,
) => Promise<void>;

export function cancelLatestUsageLimitRecoveryInMetadataAfterExplicitStop(
  metadata: Record<string, unknown>,
  reason?: string,
): Record<string, unknown> {
  const parsed = SessionStateUsageLimitRecoveryValueSchema.safeParse(
    metadata[SESSION_USAGE_LIMIT_RECOVERY_METADATA_KEY],
  );
  if (
    !parsed.success
    || parsed.data.status === 'cancelled'
    || parsed.data.status === 'exhausted'
    || parsed.data.status === 'paused'
  ) return metadata;

  return {
    ...metadata,
    [SESSION_USAGE_LIMIT_RECOVERY_METADATA_KEY]: {
      ...parsed.data,
      status: 'cancelled',
      nextCheckAtMs: null,
      ...(reason ? { lastProbeError: reason } : {}),
    },
  };
}

function isExactDaemonUsageLimitRecoveryMutation(
  mutation: RegisteredSessionStateFieldMutationV1 | undefined,
): mutation is DaemonUsageLimitRecoveryFieldMutation {
  return mutation?.fieldId === 'runtime.usageLimitRecovery'
    && mutation.source === 'daemon'
    && mutation.deliveryClass === 'durable_required';
}

export async function persistUsageLimitRecoveryFieldDurably(params: Readonly<{
  sessionId: string;
  currentMetadata: Record<string, unknown>;
  nextMetadata: Record<string, unknown>;
  mode?: 'converge' | 'rearm' | 'explicit_rearm' | 'cancel';
  retainPredecessor?: boolean;
  stageUsageLimitRecoveryMutation: StageUsageLimitRecoveryMutation;
}>): Promise<Record<string, unknown>> {
  const durableCandidate = mergeUsageLimitRecoveryFieldIntoMetadata({
    latestMetadata: params.currentMetadata,
    baseMetadata: params.currentMetadata,
    candidateMetadata: params.nextMetadata,
    ...(params.mode ? { mode: params.mode } : {}),
  });
  const candidateForSplit = (
    Object.prototype.hasOwnProperty.call(params.currentMetadata, SESSION_USAGE_LIMIT_RECOVERY_METADATA_KEY)
    && !Object.prototype.hasOwnProperty.call(durableCandidate, SESSION_USAGE_LIMIT_RECOVERY_METADATA_KEY)
  )
    ? {
        ...durableCandidate,
        [SESSION_USAGE_LIMIT_RECOVERY_METADATA_KEY]: null,
      }
    : durableCandidate;
  const split = splitDurableRegisteredSessionStateMetadata({
    sessionId: params.sessionId,
    current: params.currentMetadata,
    candidate: candidateForSplit,
    source: 'daemon',
  });
  const mutation = split.mutations[0];
  const candidateChangedUsageLimitField = (
    Object.prototype.hasOwnProperty.call(params.nextMetadata, SESSION_USAGE_LIMIT_RECOVERY_METADATA_KEY)
    || Object.prototype.hasOwnProperty.call(params.currentMetadata, SESSION_USAGE_LIMIT_RECOVERY_METADATA_KEY)
  );
  if (split.mutations.length === 0 && candidateChangedUsageLimitField) {
    const nextValue = params.nextMetadata[SESSION_USAGE_LIMIT_RECOVERY_METADATA_KEY];
    const currentValue = params.currentMetadata[SESSION_USAGE_LIMIT_RECOVERY_METADATA_KEY];
    const parsedCurrent = SessionStateUsageLimitRecoveryValueSchema.safeParse(currentValue);
    const validNoop = (
      nextValue === null
        ? currentValue === undefined
        : SessionStateUsageLimitRecoveryValueSchema.safeParse(nextValue).success
          && parsedCurrent.success
          && JSON.stringify(durableCandidate[SESSION_USAGE_LIMIT_RECOVERY_METADATA_KEY]) === JSON.stringify(parsedCurrent.data)
    );
    if (validNoop) return durableCandidate;
  }
  if (
    split.mutations.length !== 1
    || !isExactDaemonUsageLimitRecoveryMutation(mutation)
    || !candidateChangedUsageLimitField
  ) {
    throw new Error('invalid_daemon_usage_limit_recovery_mutation');
  }

  const previous = params.retainPredecessor && mutation.op.kind === 'set'
    ? SessionStateUsageLimitRecoveryValueSchema.safeParse(params.currentMetadata[SESSION_USAGE_LIMIT_RECOVERY_METADATA_KEY])
    : null;
  await params.stageUsageLimitRecoveryMutation(previous?.success && mutation.op.kind === 'set'
    ? { ...mutation, op: { ...mutation.op, previousFingerprint: deterministicStringify(previous.data) } }
    : mutation);
  return durableCandidate;
}
