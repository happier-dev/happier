import type { AccountRoleOverridesReadV1 } from '@happier-dev/protocol/prompts/roles/roleOverrideRecordV1';
import { REQUESTER_ADMITTED_FACTS_UNAVAILABLE } from '@/agent/runtime/session/process/agentRuntimeDaemonServiceProtocol';
import type { DaemonAgentRuntimeTurnContributionsBridge } from '@/agent/runtime/session/process/agentRuntimeDaemonTurnContributionsBridge';
import { homeInterruption } from '@/api/client/retryHomeOperation';
import { logger } from '@/ui/logger';

/**
 * A protected launch keeps the Account operation in the daemon, which reads the
 * Session requester's overrides; they serve only that requester.
 */
export async function demandAdmittedRoleOverrides(
  readAdmittedFacts: NonNullable<DaemonAgentRuntimeTurnContributionsBridge['readAdmittedFacts']>,
  requesterAccountId: string | undefined,
  signal: AbortSignal | undefined,
): Promise<AccountRoleOverridesReadV1 | undefined> {
  try {
    const admitted = await readAdmittedFacts({ kind: 'role_overrides' }, signal);
    return admitted.kind === 'role_overrides' && admitted.accountId === (requesterAccountId ?? admitted.accountId)
      ? admitted.overrides : undefined;
  } catch (error) {
    if (signal?.aborted) throw error;
    const code = error instanceof Error && 'code' in error ? error.code : undefined;
    logger.infoFile('[Roles] Role overrides demand failed', { code });
    return { status: 'unavailable', reason: code === REQUESTER_ADMITTED_FACTS_UNAVAILABLE ? 'authority-not-confirmed' : 'unreachable',
      ...homeInterruption(error) };
  }
}

/**
 * A protected Session runner holds no Account snapshot: its Role overrides are the
 * ones the daemon last answered for the admitted requester, and none before that.
 */
export function createAdmittedRoleOverridesSource(
  readAdmittedFacts: NonNullable<DaemonAgentRuntimeTurnContributionsBridge['readAdmittedFacts']>,
  requesterAccountId: string | undefined,
) {
  // Loading is the outstanding first demand, so the Role owner prepares it.
  let overrides: AccountRoleOverridesReadV1 = { status: 'unavailable', reason: 'loading' };
  return {
    read: () => overrides,
    prepare: async (signal?: AbortSignal) => {
      overrides = await demandAdmittedRoleOverrides(readAdmittedFacts, requesterAccountId, signal)
        ?? { status: 'unavailable', reason: 'authority-not-confirmed' };
    },
  };
}
