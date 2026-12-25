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

/**
 * Whether the person has the Supporter Pack: their own support, or a plan they pay for, which includes it.
 * A plan through a Team seat brings the plan alone; its holder can still support on their own.
 */
export function hasSupporterPack(plan: AccountPlanResponseV1): boolean {
    const standing = resolveAccountPlanStandingV1(plan.plan);
    return plan.supporter.active || (standing.state === 'current' && standing.plan.via === 'account');
}

/** The first qualifying purchase can enable the ring. An existing pass or pack preserves the person's setting. */
export function shouldEnableSupporterRingForPurchase(plan: AccountPlanResponseV1 | null | undefined): boolean {
    return Boolean(plan && !hasSupporterPack(plan) && !hasSupporterPerks(plan));
}
