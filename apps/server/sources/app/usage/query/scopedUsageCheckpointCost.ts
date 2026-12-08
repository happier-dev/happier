import type { UsageObservationCost } from '@happier-dev/protocol/usage/usageAnalyticsContracts';
import { vendorApiEquivalentUsageCostSource } from '@happier-dev/protocol/usage/usageCostFacts';
import { addUsageMoney, readUsageMoney, usageMoneyFromNumber, usageMoneyToNumber,
    type ExactUsageMoney } from '@happier-dev/protocol/usage/usageMoney';

const costFields = ['reportedUsd', 'estimatedUsd', 'invoiceUsd'] as const;
const zero = usageMoneyFromNumber(0);

export function scopedReportedUsageCostKind(cost: UsageObservationCost) {
    return cost.costSource === vendorApiEquivalentUsageCostSource ? 'api_equivalent' : 'reported';
}

/** Invoice and estimated fields have their own identities; only the raw report slot is overloaded. */
export function comparableScopedUsageCost(cost: UsageObservationCost, operand: UsageObservationCost): UsageObservationCost | undefined {
    if (cost.currency !== operand.currency) return undefined;
    return scopedReportedUsageCostKind(cost) === scopedReportedUsageCostKind(operand) ? operand
        : { ...operand, reportedUsd: null, breakdown: undefined };
}

function amountIdentity(cost: UsageObservationCost, field: typeof costFields[number]) {
    return field === 'reportedUsd' ? scopedReportedUsageCostKind(cost) : field;
}

function currencyKey(currency: string): string {
    return `${currency.length}:${currency}`;
}

/** Keep sparse checkpoint and turn operands by denomination and the Protocol's raw-money provenance. */
export function createScopedUsageCheckpointCost() {
    const previous = new Map<string, number>();
    const unsettled = new Map<string, ExactUsageMoney>();

    return (cost: UsageObservationCost, deltas: readonly { cost: UsageObservationCost }[], reset: boolean) => {
        if (reset) {
            previous.clear();
            unsettled.clear();
        }
        for (const delta of deltas) {
            const { cost: deltaCost } = delta;
            const denomination = currencyKey(deltaCost.currency);
            const retain = (key: string, value: ExactUsageMoney) => {
                unsettled.set(key, addUsageMoney(unsettled.get(key) ?? zero, value));
            };
            for (const field of costFields) {
                const amount = deltaCost[field];
                if (amount != null) retain(`${denomination}:${amountIdentity(deltaCost, field)}`, readUsageMoney(deltaCost, field, amount));
            }
            const breakdown = deltaCost.breakdown;
            if (breakdown) for (const [component, amount] of Object.entries(breakdown)) {
                retain(`${denomination}:breakdown:${deltaCost.costSource}:${component}`, readUsageMoney(breakdown, component, amount));
            }
        }

        let newlyMeasured = false;
        const settle = (key: string, next: number): number => {
            const baseline = previous.get(key);
            newlyMeasured ||= baseline === undefined;
            const alreadyCounted = unsettled.get(key);
            previous.set(key, next);
            unsettled.delete(key);
            return Math.max(0, next - (baseline ?? 0) - (alreadyCounted ? usageMoneyToNumber(alreadyCounted) : 0));
        };
        const residual: UsageObservationCost = { reportedUsd: cost.reportedUsd, estimatedUsd: cost.estimatedUsd,
            invoiceUsd: cost.invoiceUsd ?? null, billingContext: cost.billingContext ?? 'unknown',
            costSource: cost.costSource ?? 'none', currency: cost.currency, breakdown: undefined };
        const denomination = currencyKey(cost.currency);
        for (const field of costFields) {
            const amount = cost[field];
            if (amount == null) continue;
            residual[field] = settle(`${denomination}:${amountIdentity(cost, field)}`, amount);
        }
        const breakdown = cost.breakdown;
        if (breakdown) {
            residual.breakdown = Object.fromEntries(Object.entries(breakdown).map(([component, amount]) =>
                [component, settle(`${denomination}:breakdown:${cost.costSource}:${component}`, amount)]));
        }
        if (reset) unsettled.clear();
        return { cost: residual, newlyMeasured };
    };
}
