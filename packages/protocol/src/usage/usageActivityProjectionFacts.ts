import type { UsageAnalyticsTokens, UsageAnalyticsContribution, UsageAnalyticsQueryRequest, UsageAnalyticsQueryResponse, UsageAnalyticsSummary, UsageTokenCategories } from './usageAnalyticsContracts.js';
import { addUsageMeasuredTokens, addUsageTokenCategories, createEmptyUsageTokens } from './usageAggregation.js';
import { buildQualifiedPluginContributionKey } from '../plugins/contributionKey.js';
import { compareUsageContributionOrder, countUsageContributions, readLastUsageContributionMs, readUsageContextOrder, type UsageContributionOrder } from './usageJoinedContributions.js';
import { hasWholeUsageTokenCategories } from './usageTokenCategories.js';

type Totals = Pick<UsageAnalyticsQueryResponse['totals'], 'tokens' | 'eventCount' | 'context'>;
type AccountRows = { ref: NonNullable<UsageAnalyticsContribution['connectedAccount']>; rows: UsageAnalyticsContribution[] };

export function projectUsageSummaryAccounts(rows: readonly UsageAnalyticsContribution[]) {
    const groups: AccountRows[] = [];
    const groupsByService = new Map<string, Map<string, AccountRows>>();
    let unknownContributionCount = 0;
    for (const row of rows) {
        if (row.providerAttribution !== 'known') {
            unknownContributionCount += countUsageContributions([row]);
            continue;
        }
        const ref = row.connectedAccount;
        if (!ref) {
            if (row.providerSource !== 'provider' && !(row.providerSource === 'native' && ref === null)) {
                unknownContributionCount += countUsageContributions([row]);
            }
            continue;
        }
        const serviceKey = buildQualifiedPluginContributionKey(ref.service);
        let serviceGroups = groupsByService.get(serviceKey);
        if (!serviceGroups) {
            serviceGroups = new Map();
            groupsByService.set(serviceKey, serviceGroups);
        }
        const { accountId } = ref;
        let group = serviceGroups.get(accountId);
        if (!group) {
            group = { ref, rows: [] };
            serviceGroups.set(accountId, group);
            groups.push(group);
        }
        group.rows.push(row);
    }
    return { groups, unknownContributionCount };
}

export function projectUsageSummaryObservationRange(rows: readonly Pick<UsageAnalyticsContribution, 'observedAtMs'>[]): UsageAnalyticsSummary['observationRange'] {
    if (rows.length === 0) return undefined;
    let startMs = Infinity;
    let endMs = -Infinity;
    for (const row of rows) { startMs = Math.min(startMs, row.observedAtMs); endMs = Math.max(endMs, readLastUsageContributionMs(row, row.observedAtMs) + 1); }
    return { startMs, endMs };
}

/** Canonical non-monetary totals; folded source identities are disjoint across admitted contributions. */
export type UsageContextRow = Pick<UsageAnalyticsContribution, 'context'> & Partial<Pick<UsageAnalyticsContribution, 'observedAtMs'>>;
type UsageTotalsRow = UsageContextRow & Pick<UsageAnalyticsContribution, 'eventCount'> & { tokens: UsageAnalyticsTokens };

export function projectUsageContributionTotals(rows: readonly UsageTotalsRow[],
    cost: UsageAnalyticsQueryResponse['totals']['cost']): UsageAnalyticsQueryResponse['totals'] {
    const result = projectUsageContributionTotalsSteps(rows, cost).next();
    if (!result.done) throw new Error('Unscheduled Usage totals');
    return result.value;
}

export function* projectUsageContributionTotalsSteps(rows: Iterable<UsageTotalsRow>,
    cost: UsageAnalyticsQueryResponse['totals']['cost'], shouldYield?: () => boolean, contextRows?: Iterable<UsageContextRow>):
    Generator<void, UsageAnalyticsQueryResponse['totals'], void> {
    let tokens: UsageAnalyticsTokens | undefined;
    let eventCount = 0;
    let context: Totals['context'];
    let contextOrder: UsageContributionOrder | undefined;
    function recordContext(row: UsageContextRow) {
        if (row.context && (row.context.usedTokens != null || row.context.windowTokens != null)) {
            const order = readUsageContextOrder(row, row.observedAtMs ?? Infinity);
            if (!contextOrder || compareUsageContributionOrder(order, contextOrder) >= 0) {
                context = row.context;
                contextOrder = order;
            }
        }
    }
    for (const row of rows) {
        tokens = addUsageMeasuredTokens(tokens ?? createEmptyUsageTokens(), row.tokens);
        eventCount += row.eventCount ?? 1;
        if (!contextRows) recordContext(row);
        if (shouldYield?.()) yield;
    }
    if (contextRows) for (const row of contextRows) {
        recordContext(row);
        if (shouldYield?.()) yield;
    }
    return { eventCount, tokens: tokens ?? { input: 0, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 0 }, cost, context };
}

/** Category totals include only witnessed nonoverlapping measurements. An output whose reasoning part is unknown stays whole. */
export function projectUsageContributionTokenCategories(rows: Iterable<Pick<UsageAnalyticsContribution, 'tokenCategories'>>): UsageTokenCategories | undefined {
    let totals: UsageTokenCategories | undefined;
    for (const { tokenCategories } of rows) {
        if (hasWholeUsageTokenCategories(tokenCategories)) totals = addUsageTokenCategories(totals ?? createEmptyUsageTokens(), tokenCategories);
    }
    return totals;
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
