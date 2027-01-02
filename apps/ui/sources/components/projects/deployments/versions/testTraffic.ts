import {
    DeploymentVersionVisitorSelectionV1Schema, deploymentVersionVisitorDeviceV1, DEPLOYMENT_VERSION_VISITOR_ANALYTICS_DIMENSIONS_V1,
} from '@happier-dev/protocol/deployments/telemetryAnalyticsV1';
import type { TelemetryAnalyticsInput, TelemetryAnalyticsResult } from '../telemetryCaptureReads';
import { TEST_DAY_MS, type TestGoalPlan, type TestTraffic, type TestPlan, type TestVisitorDimension, type TestVisitorChoices } from './testPlan';

const weekMs = 7 * TEST_DAY_MS;
type Goal = Pick<TestGoalPlan, 'event' | 'withinDays' | 'condition'> & Pick<TestPlan, 'visitors'>;
type GoalRateRead = (input: TelemetryAnalyticsInput<'goalRate'>, signal?: AbortSignal) =>
    Promise<TelemetryAnalyticsResult<'goalRate'>>;

/** Use a complete week of mature pageviews when the source has kept that much history. */
export async function loadDeploymentTestTraffic(
    readGoalRate: GoalRateRead, { event, condition, withinDays, visitors: selection }: Goal, until: number, signal?: AbortSignal,
): Promise<TestTraffic> {
    const withinMs = withinDays * TEST_DAY_MS;
    const { visitors, reached, keepsDays, range } = await readGoalRate({
        since: Math.max(0, until - withinMs - weekMs),
        until, withinMs, ...(selection && { visitors: selection }),
        goal: { event, ...(condition && { propertyFilter: { key: condition.key, value: condition.value } }) },
    }, signal);
    return {
        visitorsPerWeek: range ? visitors * weekMs / (range.until - range.since) : 0,
        goalRate: visitors ? 100 * reached / visitors : null,
        keepsDays,
    };
}

type VisitorChoiceReads = {
    breakdown: (input: TelemetryAnalyticsInput<'breakdown'>, signal?: AbortSignal) => Promise<TelemetryAnalyticsResult<'breakdown'>>;
    trend: (input: TelemetryAnalyticsInput<'trend'>, signal?: AbortSignal) => Promise<TelemetryAnalyticsResult<'trend'>>;
};

export async function loadDeploymentTestVisitorChoices(
    reads: VisitorChoiceReads, dimension: TestVisitorDimension, offset: number, limit: number, until: number, signal?: AbortSignal,
): Promise<TestVisitorChoices> {
    const sample = { since: until - weekMs, until };
    const kind = DEPLOYMENT_VERSION_VISITOR_ANALYTICS_DIMENSIONS_V1[dimension];
    const [page, trend] = await Promise.all([
        reads.breakdown({ ...sample, filters: [{ kind: 'event', operator: 'is', value: '$pageview' }], dimension: { kind }, offset, limit }, signal),
        reads.trend({ ...sample, event: '$pageview', bucketMs: weekMs }, signal),
    ]);
    const choices = page.rows.flatMap(({ key, uniqueActors }) => {
        const selection = DeploymentVersionVisitorSelectionV1Schema.safeParse({
            [dimension]: dimension === 'device' ? deploymentVersionVisitorDeviceV1(key) : key,
        });
        if (!selection.success) return [];
        const share = trend.uniqueActors && uniqueActors !== null ? 100 * uniqueActors / trend.uniqueActors : null;
        return [{ visitors: selection.data, share }];
    });
    return { choices, nextOffset: page.hasMore && page.rows.length ? offset + page.rows.length : null };
}
