import type { UsageAnalyticsTokens, UsageAnalyticsContribution, UsageAnalyticsQueryRequest, UsageAnalyticsQueryResponse, UsageAnalyticsSummary, UsageObservationTokens } from './usageAnalyticsContracts.js';
import { addUsageMeasuredTokens, addUsageTokens, createEmptyUsageTokens } from './usageAggregation.js';
import { sameQualifiedConnectedAccountRef } from '../connect/qualifiedConnectedAccountPersistence.js';

type Totals = Pick<UsageAnalyticsQueryResponse['totals'], 'tokens' | 'eventCount' | 'context'>;
type AccountRows = { ref: NonNullable<UsageAnalyticsContribution['connectedAccount']>; rows: UsageAnalyticsContribution[] };

export function groupUsageSummaryAccounts(rows: readonly UsageAnalyticsContribution[]): AccountRows[] {
    const groups: AccountRows[] = [];
    for (const row of rows) if (row.providerAttribution === 'known' && row.connectedAccount) {
        let group = groups.find(group => sameQualifiedConnectedAccountRef(group.ref, row.connectedAccount!));
        if (!group) { group = { ref: row.connectedAccount, rows: [] }; groups.push(group); }
        group.rows.push(row);
    }
    return groups;
}
export function countUsageSummaryUnknownAccounts(rows: readonly UsageAnalyticsContribution[]): number {
    return rows.filter(row => row.providerAttribution !== 'known'
        || !row.connectedAccount && row.providerSource !== 'provider' && !(row.providerSource === 'native' && row.connectedAccount === null)).length;
}
export function projectUsageSummaryObservationRange(rows: readonly Pick<UsageAnalyticsContribution, 'observedAtMs'>[]): UsageAnalyticsSummary['observationRange'] {
    if (rows.length === 0) return undefined;
    let startMs = Infinity;
    let endMs = -Infinity;
    for (const row of rows) { startMs = Math.min(startMs, row.observedAtMs); endMs = Math.max(endMs, row.observedAtMs + 1); }
    return { startMs, endMs };
}

/** Canonical non-monetary totals; folded source identities are disjoint across admitted contributions. */
export function projectUsageContributionTotals(rows: readonly (Pick<UsageAnalyticsContribution, 'eventCount' | 'context'> & { tokens: UsageAnalyticsTokens })[],
    cost: UsageAnalyticsQueryResponse['totals']['cost']): UsageAnalyticsQueryResponse['totals'] {
    let tokens: UsageAnalyticsTokens = rows.length ? createEmptyUsageTokens()
        : { input: 0, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 0 };
    let eventCount = 0;
    let context: Totals['context'];
    for (const row of rows) {
        tokens = addUsageMeasuredTokens(tokens, row.tokens);
        eventCount += row.eventCount ?? 1;
        if (row.context && (row.context.usedTokens != null || row.context.windowTokens != null)) context = row.context;
    }
    return { eventCount, tokens, cost, context };
}

/** Category totals include only witnessed nonoverlapping measurements. */
export function projectUsageContributionTokenCategories(rows: readonly Pick<UsageAnalyticsContribution, 'tokenCategories'>[]): UsageObservationTokens | undefined {
    const known = rows.flatMap(row => row.tokenCategories ? [row.tokenCategories] : []);
    return known.length > 0 ? known.reduce(addUsageTokens, createEmptyUsageTokens()) : undefined;
}

/** Count observations by local date and weekday/hour at the query's fixed offset. */
export function projectUsageRecordedActivity(rows: readonly Pick<UsageAnalyticsContribution, 'observedAtMs' | 'eventCount'>[],
    resolution: UsageAnalyticsQueryRequest['activityResolution'], timeZoneOffsetMinutes = 0): UsageAnalyticsQueryResponse['activity'] {
    if (rows.length === 0) return undefined;
    const hourMs = 3_600_000;
    const dayMs = 24 * hourMs;
    const offsetMs = timeZoneOffsetMinutes * 60_000;
    const dateTimeClipLimit = 8_640_000_000_000_000;
    const days = new Map<number, { date: string; weekday: number; eventCount: number }>();
    const hours = new Map<number, { weekday: number; hour: number; eventCount: number }>();
    for (const row of rows) {
        const localMs = row.observedAtMs + offsetMs;
        // A valid observation can leave the ECMAScript Date range after the offset.
        if (Math.abs(localMs) > dateTimeClipLimit) throw new RangeError('Invalid time value');
        const start = Math.floor(localMs / dayMs) * dayMs;
        let day = days.get(start);
        if (!day) {
            const date = new Date(start);
            day = { date: date.toISOString().slice(0, 10), weekday: date.getUTCDay(), eventCount: 0 };
            days.set(start, day);
        }
        const count = row.eventCount ?? 1;
        day.eventCount += count;
        const hour = Math.floor((localMs - start) / hourMs);
        const key = day.weekday * 24 + hour;
        const bucket = hours.get(key) ?? { weekday: day.weekday, hour, eventCount: 0 };
        bucket.eventCount += count;
        hours.set(key, bucket);
    }
    return { calendarDays: resolution === 'weekdayHour' ? undefined : [...days.values()].sort((a, b) => a.date.localeCompare(b.date)).map(({ date, eventCount }) => ({ date, eventCount })),
        weekdayHourBuckets: resolution === 'calendar' ? undefined : [...hours.values()].sort((a, b) => a.weekday - b.weekday || a.hour - b.hour) };
}
