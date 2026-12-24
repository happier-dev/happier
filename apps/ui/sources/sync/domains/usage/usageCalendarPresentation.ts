import { resolveUsageBucketBounds, resolveUsageCalendarDateStart } from '@happier-dev/protocol/usage/usageCalendar';
import { resolveUsageAccountingCalendarPeriod } from '@happier-dev/protocol/usage/usageAgentCalendar';
import { type UsageAnalyticsCoverage, type UsageAnalyticsGranularity, type UsageAnalyticsQueryResponse } from '@happier-dev/protocol/usage/usageAnalyticsContracts';
import { resolveUsageQueryPeriod, type UsageQuery, type UsageRelativePeriod } from '@happier-dev/protocol/inputs/usageQuery';
import { getUsagePeriodDefinition } from '@/sync/api/account/usagePeriods';
import { formatWithCachedDateTimeFormatter } from '@/utils/datetime/cachedIntlFormatters';
import { getPreferredLanguage, t } from '@/text';
import { formatUsageCalendarDate as formatSharedUsageCalendarDate, formatUsageCalendarRange }
    from '@happier-dev/protocol/usage/usageFormatting';
import type { UsageQueryResultSlice } from '@happier-dev/protocol/usage/resolveUsagePageAggregation';

/** Shared presentation semantics from the admitted query: fixed offsets and exclusive ends. */
export type UsageCalendarRange = Readonly<{
    startMs?: number;
    endMs: number;
    granularity: UsageAnalyticsGranularity;
    timeZoneOffsetMinutes: number;
}>;

/**
 * How many days a calendar of this range draws as one strip of day cells; a range longer than a month draws the week
 * grid instead (`undefined`). The settled calendar and the room its first read holds both ask here.
 */
export function resolveUsageCalendarStripDays(range: Readonly<{ startMs: number; endMs: number; timeZoneOffsetMinutes: number }>): number | undefined {
    const days = Math.max(0, Math.round((resolveUsageBucketBounds('day', range.endMs - 1, range.timeZoneOffsetMinutes).bucketStartMs
        - resolveUsageBucketBounds('day', range.startMs, range.timeZoneOffsetMinutes).bucketStartMs) / 86_400_000) + 1);
    return days <= USAGE_CALENDAR_STRIP_MAX_DAYS ? days : undefined;
}
const USAGE_CALENDAR_STRIP_MAX_DAYS = 30;

/** Current calendars carry their admitted range; older replies retain their witnessed endpoint. */
export function resolveUsageShownCalendarRange(query: UsageQuery, coverage?: UsageAnalyticsCoverage,
    accounting?: UsageAnalyticsQueryResponse, observationRange?: UsageQueryResultSlice['accountingObservationRange']): UsageCalendarRange | null {
    // Older open-ended responses already witness their last observation/day. Source freshness
    // can be older than those observations and the viewer clock cannot extend retained facts.
    let firstObserved: number | undefined;
    let witnessedEnd: number | undefined;
    const witness = (startMs: number, endMs: number) => {
        firstObserved = firstObserved === undefined ? startMs : Math.min(firstObserved, startMs);
        witnessedEnd = witnessedEnd === undefined ? endMs : Math.max(witnessedEnd, endMs);
    };
    const observed = accounting?.summary?.observationRange ?? observationRange;
    if (observed) witness(observed.startMs, observed.endMs);
    else for (const row of accounting?.contributions ?? []) witness(row.observedAtMs, row.observedAtMs + 1);
    // Full bucket bounds are only a fallback for older readers without observation timestamps.
    if (witnessedEnd === undefined) {
        for (const bucket of accounting?.series ?? []) witness(bucket.bucketStartMs, bucket.bucketEndMs);
        for (const day of accounting?.activity?.calendarDays ?? []) {
            const startMs = resolveUsageCalendarDateStart(day.date, query.timeZoneOffsetMinutes);
            witness(startMs, startMs + 86_400_000);
        }
    }
    const carried = accounting?.summary?.accountingCalendar?.value;
    const endMs = query.period.endMs ?? carried?.period.endMs ?? coverage?.range.endMs ?? witnessedEnd;
    if (endMs === undefined) return null;
    const relativeName = 'relative' in query.period ? query.period.relative : undefined;
    const relative = relativeName !== undefined ? resolveUsageQueryPeriod(query, endMs - 1) : null;
    const period = resolveUsageAccountingCalendarPeriod({
        period: { startMs: relative?.startMs ?? query.period.startMs, endMs }, accounting,
        timeZoneOffsetMinutes: query.timeZoneOffsetMinutes, observationStartMs: firstObserved,
    });
    return { ...period,
        granularity: query.granularity, timeZoneOffsetMinutes: query.timeZoneOffsetMinutes };
}

/** Missing counts are zero only where the producer proves complete accounting for that interval. */
export function usageMissingBucketValue(startMs: number, range: UsageCalendarRange, coverage?: Pick<UsageAnalyticsCoverage, 'range'>,
    recordedBucketStarts?: ReadonlySet<number>): 0 | null {
    if (recordedBucketStarts?.has(startMs)) return 0;
    if (coverage?.range.complete !== true) return null;
    const endMs = resolveUsageBucketBounds(range.granularity, startMs, range.timeZoneOffsetMinutes).bucketEndMs;
    const countedStart = Math.max(startMs, range.startMs ?? startMs);
    const countedEnd = Math.min(endMs, range.endMs);
    return countedStart < countedEnd && coverage.range.startMs !== undefined && coverage.range.endMs !== undefined
        && coverage.range.startMs <= countedStart && coverage.range.endMs >= countedEnd ? 0 : null;
}

const DEFAULT_USAGE_CALENDAR_DATE_OPTIONS: Intl.DateTimeFormatOptions = Object.freeze({
    month: 'short',
    day: 'numeric',
    year: 'numeric',
});
const USAGE_WEEKLY_BUCKET_DATE_OPTIONS: Intl.DateTimeFormatOptions = Object.freeze({
    month: 'short',
    day: 'numeric',
});
const USAGE_OBSERVED_TODAY_OPTIONS: Intl.DateTimeFormatOptions = Object.freeze({
    hour: 'numeric',
    minute: '2-digit',
});
const USAGE_OBSERVED_THIS_YEAR_OPTIONS: Intl.DateTimeFormatOptions = Object.freeze({
    hour: 'numeric',
    minute: '2-digit',
    month: 'short',
    day: 'numeric',
});
const USAGE_OBSERVED_OTHER_YEAR_OPTIONS: Intl.DateTimeFormatOptions = Object.freeze({
    hour: 'numeric',
    minute: '2-digit',
    month: 'short',
    day: 'numeric',
    year: 'numeric',
});

export function formatUsageCalendarDate(timestampMs: number, timeZoneOffsetMinutes: number,
    options: Intl.DateTimeFormatOptions = DEFAULT_USAGE_CALENDAR_DATE_OPTIONS,
    locales?: Intl.LocalesArgument): string {
    return formatSharedUsageCalendarDate(timestampMs, timeZoneOffsetMinutes, options, locales ?? getPreferredLanguage(), formatWithCachedDateTimeFormatter);
}

export function formatUsageWeeklyBucketLabel(startMs: number, range: UsageCalendarRange): string {
    const { bucketEndMs } = resolveUsageBucketBounds('week', startMs, range.timeZoneOffsetMinutes);
    const from = Math.max(startMs, range.startMs ?? startMs);
    const end = Math.min(bucketEndMs, range.endMs);
    const label = (ms: number) => formatUsageCalendarDate(ms, range.timeZoneOffsetMinutes, USAGE_WEEKLY_BUCKET_DATE_OPTIONS);
    return from < end && (from > startMs || end < bucketEndMs)
        ? t('usage.board.charts.partialWeek', { from: label(from), to: label(end - 1) }) : label(startMs);
}

/** Observation clocks use the viewer's local calendar, not the queried accounting bucket offset. */
function isUsageObservationOnCurrentDay(timestampMs: number, nowMs: number): boolean {
    return new Date(timestampMs).toDateString() === new Date(nowMs).toDateString();
}

export function isUsageObservationFromEarlierDay(timestampMs: number, nowMs = Date.now()): boolean {
    return timestampMs < nowMs && !isUsageObservationOnCurrentDay(timestampMs, nowMs);
}

export function formatUsageObservedAt(timestampMs: number, nowMs = Date.now(), locales?: Intl.LocalesArgument): string {
    const today = isUsageObservationOnCurrentDay(timestampMs, nowMs);
    // The date joins an earlier day's time; the year only another year's (acceptance 11-22 #27).
    const thisYear = new Date(timestampMs).getFullYear() === new Date(nowMs).getFullYear();
    const options = today
        ? USAGE_OBSERVED_TODAY_OPTIONS
        : thisYear
            ? USAGE_OBSERVED_THIS_YEAR_OPTIONS
            : USAGE_OBSERVED_OTHER_YEAR_OPTIONS;
    return formatWithCachedDateTimeFormatter(timestampMs, locales ?? getPreferredLanguage(), options);
}

/** Exact selected dates; a named rolling preset cannot be recovered from a range's duration. */
export function formatUsageCalendarPeriod(period: Readonly<{ relative?: UsageRelativePeriod; startMs?: number; endMs?: number; timeZoneOffsetMinutes?: number }>,
    locales?: Intl.LocalesArgument): string {
    if (period.relative !== undefined) return t(getUsagePeriodDefinition(period.relative).translationKey);
    const offset = period.timeZoneOffsetMinutes ?? 0;
    if (period.startMs === undefined) return period.endMs === undefined ? t('usage.allTime')
        : `${t('usage.allTime')} – ${formatUsageCalendarDate(period.endMs - 1, offset, undefined, locales)}`;
    if (period.endMs === undefined) return `${formatUsageCalendarDate(period.startMs, offset, undefined, locales)} – ${t('usage.today')}`;
    return formatUsageCalendarRange(period.startMs, period.endMs, offset, locales ?? getPreferredLanguage(), formatWithCachedDateTimeFormatter);
}
