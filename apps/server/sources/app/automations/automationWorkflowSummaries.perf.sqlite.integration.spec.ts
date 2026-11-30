import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as privacyKit from 'privacy-kit';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, MACHINE_PLAIN_DATA_KEY_MARKER,
    encodePlainArtifactStoredContent, encodePlainMachineStoredContent } from '@happier-dev/protocol';
import { AutomationDefinitionListResponseSchema } from '@happier-dev/protocol/automations/automationApiV3';
import { AutomationActionTriggerSchema, projectAutomationActionTriggerStructuralV1 } from '@happier-dev/protocol/automations/automationActionTriggerV1';
import { AutomationSourceSelectorIdV1Schema } from '@happier-dev/protocol/automations/automationEventJsonBoundsV1';
import { AutomationTriggerIdSchema } from '@happier-dev/protocol/automations/automationTriggerIdentity';
import { sealAutomationTriggerDefinitionStoredEnvelopeV1 } from '@happier-dev/protocol/automations/automationTriggerDefinitionStoredContent';
import { summarizeWorkflowTriggerRowsV1, type WorkflowTriggerSummaryInputV1 } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { createAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { registerAutomationV3Routes } from '@/app/api/routes/automations/registerAutomationV3Routes';
import { createAutomationWorkflowRecipeFixture } from '@/testkit/automationWorkflowRecipe';
import { observeSqliteRequests } from '@/testkit/observeSqliteRequests';
import { getOrCreateServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { setMachineAccessGrantInTx } from '@/app/machines/machineAccess';
import { setArtifactAccessGrantInTx } from '@/app/artifacts/artifactAccessService';
import { makeShareEligibleForTest } from '@/testkit/shareEligibility.testkit';
import { automationPullRequestWatchDeadlineId } from './automationPullRequestWatch';

type SummaryValue = { triggers: WorkflowTriggerSummaryInputV1[]; nextRunAt: number | null };

function normalizeSummaries(map: ReadonlyMap<string, SummaryValue>): Record<string, SummaryValue> {
    const entries = [...map.entries()]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([workflowId, value]) => [
            workflowId,
            {
                nextRunAt: value.nextRunAt,
                triggers: [...value.triggers].sort((a, b) =>
                    `${a.automationId ?? ''}:${a.triggerId ?? ''}:${a.kind}`.localeCompare(`${b.automationId ?? ''}:${b.triggerId ?? ''}:${b.kind}`)),
            },
        ] as const);
    return Object.fromEntries(entries);
}

describe('Workflow trigger summaries compact projection (Wave 7B)', () => {
    let harness: LightSqliteHarness;
    beforeAll(async () => {
        harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-wf-summaries-perf-' });
    }, 180_000);
    afterAll(async () => {
        await harness?.close();
    });

    it('collapses 5 sequential /v3/automations/query pages into 1 compact readSnapshot response with exact summary equivalence', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain', name: 'Owner' } });
        const teammate = await db.account.create({ data: { encryptionMode: 'plain', name: 'Teammate' } });
        const machine = await db.machine.create({
            data: {
                id: randomUUID(),
                accountId: owner.id,
                metadata: encodePlainMachineStoredContent({
                    host: 'wf-summary-host', platform: 'linux', happyCliVersion: 'test',
                    homeDir: '/home/test', happyHomeDir: '/home/test/.happier',
                }),
                dataEncryptionKey: new Uint8Array(privacyKit.decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER)),
                installationId: randomUUID(),
            },
        });
        const teammateMachine = await db.machine.create({
            data: {
                id: randomUUID(),
                accountId: teammate.id,
                metadata: encodePlainMachineStoredContent({
                    host: 'teammate-host', platform: 'linux', happyCliVersion: 'test',
                    homeDir: '/home/test', happyHomeDir: '/home/test/.happier',
                }),
                dataEncryptionKey: new Uint8Array(privacyKit.decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER)),
                installationId: randomUUID(),
            },
        });
        const session = await db.session.create({
            data: { accountId: owner.id, tag: randomUUID(), metadata: '{}', encryptionMode: 'plain', currentStorageState: 'hosted' },
        });
        const serverId = await getOrCreateServerIdentityId();
        await makeShareEligibleForTest(teammate.id, owner.id);
        await inTx(tx => setMachineAccessGrantInTx(tx, {
            actorAccountId: teammate.id,
            machineId: teammateMachine.id,
            principal: { kind: 'account', accountId: owner.id },
            level: 'view',
        }));

        // Create 50 workflow definition IDs and 405 owned automations (5 pages at limit=100)
        // plus session-scoped automations (must be excluded), consent-only automation (must be excluded),
        // rich trigger kinds (schedule, action, pluginEvent, sessionLifecycle, runLifecycle, prComment+watchDeadline),
        // and a shared direct-grant action trigger from teammate (must be included with redacted subject + setUpBy).
        const workflowIds = Array.from({ length: 50 }, () => randomUUID());
        const richWorkflowId = workflowIds[0]!;
        const sharedWorkflowId = workflowIds[1]!;

        await db.artifact.create({
            data: {
                id: sharedWorkflowId,
                accountId: teammate.id,
                kind: 'workflow-definition.v1',
                header: new Uint8Array(privacyKit.decodeBase64(encodePlainArtifactStoredContent({ kind: 'workflow-definition.v1', title: 'Shared WF' }))),
                body: new Uint8Array(privacyKit.decodeBase64(encodePlainArtifactStoredContent({ body: 'shared' }))),
                dataEncryptionKey: new Uint8Array(privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER)),
            },
        });
        expect(await inTx(tx => setArtifactAccessGrantInTx(tx, {
            actorAccountId: teammate.id,
            artifactId: sharedWorkflowId,
            principal: { kind: 'account', accountId: owner.id },
            accessLevel: 'view',
        }))).toMatchObject({ ok: true, value: { changed: true } });

        const recipeJson = JSON.stringify(createAutomationWorkflowRecipeFixture({
            templateVersion: 1, directory: '/repo', prompt: 'x'.repeat(256),
        }));

        // Bulk seed 400 owned schedule automations across workflowIds (forces 5 pages at limit=100)
        const baseTime = new Date('2026-12-01T10:00:00.000Z');
        const bulkAutomations = Array.from({ length: 400 }, (_, idx) => ({
            id: `wf-bulk-auto-${String(idx).padStart(3, '0')}`,
            accountId: owner.id,
            workflowDefinitionId: workflowIds[idx % workflowIds.length]!,
            name: `Bulk workflow trigger set ${idx}`,
            description: `Verbose description for bulk automation ${idx}`,
            enabled: idx % 7 !== 0,
            templateCiphertext: recipeJson,
            templateVersion: 1,
            updatedAt: new Date(baseTime.getTime() - idx * 1000),
        }));
        await db.automation.createMany({ data: bulkAutomations });
        await db.automationAssignment.createMany({
            data: bulkAutomations.map(auto => ({
                automationId: auto.id,
                machineId: machine.id,
                enabled: true,
                priority: 0,
            })),
        });
        await db.automationTrigger.createMany({
            data: bulkAutomations.map((auto, idx) => ({
                id: `wf-bulk-trig-${String(idx).padStart(3, '0')}`,
                automationId: auto.id,
                kind: 'schedule' as const,
                enabled: idx % 5 !== 0,
                scheduleKind: 'cron' as const,
                scheduleExpr: '0 9 * * 1',
                timezone: 'UTC',
                nextRunAt: new Date(baseTime.getTime() + (idx + 1) * 60_000),
            })),
        });

        // Add 5 more rich owned automations (total 405 owned -> 5 pages) covering every trigger kind
        const actionDef = AutomationActionTriggerSchema.parse({
            kind: 'action', phase: 'after', actionIds: ['session.archive'],
            subject: { kind: 'machine', serverId, machineId: machine.id },
        });
        const { actionIds: actionDefIds, ...actionStruct } = projectAutomationActionTriggerStructuralV1(actionDef);
        const actionAutoId = randomUUID();
        const actionTrigId = AutomationTriggerIdSchema.parse(randomUUID());
        await db.automation.create({
            data: {
                id: actionAutoId, accountId: owner.id, workflowDefinitionId: richWorkflowId,
                name: 'Action set', enabled: true, templateCiphertext: recipeJson, templateVersion: 1,
                triggers: {
                    create: {
                        id: actionTrigId, ...actionStruct, actionId: 'session.archive',
                        actionIdsJson: JSON.stringify(actionDefIds), reachesOthers: true,
                        definitionEnvelope: JSON.stringify(sealAutomationTriggerDefinitionStoredEnvelopeV1({
                            mode: 'plain',
                            binding: { v: 1, automationId: actionAutoId, triggerId: actionTrigId, triggerRevision: 0, triggerKind: 'action' },
                            definition: actionDef,
                        })),
                    },
                },
            },
        });

        const pluginAutoId = randomUUID();
        const pluginTrigId = AutomationTriggerIdSchema.parse(randomUUID());
        const sourceSelectorId = AutomationSourceSelectorIdV1Schema.parse(randomUUID());
        const eventRef = { pluginId: 'happier.machine.services', localId: 'backup-succeeded' };
        await db.automation.create({
            data: {
                id: pluginAutoId, accountId: owner.id, workflowDefinitionId: richWorkflowId,
                name: 'Plugin event set', enabled: true, templateCiphertext: recipeJson, templateVersion: 1,
                triggers: {
                    create: {
                        id: pluginTrigId, kind: 'pluginEvent', enabled: true,
                        eventPluginId: eventRef.pluginId, eventLocalId: eventRef.localId,
                        sourceSelectorId, sourceContractVersion: 1, observationTransport: 'checkpointedPull',
                        definitionEnvelope: JSON.stringify(sealAutomationTriggerDefinitionStoredEnvelopeV1({
                            mode: 'plain',
                            binding: { v: 1, automationId: pluginAutoId, triggerId: pluginTrigId, triggerRevision: 0, triggerKind: 'pluginEvent', eventRef, sourceSelectorId },
                            definition: { v: 1, sourceInstanceId: 'src-1', sourceConfig: { v: 1 }, displayLabel: 'Backup', filter: null, maximumObservationAgeMs: null },
                        })),
                    },
                },
            },
        });

        const sessionLifecycleAutoId = randomUUID();
        const sessionLifecycleTrigId = AutomationTriggerIdSchema.parse(randomUUID());
        await db.automation.create({
            data: {
                id: sessionLifecycleAutoId, accountId: owner.id, workflowDefinitionId: richWorkflowId,
                name: 'Session lifecycle set', enabled: true, templateCiphertext: recipeJson, templateVersion: 1,
                triggers: {
                    create: {
                        id: sessionLifecycleTrigId, kind: 'sessionLifecycle', enabled: true,
                        sessionLifecycleEventsJson: JSON.stringify(['parentTurnCompleted', 'sessionArchived']),
                        sessionLifecyclePolicyKind: 'everyMatch',
                        remainingOccurrences: null,
                        definitionEnvelope: JSON.stringify(sealAutomationTriggerDefinitionStoredEnvelopeV1({
                            mode: 'plain',
                            binding: { v: 1, automationId: sessionLifecycleAutoId, triggerId: sessionLifecycleTrigId, triggerRevision: 0, triggerKind: 'sessionLifecycle' },
                            definition: { kind: 'sessionLifecycle', events: ['parentTurnCompleted', 'sessionArchived'], policy: { kind: 'everyMatch' } },
                        })),
                    },
                },
            },
        });

        const runLifecycleAutoId = randomUUID();
        const runLifecycleTrigId = AutomationTriggerIdSchema.parse(randomUUID());
        await db.automation.create({
            data: {
                id: runLifecycleAutoId, accountId: owner.id, workflowDefinitionId: richWorkflowId,
                name: 'Run lifecycle set', enabled: true, templateCiphertext: recipeJson, templateVersion: 1,
                triggers: {
                    create: {
                        id: runLifecycleTrigId, kind: 'runLifecycle', enabled: true,
                        sourceRunId: 'run-1', sourceRunMachineId: machine.id,
                        remainingOccurrences: 1,
                        runLifecycleConfigurationJson: JSON.stringify({
                            kind: 'runLifecycle',
                            source: { kind: 'execution_run', runId: 'run-1', machineId: machine.id },
                            condition: 'terminal',
                        }),
                    },
                },
            },
        });

        const prAutoId = randomUUID();
        const prTrigId = AutomationTriggerIdSchema.parse(randomUUID());
        const prWatchNextRunAt = new Date(baseTime.getTime() + 15_000);
        await db.automation.create({
            data: {
                id: prAutoId, accountId: owner.id, workflowDefinitionId: richWorkflowId,
                name: 'PR comment set', enabled: true, templateCiphertext: recipeJson, templateVersion: 1,
                triggers: {
                    create: [
                        {
                            id: prTrigId, kind: 'prComment', enabled: true, sourceSessionId: session.id,
                            definitionEnvelope: JSON.stringify(sealAutomationTriggerDefinitionStoredEnvelopeV1({
                                mode: 'plain',
                                binding: { v: 1, automationId: prAutoId, triggerId: prTrigId, triggerRevision: 0, triggerKind: 'prComment' },
                                definition: { kind: 'prComment', sourceSessionId: session.id, pullRequest: { provider: 'github', owner: 'happier-dev', repo: 'happier', number: 1 } },
                            })),
                        },
                        {
                            id: automationPullRequestWatchDeadlineId(prTrigId), kind: 'schedule', enabled: true,
                            scheduleKind: 'once', scheduledAt: prWatchNextRunAt, nextRunAt: prWatchNextRunAt, remainingOccurrences: 1,
                        },
                    ],
                },
            },
        });

        // Session-scoped automation (MUST be excluded from workflow summaries!)
        await db.automation.create({
            data: {
                id: randomUUID(), accountId: owner.id, workflowDefinitionId: richWorkflowId, scopeSessionId: session.id,
                name: 'Session scoped set', enabled: true, templateCiphertext: recipeJson, templateVersion: 1,
                triggers: {
                    create: {
                        id: AutomationTriggerIdSchema.parse(randomUUID()), kind: 'schedule', enabled: true,
                        scheduleKind: 'cron', scheduleExpr: '0 * * * *', timezone: 'UTC',
                        nextRunAt: new Date(baseTime.getTime() + 1_000),
                    },
                },
            },
        });

        // Consent-only automation (MUST be excluded!)
        await db.automation.create({
            data: {
                id: randomUUID(), accountId: owner.id, workflowDefinitionId: richWorkflowId,
                name: 'Consent set', enabled: true, templateCiphertext: recipeJson, templateVersion: 1,
                triggers: {
                    create: {
                        id: AutomationTriggerIdSchema.parse(randomUUID()), kind: 'action', enabled: true,
                        consentForAutomationId: actionAutoId, consentForTriggerId: actionTrigId, consentedWorkflowRevision: 1,
                    },
                },
            },
        });

        // Shared direct-grant action trigger from teammate on sharedWorkflowId
        const sharedActionDef = AutomationActionTriggerSchema.parse({
            kind: 'action', phase: 'after', actionIds: ['session.archive'],
            subject: { kind: 'machine', serverId, machineId: teammateMachine.id },
        });
        const { actionIds: sharedActionDefIds, ...sharedActionStruct } = projectAutomationActionTriggerStructuralV1(sharedActionDef);
        const sharedAutoId = randomUUID();
        const sharedTrigId = AutomationTriggerIdSchema.parse(randomUUID());
        await db.automation.create({
            data: {
                id: sharedAutoId, accountId: teammate.id, workflowDefinitionId: sharedWorkflowId,
                name: 'Teammate shared action', enabled: true, templateCiphertext: recipeJson, templateVersion: 1,
                triggers: {
                    create: {
                        id: sharedTrigId, ...sharedActionStruct,
                        actionId: 'session.archive', actionIdsJson: JSON.stringify(sharedActionDefIds), reachesOthers: true,
                        definitionEnvelope: JSON.stringify(sealAutomationTriggerDefinitionStoredEnvelopeV1({
                            mode: 'plain',
                            binding: { v: 1, automationId: sharedAutoId, triggerId: sharedTrigId, triggerRevision: 0, triggerKind: 'action' },
                            definition: sharedActionDef,
                        })),
                    },
                },
            },
        });

        const app = createAuthenticatedTestApp();
        registerAutomationV3Routes(app);
        await app.ready();

        try {
            // 1. Legacy multi-page path
            let legacyPages = 0;
            let legacyBytes = 0;
            let cursor: string | undefined;
            const legacyMap = new Map<string, SummaryValue>();
            do {
                const res = await app.inject({
                    method: 'POST',
                    url: '/v3/automations/query',
                    headers: { 'x-test-user-id': owner.id },
                    payload: { workflowDefinitionIds: workflowIds, ...(cursor ? { cursor } : {}) },
                });
                expect(res.statusCode, res.body).toBe(200);
                legacyPages += 1;
                legacyBytes += Buffer.byteLength(res.body, 'utf8');
                const page = AutomationDefinitionListResponseSchema.parse(res.json());
                const owned = summarizeWorkflowTriggerRowsV1(page.automations.filter(row => (row.scopeSessionId ?? null) === null));
                for (const value of [...owned.values(), ...(page.sharedWorkflowSummaries ?? [])]) {
                    const summary = legacyMap.get(value.workflowDefinitionId) ?? { triggers: [], nextRunAt: null };
                    summary.triggers.push(...value.triggers);
                    if (value.nextRunAt !== null) {
                        summary.nextRunAt = summary.nextRunAt === null ? value.nextRunAt : Math.min(summary.nextRunAt, value.nextRunAt);
                    }
                    legacyMap.set(value.workflowDefinitionId, summary);
                }
                cursor = page.nextCursor ?? undefined;
            } while (cursor);

            expect(legacyPages).toBe(5);

            // 2. Compact workflowSummaries: true path
            const observedModels: string[] = [];
            const stopObserving = observeSqliteRequests({
                before: req => { if (req.model) observedModels.push(req.model); },
            });
            let compactBytes = 0;
            let compactPage: ReturnType<typeof AutomationDefinitionListResponseSchema.parse>;
            try {
                const res = await app.inject({
                    method: 'POST',
                    url: '/v3/automations/query',
                    headers: { 'x-test-user-id': owner.id },
                    payload: { workflowDefinitionIds: workflowIds, workflowSummaries: true },
                });
                expect(res.statusCode, res.body).toBe(200);
                compactBytes = Buffer.byteLength(res.body, 'utf8');
                compactPage = AutomationDefinitionListResponseSchema.parse(res.json());
            } finally {
                stopObserving();
            }

            expect(compactPage.automations).toEqual([]);
            expect(compactPage.nextCursor).toBeNull();
            expect(compactPage.workflowSummaries).toBeDefined();

            const compactMap = new Map<string, SummaryValue>();
            for (const value of compactPage.workflowSummaries ?? []) {
                compactMap.set(value.workflowDefinitionId, { triggers: [...value.triggers], nextRunAt: value.nextRunAt });
            }

            // Exact semantic equivalence across all 50 workflows, all 6 trigger kinds, watch deadlines, disabled flags, exclusions, and shared triggers
            expect(normalizeSummaries(compactMap)).toEqual(normalizeSummaries(legacyMap));

            // Prove shared trigger is included with setUpBy and redacted subject
            const sharedSummary = compactMap.get(sharedWorkflowId);
            expect(sharedSummary?.triggers.some(t => t.setUpBy?.accountId === teammate.id && t.kind === 'action' && !('subjectKey' in t))).toBe(true);

            // Prove payload size reduction (compact payload is < 35% of legacy 5-page payload)
            expect(compactBytes).toBeLessThan(Math.floor(legacyBytes * 0.35));

            // Prove pure readSnapshot: zero AutomationRun queries (no lastRunAt scan), zero event/lifecycle status queries, zero Account currentness queries
            expect(observedModels).not.toContain('AutomationRun');
            expect(observedModels).not.toContain('AutomationEventStatus');
            expect(observedModels).not.toContain('Account');
        } finally {
            await app.close();
        }
    });
});
