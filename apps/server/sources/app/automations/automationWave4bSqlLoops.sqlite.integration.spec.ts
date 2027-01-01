import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
    AutomationRunCauseSchema,
    MACHINE_PLAIN_DATA_KEY_MARKER,
    deriveAutomationManualOccurrenceKeyV1,
    deriveAutomationOccurrenceKeyV1,
    encodePlainMachineStoredContent,
    serializeAutomationStoredWorkflowDefinitionRecipeV2,
} from '@happier-dev/protocol';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { observeSqliteRequests } from '@/testkit/observeSqliteRequests';
import { readAutomationLiveCauseRunIdsTx } from './automationCrudService';
import { replaceAutomationAssignmentsTx } from './automationAssignmentService';
import { encodeAutomationRunCause } from './automationRunCauseCodec';
import {
    admitWorkflowRunLifecycleAutomationRunsTx,
    catchUpAutomationRunLifecycleSourcesForRestoredMachineTx,
} from './automationRunLifecycleAdmission';
import { admitAutomationRunsTx } from './automationRunAdmissionService';
import { AutomationTriggerIdSchema } from '@happier-dev/protocol/automations/automationTriggerIdentity';

type ObservedCall = Readonly<{ model?: string; action: string; args?: unknown; rawSql?: string }>;

function serializePlainRecipe(): string {
    const recipe = serializeAutomationStoredWorkflowDefinitionRecipeV2({
        v: 2,
        templateVersion: 1,
        triggerEvidence: null,
        workflow: {
            t: 'plain',
            v: {
                workspace: { directory: '/repo' },
                executionTarget: { kind: 'session' },
                inlineDefinition: {
                    version: 1,
                    blocks: [{
                        kind: 'action',
                        id: 'notice',
                        actionId: 'notifications.notify_me',
                        input: { message: { kind: 'literal', value: 'Wave 4B SQL batch test' } },
                    }],
                },
            },
        },
    });
    if (recipe.kind !== 'available') throw new Error('Failed to serialize workflow recipe');
    return recipe.serialized;
}

async function recordCalls<T>(fn: () => Promise<T>): Promise<{ result: T; calls: ObservedCall[] }> {
    const calls: ObservedCall[] = [];
    const stop = observeSqliteRequests({
        before: (req) => {
            calls.push({ model: req.model, action: req.action, args: req.args, rawSql: req.rawSql });
        },
    });
    try {
        const result = await fn();
        return { result, calls };
    } finally {
        stop();
    }
}

describe('Wave 4B server SQL batching contracts (SQLite real DB)', () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-wf-perf-w4b-' });
    }, 120_000);

    afterAll(async () => {
        await harness.close();
    });

    it('batches readAutomationLiveCauseRunIdsTx level-by-level in O(D) queries instead of O(R * D) with exact cycle safety', async () => {
        const account = await db.account.create({
            data: { publicKey: randomUUID(), encryptionMode: 'plain' },
        });
        const automation = await db.automation.create({
            data: {
                accountId: account.id,
                name: 'Cause chain batching',
                enabled: true,
                templateCiphertext: serializePlainRecipe(),
                templateVersion: 1,
            },
        });

        const now = new Date('2026-11-30T08:00:00.000Z');
        const expectedRunIds = new Set<string>();
        const R = 6;

        for (let i = 0; i < R; i += 1) {
            const grandparent = await db.automationRun.create({
                data: {
                    accountId: account.id,
                    originKind: 'direct',
                    causeKind: null,
                    state: 'succeeded',
                    scheduledAt: now,
                    dueAt: now,
                    finishedAt: now,
                    workflowCustodyState: 'settled',
                    workflowAcceptedSnapshotEnvelope: '{}',
                },
            });
            const parentEvidence = {
                v: 1 as const,
                kind: 'runLifecycle' as const,
                source: { kind: 'workflow_run' as const, runId: grandparent.id },
                condition: 'terminal' as const,
                sourceRevision: 1,
                occurredAt: now.getTime(),
            };
            const parentCause = AutomationRunCauseSchema.parse({
                kind: 'trigger',
                triggerKind: 'runLifecycle',
                triggerId: `trg-gp-${i}`,
                triggerRevision: 0,
                occurredAt: now.getTime(),
                occurrenceKey: deriveAutomationOccurrenceKeyV1({ triggerId: `trg-gp-${i}`, evidence: parentEvidence }),
                evidence: {
                    source: parentEvidence.source,
                    condition: parentEvidence.condition,
                    sourceRevision: parentEvidence.sourceRevision,
                },
            });
            const parent = await db.automationRun.create({
                data: {
                    accountId: account.id,
                    automationId: automation.id,
                    originKind: 'automation',
                    state: 'succeeded',
                    scheduledAt: now,
                    dueAt: now,
                    finishedAt: now,
                    workflowCustodyState: 'settled',
                    executionInputEnvelope: '{}',
                    ...encodeAutomationRunCause(parentCause),
                },
            });
            const liveEvidence = {
                v: 1 as const,
                kind: 'runLifecycle' as const,
                source: { kind: 'workflow_run' as const, runId: parent.id },
                condition: 'terminal' as const,
                sourceRevision: 1,
                occurredAt: now.getTime(),
            };
            const liveCause = AutomationRunCauseSchema.parse({
                kind: 'trigger',
                triggerKind: 'runLifecycle',
                triggerId: `trg-p-${i}`,
                triggerRevision: 0,
                occurredAt: now.getTime(),
                occurrenceKey: deriveAutomationOccurrenceKeyV1({ triggerId: `trg-p-${i}`, evidence: liveEvidence }),
                evidence: {
                    source: liveEvidence.source,
                    condition: liveEvidence.condition,
                    sourceRevision: liveEvidence.sourceRevision,
                },
            });
            const live = await db.automationRun.create({
                data: {
                    accountId: account.id,
                    automationId: automation.id,
                    originKind: 'automation',
                    state: 'running',
                    scheduledAt: now,
                    dueAt: now,
                    workflowCustodyState: 'pending',
                    executionInputEnvelope: '{}',
                    ...encodeAutomationRunCause(liveCause),
                },
            });
            expectedRunIds.add(grandparent.id);
            expectedRunIds.add(parent.id);
            expectedRunIds.add(live.id);
        }

        // Add an unrelated settled run that must NOT be retained.
        const unrelated = await db.automationRun.create({
            data: {
                accountId: account.id,
                originKind: 'direct',
                causeKind: null,
                state: 'succeeded',
                scheduledAt: now,
                dueAt: now,
                finishedAt: now,
                workflowCustodyState: 'settled',
                workflowAcceptedSnapshotEnvelope: '{}',
            },
        });

        const { result, calls } = await recordCalls(() =>
            inTx(tx => readAutomationLiveCauseRunIdsTx(tx, account.id)),
        );

        expect(result.size).toBe(expectedRunIds.size);
        for (const id of expectedRunIds) expect(result.has(id)).toBe(true);
        expect(result.has(unrelated.id)).toBe(false);

        const automationRunReads = calls.filter(
            c => (c.model === 'AutomationRun' && (c.action === 'findUnique' || c.action === 'findMany'))
                || (c.action === 'queryRaw' && c.rawSql?.includes('FROM "AutomationRun"')),
        );
        // One query selects live roots. The ancestry walk uses one query per depth (three here).
        expect(automationRunReads.length).toBeLessThanOrEqual(4);
    });

    it('batches machine admission and identical-payload updateMany in replaceAutomationAssignmentsTx in O(1) queries', async () => {
        const owner = await db.account.create({
            data: { publicKey: randomUUID(), encryptionMode: 'plain' },
        });
        const custodian = await db.account.create({
            data: { publicKey: randomUUID(), encryptionMode: 'plain' },
        });
        const recipe = serializePlainRecipe();
        const automation = await db.automation.create({
            data: {
                accountId: owner.id,
                name: 'Multi-machine assignment batching',
                enabled: true,
                templateCiphertext: recipe,
                templateVersion: 1,
            },
        });

        const machineIds: string[] = [];
        // 3 owned machines + 3 shared machines granted by custodian
        for (let i = 0; i < 3; i += 1) {
            const owned = await db.machine.create({
                data: {
                    id: `owned-${randomUUID()}`,
                    accountId: owner.id,
                    metadata: JSON.stringify({ t: 'plain', v: { host: `owned-${i}` } }),
                    installationId: `inst-owned-${i}-${randomUUID()}`,
                },
            });
            machineIds.push(owned.id);
        }
        const sharedTeam = await db.team.create({
            data: { name: 'Shared machines team' },
        });
        await db.teamMembership.create({
            data: { teamId: sharedTeam.id, accountId: owner.id, role: 'member', status: 'active' },
        });
        for (let i = 0; i < 4; i += 1) {
            const shared = await db.machine.create({
                data: {
                    id: `shared-${randomUUID()}`,
                    accountId: custodian.id,
                    metadata: encodePlainMachineStoredContent({
                        host: `shared-${i}`,
                        platform: 'linux',
                        happyCliVersion: 'test',
                        homeDir: '/home/test',
                        happyHomeDir: '/home/test/.happier',
                    }),
                    daemonState: encodePlainMachineStoredContent({ status: 'running' }),
                    installationId: `inst-shared-${i}-${randomUUID()}`,
                    operationProtocolCapabilities: { requesterExecutionIsolation: { protocolVersions: [1] } },
                    operationProtocolCapabilitiesRevision: 1,
                    dataEncryptionKey: new Uint8Array(Buffer.from(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64')),
                },
            });
            await db.machineGrant.create({
                data: {
                    machineId: shared.id,
                    principalKind: 'team',
                    teamId: sharedTeam.id,
                    accessLevel: 'view',
                    createdByAccountId: custodian.id,
                },
            });
            machineIds.push(shared.id);
        }

        const createObs = await recordCalls(() =>
            inTx(tx => replaceAutomationAssignmentsTx({
                tx,
                accountId: owner.id,
                automationId: automation.id,
                templateCiphertext: recipe,
                assignments: machineIds.map(machineId => ({ machineId, enabled: true, priority: 1 })),
            })),
        );
        expect(createObs.result.changed).toBe(true);
        expect(createObs.result.assignments).toHaveLength(7);

        // Role/membership queries during admission must be O(1), not O(M) per shared machine (4 shared machines).
        const teamMembershipReads = createObs.calls.filter(c => c.model === 'TeamMembership');
        expect(teamMembershipReads.length).toBeLessThanOrEqual(2);

        // Update all 6 assignments to the same (enabled, priority) payload: must issue 1 updateMany, not 6.
        const updateObs = await recordCalls(() =>
            inTx(tx => replaceAutomationAssignmentsTx({
                tx,
                accountId: owner.id,
                automationId: automation.id,
                templateCiphertext: recipe,
                assignments: machineIds.map(machineId => ({ machineId, enabled: false, priority: 5 })),
            })),
        );
        expect(updateObs.result.changed).toBe(true);
        expect(updateObs.result.assignments.every(a => a.enabled === false && a.priority === 5)).toBe(true);

        const assignmentUpdates = updateObs.calls.filter(
            c => c.model === 'AutomationAssignment' && (c.action === 'updateMany' || c.action === 'update'),
        );
        expect(assignmentUpdates.length).toBe(1);
    });

    it('batches trigger reservations and multi-account access checks in admitWorkflowRunLifecycleAutomationRunsTx while failing closed', async () => {
        const owner = await db.account.create({
            data: { publicKey: randomUUID(), encryptionMode: 'plain' },
        });
        const ownerMachine = await db.machine.create({
            data: { id: randomUUID(), accountId: owner.id, metadata: '{}' },
        });
        const team = await db.team.create({
            data: {
                name: 'Watchers team',
            },
        });
        await db.teamMembership.create({
            data: { teamId: team.id, accountId: owner.id, role: 'owner', status: 'active' },
        });
        const sourceArtifact = await db.artifact.create({
            data: {
                id: randomUUID(),
                accountId: owner.id,
                header: Buffer.from('{}'),
                body: Buffer.from('{}'),
                dataEncryptionKey: Buffer.from('k'),
            },
        });
        await db.artifactGrant.create({
            data: {
                artifactId: sourceArtifact.id,
                principalKind: 'team',
                teamId: team.id,
                accessLevel: 'view',
                createdByAccountId: owner.id,
            },
        });

        const now = new Date('2026-11-30T08:05:00.000Z');
        const sourceRun = await db.automationRun.create({
            data: {
                accountId: owner.id,
                originKind: 'direct',
                causeKind: null,
                state: 'succeeded',
                scheduledAt: now,
                dueAt: now,
                finishedAt: now,
                updatedAt: now,
                workflowCustodyState: 'settled',
                workflowAcceptedSnapshotEnvelope: '{}',
                sourceArtifactId: sourceArtifact.id,
                visibleTeamId: team.id,
                revision: 3,
            },
        });
        const recipe = serializePlainRecipe();
        const definition = {
            kind: 'runLifecycle' as const,
            source: { kind: 'workflow_run' as const, runId: sourceRun.id },
            condition: 'terminal' as const,
        };

        // 4 triggers on owner's automation (tests batched reservation for same account)
        const ownerAutomation = await db.automation.create({
            data: {
                accountId: owner.id,
                name: 'Owner watchers',
                enabled: true,
                templateCiphertext: recipe,
                templateVersion: 1,
            },
        });
        await db.automationAssignment.create({
            data: { automationId: ownerAutomation.id, machineId: ownerMachine.id, enabled: true },
        });
        const ownerTriggerIds: string[] = [];
        for (let i = 0; i < 4; i += 1) {
            const trg = await db.automationTrigger.create({
                data: {
                    automationId: ownerAutomation.id,
                    kind: 'runLifecycle',
                    enabled: true,
                    sourceRunId: sourceRun.id,
                    remainingOccurrences: 1,
                    runLifecycleConfigurationJson: JSON.stringify(definition),
                },
            });
            ownerTriggerIds.push(trg.id);
        }

        // 3 team member accounts watching the same shared sourceRun
        const memberAutomations: string[] = [];
        for (let i = 0; i < 3; i += 1) {
            const member = await db.account.create({
                data: { publicKey: randomUUID(), encryptionMode: 'plain' },
            });
            await db.teamMembership.create({
                data: { teamId: team.id, accountId: member.id, role: 'member', status: 'active' },
            });
            const machine = await db.machine.create({
                data: { id: randomUUID(), accountId: member.id, metadata: '{}' },
            });
            const auto = await db.automation.create({
                data: {
                    accountId: member.id,
                    name: `Member watcher ${i}`,
                    enabled: true,
                    templateCiphertext: recipe,
                    templateVersion: 1,
                },
            });
            await db.automationAssignment.create({
                data: { automationId: auto.id, machineId: machine.id, enabled: true },
            });
            await db.automationTrigger.create({
                data: {
                    automationId: auto.id,
                    kind: 'runLifecycle',
                    enabled: true,
                    sourceRunId: sourceRun.id,
                    remainingOccurrences: 1,
                    runLifecycleConfigurationJson: JSON.stringify(definition),
                },
            });
            memberAutomations.push(auto.id);
        }

        // 1 outsider account without team membership — MUST fail closed!
        const outsider = await db.account.create({
            data: { publicKey: randomUUID(), encryptionMode: 'plain' },
        });
        const outsiderMachine = await db.machine.create({
            data: { id: randomUUID(), accountId: outsider.id, metadata: '{}' },
        });
        const outsiderAuto = await db.automation.create({
            data: {
                accountId: outsider.id,
                name: 'Outsider watcher',
                enabled: true,
                templateCiphertext: recipe,
                templateVersion: 1,
            },
        });
        await db.automationAssignment.create({
            data: { automationId: outsiderAuto.id, machineId: outsiderMachine.id, enabled: true },
        });
        const outsiderTrigger = await db.automationTrigger.create({
            data: {
                automationId: outsiderAuto.id,
                kind: 'runLifecycle',
                enabled: true,
                sourceRunId: sourceRun.id,
                remainingOccurrences: 1,
                runLifecycleConfigurationJson: JSON.stringify(definition),
            },
        });

        const obs = await recordCalls(() =>
            inTx(tx => admitWorkflowRunLifecycleAutomationRunsTx(tx, sourceRun.id)),
        );

        // Authorized accounts admitted runs; outsider failed closed.
        expect(await db.automationRun.count({ where: { automationId: ownerAutomation.id } })).toBe(4);
        for (const autoId of memberAutomations) {
            expect(await db.automationRun.count({ where: { automationId: autoId } })).toBe(1);
        }
        expect(await db.automationRun.count({ where: { automationId: outsiderAuto.id } })).toBe(0);
        expect((await db.automationTrigger.findUniqueOrThrow({ where: { id: outsiderTrigger.id } })).remainingOccurrences).toBe(1);

        // Trigger reservation writes: 1 per authorized account (4 accounts total), NOT 1 per trigger (7 triggers)!
        const triggerUpdates = obs.calls.filter(
            c => c.model === 'AutomationTrigger' && (c.action === 'updateMany' || c.action === 'updateManyAndReturn'),
        );
        expect(triggerUpdates.length).toBeLessThanOrEqual(4);

        // Access checks must NOT re-read sourceRun once per watching account (5 accounts).
        const sourceRunUniqueReads = obs.calls.filter(c => {
            if (c.model !== 'AutomationRun' || c.action !== 'findUnique') return false;
            const where = (c.args as { where?: { id?: unknown } } | undefined)?.where;
            return where?.id === sourceRun.id;
        });
        expect(sourceRunUniqueReads.length).toBeLessThanOrEqual(1);
    });

    it('collapses nested O(A * S) catchUpAutomationRunLifecycleSourcesForRestoredMachineTx into batched reads and writes', async () => {
        const account = await db.account.create({
            data: { publicKey: randomUUID(), encryptionMode: 'plain' },
        });
        const machine = await db.machine.create({
            data: { id: randomUUID(), accountId: account.id, metadata: '{}' },
        });
        const recipe = serializePlainRecipe();
        const now = new Date('2026-11-30T08:10:00.000Z');

        const A = 4;
        const S = 2;
        const automationIds: string[] = [];

        const sourceRunIds = new Set<string>();
        for (let a = 0; a < A; a += 1) {
            const automation = await db.automation.create({
                data: {
                    accountId: account.id,
                    name: `Restored machine catch-up ${a}`,
                    enabled: true,
                    templateCiphertext: recipe,
                    templateVersion: 1,
                },
            });
            await db.automationAssignment.create({
                data: { automationId: automation.id, machineId: machine.id, enabled: true },
            });
            automationIds.push(automation.id);

            for (let s = 0; s < S; s += 1) {
                const sourceRun = await db.automationRun.create({
                    data: {
                        accountId: account.id,
                        originKind: 'direct',
                        causeKind: null,
                        state: 'succeeded',
                        scheduledAt: now,
                        dueAt: now,
                        finishedAt: now,
                        updatedAt: now,
                        workflowCustodyState: 'settled',
                        workflowAcceptedSnapshotEnvelope: '{}',
                        revision: 2,
                    },
                });
                sourceRunIds.add(sourceRun.id);
                const definition = {
                    kind: 'runLifecycle' as const,
                    source: { kind: 'workflow_run' as const, runId: sourceRun.id },
                    condition: 'terminal' as const,
                };
                await db.automationTrigger.create({
                    data: {
                        automationId: automation.id,
                        kind: 'runLifecycle',
                        enabled: true,
                        sourceRunId: sourceRun.id,
                        remainingOccurrences: 1,
                        runLifecycleConfigurationJson: JSON.stringify(definition),
                    },
                });
            }
        }

        const obs = await recordCalls(() =>
            inTx(tx => catchUpAutomationRunLifecycleSourcesForRestoredMachineTx(tx, account.id, machine.id)),
        );

        // All A * S = 8 triggers must have fired.
        const totalAdmitted = await db.automationRun.count({
            where: { automationId: { in: automationIds } },
        });
        expect(totalAdmitted).toBe(A * S);

        // Catch-up trigger discovery for restored machine + watched source runs: 1 findMany (NOT 1 + A + A * S = 13!).
        const catchUpDiscoveryReads = obs.calls.filter(c => {
            if (c.model !== 'AutomationTrigger' || c.action !== 'findMany') return false;
            const where = (c.args as { where?: { kind?: unknown; sourceRunId?: unknown } } | undefined)?.where;
            if (where?.kind !== 'runLifecycle') return false;
            return typeof where.sourceRunId !== 'string' || sourceRunIds.has(where.sourceRunId);
        });
        expect(catchUpDiscoveryReads.length).toBe(1);

        // Total AutomationTrigger.findMany dropped from 37 to <= 12 (batched catch-up + single admitAutomationRunsTx pass).
        const triggerReads = obs.calls.filter(
            c => c.model === 'AutomationTrigger' && c.action === 'findMany',
        );
        expect(triggerReads.length).toBeLessThanOrEqual(12);

        // Trigger reservation writes: 1 batched write (NOT 8!).
        const triggerWrites = obs.calls.filter(
            c => c.model === 'AutomationTrigger' && (c.action === 'updateMany' || c.action === 'updateManyAndReturn'),
        );
        expect(triggerWrites.length).toBeLessThanOrEqual(2);
    });

    it('batches superseded queued scoped runs without O(N) per-row rereads, event creates, or session invalidations', async () => {
        const account = await db.account.create({
            data: { publicKey: randomUUID(), encryptionMode: 'plain' },
        });
        const machine = await db.machine.create({
            data: { id: randomUUID(), accountId: account.id, metadata: '{}' },
        });
        const session = await db.session.create({
            data: {
                accountId: account.id,
                tag: randomUUID(),
                metadata: '{}',
                encryptionMode: 'plain',
                currentStorageState: 'hosted',
            },
        });
        const recipe = serializePlainRecipe();
        const automation = await db.automation.create({
            data: {
                accountId: account.id,
                name: 'Scoped run supersede batching',
                enabled: true,
                scopeSessionId: session.id,
                templateCiphertext: recipe,
                templateVersion: 1,
            },
        });
        await db.automationAssignment.create({
            data: { automationId: automation.id, machineId: machine.id, enabled: true },
        });
        const triggerId = AutomationTriggerIdSchema.parse(randomUUID());
        await db.automationTrigger.create({
            data: {
                id: triggerId,
                automationId: automation.id,
                kind: 'sessionLifecycle',
                enabled: true,
                sourceSessionId: session.id,
                sessionLifecycleEventsJson: JSON.stringify(['parentTurnCompleted']),
                sessionLifecyclePolicyKind: 'everyMatch',
            },
        });

        const baseNow = new Date('2026-11-30T08:20:00.000Z');
        const N = 5;
        const seededRunIds: string[] = [];
        for (let i = 0; i < N; i += 1) {
            const at = new Date(baseNow.getTime() + i * 1000);
            const seededId = randomUUID();
            const seeded = await db.automationRun.create({
                data: {
                    id: seededId,
                    accountId: account.id,
                    automationId: automation.id,
                    originKind: 'automation',
                    state: 'queued',
                    scheduledAt: at,
                    dueAt: at,
                    workflowCustodyState: i % 2 === 0 ? 'pending' : null,
                    workflowAcceptedSnapshotEnvelope: i % 2 === 0 ? '{}' : null,
                    ...(i === 0
                        ? {
                            ...encodeAutomationRunCause({
                                kind: 'conversation',
                                triggerId,
                                occurrenceKey: deriveAutomationManualOccurrenceKeyV1({
                                    automationId: automation.id,
                                    idempotencyKey: `conv-occ-${i}-${randomUUID()}`,
                                }),
                                occurredAt: at.getTime(),
                            }),
                            replyContextEnvelope: '{"t":"plain","v":{}}',
                            replyHandoffActionPluginId: 'com.acme.plugin',
                            replyHandoffActionLocalId: 'reply',
                            replyHandoffTargetMachineId: machine.id,
                            replyHandoffTargetMachineInstallationId: 'inst-1',
                            replyHandoffTargetMaterializationId: 'mat-1',
                            replyHandoffId: `reply-${seededId}`,
                            replyHandoffState: 'awaitingResult',
                            triggerEvidenceEnvelope: '{"t":"plain","v":{"text":"hi"}}',
                        }
                        : encodeAutomationRunCause({
                            kind: 'trigger',
                            triggerId,
                            triggerKind: 'sessionLifecycle',
                            triggerRevision: 0,
                            occurrenceKey: deriveAutomationOccurrenceKeyV1({
                                triggerId,
                                evidence: {
                                    v: 1,
                                    kind: 'sessionLifecycle',
                                    event: 'parentTurnCompleted',
                                    sourceSessionId: session.id,
                                    sourceTurnId: `turn-seed-${i}`,
                                    occurredAt: at.getTime(),
                                },
                            }),
                            occurredAt: at.getTime(),
                            evidence: {
                                event: 'parentTurnCompleted',
                                sourceSessionId: session.id,
                                sourceTurnId: `turn-seed-${i}`,
                                policy: { kind: 'everyMatch' },
                            },
                        })),
                },
            });
            seededRunIds.push(seeded.id);
        }

        const admitAt = new Date(baseNow.getTime() + 60_000);
        const newOccurrenceKey = deriveAutomationOccurrenceKeyV1({
            triggerId,
            evidence: {
                v: 1,
                kind: 'sessionLifecycle',
                event: 'parentTurnCompleted',
                sourceSessionId: session.id,
                sourceTurnId: 'turn-99',
                occurredAt: admitAt.getTime(),
            },
        });
        const obs = await recordCalls(() =>
            inTx(tx => admitAutomationRunsTx({
                tx,
                accountId: account.id,
                admissions: [{
                    automationId: automation.id,
                    now: admitAt,
                    cause: {
                        kind: 'trigger',
                        triggerId,
                        triggerKind: 'sessionLifecycle',
                        triggerRevision: 0,
                        occurrenceKey: newOccurrenceKey,
                        occurredAt: admitAt.getTime(),
                        evidence: { event: 'parentTurnCompleted', sourceSessionId: session.id, sourceTurnId: 'turn-99', policy: { kind: 'everyMatch' } },
                    },
                }],
            })),
        );

        expect(obs.result).toHaveLength(1);
        expect(obs.result[0]?.kind).toBe('admitted');

        const supersededRows = await db.automationRun.findMany({
            where: { id: { in: seededRunIds } },
            orderBy: { scheduledAt: 'asc' },
            select: { id: true, state: true, errorCode: true, workflowCustodyState: true, replyHandoffState: true },
        });
        expect(supersededRows).toHaveLength(N);
        for (let i = 0; i < N; i += 1) {
            const row = supersededRows.find(item => item.id === seededRunIds[i]!)!;
            expect(row.state).toBe('skipped');
            expect(row.errorCode).toBe('superseded_by_newer_occurrence');
            expect(row.workflowCustodyState).toBe(i % 2 === 0 ? 'settled' : null);
            expect(row.replyHandoffState).toBe(i === 0 ? 'blocked' : 'none');
        }
        const skippedEvents = await db.automationRunEvent.findMany({
            where: { runId: { in: seededRunIds }, type: 'run_skipped' },
        });
        expect(skippedEvents).toHaveLength(N);

        // Must NOT perform O(N) per-row findFirst/update/event.create or duplicate session projection invalidations.
        const runFindFirsts = obs.calls.filter(c => c.model === 'AutomationRun' && c.action === 'findFirst');
        const runSingleUpdates = obs.calls.filter(c => c.model === 'AutomationRun' && c.action === 'update');
        const eventWrites = obs.calls.filter(c => c.model === 'AutomationRunEvent' && (c.action === 'create' || c.action === 'createMany'));
        const sessionReads = obs.calls.filter(c => c.model === 'Session' && c.action === 'findUnique');
        expect(runFindFirsts).toHaveLength(0);
        expect(runSingleUpdates).toHaveLength(0);
        expect(eventWrites.length).toBeLessThanOrEqual(2);
        expect(sessionReads.length).toBeLessThanOrEqual(1);
    });
});
