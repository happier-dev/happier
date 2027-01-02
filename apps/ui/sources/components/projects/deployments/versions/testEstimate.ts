import { planRateComparison, rateComparisonHarmMargin } from '@happier-dev/databases/stats-comparisons';

import type { TestEstimate, TestPlan, TestSizingUnavailable, TestTraffic } from './testPlan';

export function testSizingUnavailable(plan: Pick<TestPlan, 'goal' | 'limits'>): readonly TestSizingUnavailable[] {
    const unavailable: TestSizingUnavailable[] = [];
    if (plan.goal.count === 'often') unavailable.push({ measure: 'goal', reason: 'frequency-moments' });
    if (plan.goal.count === 'amount') unavailable.push({ measure: 'goal', reason: 'amount-moments' });
    for (const limit of plan.limits) {
        if (limit.kind === 'speed') unavailable.push({ measure: 'limit', limitId: limit.id, reason: 'latency-moments' });
    }
    return unavailable;
}

export function areTestSharesValid(shares: readonly number[]): boolean {
    const active = shares.filter(share => share > 0);
    return active.length >= 2 && shares.every(share => Number.isFinite(share) && share >= 0)
        && Math.round(active.reduce((sum, share) => sum + share, 0) * 100) === 10_000;
}

export function estimateTestEnrollment(plan: TestPlan, shares: readonly number[], traffic: TestTraffic) {
    const baseline = traffic.goalRate;
    const activeShares = shares.filter(share => share > 0);
    if (plan.groupIds?.length || plan.goal.count !== 'once' || baseline === null || !Number.isFinite(baseline)
        || baseline < 0 || !Number.isFinite(plan.smallest) || plan.smallest <= baseline || plan.smallest > 100
        || !Number.isFinite(plan.participation) || plan.participation <= 0 || plan.participation > 100
        || !Number.isFinite(traffic.visitorsPerWeek) || traffic.visitorsPerWeek <= 0
        || !areTestSharesValid(shares)) return null;
    const estimate = planRateComparison({
        baselineRate: baseline / 100, challengerRate: plan.smallest / 100,
        shares: activeShares.map(share => share / 100), eligiblePerWeek: traffic.visitorsPerWeek,
        participation: plan.participation / 100,
    });
    return Number.isFinite(estimate.enrollmentWeeks) && estimate.needed.every(Number.isSafeInteger) ? estimate : null;
}

export function estimateTest(plan: TestPlan, shares: readonly number[], traffic: TestTraffic): TestEstimate | null {
    const estimate = estimateTestEnrollment(plan, shares, traffic);
    if (!estimate) return null;
    const harm = 100 * rateComparisonHarmMargin(estimate.needed);
    const surest = Object.fromEntries(plan.limits.flatMap(limit => limit.kind !== 'speed' && limit.event ? [[limit.id, harm] as const] : []));
    return { needed: Math.min(...estimate.needed), weeks: estimate.enrollmentWeeks, surest };
}
