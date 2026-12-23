import { materializeActionRequestAttributionV1, type ActionRequestAttributionV1 } from '@happier-dev/protocol/actions/actionRequestAttributionV1';

import type { ExecutionRunState } from './executionRunTypes';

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
