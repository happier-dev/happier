import type { AccountPlanResponseV1 } from '@happier-dev/protocol';

/**
 * The one decider for the Supporter perks (pass styles, the avatar ring, the alternate app icons,
 * Discord): a financial backer or plan member (`supporter.active`), or a Contributor pass earned by
 * a merged pull request. The two keep separate numbers; the perks are the same.
 */
export function hasSupporterPerks(plan: AccountPlanResponseV1 | null | undefined): boolean {
    return plan?.supporter.active === true || plan?.contributor != null;
}
