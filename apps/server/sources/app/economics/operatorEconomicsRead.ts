import { calculateHostedVoiceProviderCost } from '@happier-dev/protocol/voice/hostedVoiceCost';
import { hostedVoiceProviderUsageSchema } from '@happier-dev/protocol/voice/hostedVoice';

import { isServerFeatureEnabledForRequest } from '@/app/features/catalog/serverFeatureGate';
import { db } from '@/storage/db';

import { dayBounds, readCurrentRateCard } from './operatorCosts';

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
    const [revenueGroups, rollupGroups, fixedCosts, rates] = await Promise.all([
        db.billingRevenueEntry.groupBy({ by: ['accountId', 'currency', 'feeEstimated'],
            where: { occurredAt: { gte: start, lt: end }, ...accountWhere },
            _sum: { grossCents: true, feeCents: true, netCents: true } }),
        db.accountDailyCostRollup.groupBy({ by: ['accountId', 'measuredMask'],
            where: { dayKey: { gte: fromDay, lt: toDay }, ...accountWhere },
            _sum: { voiceCents: true, analyticsCents: true, growthCents: true,
                alwaysOnCents: true, sandboxCents: true, storageCents: true,
                relayCents: true, resetsEstimatedCents: true, totalCents: true } }),
        accountId ? Promise.resolve([] as FixedCost[]) : db.operatorFixedCostEntry.findMany({
            where: { monthKey: { gte: fromDay.slice(0, 7), lte: lastMonth } },
            select: { monthKey: true, category: true, amountCents: true, currency: true },
        }),
        readCurrentRateCard(),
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
    for (const group of rollupGroups) {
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
    if (rates) {
        const voice = new Map<string, number>();
        const incompleteVoiceAccounts = new Set<string>();
        let cursor: string | undefined;
        for (;;) {
            const conversations = await db.voiceConversation.findMany({
                where: { createdAt: { gte: start, lt: end }, ...accountWhere,
                    ...(cursor ? { id: { gt: cursor } } : {}) },
                orderBy: { id: 'asc' }, take: 900,
                select: { id: true, accountId: true, providerUsage: true },
            });
            if (conversations.length === 0) break;
            cursor = conversations.at(-1)?.id;
            for (const conversation of conversations) {
                const usage = hostedVoiceProviderUsageSchema.safeParse(conversation.providerUsage);
                if (!usage.success) {
                    incompleteVoiceAccounts.add(conversation.accountId);
                    continue;
                }
                if (usage.data.llmUsageIncomplete) incompleteVoiceAccounts.add(conversation.accountId);
                voice.set(conversation.accountId, (voice.get(conversation.accountId) ?? 0)
                    + calculateHostedVoiceProviderCost(usage.data, rates.voice));
            }
        }
        for (const [id, dollars] of voice) {
            const previous = costs.get(id);
            const voiceCents = Math.round(dollars * 100);
            costs.set(id, {
                accountId: id,
                voiceCents,
                analyticsCents: previous?.analyticsCents ?? 0,
                growthCents: previous?.growthCents ?? 0,
                alwaysOnCents: previous?.alwaysOnCents ?? 0,
                sandboxCents: previous?.sandboxCents ?? 0,
                storageCents: previous?.storageCents ?? 0,
                relayCents: previous?.relayCents ?? 0,
                resetsEstimatedCents: previous?.resetsEstimatedCents ?? 0,
                totalCents: (previous?.totalCents ?? 0) - (previous?.voiceCents ?? 0) + voiceCents,
                measuredMask: incompleteVoiceAccounts.has(id)
                    ? (previous?.measuredMask ?? 0) & ~1
                    : (previous?.measuredMask ?? 0) | 1,
            });
        }
    }
    return { revenue: [...revenue.values()], costs: [...costs.values()], fixedCosts };
}
