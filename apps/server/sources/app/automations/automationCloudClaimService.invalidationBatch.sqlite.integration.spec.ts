import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { deriveAutomationOccurrenceKeyV1 } from '@happier-dev/protocol/automations/automationOccurrenceV1';

import { db } from '@/storage/db';
import { inTx, type Tx } from '@/storage/inTx';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { observeSqliteRequests } from '@/testkit/observeSqliteRequests';
import { captureSqlTelemetry } from '@/utils/sqlTelemetry';

import { invalidateCloudAutomationRunsInTx } from './automationCloudClaimService';

type ObservedInvalidationCounts = Readonly<{
    totalOps: number;
    runFindMany: number;
    runFindFirst: number;
    runUpdateMany: number;
    eventWrites: number;
}>;

async function observeInvalidationCounts<T>(run: () => Promise<T>): Promise<{
    result: T;
    counts: ObservedInvalidationCounts;
}> {
    let totalOps = 0;
    let runFindMany = 0;
    let runFindFirst = 0;
    let runUpdateMany = 0;
    let eventWrites = 0;
    const stop = observeSqliteRequests({
        before(request) {
            totalOps += 1;
            if (request.model === 'AutomationRun' && request.action === 'findMany') runFindMany += 1;
            if (request.model === 'AutomationRun' && request.action === 'findFirst') runFindFirst += 1;
            if (request.model === 'AutomationRun' && request.action === 'updateMany') runUpdateMany += 1;
            if (
                request.model === 'AutomationRunEvent'
                && (request.action === 'create' || request.action === 'createMany')
            ) {
                eventWrites += 1;
            }
        },
    });
    try {
        const result = await run();
        return {
            result,
            counts: { totalOps, runFindMany, runFindFirst, runUpdateMany, eventWrites },
        };
    } finally {
        stop();
    }
}

describe('Cloud Automation invalidation batch real-SQLite cost and safety contract', () => {
    let harness: LightSqliteHarness | undefined;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: 'happier-cloud-invalidate-batch-',
            initAuth: false,
            env: {
                HAPPIER_SQL_TELEMETRY: '1',
                HAPPIER_FEATURE_AUTOMATIONS__ENABLED: '1',
            },
        });
    }, 600_000);

    afterEach(async () => {
        if (!harness) return;
        harness.resetEnv();
        await harness.resetDbTables([
            () => db.automationRunEvent.deleteMany(),
            () => db.automationRun.deleteMany(),
            () => db.automationTrigger.deleteMany(),
            () => db.automation.deleteMany(),
            () => db.dataView.deleteMany(),
            () => db.accountChange.deleteMany(),
            () => db.account.deleteMany(),
        ]);
    });

    afterAll(async () => {
        await harness?.close();
    });

    async function seedCloudAutomation(params: Readonly<{
        accountId?: string;
        name: string;
        runs: readonly Readonly<{
            cloudJobKind?: 'data_view_run' | 'social_publish';
            state?: 'queued' | 'claimed' | 'running';
            revision?: number;
            leaseExpiresAt?: Date | null;
            claimedAt?: Date | null;
            startedAt?: Date | null;
            claimedByWorkerId?: string | null;
            attempt?: number;
        }>[];
    }>) {
        const accountId = params.accountId ?? (await db.account.create({
            data: { publicKey: randomUUID(), encryptionMode: 'plain' },
            select: { id: true },
        })).id;
        const view = await db.dataView.create({
            data: {
                accountId,
                viewArtifactId: randomUUID(),
                sourceKind: 'analytics_view',
                sourceRef: { kind: 'analytics_view', id: randomUUID() },
                revision: 1,
                hostedSourceCiphertext: Buffer.from('sealed'),
                rowLimit: 1000,
                outputBytesLimit: 65536,
            },
        });
        const baseTime = Date.now() - 60_000;
        const automation = await db.automation.create({
            data: {
                accountId,
                name: params.name,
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
                        scheduledAt: new Date(baseTime),
                        nextRunAt: new Date(baseTime),
                    },
                },
            },
            include: { triggers: true },
        });
        const trigger = automation.triggers[0]!;
        const runsData = params.runs.map((spec, index) => {
            const dueAt = new Date(baseTime + index * 1000);
            return {
                accountId,
                automationId: automation.id,
                cloudJobKind: spec.cloudJobKind ?? 'data_view_run',
                cloudDataViewId: view.id,
                cloudDataViewRevision: 1,
                triggerId: trigger.id,
                causeKind: 'trigger' as const,
                causeTriggerKind: 'schedule' as const,
                causeTriggerRevision: trigger.revision,
                causeOccurredAt: dueAt,
                causeScheduledFor: dueAt,
                occurrenceKey: deriveAutomationOccurrenceKeyV1({
                    triggerId: trigger.id,
                    evidence: { v: 1, kind: 'schedule', scheduledFor: dueAt.getTime() },
                }),
                state: spec.state ?? 'queued',
                revision: spec.revision ?? 0,
                scheduledAt: dueAt,
                dueAt,
                ...(spec.leaseExpiresAt !== undefined ? { leaseExpiresAt: spec.leaseExpiresAt } : {}),
                ...(spec.claimedAt !== undefined ? { claimedAt: spec.claimedAt } : {}),
                ...(spec.startedAt !== undefined ? { startedAt: spec.startedAt } : {}),
                ...(spec.claimedByWorkerId !== undefined ? { claimedByWorkerId: spec.claimedByWorkerId } : {}),
                ...(spec.attempt !== undefined ? { attempt: spec.attempt } : {}),
            };
        });
        await db.automationRun.createMany({ data: runsData });
        const createdRuns = await db.automationRun.findMany({
            where: { automationId: automation.id },
            orderBy: { id: 'asc' },
            select: { id: true, cloudJobKind: true, state: true, revision: true },
        });
        return { accountId, automationId: automation.id, runs: createdRuns };
    }

    it('drops real SQLite statements from O(N) to O(1) while preserving access isolation, social_publish exclusion, and deterministic rows/cursors', async () => {
        harness!.resetEnv({ HAPPIER_SQL_TELEMETRY: '1', HAPPIER_FEATURE_AUTOMATIONS__ENABLED: '1' });
        const now = new Date();

        const small = await seedCloudAutomation({
            name: 'Hosted small baseline',
            runs: Array.from({ length: 2 }, () => ({ cloudJobKind: 'data_view_run' as const })),
        });
        const measuredSmall = await captureSqlTelemetry(() =>
            observeInvalidationCounts(() =>
                inTx((tx) => invalidateCloudAutomationRunsInTx(tx, {
                    accountId: small.accountId,
                    automationId: small.automationId,
                    now,
                })),
            ),
        );

        const large = await seedCloudAutomation({
            name: 'Hosted target batch',
            runs: [
                ...Array.from({ length: 10 }, () => ({ cloudJobKind: 'data_view_run' as const })),
                { cloudJobKind: 'social_publish' as const },
            ],
        });
        const siblingAutomation = await seedCloudAutomation({
            accountId: large.accountId,
            name: 'Hosted sibling automation same account',
            runs: Array.from({ length: 2 }, () => ({ cloudJobKind: 'data_view_run' as const })),
        });
        const foreignAutomation = await seedCloudAutomation({
            name: 'Hosted foreign account automation',
            runs: Array.from({ length: 2 }, () => ({ cloudJobKind: 'data_view_run' as const })),
        });

        const measuredLarge = await captureSqlTelemetry(() =>
            observeInvalidationCounts(() =>
                inTx((tx) => invalidateCloudAutomationRunsInTx(tx, {
                    accountId: large.accountId,
                    automationId: large.automationId,
                    now,
                })),
            ),
        );

        // Behavioral + ordering contract on target automation.
        const targetRuns = await db.automationRun.findMany({
            where: { automationId: large.automationId },
            orderBy: { id: 'asc' },
            select: { id: true, cloudJobKind: true, state: true, errorCode: true, revision: true, finishedAt: true, leaseExpiresAt: true },
        });
        const dataViewRuns = targetRuns.filter((run) => run.cloudJobKind === 'data_view_run');
        const socialRuns = targetRuns.filter((run) => run.cloudJobKind === 'social_publish');
        expect(dataViewRuns).toHaveLength(10);
        expect(dataViewRuns.every((run) => (
            run.state === 'failed'
            && run.errorCode === 'cloud_occurrence_superseded'
            && run.revision === 1
            && run.finishedAt?.getTime() === now.getTime()
            && run.leaseExpiresAt === null
        ))).toBe(true);
        expect(socialRuns).toHaveLength(1);
        expect(socialRuns[0]).toMatchObject({
            state: 'queued',
            errorCode: null,
            revision: 0,
            finishedAt: null,
        });

        const targetEvents = await db.automationRunEvent.findMany({
            where: { runId: { in: targetRuns.map((run) => run.id) } },
            orderBy: { runId: 'asc' },
            select: { runId: true, type: true, ts: true },
        });
        expect(targetEvents.map((event) => event.runId)).toEqual(dataViewRuns.map((run) => run.id));
        expect(targetEvents.every((event) => event.type === 'run_failed' && event.ts.getTime() === now.getTime())).toBe(true);

        // Persisted AccountChange rows & monotonic cursors for target account only.
        const targetAccountChanges = await db.accountChange.findMany({
            where: { accountId: large.accountId },
            orderBy: { cursor: 'asc' },
            select: { kind: true, entityId: true, cursor: true },
        });
        const workflowRunEntities = targetAccountChanges
            .filter((row) => row.kind === 'account' && row.entityId.startsWith('workflow-run:'))
            .map((row) => row.entityId)
            .sort();
        expect(workflowRunEntities).toEqual(dataViewRuns.map((run) => `workflow-run:${run.id}`).sort());
        expect(targetAccountChanges.every((row) => row.cursor > 0)).toBe(true);

        // Access & ownership isolation: sibling automation on same account and foreign account stay untouched.
        const [siblingRuns, foreignRuns, foreignEvents, foreignChanges] = await Promise.all([
            db.automationRun.findMany({
                where: { automationId: siblingAutomation.automationId },
                select: { state: true, revision: true, errorCode: true },
            }),
            db.automationRun.findMany({
                where: { automationId: foreignAutomation.automationId },
                select: { state: true, revision: true, errorCode: true },
            }),
            db.automationRunEvent.findMany({
                where: {
                    runId: {
                        in: [
                            ...siblingAutomation.runs.map((run) => run.id),
                            ...foreignAutomation.runs.map((run) => run.id),
                        ],
                    },
                },
            }),
            db.accountChange.findMany({ where: { accountId: foreignAutomation.accountId } }),
        ]);
        expect(siblingRuns).toHaveLength(2);
        expect(siblingRuns.every((run) => run.state === 'queued' && run.revision === 0 && run.errorCode === null)).toBe(true);
        expect(foreignRuns).toHaveLength(2);
        expect(foreignRuns.every((run) => run.state === 'queued' && run.revision === 0 && run.errorCode === null)).toBe(true);
        expect(foreignEvents).toEqual([]);
        expect(foreignChanges).toEqual([]);

        // Real SQLite statement cost contract (observeSqliteRequests + SQL telemetry):
        // N=10 open runs drop AutomationRun.updateMany 10 -> 1, AutomationRun.findFirst 10 -> 0,
        // AutomationRunEvent writes 10 -> 1, and stay O(1) vs N=2 baseline.
        const smallObs = measuredSmall.result.counts;
        const largeObs = measuredLarge.result.counts;
        expect(largeObs.runUpdateMany).toBe(1);
        expect(largeObs.runFindFirst).toBe(0);
        expect(largeObs.eventWrites).toBe(1);
        expect(largeObs.totalOps - smallObs.totalOps).toBeLessThanOrEqual(2);

        expect(measuredSmall.summary).toBeDefined();
        expect(measuredLarge.summary).toBeDefined();
        expect(measuredLarge.summary!.sqlCount).toBeLessThanOrEqual(20);
        expect(measuredLarge.summary!.n1).toEqual([]);
        expect(measuredLarge.summary!.sqlCount - measuredSmall.summary!.sqlCount).toBeLessThanOrEqual(2);
    });

    it('partitions mixed (state, revision) open runs into one updateMany per partition and one terminal event batch', async () => {
        const now = new Date();
        const leaseFuture = new Date(now.getTime() + 60_000);
        const claimedAt = new Date(now.getTime() - 10_000);
        const mixed = await seedCloudAutomation({
            name: 'Hosted mixed states',
            runs: [
                { state: 'queued', revision: 0 },
                { state: 'queued', revision: 0 },
                { state: 'claimed', revision: 1, claimedAt, leaseExpiresAt: leaseFuture, claimedByWorkerId: 'w-1', attempt: 1 },
                { state: 'claimed', revision: 1, claimedAt, leaseExpiresAt: leaseFuture, claimedByWorkerId: 'w-1', attempt: 1 },
                { state: 'running', revision: 2, claimedAt, startedAt: claimedAt, leaseExpiresAt: leaseFuture, claimedByWorkerId: 'w-2', attempt: 1 },
                { state: 'running', revision: 2, claimedAt, startedAt: claimedAt, leaseExpiresAt: leaseFuture, claimedByWorkerId: 'w-2', attempt: 1 },
            ],
        });

        const { counts } = await observeInvalidationCounts(() =>
            inTx((tx) => invalidateCloudAutomationRunsInTx(tx, {
                accountId: mixed.accountId,
                automationId: mixed.automationId,
                now,
            })),
        );

        const settledRuns = await db.automationRun.findMany({
            where: { automationId: mixed.automationId },
            orderBy: { id: 'asc' },
            select: { id: true, state: true, errorCode: true, revision: true, leaseExpiresAt: true },
        });
        expect(settledRuns).toHaveLength(6);
        expect(settledRuns.every((run) => (
            run.state === 'failed'
            && run.errorCode === 'cloud_occurrence_superseded'
            && run.leaseExpiresAt === null
        ))).toBe(true);
        const expectedRevisionsById = new Map(mixed.runs.map((run) => [run.id, run.revision + 1]));
        expect(settledRuns.map((run) => [run.id, run.revision])).toEqual(
            settledRuns.map((run) => [run.id, expectedRevisionsById.get(run.id)]),
        );

        const events = await db.automationRunEvent.findMany({
            where: { runId: { in: settledRuns.map((run) => run.id) }, type: 'run_failed' },
            orderBy: { runId: 'asc' },
            select: { runId: true },
        });
        expect(events.map((event) => event.runId)).toEqual(settledRuns.map((run) => run.id));

        // 3 distinct (state, revision) buckets -> 3 updateMany statements (not 6), 0 findFirst, 1 event batch.
        expect(counts.runUpdateMany).toBe(3);
        expect(counts.runFindFirst).toBe(0);
        expect(counts.eventWrites).toBe(1);
    });

    it('uses portable readback fallback on partial CAS mismatch without emitting bogus events for already-settled runs', async () => {
        const now = new Date();
        const racerFinishedAt = new Date(now.getTime() - 2_000);
        const seeded = await seedCloudAutomation({
            name: 'Hosted partial CAS fallback',
            runs: Array.from({ length: 4 }, () => ({ state: 'queued' as const, revision: 0 })),
        });
        const racedRunId = seeded.runs[1]!.id;
        const expectedFailedIds = seeded.runs
            .filter((run) => run.id !== racedRunId)
            .map((run) => run.id);

        let raced = false;
        let runFindMany = 0;
        let runUpdateMany = 0;
        let eventWrites = 0;
        let activeTx: Tx | null = null;
        const stop = observeSqliteRequests({
            before(request) {
                if (request.model === 'AutomationRun' && request.action === 'findMany') runFindMany += 1;
                if (request.model === 'AutomationRun' && request.action === 'updateMany') runUpdateMany += 1;
                if (
                    request.model === 'AutomationRunEvent'
                    && (request.action === 'create' || request.action === 'createMany')
                ) {
                    eventWrites += 1;
                }
            },
            async after(request) {
                if (raced || !activeTx) return;
                if (request.model === 'AutomationRun' && request.action === 'findMany') {
                    raced = true;
                    await activeTx.automationRun.update({
                        where: { id: racedRunId },
                        data: {
                            state: 'succeeded',
                            finishedAt: racerFinishedAt,
                            revision: { increment: 1 },
                        },
                    });
                }
            },
        });
        try {
            await inTx(async (tx) => {
                activeTx = tx;
                try {
                    await invalidateCloudAutomationRunsInTx(tx, {
                        accountId: seeded.accountId,
                        automationId: seeded.automationId,
                        now,
                    });
                } finally {
                    activeTx = null;
                }
            });
        } finally {
            stop();
        }

        const afterRuns = await db.automationRun.findMany({
            where: { automationId: seeded.automationId },
            orderBy: { id: 'asc' },
            select: { id: true, state: true, errorCode: true, revision: true, finishedAt: true },
        });
        const racedRow = afterRuns.find((run) => run.id === racedRunId)!;
        const failedRows = afterRuns.filter((run) => run.id !== racedRunId);
        expect(racedRow).toMatchObject({
            id: racedRunId,
            state: 'succeeded',
            errorCode: null,
            revision: 1,
        });
        expect(racedRow.finishedAt?.getTime()).toBe(racerFinishedAt.getTime());
        expect(failedRows.map((run) => run.id)).toEqual(expectedFailedIds);
        expect(failedRows.every((run) => (
            run.state === 'failed'
            && run.errorCode === 'cloud_occurrence_superseded'
            && run.revision === 1
            && run.finishedAt?.getTime() === now.getTime()
        ))).toBe(true);

        const events = await db.automationRunEvent.findMany({
            where: { runId: { in: afterRuns.map((run) => run.id) } },
            orderBy: { runId: 'asc' },
            select: { runId: true, type: true },
        });
        expect(events).toEqual(expectedFailedIds.map((runId) => ({ runId, type: 'run_failed' })));

        // Portable fallback contract: 1 batch updateMany + 2 findMany (load + partial-CAS confirmation), 1 event write.
        expect(runUpdateMany).toBe(1);
        expect(runFindMany).toBe(2);
        expect(eventWrites).toBe(1);
    });

    it('is a scoped no-op when invoked with a non-owning accountId for another account automation', async () => {
        const now = new Date();
        const owner = await seedCloudAutomation({
            name: 'Owner automation',
            runs: Array.from({ length: 2 }, () => ({ state: 'queued' as const, revision: 0 })),
        });
        const foreignAccount = await db.account.create({
            data: { publicKey: randomUUID(), encryptionMode: 'plain' },
            select: { id: true },
        });

        const { counts } = await observeInvalidationCounts(() =>
            inTx((tx) => invalidateCloudAutomationRunsInTx(tx, {
                accountId: foreignAccount.id,
                automationId: owner.automationId,
                now,
            })),
        );

        expect(counts.runUpdateMany).toBe(0);
        expect(counts.eventWrites).toBe(0);
        const ownerRuns = await db.automationRun.findMany({
            where: { automationId: owner.automationId },
            select: { state: true, revision: true, errorCode: true },
        });
        expect(ownerRuns).toHaveLength(2);
        expect(ownerRuns.every((run) => run.state === 'queued' && run.revision === 0 && run.errorCode === null)).toBe(true);
        expect(await db.automationRunEvent.findMany()).toEqual([]);
        expect(await db.accountChange.findMany()).toEqual([]);
    });
});
