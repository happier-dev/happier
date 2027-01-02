import { randomUUID } from 'node:crypto';
import { expect } from 'vitest';
import { UsageAnalyticsQueryRequestSchema } from '@happier-dev/protocol/usage/usageAnalyticsContracts';
import { aggregateUsageCosts } from '@happier-dev/protocol/usage/usageAggregation';
import { readUsageMoney } from '@happier-dev/protocol/usage/usageMoney';
import { db } from '@/storage/db';
import { inReadSnapshot } from '@/storage/inTx';
import { countedTimeDemand, prepareCountedUsageSelection, readCountedUsage, readCountedUsageSessions } from '../counted/readCountedUsage';

export async function assertCountedBreakdownSums() {
    const { id: accountId } = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
    const conversationId = randomUUID();
    try {
        await db.usageCountedConversation.create({ data: {
            id: conversationId, accountId, generation: 'r1', subject: '[]', written: 1, counted: 1, firstCount: false,
        } });
        const source = (currency: string) => db.usageCountedSource.create({ data: {
            accountId, identity: currency, path: 'runtime', execution: 'outside', currency,
            publicEligible: false, amountMask: (1 << 14) | (1 << 15), costSource: 'provider_reported',
        } });
        const usd = await source('USD');
        const eur = await source('EUR');
        const startMs = Date.UTC(2026, 8, 1);
        const endMs = startMs + 7_200_000;
        const parts: (Record<string, number> | undefined)[] = [
            ...Array.from({ length: 60 }, (_, i) => ({ cacheSavingsUsd: (i + 1) / 100 })),
            { cacheSavingsUsd: 1e-18, zero: 0, 'a.b': 0.1 }, { 'a.b': 0.1 }, { 'a.b': 0.1 }, undefined,
        ];
        const make = (i: number, at: number, sourceId: number, costBreakdown?: Record<string, number>) => ({
            accountId, conversationId, sourceId, contributionId: 'item-' + i, sessionId: 's', turnId: 't',
            observedAt: new Date(at), createdAt: new Date(at), lastAt: new Date(at), events: 3, contributions: 2,
            reportedPicoUsd: 100000000000n, estimatedPicoUsd: 5n, ...(costBreakdown && { costBreakdown }),
        });
        await db.usageCounted.createMany({ data: [
            ...parts.map((part, i) => make(i, startMs + (i % 2) * 3_600_000, usd.id, part)),
            make(100, startMs, eur.id), make(101, endMs, usd.id, { excluded: 1 }), make(102, startMs - 1, usd.id, { excluded: 1 }),
        ] });
        const request = UsageAnalyticsQueryRequestSchema.parse({ dateRange: { startMs, endMs }, includeActivity: true });
        const { summary, sessions, work } = await inReadSnapshot(async tx => {
            const selection = await prepareCountedUsageSelection(tx, accountId, request);
            const summary = await readCountedUsage(tx, selection, { time: countedTimeDemand(request),
                description: true, hasSession: false, work: false, modelChanges: false });
            return { summary, sessions: await readCountedUsageSessions(tx, selection, false),
                work: await readCountedUsageSessions(tx, selection, true) };
        });
        for (const lines of [summary.descriptions, sessions, work]) {
            const dollars = lines.filter(row => row.contribution.cost.currency === 'USD');
            const total = aggregateUsageCosts(dollars.map(row => row.contribution.cost));
            expect(total).toMatchObject({ reportedUsd: 6.4, estimatedUsd: 3.2e-10 });
            expect(Object.keys(total.breakdown!).sort()).toEqual(['a.b', 'cacheSavingsUsd', 'zero']);
            expect(total.breakdown).toMatchObject({ 'a.b': 0.3, zero: 0 });
            expect(readUsageMoney(total.breakdown!, 'cacheSavingsUsd', total.breakdown!.cacheSavingsUsd!))
                .toEqual({ units: 18300000000000000001n, scale: 18 });
            expect(lines.find(row => row.contribution.cost.currency === 'EUR')!.contribution.cost.breakdown).toBeUndefined();
            expect(dollars.map(row => row.count)).toEqual([parts.length]);
        }
        const chart = summary.chart.filter(row => row.cost.currency === 'USD');
        expect(chart).toHaveLength(2);
        expect(aggregateUsageCosts(chart.map(row => row.cost)).breakdown).toEqual(
            summary.descriptions.find(row => row.contribution.cost.currency === 'USD')!.contribution.cost.breakdown);
    } finally {
        await db.usageCounted.deleteMany({ where: { accountId } });
        await db.usageCountedConversation.deleteMany({ where: { accountId } });
        await db.account.delete({ where: { id: accountId } });
    }
}
