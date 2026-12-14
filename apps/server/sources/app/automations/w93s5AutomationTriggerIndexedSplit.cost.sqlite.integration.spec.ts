import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Prisma } from '@prisma/client';
import * as privacyKit from 'privacy-kit';
import { encodePlainMachineStoredContent, MACHINE_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol/machines/machineStoredContent';
import {
    ARTIFACT_PLAIN_DATA_KEY_MARKER,
    encodePlainArtifactStoredContent,
} from '@happier-dev/protocol/storage/artifactStoredContent';
import {
    projectAutomationSessionLifecycleStructuralTrigger,
    type AutomationSessionLifecycleTrigger,
} from '@happier-dev/protocol/automations/automationTriggerDefinition';
import { sealAutomationTriggerDefinitionStoredEnvelopeV1 } from '@happier-dev/protocol/automations/automationTriggerDefinitionStoredContent';
import { AutomationTriggerIdSchema } from '@happier-dev/protocol/automations/automationTriggerIdentity';
import { serializeAutomationStoredDefinitionExecutionRecipeV1 } from '@happier-dev/protocol/automations/automationRunExecutionRecipeV1';
import { AUTOMATION_V3_DEFINITION_LIST_MAX_ITEMS } from '@happier-dev/protocol/automations/automationApiV3';
import { automationSubjectKeyV1, type AutomationSubjectV1 } from '@happier-dev/protocol/automations/automationSubjectV1';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { SqliteDriverAdapterFactory } from '@/storage/sqliteDriverAdapter';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { observeSqliteRequests } from '@/testkit/observeSqliteRequests';
import { createPresentUserSessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication.testkit';
import { createArtifact } from '@/app/artifacts/artifactWriteService';
import { createDeploymentEnvironmentInTx } from '@/app/deployments/deploymentEnvironmentService';
import { createProjectSourceInTx } from '@/app/projects/sources/projectSourceService';
import { createDeploymentEnvironmentV1 } from '@happier-dev/deployments/testing/v1';
import { encodeAutomationSessionLifecycleConfiguration } from './automationSessionLifecycleConfigurationCodec';
import {
    projectAutomationSessionLifecycleSourceSubjects,
    readAutomationSessionLifecycleCandidatesInTx,
    type AutomationSessionLifecycleSourceFacts,
} from './automationSessionLifecycleSubjects';
import { listAutomationAttachedTriggers } from './automationAttachedTriggerQuery';

const SERVER_ID = 'srv_w93s5_000000000000000000000000';

type CapturedSql = Readonly<{ query: string; params: readonly unknown[]; rowCount: number }>;
type SqliteExplainRow = Readonly<{ id: number; parent: number; notused: number; detail: string }>;

function makePlainRecipe(machineId: string): string {
    const recipe = serializeAutomationStoredDefinitionExecutionRecipeV1({
        v: 1,
        templateVersion: 1,
        template: { t: 'plain', v: { v: 1, prompt: 'W93-S5 test habit' } },
        triggerEvidence: null,
        target: {
            kind: 'newSession',
            spawn: {
                executionTarget: { serverId: SERVER_ID, machineId },
                directory: { kind: 'path', path: '/tmp/w93s5' },
                agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
            },
        },
    });
    if (recipe.kind !== 'available') throw new Error(recipe.kind);
    return recipe.serialized;
}

describe('W93-S5 AutomationTrigger indexed split — SQLite EXPLAIN QUERY PLAN & set-equivalence', () => {
    let harness: LightSqliteHarness;
    const capturedSql: CapturedSql[] = [];
    let captureActive = false;
    let connectSpy: ReturnType<typeof vi.spyOn> | undefined;

    beforeAll(async () => {
        const originalConnect = SqliteDriverAdapterFactory.prototype.connect;
        connectSpy = vi.spyOn(SqliteDriverAdapterFactory.prototype, 'connect')
            .mockImplementation(async function (this: SqliteDriverAdapterFactory) {
                const adapter = await originalConnect.call(this);
                const record = (q: { sql: string; args: readonly unknown[] }, rowCount: number) => {
                    if (captureActive) {
                        capturedSql.push({ query: q.sql, params: [...q.args], rowCount });
                    }
                };
                const origQueryRaw = adapter.queryRaw.bind(adapter);
                adapter.queryRaw = async (q) => {
                    const res = await origQueryRaw(q);
                    record(q, res.rows.length);
                    return res;
                };
                const origStartTx = adapter.startTransaction.bind(adapter);
                adapter.startTransaction = async (isolationLevel) => {
                    const tx = await origStartTx(isolationLevel);
                    const origTxQueryRaw = tx.queryRaw.bind(tx);
                    tx.queryRaw = async (q) => {
                        const res = await origTxQueryRaw(q);
                        record(q, res.rows.length);
                        return res;
                    };
                    return tx;
                };
                return adapter;
            });

        harness = await createLightSqliteHarness({
            tempDirPrefix: 'happier-w93s5-sqlite-',
            initAuth: false,
            initEncrypt: true,
            initFiles: false,
            env: { HAPPIER_SERVER_IDENTITY_ID: SERVER_ID },
        });
    }, 120_000);

    beforeEach(() => {
        harness.resetEnv({ HAPPIER_SERVER_IDENTITY_ID: SERVER_ID });
        capturedSql.length = 0;
        captureActive = false;
    });

    afterAll(async () => {
        connectSpy?.mockRestore();
        if (harness) await harness.close();
    });

    async function explainAutomationTriggerQueries(label: string, queries: readonly CapturedSql[]) {
        const triggerSelects = queries.filter(
            stmt => /^\s*SELECT\b/i.test(stmt.query) && /[`"]?AutomationTrigger[`"]?/i.test(stmt.query),
        );
        expect(triggerSelects.length, `${label}: expected at least one AutomationTrigger SELECT`).toBeGreaterThan(0);

        const plans: Array<{ query: string; details: string[] }> = [];
        for (const stmt of triggerSelects) {
            const rows = await db.$queryRawUnsafe<SqliteExplainRow[]>(
                `EXPLAIN QUERY PLAN ${stmt.query}`,
                ...stmt.params,
            );
            const details = rows.map(row => row.detail);
            plans.push({ query: stmt.query, details });
        }
        console.log(`[W93-S5 SQLite EXPLAIN] ${label}:`, JSON.stringify(plans, null, 2));
        return plans;
    }

    async function createAccountWithMachine() {
        const account = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const machine = await db.machine.create({ data: { id: randomUUID(), accountId: account.id, metadata: '{}' } });
        return { accountId: account.id, machineId: machine.id, recipe: makePlainRecipe(machine.id) };
    }

    async function createLifecycleTrigger(params: Readonly<{
        id?: string;
        accountId: string;
        recipe: string;
        definition: AutomationSessionLifecycleTrigger;
        scopeSessionId?: string | null;
        workflowDefinitionId?: string | null;
        automationEnabled?: boolean;
        triggerEnabled?: boolean;
        deletedTrigger?: boolean;
        deletedAutomation?: boolean;
        legacyEnvelope?: boolean;
        consentForAutomationId?: string | null;
        reachesOthers?: boolean;
    }>) {
        const automation = await db.automation.create({
            data: {
                accountId: params.accountId,
                name: `w93s5-auto-${randomUUID().slice(0, 8)}`,
                enabled: params.automationEnabled ?? true,
                deletedAt: params.deletedAutomation ? new Date() : null,
                scopeSessionId: params.scopeSessionId ?? null,
                workflowDefinitionId: params.workflowDefinitionId ?? null,
                targetType: 'new_session',
                templateCiphertext: params.recipe,
                templateVersion: 1,
            },
        });
        const id = params.id ?? randomUUID();
        if (params.deletedTrigger) {
            const trigger = await db.automationTrigger.create({
                data: {
                    id,
                    automationId: automation.id,
                    kind: 'sessionLifecycle',
                    enabled: false,
                    deletedAt: new Date(),
                    revision: 1,
                },
            });
            return { automation, trigger };
        }
        const encoded = encodeAutomationSessionLifecycleConfiguration(
            projectAutomationSessionLifecycleStructuralTrigger(params.definition),
        );
        const trigger = await db.automationTrigger.create({
            data: {
                id,
                automationId: automation.id,
                kind: 'sessionLifecycle',
                enabled: params.triggerEnabled ?? true,
                deletedAt: null,
                consentForAutomationId: params.consentForAutomationId ?? null,
                reachesOthers: params.reachesOthers ?? false,
                revision: 1,
                ...encoded,
                definitionEnvelope: params.legacyEnvelope
                    ? null
                    : JSON.stringify(
                        sealAutomationTriggerDefinitionStoredEnvelopeV1({
                            mode: 'plain',
                            binding: {
                                v: 1,
                                automationId: automation.id,
                                triggerId: AutomationTriggerIdSchema.parse(id),
                                triggerRevision: 1,
                                triggerKind: 'sessionLifecycle',
                            },
                            definition: params.definition,
                        }),
                    ),
            },
        });
        return { automation, trigger };
    }

    async function createScheduleTrigger(params: Readonly<{
        id?: string;
        accountId: string;
        recipe: string;
        scopeSessionId?: string | null;
        subject?: AutomationSubjectV1 | null;
        deploymentEnvironmentId?: string;
        deletedTrigger?: boolean;
        deletedAutomation?: boolean;
        consentForAutomationId?: string | null;
    }>) {
        const automation = await db.automation.create({
            data: {
                accountId: params.accountId,
                name: `w93s5-sched-${randomUUID().slice(0, 8)}`,
                enabled: true,
                deletedAt: params.deletedAutomation ? new Date() : null,
                scopeSessionId: params.scopeSessionId ?? null,
                deploymentEnvironmentId: params.deploymentEnvironmentId,
                targetType: 'new_session',
                templateCiphertext: params.recipe,
                templateVersion: 1,
            },
        });
        const id = params.id ?? randomUUID();
        const trigger = await db.automationTrigger.create({
            data: {
                id,
                automationId: automation.id,
                kind: 'schedule',
                enabled: true,
                deletedAt: params.deletedTrigger ? new Date() : null,
                consentForAutomationId: params.consentForAutomationId ?? null,
                scheduleKind: 'interval',
                everyMs: 60_000,
                subjectKind: params.subject?.kind ?? null,
                subjectKey: params.subject ? automationSubjectKeyV1(params.subject) : null,
                revision: 1,
            },
        });
        return { automation, trigger };
    }

    async function seedUnrelatedNoise(count: number) {
        const noiseAccounts: Array<{ accountId: string; recipe: string }> = [];
        for (let i = 0; i < 10; i++) {
            const acc = await createAccountWithMachine();
            noiseAccounts.push({ accountId: acc.accountId, recipe: acc.recipe });
        }
        for (let i = 0; i < count; i++) {
            const owner = noiseAccounts[i % noiseAccounts.length]!;
            const mode = i % 3;
            const automation = await db.automation.create({
                data: {
                    accountId: owner.accountId,
                    name: `noise-${i}`,
                    enabled: true,
                    targetType: 'new_session',
                    templateCiphertext: owner.recipe,
                    templateVersion: 1,
                    scopeSessionId: mode === 2 ? `noise-session-${i}` : null,
                },
            });
            if (mode === 0) {
                const subj: AutomationSubjectV1 = { kind: 'session', serverId: SERVER_ID, sessionId: `noise-sess-${i}` };
                const def: AutomationSessionLifecycleTrigger = {
                    kind: 'sessionLifecycle',
                    subject: subj,
                    events: ['parentTurnCompleted'],
                    policy: { kind: 'everyMatch' },
                };
                const id = randomUUID();
                await db.automationTrigger.create({
                    data: {
                        id,
                        automationId: automation.id,
                        kind: 'sessionLifecycle',
                        enabled: true,
                        revision: 1,
                        ...encodeAutomationSessionLifecycleConfiguration(
                            projectAutomationSessionLifecycleStructuralTrigger(def),
                        ),
                        definitionEnvelope: JSON.stringify(
                            sealAutomationTriggerDefinitionStoredEnvelopeV1({
                                mode: 'plain',
                                binding: { v: 1, automationId: automation.id, triggerId: AutomationTriggerIdSchema.parse(id), triggerRevision: 1, triggerKind: 'sessionLifecycle' },
                                definition: def,
                            }),
                        ),
                    },
                });
            } else if (mode === 1) {
                const def: AutomationSessionLifecycleTrigger = {
                    kind: 'sessionLifecycle',
                    events: ['parentTurnCompleted'],
                    policy: { kind: 'everyMatch' },
                };
                const id = randomUUID();
                await db.automationTrigger.create({
                    data: {
                        id,
                        automationId: automation.id,
                        kind: 'sessionLifecycle',
                        enabled: true,
                        revision: 1,
                        ...encodeAutomationSessionLifecycleConfiguration(
                            projectAutomationSessionLifecycleStructuralTrigger(def),
                        ),
                        definitionEnvelope: JSON.stringify(
                            sealAutomationTriggerDefinitionStoredEnvelopeV1({
                                mode: 'plain',
                                binding: { v: 1, automationId: automation.id, triggerId: AutomationTriggerIdSchema.parse(id), triggerRevision: 1, triggerKind: 'sessionLifecycle' },
                                definition: def,
                            }),
                        ),
                    },
                });
            } else {
                await db.automationTrigger.create({
                    data: {
                        id: randomUUID(),
                        automationId: automation.id,
                        kind: 'schedule',
                        enabled: true,
                        scheduleKind: 'interval',
                        everyMs: 60_000,
                        subjectKind: null,
                        subjectKey: null,
                        revision: 1,
                    },
                });
            }
        }
    }

    it('eliminates SCAN AutomationTrigger in SQLite EXPLAIN QUERY PLAN and proves exact set-equivalence, dedup, sequential tx execution, and cursor pagination', async () => {
        await seedUnrelatedNoise(240);

        const primary = await createAccountWithMachine();
        const sharedViewer = await createAccountWithMachine();
        const stranger = await createAccountWithMachine();

        const sessionId = randomUUID();
        const siblingSessionId = randomUUID();
        const projectKey = `proj-w93s5-${randomUUID().slice(0, 8)}`;

        const sessionRow = await db.session.create({
            data: {
                id: sessionId,
                accountId: primary.accountId,
                tag: randomUUID(),
                encryptionMode: 'plain',
                metadata: '{}',
                projectKey,
                runtimeMachineTarget: {
                    homeId: SERVER_ID,
                    sessionId,
                    accountId: primary.accountId,
                    machineId: primary.machineId,
                    installationId: 'inst-w93s5',
                },
            },
        });
        const siblingSessionRow = await db.session.create({
            data: {
                id: siblingSessionId,
                accountId: primary.accountId,
                tag: randomUUID(),
                encryptionMode: 'plain',
                metadata: '{}',
                projectKey,
                runtimeMachineTarget: {
                    homeId: SERVER_ID,
                    sessionId: siblingSessionId,
                    accountId: primary.accountId,
                    machineId: primary.machineId,
                    installationId: 'inst-w93s5',
                },
            },
        });
        await db.sessionGrant.create({
            data: {
                principalKind: 'account',
                sessionId: sessionRow.id,
                accountId: sharedViewer.accountId,
                createdByAccountId: primary.accountId,
                accessLevel: 'view',
            },
        });

        const sessionSubject: AutomationSubjectV1 = { kind: 'session', serverId: SERVER_ID, sessionId: sessionRow.id };
        const projectSubject: AutomationSubjectV1 = { kind: 'project', serverId: SERVER_ID, projectKey };
        const machineSubject: AutomationSubjectV1 = { kind: 'machine', serverId: SERVER_ID, machineId: primary.machineId };

        // Shared workflow artifact from stranger visible to primary + unshared artifact for skippedNotSharedCount
        const makeWorkflowArtifact = async (ownerId: string, grantedTo?: string) => {
            const artifact = await db.artifact.create({
                data: {
                    id: randomUUID(),
                    accountId: ownerId,
                    header: new Uint8Array(privacyKit.decodeBase64(encodePlainArtifactStoredContent({ kind: 'workflow-definition.v1' }))),
                    body: new Uint8Array(privacyKit.decodeBase64(encodePlainArtifactStoredContent({}))),
                    dataEncryptionKey: new Uint8Array(privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER)),
                },
            });
            if (grantedTo) {
                await db.artifactGrant.create({
                    data: {
                        principalKind: 'account',
                        artifactId: artifact.id,
                        accountId: grantedTo,
                        accessLevel: 'view',
                        createdByAccountId: ownerId,
                    },
                });
            }
            return artifact.id;
        };
        const sharedWorkflowDefId = await makeWorkflowArtifact(stranger.accountId, primary.accountId);
        const privateWorkflowDefId = await makeWorkflowArtifact(stranger.accountId);

        const baseLifecycle = { kind: 'sessionLifecycle' as const, events: ['parentTurnCompleted' as const], policy: { kind: 'everyMatch' as const } };

        // Matching triggers covering every arm + overlap + disabled
        await createLifecycleTrigger({ id: 'tr-01-direct-session', accountId: primary.accountId, recipe: primary.recipe, definition: { ...baseLifecycle, subject: sessionSubject } });
        await createLifecycleTrigger({ id: 'tr-02-context-project', accountId: primary.accountId, recipe: primary.recipe, definition: { ...baseLifecycle, subject: projectSubject } });
        await createLifecycleTrigger({ id: 'tr-03-context-machine', accountId: primary.accountId, recipe: primary.recipe, definition: { ...baseLifecycle, subject: machineSubject } });
        await createLifecycleTrigger({ id: 'tr-04-broad-primary', accountId: primary.accountId, recipe: primary.recipe, definition: baseLifecycle });
        await createLifecycleTrigger({ id: 'tr-05-broad-viewer', accountId: sharedViewer.accountId, recipe: sharedViewer.recipe, definition: baseLifecycle });
        await createLifecycleTrigger({ id: 'tr-06-lifetime-lifecycle-nullsubj', accountId: primary.accountId, recipe: primary.recipe, definition: baseLifecycle, scopeSessionId: sessionRow.id });
        await createScheduleTrigger({ id: 'tr-07-lifetime-schedule-nullsubj', accountId: primary.accountId, recipe: primary.recipe, scopeSessionId: sessionRow.id });
        // Overlap: trigger has BOTH scalar session subject AND scopeSessionId === sessionRow.id
        await createLifecycleTrigger({ id: 'tr-08-overlap-scalar-and-lifetime', accountId: primary.accountId, recipe: primary.recipe, definition: { ...baseLifecycle, subject: sessionSubject }, scopeSessionId: sessionRow.id });
        // Disabled trigger and disabled automation (included in candidates & attached list)
        await createLifecycleTrigger({ id: 'tr-09-disabled-trigger', accountId: primary.accountId, recipe: primary.recipe, definition: baseLifecycle, triggerEnabled: false });
        await createLifecycleTrigger({ id: 'tr-10-disabled-auto', accountId: primary.accountId, recipe: primary.recipe, definition: { ...baseLifecycle, subject: sessionSubject }, automationEnabled: false });
        // Stranger shared & unshared triggers (machine subject is readable by primary so unshared stranger trigger increments skippedNotSharedCount)
        await createLifecycleTrigger({ id: 'tr-11-stranger-shared', accountId: stranger.accountId, recipe: stranger.recipe, definition: { ...baseLifecycle, subject: sessionSubject }, workflowDefinitionId: sharedWorkflowDefId, reachesOthers: true });
        await createLifecycleTrigger({ id: 'tr-12-stranger-unshared', accountId: stranger.accountId, recipe: stranger.recipe, definition: { ...baseLifecycle, subject: machineSubject }, workflowDefinitionId: privateWorkflowDefId, reachesOthers: true });

        // Exclusions: legacy envelope null, deleted trigger, deleted automation, consent trigger, other session lifetime, broad schedule, stranger broad
        await createLifecycleTrigger({ id: 'tr-ex-01-legacy-null-env', accountId: primary.accountId, recipe: primary.recipe, definition: baseLifecycle, legacyEnvelope: true });
        await createLifecycleTrigger({ id: 'tr-ex-02-deleted-trigger', accountId: primary.accountId, recipe: primary.recipe, definition: { ...baseLifecycle, subject: sessionSubject }, deletedTrigger: true });
        await createLifecycleTrigger({ id: 'tr-ex-03-deleted-auto', accountId: primary.accountId, recipe: primary.recipe, definition: baseLifecycle, deletedAutomation: true });
        // Valid consent trigger (kind: 'action' with consentFor* fields, attached to lifetime automation to prove consentForAutomationId: null filtering)
        const consentAuto = await db.automation.create({
            data: {
                accountId: primary.accountId,
                name: 'w93s5-consent-auto',
                enabled: true,
                scopeSessionId: sessionRow.id,
                targetType: 'new_session',
                templateCiphertext: primary.recipe,
                templateVersion: 1,
            },
        });
        await db.automationTrigger.create({
            data: {
                id: 'tr-ex-04-consent-trigger',
                automationId: consentAuto.id,
                kind: 'action',
                enabled: true,
                revision: 1,
                consentForAutomationId: 'other-auto-id',
                consentForTriggerId: 'other-trigger-id',
                consentedWorkflowRevision: 1,
            },
        });
        await createScheduleTrigger({ id: 'tr-ex-05-other-session-lifetime', accountId: primary.accountId, recipe: primary.recipe, scopeSessionId: siblingSessionRow.id });
        await createScheduleTrigger({ id: 'tr-ex-06-broad-schedule', accountId: primary.accountId, recipe: primary.recipe, scopeSessionId: null });
        await createLifecycleTrigger({ id: 'tr-ex-07-stranger-broad', accountId: stranger.accountId, recipe: stranger.recipe, definition: baseLifecycle });

        // --- 1. SQLite EXPLAIN + Set-Equivalence + Sequential Tx for readAutomationSessionLifecycleCandidatesInTx ---
        const sourceFacts: readonly AutomationSessionLifecycleSourceFacts[] = [sessionRow, siblingSessionRow];

        let activeTxOps = 0;
        let maxConcurrentTxOps = 0;
        const stopObserver = observeSqliteRequests({
            before: () => {
                activeTxOps += 1;
                maxConcurrentTxOps = Math.max(maxConcurrentTxOps, activeTxOps);
            },
            after: () => {
                activeTxOps -= 1;
            },
        });

        capturedSql.length = 0;
        captureActive = true;
        let splitPrepared: Awaited<ReturnType<typeof readAutomationSessionLifecycleCandidatesInTx>>;
        try {
            splitPrepared = await inTx(tx => readAutomationSessionLifecycleCandidatesInTx(tx, sourceFacts));
        } finally {
            captureActive = false;
            stopObserver();
        }
        const lifecycleQueries = [...capturedSql];

        // Prove ZERO concurrent queries inside tx (no Promise.all inside interactive Prisma tx)
        expect(maxConcurrentTxOps).toBe(1);

        // Exact reference original OR query for readAutomationSessionLifecycleCandidatesInTx
        const projectedSources = sourceFacts.map(s => projectAutomationSessionLifecycleSourceSubjects(SERVER_ID, s));
        const orSubjectPairs = [
            ...new Map(
                projectedSources.flatMap(s =>
                    s.contexts.map(c => {
                        const pair = { subjectKind: c.subject.kind, subjectKey: automationSubjectKeyV1(c.subject) };
                        return [JSON.stringify(pair), pair] as const;
                    }),
                ),
            ).values(),
        ];
        const audienceBySession = new Map<string, Set<string>>([
            [sessionRow.id, new Set([primary.accountId, sharedViewer.accountId])],
            [siblingSessionRow.id, new Set([primary.accountId])],
        ]);
        const allAudienceAccountIds = [primary.accountId, sharedViewer.accountId];
        const originalOrLifecycleRows = await db.automationTrigger.findMany({
            where: {
                kind: 'sessionLifecycle',
                deletedAt: null,
                definitionEnvelope: { not: null },
                automation: { deletedAt: null },
                OR: [
                    ...orSubjectPairs,
                    { subjectKind: null, subjectKey: null, automation: { accountId: { in: allAudienceAccountIds } } },
                ],
            },
            orderBy: { id: 'asc' },
            select: { id: true, subjectKind: true, subjectKey: true, automation: { select: { accountId: true } } },
        });
        for (let idx = 0; idx < projectedSources.length; idx++) {
            const source = projectedSources[idx]!;
            const expectedIds = originalOrLifecycleRows
                .filter(row => row.subjectKey === null
                    ? audienceBySession.get(source.sessionId)!.has(row.automation.accountId)
                    : source.contexts.some(c => c.subject.kind === row.subjectKind && automationSubjectKeyV1(c.subject) === row.subjectKey))
                .map(row => row.id);
            const actualIds = splitPrepared[idx]!.rows.map(row => row.id);
            expect(actualIds).toEqual(expectedIds);
            expect(new Set(actualIds).size).toBe(actualIds.length);
            expect(actualIds).toEqual([...actualIds].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)));
        }

        // Capture SQLite EXPLAIN QUERY PLAN for lifecycle candidates (asserted after attached-trigger plan so RED captures both)
        const lifecyclePlans = await explainAutomationTriggerQueries('readAutomationSessionLifecycleCandidatesInTx', lifecycleQueries);

        // --- 2. SQLite EXPLAIN + Set-Equivalence + Multi-Page Pagination for listAutomationAttachedTriggers ---
        capturedSql.length = 0;
        captureActive = true;
        let fullPage: Awaited<ReturnType<typeof listAutomationAttachedTriggers>>;
        try {
            fullPage = await listAutomationAttachedTriggers({
                accountId: primary.accountId,
                authentication: createPresentUserSessionAccessAuthentication(),
                subject: sessionSubject,
                contextSubjects: [sessionSubject, projectSubject, machineSubject, projectSubject],
            });
        } finally {
            captureActive = false;
        }
        const attachedQueries = [...capturedSql];

        // Exact reference original OR query for listAutomationAttachedTriggers
        const originalOrAttachedCandidates = await db.automationTrigger.findMany({
            where: {
                deletedAt: null,
                consentForAutomationId: null,
                automation: { deletedAt: null },
                OR: [
                    { subjectKind: sessionSubject.kind, subjectKey: automationSubjectKeyV1(sessionSubject) },
                    { subjectKind: projectSubject.kind, subjectKey: automationSubjectKeyV1(projectSubject) },
                    { subjectKind: machineSubject.kind, subjectKey: automationSubjectKeyV1(machineSubject) },
                    {
                        kind: 'sessionLifecycle',
                        subjectKind: null,
                        subjectKey: null,
                        definitionEnvelope: { not: null },
                        automation: { accountId: primary.accountId, scopeSessionId: null, deletedAt: null },
                    },
                    {
                        subjectKind: null,
                        subjectKey: null,
                        automation: { accountId: primary.accountId, scopeSessionId: sessionRow.id, deletedAt: null },
                    },
                ],
            },
            orderBy: { id: 'asc' },
            select: { id: true, reachesOthers: true, automation: { select: { accountId: true, workflowDefinitionId: true } } },
        });
        const expectedVisibleIds = originalOrAttachedCandidates
            .filter(row => row.automation.accountId === primary.accountId || row.automation.workflowDefinitionId === sharedWorkflowDefId)
            .map(row => row.id);
        const actualFullIds = fullPage.attached.map(row => row.triggerId);
        expect(actualFullIds).toEqual(expectedVisibleIds);
        expect(new Set(actualFullIds).size).toBe(actualFullIds.length);
        expect(fullPage.nextCursor).toBeNull();
        expect(fullPage.skippedNotSharedCount).toBe(1);

        // Multi-page keyset cursor pagination (limit: 3) returns exact same IDs, order, zero duplicates
        const paginatedIds: string[] = [];
        let cursor: string | null = null;
        let pageCount = 0;
        do {
            const p = await listAutomationAttachedTriggers({
                accountId: primary.accountId,
                subject: sessionSubject,
                contextSubjects: [sessionSubject, projectSubject, machineSubject],
                limit: 3,
                ...(cursor === null ? {} : { cursor }),
            });
            paginatedIds.push(...p.attached.map(r => r.triggerId));
            cursor = p.nextCursor;
            pageCount += 1;
            expect(pageCount).toBeLessThan(20);
        } while (cursor !== null);
        expect(paginatedIds).toEqual(expectedVisibleIds);
        expect(new Set(paginatedIds).size).toBe(paginatedIds.length);

        // Non-session subject & remote-server session subject parity
        const projectPage = await listAutomationAttachedTriggers({
            accountId: primary.accountId,
            subject: projectSubject,
        });
        expect(projectPage.attached.map(r => r.triggerId)).toEqual(['tr-02-context-project']);

        const remoteSessionPage = await listAutomationAttachedTriggers({
            accountId: primary.accountId,
            subject: { kind: 'session', serverId: 'srv_remote_other', sessionId: sessionRow.id },
        });
        // Remote server session has lifetimeSessionId === null, so only broad sessionLifecycle triggers (scopeSessionId: null) match
        expect(remoteSessionPage.attached.map(r => r.triggerId)).toEqual(['tr-04-broad-primary', 'tr-09-disabled-trigger']);

        // Assert SQLite EXPLAIN QUERY PLAN for BOTH lifecycle candidates and attached triggers uses only scoped indexes
        const attachedPlans = await explainAutomationTriggerQueries('listAutomationAttachedTriggers', attachedQueries);
        for (const [label, plans] of [
            ['readAutomationSessionLifecycleCandidatesInTx', lifecyclePlans],
            ['listAutomationAttachedTriggers', attachedPlans],
        ] as const) {
            for (const plan of plans) {
                expect(
                    plan.details.some(d => /\bSCAN\s+(?:TABLE\s+)?(?:main\.)?AutomationTrigger\b/i.test(d)),
                    `[${label}] Unexpected SCAN AutomationTrigger in:\n${plan.query}\n${plan.details.join('\n')}`,
                ).toBe(false);
                expect(
                    plan.details.some(d => /AutomationTrigger_schedule_due_idx/i.test(d)),
                    `[${label}] Unexpected full-kind AutomationTrigger_schedule_due_idx scan in:\n${plan.query}\n${plan.details.join('\n')}`,
                ).toBe(false);
                // Forbid unscoped consent index scan (consentForAutomationId IS NULL matches ~100% of triggers)
                expect(
                    plan.details.some(d => /AutomationTrigger_consent_lookup_idx\s*\(consentForAutomationId=\?\)/i.test(d)),
                    `[${label}] Unexpected unscoped AutomationTrigger_consent_lookup_idx scan in:\n${plan.query}\n${plan.details.join('\n')}`,
                ).toBe(false);
                // Forbid using subject_lookup_idx to scan all NULL-subject triggers across all tenants
                const isNullSubjectQuery = /`subjectKind`\s+IS\s+NULL/i.test(plan.query);
                if (isNullSubjectQuery) {
                    expect(
                        plan.details.some(d => /AutomationTrigger_subject_lookup_idx/i.test(d)),
                        `[${label}] Unexpected broad NULL-subject scan on AutomationTrigger_subject_lookup_idx in:\n${plan.query}\n${plan.details.join('\n')}`,
                    ).toBe(false);
                }
                expect(
                    plan.details.some(d =>
                        /\bSEARCH\s+(?:TABLE\s+)?(?:main\.)?AutomationTrigger\s+USING\s+INDEX\s+(?:AutomationTrigger_subject_lookup_idx|AutomationTrigger_automationId_enabled_updatedAt_idx|sqlite_autoindex_AutomationTrigger_1|AutomationTrigger_consent_lookup_idx\s*\(consentForAutomationId=\?\s+AND\s+consentForTriggerId=\?\))/i.test(d),
                    ),
                    `[${label}] Expected scoped subject/automation/pk index lookup on AutomationTrigger in:\n${plan.query}\n${plan.details.join('\n')}`,
                ).toBe(true);
            }
        }
    });

    it('preserves exact cursor pagination across the AUTOMATION_V3_DEFINITION_LIST_MAX_ITEMS batch boundary with interleaved scalar, broad, and lifetime triggers', async () => {
        const owner = await createAccountWithMachine();
        const sessionId = randomUUID();
        await db.session.create({
            data: { id: sessionId, accountId: owner.accountId, tag: randomUUID(), encryptionMode: 'plain', metadata: '{}' },
        });
        const sessionSubject: AutomationSubjectV1 = { kind: 'session', serverId: SERVER_ID, sessionId };
        const baseLifecycle = { kind: 'sessionLifecycle' as const, events: ['parentTurnCompleted' as const], policy: { kind: 'everyMatch' as const } };

        const total = AUTOMATION_V3_DEFINITION_LIST_MAX_ITEMS + 15; // 115 interleaved triggers across all 3 arms
        const expectedIds: string[] = [];
        const broadAuto = await db.automation.create({
            data: { accountId: owner.accountId, name: 'batch-broad', enabled: true, targetType: 'new_session', templateCiphertext: owner.recipe, templateVersion: 1 },
        });
        const lifetimeAuto = await db.automation.create({
            data: { accountId: owner.accountId, name: 'batch-lifetime', enabled: true, scopeSessionId: sessionId, targetType: 'new_session', templateCiphertext: owner.recipe, templateVersion: 1 },
        });
        const directAuto = await db.automation.create({
            data: { accountId: owner.accountId, name: 'batch-direct', enabled: true, targetType: 'new_session', templateCiphertext: owner.recipe, templateVersion: 1 },
        });

        const triggerRows: Prisma.AutomationTriggerCreateManyInput[] = [];
        for (let i = 0; i < total; i++) {
            const id = `batch-tr-${String(i).padStart(4, '0')}`;
            expectedIds.push(id);
            const arm = i % 3;
            if (arm === 0) {
                const def: AutomationSessionLifecycleTrigger = { ...baseLifecycle, subject: sessionSubject };
                triggerRows.push({
                    id,
                    automationId: directAuto.id,
                    kind: 'sessionLifecycle',
                    enabled: true,
                    revision: 1,
                    ...encodeAutomationSessionLifecycleConfiguration(projectAutomationSessionLifecycleStructuralTrigger(def)),
                    definitionEnvelope: JSON.stringify(sealAutomationTriggerDefinitionStoredEnvelopeV1({
                        mode: 'plain',
                        binding: { v: 1, automationId: directAuto.id, triggerId: AutomationTriggerIdSchema.parse(id), triggerRevision: 1, triggerKind: 'sessionLifecycle' },
                        definition: def,
                    })),
                });
            } else if (arm === 1) {
                triggerRows.push({
                    id,
                    automationId: broadAuto.id,
                    kind: 'sessionLifecycle',
                    enabled: true,
                    revision: 1,
                    ...encodeAutomationSessionLifecycleConfiguration(projectAutomationSessionLifecycleStructuralTrigger(baseLifecycle)),
                    definitionEnvelope: JSON.stringify(sealAutomationTriggerDefinitionStoredEnvelopeV1({
                        mode: 'plain',
                        binding: { v: 1, automationId: broadAuto.id, triggerId: AutomationTriggerIdSchema.parse(id), triggerRevision: 1, triggerKind: 'sessionLifecycle' },
                        definition: baseLifecycle,
                    })),
                });
            } else {
                triggerRows.push({
                    id,
                    automationId: lifetimeAuto.id,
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
        await db.automationTrigger.createMany({ data: triggerRows });

        const collected: string[] = [];
        let cursor: string | null = null;
        let pages = 0;
        do {
            const page = await listAutomationAttachedTriggers({
                accountId: owner.accountId,
                subject: sessionSubject,
                limit: 37,
                ...(cursor === null ? {} : { cursor }),
            });
            collected.push(...page.attached.map(r => r.triggerId));
            cursor = page.nextCursor;
            pages += 1;
            expect(pages).toBeLessThan(10);
        } while (cursor !== null);

        expect(collected).toEqual(expectedIds);
        expect(new Set(collected).size).toBe(total);
    });

    it('keeps broad and lifetime candidate SQL queries strictly DB-bounded (O(M) rows returned, never quadratic) across multi-page cursor walks and complete initial scans', async () => {
        const owner = await createAccountWithMachine();
        const sessionId = randomUUID();
        await db.session.create({
            data: { id: sessionId, accountId: owner.accountId, tag: randomUUID(), encryptionMode: 'plain', metadata: '{}' },
        });
        const sessionSubject: AutomationSubjectV1 = { kind: 'session', serverId: SERVER_ID, sessionId };
        const otherSessionSubject: AutomationSubjectV1 = { kind: 'session', serverId: SERVER_ID, sessionId: randomUUID() };
        const baseLifecycle: AutomationSessionLifecycleTrigger = {
            kind: 'sessionLifecycle',
            events: ['parentTurnCompleted'],
            policy: { kind: 'everyMatch' },
        };

        // 1. Broad branch: pure M = 200 eligible broad triggers walked with pageSize = 20 until terminal page
        const broadCount = 200;
        const broadPageSize = 20;
        const broadAuto = await db.automation.create({
            data: {
                accountId: owner.accountId,
                name: 'w93s5-v2-broad-bounded',
                enabled: true,
                scopeSessionId: null,
                targetType: 'new_session',
                templateCiphertext: owner.recipe,
                templateVersion: 1,
            },
        });
        const expectedBroadIds: string[] = [];
        const broadRows: Prisma.AutomationTriggerCreateManyInput[] = [];
        for (let i = 0; i < broadCount; i++) {
            const id = `b-elig-${String(i).padStart(4, '0')}`;
            expectedBroadIds.push(id);
            broadRows.push({
                id,
                automationId: broadAuto.id,
                kind: 'sessionLifecycle',
                enabled: true,
                revision: 1,
                ...encodeAutomationSessionLifecycleConfiguration(projectAutomationSessionLifecycleStructuralTrigger(baseLifecycle)),
                definitionEnvelope: JSON.stringify(sealAutomationTriggerDefinitionStoredEnvelopeV1({
                    mode: 'plain',
                    binding: { v: 1, automationId: broadAuto.id, triggerId: AutomationTriggerIdSchema.parse(id), triggerRevision: 1, triggerKind: 'sessionLifecycle' },
                    definition: baseLifecycle,
                })),
            });
        }
        await db.automationTrigger.createMany({ data: broadRows });

        const isCandidateTriggerSelect = (stmt: CapturedSql) =>
            /^\s*SELECT\b/i.test(stmt.query)
            && /[`"]?AutomationTrigger[`"]?/i.test(stmt.query)
            && !/[`"]?scheduleKind[`"]?/i.test(stmt.query)
            && !/[`"]?consentForTriggerId[`"]?/i.test(stmt.query);

        capturedSql.length = 0;
        captureActive = true;
        const walkedBroadIds: string[] = [];
        try {
            let cursor: string | null = null;
            let pages = 0;
            do {
                const page = await listAutomationAttachedTriggers({
                    accountId: owner.accountId,
                    subject: sessionSubject,
                    limit: broadPageSize,
                    ...(cursor === null ? {} : { cursor }),
                });
                walkedBroadIds.push(...page.attached.map(r => r.triggerId));
                cursor = page.nextCursor;
                pages += 1;
                expect(pages).toBeLessThan(20);
            } while (cursor !== null);
        } finally {
            captureActive = false;
        }
        const broadCandidateQueries = capturedSql.filter(isCandidateTriggerSelect);
        const broadCandidateRowsReturned = broadCandidateQueries.reduce((sum, q) => sum + q.rowCount, 0);
        const broadMaxRowsSingleQuery = Math.max(0, ...broadCandidateQueries.map(q => q.rowCount));
        console.log(`[W93-S5 v2 SQLite row-return count] broad M=${broadCount} pageSize=${broadPageSize}: queries=${broadCandidateQueries.length}, totalRows=${broadCandidateRowsReturned}, maxSingleQueryRows=${broadMaxRowsSingleQuery}`);

        expect(walkedBroadIds).toEqual(expectedBroadIds);
        expect(broadMaxRowsSingleQuery).toBeLessThanOrEqual(broadPageSize + 1);
        expect(broadCandidateRowsReturned).toBeLessThanOrEqual(broadCount + broadPageSize);

        // Verify EXPLAIN QUERY PLAN on initial + continuation broad candidate queries uses automationId index, never PK or subject_lookup_idx
        const broadArmQueries = broadCandidateQueries.filter(q => /[`"]?automationId[`"]?\s*=/i.test(q.query));
        const broadPlans = await explainAutomationTriggerQueries(
            'listAutomationAttachedTriggers (broad bounded multi-page)',
            [broadArmQueries[0]!, broadArmQueries.at(-1)!],
        );
        for (const plan of broadPlans) {
            expect(
                plan.details.some(d => /AutomationTrigger_automationId_enabled_updatedAt_idx/i.test(d)),
                `Expected AutomationTrigger_automationId_enabled_updatedAt_idx in:\n${plan.query}\n${plan.details.join('\n')}`,
            ).toBe(true);
        }

        // 1b. Broad branch with leading (> pageSize) + interleaved non-eligible exact-subject triggers on the same automation
        const mixedOwner = await createAccountWithMachine();
        const mixedSessionId = randomUUID();
        await db.session.create({
            data: { id: mixedSessionId, accountId: mixedOwner.accountId, tag: randomUUID(), encryptionMode: 'plain', metadata: '{}' },
        });
        const mixedSessionSubject: AutomationSubjectV1 = { kind: 'session', serverId: SERVER_ID, sessionId: mixedSessionId };
        const mixedAuto = await db.automation.create({
            data: {
                accountId: mixedOwner.accountId,
                name: 'w93s5-v2-broad-mixed',
                enabled: true,
                scopeSessionId: null,
                targetType: 'new_session',
                templateCiphertext: mixedOwner.recipe,
                templateVersion: 1,
            },
        });
        const nonEligibleDef: AutomationSessionLifecycleTrigger = { ...baseLifecycle, subject: otherSessionSubject };
        const mixedExpectedIds: string[] = [];
        const mixedRows: Prisma.AutomationTriggerCreateManyInput[] = [];
        for (let i = 0; i < 25; i++) {
            const nonEligibleId = `m-0000-lead-${String(i).padStart(3, '0')}`;
            mixedRows.push({
                id: nonEligibleId,
                automationId: mixedAuto.id,
                kind: 'sessionLifecycle',
                enabled: true,
                revision: 1,
                ...encodeAutomationSessionLifecycleConfiguration(projectAutomationSessionLifecycleStructuralTrigger(nonEligibleDef)),
                definitionEnvelope: JSON.stringify(sealAutomationTriggerDefinitionStoredEnvelopeV1({
                    mode: 'plain',
                    binding: { v: 1, automationId: mixedAuto.id, triggerId: AutomationTriggerIdSchema.parse(nonEligibleId), triggerRevision: 1, triggerKind: 'sessionLifecycle' },
                    definition: nonEligibleDef,
                })),
            });
        }
        for (let i = 0; i < 60; i++) {
            if (i % 3 === 0) {
                const nonEligibleId = `m-${String(i + 1).padStart(4, '0')}-a-nonelig`;
                mixedRows.push({
                    id: nonEligibleId,
                    automationId: mixedAuto.id,
                    kind: 'sessionLifecycle',
                    enabled: true,
                    revision: 1,
                    ...encodeAutomationSessionLifecycleConfiguration(projectAutomationSessionLifecycleStructuralTrigger(nonEligibleDef)),
                    definitionEnvelope: JSON.stringify(sealAutomationTriggerDefinitionStoredEnvelopeV1({
                        mode: 'plain',
                        binding: { v: 1, automationId: mixedAuto.id, triggerId: AutomationTriggerIdSchema.parse(nonEligibleId), triggerRevision: 1, triggerKind: 'sessionLifecycle' },
                        definition: nonEligibleDef,
                    })),
                });
            }
            const id = `m-${String(i + 1).padStart(4, '0')}-b-elig`;
            mixedExpectedIds.push(id);
            mixedRows.push({
                id,
                automationId: mixedAuto.id,
                kind: 'sessionLifecycle',
                enabled: true,
                revision: 1,
                ...encodeAutomationSessionLifecycleConfiguration(projectAutomationSessionLifecycleStructuralTrigger(baseLifecycle)),
                definitionEnvelope: JSON.stringify(sealAutomationTriggerDefinitionStoredEnvelopeV1({
                    mode: 'plain',
                    binding: { v: 1, automationId: mixedAuto.id, triggerId: AutomationTriggerIdSchema.parse(id), triggerRevision: 1, triggerKind: 'sessionLifecycle' },
                    definition: baseLifecycle,
                })),
            });
        }
        await db.automationTrigger.createMany({ data: mixedRows });

        capturedSql.length = 0;
        captureActive = true;
        const walkedMixedIds: string[] = [];
        try {
            let cursor: string | null = null;
            let pages = 0;
            do {
                const page = await listAutomationAttachedTriggers({
                    accountId: mixedOwner.accountId,
                    subject: mixedSessionSubject,
                    limit: 20,
                    ...(cursor === null ? {} : { cursor }),
                });
                walkedMixedIds.push(...page.attached.map(r => r.triggerId));
                cursor = page.nextCursor;
                pages += 1;
                expect(pages).toBeLessThan(10);
            } while (cursor !== null);
        } finally {
            captureActive = false;
        }
        const mixedCandidateQueries = capturedSql.filter(isCandidateTriggerSelect);
        const mixedCandidateRowsReturned = mixedCandidateQueries.reduce((sum, q) => sum + q.rowCount, 0);
        const mixedMaxRowsSingleQuery = Math.max(0, ...mixedCandidateQueries.map(q => q.rowCount));
        console.log(`[W93-S5 v3 SQLite row-return count] broad-mixed (60 elig + 45 non-elig) pageSize=20: queries=${mixedCandidateQueries.length}, totalRows=${mixedCandidateRowsReturned}, maxSingleQueryRows=${mixedMaxRowsSingleQuery}`);
        expect(walkedMixedIds).toEqual(mixedExpectedIds);
        expect(mixedMaxRowsSingleQuery).toBeLessThanOrEqual(21);
        expect(mixedCandidateRowsReturned).toBeLessThanOrEqual(60 + 20);
    });

    it('reads an admitted Environment schedule through the Environment and Automation indexes', async () => {
        const { accountId, machineId, recipe } = await createAccountWithMachine();
        await db.machine.update({ where: { id: machineId }, data: {
            installationId: randomUUID(),
            metadata: encodePlainMachineStoredContent({ host: 'Controller', platform: 'linux',
                happyCliVersion: 'test', homeDir: '/home/test', happyHomeDir: '/home/test/.happier' }),
            dataEncryptionKey: privacyKit.decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER),
        } });
        const source = await inTx(tx => createProjectSourceInTx(tx, accountId, {
            serverId: SERVER_ID, requestKey: randomUUID(), name: 'Indexed schedule Environment', audience: [],
        }));
        if (!source.ok) throw new Error(source.error);
        const content = createDeploymentEnvironmentV1().content;
        if (content.t !== 'plain') throw new Error('Expected plain Environment fixture');
        const artifact = await createArtifact({ actorUserId: accountId, artifactId: randomUUID(),
            header: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ kind: 'deployment-environment.v1', title: 'Schedules' })),
            body: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ body: JSON.stringify(content.v) })),
            dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER) });
        if (!artifact.ok) throw new Error(artifact.error);
        const environment = await inTx(tx => createDeploymentEnvironmentInTx(tx, accountId, {
            serverId: SERVER_ID, projectSourceId: source.source.id, requestKey: randomUUID(), protection: 'nonProduction',
            purpose: 'standard', deployerMode: 'managers', controllerMachineId: machineId, contentArtifactId: artifact.artifact.id,
            contentHeaderVersion: 1, contentBodyVersion: 1,
        }));
        if (!environment.ok) throw new Error(environment.error);
        const { trigger } = await createScheduleTrigger({ accountId, recipe, deploymentEnvironmentId: environment.environmentId });
        await createScheduleTrigger({ accountId, recipe });

        capturedSql.length = 0;
        captureActive = true;
        let page: Awaited<ReturnType<typeof listAutomationAttachedTriggers>>;
        try {
            page = await listAutomationAttachedTriggers({ accountId, subject: {
                kind: 'environment', serverId: SERVER_ID, environmentId: environment.environmentId,
            } });
        } finally {
            captureActive = false;
        }
        expect(page.attached.map(row => row.triggerId)).toEqual([trigger.id]);
        const attachmentLookup = capturedSql.filter(stmt => /WHERE.*deploymentEnvironmentId/is.test(stmt.query));
        expect(attachmentLookup).toHaveLength(1);
        expect(attachmentLookup[0]?.rowCount).toBe(1);
        const [lookup] = attachmentLookup;
        const environmentPlan: SqliteExplainRow[] = await db.$queryRawUnsafe(
            `EXPLAIN QUERY PLAN ${lookup!.query}`, ...lookup!.params,
        );
        expect(environmentPlan.some(({ detail }) => /SEARCH.*Automation.*deploymentEnvironmentId/i.test(detail))).toBe(true);
        const plans = await explainAutomationTriggerQueries('Environment schedule', capturedSql);
        expect(plans.some(plan => plan.details.some(detail => /SEARCH.*AutomationTrigger.*automationId/i.test(detail)))).toBe(true);
        expect(plans.flatMap(plan => plan.details).some(detail => /SCAN .*AutomationTrigger\b/i.test(detail))).toBe(false);
    });

    it('keeps lifetime candidate SQL queries strictly DB-bounded (O(M) rows returned) across a multi-page cursor walk', async () => {
        const isCandidateTriggerSelect = (stmt: CapturedSql) =>
            /^\s*SELECT\b/i.test(stmt.query)
            && /[`"]?AutomationTrigger[`"]?/i.test(stmt.query)
            && !/[`"]?scheduleKind[`"]?/i.test(stmt.query)
            && !/[`"]?consentForTriggerId[`"]?/i.test(stmt.query);

        // 2. Lifetime branch: M = 200 eligible lifetime triggers walked with pageSize = 20 until terminal page
        const lifetimeOwner = await createAccountWithMachine();
        const lifetimeSessionId = randomUUID();
        await db.session.create({
            data: { id: lifetimeSessionId, accountId: lifetimeOwner.accountId, tag: randomUUID(), encryptionMode: 'plain', metadata: '{}' },
        });
        const lifetimeSessionSubject: AutomationSubjectV1 = { kind: 'session', serverId: SERVER_ID, sessionId: lifetimeSessionId };
        const lifetimeCount = 200;
        const lifetimePageSize = 20;
        const lifetimeAuto = await db.automation.create({
            data: {
                accountId: lifetimeOwner.accountId,
                name: 'w93s5-v2-lifetime-bounded',
                enabled: true,
                scopeSessionId: lifetimeSessionId,
                targetType: 'new_session',
                templateCiphertext: lifetimeOwner.recipe,
                templateVersion: 1,
            },
        });
        const expectedLifetimeIds: string[] = [];
        const lifetimeRows: Prisma.AutomationTriggerCreateManyInput[] = [];
        for (let i = 0; i < lifetimeCount; i++) {
            const id = `l-elig-${String(i).padStart(4, '0')}`;
            expectedLifetimeIds.push(id);
            lifetimeRows.push({
                id,
                automationId: lifetimeAuto.id,
                kind: 'schedule',
                enabled: true,
                scheduleKind: 'interval',
                everyMs: 60_000,
                subjectKind: null,
                subjectKey: null,
                revision: 1,
            });
        }
        await db.automationTrigger.createMany({ data: lifetimeRows });

        capturedSql.length = 0;
        captureActive = true;
        const walkedLifetimeIds: string[] = [];
        try {
            let cursor: string | null = null;
            let pages = 0;
            do {
                const page = await listAutomationAttachedTriggers({
                    accountId: lifetimeOwner.accountId,
                    subject: lifetimeSessionSubject,
                    limit: lifetimePageSize,
                    ...(cursor === null ? {} : { cursor }),
                });
                walkedLifetimeIds.push(...page.attached.map(r => r.triggerId));
                cursor = page.nextCursor;
                pages += 1;
                expect(pages).toBeLessThan(20);
            } while (cursor !== null);
        } finally {
            captureActive = false;
        }
        const lifetimeCandidateQueries = capturedSql.filter(isCandidateTriggerSelect);
        const lifetimeCandidateRowsReturned = lifetimeCandidateQueries.reduce((sum, q) => sum + q.rowCount, 0);
        const lifetimeMaxRowsSingleQuery = Math.max(0, ...lifetimeCandidateQueries.map(q => q.rowCount));
        console.log(`[W93-S5 v2 SQLite row-return count] lifetime M=${lifetimeCount} pageSize=${lifetimePageSize}: queries=${lifetimeCandidateQueries.length}, totalRows=${lifetimeCandidateRowsReturned}, maxSingleQueryRows=${lifetimeMaxRowsSingleQuery}`);

        expect(walkedLifetimeIds).toEqual(expectedLifetimeIds);
        expect(lifetimeMaxRowsSingleQuery).toBeLessThanOrEqual(lifetimePageSize + 1);
        expect(lifetimeCandidateRowsReturned).toBeLessThanOrEqual(lifetimeCount + lifetimePageSize);
    });

    it('keeps initial-scan broad candidate SQL queries strictly DB-bounded on M = 500 eligible broad rows', async () => {
        const isCandidateTriggerSelect = (stmt: CapturedSql) =>
            /^\s*SELECT\b/i.test(stmt.query)
            && /[`"]?AutomationTrigger[`"]?/i.test(stmt.query)
            && !/[`"]?scheduleKind[`"]?/i.test(stmt.query)
            && !/[`"]?consentForTriggerId[`"]?/i.test(stmt.query);
        const baseLifecycle: AutomationSessionLifecycleTrigger = {
            kind: 'sessionLifecycle',
            events: ['parentTurnCompleted'],
            policy: { kind: 'everyMatch' },
        };

        // 3. Initial scan (cursor: null, default limit = 100) over M = 500 eligible broad rows (PERF-VERIFY-B-1213 workload)
        const initialOwner = await createAccountWithMachine();
        const initialSessionId = randomUUID();
        await db.session.create({
            data: { id: initialSessionId, accountId: initialOwner.accountId, tag: randomUUID(), encryptionMode: 'plain', metadata: '{}' },
        });
        const initialSessionSubject: AutomationSubjectV1 = { kind: 'session', serverId: SERVER_ID, sessionId: initialSessionId };
        const initialBroadCount = 500;
        const initialBroadAuto = await db.automation.create({
            data: {
                accountId: initialOwner.accountId,
                name: 'w93s5-v2-initial-500',
                enabled: true,
                scopeSessionId: null,
                targetType: 'new_session',
                templateCiphertext: initialOwner.recipe,
                templateVersion: 1,
            },
        });
        await db.automationTrigger.createMany({
            data: Array.from({ length: initialBroadCount }, (_, i) => {
                const id = `init-b-${String(i).padStart(4, '0')}`;
                return {
                    id,
                    automationId: initialBroadAuto.id,
                    kind: 'sessionLifecycle' as const,
                    enabled: true,
                    revision: 1,
                    ...encodeAutomationSessionLifecycleConfiguration(projectAutomationSessionLifecycleStructuralTrigger(baseLifecycle)),
                    definitionEnvelope: JSON.stringify(sealAutomationTriggerDefinitionStoredEnvelopeV1({
                        mode: 'plain',
                        binding: { v: 1, automationId: initialBroadAuto.id, triggerId: AutomationTriggerIdSchema.parse(id), triggerRevision: 1, triggerKind: 'sessionLifecycle' },
                        definition: baseLifecycle,
                    })),
                };
            }),
        });

        capturedSql.length = 0;
        captureActive = true;
        let initialPage: Awaited<ReturnType<typeof listAutomationAttachedTriggers>>;
        try {
            initialPage = await listAutomationAttachedTriggers({
                accountId: initialOwner.accountId,
                subject: initialSessionSubject,
            });
        } finally {
            captureActive = false;
        }
        const initialCandidateQueries = capturedSql.filter(isCandidateTriggerSelect);
        const initialCandidateRowsReturned = initialCandidateQueries.reduce((sum, q) => sum + q.rowCount, 0);
        const initialMaxRowsSingleQuery = Math.max(0, ...initialCandidateQueries.map(q => q.rowCount));
        console.log(`[W93-S5 v2 SQLite row-return count] initial-scan M=${initialBroadCount} limit=${AUTOMATION_V3_DEFINITION_LIST_MAX_ITEMS}: queries=${initialCandidateQueries.length}, totalRows=${initialCandidateRowsReturned}, maxSingleQueryRows=${initialMaxRowsSingleQuery}`);

        expect(initialPage.attached).toHaveLength(AUTOMATION_V3_DEFINITION_LIST_MAX_ITEMS);
        expect(initialPage.nextCursor).toBe(`init-b-${String(AUTOMATION_V3_DEFINITION_LIST_MAX_ITEMS - 1).padStart(4, '0')}`);
        expect(initialMaxRowsSingleQuery).toBeLessThanOrEqual(AUTOMATION_V3_DEFINITION_LIST_MAX_ITEMS + 1);
        expect(initialCandidateRowsReturned).toBeLessThanOrEqual(initialBroadCount + AUTOMATION_V3_DEFINITION_LIST_MAX_ITEMS);
    });

    it('returns zero DB candidate rows on selective-empty broad, lifetime, and lifecycle queries when an Account owns thousands of live non-matching triggers with non-null envelopes', async () => {
        const isCandidateTriggerSelect = (stmt: CapturedSql) =>
            /^\s*SELECT\b/i.test(stmt.query)
            && /[`"]?AutomationTrigger[`"]?/i.test(stmt.query)
            && !/[`"]?scheduleKind[`"]?/i.test(stmt.query)
            && !/[`"]?consentForTriggerId[`"]?/i.test(stmt.query);

        const owner = await createAccountWithMachine();
        const targetSessionId = randomUUID();
        const targetSession = await db.session.create({
            data: {
                id: targetSessionId,
                accountId: owner.accountId,
                tag: randomUUID(),
                encryptionMode: 'plain',
                metadata: '{}',
                projectKey: `proj-sel-empty-${randomUUID().slice(0, 8)}`,
                runtimeMachineTarget: {
                    homeId: SERVER_ID,
                    sessionId: targetSessionId,
                    accountId: owner.accountId,
                    machineId: owner.machineId,
                    installationId: 'inst-w93s5-selempty',
                },
            },
        });
        const targetSessionSubject: AutomationSubjectV1 = { kind: 'session', serverId: SERVER_ID, sessionId: targetSessionId };

        const broadAuto = await db.automation.create({
            data: {
                accountId: owner.accountId,
                name: 'w93s5-v3-selective-empty-broad',
                enabled: true,
                scopeSessionId: null,
                targetType: 'new_session',
                templateCiphertext: owner.recipe,
                templateVersion: 1,
            },
        });
        const lifetimeAuto = await db.automation.create({
            data: {
                accountId: owner.accountId,
                name: 'w93s5-v3-selective-empty-lifetime',
                enabled: true,
                scopeSessionId: targetSessionId,
                targetType: 'new_session',
                templateCiphertext: owner.recipe,
                templateVersion: 1,
            },
        });

        // Seed 2,500 account-owned live triggers with non-null definitionEnvelope and non-matching kind/subject:
        // - 1,000 broad-automation triggers with wrong kind ('pluginEvent') + wrong non-null subject
        // - 1,000 broad-automation triggers with kind='sessionLifecycle' + wrong non-null subject
        // - 500 lifetime-automation triggers with wrong kind ('pluginEvent') + wrong non-null subject
        const broadWrongKindCount = 1000;
        const broadWrongSubjectCount = 1000;
        const lifetimeWrongSubjectCount = 500;
        const rows: Prisma.AutomationTriggerCreateManyInput[] = [];
        for (let i = 0; i < broadWrongKindCount; i++) {
            const otherSubj: AutomationSubjectV1 = { kind: 'session', serverId: SERVER_ID, sessionId: `other-wk-${i}` };
            rows.push({
                id: `se-wk-${String(i).padStart(4, '0')}`,
                automationId: broadAuto.id,
                kind: 'pluginEvent',
                enabled: true,
                revision: 1,
                eventPluginId: 'plug.w93s5',
                eventLocalId: 'ev.w93s5',
                sourceSelectorId: 'sel-w93s5',
                sourceContractVersion: 1,
                observationTransport: 'checkpointedPull',
                subjectKind: otherSubj.kind,
                subjectKey: automationSubjectKeyV1(otherSubj),
                definitionEnvelope: '{"v":1,"t":"plain"}',
            });
        }
        const wrongSubjectLifecycleBase: AutomationSessionLifecycleTrigger = {
            kind: 'sessionLifecycle',
            events: ['parentTurnCompleted'],
            policy: { kind: 'everyMatch' },
        };
        const wrongSubjectEncoded = encodeAutomationSessionLifecycleConfiguration(
            projectAutomationSessionLifecycleStructuralTrigger(wrongSubjectLifecycleBase),
        );
        for (let i = 0; i < broadWrongSubjectCount; i++) {
            const otherSubj: AutomationSubjectV1 = { kind: 'session', serverId: SERVER_ID, sessionId: `other-ws-${i}` };
            rows.push({
                id: `se-ws-${String(i).padStart(4, '0')}`,
                automationId: broadAuto.id,
                kind: 'sessionLifecycle',
                enabled: true,
                revision: 1,
                ...wrongSubjectEncoded,
                subjectKind: otherSubj.kind,
                subjectKey: automationSubjectKeyV1(otherSubj),
                definitionEnvelope: '{"v":1,"t":"plain"}',
            });
        }
        for (let i = 0; i < lifetimeWrongSubjectCount; i++) {
            const otherSubj: AutomationSubjectV1 = { kind: 'session', serverId: SERVER_ID, sessionId: `other-lt-${i}` };
            rows.push({
                id: `se-lt-${String(i).padStart(4, '0')}`,
                automationId: lifetimeAuto.id,
                kind: 'pluginEvent',
                enabled: true,
                revision: 1,
                eventPluginId: 'plug.w93s5',
                eventLocalId: 'ev.w93s5',
                sourceSelectorId: 'sel-w93s5',
                sourceContractVersion: 1,
                observationTransport: 'checkpointedPull',
                subjectKind: otherSubj.kind,
                subjectKey: automationSubjectKeyV1(otherSubj),
                definitionEnvelope: '{"v":1,"t":"plain"}',
            });
        }
        await db.automationTrigger.createMany({ data: rows });

        // 1. listAutomationAttachedTriggers selective-empty check
        capturedSql.length = 0;
        captureActive = true;
        let attachedEmpty: Awaited<ReturnType<typeof listAutomationAttachedTriggers>>;
        try {
            attachedEmpty = await listAutomationAttachedTriggers({
                accountId: owner.accountId,
                subject: targetSessionSubject,
            });
        } finally {
            captureActive = false;
        }
        const attachedCandQueries = capturedSql.filter(isCandidateTriggerSelect);
        const attachedRowsReturned = attachedCandQueries.reduce((sum, q) => sum + q.rowCount, 0);
        const attachedBroadQueries = attachedCandQueries.filter(q => /[`"]?automationId[`"]?\s*(?:=|IN\b)/i.test(q.query));
        console.log(`[W93-S5 v3 SQLite selective-empty] listAutomationAttachedTriggers (N=${rows.length} non-matching): queries=${attachedCandQueries.length}, broadAndLifetimeQueries=${attachedBroadQueries.length}, rowsFetched=${attachedRowsReturned}`);

        // 2. readAutomationSessionLifecycleCandidatesInTx selective-empty check
        capturedSql.length = 0;
        captureActive = true;
        let lifecycleEmpty: Awaited<ReturnType<typeof readAutomationSessionLifecycleCandidatesInTx>>;
        try {
            lifecycleEmpty = await inTx(tx => readAutomationSessionLifecycleCandidatesInTx(tx, [targetSession]));
        } finally {
            captureActive = false;
        }
        const lifecycleCandQueries = capturedSql.filter(isCandidateTriggerSelect);
        const lifecycleRowsReturned = lifecycleCandQueries.reduce((sum, q) => sum + q.rowCount, 0);
        const lifecycleBroadQueries = lifecycleCandQueries.filter(q => /[`"]?automationId[`"]?\s*(?:=|IN\b)/i.test(q.query));
        console.log(`[W93-S5 v3 SQLite selective-empty] readAutomationSessionLifecycleCandidatesInTx (N=${rows.length} non-matching): queries=${lifecycleCandQueries.length}, broadQueries=${lifecycleBroadQueries.length}, rowsFetched=${lifecycleRowsReturned}`);

        expect(attachedEmpty.attached).toEqual([]);
        expect(attachedEmpty.nextCursor).toBeNull();
        expect(attachedRowsReturned).toBe(0);
        expect(attachedBroadQueries).toHaveLength(2); // 1 bounded broad query + 1 bounded lifetime query

        expect(lifecycleEmpty[0]!.rows).toEqual([]);
        expect(lifecycleRowsReturned).toBe(0);
        expect(lifecycleBroadQueries).toHaveLength(1); // 1 broad query

        const emptyPlans = await explainAutomationTriggerQueries(
            'selective-empty (attached + lifecycle broad/lifetime)',
            [...attachedBroadQueries, ...lifecycleBroadQueries],
        );
        for (const plan of emptyPlans) {
            expect(
                plan.details.some(d => /\bSCAN\s+(?:TABLE\s+)?(?:main\.)?AutomationTrigger\b/i.test(d)),
                `Unexpected SCAN AutomationTrigger in:\n${plan.query}\n${plan.details.join('\n')}`,
            ).toBe(false);
            expect(
                plan.details.some(d => /AutomationTrigger_subject_lookup_idx/i.test(d)),
                `Unexpected cross-tenant NULL-subject scan in:\n${plan.query}\n${plan.details.join('\n')}`,
            ).toBe(false);
            expect(
                plan.details.some(d => /AutomationTrigger_automationId_enabled_updatedAt_idx/i.test(d)),
                `Expected AutomationTrigger_automationId_enabled_updatedAt_idx in:\n${plan.query}\n${plan.details.join('\n')}`,
            ).toBe(true);
        }
    });
});
