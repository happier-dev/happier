import type { DeploymentVersionActions, DeploymentVersionView } from './deploymentVersionViews';
import { TEST_DAY_MS } from './testPlan';
import { visitorsPerWeek, type TestComparison } from './testReading';

const WEEK_MS = 7 * TEST_DAY_MS;

type Shares = readonly Readonly<{ versionId: string; percent: number }>[];
type Counted = NonNullable<Parameters<DeploymentVersionActions['start']>[0]['counted']>['plan'];

/** How many visitors these shares need, as a multiple: the smaller the smallest part, the more. */
function sizeOf(shares: readonly number[]): number {
    const [ordinary, ...others] = shares;
    return Math.max(...others.map((share) => 1 / ordinary! + 1 / share));
}

/**
 * What other shares do to a running test: the same goal and the same smallest difference, so the visitors it needs grow
 * and shrink with the shares alone. Whole weeks, because weekdays differ. Without a planned size it runs as long as before.
 * The day the whole experiment ends stays: the result never comes after it.
 */
export function planTestAnew(version: Pick<DeploymentVersionView, 'test' | 'testReading'>, seen: TestComparison | null, shares: Shares, nowMs: number): Readonly<{
    dates: Readonly<{ newVisitorsUntilMs: number; resultOnMs: number }> | null;
    /** The whole experiment ends before anybody new could be counted. */
    tooLate: boolean;
    /** The same questions with the new shares; null when this person can't read what the test looks for. */
    counted: Counted | null;
}> {
    const { test, testReading } = version;
    const percentOf = (versionId: string) => shares.find((share) => share.versionId === versionId)?.percent ?? 0;
    const planned = testReading?.comparison.versions ?? [];
    const needed = planned.reduce<number | null>((sum, entry) => sum === null || entry.needed === null ? null : sum + entry.needed, planned.length > 1 ? 0 : null);
    const total = needed === null ? null : needed * sizeOf(planned.map((entry) => percentOf(entry.version))) / sizeOf(planned.map((entry) => entry.share / 100));
    const counted = testReading && planned.length > 0 && planned.every((entry) => percentOf(entry.version) > 0) ? {
        decision: testReading.decision, measures: testReading.measures,
        comparison: { ...testReading.comparison, versions: planned.map((entry) => ({ version: entry.version, share: percentOf(entry.version) * 100,
            needed: total === null ? null : Math.ceil(total * percentOf(entry.version) / 100) })) },
    } : null;
    if (!test || test.startedAtMs === null || test.newVisitorsUntilMs === null || test.resultOnMs === null) return { dates: null, tooLate: false, counted };
    const before = Math.max(1, Math.round((test.newVisitorsUntilMs - test.startedAtMs) / WEEK_MS));
    const perWeek = (seen && visitorsPerWeek(seen)) || (needed === null ? 0 : needed / before);
    const weeks = total === null || perWeek === 0 ? before : Math.max(1, Math.ceil(total / perWeek));
    const after = test.resultOnMs - test.newVisitorsUntilMs;
    const nextStart = Math.max(nowMs, test.startedAtMs);
    const newVisitorsUntilMs = Math.min(nextStart + weeks * WEEK_MS, test.endsAtMs === undefined ? Infinity : test.endsAtMs - after);
    if (newVisitorsUntilMs <= nextStart) return { dates: null, tooLate: true, counted };
    return { dates: { newVisitorsUntilMs, resultOnMs: newVisitorsUntilMs + after }, tooLate: false, counted };
}
