import type { AccountPlanResponseV1 } from '@happier-dev/protocol';
import { resolveAccountPlanStandingV1 } from '@happier-dev/protocol/plans/accountPlanV1';

/**
 * The one decider for the Supporter perks (the pass and its styles, the avatar ring): a financial
 * backer or plan member (`supporter.active`), or a Contributor pass earned by a merged pull request.
 * The two keep separate numbers; the perks are the same.
 */
export function hasSupporterPerks(plan: AccountPlanResponseV1 | null | undefined): boolean {
    return plan?.supporter.active === true || plan?.contributor != null;
}

/** The first qualifying purchase can enable the ring. An existing pass or current Plan preserves the person's setting. */
export function shouldEnableSupporterRingForPurchase(plan: AccountPlanResponseV1 | null | undefined): boolean {
    return Boolean(plan && resolveAccountPlanStandingV1(plan.plan).state !== 'current' && !hasSupporterPerks(plan));
}
