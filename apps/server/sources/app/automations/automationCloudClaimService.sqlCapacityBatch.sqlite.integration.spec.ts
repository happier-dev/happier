import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { deriveAutomationOccurrenceKeyV1 } from '@happier-dev/protocol/automations/automationOccurrenceV1';

import { db } from '@/storage/db';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { observeSqliteRequests } from '@/testkit/observeSqliteRequests';

import { claimNextCloudAutomationRun } from './automationCloudClaimService';

type ObservedQuery = Readonly<{
    model?: string;
    action: string;
    args: unknown;
    transactionId?: string;
}>;

function readRecordField(value: unknown, key: string): unknown {
    if (typeof value !== 'object' || value === null || !(key in value)) return undefined;
    return (value as Record<string, unknown>)[key];
}

function isHostedSqlCapacityAggregateSql(sql: string): boolean {
    return /JOIN\s+["`]DataView["`]/i.test(sql) && /["`]sourceKind["`]\s*=\s*'database_query'/i.test(sql);
}

describe('W6-2 — Cloud claim hosted SQL capacity batch prefetch & sweep-local saturation skip (SQLite integration)', () => {
    let harness: LightSqliteHarness | undefined;
    let observedSql: string[] = [];

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: 'happier-w6-cloud-claim-sql-cap-',
            initAuth: false,
            initEncrypt: false,
            initFiles: false,
            env: {
                HAPPIER_FEATURE_AUTOMATIONS__ENABLED: '1',
            },
            onSqliteStatementAttempt: (sql) => {
                observedSql.push(sql);
            },
        });
    }, 600_000);

    afterEach(async () => {
        harness?.resetEnv({ HAPPIER_FEATURE_AUTOMATIONS__ENABLED: '1' });
        await harness?.resetDbTables([
            () => db.automationRunEvent.deleteMany(),
            () => db.automationRun.deleteMany(),
            () => db.automationTrigger.deleteMany(),
            () => db.automation.deleteMany(),
            () => db.dataView.deleteMany(),
            () => db.account.deleteMany(),
        ]);
    });

    afterAll(async () => {
        await harness?.close();
    });

    async function observeClaim<T>(run: () => Promise<T>) {
        observedSql = [];
        const queries: ObservedQuery[] = [];
        const stop = observeSqliteRequests({
            before: ({ model, action, args, transactionId }) => {
                queries.push({ model, action, args, transactionId });
            },
        });
        try {
            const result = await run();
            return { result, queries, sqlStatements: [...observedSql] };
        } finally {
            stop();
        }
    }

    async function createPlainAccount() {
        return db.account.create({
            data: { publicKey: randomUUID(), encryptionMode: 'plain' },
            select: { id: true },
        });
    }

    async function seedDataViewRun(params: Readonly<{
        accountId: string;
        sourceKind: 'database_query' | 'analytics_view';
        dueAt: Date;
        state?: 'queued' | 'running';
        leaseExpiresAt?: Date | null;
        claimedByWorkerId?: string | null;
        invalidatedAt?: Date | null;
    }>) {
        const view = await db.dataView.create({
            data: {
                accountId: params.accountId,
                viewArtifactId: randomUUID(),
                sourceKind: params.sourceKind,
                sourceRef: { kind: params.sourceKind, id: randomUUID(), payload: 'x'.repeat(2048) },
                revision: 1,
                hostedSourceCiphertext: Buffer.from('s'.repeat(2048)),
                rowLimit: 1000,
                outputBytesLimit: 65536,
                invalidatedAt: params.invalidatedAt ?? null,
            },
            select: { id: true },
        });
        const automation = await db.automation.create({
            data: {
                accountId: params.accountId,
                name: `Hosted ${params.sourceKind}`,
                templateCiphertext: 'opaque',
                templateVersion: 1,
                cloudJobKind: 'data_view_run',
                cloudDataViewId: view.id,
                cloudDataViewRevision: 1,
                triggers: {
                    create: {
                        kind: 'schedule',
                        enabled: true,
                        scheduleKind: 'once',
                        scheduledAt: params.dueAt,
                        nextRunAt: params.dueAt,
                    },
                },
            },
            include: { triggers: true },
        });
        const trigger = automation.triggers[0]!;
        return db.automationRun.create({
            data: {
                accountId: params.accountId,
                automationId: automation.id,
                cloudJobKind: 'data_view_run',
                cloudDataViewId: view.id,
                cloudDataViewRevision: 1,
                triggerId: trigger.id,
                causeKind: 'trigger',
                causeTriggerKind: 'schedule',
                causeTriggerRevision: trigger.revision,
                causeOccurredAt: params.dueAt,
                causeScheduledFor: params.dueAt,
                occurrenceKey: deriveAutomationOccurrenceKeyV1({
                    triggerId: trigger.id,
                    evidence: { v: 1, kind: 'schedule', scheduledFor: params.dueAt.getTime() },
                }),
                scheduledAt: params.dueAt,
                dueAt: params.dueAt,
                state: params.state ?? 'queued',
                leaseExpiresAt: params.leaseExpiresAt ?? null,
                claimedByWorkerId: params.claimedByWorkerId ?? null,
            },
            select: { id: true, accountId: true, cloudDataViewId: true },
        });
    }

    it('skips M queued SQL runs for a tenant-saturated account in O(1) transactions while still claiming non-SQL runs and other tenants', async () => {
        harness!.resetEnv({
            HAPPIER_FEATURE_AUTOMATIONS__ENABLED: '1',
            HAPPIER_HOSTED_SQL_CONCURRENCY: '3',
        });

        const now = Date.now();
        const futureLease = new Date(now + 60_000);
        const dueBase = now - 30_000;
        const [tenantA, tenantB] = await Promise.all([createPlainAccount(), createPlainAccount()]);

        // 1 active hosted SQL run saturates tenantA's per-tenant cap (1), while global total (1) < cap (3).
        await seedDataViewRun({
            accountId: tenantA.id,
            sourceKind: 'database_query',
            dueAt: new Date(dueBase - 5_000),
            state: 'running',
            leaseExpiresAt: futureLease,
            claimedByWorkerId: 'active-sql-worker',
        });

        // M = 12 queued hosted SQL runs for tenantA, followed by 1 non-SQL analytics_view for tenantA and 1 SQL run for tenantB.
        const tenantASqlRuns = [];
        for (let index = 0; index < 12; index += 1) {
            tenantASqlRuns.push(await seedDataViewRun({
                accountId: tenantA.id,
                sourceKind: 'database_query',
                dueAt: new Date(dueBase + index * 100),
            }));
        }
        const tenantAAnalytics = await seedDataViewRun({
            accountId: tenantA.id,
            sourceKind: 'analytics_view',
            dueAt: new Date(dueBase + 2_000),
        });
        const tenantBSql = await seedDataViewRun({
            accountId: tenantB.id,
            sourceKind: 'database_query',
            dueAt: new Date(dueBase + 3_000),
        });

        const firstSweep = await observeClaim(() => claimNextCloudAutomationRun({ workerId: 'worker-1' }));

        // Must skip all 12 tenantA SQL runs and claim tenantA's non-SQL analytics_view run in exact dueAt order.
        expect(firstSweep.result).toMatchObject({
            runId: tenantAAnalytics.id,
            requesterAccountId: tenantA.id,
            jobKind: 'data_view_run',
        });

        // O(1) SQL-cap admission checks & transactions (fails RED on origin/v0.3 which opens 12 inTx + 12 aggregate checks).
        const firstCapacityChecks = firstSweep.sqlStatements.filter(isHostedSqlCapacityAggregateSql);
        expect(firstCapacityChecks).toHaveLength(1);

        const firstTxRunReads = firstSweep.queries.filter(
            (q) => q.model === 'AutomationRun' && q.action === 'findFirst' && q.transactionId !== undefined,
        );
        expect(firstTxRunReads).toHaveLength(2); // 1st tenantA SQL (sets tenant cap) + claimed analytics_view

        // Prefetch uses 1 batch DataView.findMany with narrow select (omitting hostedSourceCiphertext & sourceRef).
        const dataViewPrefetches = firstSweep.queries.filter(
            (q) => q.model === 'DataView' && q.action === 'findMany' && q.transactionId === undefined,
        );
        expect(dataViewPrefetches).toHaveLength(1);
        const prefetchSelect = readRecordField(dataViewPrefetches[0]!.args, 'select') as Record<string, unknown> | undefined;
        expect(prefetchSelect).toMatchObject({ id: true, sourceKind: true });
        expect(prefetchSelect?.hostedSourceCiphertext).toBeUndefined();
        expect(prefetchSelect?.sourceRef).toBeUndefined();

        const dataViewPrefetchSqls = firstSweep.sqlStatements.filter(
            (sql) =>
                !isHostedSqlCapacityAggregateSql(sql)
                && /\bSELECT\b/i.test(sql)
                && /\bFROM\s+(?:["`][^"`]+["`]\.)?["`]DataView["`]/i.test(sql)
                && /\bIN\s*\(/i.test(sql),
        );
        expect(dataViewPrefetchSqls).toHaveLength(1);
        expect(dataViewPrefetchSqls[0]).not.toMatch(/["`]hostedSourceCiphertext["`]/i);
        expect(dataViewPrefetchSqls[0]).not.toMatch(/["`]sourceRef["`]/i);

        // Second sweep: tenantA is still tenant-capped, but global cap (3) is NOT saturated, so tenantB SQL is claimed!
        const secondSweep = await observeClaim(() => claimNextCloudAutomationRun({ workerId: 'worker-2' }));
        expect(secondSweep.result).toMatchObject({
            runId: tenantBSql.id,
            requesterAccountId: tenantB.id,
            jobKind: 'data_view_run',
        });
        expect(secondSweep.sqlStatements.filter(isHostedSqlCapacityAggregateSql)).toHaveLength(2); // 1 tenantA cap hit + 1 tenantB claim
        expect(
            secondSweep.queries.filter(
                (q) => q.model === 'AutomationRun' && q.action === 'findFirst' && q.transactionId !== undefined,
            ),
        ).toHaveLength(2);

        // All 12 tenantA queued SQL runs remain queued and untouched.
        const stillQueued = await db.automationRun.findMany({
            where: { id: { in: tenantASqlRuns.map((run) => run.id) } },
            select: { state: true },
        });
        expect(stillQueued).toHaveLength(12);
        expect(stillQueued.every((row) => row.state === 'queued')).toBe(true);
    });

    it('skips M multi-tenant SQL runs on global saturation in O(1), still settles invalidated views and claims non-SQL runs, and keeps zero cross-sweep cache', async () => {
        harness!.resetEnv({
            HAPPIER_FEATURE_AUTOMATIONS__ENABLED: '1',
            HAPPIER_HOSTED_SQL_CONCURRENCY: '2',
        });

        const now = Date.now();
        const futureLease = new Date(now + 60_000);
        const dueBase = now - 40_000;
        const activeTenants = await Promise.all([createPlainAccount(), createPlainAccount()]);
        const queuedTenants = await Promise.all(Array.from({ length: 7 }, () => createPlainAccount()));

        // 2 active SQL runs saturate global cap = 2.
        const activeRun1 = await seedDataViewRun({
            accountId: activeTenants[0]!.id,
            sourceKind: 'database_query',
            dueAt: new Date(dueBase - 10_000),
            state: 'running',
            leaseExpiresAt: futureLease,
            claimedByWorkerId: 'active-global-1',
        });
        await seedDataViewRun({
            accountId: activeTenants[1]!.id,
            sourceKind: 'database_query',
            dueAt: new Date(dueBase - 9_000),
            state: 'running',
            leaseExpiresAt: futureLease,
            claimedByWorkerId: 'active-global-2',
        });

        // 14 live queued SQL runs across 7 distinct tenants, 1 invalidated SQL run in the middle, and 1 claimable analytics_view at the end.
        const liveSqlRuns = [];
        for (let index = 0; index < 7; index += 1) {
            liveSqlRuns.push(await seedDataViewRun({
                accountId: queuedTenants[index]!.id,
                sourceKind: 'database_query',
                dueAt: new Date(dueBase + index * 100),
            }));
        }
        const invalidatedSqlRun = await seedDataViewRun({
            accountId: queuedTenants[0]!.id,
            sourceKind: 'database_query',
            dueAt: new Date(dueBase + 750),
            invalidatedAt: new Date(now - 5_000),
        });
        for (let index = 0; index < 7; index += 1) {
            liveSqlRuns.push(await seedDataViewRun({
                accountId: queuedTenants[index]!.id,
                sourceKind: 'database_query',
                dueAt: new Date(dueBase + 1_000 + index * 100),
            }));
        }
        const tailAnalyticsRun = await seedDataViewRun({
            accountId: queuedTenants[0]!.id,
            sourceKind: 'analytics_view',
            dueAt: new Date(dueBase + 5_000),
        });

        const saturatedSweep = await observeClaim(() => claimNextCloudAutomationRun({ workerId: 'worker-global-1' }));

        // Claims the non-SQL run behind all 14 global-capped multi-tenant SQL runs.
        expect(saturatedSweep.result).toMatchObject({
            runId: tailAnalyticsRun.id,
            requesterAccountId: queuedTenants[0]!.id,
            jobKind: 'data_view_run',
        });

        // O(1) SQL-cap admission checks across 14 live SQL runs from 7 different tenants (fails RED with 14 checks).
        expect(saturatedSweep.sqlStatements.filter(isHostedSqlCapacityAggregateSql)).toHaveLength(1);

        // Only 3 inTx runs opened: 1st global-capped SQL run (1 findFirst) + 1 invalidated view settlement
        // (2 findFirst: claim load + applyAutomationRunTerminalEffectsTx terminal read) + 1 claimed analytics_view (1 findFirst).
        const saturatedTxRunReads = saturatedSweep.queries.filter(
            (q) => q.model === 'AutomationRun' && q.action === 'findFirst' && q.transactionId !== undefined,
        );
        expect(saturatedTxRunReads).toHaveLength(4);
        expect(new Set(saturatedTxRunReads.map((q) => q.transactionId)).size).toBe(3);

        // Invalidated view still settled cleanly despite global SQL saturation.
        await expect(
            db.automationRun.findUniqueOrThrow({
                where: { id: invalidatedSqlRun.id },
                select: { state: true, errorCode: true },
            }),
        ).resolves.toEqual({ state: 'failed', errorCode: 'data_view_revision_invalidated' });

        // Zero cross-sweep cache: releasing 1 active SQL slot lets the very next sweep claim the earliest queued SQL run.
        await db.automationRun.update({
            where: { id: activeRun1.id },
            data: { state: 'succeeded', finishedAt: new Date(), leaseExpiresAt: null },
        });
        const freedSweep = await observeClaim(() => claimNextCloudAutomationRun({ workerId: 'worker-global-2' }));
        expect(freedSweep.result).toMatchObject({
            runId: liveSqlRuns[0]!.id,
            requesterAccountId: queuedTenants[0]!.id,
            jobKind: 'data_view_run',
        });
        expect(freedSweep.sqlStatements.filter(isHostedSqlCapacityAggregateSql)).toHaveLength(1);
    });
});
