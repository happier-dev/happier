import { effectivePinnedSessionsLimit } from '../sessions/organization/constants.js';
import type { AccountLimitsV1, PlansConfigV1 } from './accountPlanV1.js';

type LimitReduction = Readonly<{ path: string; from: number | null; to: number }>;

export function findLimitReductions(path: string, previous: AccountLimitsV1, next: AccountLimitsV1): LimitReduction[] {
    const reductions: LimitReduction[] = [];
    // Without a probe budget, due probes run without a monthly limit.
    const { serverMonitorProbesPerMonth = null, ...declared } = previous;
    for (const [key, raw] of Object.entries({ ...declared, serverMonitorProbesPerMonth })) {
        const candidate = next[key as keyof AccountLimitsV1];
        const from = key === 'pinnedSessions' ? effectivePinnedSessionsLimit(previous.pinnedSessions) : raw;
        const to = key === 'pinnedSessions' ? effectivePinnedSessionsLimit(next.pinnedSessions) : candidate;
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
