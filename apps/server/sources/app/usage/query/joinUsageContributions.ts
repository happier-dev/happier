import { addUsageMeasuredTokens, createUsageCostAccumulator } from '@happier-dev/protocol/usage/usageAggregation';
import { compareUsageContributionOrder, joinedUsageContributions, usageContextOrder, type JoinedUsageContributions, type UsageContextOrder, type UsageContributionOrder } from '@happier-dev/protocol/usage/usageJoinedContributions';
import { resolveObservedUsageTokenCategories } from '@happier-dev/protocol/usage/usageTokenCategories';
import { USAGE_SUM_QUARTER_MS, usageSumDimensions } from '../usageSum';
import { resolveUsageContributionProviderAttribution } from './buildUsageResultProjection';
import { resolveUsageContributionSourceContext, usageContributionEventCount, type ScopedUsageContribution, type UsageContributionProviderAttribution } from './resolveScopedUsageContributions';
import { isPublicEligibleUsageRow, readScopedUsageAccountingEvidence } from './scopedUsageEventRow';

export function withUsageContextOrder(row: ScopedUsageContribution, order: UsageContributionOrder): ScopedUsageContribution & UsageContextOrder {
    return row.contextUsedTokens == null && row.contextWindowTokens == null ? row : { ...row, [usageContextOrder]: order };
}

type Turns = JoinedUsageContributions['turns'];
type Joined = {
    order: UsageContributionOrder; last: UsageContributionOrder; contextOrder: UsageContributionOrder; row: ScopedUsageContribution;
    count: number; modelChanges: number; eventCount: number; tokens: ScopedUsageContribution['tokens']; longCacheWriteTokens: number;
    costs?: ReturnType<typeof createUsageCostAccumulator>;
    attribution?: UsageContributionProviderAttribution;
    turns?: Map<string, Turns[number]>; withoutTurn: boolean;
};

const tokenFields = ['input', 'output', 'reasoning', 'cacheRead', 'cacheWrite', 'total'] as const;
const moneyFields = ['reportedUsd', 'estimatedUsd', 'invoiceUsd'] as const;
/** Unknown, nothing and an amount stay apart: unknown and five are not five, and a zero can have a price of its own. */
const known = (value: number | null | undefined) => value == null ? '-' : value === 0 ? '0' : '+';

/**
 * What a stored sum tells apart, and what only shows when contributions of several conversations meet: the Session,
 * Machine, source and account, and whether an amount is nothing or something.
 */
function joinKey(row: ScopedUsageContribution, quarters: string, attribution: UsageContributionProviderAttribution, keepTurn: boolean): string {
    const { accounting } = readScopedUsageAccountingEvidence(row);
    const { tokens, cost } = row;
    const categories = resolveObservedUsageTokenCategories(tokens, accounting);
    return JSON.stringify([...usageSumDimensions({ ...row, billingContext: cost.billingContext, costSource: cost.costSource, currency: cost.currency },
        accounting, [], cost.breakdown),
        tokenFields.map(field => known(tokens[field])).join(''), tokens.measured && known(tokens.measured.total),
        categories && tokenFields.map(field => known(categories[field])).join('') + known(categories.longCacheWrite),
        moneyFields.map(field => known(cost[field])).join(''),
        cost.breakdown && Object.entries(cost.breakdown).map(([key, value]) => key + known(value)),
        quarters, row.sessionId, keepTurn ? row.turnId : null, keepTurn ? isPublicEligibleUsageRow(row) : null, row.machineId, row.source, resolveUsageContributionSourceContext(row), attribution,
        row.contextUsedTokens === null, row.contextWindowTokens === null, row.repeatsCountedUsage, row.coverageReasons]);
}

/**
 * Adds up contributions of the same quarter of an hour that agree in everything above. A price is a rate for tokens, so
 * the price of the sum is the sum of the prices. Money is added exactly.
 */
export class UsageContributionJoin {
    private readonly joined = new Map<string, Joined>();
    private readonly single: { order: UsageContributionOrder; row: ScopedUsageContribution; modelChanges: number }[] = [];

    /** Days and hours of the reads begin at these offsets. All begin with a quarter there, also at :30 and :45. */
    constructor(private readonly timeZoneOffsetsMinutes: readonly number[], private readonly keepTurn = false) {}

    quarterOf(atMs: number): string {
        return this.timeZoneOffsetsMinutes.map(offset => Math.floor((atMs + offset * 60_000) / USAGE_SUM_QUARTER_MS)).join();
    }

    add(row: ScopedUsageContribution, order: UsageContributionOrder, standalone = false, quarter?: string, contextOrder = order, modelChanges = 0): void {
        // Keep checkpoint rows and contributions named by a reported total addressable.
        if (standalone || row.cost.reportedTotalId !== undefined || row.cost.reportedTotalContributionIds !== undefined) {
            this.single.push({ row: withUsageContextOrder({ ...row, eventCount: usageContributionEventCount(row) }, contextOrder), order, modelChanges });
            return;
        }
        const attribution = resolveUsageContributionProviderAttribution(row);
        const key = joinKey(row, quarter ?? this.quarterOf(row.observedAt.getTime()), attribution, this.keepTurn);
        let sum = this.joined.get(key);
        const longCacheWriteTokens = readScopedUsageAccountingEvidence(row).accounting?.longCacheWriteTokens ?? 0;
        if (!sum) {
            sum = { order, last: order, contextOrder, row, count: 1, modelChanges, eventCount: usageContributionEventCount(row), tokens: row.tokens, longCacheWriteTokens,
                withoutTurn: false };
            this.joined.set(key, sum);
        } else {
            sum.attribution ??= attribution;
            (sum.costs ??= createUsageCostAccumulator(sum.row.cost)).add(row.cost);
            sum.count++;
            sum.modelChanges += modelChanges;
            sum.eventCount += usageContributionEventCount(row);
            sum.tokens = addUsageMeasuredTokens(sum.tokens, row.tokens);
            sum.longCacheWriteTokens += longCacheWriteTokens;
            if (compareUsageContributionOrder(order, sum.order) < 0) { sum.order = order; sum.row = { ...row, contextUsedTokens: sum.row.contextUsedTokens, contextWindowTokens: sum.row.contextWindowTokens }; }
            if (compareUsageContributionOrder(sum.last, order) <= 0) sum.last = order;
            if (compareUsageContributionOrder(sum.contextOrder, contextOrder) <= 0) {
                sum.contextOrder = contextOrder;
                sum.row = { ...sum.row, contextUsedTokens: row.contextUsedTokens, contextWindowTokens: row.contextWindowTokens };
            }
        }
        const { sessionId, turnId } = row;
        if (sessionId === null || turnId === null) sum.withoutTurn = true;
        else {
            const turns = sum.turns ??= new Map();
            if (!turns.has(turnId)) turns.set(turnId, { sessionId, turnId, executions: [resolveUsageContributionSourceContext(row).execution] });
        }
    }

    /** Consume the join in the order of the first contribution of each row. */
    *drain(shouldYield: () => boolean, push: (row: ScopedUsageContribution, modelChanges: number) => void): Generator<void, void, void> {
        const rows = [...this.single];
        this.single.length = 0;
        for (const { order, last, contextOrder, row, count, modelChanges, eventCount, tokens, longCacheWriteTokens, costs, turns, withoutTurn, attribution } of this.joined.values()) {
            if (shouldYield()) yield;
            if (count === 1) { rows.push({ order, modelChanges, row: withUsageContextOrder({ ...row, eventCount }, contextOrder) }); continue; }
            const { accounting, subject } = readScopedUsageAccountingEvidence(row);
            rows.push({ order, modelChanges, row: { ...withUsageContextOrder(row, contextOrder), tokens, cost: costs!.value(), eventCount, contributingEventIds: [], turnId: this.keepTurn ? row.turnId : null,
                metadata: undefined,
                accountingEvidence: { subject, accounting: accounting && { ...accounting,
                    ...(accounting.longCacheWriteTokens === undefined ? {} : { longCacheWriteTokens }) } },
                [joinedUsageContributions]: { count, lastAtMs: last.atMs, turns: turns ? [...turns.values()] : [], withoutTurn, attribution: attribution! } } });
        }
        this.joined.clear();
        rows.sort((left, right) => compareUsageContributionOrder(left.order, right.order) || left.row.id.localeCompare(right.row.id));
        for (const { row, modelChanges } of rows) {
            push(row, modelChanges);
            if (shouldYield()) yield;
        }
    }
}
