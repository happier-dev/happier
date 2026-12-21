import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { DeploymentEnvironmentHeaderV1 } from '@happier-dev/deployments/contracts/v1';

import { db } from '@/storage/db';
import { inReadSnapshot } from '@/storage/inTx';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { observeSqliteRequests } from '@/testkit/observeSqliteRequests';

async function measureSqliteRequests<T>(run: () => Promise<T>): Promise<{
    result: T;
    requests: Array<{ model?: string; action: string; transactionId?: string }>;
    maxConcurrentTxOps: number;
}> {
    const requests: Array<{ model?: string; action: string; transactionId?: string }> = [];
    const activeByTx = new Map<string, number>();
    let maxConcurrentTxOps = 0;
    const stop = observeSqliteRequests({
        before(req) {
            requests.push({ model: req.model, action: req.action, transactionId: req.transactionId });
            if (req.transactionId) {
                const next = (activeByTx.get(req.transactionId) ?? 0) + 1;
                activeByTx.set(req.transactionId, next);
                if (next > maxConcurrentTxOps) maxConcurrentTxOps = next;
            }
        },
        after(req) {
            if (req.transactionId) {
                activeByTx.set(req.transactionId, Math.max(0, (activeByTx.get(req.transactionId) ?? 1) - 1));
            }
        },
    });
    try {
        const result = await run();
        return { result, requests, maxConcurrentTxOps };
    } finally {
        stop();
    }
}
import { readHostedAnalyticsInclusionInTx } from './hostedAnalyticsAdmission';
import { createHostedAnalyticsService } from './hostedAnalyticsService';

const plansEnv = {
    HAPPIER_HOSTED_ANALYTICS_CLICKHOUSE_URL: 'http://clickhouse.test:8123',
    HAPPIER_PLANS__CONFIG: JSON.stringify({
        v: 1,
        graceDays: 30,
        supporter: null,
        plans: [{
            id: 'pro',
            name: 'Pro',
            limits: {
                sessionRetentionDays: 365,
                subagentRetentionDays: 30,
                toolOutputRetentionDays: null,
                pinnedSessions: 500,
                artifactStorageBytes: 60_000,
                voiceMinutesPerMonth: 60,
                voiceConcurrentSessions: 2,
                hostedAnalyticsEventsPerMonth: 1_000,
            },
            prices: [{ interval: 'month', amountMinor: 1900, currency: 'usd' }],
        }],
        teams: { freeSeats: 0, limitsFromPlanId: 'pro', seatPrices: [] },
    }),
};

describe('W19-2: Insights page hosted analytics owner inclusion batching (SQLite)', () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: 'happier-w19-insights-batch-',
            initAuth: false,
            env: plansEnv,
        });
    }, 600_000);

    afterAll(async () => {
        await harness.close();
    });

    async function seedOwners(accountCount: number, teamCount: number) {
        const items: DeploymentEnvironmentHeaderV1[] = [];
        for (let i = 0; i < accountCount; i += 1) {
            const included = i % 2 === 0;
            const account = await db.account.create({
                data: { encryptionMode: 'plain', plan: included ? 'pro' : null },
                select: { id: true },
            });
            items.push({
                id: `env-acc-${accountCount}-${i}-${randomUUID()}`,
                projectSourceId: `src-acc-${i}`,
                owner: { kind: 'account', accountId: account.id },
                telemetryPlacement: 'hosted',
            } as unknown as DeploymentEnvironmentHeaderV1);
        }
        for (let i = 0; i < teamCount; i += 1) {
            const included = i % 2 === 0;
            const team = await db.team.create({
                data: { name: `Insights Team ${teamCount}-${i}`, paidSeats: included ? 2 : 0 },
                select: { id: true },
            });
            items.push({
                id: `env-team-${teamCount}-${i}-${randomUUID()}`,
                projectSourceId: `src-team-${i}`,
                owner: { kind: 'team', teamId: team.id },
                telemetryPlacement: 'hosted',
            } as unknown as DeploymentEnvironmentHeaderV1);
        }
        return items;
    }

    it('keeps admitInsightsPageInTx SQL O(1) as distinct Account & Team owners grow (2+2 vs 8+8) with exact scalar parity', async () => {
        const service = createHostedAnalyticsService({ ...process.env, ...plansEnv });
        const smallItems = await seedOwners(2, 2);
        const small = await measureSqliteRequests(() =>
            inReadSnapshot((tx) => service.admitInsightsPageInTx(tx, smallItems)),
        );
        expect(small.maxConcurrentTxOps).toBe(1);

        const largeItems = await seedOwners(8, 8);
        const large = await measureSqliteRequests(() =>
            inReadSnapshot((tx) => service.admitInsightsPageInTx(tx, largeItems)),
        );
        expect(large.maxConcurrentTxOps).toBe(1);

        // O(1) SQL across distinct Account + Team owners: delta === 0 when owners quadruple (4 -> 16).
        expect(large.requests.length - small.requests.length).toBeLessThanOrEqual(0);

        // Exact scalar parity on every item in the large page.
        const scalarIncludedIds = new Set<string>();
        await inReadSnapshot(async (tx) => {
            for (const item of largeItems) {
                const res = await readHostedAnalyticsInclusionInTx(tx, item.owner, { ...process.env, ...plansEnv });
                if (res.ok) scalarIncludedIds.add(item.id);
            }
        });
        expect([...large.result.keys()].sort()).toEqual([...scalarIncludedIds].sort());
        expect(scalarIncludedIds.size).toBe(8);
    });
});
