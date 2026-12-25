import { buildUsageCsvDocument } from '@happier-dev/protocol/usage/usageExport';

import { hasCompleteCostMeasurement, measuredStorageCost, measuredVoice, type HomeEconomicsAnalysisV1 } from '@happier-dev/protocol/home/economics';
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

/** Project the same admitted group rows as the console. Record counts and costs once per group. */
export function buildOperatorEconomicsGroupCsv(analysis: Extract<HomeEconomicsAnalysisV1, { view: 'byPlan' | 'cohorts' }>): string {
    type CsvRow = (string | number)[];
    const totals = ['currency', 'grossCents', 'feeCents', 'netCents', 'feeEstimated', 'recordedCostCents', 'costsPartial'];
    const rows: CsvRow[] = [analysis.view === 'cohorts'
        ? ['cohortMonth', 'signupAccounts', 'convertedAccounts', 'churnedAccounts', ...totals]
        : ['planOrAddOn', 'attribution', 'observedAccounts', 'accountsWithPositiveRevenue', ...totals,
            'subscriptionMonth', 'subscriber', 'subscriptionsStarted', 'subscriptionsEnded', 'subscriptionsPaying']];
    const noSubscriptions = analysis.view === 'byPlan' ? ['', '', '', '', ''] : [];
    function append(prefix: CsvRow, repeated: CsvRow, group: typeof analysis.groups[number]) {
        const recordedCosts = [group.recordedCostCents ?? '', String(group.costsPartial)];
        if (group.revenue.length === 0) {
            rows.push([...prefix, '', '', '', '', '', ...recordedCosts, ...noSubscriptions]);
            return;
        }
        for (const [index, revenue] of group.revenue.entries()) {
            rows.push([...(index === 0 ? prefix : repeated), revenue.currency, revenue.grossCents, revenue.feeCents,
                revenue.netCents, String(revenue.feeEstimated), ...(index === 0 ? recordedCosts : ['', '']), ...noSubscriptions]);
        }
    }
    if (analysis.view === 'cohorts') {
        for (const group of analysis.groups) {
            const key = group.key ?? '';
            append([key, group.signupAccounts ?? '', group.convertedAccounts ?? '', group.churnedAccounts ?? 'unavailable'],
                [key, '', '', ''], group);
        }
    } else {
        for (const group of analysis.groups) {
            const identity = [group.key ?? '', group.attribution ?? ''];
            append([...identity, group.observedAccounts, group.accountsWithPositiveRevenue], [...identity, '', ''], group);
        }
        // Months before the first record have no row, so nobody reads them as zero.
        for (const { month, plans } of analysis.subscriptions?.months ?? []) {
            for (const { planId, subject, started, ended, paying } of plans) {
                rows.push([planId, '', '', '', '', '', '', '', '', '', '', month, subject, started, ended, paying]);
            }
        }
    }
    return buildUsageCsvDocument(rows);
}
