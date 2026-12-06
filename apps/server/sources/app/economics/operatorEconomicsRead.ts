import { calculateHostedVoiceProviderCost } from '@happier-dev/protocol/voice/hostedVoiceCost';
import { hostedVoiceProviderUsageSchema } from '@happier-dev/protocol/voice/hostedVoice';

import { isServerFeatureEnabledForRequest } from '@/app/features/catalog/serverFeatureGate';
import { db } from '@/storage/db';
import { getDbProviderFromEnv } from '@/storage/prisma';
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

function visibleAccountId(accountId: string | null): string | null {
    return accountId?.startsWith('erased:') ? null : accountId;
}

/** One indexed period query yields only Account/day keys absent from the daily cost source. */
async function coldVoiceDays(start: Date, end: Date): Promise<readonly { accountId: string; dayKey: string }[]> {
    const { sql, identifier: id } = storageSql();
    const provider = getDbProviderFromEnv(process.env, 'postgres');
    const day = provider === 'sqlite'
        ? sql.sql`strftime('%Y-%m-%d', vc.${id('createdAt')} / 1000, 'unixepoch')`
        : provider === 'mysql'
            ? sql.sql`DATE_FORMAT(vc.${id('createdAt')}, '%Y-%m-%d')`
            : sql.sql`to_char(vc.${id('createdAt')}, 'YYYY-MM-DD')`;
    return db.$queryRaw<{ accountId: string; dayKey: string }[]>(sql.sql`
        SELECT DISTINCT vc.${id('accountId')} AS ${id('accountId')}, ${day} AS ${id('dayKey')}
        FROM ${id('VoiceConversation')} vc
        LEFT JOIN ${id('AccountDailyCostRollup')} rollup
          ON rollup.${id('accountId')} = vc.${id('accountId')}
         AND rollup.${id('dayKey')} = ${day}
        WHERE vc.${id('createdAt')} >= ${provider === 'sqlite' ? start.getTime() : start}
          AND vc.${id('createdAt')} < ${provider === 'sqlite' ? end.getTime() : end}
          AND rollup.${id('accountId')} IS NULL`);
}

/** Complete indexed period sources; Voice is read from the source for cold and corrected detail. */
export async function readOperatorEconomicsPeriod(
    env: NodeJS.ProcessEnv, fromDay: string, toDay: string, accountId?: string,
): Promise<OperatorEconomicsPeriod> {
    if (!isServerFeatureEnabledForRequest('plans', env)) return { revenue: [], costs: [], fixedCosts: [] };
    const start = dayBounds(fromDay).start;
    const end = dayBounds(toDay).start;
    if (end <= start) throw new Error('invalid_operator_cost_period');
    const accountWhere = accountId ? { accountId } : {};
    const lastMonth = new Date(end.getTime() - 1).toISOString().slice(0, 7);
    const [revenueGroups, rollupGroups, fixedCosts, rateVersions] = await Promise.all([
        db.billingRevenueEntry.groupBy({ by: ['accountId', 'currency', 'feeEstimated'],
            where: { occurredAt: { gte: start, lt: end }, ...accountWhere },
            _sum: { grossCents: true, feeCents: true, netCents: true } }),
        db.accountDailyCostRollup.groupBy({ by: ['accountId', 'measuredMask'],
            where: { dayKey: { gte: fromDay, lt: toDay }, ...accountWhere },
            _count: { _all: true },
            _sum: { voiceCents: true, analyticsCents: true, growthCents: true,
                alwaysOnCents: true, sandboxCents: true, storageCents: true,
                relayCents: true, resetsEstimatedCents: true, totalCents: true } }),
        accountId ? Promise.resolve([] as FixedCost[]) : db.operatorFixedCostEntry.findMany({
            where: { monthKey: { gte: fromDay.slice(0, 7), lte: lastMonth } },
            select: { monthKey: true, category: true, amountCents: true, currency: true },
        }),
        readOperatorCostRateVersions(),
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
        const visibleId = visibleAccountId(group.accountId);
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
        const coldDays = accountId ? [] : await coldVoiceDays(start, end);
        const voiceDays = new Map<string, { accountId: string; dayKey: string; dollars: number }>();
        const incompleteVoiceAccounts = new Set<string>();
        const batches = accountId ? [null] : Array.from({ length: Math.ceil(coldDays.length / 250) },
            (_, index) => coldDays.slice(index * 250, (index + 1) * 250));
        for (const batch of batches) {
            let cursor: string | undefined;
            for (;;) {
                const conversations = await db.voiceConversation.findMany({
                    where: { ...(batch ? { OR: batch.map(day => {
                        const bounds = dayBounds(day.dayKey);
                        return { accountId: day.accountId, createdAt: { gte: bounds.start, lt: bounds.end } };
                    }) }
                        : { createdAt: { gte: start, lt: end }, ...accountWhere }),
                        ...(cursor ? { id: { gt: cursor } } : {}) },
                    orderBy: { id: 'asc' }, take: 900,
                    select: { id: true, accountId: true, createdAt: true, providerUsage: true },
                });
                if (conversations.length === 0) break;
                cursor = conversations.at(-1)?.id;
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
        }
        const voiceDayRows = [...voiceDays.values()];
        const materialized = new Set<string>();
        const lookupBatchSize = 400; // Two bound values per key stay below SQLite's 999 parameter limit.
        for (let offset = 0; accountId && offset < voiceDayRows.length; offset += lookupBatchSize) {
            const batch = voiceDayRows.slice(offset, offset + lookupBatchSize);
            const rows = await db.accountDailyCostRollup.findMany({
                where: { OR: batch.map(day => ({ accountId: day.accountId, dayKey: day.dayKey })) },
                select: { accountId: true, dayKey: true },
            });
            for (const row of rows) materialized.add(`${row.accountId}\0${row.dayKey}`);
        }
        for (const day of voiceDayRows) {
            if (materialized.has(`${day.accountId}\0${day.dayKey}`)) continue;
            const previous = costs.get(day.accountId) ?? {
                accountId: day.accountId, voiceCents: 0, analyticsCents: 0, growthCents: 0,
                alwaysOnCents: 0, sandboxCents: 0, storageCents: 0, relayCents: 0,
                resetsEstimatedCents: 0, totalCents: 0, measuredMask: 0,
            };
            const voiceCents = Math.round(day.dollars * 100);
            costs.set(day.accountId, { ...previous, voiceCents: previous.voiceCents + voiceCents,
                totalCents: previous.totalCents + voiceCents });
        }
        for (const id of incompleteVoiceAccounts) {
            const cost = costs.get(id);
            if (cost) cost.measuredMask &= ~1;
        }
    }
    const periodDays = (end.getTime() - start.getTime()) / 86_400_000;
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
