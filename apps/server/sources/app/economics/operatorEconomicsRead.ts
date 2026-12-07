import { calculateHostedVoiceProviderCost } from '@happier-dev/protocol/voice/hostedVoiceCost';
import { hostedVoiceProviderUsageSchema } from '@happier-dev/protocol/voice/hostedVoice';
import type { HomeEconomicsOverviewV1 } from '@happier-dev/protocol/home/economics';

import { isServerFeatureEnabledForRequest } from '@/app/features/catalog/serverFeatureGate';
import { inReadSnapshot, type Tx } from '@/storage/inTx';
import { storageSql } from '@/storage/storageSql';

import { dayBounds, rateCardEffectiveAt, readOperatorCostRateVersions } from './operatorCosts';

type RevenueTotal = { accountId: string | null; currency: string; grossCents: number;
    feeCents: number; netCents: number; feeEstimated: boolean };
type CostTotal = { accountId: string | null; voiceCents: number; analyticsCents: number;
    growthCents: number; alwaysOnCents: number; sandboxCents: number; storageCents: number;
    relayCents: number; resetsEstimatedCents: number; totalCents: number; measuredMask: number };
type FixedCost = { monthKey: string; category: string; amountCents: number; currency: string };

export type OperatorEconomicsPeriod = Readonly<{
    revenue: readonly RevenueTotal[];
    costs: readonly CostTotal[];
    fixedCosts: readonly FixedCost[];
}>;

const revenueAmounts = { grossCents: true, feeCents: true, netCents: true } as const;
const costAmounts = { voiceCents: true, analyticsCents: true, growthCents: true,
    alwaysOnCents: true, sandboxCents: true, storageCents: true,
    relayCents: true, resetsEstimatedCents: true, totalCents: true } as const;

function visibleAccountId(accountId: string | null): string | null {
    return accountId?.startsWith('erased:') ? null : accountId;
}

/** Complete indexed period projection for an Account, ranking or export. */
export async function readOperatorEconomicsPeriod(
    env: NodeJS.ProcessEnv, fromDay: string, toDay: string, accountId?: string,
): Promise<OperatorEconomicsPeriod> {
    return await readPeriod(env, fromDay, toDay, accountId);
}

/** Aggregate at the source without transporting per-Account rows to Overview. */
export async function readOperatorEconomicsOverview(
    env: NodeJS.ProcessEnv, fromDay: string, toDay: string,
): Promise<HomeEconomicsOverviewV1> {
    const period = await readPeriod(env, fromDay, toDay, null);
    const [{ accountId: _accountId, ...cost } = { accountId: null }] = period.costs;
    return {
        revenue: period.revenue.map(({ accountId: _accountId, ...totals }) => totals),
        costs: 'totalCents' in cost ? cost : null,
        fixedCosts: [...period.fixedCosts],
    };
}

async function readPeriod(
    env: NodeJS.ProcessEnv, fromDay: string, toDay: string, accountId: string | null | undefined,
): Promise<OperatorEconomicsPeriod> {
    if (!isServerFeatureEnabledForRequest('plans', env)) return { revenue: [], costs: [], fixedCosts: [] };
    // Match Voice corrections to the same rollups used for the period base sums.
    return await inReadSnapshot(tx => readPeriodInTx(tx, fromDay, toDay, accountId));
}

async function readPeriodInTx(
    tx: Tx, fromDay: string, toDay: string, accountId: string | null | undefined,
): Promise<OperatorEconomicsPeriod> {
    const start = dayBounds(fromDay).start;
    const end = dayBounds(toDay).start;
    if (end <= start) throw new Error('invalid_operator_cost_period');
    const accountWhere = accountId ? { accountId } : {};
    const overview = accountId === null;
    const lastMonth = new Date(end.getTime() - 1).toISOString().slice(0, 7);
    const revenueWhere = { occurredAt: { gte: start, lt: end }, ...accountWhere };
    const costWhere = { dayKey: { gte: fromDay, lt: toDay }, ...accountWhere };
    const [revenueGroups, rollupGroups, fixedCosts, rateVersions] = await Promise.all([
        overview ? tx.billingRevenueEntry.groupBy({ by: ['currency', 'feeEstimated'], where: revenueWhere, _sum: revenueAmounts })
            .then(groups => groups.map(group => ({ ...group, accountId: null })))
            : tx.billingRevenueEntry.groupBy({ by: ['accountId', 'currency', 'feeEstimated'], where: revenueWhere, _sum: revenueAmounts }),
        overview ? tx.accountDailyCostRollup.groupBy({ by: ['measuredMask'], where: costWhere, _sum: costAmounts })
            .then(groups => groups.map(group => ({ ...group, accountId: '', _count: { _all: 0 } })))
            : tx.accountDailyCostRollup.groupBy({ by: ['accountId', 'measuredMask'], where: costWhere, _count: { _all: true }, _sum: costAmounts }),
        accountId ? Promise.resolve([] as FixedCost[]) : tx.operatorFixedCostEntry.findMany({
            where: { monthKey: { gte: fromDay.slice(0, 7), lte: lastMonth } },
            select: { monthKey: true, category: true, amountCents: true, currency: true },
        }),
        readOperatorCostRateVersions(tx),
    ]);
    const revenue = new Map<string, RevenueTotal>();
    for (const group of revenueGroups) {
        const key = `${visibleAccountId(group.accountId) ?? ''}\0${group.currency}`;
        const previous = revenue.get(key);
        revenue.set(key, {
            accountId: visibleAccountId(group.accountId), currency: group.currency,
            grossCents: (previous?.grossCents ?? 0) + (group._sum.grossCents ?? 0),
            feeCents: (previous?.feeCents ?? 0) + (group._sum.feeCents ?? 0),
            netCents: (previous?.netCents ?? 0) + (group._sum.netCents ?? 0),
            feeEstimated: (previous?.feeEstimated ?? false) || group.feeEstimated,
        });
    }
    const costs = new Map<string, CostTotal>();
    const snapshotDaysByAccount = new Map<string, number>();
    for (const group of rollupGroups) {
        snapshotDaysByAccount.set(group.accountId,
            (snapshotDaysByAccount.get(group.accountId) ?? 0) + group._count._all);
        const visibleId = overview ? null : visibleAccountId(group.accountId);
        const key = visibleId ?? '';
        const previous = costs.get(key);
        costs.set(key, {
            accountId: visibleId,
            voiceCents: (previous?.voiceCents ?? 0) + (group._sum.voiceCents ?? 0),
            analyticsCents: (previous?.analyticsCents ?? 0) + (group._sum.analyticsCents ?? 0),
            growthCents: (previous?.growthCents ?? 0) + (group._sum.growthCents ?? 0),
            alwaysOnCents: (previous?.alwaysOnCents ?? 0) + (group._sum.alwaysOnCents ?? 0),
            sandboxCents: (previous?.sandboxCents ?? 0) + (group._sum.sandboxCents ?? 0),
            storageCents: (previous?.storageCents ?? 0) + (group._sum.storageCents ?? 0),
            relayCents: (previous?.relayCents ?? 0) + (group._sum.relayCents ?? 0),
            resetsEstimatedCents: (previous?.resetsEstimatedCents ?? 0) + (group._sum.resetsEstimatedCents ?? 0),
            totalCents: (previous?.totalCents ?? 0) + (group._sum.totalCents ?? 0),
            measuredMask: previous ? previous.measuredMask & group.measuredMask : group.measuredMask,
        });
    }
    if (rateVersions.length > 0) {
        const voiceDays = new Map<string, { accountId: string; dayKey: string; dollars: number }>();
        const incompleteVoiceAccounts = new Set<string>();
        let cursor: { id: string; createdAt: Date } | undefined;
        for (;;) {
            const conversations = await tx.voiceConversation.findMany({
                where: { createdAt: { gte: start, lt: end }, ...accountWhere,
                    ...(cursor ? { OR: [
                        { createdAt: { gt: cursor.createdAt } },
                        { createdAt: cursor.createdAt, id: { gt: cursor.id } },
                    ] } : {}) },
                orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], take: 900,
                select: { id: true, accountId: true, createdAt: true, providerUsage: true },
            });
            if (conversations.length === 0) break;
            cursor = conversations.at(-1);
            for (const conversation of conversations) {
                const dayKey = conversation.createdAt.toISOString().slice(0, 10);
                const key = `${conversation.accountId}\0${dayKey}`;
                const usage = hostedVoiceProviderUsageSchema.safeParse(conversation.providerUsage);
                if (!usage.success) {
                    incompleteVoiceAccounts.add(conversation.accountId);
                    continue;
                }
                if (usage.data.llmUsageIncomplete) incompleteVoiceAccounts.add(conversation.accountId);
                const rates = rateCardEffectiveAt(rateVersions, conversation.createdAt)!;
                const previous = voiceDays.get(key);
                voiceDays.set(key, { accountId: conversation.accountId, dayKey,
                    dollars: (previous?.dollars ?? 0) + calculateHostedVoiceProviderCost(usage.data, rates.voice) });
            }
        }
        const voiceDayRows = [...voiceDays.values()];
        const materializedVoice = new Map<string, number>();
        const lookupBatchSize = 400; // Two bound values per key stay below SQLite's 999 parameter limit.
        for (let offset = 0; offset < voiceDayRows.length; offset += lookupBatchSize) {
            const batch = voiceDayRows.slice(offset, offset + lookupBatchSize);
            const rows = await tx.accountDailyCostRollup.findMany({
                where: { OR: batch.map(day => ({ accountId: day.accountId, dayKey: day.dayKey })) },
                select: { accountId: true, dayKey: true, voiceCents: true },
            });
            for (const row of rows) materializedVoice.set(`${row.accountId}\0${row.dayKey}`, row.voiceCents);
        }
        for (const day of voiceDayRows) {
            const key = overview ? '' : day.accountId;
            const previous = costs.get(key) ?? {
                accountId: overview ? null : day.accountId, voiceCents: 0, analyticsCents: 0, growthCents: 0,
                alwaysOnCents: 0, sandboxCents: 0, storageCents: 0, relayCents: 0,
                resetsEstimatedCents: 0, totalCents: 0, measuredMask: 0,
            };
            // Replace the known daily subtotal so late settlements appear without double-counting or writing.
            const snapshotVoice = materializedVoice.get(`${day.accountId}\0${day.dayKey}`);
            const voiceCents = Math.round(day.dollars * 100) - (snapshotVoice ?? 0);
            costs.set(key, { ...previous, voiceCents: previous.voiceCents + voiceCents,
                totalCents: previous.totalCents + voiceCents, measuredMask: snapshotVoice === undefined ? 0 : previous.measuredMask });
        }
        for (const id of incompleteVoiceAccounts) {
            const cost = costs.get(overview ? '' : id);
            if (cost) cost.measuredMask &= ~1;
        }
    }
    const periodDays = (end.getTime() - start.getTime()) / 86_400_000;
    if (overview) {
        const cost = costs.get('');
        if (cost?.measuredMask && await hasMissingSnapshotDay(tx, fromDay, toDay, periodDays)) cost.measuredMask = 0;
        return { revenue: [...revenue.values()], costs: [...costs.values()], fixedCosts };
    }
    for (const [rawId, days] of snapshotDaysByAccount) {
        if (days < periodDays) {
            const cost = costs.get(visibleAccountId(rawId) ?? '');
            if (cost) cost.measuredMask = 0;
        }
    }
    for (const [id, cost] of costs) {
        if (id && !snapshotDaysByAccount.has(id)) cost.measuredMask = 0;
    }
    return { revenue: [...revenue.values()], costs: [...costs.values()], fixedCosts };
}

/** The database answers whether any Account's daily snapshots are incomplete. */
async function hasMissingSnapshotDay(tx: Tx, fromDay: string, toDay: string, periodDays: number): Promise<boolean> {
    const { sql, identifier: id } = storageSql();
    const rows = await tx.$queryRaw<{ incomplete: number }[]>(sql.sql`
        SELECT 1 AS ${id('incomplete')}
        FROM ${id('AccountDailyCostRollup')}
        WHERE ${id('dayKey')} >= ${fromDay} AND ${id('dayKey')} < ${toDay}
        GROUP BY ${id('accountId')}
        HAVING COUNT(*) < ${periodDays}
        LIMIT 1`);
    return rows.length > 0;
}
