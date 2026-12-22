import { SUPPORTER_RING_SET_ACTION_ID_V1 } from '@happier-dev/protocol/actions';
import type { ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';

import { waitForAccountPlan } from '@/sync/domains/plans/accountPlanResource';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import type { createDefaultActionExecutor } from '@/sync/ops/actions/defaultActionExecutor';

export type FirstSupporterRingSettlement = Promise<ActionExecuteResult | null>;

/** Completes a confirmed first purchase after its numbered pass arrives, even if its sheet has closed. */
export async function settleFirstSupporterRing(
    actions: Pick<ReturnType<typeof createDefaultActionExecutor>, 'execute'>,
    account: ServerAccountScopeLifetime,
    enableRing: boolean,
): FirstSupporterRingSettlement {
    if (!enableRing) return null;
    try {
        const numbered = await waitForAccountPlan(account, ({ supporter }) => supporter.active && supporter.number !== null);
        if (!numbered || !account.isCurrent()) return null;
        return await actions.execute(SUPPORTER_RING_SET_ACTION_ID_V1, { visible: true, includePublicProfile: true }, {
            surface: 'ui', serverId: account.scope.serverId, expectedAccountId: account.scope.accountId,
        });
    } catch {
        return { ok: false, errorCode: 'action_failed', error: 'action_failed' };
    }
}
