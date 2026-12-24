import { readUsageCoverageTotalBound, type UsageAnalyticsCoverage, type UsageAnalyticsQueryResponse } from './usageAnalyticsContracts.js';
import { resolveUsageBucketBounds, resolveUsageCalendarDateStart, resolveUsageCalendarInstant } from './usageCalendar.js';

const DAY_MS = 86_400_000;

/** Equal positive observations share their empirical rank; missing evidence is never zero. */
export function projectUsageOrdinalLevels(values: readonly (number | null)[]): Array<0 | 1 | 2 | 3 | 4 | null> {
    const positive = values.filter((value): value is number => value !== null && value > 0).sort((a, b) => a - b);
    const ranks = new Map<number, 1 | 2 | 3 | 4>();
    for (let index = 0; index < positive.length; index++) {
        const value = positive[index]!;
        if (positive[index + 1] === value) continue;
        const rank = Math.ceil(4 * (index + 1) / positive.length);
        ranks.set(value, rank <= 1 ? 1 : rank <= 2 ? 2 : rank <= 3 ? 3 : 4);
    }
    return values.map(value => value === null ? null : value === 0 ? 0 : ranks.get(value) ?? null);
}

export interface UsageDayStreakInput {
    days?: readonly { date: string; eventCount: number | null }[];
    referenceMs: number;
    timeZoneOffsetMinutes: number;
    range?: { startMs?: number; endMs?: number };
    coverage?: UsageAnalyticsCoverage['status'];
}

export interface UsageDayStreakSummary {
    activeDays: number | null;
    currentStreakDays: number | null;
    longestStreakDays: number | null;
    coverage: UsageAnalyticsCoverage['status'];
    longestRange?: Readonly<{ startDate: string; endDate: string; ongoing: boolean }>;
}

/** An active day is a day with recorded usage. Busy time alone is shown as busy time and never makes one. */
export function isUsageActiveDay(day: Readonly<{ eventCount: number | null }>): boolean {
    return (day.eventCount ?? 0) > 0;
}

/** Counts supplied calendar days with period-local coverage, never lifetime history or a guaranteed lower bound. */
export function resolveUsageDayStreaks(input: UsageDayStreakInput): UsageDayStreakSummary {
    if (!input.days) return { activeDays: null, currentStreakDays: null, longestStreakDays: null, coverage: 'unknown' };
    const todayStartMs = resolveUsageBucketBounds('day', input.referenceMs, input.timeZoneOffsetMinutes).bucketStartMs;
    const active = new Set<number>();
    let coverage = input.coverage ?? 'unknown';
    let measured = false;
    for (const day of input.days) {
        const startMs = resolveUsageCalendarDateStart(day.date, input.timeZoneOffsetMinutes);
        if (startMs > todayStartMs || input.range?.startMs !== undefined && startMs + DAY_MS <= input.range.startMs
            || input.range?.endMs !== undefined && startMs >= input.range.endMs) continue;
        if (day.eventCount === null) {
            if (coverage === 'complete') coverage = 'partial';
        } else {
            measured = true;
            if (isUsageActiveDay(day)) active.add(startMs);
        }
    }
    if (!measured && coverage !== 'complete') {
        return { activeDays: null, currentStreakDays: null, longestStreakDays: null, coverage };
    }
    let run = 0;
    let longestStreakDays = 0;
    let previous: number | undefined;
    let bestEnd: number | undefined;
    for (const startMs of [...active].sort((left, right) => left - right)) {
        run = previous !== undefined && startMs - previous === DAY_MS ? run + 1 : 1;
        if (run >= longestStreakDays) {
            longestStreakDays = run;
            bestEnd = startMs;
        }
        previous = startMs;
    }
    const currentStreakDays = previous === todayStartMs || previous === todayStartMs - DAY_MS ? run : 0;
    const longestRange = bestEnd === undefined ? undefined : {
        startDate: resolveUsageCalendarInstant(bestEnd - (longestStreakDays - 1) * DAY_MS, input.timeZoneOffsetMinutes).date,
        endDate: resolveUsageCalendarInstant(bestEnd, input.timeZoneOffsetMinutes).date,
        ongoing: bestEnd === previous && currentStreakDays > 0,
    };
    return { activeDays: active.size, currentStreakDays, longestStreakDays, coverage, ...(longestRange ? { longestRange } : {}) };
}


/** Prefer the actual days, falling back to the admitted aggregate when the query omitted the calendar. */
export function resolveUsageAccountingDayStreaks(
    accounting: UsageAnalyticsQueryResponse,
    referenceMs: number,
    timeZoneOffsetMinutes: number,
    fallbackDays?: UsageDayStreakInput['days'],
) {
    const summary = resolveUsageDayStreaks({ days: accounting.activity?.calendarDays ?? fallbackDays, referenceMs, timeZoneOffsetMinutes,
        range: accounting.coverage?.range, coverage: accounting.coverage?.status });
    return { ...summary, activeDays: summary.activeDays ?? accounting.insights?.activeDays ?? null,
        longestStreakDays: summary.longestStreakDays ?? accounting.insights?.longestStreakDays ?? null };
}

export function readUsageStreak(
    days: number | null | undefined,
    coverage: Parameters<typeof readUsageCoverageTotalBound>[0] | UsageAnalyticsCoverage['status'],
) {
    const exact = typeof coverage === 'string' ? coverage === 'complete'
        : readUsageCoverageTotalBound(coverage, 'streak') === 'exact';
    if (days == null || (!exact && days === 0)) return null;
    return { days, bound: exact ? 'exact' : 'at_least' } as const;
}
