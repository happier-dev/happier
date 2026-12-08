import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { deriveAutomationOccurrenceKeyV1 } from '@happier-dev/protocol/automations/automationOccurrenceV1';

import { db } from '@/storage/db';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { captureSqlTelemetry } from '@/utils/sqlTelemetry';

import { claimNextCloudAutomationRun } from './automationCloudClaimService';

describe('Cloud Automation hosted SQL admission cost contract', () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: 'happier-cloud-claim-cost-',
            initAuth: false,
            env: {
                HAPPIER_SQL_TELEMETRY: '1',
                HAPPIER_FEATURE_AUTOMATIONS__ENABLED: '1',
            },
        });
    }, 120_000);

    afterEach(async () => {
        harness.resetEnv();
        await harness.resetDbTables([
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

    async function seedQueuedRun(params: {
        accountId: string;
        sourceKind: 'database_query' | 'analytics_view';
        dueAt: Date;
    }) {
        const view = await db.dataView.create({
            data: {
                accountId: params.accountId,
                viewArtifactId: randomUUID(),
                sourceKind: params.sourceKind,
                sourceRef: { kind: params.sourceKind, id: randomUUID() },
                revision: 1,
                hostedSourceCiphertext: Buffer.from('sealed'),
                rowLimit: 1000,
                outputBytesLimit: 65536,
            },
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
            },
        });
    }

    it('counts active hosted SQL runs in the database without materializing active analytics runs', async () => {
        harness.resetEnv({ HAPPIER_SQL_TELEMETRY: '1', HAPPIER_HOSTED_SQL_CONCURRENCY: '2' });
        const now = new Date();
        const futureLease = new Date(now.getTime() + 60_000);
        const dueBase = now.getTime() - 5_000;
        // Expired lease still < now, but > queued candidate dueAt values so it remains in DB during SQL count checks.
        const expiredLease = new Date(dueBase + 1_000);

        const [tenantA, tenantB, tenantC] = await Promise.all([
            db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } }),
            db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } }),
            db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } }),
        ]);

        // Seed 1,000 active analytics_view runs across 500 distinct DataViews, plus 500 historical succeeded SQL runs.
        const analyticsViewCount = 500;
        const activeAnalyticsRunCount = 1000;
        const historicalSqlRunCount = 500;

        const analyticsViewIds: string[] = [];
        const analyticsViewRows = Array.from({ length: analyticsViewCount }, (_, index) => {
            const id = `dv_analytics_${index}_${randomUUID()}`;
            analyticsViewIds.push(id);
            return {
                id,
                accountId: index % 2 === 0 ? tenantB.id : tenantC.id,
                viewArtifactId: randomUUID(),
                sourceKind: 'analytics_view',
                sourceRef: { kind: 'analytics_view', id },
                revision: 1,
                hostedSourceCiphertext: Buffer.from('sealed'),
                rowLimit: 1000,
                outputBytesLimit: 65536,
            };
        });
        await db.dataView.createMany({ data: analyticsViewRows });

        const sqlViewTenantB = await db.dataView.create({
            data: {
                accountId: tenantB.id,
                viewArtifactId: randomUUID(),
                sourceKind: 'database_query',
                sourceRef: { kind: 'database_query', id: randomUUID() },
                revision: 1,
                hostedSourceCiphertext: Buffer.from('sealed'),
                rowLimit: 1000,
                outputBytesLimit: 65536,
            },
        });
        const sqlViewTenantAExpired = await db.dataView.create({
            data: {
                accountId: tenantA.id,
                viewArtifactId: randomUUID(),
                sourceKind: 'database_query',
                sourceRef: { kind: 'database_query', id: randomUUID() },
                revision: 1,
                hostedSourceCiphertext: Buffer.from('sealed'),
                rowLimit: 1000,
                outputBytesLimit: 65536,
            },
        });

        const createBgAuto = (accountId: string, name: string) =>
            db.automation.create({
                data: {
                    accountId,
                    name,
                    templateCiphertext: 'opaque',
                    templateVersion: 1,
                    cloudJobKind: 'data_view_run',
                    triggers: {
                        create: {
                            kind: 'schedule',
                            enabled: true,
                            scheduleKind: 'once',
                            scheduledAt: new Date(dueBase),
                            nextRunAt: new Date(dueBase),
                        },
                    },
                },
                include: { triggers: true },
            });
        const [bgAutoA, bgAutoB, bgAutoC] = await Promise.all([
            createBgAuto(tenantA.id, 'Background A'),
            createBgAuto(tenantB.id, 'Background B'),
            createBgAuto(tenantC.id, 'Background C'),
        ]);
        const bgTriggerA = bgAutoA.triggers[0]!;
        const bgTriggerB = bgAutoB.triggers[0]!;
        const bgTriggerC = bgAutoC.triggers[0]!;

        const backgroundRuns = [
            // 1,000 active analytics_view runs (unbounded by SQL concurrency cap)
            ...Array.from({ length: activeAnalyticsRunCount }, (_, index) => {
                const viewIndex = index % analyticsViewCount;
                const isB = viewIndex % 2 === 0;
                const trigger = isB ? bgTriggerB : bgTriggerC;
                return {
                    accountId: isB ? tenantB.id : tenantC.id,
                    automationId: isB ? bgAutoB.id : bgAutoC.id,
                    triggerId: trigger.id,
                    causeKind: 'trigger' as const,
                    causeTriggerKind: 'schedule' as const,
                    causeTriggerRevision: trigger.revision,
                    causeOccurredAt: new Date(dueBase - index),
                    causeScheduledFor: new Date(dueBase - index),
                    occurrenceKey: deriveAutomationOccurrenceKeyV1({
                        triggerId: trigger.id,
                        evidence: { v: 1, kind: 'schedule', scheduledFor: dueBase - index },
                    }),
                    cloudJobKind: 'data_view_run',
                    cloudDataViewId: analyticsViewIds[viewIndex]!,
                    cloudDataViewRevision: 1,
                    state: index % 2 === 0 ? ('running' as const) : ('claimed' as const),
                    leaseExpiresAt: futureLease,
                    claimedByWorkerId: `bg-worker-${index % 8}`,
                    scheduledAt: new Date(dueBase),
                    dueAt: new Date(dueBase),
                };
            }),
            // 500 historical succeeded database_query runs
            ...Array.from({ length: historicalSqlRunCount }, (_, index) => ({
                accountId: tenantA.id,
                automationId: bgAutoA.id,
                triggerId: bgTriggerA.id,
                causeKind: 'trigger' as const,
                causeTriggerKind: 'schedule' as const,
                causeTriggerRevision: bgTriggerA.revision,
                causeOccurredAt: new Date(dueBase - 10_000 - index),
                causeScheduledFor: new Date(dueBase - 10_000 - index),
                occurrenceKey: deriveAutomationOccurrenceKeyV1({
                    triggerId: bgTriggerA.id,
                    evidence: { v: 1, kind: 'schedule', scheduledFor: dueBase - 10_000 - index },
                }),
                cloudJobKind: 'data_view_run',
                cloudDataViewId: sqlViewTenantAExpired.id,
                cloudDataViewRevision: 1,
                state: 'succeeded' as const,
                finishedAt: new Date(dueBase),
                scheduledAt: new Date(dueBase),
                dueAt: new Date(dueBase),
            })),
            // 1 active database_query run for tenantB (consumes tenantB's 1 slot and 1 of 2 Home slots)
            {
                accountId: tenantB.id,
                automationId: bgAutoB.id,
                triggerId: bgTriggerB.id,
                causeKind: 'trigger' as const,
                causeTriggerKind: 'schedule' as const,
                causeTriggerRevision: bgTriggerB.revision,
                causeOccurredAt: new Date(dueBase - 20_000),
                causeScheduledFor: new Date(dueBase - 20_000),
                occurrenceKey: deriveAutomationOccurrenceKeyV1({
                    triggerId: bgTriggerB.id,
                    evidence: { v: 1, kind: 'schedule', scheduledFor: dueBase - 20_000 },
                }),
                cloudJobKind: 'data_view_run',
                cloudDataViewId: sqlViewTenantB.id,
                cloudDataViewRevision: 1,
                state: 'running' as const,
                leaseExpiresAt: futureLease,
                claimedByWorkerId: 'sql-worker-b',
                scheduledAt: new Date(dueBase),
                dueAt: new Date(dueBase),
            },
            // 1 expired-lease database_query run for tenantA (must NOT count as active)
            {
                accountId: tenantA.id,
                automationId: bgAutoA.id,
                triggerId: bgTriggerA.id,
                causeKind: 'trigger' as const,
                causeTriggerKind: 'schedule' as const,
                causeTriggerRevision: bgTriggerA.revision,
                causeOccurredAt: new Date(dueBase - 30_000),
                causeScheduledFor: new Date(dueBase - 30_000),
                occurrenceKey: deriveAutomationOccurrenceKeyV1({
                    triggerId: bgTriggerA.id,
                    evidence: { v: 1, kind: 'schedule', scheduledFor: dueBase - 30_000 },
                }),
                cloudJobKind: 'data_view_run',
                cloudDataViewId: sqlViewTenantAExpired.id,
                cloudDataViewRevision: 1,
                state: 'running' as const,
                leaseExpiresAt: expiredLease,
                claimedByWorkerId: 'sql-worker-expired',
                scheduledAt: new Date(dueBase),
                dueAt: new Date(dueBase),
            },
        ];
        await db.automationRun.createMany({ data: backgroundRuns });

        // Queued candidates in dueAt order:
        // 1. tenantB SQL (must be skipped: tenantB already has 1 active SQL run)
        // 2. tenantA SQL (must be claimed: Home total=1 < 2, tenantA=0 < 1)
        // 3. tenantC SQL (must be skipped after tenantA claimed: Home total=2 >= 2)
        // 4. tenantA analytics_view (must be claimed: analytics is not gated by SQL cap)
        const queuedTenantBSql = await seedQueuedRun({
            accountId: tenantB.id,
            sourceKind: 'database_query',
            dueAt: new Date(dueBase + 100),
        });
        const queuedTenantASql = await seedQueuedRun({
            accountId: tenantA.id,
            sourceKind: 'database_query',
            dueAt: new Date(dueBase + 200),
        });
        const queuedTenantCSql = await seedQueuedRun({
            accountId: tenantC.id,
            sourceKind: 'database_query',
            dueAt: new Date(dueBase + 300),
        });
        const queuedTenantAAnalytics = await seedQueuedRun({
            accountId: tenantA.id,
            sourceKind: 'analytics_view',
            dueAt: new Date(dueBase + 400),
        });

        // Wrap $transaction to measure rows materialized by active-count queries without mocking behavior.
        let automationRunFindManyCalls = 0;
        let automationRunFindManyRows = 0;
        let automationRunFindManyBytes = 0;
        let dataViewFindManyCalls = 0;
        let dataViewFindManyRows = 0;
        let dataViewFindManyBytes = 0;
        let queryRawCalls = 0;
        let queryRawRows = 0;
        let queryRawBytes = 0;

        const origTx = db.$transaction.bind(db);
        (db as unknown as { $transaction: typeof db.$transaction }).$transaction = ((
            fn: (tx: unknown) => Promise<unknown>,
            opts?: unknown,
        ) =>
            origTx(async (tx: unknown) => {
                const rawTx = tx as Record<string, any>;
                const wrapDelegate = (
                    delegate: Record<string, any>,
                    onFindMany: (res: unknown) => void,
                ) =>
                    new Proxy(delegate, {
                        get(target, prop, receiver) {
                            if (prop === 'findMany') {
                                return async (...args: unknown[]) => {
                                    const res = await target.findMany(...args);
                                    onFindMany(res);
                                    return res;
                                };
                            }
                            const value = Reflect.get(target, prop, receiver);
                            return typeof value === 'function' ? value.bind(target) : value;
                        },
                    });

                const proxiedTx = new Proxy(rawTx, {
                    get(target, prop, receiver) {
                        if (prop === 'automationRun') {
                            return wrapDelegate(target.automationRun, (res) => {
                                automationRunFindManyCalls += 1;
                                automationRunFindManyRows += Array.isArray(res) ? res.length : 0;
                                automationRunFindManyBytes += Buffer.byteLength(JSON.stringify(res));
                            });
                        }
                        if (prop === 'dataView') {
                            return wrapDelegate(target.dataView, (res) => {
                                dataViewFindManyCalls += 1;
                                dataViewFindManyRows += Array.isArray(res) ? res.length : 0;
                                dataViewFindManyBytes += Buffer.byteLength(JSON.stringify(res));
                            });
                        }
                        if (prop === '$queryRaw') {
                            return async (...args: unknown[]) => {
                                queryRawCalls += 1;
                                const res = await target.$queryRaw(...args);
                                queryRawRows += Array.isArray(res) ? res.length : 0;
                                queryRawBytes += Buffer.byteLength(
                                    JSON.stringify(res, (_k, v) => (typeof v === 'bigint' ? v.toString() : v)),
                                );
                                return res;
                            };
                        }
                        const value = Reflect.get(target, prop, receiver);
                        return typeof value === 'function' ? value.bind(target) : value;
                    },
                });
                return fn(proxiedTx);
            }, opts as never)) as typeof db.$transaction;

        try {
            const measured = await captureSqlTelemetry(async () => {
                const claim1 = await claimNextCloudAutomationRun({ workerId: 'worker-1' });
                const claim2 = await claimNextCloudAutomationRun({ workerId: 'worker-2' });
                const claim3 = await claimNextCloudAutomationRun({ workerId: 'worker-3' });
                return { claim1, claim2, claim3 };
            });

            // Behavioral contract: capacity boundary, tenant scoping, analytics availability
            expect(measured.result.claim1?.runId).toBe(queuedTenantASql.id);
            expect(measured.result.claim2?.runId).toBe(queuedTenantAAnalytics.id);
            expect(measured.result.claim3).toBeNull();

            const held = await db.automationRun.findMany({
                where: { id: { in: [queuedTenantBSql.id, queuedTenantCSql.id] } },
                select: { id: true, state: true },
            });
            expect(held).toHaveLength(2);
            expect(held.every(row => row.state === 'queued')).toBe(true);

            // Cost contract: never materialize active AutomationRun or DataView rows in memory to count hosted SQL concurrency.
            expect(automationRunFindManyCalls).toBe(0);
            expect(automationRunFindManyRows).toBe(0);
            expect(automationRunFindManyBytes).toBe(0);
            expect(dataViewFindManyCalls).toBe(0);
            expect(dataViewFindManyRows).toBe(0);
            expect(dataViewFindManyBytes).toBe(0);
            expect(queryRawCalls).toBeGreaterThanOrEqual(6);
            expect(queryRawRows).toBe(6);
            expect(queryRawBytes).toBeLessThan(1024);
        } finally {
            (db as unknown as { $transaction: typeof db.$transaction }).$transaction = origTx;
        }
    });
});
