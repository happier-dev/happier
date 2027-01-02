import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { materializeActionRequestAttributionV1, type ActionRequestAttributionV1 } from '@happier-dev/protocol/actions/actionRequestAttributionV1';

import type { SessionInputCausalPermissionAuthorityV1 } from '@happier-dev/protocol';
import { resolveEffectiveApiTokenPermissionModeV1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import { resolveEffectivePermissionMode } from '@happier-dev/protocol/actions/permissionPrivilege';
import { parseAgentPermissionIntentV1Alias } from '@happier-dev/protocol/runtime/permissionIntentV1';
import { executionRunPermissionIntentV1 } from '@happier-dev/protocol/actions/executionRunActionPermissionMode';
import type { AgentSessionInput } from '@happier-dev/plugin-sdk/agents/runtime';

import type { ExecutionRunHostInputResult, ExecutionRunHostRuntime, ExecutionRunNativeInputContext } from './executionRunHostRuntime';
import type { ExecutionRunRequestedBy, ExecutionRunState } from './executionRunTypes';
import { logger } from '@/ui/logger';

/**
 * The person a Run's start or turn is recorded for; none means the Account owner's own work. A caller that names
 * nobody keeps the person before it. The owner taking over another person's Run is named, so the Run becomes theirs.
 */
export function resolveExecutionRunRequester(
  requestedBy: ExecutionRunRequestedBy,
  previous?: ActionRequestAttributionV1,
  ownerAccountId?: string,
): ActionRequestAttributionV1 | undefined {
  if (typeof requestedBy !== 'string') return materializeActionRequestAttributionV1(requestedBy);
  if (requestedBy === 'not_named' || !previous || !ownerAccountId) return previous;
  return materializeActionRequestAttributionV1({ requestRef: randomUUID(), persona: previous.persona, origin: null,
    requester: { serverId: previous.persona.serverId, accountId: ownerAccountId } });
}

/** What a Run's finished update may do at most in its Session: what its latest work was admitted for, or else the Run's own permission. */
export function readExecutionRunWorkAuthority(
  run: Pick<ExecutionRunState, 'permissionMode'>, admitted: SessionInputCausalPermissionAuthorityV1 | undefined,
  senderLimits?: ExecutionRunNativeInputContext['senderLimits'],
): SessionInputCausalPermissionAuthorityV1 {
  const work = admitted ?? { kind: 'admittedSessionInputV1' as const, admittedPermissionCeiling: executionRunPermissionIntentV1(run.permissionMode) };
  if (!senderLimits) return work;
  // The first mode a sender may choose can be wider than the input itself; the lower one counts.
  return narrowWorkAuthority(work, resolveEffectiveApiTokenPermissionModeV1(senderLimits, work.admittedPermissionCeiling));
}

/** What work was admitted for, held to a narrower mode: the lower of the two. */
export function narrowWorkAuthority(work: SessionInputCausalPermissionAuthorityV1, mode: string | null): SessionInputCausalPermissionAuthorityV1 {
  const chosen = resolveEffectivePermissionMode({ admittedPermissionCeiling: work.admittedPermissionCeiling, currentMode: mode });
  return withWorkSource({ ...work, admittedPermissionCeiling: chosen.ok && parseAgentPermissionIntentV1Alias(chosen.effectiveMode) || 'read-only' },
    work.sourceAuthority);
}

/** Keeps the outside source that work came from; its ceiling is always the work's own. */
export function withWorkSource(
  work: SessionInputCausalPermissionAuthorityV1, source: SessionInputCausalPermissionAuthorityV1['sourceAuthority'],
): SessionInputCausalPermissionAuthorityV1 {
  return source ? { ...work, sourceAuthority: { ...source, admittedPermissionCeiling: work.admittedPermissionCeiling } } : work;
}

export async function dispatchExecutionRunInput(params: Readonly<{
  runs?: Map<string, ExecutionRunState>;
  runId: string;
  backend: ExecutionRunHostRuntime;
  runtimeId: string;
  operation: 'deliverInput' | 'steerInput';
  input: AgentSessionInput;
  context?: ExecutionRunNativeInputContext;
  /** A coupled resume must keep the admitted work before the provider can act. */
  checkpointInputWork?: () => Promise<void>;
  publishInput?: () => Promise<void>;
}>): Promise<ExecutionRunHostInputResult> {
  const { backend, runtimeId, input, runs, runId, checkpointInputWork } = params;
  const { senderLimits, ...admittedContext } = params.context ?? {};
  const context = params.context && admittedContext;
  const attribution = context?.actionRequestAttributionV1;
  function projectInputWork(run: ExecutionRunState) {
    // The host's own later turns carry the request they go on with. Only another request takes its sender's limits away.
    const goesOn = !attribution || attribution.requestRef === run.launch?.actionRequestAttributionV1?.requestRef;
    return {
      workLimitedBySender: senderLimits?.permissionModes ? true as const : goesOn ? run.launch?.workLimitedBySender : undefined,
      actionRequestAttributionV1: attribution
        ? materializeActionRequestAttributionV1(attribution)
        : run.launch?.actionRequestAttributionV1,
      workPermissionAuthority: readExecutionRunWorkAuthority(run, context?.causalPermissionAuthority, senderLimits),
    };
  }

  const previous = checkpointInputWork ? runs?.get(runId) : undefined;
  const work = previous && projectInputWork(previous);
  // A lost acknowledgement may have taken effect. Definite refusals keep the
  // previous requester, as does an internal follow-up that names nobody.
  let taken = false;
  try {
    if (previous && work && checkpointInputWork) {
      runs?.set(runId, { ...previous, launch: { ...previous.launch, ...work } });
      await checkpointInputWork();
    }
    // When the Run retains a conversation, publish its input before the provider can emit its answer.
    if (params.publishInput) await params.publishInput();
    // The caller has already selected a supported operation.
    taken = true;
    const outcome = await backend[params.operation]!(runtimeId, input, context);
    taken = outcome.status === 'admitted';
    return outcome;
  } finally {
    const run = runs?.get(runId);
    if (run && work && !taken && checkpointInputWork
      && run.launch?.actionRequestAttributionV1 === work.actionRequestAttributionV1
      && run.launch?.workPermissionAuthority === work.workPermissionAuthority) {
      runs?.set(runId, { ...run, launch: { ...run.launch,
        actionRequestAttributionV1: previous?.launch?.actionRequestAttributionV1,
        workPermissionAuthority: previous?.launch?.workPermissionAuthority,
        workLimitedBySender: previous?.launch?.workLimitedBySender,
      } });
      await checkpointInputWork().catch(error => {
        logger.debug('[ExecutionRuns] Could not restore the previous input work checkpoint', error);
      });
    } else if (run && !work && taken) {
      const updated = projectInputWork(run);
      if (attribution || senderLimits || !isDeepStrictEqual(run.launch?.workPermissionAuthority, updated.workPermissionAuthority)) {
        runs?.set(runId, { ...run, launch: { ...run.launch, ...updated } });
      }
    }
  }
}
