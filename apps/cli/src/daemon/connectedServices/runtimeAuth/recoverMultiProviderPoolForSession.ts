import { resolvePermissionIntentFromSessionMetadata } from '@happier-dev/agents/session/state/metadataReaders';
import { parseActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { MultiProviderPoolPinV1Schema, type MultiProviderPoolLegOutcomeV1, type MultiProviderPoolRecoveryV1 } from '@happier-dev/protocol/connect/multiProviderPoolV1';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import { SessionAgentTransitionResultV1Schema } from '@happier-dev/protocol/sessions/agentTransition';
import { resolveSessionAutoResumeAdmissionV1 } from '@happier-dev/protocol/sessions/metadata/sessionExplicitStopV1';

import { ConnectedServiceSpawnNoEligibleMemberError } from '../resolveConnectedServiceAuthForSpawn';
import { runSessionAgentTransition, type SessionAgentTransitionParams } from '@/session/agentTransition/sessionAgentTransitionCoordinator';
import { createMultiProviderPoolTransitionSelection } from '@/session/agentTransition/multiProviderPoolTransitionSelection';
import { resolveSessionContinuationCurrentAgentId } from '@/session/agentTransition/sessionContinuationInspection';
import type { MultiProviderPoolRuntimeRecoveryResult, MultiProviderPoolSourceExhaustion } from './handleConnectedServiceRuntimeAuthFailureForSession';

function summarizeLeg(input: Readonly<{
  legIndex: number;
  serviceId: string;
  result: Pick<MultiProviderPoolSourceExhaustion['result'], 'excluded' | 'retryAtMs'>;
  resetAtMs?: number;
}>): MultiProviderPoolLegOutcomeV1 {
  const { excluded, retryAtMs } = input.result;
  return {
    legIndex: input.legIndex,
    serviceId: input.serviceId,
    quotaExhaustedCount: excluded.filter(member => member.reason === 'quota_exhausted').length,
    exclusionReasons: [...new Set(excluded.map(member => member.reason))],
    retryAtMs,
    ...(input.resetAtMs !== undefined ? { resetAtMs: input.resetAtMs } : {}),
  };
}

/** Forward-only composition over the admitted pin. Each attempt uses the ordinary pre-stop transition. */
export async function recoverMultiProviderPoolForSession(input: Readonly<{
  sessionId: string;
  attemptId: string;
  sourceMetadata: Record<string, unknown>;
  archivedAt?: unknown;
  signal?: AbortSignal;
  exhaustion: MultiProviderPoolSourceExhaustion;
  resolveRequesterTransition: (source: MultiProviderPoolSourceExhaustion['sourceAuthorization']) =>
    Promise<Omit<SessionAgentTransitionParams, 'request' | 'actionRequestId'> | null>;
}>): Promise<MultiProviderPoolRuntimeRecoveryResult | null> {
  const { selection, result, classification } = input.exhaustion;
  const sourceMetadataPin = input.sourceMetadata.multiProviderPoolPinV1;
  const capturedPin = MultiProviderPoolPinV1Schema.safeParse(sourceMetadataPin);
  if (!capturedPin.success) return null;
  const pin = capturedPin.data;
  const { activeLegIndex, pool } = pin;
  const sourceLeg = pool.legs[activeLegIndex];
  if (!sourceLeg || selection.groupId !== sourceLeg.group.groupId
    || selection.serviceId !== buildQualifiedPluginContributionKey(sourceLeg.group.service)) return null;

  const pinnedTeamSelection = input.exhaustion.sourceAuthorization.pinnedTeamPool?.selection;
  const sourceResetAtMs = pinnedTeamSelection || (classification.profileId && classification.profileId === result.activeProfileId)
    ? classification.resetsAtMs : null;
  const exhaustion = summarizeLeg({ legIndex: activeLegIndex, serviceId: selection.serviceId, result,
    ...(typeof sourceResetAtMs === 'number' ? { resetAtMs: sourceResetAtMs } : {}),
  });
  const legs = [exhaustion];
  const buildSummary = (targetLegIndex?: number): MultiProviderPoolRecoveryV1 => ({
    v: 1, poolId: pool.id, legs,
    ...(targetLegIndex === undefined ? {} : { targetLegIndex,
      targetServiceId: buildQualifiedPluginContributionKey(pool.legs[targetLegIndex]!.group.service) }),
  });
  type Failure = NonNullable<MultiProviderPoolRecoveryV1['failure']>;
  const blocked = (errorCode: string, targetLegIndex?: number, details?: Partial<Failure>): MultiProviderPoolRuntimeRecoveryResult => ({
    status: 'multi_provider_pool_blocked', errorCode,
    multiProviderPoolRecoveryV1: { ...buildSummary(targetLegIndex),
      ...(targetLegIndex === undefined ? {} : { failure: { phase: 'preflight', requestId: input.attemptId, ...details } }) },
  });
  const exhausted = (): MultiProviderPoolRuntimeRecoveryResult => ({
    status: 'multi_provider_pool_exhausted', multiProviderPoolRecoveryV1: buildSummary(),
  });
  const resumeAdmission = resolveSessionAutoResumeAdmissionV1({ metadata: input.sourceMetadata,
    archivedAt: input.archivedAt, machineAvailable: true, authorityAvailable: true });
  if (resumeAdmission !== 'eligible') return blocked(resumeAdmission);
  if (activeLegIndex === pool.legs.length - 1) return exhausted();
  const sourceAgentId = resolveSessionContinuationCurrentAgentId(input.sourceMetadata);
  if (!sourceAgentId) return blocked('stale_selection');
  let transition: Awaited<ReturnType<typeof input.resolveRequesterTransition>>;
  try {
    input.signal?.throwIfAborted();
    transition = await input.resolveRequesterTransition(input.exhaustion.sourceAuthorization);
  } catch (error) {
    if (input.signal?.aborted) return blocked('cancelled', activeLegIndex + 1);
    throw error;
  }
  if (!transition?.connectedServiceAdmission) return blocked('requester_session_not_current');

  const sourceMode = resolvePermissionIntentFromSessionMetadata(input.sourceMetadata)?.intent ?? 'default';
  const permission = { mode: sourceMode, requestedPermissionCeiling: sourceMode };
  const selectTarget = createMultiProviderPoolTransitionSelection({ pin, sourceMetadata: input.sourceMetadata, sourceAgentId });
  for (let targetLegIndex = activeLegIndex + 1; targetLegIndex < pool.legs.length; targetLegIndex += 1) {
    if (transition.signal?.aborted) return blocked('cancelled', targetLegIndex);
    try {
      const transitioned = await runSessionAgentTransition({
        ...transition,
        request: { v: 1, sessionId: input.sessionId, expectedCurrentAgentId: sourceAgentId,
          selection: { v: 1, agentId: sourceAgentId, multiProviderPoolLegIndex: targetLegIndex } },
        actionRequestId: input.attemptId,
        runtimeRecovery: { ...transition.runtimeRecovery, resumeAfterTransition: true,
          sourcePool: { pin, sourceMetadataPin, exhaustion, selectTarget, permission,
            pinnedTeamSelection } },
      });
      if (transitioned.type === 'accepted') {
        return { status: 'multi_provider_pool_switched', multiProviderPoolRecoveryV1: buildSummary(targetLegIndex) };
      }
      const detail = 'errorDetail' in transitioned ? transitioned.errorDetail : undefined;
      return blocked(detail?.code ?? ('code' in transitioned ? transitioned.code : transitioned.type), targetLegIndex, {
        phase: transitioned.type === 'rejected' ? 'preflight'
          : transitioned.type === 'partially_applied' ? transitioned.applied : transitioned.type,
        ...('localId' in transitioned ? { requestId: transitioned.localId } : {}),
        ...(detail?.failureCause ? { cause: detail.failureCause } : {}),
      });
    } catch (error) {
      if (error instanceof ConnectedServiceSpawnNoEligibleMemberError) {
        legs.push(summarizeLeg({ legIndex: targetLegIndex, serviceId: error.serviceId, result: error }));
        if (error.failureCause?.code === 'usage_limit') continue;
        return blocked(error.code, targetLegIndex, error.failureCause && { cause: error.failureCause });
      }
      const failure = parseActionExecuteFailure(error);
      if (failure) {
        const details = failure.details;
        const partial = SessionAgentTransitionResultV1Schema.safeParse(
          details && typeof details === 'object' && 'partialResult' in details ? details.partialResult : undefined,
        ).data;
        return blocked(failure.errorCode, targetLegIndex, {
          ...(partial?.type === 'partially_applied' ? { phase: partial.applied } : {}),
          ...(failure.requestId ? { requestId: failure.requestId } : {}),
          ...(failure.failureCause ? { cause: failure.failureCause } : {}),
        });
      }
      if (transition.signal?.aborted) return blocked('cancelled', targetLegIndex);
      throw error;
    }
  }
  return exhausted();
}
