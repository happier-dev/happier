import { getUsageAnalyticsRankedDimensions, usageLeaderDimensions } from './usageAnalyticsDemandProjection.js';
export { getUsageAnalyticsRankedDimensions, projectUsageAnalyticsCoverage, projectUsageAnalyticsResponseDemand } from './usageAnalyticsDemandProjection.js';
import type { UsageAnalyticsBreakdownDimension, UsageAnalyticsBreakdownEntry, UsageAnalyticsContribution, UsageAnalyticsQueryRequest, UsageAnalyticsQueryResponse, UsageAnalyticsTimelineSource, UsageObservationCost, UsagePricingPopulation } from './usageAnalyticsContracts.js';
import { aggregateUsageContributionCosts, aggregateUsageCostPartitionsSteps, resolveUsageContributionCosts, addUsageMeasuredTokens, resolveUsageMeasuredTokens, compareUsageMeasurementsDescending, createEmptyUsageTokens, withEffectiveUsageCost } from './usageAggregation.js';
import { resolveEffectiveUsageCostUsd, resolveUsageContributionDimensionKey, resolveUsageCostFacts, type UsageCostMode } from './usageCostFacts.js';
import { compareUsageContributionOrder, readUsageContextOrder, type UsageContributionOrder } from './usageJoinedContributions.js';
import { hasZeroUsageTokens } from './usageTokenCategories.js';
import { readUsageMoney } from './usageMoney.js';

export type UsageLeaderDimension = Parameters<typeof resolveUsageContributionDimensionKey>[1];
export type UsageLeaderContribution = Pick<UsageAnalyticsContribution,
    'sessionId' | 'agentId' | 'backendMode' | 'modelId' | 'projectKey' | 'workspaceId' | 'source' | 'tokens' | 'cost'>
    & Partial<Pick<UsageAnalyticsContribution, 'context'>> & Pick<UsageAnalyticsContribution, 'sourceContext'>
    & { id?: string; machineId?: string | null; eventCount: number; observedAtMs?: number };
type UsageLeader = NonNullable<NonNullable<UsageAnalyticsQueryResponse['leaders']>['models']>[number];
type UsageRankedLeader = UsageLeader & { tokens: UsageLeaderContribution['tokens']; cost: UsageLeaderContribution['cost'] };
type UsageRankContext = Pick<UsageAnalyticsBreakdownEntry, 'context' | 'latestContextUsedTokens' | 'latestContextWindowTokens'>;
export type UsageBreakdownContextRow = Parameters<typeof resolveUsageContributionDimensionKey>[0]
    & Pick<UsageLeaderContribution, 'context' | 'observedAtMs'>;

/** Rows come in the order of their first contribution, and a joined row can reach past the ones after it. */
function recordUsageRankContext(decoration: UsageRankContext, latest: Map<keyof UsageRankContext, UsageContributionOrder>,
    row: Pick<UsageLeaderContribution, 'context' | 'observedAtMs'>, dimension: UsageLeaderDimension): void {
    const { context, observedAtMs } = row;
    if (!context) return;
    const order = readUsageContextOrder(row, observedAtMs ?? Infinity);
    const isLatest = (field: keyof UsageRankContext) => {
        const previous = latest.get(field);
        if (previous && compareUsageContributionOrder(order, previous) < 0) return false;
        latest.set(field, order);
        return true;
    };
    if ((context.usedTokens != null || context.windowTokens != null) && isLatest('context')) decoration.context = context;
    if (dimension === 'session') {
        if (context.usedTokens != null && isLatest('latestContextUsedTokens')) decoration.latestContextUsedTokens = context.usedTokens;
        if (context.windowTokens != null && isLatest('latestContextWindowTokens')) decoration.latestContextWindowTokens = context.windowTokens;
    }
}

export interface UsagePricedRows {
    cost: UsageObservationCost;
    population: UsagePricingPopulation;
}
export interface UsagePricingRank {
    totalEntries: number;
    candidates: Array<{ value: UsageRankedLeader; population: UsagePricingPopulation; decoration?: UsageRankContext;
        sources?: Array<{ value: Omit<UsageAnalyticsTimelineSource, 'cost'>; population: UsagePricingPopulation }> }>;
}
/** Operands produced by this ranking, consumed directly by compact delivery. */
export interface UsageAnalyticsPricingPartitions {
    totals: UsagePricingPopulation;
    series: Map<string, UsagePricingPopulation>;
    ranked: Map<UsageLeaderDimension, UsagePricingRank>;
    timelines: Map<string, UsagePricingRank>;
    modelTimelineTotalEntries?: number;
    calendarRows?: UsageAnalyticsContribution[];
}
export const usageTimelinePartitionKey = (dimension: string, range: UsageTimelineRange) =>
    `${dimension}:${range.bucketStartMs}:${range.bucketEndMs}`;

/** Report the eligibility decided by pricing against the rows actually selected for delivery. */
export function projectUsageRankCoverage(request: UsageAnalyticsQueryRequest, value: UsageAnalyticsQueryResponse,
    partitions: UsageAnalyticsPricingPartitions | undefined) {
    const leaders = value.leaders;
    const leaderCounts = leaders && new Map<UsageLeaderDimension, number>(Object.entries(usageLeaderDimensions)
        .map(([key, dimension]) => [dimension, leaders[key as keyof typeof usageLeaderDimensions]?.length ?? 0]));
    const dimensions = getUsageAnalyticsRankedDimensions(request);
    const ranked = [...dimensions].map(dimension => {
        const totalEntries = partitions?.ranked.get(dimension)?.totalEntries ?? 0;
        const returnedEntries = value.breakdowns?.[dimension]?.length ?? leaderCounts?.get(dimension) ?? 0;
        return { dimension, totalEntries, returnedEntries, complete: totalEntries === returnedEntries };
    });
    const timelineTruncated = (dimension: 'model' | 'engine', buckets: UsageAnalyticsQueryResponse['modelTimeline']) =>
        buckets?.some(bucket => (partitions?.timelines.get(usageTimelinePartitionKey(dimension, bucket))?.totalEntries ?? 0) > bucket.leaders.length) ?? false;
    const modelsTruncated = timelineTruncated('model', value.modelTimeline);
    if (value.modelTimeline && !dimensions.has('model')) {
        const returnedEntries = new Set(value.modelTimeline.flatMap(bucket => bucket.leaders.map(leader => leader.key))).size;
        ranked.push({ dimension: 'model', totalEntries: partitions?.modelTimelineTotalEntries ?? 0, returnedEntries, complete: !modelsTruncated });
    }
    const enginesTruncated = request.includeLeaders === true
        && (partitions?.ranked.get('engine')?.totalEntries ?? 0) > (leaders?.engines?.length ?? 0);
    return { ranked, truncated: modelsTruncated || timelineTruncated('engine', value.engineTimeline) || enginesTruncated };
}

/** Keep the worst retained entry at the root; only the returned N need sorting. */
function selectTop<T>(entries: Iterable<T>, limit: number, compare: (left: T, right: T) => number): T[] {
    if (limit <= 0) return [];
    const heap: T[] = [];
    for (const entry of entries) {
        if (heap.length < limit) {
            let index = heap.length;
            heap.push(entry);
            while (index > 0) {
                const parent = Math.floor((index - 1) / 2);
                if (compare(heap[parent]!, entry) >= 0) break;
                heap[index] = heap[parent]!;
                index = parent;
            }
            heap[index] = entry;
        } else if (compare(entry, heap[0]!) < 0) {
            let index = 0;
            while (index * 2 + 1 < heap.length) {
                let child = index * 2 + 1;
                if (child + 1 < heap.length && compare(heap[child + 1]!, heap[child]!) > 0) child++;
                if (compare(entry, heap[child]!) >= 0) break;
                heap[index] = heap[child]!;
                index = child;
            }
            heap[index] = entry;
        }
    }
    return heap.sort(compare);
}

/** Price can reorder a token tie, but cannot admit a lower token population. */
export function selectUsageLeaderTokenFrontier<T extends UsageLeaderContribution>(rows: readonly T[],
    dimension: UsageLeaderDimension, topLimit: number, labels: ReadonlyMap<string, string | undefined> = new Map()) {
    const steps = prepareUsageLeaderTokenFrontierSteps(rows, dimension, topLimit, labels);
    let next = steps.next();
    while (!next.done) next = steps.next();
    return next.value.candidates;
}

function* prepareUsageLeaderTokenFrontierSteps<T extends UsageLeaderContribution>(rows: readonly T[],
    dimension: UsageLeaderDimension, topLimit: number, labels: ReadonlyMap<string, string | undefined>, collectContext = false, shouldYield?: () => boolean) {
    type Group = { value: Omit<UsageRankedLeader, 'cost'> & { label: string }; rows: T[]; decoration?: UsageRankContext; latest: Map<keyof UsageRankContext, UsageContributionOrder> };
    const groups = new Map<string, Group>();
    for (const row of rows) {
        const key = resolveUsageContributionDimensionKey(row, dimension) ?? 'unknown';
        let group = groups.get(key);
        if (!group) {
            group = { value: { key, label: labels.get(key) ?? key, eventCount: 0, tokens: createEmptyUsageTokens() }, rows: [], latest: new Map() };
            groups.set(key, group);
        }
        group.rows.push(row);
        group.value.eventCount += row.eventCount;
        group.value.tokens = addUsageMeasuredTokens(group.value.tokens, row.tokens);
        if (collectContext && row.context != null) {
            recordUsageRankContext(group.decoration ??= {}, group.latest, row, dimension);
        }
        if (shouldYield?.()) yield;
    }
    // Context-only observations remain accounting facts, but do not imply
    // unattributed usage. Preserve unknown measurements and monetary witnesses.
    const unknown = groups.get('unknown');
    if (unknown?.rows.every(row => hasZeroUsageTokens(row.tokens)
        && row.cost.reportedTotalId === undefined && row.cost.reportedTotalContributionIds === undefined
        && resolveUsageCostFacts(row.cost).every(fact => readUsageMoney(fact, 'amountUsd', fact.amountUsd).units === 0n))) {
        groups.delete('unknown');
    }
    const compare = (left: Group, right: Group) => compareUsageMeasurementsDescending(resolveUsageMeasuredTokens(left.value.tokens).total, resolveUsageMeasuredTokens(right.value.tokens).total);
    const top = selectTop(groups.values(), topLimit, compare);
    const frontier = top.length ? resolveUsageMeasuredTokens(top[top.length - 1]!.value.tokens).total : undefined;
    // Every frontier tie remains available for later private-price ordering.
    return { totalEntries: groups.size, keys: groups.keys(), candidates: frontier === undefined ? [] : [...groups.values()]
        .filter(group => compareUsageMeasurementsDescending(resolveUsageMeasuredTokens(group.value.tokens).total, frontier) <= 0).sort(compare) };
}

/** Token counts fix the frontier; prices, witnessed counts and key resolve ties. */
export function compareUsageRankedLeaders(left: UsageRankedLeader, right: UsageRankedLeader, mode: UsageCostMode): number {
    return compareUsageMeasurementsDescending(resolveUsageMeasuredTokens(left.tokens).total, resolveUsageMeasuredTokens(right.tokens).total)
        || compareUsageMeasurementsDescending(resolveEffectiveUsageCostUsd(left.cost, mode), resolveEffectiveUsageCostUsd(right.cost, mode))
        || right.eventCount - left.eventCount || left.key.localeCompare(right.key);
}

/** Rich money is already selected: retain only the requested output population. */
export function selectUsageRankedLeaders(entries: readonly UsageRankedLeader[], topLimit: number, mode: UsageCostMode): UsageRankedLeader[] {
    return selectTop(entries, topLimit, (left, right) => compareUsageRankedLeaders(left, right, mode));
}

/** Source membership/counts are shared by rich money and compact operand projections. */
export function groupUsageLeaderSources<T extends Pick<UsageLeaderContribution, 'source' | 'sourceContext' | 'tokens' | 'eventCount'>>(rows: readonly T[]) {
    const groups = new Map<string, { key: string; value: Omit<UsageAnalyticsTimelineSource, 'cost'>; rows: T[] }>();
    for (const row of rows) {
        const context = row.sourceContext ?? { path: 'unknown' as const, execution: 'unknown' as const };
        const source = row.source ?? 'unknown';
        const key = JSON.stringify([source, context.path, context.execution]);
        let group = groups.get(key);
        if (!group) {
            group = { key, value: { ...context, source, eventCount: 0, tokens: createEmptyUsageTokens() }, rows: [] };
            groups.set(key, group);
        }
        group.rows.push(row);
        group.value.eventCount += row.eventCount;
        group.value.tokens = addUsageMeasuredTokens(group.value.tokens, row.tokens);
    }
    return [...groups.values()];
}

/** Server and private client reprojection rank the same complete candidate population. */
export function buildUsageLeaderList<T extends UsageLeaderContribution>(rows: readonly T[], dimension: UsageLeaderDimension, topLimit: number,
    mode: UsageCostMode, labels: ReadonlyMap<string, string | undefined> = new Map(), includeSources = false,
    pricing?: { price: (rows: readonly T[]) => UsagePricedRows; admit: (rank: UsagePricingRank) => void }): UsageRankedLeader[] | undefined {
    const steps = buildUsageLeaderListSteps(rows, dimension, topLimit, mode, labels, includeSources, pricing && {
        price: function* (selected) { return pricing.price(selected); }, admit: pricing.admit,
    });
    let next = steps.next();
    while (!next.done) next = steps.next();
    return next.value;
}

export function* buildUsageLeaderListSteps<T extends UsageLeaderContribution>(rows: readonly T[], dimension: UsageLeaderDimension, topLimit: number,
    mode: UsageCostMode, labels: ReadonlyMap<string, string | undefined> = new Map(), includeSources = false,
    pricing?: { price: (rows: readonly T[]) => Generator<void, UsagePricedRows, void>; admit: (rank: UsagePricingRank) => void },
    onPopulation?: (totalEntries: number, keys: Iterable<string>) => void, shouldYield?: () => boolean): Generator<void, UsageRankedLeader[] | undefined, void> {
    const { candidates, totalEntries, keys } = yield* prepareUsageLeaderTokenFrontierSteps(rows, dimension, topLimit, labels, pricing !== undefined, shouldYield);
    onPopulation?.(totalEntries, keys);
    const sourceRows = includeSources ? new Map(candidates.map(group => [group.value.key, group.rows])) : undefined;
    if (!candidates.length) {
        pricing?.admit({ totalEntries, candidates: [] });
        return undefined;
    }
    // Tokens decide admission before money breaks ties. Do not fold monetary
    // operands for groups that cannot enter the requested ranking. Compact
    // repricing retains the whole frontier because private prices can reorder it.
    const admitted: UsagePricingRank['candidates'] | undefined = pricing ? [] : undefined;
    if (pricing && admitted) for (const group of candidates) {
        const part = yield* pricing.price(group.rows);
        const sources: Array<{ key: string; value: Omit<UsageAnalyticsTimelineSource, 'cost'>;
            cost: UsageObservationCost; population: UsagePricingPopulation }> | undefined = includeSources ? [] : undefined;
        if (sources) for (const source of groupUsageLeaderSources(group.rows)) {
            const { cost, population } = source.rows.length === group.rows.length ? part : yield* pricing.price(source.rows);
            sources.push({ key: source.key, value: source.value, cost, population });
        }
        admitted.push({ value: { ...group.value, cost: withEffectiveUsageCost(part.cost, mode),
            ...(sources ? { sources: [...sources].sort((left, right) => left.key.localeCompare(right.key))
                .map(source => ({ ...source.value, cost: withEffectiveUsageCost(source.cost, mode) })) } : {}) },
            population: part.population, decoration: group.decoration,
            ...(sources ? { sources: sources.map(({ cost: _cost, key: _key, ...source }) => source) } : {}) });
    }
    if (admitted) {
        pricing!.admit({ totalEntries, candidates: admitted });
        return selectUsageRankedLeaders(admitted.map(candidate => candidate.value), topLimit, mode);
    }
    // A report can cover rows in another candidate. Decide that membership
    // over the admitted ranking population, before selecting any subset.
    const resolved = candidates.some(group => group.rows.some(row => row.cost.reportedTotalId !== undefined || row.cost.reportedTotalContributionIds !== undefined))
        ? resolveUsageContributionCosts(rows, mode) : undefined;
    const costs = resolved && new Map(rows.map((row, index) => [row, resolved[index]!]));
    const amounts: UsageRankedLeader[] = [];
    for (const group of candidates) amounts.push({ ...group.value,
        cost: yield* aggregateUsageCostPartitionsSteps(group.rows.map(row => costs?.get(row) ?? row.cost), mode) });
    const ranked = selectUsageRankedLeaders(amounts, topLimit, mode);
    const answer: UsageRankedLeader[] = [];
    for (const leader of ranked) {
        const sources: UsageAnalyticsTimelineSource[] | undefined = includeSources ? [] : undefined;
        if (sources) {
            const leaderRows = sourceRows!.get(leader.key)!;
            for (const part of groupUsageLeaderSources(leaderRows).sort((left, right) => left.key.localeCompare(right.key))) {
                const cost = part.rows.length === leaderRows.length ? leader.cost
                    : yield* aggregateUsageCostPartitionsSteps(part.rows.map(row => costs?.get(row) ?? row.cost), mode);
                sources.push({ ...part.value, cost: withEffectiveUsageCost(cost, mode) });
            }
        }
        answer.push({ ...leader, cost: withEffectiveUsageCost(leader.cost, mode), ...(sources ? { sources } : {}) });
    }
    return answer;
}

/** Breakdown decoration retains the last witnessed context; ranking shares the leader owner. */
export function buildUsageBreakdownList(rows: readonly (UsageLeaderContribution & Pick<UsageAnalyticsContribution, 'context'>)[],
    dimension: UsageAnalyticsBreakdownDimension, topLimit: number, mode: UsageCostMode,
    previous: readonly UsageAnalyticsBreakdownEntry[] = []): UsageAnalyticsBreakdownEntry[] {
    return decorateUsageBreakdownList(buildUsageLeaderList(rows, dimension, topLimit, mode,
        new Map(previous.map(entry => [entry.key, entry.label])), false) ?? [], rows, dimension, previous);
}

/** Monetary and compact operand projections share the same witnessed context decoration. */
export function decorateUsageBreakdownList<T extends Omit<UsageAnalyticsBreakdownEntry, 'cost'>>(entries: readonly T[],
    rows: readonly UsageBreakdownContextRow[], dimension: UsageLeaderDimension,
    previous: readonly UsageAnalyticsBreakdownEntry[] = []): T[] {
    const decorations = resolveUsageBreakdownContexts(rows, dimension, previous);
    return entries.map(leader => ({ ...leader, ...decorations.get(leader.key) }));
}

function resolveUsageBreakdownContexts(rows: readonly UsageBreakdownContextRow[], dimension: UsageLeaderDimension,
    previous: readonly UsageAnalyticsBreakdownEntry[] = []): Map<string, UsageRankContext> {
    const decorations = new Map<string, UsageRankContext>();
    const latest = new Map<string, Map<keyof UsageRankContext, UsageContributionOrder>>();
    for (const entry of previous) decorations.set(entry.key, { context: entry.context,
        latestContextUsedTokens: entry.latestContextUsedTokens, latestContextWindowTokens: entry.latestContextWindowTokens });
    for (const row of rows) {
        const key = resolveUsageContributionDimensionKey(row, dimension) ?? 'unknown';
        const decoration = decorations.get(key) ?? {};
        let held = latest.get(key);
        if (!held) latest.set(key, held = new Map());
        recordUsageRankContext(decoration, held, row, dimension);
        decorations.set(key, decoration);
    }
    return decorations;
}

function groupLegacyContributions(rows: readonly UsageAnalyticsContribution[], dimension: UsageLeaderDimension) {
    const grouped = new Map<string, UsageAnalyticsContribution[]>();
    for (const row of rows) {
        // Pre-count responses witnessed raw model ids, including snapshot ids.
        const key = dimension === 'model' ? row.modelId ?? 'unknown'
            : resolveUsageContributionDimensionKey(row, dimension) ?? 'unknown';
        const group = grouped.get(key);
        if (group) group.push(row); else grouped.set(key, [row]);
    }
    return grouped;
}

export function hasUsageEventCounts(rows: readonly UsageAnalyticsContribution[]): rows is readonly (UsageAnalyticsContribution & { eventCount: number })[] {
    return rows.every(row => row.eventCount !== undefined);
}

type UsageTimelineRange = Readonly<{ bucketStartMs: number; bucketEndMs: number }>;

/** Partition the admitted rows once, shared by all chart families in this projection. */
export function groupUsageTimelineContributions(rows: readonly UsageAnalyticsContribution[], buckets: readonly UsageTimelineRange[]) {
    const keyOf = (range: UsageTimelineRange) => `${range.bucketStartMs}:${range.bucketEndMs}`;
    const groups = new Map<string, { range: UsageTimelineRange; rows: UsageAnalyticsContribution[] }>();
    for (const range of buckets) {
        const key = keyOf(range);
        if (!groups.has(key)) groups.set(key, { range, rows: [] });
    }
    const ordered = [...groups.values()].sort((left, right) => left.range.bucketStartMs - right.range.bucketStartMs);
    let latestEnd = -Infinity;
    const prefixEnds = ordered.map(({ range }) => latestEnd = Math.max(latestEnd, range.bucketEndMs));
    if (ordered.length) for (const row of rows) {
        const at = row.observedAtMs;
        let first = 0;
        let end = ordered.length;
        while (first < end) {
            const middle = Math.floor((first + end) / 2);
            if (ordered[middle]!.range.bucketStartMs <= at) first = middle + 1;
            else end = middle;
        }
        // Prefix ends preserve overlapping/sparse ranges too. Iterate the input
        // rows in their original order: floating monetary sums are order-sensitive.
        for (let index = first - 1; index >= 0 && prefixEnds[index]! > at; index--) {
            const group = ordered[index]!;
            if (at < group.range.bucketEndMs) group.rows.push(row);
        }
    }
    return (range: UsageTimelineRange): readonly UsageAnalyticsContribution[] => groups.get(keyOf(range))!.rows;
}

/** Older contributions lack witnessed counts; keep their candidates and mark ranking incomplete. */
export function reprojectUsageLeaders<Partition extends UsagePricedRows>(value: UsageAnalyticsQueryResponse, contributions: readonly UsageAnalyticsContribution[], mode: UsageCostMode,
    projectCost: (raw: UsageLeaderContribution['cost'], rows: readonly UsageAnalyticsContribution[], range?: UsageTimelineRange, partition?: Partition) => UsageLeaderContribution['cost'],
    rankingDemand?: Pick<UsageAnalyticsQueryRequest, 'breakdowns' | 'includeLeaders' | 'topLimit'>,
    pricing?: { partitions: UsageAnalyticsPricingPartitions;
        price: (rows: readonly UsageAnalyticsContribution[]) => Partition }):
    Pick<UsageAnalyticsQueryResponse, 'series' | 'breakdowns' | 'leaders' | 'modelTimeline' | 'engineTimeline' | 'coverage'> {
    const steps = reprojectUsageLeadersSteps<Partition>(value, contributions, mode,
        function* (raw, rows, range, partition) { return projectCost(raw, rows, range, partition); }, rankingDemand, pricing && {
            partitions: pricing.partitions, price: function* (rows) { return pricing.price(rows); },
        });
    let next = steps.next();
    while (!next.done) next = steps.next();
    return next.value;
}

export function* reprojectUsageLeadersSteps<Partition extends UsagePricedRows>(value: UsageAnalyticsQueryResponse, contributions: readonly UsageAnalyticsContribution[], mode: UsageCostMode,
    projectCost: (raw: UsageLeaderContribution['cost'], rows: readonly UsageAnalyticsContribution[], range?: UsageTimelineRange, partition?: Partition) => Generator<void, UsageLeaderContribution['cost'], void>,
    rankingDemand?: Pick<UsageAnalyticsQueryRequest, 'breakdowns' | 'includeLeaders' | 'topLimit'>,
    pricing?: { partitions: UsageAnalyticsPricingPartitions;
        price: (rows: readonly UsageAnalyticsContribution[]) => Generator<void, Partition, void>;
        contextRows?: readonly UsageBreakdownContextRow[];
        chart?: { rows: readonly UsageAnalyticsContribution[];
            price: (rows: readonly UsageAnalyticsContribution[]) => Generator<void, Partition, void> };
        rank?: (dimension: UsageLeaderDimension) => Generator<void, {
            rows: readonly UsageAnalyticsContribution[];
            price: (rows: readonly UsageAnalyticsContribution[]) => Generator<void, Partition, void>;
        } | undefined, void>;
    }, shouldYield?: () => boolean):
    Generator<void, Pick<UsageAnalyticsQueryResponse, 'series' | 'breakdowns' | 'leaders' | 'modelTimeline' | 'engineTimeline' | 'coverage'>, void> {
    let incomplete = false;
    const rankedPopulationCounts = new Map<UsageLeaderDimension, number>();
    const timelineModelKeys = pricing && value.modelTimeline ? new Set<string>() : undefined;
    const rank = function* (rows: readonly (UsageAnalyticsContribution & { eventCount: number })[], dimension: UsageLeaderDimension,
        limit: number, labels: ReadonlyMap<string, string | undefined> = new Map(), includeSources = false, range?: UsageTimelineRange,
        partition?: Partition, price = pricing?.price, contexts?: ReadonlyMap<string, UsageRankContext>) {
        return yield* buildUsageLeaderListSteps(rows, dimension, limit, mode, labels, includeSources, pricing && {
            price: function* (selected) {
                return partition && selected.length === rows.length ? partition : yield* price!(selected);
            },
            admit: admitted => { if (range) pricing.partitions.timelines.set(usageTimelinePartitionKey(dimension, range), admitted);
                else pricing.partitions.ranked.set(dimension, contexts ? { ...admitted,
                    candidates: admitted.candidates.map(candidate => ({ ...candidate, decoration: contexts.get(candidate.value.key) })) } : admitted); },
        }, (totalEntries, keys) => {
            if (!range) rankedPopulationCounts.set(dimension, totalEntries);
            else if (dimension === 'model' && timelineModelKeys) {
                for (const key of keys) timelineModelKeys.add(key);
            }
        }, shouldYield);
    };
    const project = function* (entries: UsageLeader[] | undefined, rows: readonly UsageAnalyticsContribution[], dimension: UsageLeaderDimension, includeSources = false, range?: UsageTimelineRange, partition?: Partition) {
        if (!entries) return undefined;
        if (hasUsageEventCounts(rows)) {
            const limit = range && rankingDemand ? rankingDemand.topLimit : entries.length;
            return (yield* rank(rows, dimension, limit,
                new Map(entries.map(entry => [entry.key, entry.label])), includeSources, range, partition, range ? pricing?.chart?.price ?? pricing?.price : pricing?.price)) ?? [];
        }
        incomplete = true;
        const grouped = groupLegacyContributions(rows, dimension);
        const answer: UsageLeader[] = [];
        for (const entry of entries) {
            // Pre-count responses retain their witnessed raw candidate keys.
            const selected = grouped.get(entry.key) ?? [];
            const sources: UsageAnalyticsTimelineSource[] | undefined = includeSources && entry.sources ? [] : undefined;
            if (sources) for (const part of entry.sources!) sources.push({ ...part,
                cost: yield* projectCost(part.cost, selected.filter(row => (row.source ?? 'unknown') === part.source
                    && (row.sourceContext?.path ?? 'unknown') === part.path
                    && (row.sourceContext?.execution ?? 'unknown') === part.execution)) });
            answer.push({ ...entry, ...(entry.cost ? { cost: yield* projectCost(entry.cost, selected) } : {}),
                ...(sources ? { sources } : {}) });
        }
        return answer;
    };
    const dimensions = usageLeaderDimensions;
    // Initial server projection supplies demand rather than throwing away one
    // set of raw-money rankings. Each requested dimension consumes the priced
    // population once, shared when a breakdown and a leader use that dimension.
    const requestedRanks = new Map<UsageLeaderDimension, UsageRankedLeader[] | undefined>();
    const countedDemand = rankingDemand && hasUsageEventCounts(contributions) ? contributions : undefined;
    const breakdownContexts = new Map<UsageLeaderDimension, Map<string, UsageRankContext>>();
    if (countedDemand) for (const dimension of new Set<UsageLeaderDimension>([
        ...(rankingDemand!.breakdowns ?? []), ...(rankingDemand!.includeLeaders ? Object.values(dimensions) : []),
    ])) {
        const admitted = pricing?.rank ? yield* pricing.rank(dimension) : undefined;
        const rows = admitted?.rows ?? countedDemand;
        if (!hasUsageEventCounts(rows)) continue;
        const contexts = rankingDemand!.breakdowns?.includes(dimension as UsageAnalyticsBreakdownDimension)
            ? resolveUsageBreakdownContexts(pricing?.contextRows ?? rows, dimension) : undefined;
        if (contexts) breakdownContexts.set(dimension, contexts);
        requestedRanks.set(dimension,
            yield* rank(rows, dimension, rankingDemand!.topLimit, undefined, false, undefined, undefined, admitted?.price, contexts));
    }
    // Client repricing has output-shaped demand too. Share the widest frontier
    // for each dimension; labels and breakdown context still belong to outputs.
    if (!rankingDemand && hasUsageEventCounts(contributions)) {
        const limits = new Map<UsageLeaderDimension, number>();
        const demand = (dimension: UsageLeaderDimension, entries: UsageLeader[] | undefined) => {
            if (entries) limits.set(dimension, Math.max(limits.get(dimension) ?? 0, entries.length));
        };
        for (const key of Object.keys(dimensions) as (keyof typeof dimensions)[]) demand(dimensions[key], value.leaders?.[key]);
        for (const [dimension, entries] of Object.entries(value.breakdowns ?? {})) demand(dimension as UsageLeaderDimension, entries);
        for (const [dimension, limit] of limits) requestedRanks.set(dimension, yield* rank(contributions, dimension, limit));
    }
    const selectedRank = (entries: UsageLeader[], dimension: UsageLeaderDimension) => {
        const labels = new Map(entries.map(entry => [entry.key, entry.label]));
        return (requestedRanks.get(dimension) ?? []).slice(0, entries.length)
            .map(entry => ({ ...entry, label: labels.get(entry.key) ?? entry.key }));
    };
    let leaders = value.leaders && { ...value.leaders };
    if (countedDemand) {
        leaders = rankingDemand!.includeLeaders && contributions.length
            ? Object.fromEntries(Object.entries(dimensions).map(([key, dimension]) => [key, requestedRanks.get(dimension)])) : undefined;
    } else if (leaders) for (const key of Object.keys(dimensions) as (keyof typeof dimensions)[]) {
        const entries = leaders[key];
        leaders[key] = entries && requestedRanks.has(dimensions[key]) ? selectedRank(entries, dimensions[key])
            : yield* project(entries, contributions, dimensions[key]);
    }
    // A timeline partitions this query's selected money, not a sequence of new
    // day-scoped queries. Resolve overlap before bucketing: a whole reported
    // charge belongs to its observation time; covered earlier estimates are
    // still raw facts, but cannot invalidate or duplicate that selected charge.
    const timelineCosts = !pricing && (value.series || value.modelTimeline || value.engineTimeline) ? resolveUsageContributionCosts(contributions, mode) : null;
    const timelineRows = pricing?.chart?.rows ?? (timelineCosts ? contributions.map((row, index) => ({ ...row, cost: timelineCosts[index]! })) : contributions);
    const rowsForBucket = groupUsageTimelineContributions(timelineRows,
        [...(value.series ?? []), ...(value.modelTimeline ?? []), ...(value.engineTimeline ?? [])]);
    const series = value.series?.slice();
    const modelTimeline = value.modelTimeline?.slice();
    const engineTimeline = value.engineTimeline?.slice();
    type Chart = 'series' | 'model' | 'engine';
    const views = new Map<readonly UsageAnalyticsContribution[], Record<Chart, number[]>>();
    for (const [chart, buckets] of [['series', series], ['model', modelTimeline], ['engine', engineTimeline]] as const) {
        buckets?.forEach((bucket, index) => {
            const rows = rowsForBucket(bucket);
            let view = views.get(rows);
            if (!view) {
                view = { series: [], model: [], engine: [] };
                views.set(rows, view);
            }
            view[chart].push(index);
        });
    }
    // A series and a leader containing its entire bucket share the same admitted
    // operands. Project both from that partition in the same visit to the range.
    for (const [rows, view] of views) {
        const partition = pricing && view.series.length ? yield* (pricing.chart?.price ?? pricing.price)(rows) : undefined;
        for (const index of view.series) {
            const bucket = series![index]!;
            series![index] = { ...bucket, cost: yield* projectCost(bucket.cost, rows, bucket, partition) };
        }
        for (const [dimension, timeline] of [['model', modelTimeline], ['engine', engineTimeline]] as const) {
            for (const index of view[dimension]) {
                const bucket = timeline![index]!;
                timeline![index] = { ...bucket,
                    leaders: (yield* project(bucket.leaders, rows, dimension, true, bucket, partition)) ?? [] };
            }
        }
    }
    const breakdowns = countedDemand ? rankingDemand!.breakdowns?.length ? Object.fromEntries(rankingDemand!.breakdowns.map(dimension => [dimension,
        (requestedRanks.get(dimension) ?? []).map(leader => ({ ...leader, ...breakdownContexts.get(dimension)?.get(leader.key) }))])) : undefined
        : value.breakdowns && { ...value.breakdowns };
    if (breakdowns && !countedDemand) for (const dimension of Object.keys(breakdowns) as UsageAnalyticsBreakdownDimension[]) {
        const entries = breakdowns[dimension];
        if (!entries) continue;
        if (hasUsageEventCounts(contributions)) {
            const ranked = requestedRanks.has(dimension) ? selectedRank(entries, dimension)
                : (yield* rank(contributions, dimension, entries.length, new Map(entries.map(entry => [entry.key, entry.label])))) ?? [];
            breakdowns[dimension] = decorateUsageBreakdownList(ranked, contributions, dimension, entries);
        } else {
            incomplete = true;
            const grouped = groupLegacyContributions(contributions, dimension);
            const priced: UsageAnalyticsBreakdownEntry[] = [];
            for (const entry of entries) priced.push({ ...entry, cost: yield* projectCost(entry.cost, grouped.get(entry.key) ?? []) });
            breakdowns[dimension] = priced;
        }
    }
    const fullPopulation = contributions.every(row => row.eventCount !== undefined)
        && contributions.reduce((sum, row) => sum + (row.eventCount ?? 0), 0) === value.totals.eventCount;
    const ranked = value.coverage?.ranked.map(entry => {
        const returned = breakdowns?.[entry.dimension];
        if (!fullPopulation || !returned) return entry;
        const totalEntries = rankedPopulationCounts.get(entry.dimension);
        if (totalEntries === undefined) return entry;
        return { ...entry, totalEntries, returnedEntries: returned.length, complete: totalEntries === returned.length };
    });
    const coverage = incomplete && value.coverage ? { ...value.coverage,
        status: value.coverage.status === 'complete' ? 'partial' as const : value.coverage.status,
        reasons: [...new Set([...value.coverage.reasons, 'ranked_truncation' as const])],
        ranked: value.coverage.ranked.map(entry => ({ ...entry, complete: false })),
    } : value.coverage && { ...value.coverage, ranked: ranked ?? value.coverage.ranked };
    if (pricing && timelineModelKeys) pricing.partitions.modelTimelineTotalEntries = timelineModelKeys.size;
    return { series, breakdowns, leaders, modelTimeline, engineTimeline, coverage };
}
