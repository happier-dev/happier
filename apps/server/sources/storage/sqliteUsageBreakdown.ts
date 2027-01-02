import { addUsageMoney, usageMoneyFromDecimalText, usageMoneyFromNumber, type ExactUsageMoney } from '@happier-dev/protocol/usage/usageMoney';

export const sqliteUsageBreakdownFunction = 'happier_sum_usage_breakdown';

/** Both bindings support scalar functions. Reduce one JSON group inside SQLite,
 * before it crosses the driver. Facts use admitted numbers, subtotals decimal strings.
 * JSON extraction as REAL or a fixed pico scale would lose small operands. */
export function sumSqliteUsageBreakdown(group: unknown): string | null {
    if (typeof group !== 'string' || group === '[]') return null;
    const totals = new Map<string, ExactUsageMoney>();
    for (const text of JSON.parse(group) as string[]) {
        const parts = JSON.parse(text) as Record<string, number | string> | null;
        if (!parts) continue;
        for (const [key, value] of Object.entries(parts)) {
            const amount = typeof value === 'string' ? usageMoneyFromDecimalText(value) : usageMoneyFromNumber(value);
            const previous = totals.get(key);
            totals.set(key, previous ? addUsageMoney(previous, amount) : amount);
        }
    }
    return totals.size ? JSON.stringify(Object.fromEntries(Array.from(totals, ([key, amount]) =>
        [key, amount.units + 'e-' + amount.scale]))) : null;
}
