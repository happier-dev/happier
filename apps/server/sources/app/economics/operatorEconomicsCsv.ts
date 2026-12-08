import { buildUsageCsvDocument } from '@happier-dev/protocol/usage/usageExport';

import type { OperatorEconomicsPeriod } from './operatorEconomicsRead';

/** Record each service cost once, on its USD row, even when revenue spans several currencies. */
export function buildOperatorEconomicsCsv(period: OperatorEconomicsPeriod): string {
    const rows: (string | number)[][] = [[
        'accountId', 'currency', 'grossCents', 'feeCents', 'netCents', 'feeEstimated', 'voiceCents',
        'analyticsCents', 'growthCents', 'alwaysOnCents', 'sandboxCents', 'storageCents', 'relayCents',
        'resetsEstimatedCents', 'totalCostCents', 'measuredMask', 'fixedCostMonth', 'fixedCostCategory', 'fixedCostCents',
    ]];
    const costs = new Map(period.costs.map(row => [row.accountId, row]));
    function append(accountId: string | null, currency: string, revenue?: OperatorEconomicsPeriod['revenue'][number]) {
        const cost = currency.toLowerCase() === 'usd' ? costs.get(accountId) : undefined;
        if (cost) costs.delete(accountId);
        rows.push([
            accountId ?? '', currency, revenue?.grossCents ?? '', revenue?.feeCents ?? '', revenue?.netCents ?? '',
            revenue ? String(revenue.feeEstimated) : '', cost?.voiceCents ?? '', cost?.analyticsCents ?? '',
            cost?.growthCents ?? '', cost?.alwaysOnCents ?? '', cost?.sandboxCents ?? '', cost?.storageCents ?? '',
            cost?.relayCents ?? '', cost?.resetsEstimatedCents ?? '', cost?.totalCents ?? '', cost?.measuredMask ?? '',
            '', '', '',
        ]);
    }
    for (const row of period.revenue) append(row.accountId, row.currency, row);
    for (const id of costs.keys()) append(id, 'usd');
    for (const row of period.fixedCosts) {
        rows.push(['', row.currency, '', '', '', '', '', '', '', '', '', '', '', '', '', '',
            row.monthKey, row.category, row.amountCents]);
    }
    return buildUsageCsvDocument(rows);
}
