import { randomUUID } from 'node:crypto';
import { materializeActionRequestAttributionV1, type ActionRequestAttributionV1 } from '@happier-dev/protocol/actions/actionRequestAttributionV1';

import type { AgentSessionInput, AgentSessionSendResult } from '@happier-dev/plugin-sdk/agents/runtime';

import type { ExecutionRunHostRuntime, ExecutionRunNativeInputContext } from './executionRunHostRuntime';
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

export async function dispatchExecutionRunInput(params: Readonly<{
  runs?: Map<string, ExecutionRunState>;
  runId: string;
  backend: ExecutionRunHostRuntime;
  runtimeId: string;
  operation: 'deliverInput' | 'steerInput';
  input: AgentSessionInput;
  context?: ExecutionRunNativeInputContext;
}>): Promise<AgentSessionSendResult> {
  const { backend, runtimeId, input, context } = params;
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
    const run = taken && attribution ? params.runs?.get(params.runId) : undefined;
    if (run) params.runs!.set(params.runId, { ...run,
      launch: { ...run.launch, actionRequestAttributionV1: materializeActionRequestAttributionV1(attribution) } });
  }
}
