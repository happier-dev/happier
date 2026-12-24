import { randomUUID } from 'node:crypto';
import { materializeActionRequestAttributionV1, type ActionRequestAttributionV1 } from '@happier-dev/protocol/actions/actionRequestAttributionV1';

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

/**
 * A Run belongs to the last person whose input its Agent took. A lost answer counts as taken, and
 * input that names nobody, such as the host's own follow-up, keeps the person before it.
 */
export async function takeExecutionRunInput<T extends Readonly<{ status: string }>>(
  runs: Map<string, ExecutionRunState> | undefined,
  runId: string,
  actionRequestAttributionV1: ActionRequestAttributionV1 | undefined,
  deliver: () => Promise<T>,
): Promise<T> {
  let taken = true;
  try {
    const outcome = await deliver();
    taken = outcome.status === 'admitted';
    return outcome;
  } finally {
    const run = taken && actionRequestAttributionV1 ? runs?.get(runId) : undefined;
    if (run) runs!.set(runId, { ...run,
      launch: { ...run.launch, actionRequestAttributionV1: materializeActionRequestAttributionV1(actionRequestAttributionV1) } });
  }
}
