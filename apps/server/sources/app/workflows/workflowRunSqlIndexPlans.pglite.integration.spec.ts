import { AutomationTriggerIdSchema, type AutomationTriggerId } from '@happier-dev/protocol/automations/automationTriggerIdentity';
import type { AutomationTriggerItem } from '@/app/automations/automationTypes';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import type { Prisma } from '@prisma/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { applyPostgresMigrations } from '../../../scripts/prismaMigrations';
import { openPgliteMigrationSession, type PgliteMigrationSession } from '../../../scripts/pgliteMigrationSession';
import { db, initDbPostgres, shutdownDbClient } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { prismaRuntime } from '@/storage/prisma';
import { applyEnvValues, restoreEnv, snapshotEnv } from '@/testkit/env';
import { observePrismaRequests } from '@/testkit/observeSqliteRequests';
import { deriveAutomationOccurrenceKeyV1 } from '@happier-dev/protocol/automations/automationOccurrenceV1';
import { automationRunClaimExclusionsCte } from '@/app/automations/automationRunClaimEligibility';
import { loadAutomationSessionLifecycleStatusProjections } from '@/app/automations/automationSessionLifecycleStatusProjection';
import { encodeAutomationRunCause } from '@/app/automations/automationRunCauseCodec';
import { createAutomationSessionLifecycleFixtureFields } from '@/testkit/automationSessionLifecycleFixture';
import { workflowRunFailureUnseenSql, workflowRunInvocationAttentionSql } from './workflowRunAttention';
import { resolveWorkflowRunVisibilityScopesInTx } from './workflowRunAccess';

type PlanNode = {
    'Node Type': string;
    'Index Name'?: string;
    'Relation Name'?: string;
    'Index Cond'?: string;
    Plans?: PlanNode[];
};

function collectPlanNodes(root: PlanNode): PlanNode[] {
    const out: PlanNode[] = [];
    const visit = (node: PlanNode) => {
        out.push(node);
        node.Plans?.forEach(visit);
    };
    visit(root);
    return out;
}

describe('W3B-05 PostgreSQL enum sargability, AutomationRun composite indexes, and visibility fast path', () => {
    const originalEnv = snapshotEnv();
    let root: string | undefined;
    let session: PgliteMigrationSession | undefined;
    let soloAccountId: string;
    let automationId: string;
    let triggerId: AutomationTriggerId;
    let targetRunId: string;

    beforeAll(async () => {
        root = await mkdtemp(join(tmpdir(), 'happier-w3b05-pg-'));
        const databaseDir = join(root, 'pglite');
        const database = new PGlite(databaseDir);
        try {
            await database.waitReady;
            await applyPostgresMigrations({ db: database, migrationsDir: join(process.cwd(), 'prisma/migrations') });
        } finally {
            await database.close();
        }
        applyEnvValues({ HAPPIER_SERVER_LIGHT_DB_DIR: databaseDir, HAPPIER_SERVER_LIGHT_DATA_DIR: root });
        session = await openPgliteMigrationSession(process.env, { purpose: 'w3b05-sql-index-plans-test' });
        applyEnvValues({ HAPPIER_DB_PROVIDER: 'postgres', HAPPY_DB_PROVIDER: 'postgres', DATABASE_URL: session.databaseUrl });
        initDbPostgres();
        await db.$connect();

        const soloAccount = await db.account.create({ data: { encryptionMode: 'plain' } });
        soloAccountId = soloAccount.id;
        const noiseAccount = await db.account.create({ data: { encryptionMode: 'plain' } });

        const automation = await db.automation.create({
            data: {
                accountId: soloAccountId,
                name: 'w3b05-automation',
                enabled: true,
                maxConcurrentRuns: 2,
                templateCiphertext: '{}',
            },
        });
        automationId = automation.id;
        const noiseAutomation = await db.automation.create({
            data: {
                accountId: noiseAccount.id,
                name: 'w3b05-noise-automation',
                enabled: true,
                templateCiphertext: '{}',
            },
        });

        const triggerFields = await createAutomationSessionLifecycleFixtureFields({
            automationId,
            kind: 'sessionLifecycle',
            sourceSessionId: 'sess-src',
            events: ['parentTurnCompleted'],
            policy: { kind: 'everyMatch' },
        });
        const trigger = await db.automationTrigger.create({
            data: {
                automationId,
                kind: 'sessionLifecycle',
                enabled: true,
                ...triggerFields,
            },
        });
        triggerId = AutomationTriggerIdSchema.parse(trigger.id);

        const now = Date.now();
        const runsToInsert: Prisma.AutomationRunCreateManyInput[] = [];
        for (let i = 0; i < 600; i++) {
            const isTarget = i === 0;
            const id = isTarget ? (targetRunId = randomUUID()) : randomUUID();
            const isSolo = i < 500;
            const ts = new Date(now - i * 1000);
            const state = isTarget
                ? 'running'
                : !isSolo && i < 540
                    ? 'running'
                    : i % 3 === 0
                        ? 'succeeded'
                        : 'cancelled';
            const cause = isSolo
                ? encodeAutomationRunCause({
                    kind: 'trigger',
                    triggerId,
                    triggerKind: 'sessionLifecycle',
                    triggerRevision: 1,
                    occurredAt: ts.getTime(),
                    occurrenceKey: deriveAutomationOccurrenceKeyV1({
                        triggerId,
                        evidence: {
                            v: 1,
                            kind: 'sessionLifecycle',
                            event: 'parentTurnCompleted',
                            sourceSessionId: 'sess-src',
                            sourceTurnId: `turn-${i}`,
                            occurredAt: ts.getTime(),
                        },
                    }),
                    evidence: {
                        event: 'parentTurnCompleted',
                        sourceSessionId: 'sess-src',
                        sourceTurnId: `turn-${i}`,
                        policy: { kind: 'everyMatch' },
                    },
                })
                : encodeAutomationRunCause({ kind: 'manual', invokedAt: ts.getTime() });
            runsToInsert.push({
                id,
                accountId: isSolo ? soloAccountId : noiseAccount.id,
                automationId: isSolo ? automationId : noiseAutomation.id,
                originKind: 'automation',
                state,
                workflowCustodyState: state === 'running' ? 'pending' : null,
                workflowAcceptedSnapshotEnvelope: state === 'running' ? 'unopened retained content' : null,
                ...cause,
                scheduledAt: ts,
                dueAt: ts,
                startedAt: ts,
                finishedAt: state === 'running' ? null : ts,
                createdAt: ts,
            });
        }
        await db.automationRun.createMany({ data: runsToInsert });

        const invocations: Prisma.WorkflowRunInvocationCreateManyInput[] = [];
        for (let i = 0; i < 150; i++) {
            invocations.push({
                id: randomUUID(),
                runId: targetRunId,
                sequence: BigInt(i),
                parentRecordId: null,
                memberOrdinal: BigInt(i),
                attempt: 0n,
                lifecycle: i === 149 ? 'waiting_for_approval' : 'completed',
                contentEnvelope: '{}',
            });
        }
        await db.workflowRunInvocation.createMany({ data: invocations });

        // Refresh visibility map and planner statistics so PostgreSQL selects Index Only Scans accurately.
        await db.$executeRawUnsafe('VACUUM ANALYZE "AutomationRun"');
        await db.$executeRawUnsafe('VACUUM ANALYZE "WorkflowRunInvocation"');
        await db.$executeRawUnsafe('VACUUM ANALYZE "Automation"');
    }, 120_000);

    afterAll(async () => {
        try {
            await shutdownDbClient();
        } finally {
            await session?.close();
            restoreEnv(originalEnv);
            if (root) await rm(root, { recursive: true, force: true });
        }
    });

    async function explainSql(sql: Prisma.Sql): Promise<PlanNode[]> {
        return await inTx(async tx => {
            // The fixture's small tables are cheaper to scan; ask whether an index can serve the query.
            await tx.$executeRawUnsafe('SET LOCAL enable_seqscan = off');
            const explained = await tx.$queryRaw<Array<{ 'QUERY PLAN': Array<{ Plan: PlanNode }> }>>(
                prismaRuntime.sql`EXPLAIN (ANALYZE, FORMAT JSON) ${sql}`,
            );
            return collectPlanNodes(explained[0]!['QUERY PLAN'][0]!.Plan);
        });
    }

    it('keeps WorkflowRun attention predicates sargable and indexes invocation lifecycle', async () => {
        const failureSql = workflowRunFailureUnseenSql(soloAccountId);
        const attentionSql = workflowRunInvocationAttentionSql();

        expect(failureSql.sql).not.toMatch(/CAST\s*\([^)]*AS\s+TEXT\)/i);
        expect(attentionSql.sql).not.toMatch(/CAST\s*\([^)]*AS\s+TEXT\)/i);

        const nodes = await explainSql(prismaRuntime.sql`
            SELECT r."id"
            FROM "AutomationRun" r
            WHERE r."id" = ${targetRunId} AND ${attentionSql}
        `);
        expect(nodes.some(node =>
            node['Index Name']?.startsWith('WorkflowRunInvocation_lifecycle_')
            && node['Index Cond']?.includes('"WorkflowInvocationLifecycle"'),
        ), JSON.stringify(nodes)).toBe(true);
    });

    it('finds an unseen interrupted failure through the PostgreSQL predicate until read or superseded', async () => {
        const updatedAt = new Date('2026-10-23T10:00:00.000Z');
        const run = await db.automationRun.create({ data: {
            accountId: soloAccountId, originKind: 'direct', causeKind: null, state: 'interrupted', workflowCustodyState: 'pending',
            scheduledAt: updatedAt, dueAt: updatedAt, workflowAcceptedSnapshotEnvelope: '{}',
        } });
        const step = await db.workflowRunInvocation.create({ data: {
            id: randomUUID(), runId: run.id, sequence: 0n, memberOrdinal: 0n, lifecycle: 'failed',
            updatedAt, contentEnvelope: 'opaque',
        } });
        const matching = () => db.$queryRaw<Array<{ id: string }>>(prismaRuntime.sql`
            SELECT r."id" FROM "AutomationRun" r
            WHERE r."id" = ${run.id} AND ${workflowRunFailureUnseenSql(soloAccountId)}
        `);
        expect(await matching()).toEqual([{ id: run.id }]);
        await db.automationRun.update({ where: { id: run.id }, data: { attentionSeenFailureAt: updatedAt } });
        expect(await matching()).toEqual([]);
        await db.workflowRunInvocation.update({ where: { id: step.id }, data: { updatedAt: new Date(updatedAt.getTime() + 1) } });
        expect(await matching()).toEqual([{ id: run.id }]);
        await db.workflowRunInvocation.update({ where: { id: step.id }, data: { lifecycle: 'superseded' } });
        expect(await matching()).toEqual([]);
    });

    it('keeps automationRunClaimExclusionsCte sargable without CAST(... AS TEXT) and finds Runs through a state index', async () => {
        const cte = automationRunClaimExclusionsCte(soloAccountId);
        expect(cte.sql).not.toMatch(/CAST\s*\([^)]*AS\s+TEXT\)/i);

        const nodes = await explainSql(prismaRuntime.sql`WITH ${cte} SELECT kind, id FROM claim_exclusions`);
        expect(nodes.some(node => (
            typeof node['Index Name'] === 'string'
            && node['Index Name'].startsWith('AutomationRun_')
            && typeof node['Index Cond'] === 'string'
            && node['Index Cond'].includes('"AutomationRunState"')
        )), JSON.stringify(nodes)).toBe(true);
    });

    it('uses AutomationRun composite indexes for latest startedAt, last succeeded trigger run, and sessionLifecycle status', async () => {
        // Force planner to evaluate ordered index paths even on small synthetic datasets.
        await inTx(async tx => {
            await tx.$executeRawUnsafe('SET LOCAL enable_seqscan = off');
            await tx.$executeRawUnsafe('SET LOCAL enable_sort = off');

            const explainTx = async (sql: Prisma.Sql) => {
                const explained = await tx.$queryRaw<Array<{ 'QUERY PLAN': Array<{ Plan: PlanNode }> }>>(
                    prismaRuntime.sql`EXPLAIN (ANALYZE, FORMAT JSON) ${sql}`,
                );
                return collectPlanNodes(explained[0]!['QUERY PLAN'][0]!.Plan);
            };

            const byAutomation = await explainTx(prismaRuntime.sql`
                WITH ranked AS (
                    SELECT r."automationId", r."id",
                        ROW_NUMBER() OVER (PARTITION BY r."automationId" ORDER BY r."startedAt" DESC, r."id" DESC) AS ordinal
                    FROM "AutomationRun" r
                    WHERE r."automationId" = ${automationId}
                        AND r."originKind" = ${'automation'}
                        AND r."startedAt" IS NOT NULL
                )
                SELECT "automationId", "id" FROM ranked WHERE ordinal = 1
            `);
            expect(byAutomation.map(n => n['Index Name']).filter(Boolean)).toContain('AutomationRun_automation_origin_started_id_idx');
            expect(byAutomation.some(n => n['Node Type'] === 'Sort')).toBe(false);

            const byTrigger = await explainTx(prismaRuntime.sql`
                WITH ranked AS (
                    SELECT r."triggerId", r."id",
                        ROW_NUMBER() OVER (PARTITION BY r."triggerId" ORDER BY r."startedAt" DESC, r."id" DESC) AS ordinal
                    FROM "AutomationRun" r
                    WHERE r."triggerId" = ${triggerId}
                        AND r."originKind" = ${'automation'}
                        AND r."startedAt" IS NOT NULL
                )
                SELECT "triggerId", "id" FROM ranked WHERE ordinal = 1
            `);
            expect(byTrigger.map(n => n['Index Name']).filter(Boolean)).toContain('AutomationRun_trigger_origin_started_id_idx');
            expect(byTrigger.some(n => n['Node Type'] === 'Sort')).toBe(false);

            const lastSucceeded = await explainTx(prismaRuntime.sql`
                SELECT r."id"
                FROM "AutomationRun" r
                WHERE r."accountId" = ${soloAccountId}
                    AND r."triggerId" = ${triggerId}
                    AND r."state" = CAST(${'succeeded'} AS "AutomationRunState")
                ORDER BY r."finishedAt" DESC, r."createdAt" DESC, r."id" DESC
                LIMIT 1
            `);
            expect(lastSucceeded.map(n => n['Index Name']).filter(Boolean)).toContain('AutomationRun_account_trigger_state_finished_idx');
            expect(lastSucceeded.some(n => n['Node Type'] === 'Sort')).toBe(false);
        });

        const triggerRow = await db.automationTrigger.findUniqueOrThrow({ where: { id: triggerId } });
        const rawQueries: Array<{ query: string; parameters: unknown[] }> = [];
        const stop = observePrismaRequests(db, {
            before: request => {
                if (request.action === 'queryRaw' && request.args && typeof request.args === 'object') {
                    const args = request.args as { query?: string; parameters?: string | { values?: string } };
                    if (typeof args.query === 'string') {
                        const serialized = typeof args.parameters === 'string'
                            ? args.parameters
                            : typeof args.parameters?.values === 'string'
                                ? args.parameters.values
                                : '[]';
                        rawQueries.push({ query: args.query, parameters: JSON.parse(serialized) as unknown[] });
                    }
                }
            },
        });
        try {
            await inTx(async tx => {
                await loadAutomationSessionLifecycleStatusProjections({
                    tx,
                    automations: [{
                        id: automationId,
                        accountId: soloAccountId,
                        enabled: true,
                        triggers: [triggerRow as AutomationTriggerItem],
                    }],
                });
            });
        } finally {
            stop();
        }
        const lifecycleQuery = rawQueries.find(s => s.query.includes('lifecycleStatusRank'));
        expect(lifecycleQuery).toBeDefined();
        expect(lifecycleQuery!.query).not.toMatch(/CAST\s*\([^)]*AS\s+TEXT\)/i);

        await inTx(async tx => {
            await tx.$executeRawUnsafe('SET LOCAL enable_seqscan = off');
            await tx.$executeRawUnsafe('SET LOCAL enable_sort = off');
            const explained = await tx.$queryRawUnsafe<Array<{ 'QUERY PLAN': Array<{ Plan: PlanNode }> }>>(
                `EXPLAIN (ANALYZE, FORMAT JSON) ${lifecycleQuery!.query}`,
                ...lifecycleQuery!.parameters,
            );
            const nodes = collectPlanNodes(explained[0]!['QUERY PLAN'][0]!.Plan);
            expect(nodes.some(n => n['Index Name'] === 'AutomationRun_trigger_cause_created_id_state_idx')).toBe(true);
            expect(nodes.some(n => n['Node Type'] === 'Sort')).toBe(false);
        });
    });

    it('skips ArtifactGrant and Artifact queries in resolveWorkflowRunVisibilityScopesInTx when liveTeamIds is empty', async () => {
        const models: Array<string | undefined> = [];
        const stop = observePrismaRequests(db, {
            before: request => {
                models.push(request.model);
            },
        });
        try {
            const scopes = await inTx(async tx => (
                resolveWorkflowRunVisibilityScopesInTx(tx, { actorAccountId: soloAccountId })
            ));
            expect(scopes).toEqual([]);
        } finally {
            stop();
        }
        expect(models.filter(model => model === 'ArtifactGrant')).toHaveLength(0);
        expect(models.filter(model => model === 'Artifact')).toHaveLength(0);
    });
});
