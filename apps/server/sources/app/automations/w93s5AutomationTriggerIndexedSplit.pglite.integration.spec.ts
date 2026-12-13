import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import type { Prisma } from '@prisma/client';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
    projectAutomationSessionLifecycleStructuralTrigger,
    type AutomationSessionLifecycleTrigger,
} from '@happier-dev/protocol/automations/automationTriggerDefinition';
import { sealAutomationTriggerDefinitionStoredEnvelopeV1 } from '@happier-dev/protocol/automations/automationTriggerDefinitionStoredContent';
import { AutomationTriggerIdSchema } from '@happier-dev/protocol/automations/automationTriggerIdentity';
import { serializeAutomationStoredDefinitionExecutionRecipeV1 } from '@happier-dev/protocol/automations/automationRunExecutionRecipeV1';
import { automationSubjectKeyV1, type AutomationSubjectV1 } from '@happier-dev/protocol/automations/automationSubjectV1';

import { applyPostgresMigrations } from '../../../scripts/prismaMigrations';
import { openPgliteMigrationSession, type PgliteMigrationSession } from '../../../scripts/pgliteMigrationSession';
import { db, initDbPostgres, shutdownDbClient } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import type { DriverStatement } from '@/storage/prismaDriverAdapters';
import { applyEnvValues, restoreEnv, snapshotEnv } from '@/testkit/env';
import { encodeAutomationSessionLifecycleConfiguration } from './automationSessionLifecycleConfigurationCodec';
import {
    readAutomationSessionLifecycleCandidatesInTx,
    type AutomationSessionLifecycleSourceFacts,
} from './automationSessionLifecycleSubjects';
import { listAutomationAttachedTriggers } from './automationAttachedTriggerQuery';

const SERVER_ID = 'srv_w93s5_pg_000000000000000000000';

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

function makePlainRecipe(machineId: string): string {
    const recipe = serializeAutomationStoredDefinitionExecutionRecipeV1({
        v: 1,
        templateVersion: 1,
        template: { t: 'plain', v: { v: 1, prompt: 'W93-S5 PG habit' } },
        triggerEvidence: null,
        target: {
            kind: 'newSession',
            spawn: {
                executionTarget: { serverId: SERVER_ID, machineId },
                directory: { kind: 'path', path: '/tmp/w93s5-pg' },
                agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
            },
        },
    });
    if (recipe.kind !== 'available') throw new Error(recipe.kind);
    return recipe.serialized;
}

describe('W93-S5 AutomationTrigger indexed split — PostgreSQL (PGlite) EXPLAIN & set-equivalence', () => {
    const originalEnv = snapshotEnv();
    let root: string | undefined;
    let session: PgliteMigrationSession | undefined;
    const captured: DriverStatement[] = [];
    let captureActive = false;

    beforeAll(async () => {
        root = await mkdtemp(join(tmpdir(), 'happier-w93s5-pg-'));
        const databaseDir = join(root, 'pglite');
        const database = new PGlite(databaseDir);
        try {
            await database.waitReady;
            await applyPostgresMigrations({ db: database, migrationsDir: join(process.cwd(), 'prisma/migrations') });
        } finally {
            await database.close();
        }
        applyEnvValues({
            HAPPIER_SERVER_LIGHT_DB_DIR: databaseDir,
            HAPPIER_SERVER_LIGHT_DATA_DIR: root,
            HAPPIER_SERVER_IDENTITY_ID: SERVER_ID,
        });
        session = await openPgliteMigrationSession(process.env, { purpose: 'w93s5-automation-trigger-indexed-split' });
        applyEnvValues({
            HAPPIER_DB_PROVIDER: 'postgres',
            HAPPY_DB_PROVIDER: 'postgres',
            DATABASE_URL: session.databaseUrl,
            HAPPIER_SERVER_IDENTITY_ID: SERVER_ID,
        });
        initDbPostgres({
            onDriverStatement: stmt => {
                if (captureActive) captured.push(stmt);
            },
        });
        await db.$connect();
    }, 120_000);

    beforeEach(() => {
        captured.length = 0;
        captureActive = false;
    });

    afterAll(async () => {
        try {
            await shutdownDbClient();
        } finally {
            await session?.close();
            restoreEnv(originalEnv);
            if (root) await rm(root, { recursive: true, force: true });
        }
    });

    async function explainPgTriggerQueries(label: string, statements: readonly DriverStatement[]) {
        const triggerSelects = statements.filter(
            stmt => /^\s*SELECT\b/i.test(stmt.query) && stmt.query.includes('"AutomationTrigger"'),
        );
        expect(triggerSelects.length, `${label}: expected at least one AutomationTrigger SELECT`).toBeGreaterThan(0);

        const summary: Array<{ query: string; triggerNodes: Array<{ nodeType: string; indexName?: string; relation?: string }> }> = [];
        for (const stmt of triggerSelects) {
            const explained = await db.$queryRawUnsafe<Array<{ 'QUERY PLAN': Array<{ Plan: PlanNode }> }>>(
                `EXPLAIN (FORMAT JSON) ${stmt.query}`,
                ...stmt.params,
            );
            const nodes = collectPlanNodes(explained[0]!['QUERY PLAN'][0]!.Plan);
            const triggerNodes = nodes
                .filter(node => node['Relation Name'] === 'AutomationTrigger' || (node['Index Name']?.startsWith('AutomationTrigger') ?? false))
                .map(node => ({
                    nodeType: node['Node Type'],
                    ...(node['Index Name'] ? { indexName: node['Index Name'] } : {}),
                    ...(node['Relation Name'] ? { relation: node['Relation Name'] } : {}),
                }));
            summary.push({ query: stmt.query, triggerNodes });
        }
        console.log(`[W93-S5 PGlite EXPLAIN] ${label}:`, JSON.stringify(summary, null, 2));
        return summary;
    }

    it('uses zero Seq Scan on AutomationTrigger in PostgreSQL EXPLAIN and matches the original OR set exactly', async () => {
        const primaryAcc = await db.account.create({ data: { encryptionMode: 'plain' } });
        const primaryMachine = await db.machine.create({ data: { id: randomUUID(), accountId: primaryAcc.id, metadata: '{}' } });
        const primaryRecipe = makePlainRecipe(primaryMachine.id);

        // Seed 1500 unrelated triggers across 25 noise accounts (mix of scalar subjects + broad null-subject rows)
        // so PostgreSQL cost statistics reflect a realistic multi-tenant table where index scans dominate Seq Scan.
        const noiseAccounts: string[] = [];
        for (let i = 0; i < 25; i++) {
            const acc = await db.account.create({ data: { encryptionMode: 'plain' } });
            noiseAccounts.push(acc.id);
        }
        const noiseAutomations: Prisma.AutomationCreateManyInput[] = [];
        const noiseTriggers: Prisma.AutomationTriggerCreateManyInput[] = [];
        const baseLifecycle: AutomationSessionLifecycleTrigger = {
            kind: 'sessionLifecycle',
            events: ['parentTurnCompleted'],
            policy: { kind: 'everyMatch' },
        };
        const broadEncoded = encodeAutomationSessionLifecycleConfiguration(
            projectAutomationSessionLifecycleStructuralTrigger(baseLifecycle),
        );
        for (let i = 0; i < 1500; i++) {
            const autoId = `noise-auto-${String(i).padStart(4, '0')}`;
            // Split noise IDs before ('a-noise-') and after ('z-noise-') the target 'pg-*' IDs so both
            // initial and continuation (id > cursor) queries span realistic multi-tenant key ranges.
            const trigId = `${i % 2 === 0 ? 'a' : 'z'}-noise-trig-${String(i).padStart(4, '0')}`;
            const mode = i % 3;
            noiseAutomations.push({
                id: autoId,
                accountId: noiseAccounts[i % noiseAccounts.length]!,
                name: `noise-${i}`,
                enabled: true,
                targetType: 'new_session',
                templateCiphertext: primaryRecipe,
                templateVersion: 1,
                scopeSessionId: mode === 2 ? `noise-sess-${i}` : null,
            });
            if (mode === 0) {
                const subj: AutomationSubjectV1 = { kind: 'session', serverId: SERVER_ID, sessionId: `noise-sess-${i}` };
                noiseTriggers.push({
                    id: trigId,
                    automationId: autoId,
                    kind: 'sessionLifecycle',
                    enabled: true,
                    revision: 1,
                    ...broadEncoded,
                    subjectKind: subj.kind,
                    subjectKey: automationSubjectKeyV1(subj),
                    definitionEnvelope: '{"v":1,"t":"plain"}',
                });
            } else if (mode === 1) {
                noiseTriggers.push({
                    id: trigId,
                    automationId: autoId,
                    kind: 'sessionLifecycle',
                    enabled: true,
                    revision: 1,
                    ...broadEncoded,
                    subjectKind: null,
                    subjectKey: null,
                    definitionEnvelope: '{"v":1,"t":"plain"}',
                });
            } else {
                noiseTriggers.push({
                    id: trigId,
                    automationId: autoId,
                    kind: 'schedule',
                    enabled: true,
                    scheduleKind: 'interval',
                    everyMs: 60_000,
                    subjectKind: null,
                    subjectKey: null,
                    revision: 1,
                });
            }
        }
        await db.automation.createMany({ data: noiseAutomations });
        await db.automationTrigger.createMany({ data: noiseTriggers });

        const sessionId = randomUUID();
        const projectKey = `pg-proj-${randomUUID().slice(0, 8)}`;
        const sourceSession = await db.session.create({
            data: {
                id: sessionId,
                accountId: primaryAcc.id,
                tag: randomUUID(),
                encryptionMode: 'plain',
                metadata: '{}',
                projectKey,
                runtimeMachineTarget: {
                    homeId: SERVER_ID,
                    sessionId,
                    accountId: primaryAcc.id,
                    machineId: primaryMachine.id,
                    installationId: 'inst-pg',
                },
            },
        });
        const sessionSubject: NonNullable<AutomationSessionLifecycleTrigger['subject']> = { kind: 'session', serverId: SERVER_ID, sessionId };
        const projectSubject: NonNullable<AutomationSessionLifecycleTrigger['subject']> = { kind: 'project', serverId: SERVER_ID, projectKey };
        const machineSubject: NonNullable<AutomationSessionLifecycleTrigger['subject']> = { kind: 'machine', serverId: SERVER_ID, machineId: primaryMachine.id };

        const createTargetTrigger = async (opts: Readonly<{
            id: string;
            subject?: AutomationSessionLifecycleTrigger['subject'];
            scopeSessionId?: string | null;
            kind?: 'sessionLifecycle' | 'schedule';
        }>) => {
            const auto = await db.automation.create({
                data: {
                    accountId: primaryAcc.id,
                    name: opts.id,
                    enabled: true,
                    scopeSessionId: opts.scopeSessionId ?? null,
                    targetType: 'new_session',
                    templateCiphertext: primaryRecipe,
                    templateVersion: 1,
                },
            });
            if (opts.kind === 'schedule') {
                await db.automationTrigger.create({
                    data: {
                        id: opts.id,
                        automationId: auto.id,
                        kind: 'schedule',
                        enabled: true,
                        scheduleKind: 'interval',
                        everyMs: 60_000,
                        subjectKind: null,
                        subjectKey: null,
                        revision: 1,
                    },
                });
                return;
            }
            const def: AutomationSessionLifecycleTrigger = opts.subject ? { ...baseLifecycle, subject: opts.subject } : baseLifecycle;
            await db.automationTrigger.create({
                data: {
                    id: opts.id,
                    automationId: auto.id,
                    kind: 'sessionLifecycle',
                    enabled: true,
                    revision: 1,
                    ...encodeAutomationSessionLifecycleConfiguration(projectAutomationSessionLifecycleStructuralTrigger(def)),
                    definitionEnvelope: JSON.stringify(sealAutomationTriggerDefinitionStoredEnvelopeV1({
                        mode: 'plain',
                        binding: { v: 1, automationId: auto.id, triggerId: AutomationTriggerIdSchema.parse(opts.id), triggerRevision: 1, triggerKind: 'sessionLifecycle' },
                        definition: def,
                    })),
                },
            });
        };

        await createTargetTrigger({ id: 'pg-01-direct-session', subject: sessionSubject });
        await createTargetTrigger({ id: 'pg-02-context-project', subject: projectSubject });
        await createTargetTrigger({ id: 'pg-03-context-machine', subject: machineSubject });
        await createTargetTrigger({ id: 'pg-04-broad-account' });
        await createTargetTrigger({ id: 'pg-05-lifetime-schedule', scopeSessionId: sessionId, kind: 'schedule' });
        await createTargetTrigger({ id: 'pg-06-overlap-scalar-lifetime', subject: sessionSubject, scopeSessionId: sessionId });

        await db.$executeRawUnsafe('VACUUM ANALYZE "Automation"');
        await db.$executeRawUnsafe('VACUUM ANALYZE "AutomationTrigger"');

        // 1. readAutomationSessionLifecycleCandidatesInTx
        const sourceFacts: AutomationSessionLifecycleSourceFacts = sourceSession;
        captured.length = 0;
        captureActive = true;
        let prepared: Awaited<ReturnType<typeof readAutomationSessionLifecycleCandidatesInTx>>;
        try {
            prepared = await inTx(tx => readAutomationSessionLifecycleCandidatesInTx(tx, [sourceFacts]));
        } finally {
            captureActive = false;
        }
        const lifecycleStmts = [...captured];
        expect(prepared[0]!.rows.map(r => r.id)).toEqual([
            'pg-01-direct-session',
            'pg-02-context-project',
            'pg-03-context-machine',
            'pg-04-broad-account',
            'pg-06-overlap-scalar-lifetime',
        ]);

        const lifecyclePlans = await explainPgTriggerQueries('readAutomationSessionLifecycleCandidatesInTx', lifecycleStmts);

        // 2. listAutomationAttachedTriggers
        captured.length = 0;
        captureActive = true;
        let attachedPage: Awaited<ReturnType<typeof listAutomationAttachedTriggers>>;
        try {
            attachedPage = await listAutomationAttachedTriggers({
                accountId: primaryAcc.id,
                subject: sessionSubject,
                contextSubjects: [sessionSubject, projectSubject, machineSubject],
            });
        } finally {
            captureActive = false;
        }
        const attachedStmts = [...captured];
        expect(attachedPage.attached.map(r => r.triggerId)).toEqual([
            'pg-01-direct-session',
            'pg-02-context-project',
            'pg-03-context-machine',
            'pg-04-broad-account',
            'pg-05-lifetime-schedule',
            'pg-06-overlap-scalar-lifetime',
        ]);

        const attachedPlans = await explainPgTriggerQueries('listAutomationAttachedTriggers', attachedStmts);

        // 3. listAutomationAttachedTriggers continuation page (limit: 3, cursor !== null) EXPLAIN
        captured.length = 0;
        captureActive = true;
        let contPage: Awaited<ReturnType<typeof listAutomationAttachedTriggers>>;
        try {
            contPage = await listAutomationAttachedTriggers({
                accountId: primaryAcc.id,
                subject: sessionSubject,
                contextSubjects: [sessionSubject, projectSubject, machineSubject],
                limit: 3,
                cursor: 'pg-02-context-project',
            });
        } finally {
            captureActive = false;
        }
        const contStmts = [...captured];
        expect(contPage.attached.map(r => r.triggerId)).toEqual([
            'pg-03-context-machine',
            'pg-04-broad-account',
            'pg-05-lifetime-schedule',
        ]);
        expect(contPage.nextCursor).toBe('pg-05-lifetime-schedule');
        const contPlans = await explainPgTriggerQueries('listAutomationAttachedTriggers (continuation)', contStmts);

        for (const [label, plans] of [
            ['readAutomationSessionLifecycleCandidatesInTx', lifecyclePlans],
            ['listAutomationAttachedTriggers', attachedPlans],
            ['listAutomationAttachedTriggers (continuation)', contPlans],
        ] as const) {
            for (const plan of plans) {
                expect(
                    plan.triggerNodes.some(n => n.nodeType === 'Seq Scan'),
                    `[${label}] Unexpected Seq Scan on AutomationTrigger:\n${plan.query}\n${JSON.stringify(plan.triggerNodes)}`,
                ).toBe(false);
                expect(
                    plan.triggerNodes.some(n => n.indexName === 'AutomationTrigger_schedule_due_idx'),
                    `[${label}] Unexpected full-kind AutomationTrigger_schedule_due_idx scan:\n${plan.query}\n${JSON.stringify(plan.triggerNodes)}`,
                ).toBe(false);
                expect(
                    plan.triggerNodes.some(n => n.indexName === 'AutomationTrigger_pkey'),
                    `[${label}] Unexpected full-table AutomationTrigger_pkey scan:\n${plan.query}\n${JSON.stringify(plan.triggerNodes)}`,
                ).toBe(false);
                expect(
                    plan.triggerNodes.some(
                        n => /Index/.test(n.nodeType)
                            && (n.indexName === 'AutomationTrigger_subject_lookup_idx'
                                || n.indexName === 'AutomationTrigger_automationId_enabled_updatedAt_idx'),
                    ),
                    `[${label}] Expected scoped subject/automation index scan on AutomationTrigger:\n${plan.query}\n${JSON.stringify(plan.triggerNodes)}`,
                ).toBe(true);
            }
        }

        // 4. Selective-empty PostgreSQL check: Account owns 400 live non-matching triggers (> 4x default limit)
        // with non-null envelopes in the multi-tenant table; PG uses scoped index scans and returns 0 rows in 1 broad query.
        const emptyAcc = await db.account.create({ data: { encryptionMode: 'plain' } });
        const emptyMachine = await db.machine.create({ data: { id: randomUUID(), accountId: emptyAcc.id, metadata: '{}' } });
        const emptyRecipe = makePlainRecipe(emptyMachine.id);
        const emptySessionId = randomUUID();
        const emptySession = await db.session.create({
            data: {
                id: emptySessionId,
                accountId: emptyAcc.id,
                tag: randomUUID(),
                encryptionMode: 'plain',
                metadata: '{}',
                projectKey: `pg-empty-proj-${randomUUID().slice(0, 8)}`,
                runtimeMachineTarget: {
                    homeId: SERVER_ID,
                    sessionId: emptySessionId,
                    accountId: emptyAcc.id,
                    machineId: emptyMachine.id,
                    installationId: 'inst-pg-empty',
                },
            },
        });
        const emptyBroadAuto = await db.automation.create({
            data: {
                accountId: emptyAcc.id,
                name: 'pg-selective-empty-broad',
                enabled: true,
                scopeSessionId: null,
                targetType: 'new_session',
                templateCiphertext: emptyRecipe,
                templateVersion: 1,
            },
        });
        await db.automationTrigger.createMany({
            data: Array.from({ length: 400 }, (_, i) => {
                const otherSubj: AutomationSubjectV1 = { kind: 'session', serverId: SERVER_ID, sessionId: `pg-other-${i}` };
                return {
                    id: `pg-se-${String(i).padStart(4, '0')}`,
                    automationId: emptyBroadAuto.id,
                    kind: 'pluginEvent' as const,
                    enabled: true,
                    revision: 1,
                    eventPluginId: 'plug.pg',
                    eventLocalId: 'ev.pg',
                    sourceSelectorId: 'sel-pg',
                    sourceContractVersion: 1,
                    observationTransport: 'checkpointedPull' as const,
                    subjectKind: otherSubj.kind,
                    subjectKey: automationSubjectKeyV1(otherSubj),
                    definitionEnvelope: '{"v":1,"t":"plain"}',
                };
            }),
        });
        await db.$executeRawUnsafe('VACUUM ANALYZE "Automation"');
        await db.$executeRawUnsafe('VACUUM ANALYZE "AutomationTrigger"');

        captured.length = 0;
        captureActive = true;
        let emptyAttached: Awaited<ReturnType<typeof listAutomationAttachedTriggers>>;
        try {
            emptyAttached = await listAutomationAttachedTriggers({
                accountId: emptyAcc.id,
                subject: { kind: 'session', serverId: SERVER_ID, sessionId: emptySessionId },
            });
        } finally {
            captureActive = false;
        }
        const emptyAttachedStmts = [...captured];
        expect(emptyAttached.attached).toEqual([]);
        expect(emptyAttached.nextCursor).toBeNull();
        const emptyAttachedTriggerSelects = emptyAttachedStmts.filter(
            stmt => /^\s*SELECT\b/i.test(stmt.query) && stmt.query.includes('"AutomationTrigger"'),
        );
        // Exactly 1 scalar query + 1 broad query (0 extra pages walked!)
        expect(emptyAttachedTriggerSelects).toHaveLength(2);

        captured.length = 0;
        captureActive = true;
        let emptyLifecycle: Awaited<ReturnType<typeof readAutomationSessionLifecycleCandidatesInTx>>;
        try {
            emptyLifecycle = await inTx(tx => readAutomationSessionLifecycleCandidatesInTx(tx, [emptySession]));
        } finally {
            captureActive = false;
        }
        const emptyLifecycleStmts = [...captured];
        expect(emptyLifecycle[0]!.rows).toEqual([]);

        const emptyAttachedPlans = await explainPgTriggerQueries('listAutomationAttachedTriggers (selective-empty)', emptyAttachedStmts);
        const emptyLifecyclePlans = await explainPgTriggerQueries('readAutomationSessionLifecycleCandidatesInTx (selective-empty)', emptyLifecycleStmts);
        for (const [label, plans] of [
            ['listAutomationAttachedTriggers (selective-empty)', emptyAttachedPlans],
            ['readAutomationSessionLifecycleCandidatesInTx (selective-empty)', emptyLifecyclePlans],
        ] as const) {
            for (const plan of plans) {
                expect(
                    plan.triggerNodes.some(n => n.nodeType === 'Seq Scan'),
                    `[${label}] Unexpected Seq Scan on AutomationTrigger:\n${plan.query}\n${JSON.stringify(plan.triggerNodes)}`,
                ).toBe(false);
                expect(
                    plan.triggerNodes.some(n => n.indexName === 'AutomationTrigger_pkey'),
                    `[${label}] Unexpected full-table AutomationTrigger_pkey scan:\n${plan.query}\n${JSON.stringify(plan.triggerNodes)}`,
                ).toBe(false);
                expect(
                    plan.triggerNodes.some(
                        n => /Index/.test(n.nodeType)
                            && (n.indexName === 'AutomationTrigger_subject_lookup_idx'
                                || n.indexName === 'AutomationTrigger_automationId_enabled_updatedAt_idx'),
                    ),
                    `[${label}] Expected scoped subject/automation index scan on AutomationTrigger:\n${plan.query}\n${JSON.stringify(plan.triggerNodes)}`,
                ).toBe(true);
            }
        }
    });
});
