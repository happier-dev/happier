import type { AccountLimitsV1, PlansConfigV1 } from './accountPlanV1.js';

type LimitReduction = Readonly<{ path: string; from: number | null; to: number }>;

export function findLimitReductions(path: string, previous: AccountLimitsV1, next: AccountLimitsV1): LimitReduction[] {
    const reductions: LimitReduction[] = [];
    for (const [key, from] of Object.entries(previous)) {
        const to = next[key as keyof AccountLimitsV1];
        if (typeof to === 'number' && (from === null || typeof from === 'number' && to < from)) {
            reductions.push({ path: `${path}.${key}`, from, to });
        }
    }
    return reductions;
}

/** All published reductions between configs, independent of how either config was produced. */
export function findPlanReductions(previous: PlansConfigV1, next: PlansConfigV1): LimitReduction[] {
    const reductions: LimitReduction[] = [];
    if (next.graceDays < previous.graceDays) {
        reductions.push({ path: 'graceDays', from: previous.graceDays, to: next.graceDays });
    }
    const nextById = new Map(next.plans.map(plan => [plan.id, plan]));
    for (const currentPlan of previous.plans) {
        const candidate = nextById.get(currentPlan.id);
        if (!candidate) continue;
        reductions.push(...findLimitReductions(`plans.${currentPlan.id}.limits`, currentPlan.limits, candidate.limits));
    }
    return reductions;
}
