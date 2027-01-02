import type { VersionComparisonInputV1 } from '@happier-dev/database-protocol';
import { deploymentVersionCountedMeasureIdV1 as measureId, deploymentVersionCountedMeasureUnitV1 as measureUnit, type DeploymentVersionDraftV1, type DeploymentVersionTestScopeV1 } from '@happier-dev/protocol/deployments/deploymentVersionsV1';
import type { VersionComparisonOperandsV1 } from '@happier-dev/protocol/deployments/telemetryAnalyticsV1';

import { areTestSharesValid, estimateTestEnrollment } from './testEstimate';
import { TEST_DAY_MS, testPlanDates, testPlanScope, type TestDates, type TestLimitPlan, type TestPlan, type TestTraffic } from './testPlan';
import type { DeploymentChangeView, DeploymentVersionView } from './deploymentVersionViews';
import type { DeploymentTestReading } from './testReading';
import { sentenceStart } from './versionWords';

type Measure = VersionComparisonInputV1['goal'];
type Limit = VersionComparisonInputV1['limits'][number];
type Share = Readonly<{ versionId: string; percent: number }>;

export type PreparedTestStart = Readonly<DeploymentVersionTestScopeV1 & {
    dates: TestDates;
    decision: 'manual' | 'automatic';
    comparison: VersionComparisonOperandsV1;
    measures: DeploymentTestReading['measures'];
}>;

/** The words that go with a counted test: only people who may read the Environment open them. */
export function privateTestDraft({ title, sentence }: Pick<DeploymentChangeView, 'title' | 'sentence'>,
    version: Pick<DeploymentVersionView, 'choices' | 'links' | 'pageEditor' | 'pageEvents' | 'privateContentFailure'>, pageAddress: string | undefined) {
    const { choices, links, pageEditor, pageEvents, privateContentFailure } = version;
    return privateContentFailure ?? {
        title, sentence, choices: choices.map(({ id, name, sentence: about }) => ({ id, name: name ?? '', sentence: about })),
        ...(pageAddress ? { pageAddress } : {}), ...(links ? { links } : {}), ...(pageEvents ? { pageEvents: [...pageEvents] } : {}),
        ...(pageEditor ? { pageEditor } : {}),
    } satisfies DeploymentVersionDraftV1;
}

/** One limit in the unit the Home judges it in. */
export function comparisonLimit(limit: TestLimitPlan, index: number, windowMs: number): Limit {
    const id = measureId.limit(index);
    if (limit.kind === 'speed') {
        const hasMeasurement = limit.event && limit.valueProperty;
        return {
            measure: {
                kind: 'latency', id, unit: measureUnit.latency, direction: 'lower', windowMs, summary: 'mean',
                step: hasMeasurement ? { event: limit.event! } : null,
                valueProperty: hasMeasurement ? limit.valueProperty! : null,
            },
            permittedWorsening: limit.allowed,
        };
    }
    return {
        measure: { kind: 'rate', id, unit: measureUnit.rate, direction: limit.kind === 'errors' ? 'lower' : 'higher', windowMs, step: { event: limit.event! } },
        permittedWorsening: limit.allowed / 100,
    };
}

/** The first share is the tested rule's ordinary version, and traffic is for this plan's selected audience. */
export function prepareDeploymentTestStart(
    plan: TestPlan | null, shares: readonly Share[], traffic: TestTraffic | null, nowMs: number,
): PreparedTestStart | null {
    if (!plan || !shares[0]?.percent || plan.limits.some(limit => limit.kind !== 'speed' && !limit.event)) return null;
    const percentages = shares.map(share => share.percent);
    const frequency = plan.goal.count === 'often';
    const enrollment = traffic && estimateTestEnrollment(plan, percentages, traffic);
    if (!areTestSharesValid(percentages)) return null;
    const dates = testPlanDates(plan, enrollment ? { weeks: enrollment.enrollmentWeeks } : null, nowMs);
    if (!dates) return null;
    const windowMs = plan.goal.withinDays * TEST_DAY_MS;
    const condition = plan.goal.condition;
    const step = { event: plan.goal.event, ...(condition && { propertyFilter: { key: condition.key, value: condition.value } }) };
    const fields = { id: measureId.goal, windowMs, step };
    const goal: Measure = plan.goal.count === 'amount'
        ? { ...fields, kind: 'amount', unit: plan.goal.unit === plan.goal.valueProperty ? measureUnit.amount : plan.goal.unit, direction: plan.goal.direction, valueProperty: plan.goal.valueProperty }
        : { ...fields, kind: frequency ? 'frequency' : 'rate', unit: frequency ? measureUnit.frequency : measureUnit.rate, direction: 'higher' };
    const measures: Record<string, DeploymentTestReading['measures'][string]> = { [goal.id]: { kind: goal.kind, title: plan.goal.count === 'amount' ? `${sentenceStart(plan.goal.valueProperty)} (${plan.goal.title})` : plan.goal.title } };
    const furtherGoals = plan.also.map(({ event, title }, index): Measure => {
        const id = measureId.exploratory(index);
        measures[id] = { kind: 'rate', title };
        return { kind: 'rate', id, unit: measureUnit.rate, direction: 'higher', windowMs, step: { event } };
    });
    const limits = plan.limits.map((limit, index) => {
        measures[measureId.limit(index)] = { kind: limit.kind === 'speed' ? 'latency' : 'rate', title: limit.title };
        return comparisonLimit(limit, index, windowMs);
    });
    const versions = shares.filter(share => share.percent > 0).map(({ versionId, percent }, index) => ({
        version: versionId, share: Math.round(percent * 100), needed: enrollment?.needed[index] ?? null,
    }));
    return {
        dates, decision: plan.decides === 'numbers' ? 'automatic' : 'manual',
        ...testPlanScope(plan), comparison: { versions, goal, furtherGoals, limits }, measures,
    };
}
