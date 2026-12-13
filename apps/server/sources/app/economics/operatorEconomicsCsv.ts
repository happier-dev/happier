import { buildUsageCsvDocument } from '@happier-dev/protocol/usage/usageExport';

import { hasCompleteCostMeasurement, measuredStorageCost, measuredVoice } from '@happier-dev/protocol/home/economics';
import type { OperatorEconomicsPeriod } from './operatorEconomicsRead';

/** Record each service cost once, on its USD row, even when revenue spans several currencies. */
export function buildOperatorEconomicsCsv(period: OperatorEconomicsPeriod): string {
    const rows: (string | number)[][] = [[
        'accountId', 'currency', 'grossCents', 'feeCents', 'netCents', 'feeEstimated', 'voiceCents',
        'analyticsCents', 'growthCents', 'alwaysOnCents', 'sandboxCents', 'storageCents', 'relayCents',
        'resetsEstimatedCents', 'totalCostCents', 'measuredMask', 'fixedCostMonth', 'fixedCostCategory', 'fixedCostCents',
    ]];
    function costCell(amount: number | undefined, measured = false): number | '' {
        return amount !== undefined && (measured || amount !== 0) ? amount : '';
    }

    const costs = new Map(period.costs.map(row => [row.accountId, row]));
    function append(accountId: string | null, currency: string, revenue?: OperatorEconomicsPeriod['revenue'][number]) {
        const cost = currency.toLowerCase() === 'usd' ? costs.get(accountId) : undefined;
        if (cost) costs.delete(accountId);
        const mask = cost?.measuredMask ?? 0;
        const storageMeasured = Boolean(mask & measuredStorageCost);
        rows.push([
            accountId ?? '', currency, revenue?.grossCents ?? '', revenue?.feeCents ?? '', revenue?.netCents ?? '',
            revenue ? String(revenue.feeEstimated) : '', costCell(cost?.voiceCents, Boolean(mask & measuredVoice)),
            costCell(cost?.analyticsCents), costCell(cost?.growthCents), costCell(cost?.alwaysOnCents),
            costCell(cost?.sandboxCents), costCell(cost?.storageCents, storageMeasured),
            costCell(cost?.relayCents), costCell(cost?.resetsEstimatedCents), costCell(cost?.totalCents, hasCompleteCostMeasurement(mask)),
            cost?.measuredMask ?? '',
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
