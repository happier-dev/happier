import type { UsageAnalyticsQueryRequest, UsageAnalyticsQueryResponse } from '@happier-dev/protocol/usage/usageAnalyticsContracts';

import type { UsageMessageCounts } from "./loadUsageMessageStatsForQuery";
import { usageContributionEventCount, type ScopedUsageContribution } from "./resolveScopedUsageContributions";
import { createUsageFixedBucketResolver, resolveUsageBucketBounds as resolveBucketBounds } from '@happier-dev/protocol/usage/usageCalendar';
import { resolveUsageContributionDimensionKey } from '@happier-dev/protocol/usage/usageCostFacts';
import { resolveUsageDayStreaks } from '@happier-dev/protocol/usage/usageActivitySummary';
import { canonicalUsageModelPriceId } from '@happier-dev/protocol/usage/usageModelPriceCatalog';
import { projectUsageRecordedActivity } from '@happier-dev/protocol/usage/usageActivityProjectionFacts';
import { addUsageMeasurements, compareUsageMeasurementsDescending, resolveUsageMeasuredTokens } from '@happier-dev/protocol/usage/usageAggregation';

type UsageEventRow = Pick<
    ScopedUsageContribution,
    | "sessionId"
    | "observedAt"
    | "agentId"
    | "backendMode"
    | "modelId"
    | "projectKey"
    | "workspaceId"
    | "machineId"
    | "source"
    | "metadata"
    | "accountingEvidence"
    | "tokens"
    | "cost"
    | "contributingEventIds"
    | "repeatsCountedUsage"
    | "eventCount"
>;

type UsageInsights = NonNullable<UsageAnalyticsQueryResponse["insights"]>;
type UsageActivity = NonNullable<UsageAnalyticsQueryResponse["activity"]>;

const MINUTES_TO_MILLISECONDS = 60_000;

function getLocalBucketKey(
    timestampMs: number,
    granularity: "hour" | "day" | "month",
    timeZoneOffsetMinutes: number,
): string {
    const { bucketStartMs } = resolveBucketBounds(granularity, timestampMs, timeZoneOffsetMinutes);
    const localBucketStart = new Date(bucketStartMs + timeZoneOffsetMinutes * MINUTES_TO_MILLISECONDS);
    if (granularity === "month") {
        return localBucketStart.toISOString().slice(0, 7);
    }
    if (granularity === "hour") {
        return `${String(localBucketStart.getUTCHours()).padStart(2, "0")}:00`;
    }
    return localBucketStart.toISOString().slice(0, 10);
}

export interface UsageContributionBucketGroup<Row> {
    bucketStartMs: number;
    bucketEndMs: number;
    rows: Row[];
}

export function groupUsageContributionsByBucket<Row extends Pick<UsageEventRow, "observedAt">>(
    rows: readonly Row[],
    granularity: UsageAnalyticsQueryRequest["granularity"],
    timeZoneOffsetMinutes = 0,
): UsageContributionBucketGroup<Row>[] {
    if (rows.length === 0) return [];
    const resolveBounds = granularity === "month"
        ? (timestampMs: number) => resolveBucketBounds("month", timestampMs, timeZoneOffsetMinutes)
        : createUsageFixedBucketResolver(granularity, rows[0]!.observedAt.getTime(), timeZoneOffsetMinutes);
    const buckets = new Map<number, UsageContributionBucketGroup<Row>>();
    for (const row of rows) {
        const bounds = resolveBounds(row.observedAt.getTime());
        let bucket = buckets.get(bounds.bucketStartMs);
        if (!bucket) {
            bucket = {
                bucketStartMs: bounds.bucketStartMs,
                bucketEndMs: bounds.bucketEndMs,
                rows: [],
            };
            buckets.set(bounds.bucketStartMs, bucket);
        }
        bucket.rows.push(row);
    }
    return Array.from(buckets.values()).sort((left, right) => left.bucketStartMs - right.bucketStartMs);
}

export function buildUsageActivity(
    rows: readonly Pick<UsageEventRow, 'observedAt' | 'contributingEventIds' | 'repeatsCountedUsage' | 'metadata' | 'eventCount'>[],
    resolution: UsageAnalyticsQueryRequest["activityResolution"],
    timeZoneOffsetMinutes = 0,
): UsageActivity | undefined {
    return projectUsageRecordedActivity(rows.map(row => ({ observedAtMs: row.observedAt.getTime(),
        eventCount: usageContributionEventCount(row) })), resolution, timeZoneOffsetMinutes);
}

function buildTopKeyedLabel(values: Map<string, number | null>): { key: string; label: string } | undefined {
    if (values.size === 0) {
        return undefined;
    }

    return Array.from(values.entries())
        .sort((left, right) => {
            return compareUsageMeasurementsDescending(left[1], right[1]) || left[0].localeCompare(right[0]);
        })
        .map(([key]) => ({ key, label: key }))[0];
}

function countFavoriteModelChanges(rows: Iterable<{ modelId: string | null }>): number {
    let previous: string | null = null;
    let changes = 0;

    for (const row of rows) {
        const modelId = canonicalUsageModelPriceId(row.modelId);
        if (!modelId) {
            continue;
        }
        if (!previous) {
            previous = modelId;
            continue;
        }
        if (modelId !== previous) {
            changes += 1;
            previous = modelId;
        }
    }

    return changes;
}

export function buildUsageInsights(
    rows: UsageEventRow[],
    messageCounts: UsageMessageCounts,
    timeZoneOffsetMinutes = 0,
    modelOrderRows: Iterable<{ modelId: string | null }> = rows,
): UsageInsights {
    const dayEvents = new Map<string, number>();
    const sessions = new Set<string>();
    const models = new Map<string, number | null>();
    const months = new Map<string, number | null>();
    const days = new Map<string, number | null>();
    const hours = new Map<string, number | null>();
    let cacheSavingsUsd = 0;

    for (const row of rows) {
        const observedAtMs = row.observedAt.getTime();
        const dateKey = getLocalBucketKey(observedAtMs, "day", timeZoneOffsetMinutes);
        dayEvents.set(dateKey, (dayEvents.get(dateKey) ?? 0) + usageContributionEventCount(row));
        if (row.sessionId) {
            sessions.add(row.sessionId);
        }
        const modelId = resolveUsageContributionDimensionKey(row, 'model');
        const { total } = resolveUsageMeasuredTokens(row.tokens);
        if (modelId) {
            models.set(modelId, addUsageMeasurements(models.get(modelId) ?? null, total));
        }
        const monthKey = getLocalBucketKey(observedAtMs, "month", timeZoneOffsetMinutes);
        months.set(monthKey, addUsageMeasurements(months.get(monthKey) ?? null, total));
        days.set(dateKey, addUsageMeasurements(days.get(dateKey) ?? null, total));
        const hourKey = getLocalBucketKey(observedAtMs, "hour", timeZoneOffsetMinutes);
        hours.set(hourKey, addUsageMeasurements(hours.get(hourKey) ?? null, total));
        cacheSavingsUsd += row.cost.breakdown?.cacheSavingsUsd ?? 0;
    }

    const daySummary = resolveUsageDayStreaks({ days: [...dayEvents].map(([date, eventCount]) => ({ date, eventCount })),
        referenceMs: Date.now(), timeZoneOffsetMinutes });
    return {
        activeDays: daySummary.activeDays ?? 0,
        longestStreakDays: daySummary.longestStreakDays ?? 0,
        sessionsUsed: sessions.size,
        messagesUsed: messageCounts.messageCount,
        modelsTried: models.size,
        favoriteModel: buildTopKeyedLabel(models),
        favoriteModelChangeCount: countFavoriteModelChanges(modelOrderRows),
        busiestMonth: buildTopKeyedLabel(months),
        busiestDay: buildTopKeyedLabel(days),
        busiestHour: buildTopKeyedLabel(hours),
        ...(cacheSavingsUsd > 0 ? { cacheSavingsUsd } : {}),
    };
}
