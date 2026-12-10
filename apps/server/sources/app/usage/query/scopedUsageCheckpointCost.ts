import type { UsageObservationCost } from '@happier-dev/protocol/usage/usageAnalyticsContracts';
import { vendorApiEquivalentUsageCostSource } from '@happier-dev/protocol/usage/usageCostFacts';
import { addUsageMoney, readUsageMoney, subtractUsageMoney, usageMoneyFromNumber, usageMoneyToNumber, withUsageMoney,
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
    const previous = new Map<string, ExactUsageMoney>();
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
        const settle = (key: string, next: ExactUsageMoney): ExactUsageMoney => {
            const baseline = previous.get(key);
            newlyMeasured ||= baseline === undefined;
            const alreadyCounted = addUsageMoney(baseline ?? zero, unsettled.get(key) ?? zero);
            previous.set(key, next);
            unsettled.delete(key);
            const remaining = subtractUsageMoney(next, alreadyCounted);
            return remaining.units < 0n ? zero : remaining;
        };
        const residual: UsageObservationCost = { reportedUsd: cost.reportedUsd, estimatedUsd: cost.estimatedUsd,
            invoiceUsd: cost.invoiceUsd ?? null, billingContext: cost.billingContext ?? 'unknown',
            costSource: cost.costSource ?? 'none', currency: cost.currency, breakdown: undefined };
        const exact: Partial<Record<typeof costFields[number], ExactUsageMoney>> = {};
        const denomination = currencyKey(cost.currency);
        for (const field of costFields) {
            const amount = cost[field];
            if (amount == null) continue;
            const remaining = settle(`${denomination}:${amountIdentity(cost, field)}`, readUsageMoney(cost, field, amount));
            exact[field] = remaining;
            residual[field] = usageMoneyToNumber(remaining);
        }
        const breakdown = cost.breakdown;
        if (breakdown) {
            const exactBreakdown = Object.fromEntries(Object.entries(breakdown).map(([component, amount]) => [component,
                settle(`${denomination}:breakdown:${cost.costSource}:${component}`, readUsageMoney(breakdown, component, amount)),
            ]));
            residual.breakdown = withUsageMoney(Object.fromEntries(Object.entries(exactBreakdown).map(([component, remaining]) =>
                [component, usageMoneyToNumber(remaining)])), exactBreakdown);
        }
        if (reset) unsettled.clear();
        return { cost: withUsageMoney(residual, exact), newlyMeasured };
    };
}
