import { PLANS_RESET_REDEEM_ACTION_ID } from '@happier-dev/protocol/actions/actionIds';
import { PlanResetRedeemResultV1Schema } from '@happier-dev/protocol/plans/accountPlanV1';

import { log } from '@/log';
import { publishAccountPlanAfterReset } from '@/sync/domains/plans/accountPlanResource';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { areServerAccountScopesEqual, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import {
  isTeamActionApprovalPendingError,
  runTeamAction,
} from '@/sync/ops/teams/teamActionClient';

/**
 * What using one held reset did. `applied` carries the raised meter and the UTC month end it lasts until;
 * `approvalPending` means the person's Ask setting holds the Action until they approve it; `refused` carries the
 * Home's own code (`reset_token_not_found`, `reset_token_expired`), and nothing was spent.
 */
export type PlanResetRedeemOutcome =
  | Readonly<{
      kind: 'applied';
      meter: string;
      amount: number;
      expiresAt: string;
    }>
  | Readonly<{ kind: 'approvalPending' }>
  | Readonly<{ kind: 'refused'; code: string | null }>;

/**
 * Uses one reset through the canonical `plans.reset.redeem` Action. The Home's redemption is idempotent per grant,
 * so a second tap or a retry after a dropped connection on the same grant spends it once.
 */
export async function redeemPlanReset(
  params: Readonly<{
    scope: ServerAccountScope;
    grantId: string;
  }>,
): Promise<PlanResetRedeemOutcome> {
  const account = captureActiveServerAccountScopeLifetime();
  try {
    const redeemed = await runTeamAction({
      scope: params.scope,
      actionId: PLANS_RESET_REDEEM_ACTION_ID,
      approval: 'surface_confirmed',
      input: { grantId: params.grantId },
      outputSchema: PlanResetRedeemResultV1Schema,
    });
    if (redeemed.kind === 'failed')
      return { kind: 'refused', code: redeemed.failure.code ?? null };
    const { meter, amount, expiresAt, quota } = redeemed.value;
    if (account && areServerAccountScopesEqual(account.scope, params.scope)) {
      try {
        await publishAccountPlanAfterReset(account, quota);
      } catch {
        log.log('[plans] plan projection failed after reset redemption');
      }
    }
    return { kind: 'applied', meter, amount, expiresAt };
  } catch (error) {
    if (isTeamActionApprovalPendingError(error))
      return { kind: 'approvalPending' };
    throw error;
  }
}
