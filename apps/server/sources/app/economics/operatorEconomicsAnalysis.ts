import {
    type HomeEconomicsAnalysisInputV1,
    type HomeEconomicsAnalysisV1,
} from '@happier-dev/protocol/home/economics';

import { ACCOUNT_DISPLAY_PROFILE_SELECT, projectAccountDisplayProfileV1 } from '@/app/account/profile/accountDisplayProfile';
import { inReadSnapshot, type Tx } from '@/storage/inTx';
import { portableQueryChunks } from '@/storage/portableQueryChunks';

import { projectOperatorEconomicsSubjects, readOperatorEconomicsOverview, readOperatorEconomicsPeriodInTx, type OperatorEconomicsPeriod } from './operatorEconomicsRead';

type Revenue = Omit<OperatorEconomicsPeriod['revenue'][number], 'accountId'>;
type Subjects = ReturnType<typeof projectOperatorEconomicsSubjects>;
type RankedAccount = Extract<HomeEconomicsAnalysisV1, { view: 'accounts' }>['accounts'][number];

function compareCostsToRevenue(subjects: Subjects, rankedAccounts?: RankedAccount[]) {
    let accountsAboveRevenue = 0;
    let payingAccountsAboveRevenue = 0;
    let incomparableAccounts = 0;
    let accountsWithPartialCosts = 0;
    let feesEstimated = false;
    for (const subject of subjects.values()) {
        const { accountId, cost, revenue } = subject;
        feesEstimated ||= revenue.some(row => row.feeEstimated);
        if (!accountId) continue;
        if (subject.costsPartial) accountsWithPartialCosts += 1;
        if (!cost || revenue.some(row => row.currency !== 'usd')) {
            incomparableAccounts += 1;
            continue;
        }
        const netRevenue = revenue[0];
        const netRevenueCents = netRevenue?.netCents ?? 0;
        const lossCents = cost.totalCents - netRevenueCents;
        if (lossCents > 0) {
            accountsAboveRevenue += 1;
            if (subject.paying) payingAccountsAboveRevenue += 1;
        }
        rankedAccounts?.push({ accountId, paying: subject.paying, costCents: cost.totalCents, netRevenueCents, lossCents,
            feeEstimated: netRevenue?.feeEstimated ?? false, measuredMask: cost.measuredMask });
    }
    return { accountsAboveRevenue, payingAccountsAboveRevenue, incomparableAccounts, accountsWithPartialCosts, feesEstimated };
}

async function groupByAccountFact(
    tx: Tx, subjects: Subjects, view: 'byPlan' | 'cohorts',
) {
    const accountIds = [...subjects.keys()].filter((id): id is string => id !== null);
    const groupKeys = new Map<string, string | null>();
    for (const ids of portableQueryChunks({ values: accountIds, bindingsPerValue: 1, fixedBindings: 0 })) {
        // oxlint-disable-next-line perf-wall/no-prisma-await-in-loop -- One set read per provider bind-limit chunk.
        const rows = await tx.account.findMany({ where: { id: { in: [...ids] } },
            select: { id: true, plan: true, createdAt: true } });
        for (const row of rows) {
            groupKeys.set(row.id, view === 'byPlan' ? row.plan : row.createdAt.toISOString().slice(0, 7));
        }
    }
    const groups = new Map<string | null, {
        key: string | null; observedAccounts: number; accountsWithPositiveRevenue: number;
        revenue: Map<string, Revenue>; recordedCostCents: number | null; costsPartial: boolean;
    }>();
    for (const subject of subjects.values()) {
        const key = subject.accountId ? groupKeys.get(subject.accountId) ?? null : null;
        const group = groups.get(key) ?? { key, observedAccounts: 0, accountsWithPositiveRevenue: 0,
            revenue: new Map<string, Revenue>(), recordedCostCents: null, costsPartial: false };
        if (subject.accountId) group.observedAccounts += 1;
        if (subject.paying) group.accountsWithPositiveRevenue += 1;
        if (subject.cost) group.recordedCostCents = (group.recordedCostCents ?? 0) + subject.cost.totalCents;
        group.costsPartial ||= subject.costsPartial;
        for (const revenue of subject.revenue) {
            const previous = group.revenue.get(revenue.currency);
            group.revenue.set(revenue.currency, previous ? {
                currency: revenue.currency,
                grossCents: previous.grossCents + revenue.grossCents,
                feeCents: previous.feeCents + revenue.feeCents,
                netCents: previous.netCents + revenue.netCents,
                feeEstimated: previous.feeEstimated || revenue.feeEstimated,
            } : revenue);
        }
        groups.set(key, group);
    }
    return [...groups.values()]
        .sort((a, b) => (a.key ?? '').localeCompare(b.key ?? ''))
        .map(group => ({ ...group, revenue: [...group.revenue.values()].sort((a, b) => a.currency.localeCompare(b.currency)) }));
}

/** Projects the admitted tab from the same corrected period facts as Account detail and CSV.
 * Account rankings include their display profiles from the same read snapshot.
 */
export async function readOperatorEconomicsAnalysis(input: HomeEconomicsAnalysisInputV1): Promise<HomeEconomicsAnalysisV1> {
    const { fromDay, toDay, view } = input;
    if (view === 'overview') {
        const { accountsWithPositiveRevenue } = await readOperatorEconomicsOverview(fromDay, toDay);
        return { view, accountsWithPositiveRevenue };
    }
    return await inReadSnapshot(async tx => {
        const period = await readOperatorEconomicsPeriodInTx(tx, fromDay, toDay, undefined);
        const subjects = projectOperatorEconomicsSubjects(period);
        switch (view) {
            case 'byPlan':
            case 'cohorts':
                return { view, groups: await groupByAccountFact(tx, subjects, view) };
            case 'accounts': {
                const accounts: RankedAccount[] = [];
                const { incomparableAccounts } = compareCostsToRevenue(subjects, accounts);
                accounts.sort((a, b) => b.lossCents - a.lossCents || a.accountId.localeCompare(b.accountId));
                const orderedIds = accounts.map(account => account.accountId);
                const profiles = new Map<string, NonNullable<RankedAccount['profile']>>();
                for (const ids of portableQueryChunks({ values: orderedIds, bindingsPerValue: 1, fixedBindings: 0 })) {
                    // oxlint-disable-next-line perf-wall/no-prisma-await-in-loop -- One set read per provider bind-limit chunk.
                    const rows = await tx.account.findMany({
                        where: { id: { in: [...ids] } },
                        select: ACCOUNT_DISPLAY_PROFILE_SELECT,
                    });
                    for (const row of rows) profiles.set(row.id, projectAccountDisplayProfileV1(row));
                }
                return {
                    view,
                    accounts: accounts.map(account => {
                        const profile = profiles.get(account.accountId);
                        return profile ? { ...account, profile } : account;
                    }),
                    incomparableAccounts,
                };
            }
            case 'alerts':
                return { view, ...compareCostsToRevenue(subjects) };
        }
    });
}
