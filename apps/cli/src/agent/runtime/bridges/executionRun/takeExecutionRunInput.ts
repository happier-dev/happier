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
}>): Promise<ExecutionRunHostInputResult> {
  const { backend, runtimeId, input } = params;
  const { senderLimits, ...admittedContext } = params.context ?? {};
  const context = params.context && admittedContext;
  // A lost acknowledgement may have taken effect. Definite refusals keep the
  // previous requester, as does an internal follow-up that names nobody.
  let taken = true;
  try {
    // The caller has already selected a supported operation.
    const outcome = await backend[params.operation]!(runtimeId, input, context);
    taken = outcome.status === 'admitted';
    return outcome;
  } finally {
    const attribution = context?.actionRequestAttributionV1;
    const run = taken ? params.runs?.get(params.runId) : undefined;
    const workPermissionAuthority = run && readExecutionRunWorkAuthority(run, context?.causalPermissionAuthority, senderLimits);
    if (run && (attribution || !isDeepStrictEqual(run.launch?.workPermissionAuthority, workPermissionAuthority))) params.runs!.set(params.runId, { ...run,
      launch: { ...run.launch, workPermissionAuthority,
        ...(attribution ? { actionRequestAttributionV1: materializeActionRequestAttributionV1(attribution) } : {}) } });
  }
}
