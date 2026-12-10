import type { UsageObservationCost, UsageObservationTokens } from '@happier-dev/protocol/usage/usageAnalyticsContracts';
import { readUsageMoney, subtractUsageMoney, usageMoneyFromNumber, usageMoneyToNumber, withUsageMoney,
    type ExactUsageMoney } from '@happier-dev/protocol/usage/usageMoney';

type LegacyNumberMap = Record<string, number>;
const zeroMoney = usageMoneyFromNumber(0);
export { normalizeLegacyUsageTokens } from '@happier-dev/protocol/usage/legacyUsageTokens';
export { createEmptyUsageTokens, createEmptyUsageCost, addUsageTokens, addUsageCost } from '@happier-dev/protocol/usage/usageAggregation';

function clampNonNegative(value: number): number {
    if (!Number.isFinite(value) || value <= 0) {
        return 0;
    }
    return value;
}

export function usageHasAnyValue(tokens: UsageObservationTokens, cost: UsageObservationCost): boolean {
    return tokens.input !== null && tokens.input > 0
        || tokens.output !== null && tokens.output > 0
        || tokens.reasoning !== null && tokens.reasoning > 0
        || tokens.cacheRead !== null && tokens.cacheRead > 0
        || tokens.cacheWrite !== null && tokens.cacheWrite > 0
        || tokens.total !== null && tokens.total > 0
        || cost.reportedUsd !== null && cost.reportedUsd > 0
        || cost.estimatedUsd !== null && cost.estimatedUsd > 0
        || cost.invoiceUsd != null && cost.invoiceUsd > 0;
}

export function normalizeLegacyUsageCost(source: LegacyNumberMap): UsageObservationCost {
    return {
        reportedUsd: source.total === undefined ? null : clampNonNegative(source.total),
        estimatedUsd: null,
        invoiceUsd: null,
        billingContext: 'unknown',
        costSource: 'provider_reported',
        currency: 'USD',
    };
}

function subtractMeasurement(next: number | null | undefined, previous: number | null | undefined): number | null {
    if (next == null) return null;
    return previous == null ? next : clampNonNegative(next - previous);
}

export function subtractUsageTokens(
    nextValue: UsageObservationTokens,
    previousValue: UsageObservationTokens,
): UsageObservationTokens {
    return {
        input: subtractMeasurement(nextValue.input, previousValue.input),
        output: subtractMeasurement(nextValue.output, previousValue.output),
        reasoning: subtractMeasurement(nextValue.reasoning, previousValue.reasoning),
        cacheRead: subtractMeasurement(nextValue.cacheRead, previousValue.cacheRead),
        cacheWrite: subtractMeasurement(nextValue.cacheWrite, previousValue.cacheWrite),
        total: subtractMeasurement(nextValue.total, previousValue.total),
    };
}

export function subtractUsageCost(
    nextValue: UsageObservationCost,
    previousValue: UsageObservationCost,
): UsageObservationCost {
    const cost: UsageObservationCost = {
        reportedUsd: null,
        estimatedUsd: null,
        invoiceUsd: null,
        billingContext: nextValue.billingContext ?? previousValue.billingContext ?? 'unknown',
        costSource: nextValue.costSource ?? previousValue.costSource ?? 'none',
        currency: nextValue.currency || previousValue.currency || 'USD',
        breakdown: subtractCostBreakdowns(nextValue.breakdown, previousValue.breakdown),
    };
    const exact: Record<string, ExactUsageMoney> = {};
    for (const field of ['reportedUsd', 'estimatedUsd', 'invoiceUsd'] as const) {
        const next = nextValue[field];
        if (next == null) continue;
        const remaining = subtractCostMeasurement(nextValue, previousValue, field, next, previousValue[field]);
        exact[field] = remaining;
        cost[field] = usageMoneyToNumber(remaining);
    }
    return withUsageMoney(cost, exact);
}

function subtractCostMeasurement(next: object, previous: object, field: string, amount: number,
    baseline: number | null | undefined): ExactUsageMoney {
    const value = readUsageMoney(next, field, amount);
    if (baseline == null) return value;
    const remaining = subtractUsageMoney(value, readUsageMoney(previous, field, baseline));
    return remaining.units < 0n ? zeroMoney : remaining;
}

function subtractCostBreakdowns(
    next: UsageObservationCost['breakdown'] = {},
    previous: UsageObservationCost['breakdown'] = {},
): Record<string, number> | undefined {
    const keys = new Set([...Object.keys(next), ...Object.keys(previous)]);
    if (keys.size === 0) return undefined;
    const exact = Object.fromEntries([...keys].map(field => {
        const amount = Object.hasOwn(next, field) ? next[field] : null;
        const baseline = Object.hasOwn(previous, field) ? previous[field] : null;
        return [field, amount == null ? zeroMoney : subtractCostMeasurement(next, previous, field, amount, baseline)] as const;
    }));
    return withUsageMoney(Object.fromEntries(Object.entries(exact).map(([field, amount]) =>
        [field, usageMoneyToNumber(amount)])), exact);
}
