import { createHash, randomUUID } from "node:crypto";
import { ActionsSettingsV1Schema, AutomationTriggerIdSchema, createActionExecutor } from "@happier-dev/protocol";
import { createDeploymentEnvironmentDetailV1 } from "@happier-dev/deployments/testing/v1";
import { PROJECT_READINESS_ACTION_IDS_V1 } from "@happier-dev/protocol/actions/projectReadinessActionIdsV1";
import { HealthCheckSourceConfigV1Schema } from "@happier-dev/protocol/activity/usageNoticeArtifactV1";
import { WORKFLOW_STARTER_EXAMPLES_V1 } from "@happier-dev/protocol/workflows/builtins/catalog";
import { createCanonicalJsonSigningInput } from "@happier-dev/protocol/crypto/canonicalJson";
import {
    openWorkflowCheckpointStoredEnvelopeV1,
    parseWorkflowStoredContentEnvelopeV1,
    sealWorkflowCheckpointStoredEnvelopeV1,
    sealWorkflowProgressStoredEnvelopeV1,
    serializeWorkflowStoredContentEnvelopeV1,
} from "@happier-dev/protocol/workflows/workflowStoredContentV1";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import { createInMemoryWorkflowCoordinatorStore, createTestWorkflowCoordinator } from '../../../../cli/scripts/testkit/workflowCoordinator';
import { buildWorkflowActionContext } from '../../../../cli/src/daemon/workflows/workflowActionContext';
import { withoutWorkflowStepRole } from '../../../../cli/src/daemon/workflows/workflowCoordinator.testkit';
import { createProjectReadinessActionForHost } from '../../../../cli/src/deployments/actions/projectReadiness';
import { readHealthCheckReadiness } from '../../../../cli/src/deployments/healthChecks/readiness';
import { listWorkflowRuns, recoverWorkflowInvocations, reserveWorkflowRunObservation, transitionWorkflowRun } from '@/app/workflows/workflowRunService';
import { db } from "@/storage/db";
import { createDatabaseIntegrationHarness } from "@/testkit/databaseIntegrationHarness";
import { createAutomationWorkflowRecipeFixture } from "@/testkit/automationWorkflowRecipe";
import { createDeferred } from "@/testkit/createDeferred";

import { decodeAutomationRunCause } from './automationRunCauseCodec';
import { claimAutomationRun } from "./automationClaimService";
import { createAutomation, runAutomationNow } from "./automationCrudService";
import { runAutomationScheduleWorkerPass } from "./automationScheduleWorker";

const MACHINE_ID = "machine-d1-closure";
const observationDefinition = {
    version: 1 as const,
    inputs: [{ name: 'snapshot', valueType: 'string' as const, required: true }],
    defaults: { agentTarget: { kind: 'agent' as const, identity: { pluginId: 'happier.agent.test', localId: 'test' } } },
    observationFingerprint: { kind: 'input' as const, name: 'snapshot' },
    blocks: [{ kind: 'step' as const, id: 'investigate', execution: { conversation: { kind: 'fresh' as const } },
        document: { text: 'Investigate the failed check.', references: [], attachments: [] },
        input: [], result: { kind: 'text' as const } }],
};

function executionRecipe() {
    return createAutomationWorkflowRecipeFixture({
        templateVersion: 1,
        directory: "/tmp/d1-closure",
        prompt: "D1 closure test recipe",
    });
}

describe("PLAN-D1 P1 Closure (server sqlite integration)", () => {
    let harness: Awaited<ReturnType<typeof createDatabaseIntegrationHarness>>;
    let accountId: string;

    beforeAll(async () => {
        harness = await createDatabaseIntegrationHarness({ tempDirPrefix: "plan-d1-closure-" });
        const account = await db.account.create({
            data: { id: `acct-d1-${randomUUID()}`, encryptionMode: "plain" },
            select: { id: true },
        });
        accountId = account.id;
        await db.machine.create({
            data: {
                id: MACHINE_ID,
                accountId,
                metadata: "{}",
                active: true,
                installationId: `installation-${MACHINE_ID}`,
            },
        });
    });

    afterEach(async () => {
        await db.automationRun.deleteMany({ where: { accountId } });
        await db.automationTrigger.deleteMany({ where: { automation: { accountId } } });
        await db.automationAssignment.deleteMany({ where: { automation: { accountId } } });
        await db.automation.deleteMany({ where: { accountId } });
    });

    afterAll(async () => {
        await harness?.close();
    });

    it("D1-C01: supplies lastSucceededRun checkpoint envelope on non-Session schedule automation claims", async () => {
        const triggerId = AutomationTriggerIdSchema.parse(randomUUID());
        const dueAt = new Date("2026-12-09T12:00:00.000Z");
        const created = await createAutomation({
            accountId,
            input: {
                automationId: randomUUID(),
                name: "Non-session fingerprint automation",
                enabled: true,
                executionRecipe: executionRecipe(),
                assignments: [{ machineId: MACHINE_ID }],
                triggers: [{
                    triggerId,
                    trigger: {
                        kind: "schedule",
                        enabled: true,
                        schedule: { kind: "interval", everyMs: 60_000, scheduleExpr: null, timezone: null },
                    },
                }],
            },
        });
        await db.automationTrigger.update({
            where: { id: triggerId },
            data: { nextRunAt: dueAt },
        });

        await runAutomationScheduleWorkerPass({ now: dueAt });
        const firstClaim = await claimAutomationRun({
            accountId,
            machineId: MACHINE_ID,
            leaseDurationMs: 30_000,
            claimRequest: {
                machineInstallationId: `installation-${MACHINE_ID}`,
                nonce: `d1-c01-first-${randomUUID()}`,
                expiresAt: new Date(Date.now() + 300_000),
            },
        });
        expect(firstClaim.run).not.toBeNull();
        expect(firstClaim.run!.lastSucceededRun).toBeUndefined();

        const checkpointEnvelope = serializeWorkflowStoredContentEnvelopeV1(
            sealWorkflowCheckpointStoredEnvelopeV1({
                mode: "plain",
                binding: { v: 1, purpose: "checkpoint", accountId, runId: firstClaim.run!.id },
                checkpoint: {
                    kind: "happier.workflow-checkpoint.v1",
                    rootRecordId: "root-1",
                    nextSequence: "1",
                    frontier: { nextBlockOrdinal: 1, paused: false },
                    observationFingerprint: "ci-sha-123:test-unit",
                    observationFingerprintRevision: { headerVersion: 1, bodyVersion: 1 },
                },
            }),
        );
        await db.automationRun.update({
            where: { id: firstClaim.run!.id },
            data: {
                state: "succeeded",
                finishedAt: new Date(dueAt.getTime() + 5_000),
                workflowCheckpointEnvelope: checkpointEnvelope,
            },
        });

        const secondDue = new Date(dueAt.getTime() + 60_000);
        await db.automationTrigger.update({
            where: { id: triggerId },
            data: { nextRunAt: secondDue },
        });
        await runAutomationScheduleWorkerPass({ now: secondDue });

        const secondClaim = await claimAutomationRun({
            accountId,
            machineId: MACHINE_ID,
            leaseDurationMs: 30_000,
            claimRequest: {
                machineInstallationId: `installation-${MACHINE_ID}`,
                nonce: `d1-c01-second-${randomUUID()}`,
                expiresAt: new Date(Date.now() + 300_000),
            },
        });
        expect(secondClaim.run).not.toBeNull();
        expect(secondClaim.run!.automationId).toBe(created.id);
        expect(secondClaim.run!.lastSucceededRun).toEqual({
            runId: firstClaim.run!.id,
            checkpointEnvelope,
        });
    });

    it("D1-C01: starts one Agent for concurrent observations and retries an interrupted repair", async () => {
        const triggerId = AutomationTriggerIdSchema.parse(randomUUID());
        const dueAt = new Date("2026-12-09T12:00:00.000Z");
        const automation = await createAutomation({ accountId, input: {
            automationId: randomUUID(), name: "Concurrent check", enabled: true,
            executionRecipe: executionRecipe(), assignments: [{ machineId: MACHINE_ID }],
            triggers: [{ triggerId, trigger: { kind: "schedule", enabled: true, overlapPolicy: "allow_concurrent",
                schedule: { kind: "interval", everyMs: 60_000, scheduleExpr: null, timezone: null } } }],
        } });
        await db.automationTrigger.update({ where: { id: triggerId }, data: { nextRunAt: dueAt } });
        const agentStarts: string[] = [];
        const checkout = { machineId: MACHINE_ID, directory: '/tmp/d1-closure', checkoutRootPath: '/tmp/d1-closure' };
        async function claimRun(tick?: Date) {
            if (tick) await runAutomationScheduleWorkerPass({ now: tick });
            const { run, accountCurrentness } = await claimAutomationRun({ accountId, machineId: MACHINE_ID, leaseDurationMs: 30_000,
                claimRequest: { machineInstallationId: `installation-${MACHINE_ID}`, nonce: `d1-concurrent-${randomUUID()}`,
                    expiresAt: new Date(Date.now() + 300_000) },
            });
            if (!run || !accountCurrentness) throw new Error('expected a due occurrence to be claimed');
            return { ...run, accountCurrentness };
        }
        const first = await claimRun(dueAt);
        const second = await claimRun(new Date(dueAt.getTime() + 60_000));
        const firstStore = createInMemoryWorkflowCoordinatorStore();
        const secondStore = createInMemoryWorkflowCoordinatorStore();
        const reserve = (claim: typeof first, key = Buffer.alloc(32, 7).toString('base64url')) => reserveWorkflowRunObservation({
            accountId, runId: claim.id, machineId: MACHINE_ID, parentAttempt: claim.attempt,
            accountCurrentness: claim.accountCurrentness,
            key,
        });
        const execute = (claim: typeof first, store: typeof firstStore, failRepair = false) => createTestWorkflowCoordinator({
            store,
            resolveWorkspace: async () => ({ ok: true, workspace: checkout }),
            executeStep: async (invocation) => {
                await invocation.beforeInputAdmission();
                agentStarts.push(claim.id);
                return failRepair
                    ? { kind: 'failed', code: 'repair_failed' }
                    : { kind: 'completed', result: 'investigated' };
            },
        }).run({
            runId: claim.id, definition: observationDefinition, inputs: { snapshot: 'same-failed-head' },
            automationCause: decodeAutomationRunCause(claim),
            executionTarget: { kind: 'session' },
            authorization: { admittedPermissionCeiling: 'default', principal: { kind: 'host' } },
            reserveObservation: async () => (await reserve(claim)).reserved,
        });
        expect(second.id).not.toBe(first.id);
        const [firstOutcome, secondOutcome] = await Promise.all([execute(first, firstStore, true), execute(second, secondStore, true)]);
        expect(agentStarts).toHaveLength(1);
        expect([firstOutcome, secondOutcome]).toContainEqual(expect.objectContaining({ state: 'skipped', skippedReason: 'unchanged' }));
        expect(await db.automationRun.count({ where: { automationId: automation.id, observationReservationKey: { not: null } } })).toBe(1);

        const [winner, duplicate, winnerStore, failure] = agentStarts[0] === first.id
            ? [first, second, firstStore, firstOutcome] as const
            : [second, first, secondStore, secondOutcome] as const;
        expect(await reserve(winner)).toEqual({ reserved: true, runId: winner.id });
        expect(await reserve(winner, Buffer.alloc(32, 8).toString('base64url'))).toEqual({ reserved: true, runId: winner.id });
        expect(await reserve(duplicate)).toEqual({ reserved: false, runId: winner.id });
        expect(failure).toMatchObject({ state: 'interrupted', reason: 'repair_failed' });
        const failedStep = winnerStore.list().find(row => row.blockKind === 'step' && row.lifecycle === 'failed');
        if (!failedStep) throw new Error('expected a failed repair step');

        const rootId = randomUUID();
        // Bridge the in-memory coordinator fixture into the server's real step recovery operation.
        const invocation = (id: string, parentRecordId: string | null, sequence: bigint, attempt: bigint) => ({
            id, runId: winner.id, parentRecordId, sequence, attempt, memberOrdinal: 0n,
            contentEnvelope: serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
                mode: 'plain',
                binding: { v: 1, purpose: 'invocation_progress', accountId, runId: winner.id, recordId: id,
                    sequence: String(sequence), parentRecordId, memberOrdinal: '0', attempt: String(attempt) },
                progress: { kind: 'happier.workflow-progress.v1', blockKind: parentRecordId === null ? 'root' : 'step',
                    invocationPath: parentRecordId === null ? { blockId: '$root', scope: [] } : failedStep.path,
                    attempt: String(attempt), logicalInvocationRecordId: parentRecordId === null ? id : failedStep.recordId,
                    ...(attempt > 0n ? { previousAttemptRecordId: failedStep.recordId } : {}) },
            })),
        });
        await db.workflowRunInvocation.createMany({ data: [
            { ...invocation(rootId, null, 0n, 0n), lifecycle: 'running' },
            { ...invocation(failedStep.recordId, rootId, 1n, 0n), lifecycle: 'failed' },
        ] });
        function checkpoint(runId: string, rootRecordId: string, nextSequence: string, frontier: Awaited<ReturnType<typeof winnerStore.readFrontier>>, fingerprint?: string) {
            return serializeWorkflowStoredContentEnvelopeV1(sealWorkflowCheckpointStoredEnvelopeV1({
                mode: 'plain', binding: { v: 1, purpose: 'checkpoint', accountId, runId },
                checkpoint: { kind: 'happier.workflow-checkpoint.v1', rootRecordId, nextSequence, frontier,
                    ...(fingerprint === undefined ? {} : { observationFingerprint: fingerprint }) },
            }));
        }
        const interrupted = await transitionWorkflowRun({
            accountId, runId: winner.id, machineId: MACHINE_ID, parentAttempt: winner.attempt,
            accountCurrentness: winner.accountCurrentness, expectedRevision: winner.revision,
            checkpointEnvelope: checkpoint(winner.id, rootId, '2', await winnerStore.readFrontier()),
            state: failure.state, errorCode: failure.reason,
        });
        expect(interrupted).toMatchObject({ state: 'interrupted', errorCode: 'repair_failed' });

        const next = await claimRun(new Date(dueAt.getTime() + 120_000));
        const nextStore = createInMemoryWorkflowCoordinatorStore();
        const retried = await execute(next, nextStore);
        expect(retried).toMatchObject({ state: 'succeeded', observationFingerprint: 'same-failed-head' });
        expect(agentStarts).toEqual([winner.id, next.id]);
        if (typeof retried.observationFingerprint !== 'string') throw new Error('expected the successful fingerprint');
        expect(await transitionWorkflowRun({
            accountId, runId: next.id, machineId: MACHINE_ID, parentAttempt: next.attempt,
            accountCurrentness: next.accountCurrentness, expectedRevision: next.revision,
            checkpointEnvelope: checkpoint(next.id, 'root', '1', await nextStore.readFrontier(), retried.observationFingerprint),
            state: retried.state, custodyState: 'settled',
        })).toMatchObject({ state: 'succeeded' });

        const retry = invocation(randomUUID(), rootId, 2n, 1n);
        const resumedCheckpoint = checkpoint(winner.id, rootId, '3', await winnerStore.readFrontier());
        expect(await recoverWorkflowInvocations({
            accountId, runId: winner.id, accountCurrentness: winner.accountCurrentness, expectedRevision: interrupted.revision,
            checkpointEnvelope: resumedCheckpoint,
            recoveries: [{ invocationId: failedStep.recordId, newInvocationId: retry.id, contentEnvelope: retry.contentEnvelope }],
        })).toMatchObject({ run: { state: 'queued' } });
        await winnerStore.admitReplacement({ kind: 'retry', prior: failedStep, recordId: retry.id });
        const resumed = await claimRun();
        expect(resumed.id).toBe(winner.id);
        const resumedResult = await execute(resumed, winnerStore);
        expect(resumedResult).toMatchObject({ state: 'skipped', skippedReason: 'unchanged' });
        expect(agentStarts).toEqual([winner.id, next.id]);
        expect(await transitionWorkflowRun({
            accountId, runId: resumed.id, machineId: MACHINE_ID, parentAttempt: resumed.attempt,
            accountCurrentness: resumed.accountCurrentness, expectedRevision: resumed.revision,
            checkpointEnvelope: resumedCheckpoint, state: resumedResult.state, errorCode: resumedResult.skippedReason,
        })).toMatchObject({ state: 'skipped', skippedReason: 'unchanged' });
    });

    it.each([
        { name: 'confirmed health', readings: ['down', 'down', 'up', 'down', 'down'],
            outcomes: ['succeeded', 'skipped/unchanged', 'skipped/no_work', 'succeeded', 'skipped/unchanged'],
            starts: [1, 0, 0, 1, 0], failAfterReservation: false },
        { name: 'unavailable reading', readings: ['down', 'down', 'unavailable', 'down', 'down'],
            outcomes: ['succeeded', 'skipped/unchanged', 'failed/source_unavailable', 'skipped/unchanged', 'skipped/unchanged'],
            starts: [1, 0, 0, 0, 0], failAfterReservation: false },
        { name: 'failed repeat after reservation', readings: ['down', 'up', 'up', 'down', 'down'],
            outcomes: ['succeeded', 'skipped/no_work', 'failed/source_unavailable', 'succeeded', 'skipped/unchanged'],
            starts: [1, 0, 0, 1, 0], failAfterReservation: true },
    ] as const)('uses the last confirmed deployment reading ($name)', async scenario => {
        const starter = WORKFLOW_STARTER_EXAMPLES_V1.find(example => example.key === 'check-first-deployment-health');
        if (!starter) throw new Error('Missing Deployment Health starter');
        const definition = withoutWorkflowStepRole({
            ...starter.definition, defaults: observationDefinition.defaults,
            ...(scenario.failAfterReservation ? {
                inputs: [...(starter.definition.inputs ?? []), { name: 'failAfterReading', valueType: 'boolean', required: true }],
                blocks: starter.definition.blocks.flatMap(block => block.id === 'check' ? [block, {
                    kind: 'code' as const, id: 'confirm-reading',
                    input: [{ kind: 'input' as const, name: 'failAfterReading' }],
                    code: "if (input) throw Object.assign(new Error('Could not confirm reading'), { code: 'source_unavailable' }); return {};",
                }] : [block]),
            } : {}),
        }, 'diagnose-deploy');
        const triggerId = AutomationTriggerIdSchema.parse(randomUUID());
        const dueAt = new Date('2026-12-09T12:00:00.000Z');
        await createAutomation({ accountId, input: {
            automationId: randomUUID(), name: 'Deployment health observations', enabled: true,
            executionRecipe: executionRecipe(), assignments: [{ machineId: MACHINE_ID }],
            triggers: [{ triggerId, trigger: { kind: 'schedule', enabled: true,
                schedule: { kind: 'interval', everyMs: 60_000, scheduleExpr: null, timezone: null } } }],
        } });
        await db.automationTrigger.update({ where: { id: triggerId }, data: { nextRunAt: dueAt } });
        const healthCheck = { automationId: randomUUID(), triggerId: AutomationTriggerIdSchema.parse(randomUUID()),
            enabled: true, source: HealthCheckSourceConfigV1Schema.parse({
                v: 1, subject: { kind: 'environment', environmentId: 'production' }, checks: [{
                    checkId: 'http', kind: { pluginId: 'happier.machine.services', localId: 'http' },
                    binding: { kind: 'healthCheck' }, config: { endpoint: 'https://example.test/health', expectStatus: 200 },
                    periodMs: 60_000, consecutiveFailuresBeforeAlerting: 1,
                }],
            }) };
        const actionsSettings = ActionsSettingsV1Schema.parse({
            v: 1,
            actions: {},
            approvalWaivedSurfaces: {
                [PROJECT_READINESS_ACTION_IDS_V1[0]]: ['agent'],
                'machines.command.run': ['agent'],
            },
        });
        const starts: number[] = [];
        const outcomes: string[] = [];
        for (const [tick, status] of scenario.readings.entries()) {
            const now = new Date(dueAt.getTime() + tick * 60_000);
            await runAutomationScheduleWorkerPass({ now });
            const { run, accountCurrentness } = await claimAutomationRun({
                accountId, machineId: MACHINE_ID, leaseDurationMs: 30_000,
                claimRequest: { machineInstallationId: `installation-${MACHINE_ID}`, nonce: randomUUID(),
                    expiresAt: new Date(Date.now() + 300_000) },
            });
            if (!run || !accountCurrentness) throw new Error('Expected claimed Schedule Run');
            const projectReadinessRead = createProjectReadinessActionForHost({
                readEnvironment: async () => ({ kind: 'available', durableData: 'absent',
                    detail: createDeploymentEnvironmentDetailV1() }),
                readHealthAndAlerts: async () => [{
                    health: readHealthCheckReadiness({
                        source: { kind: 'unconfigured' }, observerMachineId: null, observerOnline: null, domains: [],
                        observeHealthChecks: true, homeChecks: [{ ...healthCheck,
                            ...(status === 'unavailable' ? {} : { result: { status, observedAt: now.getTime() } }) }],
                    }),
                    alerts: { status: 'ready', reason: 'health_alerts_configured' },
                }],
            });
            const executor = createActionExecutor({ projectReadinessRead });
            const store = createInMemoryWorkflowCoordinatorStore();
            let agentStarts = 0;
            const result = await createTestWorkflowCoordinator({
                store,
                resolveWorkspace: async () => ({ ok: true, workspace: { machineId: MACHINE_ID,
                    directory: process.cwd(), checkoutRootPath: process.cwd() } }),
                action: { executor, buildContext: async execution => ({
                    ...buildWorkflowActionContext(execution), serverId: 'home', runtimeAccountId: accountId, actionsSettings,
                }),
                    observeRun: async () => { throw new Error('Unexpected detached Action'); } },
                executeStep: async ({ beforeInputAdmission }) => {
                    await beforeInputAdmission();
                    agentStarts += 1;
                    return { kind: 'completed', result: 'investigated' };
                },
            }).run({
                runId: run.id, definition, inputs: {
                    readinessScope: { serverId: 'home', machineId: MACHINE_ID, projectId: 'project',
                        environments: [{ environmentId: 'production', expectedRevision: 1 }] },
                    backupAutomationIds: [],
                    ...(scenario.failAfterReservation ? { failAfterReading: tick === 2 } : {}),
                }, executionTarget: { kind: 'session' }, automationCause: decodeAutomationRunCause(run),
                authorization: { principal: { kind: 'host' } },
                reserveObservation: async reading => (await reserveWorkflowRunObservation({
                    accountId, runId: run.id, machineId: MACHINE_ID, parentAttempt: run.attempt, accountCurrentness,
                    key: createHash('sha256').update(createCanonicalJsonSigningInput(reading)).digest('base64url'),
                })).reserved,
            });
            if (result.state !== 'succeeded' && result.state !== 'skipped' && result.state !== 'failed') {
                throw new Error(`Unexpected Run outcome ${result.state}: ${result.reason}`);
            }
            const errorCode = result.skippedReason ?? result.reason;
            if (errorCode === 'approvals_not_supported' || errorCode === 'approval_required') {
                const leaf = store.list().find(row => row.reason === errorCode);
                throw new Error(`The scheduled test Workflow lacked approval for ${leaf?.blockId}: ${leaf?.reasonMessage ?? errorCode}`);
            }
            const checkpointEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowCheckpointStoredEnvelopeV1({
                mode: 'plain', binding: { v: 1, purpose: 'checkpoint', accountId, runId: run.id },
                checkpoint: { kind: 'happier.workflow-checkpoint.v1', rootRecordId: 'root', nextSequence: '1',
                    frontier: { nextBlockOrdinal: 1, paused: false },
                    ...(result.state === 'succeeded' && result.observationFingerprint !== undefined
                        ? { observationFingerprint: result.observationFingerprint } : {}) },
            }));
            const settled = await transitionWorkflowRun({ accountId, runId: run.id, machineId: MACHINE_ID,
                parentAttempt: run.attempt, expectedRevision: run.revision, accountCurrentness, custodyState: 'settled', checkpointEnvelope,
                state: result.state, ...(errorCode !== undefined ? { errorCode } : {}) });
            outcomes.push(settled.state === 'succeeded' ? settled.state : `${settled.state}/${settled.errorCode}`);
            starts.push(agentStarts);
        }
        expect.soft(outcomes).toEqual(scenario.outcomes);
        expect(starts).toEqual(scenario.starts);
    });

    it.each([
        'older first', 'newer first', 'same reading after success', 'success without a reading', 'changed reading', 'number changes',
    ] as const)(
        'keeps the newest successful observation across overlapping claims (%s)', async (order) => {
            const triggerId = AutomationTriggerIdSchema.parse(randomUUID());
            const dueAt = new Date('2026-12-09T12:00:00.000Z');
            const automation = await createAutomation({ accountId, input: {
                automationId: randomUUID(), name: 'Overlapping observations', enabled: true,
                executionRecipe: executionRecipe(), assignments: [{ machineId: MACHINE_ID }],
                triggers: [{ triggerId, trigger: { kind: 'schedule', enabled: true, overlapPolicy: 'allow_concurrent',
                    schedule: { kind: 'interval', everyMs: 60_000, scheduleExpr: null, timezone: null } } }],
            } });
            await db.automationTrigger.update({ where: { id: triggerId }, data: { nextRunAt: dueAt } });
            async function claim(tick?: number) {
                if (tick !== undefined) await runAutomationScheduleWorkerPass({ now: new Date(dueAt.getTime() + tick * 60_000) });
                const { run, accountCurrentness } = await claimAutomationRun({ accountId, machineId: MACHINE_ID, leaseDurationMs: 30_000,
                    claimRequest: { machineInstallationId: `installation-${MACHINE_ID}`, nonce: randomUUID(),
                        expiresAt: new Date(Date.now() + 300_000) } });
                if (!run || !accountCurrentness) throw new Error('expected a due occurrence to be claimed');
                return { ...run, accountCurrentness };
            }
            const starts: string[] = [];
            async function execute(run: Awaited<ReturnType<typeof claim>>, snapshot: string | number | undefined, agent?: () => Promise<void>) {
                const cause = decodeAutomationRunCause(run);
                const previous = run.lastSucceededRun;
                const opened = previous && openWorkflowCheckpointStoredEnvelopeV1({ mode: 'plain',
                    binding: { v: 1, purpose: 'checkpoint', accountId, runId: previous.runId },
                    envelope: parseWorkflowStoredContentEnvelopeV1(previous.checkpointEnvelope) });
                const fingerprint = opened?.kind === 'available' ? opened.content.observationFingerprint : undefined;
                const result = await createTestWorkflowCoordinator({
                    store: createInMemoryWorkflowCoordinatorStore(),
                    resolveWorkspace: async () => ({ ok: true, workspace: { machineId: MACHINE_ID,
                        directory: '/tmp/d1-closure', checkoutRootPath: '/tmp/d1-closure' } }),
                    executeStep: async (invocation) => {
                        await invocation.beforeInputAdmission();
                        starts.push(run.id);
                        await agent?.();
                        return { kind: 'completed', result: 'investigated' };
                    },
                }).run({
                    runId: run.id,
                    definition: snapshot === undefined
                        ? { ...observationDefinition, inputs: [], observationFingerprint: undefined }
                        : typeof snapshot === 'number'
                            ? { ...observationDefinition, inputs: [{ name: 'snapshot', valueType: 'number', required: true }] }
                            : observationDefinition,
                    inputs: snapshot === undefined ? {} : { snapshot }, automationCause: cause,
                    executionTarget: { kind: 'session' },
                    authorization: { admittedPermissionCeiling: 'default', principal: { kind: 'host' } },
                    ...(fingerprint !== undefined ? { previousObservationFingerprint: { fingerprint } } : {}),
                    bypassObservationDedupe: cause.kind === 'manual',
                    ...(cause.kind === 'trigger' ? { reserveObservation: async reading => (await reserveWorkflowRunObservation({
                        accountId, runId: run.id, machineId: MACHINE_ID, parentAttempt: run.attempt,
                        accountCurrentness: run.accountCurrentness,
                        key: createHash('sha256').update(createCanonicalJsonSigningInput(reading)).digest('base64url'),
                    })).reserved } : {}),
                });
                if (result.state !== 'succeeded' && result.state !== 'skipped') throw new Error(`unexpected outcome ${result.state}`);
                const checkpointEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowCheckpointStoredEnvelopeV1({
                    mode: 'plain', binding: { v: 1, purpose: 'checkpoint', accountId, runId: run.id },
                    checkpoint: { kind: 'happier.workflow-checkpoint.v1', rootRecordId: 'root', nextSequence: '1',
                        frontier: { nextBlockOrdinal: 1, paused: false },
                        ...(result.state === 'succeeded' && result.observationFingerprint !== undefined
                            ? { observationFingerprint: result.observationFingerprint } : {}) },
                }));
                await transitionWorkflowRun({ accountId, runId: run.id, machineId: MACHINE_ID, parentAttempt: run.attempt,
                    expectedRevision: run.revision, accountCurrentness: run.accountCurrentness, checkpointEnvelope,
                    state: result.state, custodyState: 'settled',
                    ...(result.state === 'skipped' ? { errorCode: result.skippedReason } : {}) });
                return result;
            }

            if (order === 'number changes') {
                const outcomes = [
                    [1, { state: 'succeeded', observationFingerprint: 1 }],
                    [1, { state: 'skipped', skippedReason: 'unchanged' }],
                    [3, { state: 'succeeded', observationFingerprint: 3 }],
                    [2, { state: 'succeeded', observationFingerprint: 2 }],
                ] as const;
                const runIds: string[] = [];
                for (const [tick, [reading, expected]] of outcomes.entries()) {
                    const run = await claim(tick);
                    runIds.push(run.id);
                    expect(await execute(run, reading)).toMatchObject(expected);
                }
                expect(starts).toEqual([runIds[0], runIds[2], runIds[3]]);
                return;
            }

            if (order === 'success without a reading' || order === 'changed reading') {
                const first = await claim(0);
                expect(await execute(first, 'A')).toMatchObject({ state: 'succeeded', observationFingerprint: 'A' });
                const middle = await claim(1);
                const reading = order === 'changed reading' ? 'B' : undefined;
                const middleResult = await execute(middle, reading);
                expect(middleResult.state).toBe('succeeded');
                expect(middleResult.observationFingerprint).toBe(reading);

                const last = await claim(2);
                // Claims still expose the latest successful checkpoint, even without an observation.
                expect(last.lastSucceededRun?.runId).toBe(middle.id);
                if (order === 'success without a reading') {
                    expect.soft(await execute(last, 'A')).toMatchObject({ state: 'skipped', skippedReason: 'unchanged' });
                    expect(starts).toEqual([first.id, middle.id]);
                } else {
                    expect(await execute(last, 'A')).toMatchObject({ state: 'succeeded', observationFingerprint: 'A' });
                    expect(starts).toEqual([first.id, middle.id, last.id]);
                }
                return;
            }

            const baseline = await claim(0);
            expect(await execute(baseline, 'X')).toMatchObject({ state: 'succeeded' });
            const older = await claim(1);
            const newer = await claim(2);
            expect(older.lastSucceededRun?.runId).toBe(baseline.id);
            expect(newer.lastSucceededRun?.runId).toBe(baseline.id);

            if (order === 'same reading after success') {
                expect(await execute(newer, 'Z')).toMatchObject({ state: 'succeeded' });
                expect(await execute(older, 'Z')).toMatchObject({ state: 'skipped', skippedReason: 'unchanged' });
                expect(starts).toEqual([baseline.id, newer.id]);
            } else {
                const olderStarted = createDeferred<void>();
                const newerStarted = createDeferred<void>();
                const releaseOlder = createDeferred<void>();
                const releaseNewer = createDeferred<void>();
                const olderResult = execute(older, 'Y', async () => { olderStarted.resolve(); await releaseOlder.promise; });
                try {
                    await Promise.race([olderStarted.promise, olderResult]);
                    const newerResult = execute(newer, 'Z', async () => { newerStarted.resolve(); await releaseNewer.promise; });
                    try {
                        await Promise.race([newerStarted.promise, newerResult]);
                        expect(starts).toEqual([baseline.id, older.id, newer.id]);
                        const [first, second] = order === 'older first'
                            ? [[releaseOlder, olderResult], [releaseNewer, newerResult]] as const
                            : [[releaseNewer, newerResult], [releaseOlder, olderResult]] as const;
                        first[0].resolve();
                        expect(await first[1]).toMatchObject({ state: 'succeeded' });
                        second[0].resolve();
                        expect(await second[1]).toMatchObject({ state: 'succeeded' });
                    } finally {
                        releaseNewer.resolve();
                        await newerResult;
                    }
                } finally {
                    releaseOlder.resolve();
                    await olderResult;
                }
            }

            const next = await claim(3);
            expect.soft(next.lastSucceededRun?.runId).toBe(newer.id);
            expect.soft(await execute(next, 'Z')).toMatchObject({ state: 'skipped', skippedReason: 'unchanged' });
            const manual = await runAutomationNow({ accountId, automationId: automation.id });
            const manualClaim = await claim();
            expect(manualClaim.id).toBe(manual.id);
            expect(decodeAutomationRunCause(manualClaim).kind).toBe('manual');
            expect(await execute(manualClaim, 'Z')).toMatchObject({ state: 'succeeded' });
            expect(starts.at(-1)).toBe(manual.id);
            if (order !== 'same reading after success') {
                expect(await execute(await claim(4), 'Y')).toMatchObject({ state: 'succeeded' });
            }
        });

    it("rejects an unsupported persisted schedule policy while admitting and coalescing its valid sibling", async () => {
        const invalidPolicyTriggerId = AutomationTriggerIdSchema.parse(randomUUID());
        const overlapTriggerId = AutomationTriggerIdSchema.parse(randomUUID());
        const dueAt = new Date("2026-12-09T13:00:00.000Z");

        const created = await createAutomation({
            accountId,
            input: {
                automationId: randomUUID(),
                name: "Schedule policy skipped settlement",
                enabled: true,
                executionRecipe: executionRecipe(),
                assignments: [{ machineId: MACHINE_ID }],
                triggers: [
                    {
                        triggerId: invalidPolicyTriggerId,
                        trigger: {
                            kind: "schedule",
                            enabled: true,
                            schedule: { kind: "interval", everyMs: 60_000, scheduleExpr: null, timezone: null },
                        },
                    },
                    {
                        triggerId: overlapTriggerId,
                        trigger: {
                            kind: "schedule",
                            enabled: true,
                            schedule: { kind: "interval", everyMs: 60_000, scheduleExpr: null, timezone: null },
                        },
                    },
                ],
            },
        });

        await db.automationTrigger.update({
            where: { id: invalidPolicyTriggerId },
            data: {
                nextRunAt: dueAt,
                schedulePolicyEnvelope: JSON.stringify({ v: 1, overlapPolicy: "allow_concurrent", unsupported: true }),
            },
        });
        await db.automationTrigger.update({
            where: { id: overlapTriggerId },
            data: { nextRunAt: dueAt },
        });
        await runAutomationScheduleWorkerPass({ now: dueAt });

        await expect(db.automationRun.count({
            where: { automationId: created.id, triggerId: invalidPolicyTriggerId },
        })).resolves.toBe(0);
        const invalidPolicyTriggerAfter1 = await db.automationTrigger.findUniqueOrThrow({
            where: { id: invalidPolicyTriggerId },
            select: { nextRunAt: true },
        });
        expect(invalidPolicyTriggerAfter1.nextRunAt).toEqual(dueAt);

        const tick1OverlapRuns = await db.automationRun.findMany({
            where: { automationId: created.id, triggerId: overlapTriggerId },
        });
        expect(tick1OverlapRuns).toMatchObject([{ state: "queued" }]);
        const overlapTriggerAfter1 = await db.automationTrigger.findUniqueOrThrow({
            where: { id: overlapTriggerId },
            select: { nextRunAt: true },
        });
        expect(overlapTriggerAfter1.nextRunAt?.getTime()).toBe(dueAt.getTime() + 60_000);

        // Tick 2 while overlap trigger's Run is still queued: must record terminal
        // skipped/overlap_coalesced Run AND advance nextRunAt past tick 2.
        const secondDue = new Date(dueAt.getTime() + 60_000);
        await runAutomationScheduleWorkerPass({ now: secondDue });

        const tick2OverlapRuns = await db.automationRun.findMany({
            where: { automationId: created.id, triggerId: overlapTriggerId },
            orderBy: { createdAt: "asc" },
        });
        expect(tick2OverlapRuns).toMatchObject([
            { state: "queued" },
            { state: "skipped", errorCode: "overlap_coalesced" },
        ]);
        const overlapTriggerAfter2 = await db.automationTrigger.findUniqueOrThrow({
            where: { id: overlapTriggerId },
            select: { nextRunAt: true },
        });
        expect(overlapTriggerAfter2.nextRunAt?.getTime()).toBe(secondDue.getTime() + 60_000);

        const manual = await runAutomationNow({ accountId, automationId: created.id });
        expect(manual).toMatchObject({ state: "queued", causeKind: "manual", triggerId: null });
        await expect(db.automationTrigger.findUniqueOrThrow({
            where: { id: overlapTriggerId },
            select: { nextRunAt: true },
        })).resolves.toEqual(overlapTriggerAfter2);
    });

    it.each([
        { name: "new default", overlapPolicy: undefined, legacy: false, state: "skipped" },
        { name: "explicit concurrency", overlapPolicy: "allow_concurrent", legacy: false, state: "queued" },
        { name: "existing policy-less schedule", overlapPolicy: undefined, legacy: true, state: null },
    ] as const)("settles an overlapping Account schedule tick with $name", async ({ overlapPolicy, legacy, state }) => {
        const triggerId = AutomationTriggerIdSchema.parse(randomUUID());
        const firstDue = new Date("2026-12-09T14:00:00.000Z");
        const secondDue = new Date(firstDue.getTime() + 60_000);
        const created = await createAutomation({
            accountId,
            input: {
                automationId: randomUUID(),
                name: "Account schedule overlap",
                enabled: true,
                executionRecipe: executionRecipe(),
                assignments: [{ machineId: MACHINE_ID }],
                triggers: [{
                    triggerId,
                    trigger: {
                        kind: "schedule",
                        enabled: true,
                        ...(overlapPolicy ? { overlapPolicy } : {}),
                        schedule: { kind: "interval", everyMs: 60_000, scheduleExpr: null, timezone: null },
                    },
                }],
            },
        });
        await db.automationTrigger.update({
            where: { id: triggerId },
            data: { nextRunAt: firstDue, ...(legacy ? { schedulePolicyEnvelope: null } : {}) },
        });
        await runAutomationScheduleWorkerPass({ now: firstDue });
        const firstRun = await db.automationRun.findFirstOrThrow({
            where: { automationId: created.id, triggerId },
        });
        expect(firstRun.state).toBe("queued");

        await runAutomationScheduleWorkerPass({ now: secondDue });
        await expect(db.automationRun.findMany({
            where: { automationId: created.id, triggerId, id: { not: firstRun.id } },
            select: { state: true, errorCode: true },
        })).resolves.toEqual(state === null ? [] : [{
            state,
            errorCode: state === "skipped" ? "overlap_coalesced" : null,
        }]);
        // The person finds the skipped time where every other time of this schedule is listed.
        const listed = await listWorkflowRuns({ accountId, triggerId, pageByteLimit: 64_000 });
        expect(listed.runs.map(run => ({ state: run.state, skippedReason: run.skippedReason }))).toEqual([
            ...(state === null ? [] : [{ state, skippedReason: state === "skipped" ? "overlap_coalesced" : undefined }]),
            { state: "queued", skippedReason: undefined },
        ]);
        await expect(db.automationTrigger.findUniqueOrThrow({
            where: { id: triggerId },
            select: { nextRunAt: true },
        })).resolves.toEqual({
            nextRunAt: state === null ? firstDue : new Date(secondDue.getTime() + 60_000),
        });
    });

    it.each([undefined, "keep_latest", "allow_concurrent", "queue_all"] as const)("retains monthly Session schedule occurrences according to the saved policy (%s)", async (overlapPolicy) => {
        const session = await db.session.create({
            data: { accountId, tag: randomUUID(), metadata: "{}", active: true },
        });
        const triggerId = AutomationTriggerIdSchema.parse(randomUUID());
        const dueAt = new Date("2026-09-07T14:00:00.000Z");
        const created = await createAutomation({
            accountId,
            input: {
                automationId: randomUUID(),
                name: "Session schedule policy",
                scopeSessionId: session.id,
                enabled: true,
                executionRecipe: executionRecipe(),
                assignments: [{ machineId: MACHINE_ID }],
                triggers: [{
                    triggerId,
                    trigger: {
                        kind: "schedule",
                        enabled: true,
                        ...(overlapPolicy ? { overlapPolicy } : {}),
                        schedule: { kind: "cron", everyMs: null, scheduleExpr: "0 14 * * 1#1", timezone: "UTC" },
                    },
                }],
            },
        });
        await db.automationTrigger.update({ where: { id: triggerId }, data: { nextRunAt: dueAt } });
        await runAutomationScheduleWorkerPass({ now: dueAt });
        const claim = await claimAutomationRun({
            accountId, machineId: MACHINE_ID, leaseDurationMs: 30_000,
            claimRequest: {
                machineInstallationId: `installation-${MACHINE_ID}`,
                nonce: randomUUID(), expiresAt: new Date(Date.now() + 300_000),
            },
        });
        expect(claim.run?.triggerId).toBe(triggerId);
        // The computer makes no claims while these two monthly dates come due.
        const middleDue = new Date("2026-10-05T14:00:00.000Z");
        const lastDue = new Date("2026-11-02T14:00:00.000Z");
        for (const due of [middleDue, lastDue]) {
            await runAutomationScheduleWorkerPass({ now: due });
        }
        const runs = await db.automationRun.findMany({
            where: { automationId: created.id, triggerId },
            orderBy: { causeScheduledFor: "asc" },
            select: { state: true, causeScheduledFor: true },
        });
        expect(runs.filter((run) => run.state === "queued")).toEqual(overlapPolicy === "queue_all"
            ? [{ state: "queued", causeScheduledFor: middleDue }, { state: "queued", causeScheduledFor: lastDue }]
            : [{ state: "queued", causeScheduledFor: lastDue }]);
        expect(runs[1]).toMatchObject({
            state: overlapPolicy === "queue_all" ? "queued" : "skipped",
            causeScheduledFor: middleDue,
        });
    });
});
