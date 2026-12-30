import type { TelemetryAnalyticsInput, TelemetryAnalyticsResult } from '../telemetryCaptureReads';
import { TEST_DAY_MS, type TestGoalPlan, type TestTraffic } from './testPlan';

const weekMs = 7 * TEST_DAY_MS;
type Goal = Pick<TestGoalPlan, 'event' | 'withinDays' | 'condition'>;
type GoalRateRead = (input: TelemetryAnalyticsInput<'goalRate'>, signal?: AbortSignal) =>
    Promise<TelemetryAnalyticsResult<'goalRate'>>;

/** Use a complete week of mature pageviews when the source has kept that much history. */
export async function loadDeploymentTestTraffic(
    readGoalRate: GoalRateRead, { event, condition, withinDays }: Goal, until: number, signal?: AbortSignal,
): Promise<TestTraffic> {
    const withinMs = withinDays * TEST_DAY_MS;
    const { visitors, reached, keepsDays, range } = await readGoalRate({
        since: Math.max(0, until - withinMs - weekMs),
        until, withinMs,
        goal: { event, ...(condition && { propertyFilter: { key: condition.key, value: condition.value } }) },
    }, signal);
    return {
        visitorsPerWeek: range ? visitors * weekMs / (range.until - range.since) : 0,
        goalRate: visitors ? 100 * reached / visitors : null,
        keepsDays,
    };
}
