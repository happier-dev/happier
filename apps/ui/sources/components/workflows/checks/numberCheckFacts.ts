import type { WorkflowMetricNoticeCurveV1 } from '@happier-dev/protocol/workflows/workflowMetricAnomalyV1';

import type { MetricCheckLimit, MetricCheckReading } from './monitoringMetricChecks';
import type { CheckUnit } from './viewCheck';

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
const UNIT_BY_LENGTH: ReadonlyMap<number, CheckUnit> = new Map([[HOUR_MS, 'hour'], [DAY_MS, 'day'], [7 * DAY_MS, 'week']]);

const decimalsOf = (value: number) => (String(value).split('.')[1] ?? '').length;
const isPast = (reading: MetricCheckReading) => reading.state === 'crossed' || reading.state === 'crossed_second_limit';

/** What the kept looks of a check add up to. A look that couldn't read counts for neither side; one that kept no number still counts as a look. */
export function readNumberCheckFacts(readings: readonly MetricCheckReading[], limit: MetricCheckLimit | null) {
    const toldFrom: number[] = [];
    let past = false;
    let sum = 0;
    let counted = 0;
    let decimals = 0;
    let lastPast: Readonly<{ at: number; from: number; value: number }> | null = null;
    const periods = new Map<number, number>();
    const points = new Map<number, WorkflowMetricNoticeCurveV1['points'][number]>();
    for (const reading of readings) {
        const { from, to } = reading.period ?? { from: reading.at, to: reading.at };
        if (reading.state !== 'source_not_reachable') periods.set(from, to - from);
        if (reading.value.kind === 'available') {
            sum += reading.value.value;
            counted += 1;
            decimals = Math.max(decimals, decimalsOf(reading.value.value));
            // Several looks at one day are one number, the newest.
            points.set(from, { periodStart: from, periodEnd: to, value: reading.value.value });
            if (isPast(reading)) lastPast = { at: reading.at, from, value: reading.value.value };
        }
        if (reading.state === 'source_not_reachable' || reading.state === 'not_enough_data') continue;
        // It tells once when the number passes the limit, and again only after it was good.
        if (isPast(reading) && !past) toldFrom.push(from);
        past = isPast(reading);
    }
    const ordered = [...points.values()].sort((a, b) => a.periodStart - b.periodStart);
    const curve: WorkflowMetricNoticeCurveV1 | null = ordered.length < 2 ? null : {
        points: ordered, pointIndex: ordered.length - 1,
        ...(limit && limit.direction !== 'either' ? { limit: { side: limit.direction, value: limit.value } } : {}),
    };
    return {
        /** How often it told, and about which periods. */
        told: toldFrom.length, toldFrom, past, curve,
        /** The newest look past the limit, and the same numbers as the small line of its notice draws them. */
        lastPast, series: { series: { periods: ordered.map(point => ({ period: { from: point.periodStart, to: point.periodEnd }, value: point.value })) } },
        // No finer than the numbers it is made of: orders have no half.
        counted: { count: counted, average: counted === 0 ? null : Number((sum / counted).toFixed(Math.min(decimals, 20))) },
        unit: UNIT_BY_LENGTH.get([...periods.values()].at(-1) ?? 0) ?? 'reading' as CheckUnit, looks: periods.size,
        /** It looked and kept what came of it, but no number: an encrypted Account's Home. */
        sealed: counted === 0 && periods.size > 0,
        since: readings[0]?.at ?? null,
    };
}

/** One bar a day for the last days, the worst of that day's; null for a day it didn't look. */
export function readNumberCheckDays<Bar extends Readonly<{ observedAt: number | null }>>(bars: readonly Bar[], rank: (bar: Bar) => number, days: number, nowMs: number) {
    const worst = new Map<string, Bar>();
    for (const bar of bars) {
        if (bar.observedAt === null) continue;
        const day = new Date(bar.observedAt).toDateString();
        const kept = worst.get(day);
        if (!kept || rank(bar) > rank(kept)) worst.set(day, bar);
    }
    return Array.from({ length: days }, (_, index) => {
        const date = new Date(nowMs);
        date.setHours(12, 0, 0, 0);
        date.setDate(date.getDate() - (days - 1 - index));
        return { at: date.getTime(), bar: worst.get(date.toDateString()) ?? null };
    });
}
