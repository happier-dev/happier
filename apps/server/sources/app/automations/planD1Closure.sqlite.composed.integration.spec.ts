import { randomUUID } from "node:crypto";
import { AutomationTriggerIdSchema } from "@happier-dev/protocol";
import {
    sealWorkflowCheckpointStoredEnvelopeV1,
    serializeWorkflowStoredContentEnvelopeV1,
} from "@happier-dev/protocol/workflows/workflowStoredContentV1";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import { createInMemoryWorkflowCoordinatorStore, createTestWorkflowCoordinator } from '../../../../cli/scripts/testkit/workflowCoordinator';
import { listWorkflowRuns, reserveWorkflowRunObservation } from '@/app/workflows/workflowRunService';
import { db } from "@/storage/db";
import { inTx } from "@/storage/inTx";
import { createDatabaseIntegrationHarness } from "@/testkit/databaseIntegrationHarness";
import { createAutomationWorkflowRecipeFixture } from "@/testkit/automationWorkflowRecipe";

import { decodeAutomationRunCause } from './automationRunCauseCodec';
import { claimAutomationRun } from "./automationClaimService";
import { createAutomation, runAutomationNow } from "./automationCrudService";
import { admitDueAutomationScheduleTriggersTx } from "./automationRunQueueService";
import { runAutomationScheduleWorkerPass } from "./automationScheduleWorker";

const MACHINE_ID = "machine-d1-closure";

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

    it("D1-C01: starts one Agent for two concurrent occurrences with the same observation", async () => {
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
        const definition = {
            version: 1 as const,
            inputs: [{ name: 'snapshot', valueType: 'string' as const, required: true }],
            defaults: { agentTarget: { kind: 'agent' as const, identity: { pluginId: 'happier.agent.test', localId: 'test' } } },
            observationFingerprint: { kind: 'input' as const, name: 'snapshot' },
            blocks: [{ kind: 'step' as const, id: 'investigate', execution: { conversation: { kind: 'fresh' as const } },
                document: { text: 'Investigate the failed check.', references: [], attachments: [] },
                input: [], result: { kind: 'text' as const } }],
        };
        const checkout = { machineId: MACHINE_ID, directory: '/tmp/d1-closure', checkoutRootPath: '/tmp/d1-closure' };
        async function claimTick(tick: Date) {
            await runAutomationScheduleWorkerPass({ now: tick });
            const { run, accountCurrentness } = await claimAutomationRun({ accountId, machineId: MACHINE_ID, leaseDurationMs: 30_000,
                claimRequest: { machineInstallationId: `installation-${MACHINE_ID}`, nonce: `d1-concurrent-${randomUUID()}`,
                    expiresAt: new Date(Date.now() + 300_000) },
            });
            if (!run || !accountCurrentness) throw new Error('expected a due occurrence to be claimed');
            return { ...run, accountCurrentness };
        }
        const first = await claimTick(dueAt);
        const second = await claimTick(new Date(dueAt.getTime() + 60_000));
        const reserve = (claim: typeof first, key = Buffer.alloc(32, 7).toString('base64url')) => reserveWorkflowRunObservation({
            accountId, runId: claim.id, machineId: MACHINE_ID, parentAttempt: claim.attempt,
            accountCurrentness: claim.accountCurrentness,
            key,
        });
        const execute = (claim: typeof first) => createTestWorkflowCoordinator({
            store: createInMemoryWorkflowCoordinatorStore(),
            resolveWorkspace: async () => ({ ok: true, workspace: checkout }),
            executeStep: async (invocation) => {
                await invocation.beforeInputAdmission();
                agentStarts.push(claim.id);
                return { kind: 'completed', result: 'investigated' };
            },
        }).run({
            runId: claim.id, definition, inputs: { snapshot: 'same-failed-head' },
            automationCause: decodeAutomationRunCause(claim),
            executionTarget: { kind: 'session' },
            authorization: { admittedPermissionCeiling: 'default', principal: { kind: 'host' } },
            reserveObservation: async () => (await reserve(claim)).reserved,
        });
        expect(second.id).not.toBe(first.id);
        const outcomes = await Promise.all([execute(first), execute(second)]);
        expect(agentStarts).toHaveLength(1);
        expect(outcomes).toContainEqual(expect.objectContaining({ state: 'skipped', skippedReason: 'unchanged' }));
        expect(await db.automationRun.count({ where: { automationId: automation.id, observationReservationKey: { not: null } } })).toBe(1);

        const [winner, duplicate] = agentStarts[0] === first.id ? [first, second] : [second, first];
        expect(await reserve(winner)).toEqual({ reserved: true, runId: winner.id });
        expect(await reserve(winner, Buffer.alloc(32, 8).toString('base64url'))).toEqual({ reserved: true, runId: winner.id });
        expect(await reserve(duplicate)).toEqual({ reserved: false, runId: winner.id });
        await db.automationRun.update({ where: { id: winner.id }, data: { state: 'failed' } });

        const next = await claimTick(new Date(dueAt.getTime() + 120_000));
        expect(await reserve(next)).toEqual({ reserved: true, runId: next.id });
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

    it.each([undefined, "keep_latest", "allow_concurrent", "queue_all"] as const)("retains only the newest pending Session schedule tick (%s)", async (overlapPolicy) => {
        const session = await db.session.create({
            data: { accountId, tag: randomUUID(), metadata: "{}", active: true },
        });
        const triggerId = AutomationTriggerIdSchema.parse(randomUUID());
        const dueAt = new Date("2026-12-09T14:00:00.000Z");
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
                        schedule: { kind: "interval", everyMs: 60_000, scheduleExpr: null, timezone: null },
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
        const middleDue = new Date(dueAt.getTime() + 60_000);
        const lastDue = new Date(dueAt.getTime() + 120_000);
        const trigger = await db.automationTrigger.findUniqueOrThrow({ where: { id: triggerId } });
        for (const due of [middleDue, lastDue]) {
            await inTx((tx) => admitDueAutomationScheduleTriggersTx({
                tx, accountId, now: due,
                candidates: [{
                    triggerId,
                    expectedRevision: trigger.revision,
                    expectedNextRunAt: due,
                }],
            }));
        }
        const runs = await db.automationRun.findMany({
            where: { automationId: created.id, triggerId },
            orderBy: { causeScheduledFor: "asc" },
            select: { state: true, causeScheduledFor: true },
        });
        expect(runs.filter((run) => run.state === "queued")).toEqual([{ state: "queued", causeScheduledFor: lastDue }]);
        expect(runs[1]).toMatchObject({ state: "skipped", causeScheduledFor: middleDue });
    });
});
