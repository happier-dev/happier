import { randomUUID } from "node:crypto";
import { AutomationTriggerIdSchema } from "@happier-dev/protocol";
import {
    sealWorkflowCheckpointStoredEnvelopeV1,
    serializeWorkflowStoredContentEnvelopeV1,
} from "@happier-dev/protocol/workflows/workflowStoredContentV1";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import { db } from "@/storage/db";
import { inTx } from "@/storage/inTx";
import { createDatabaseIntegrationHarness } from "@/testkit/databaseIntegrationHarness";
import { createAutomationWorkflowRecipeFixture } from "@/testkit/automationWorkflowRecipe";

import { claimAutomationRun } from "./automationClaimService";
import { createAutomation } from "./automationCrudService";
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

    it("D1-C04-C05: records terminal skipped history and advances nextRunAt for schedule preflight rejection and overlapPolicy coalescing", async () => {
        const preflightTriggerId = AutomationTriggerIdSchema.parse(randomUUID());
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
                        triggerId: preflightTriggerId,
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
            where: { id: preflightTriggerId },
            data: { nextRunAt: dueAt },
        });
        await db.automationTrigger.update({
            where: { id: overlapTriggerId },
            data: { nextRunAt: dueAt },
        });
        const preflightTrigger = await db.automationTrigger.findUniqueOrThrow({ where: { id: preflightTriggerId } });
        const overlapTrigger = await db.automationTrigger.findUniqueOrThrow({ where: { id: overlapTriggerId } });

        // Tick 1: preflight trigger settles skipped/no_work and advances nextRunAt;
        // overlap trigger admits queued Run and advances nextRunAt.
        await inTx((tx) => admitDueAutomationScheduleTriggersTx({
            tx,
            accountId,
            now: dueAt,
            candidates: [
                {
                    triggerId: preflightTriggerId,
                    expectedRevision: preflightTrigger.revision,
                    expectedNextRunAt: dueAt,
                    preflightFilter: {
                        v: 1,
                        all: [{ path: ["triggerId"], op: "eq", value: "never-matches" }],
                    },
                },
                {
                    triggerId: overlapTriggerId,
                    expectedRevision: overlapTrigger.revision,
                    expectedNextRunAt: dueAt,
                    overlapPolicy: "keep_latest",
                },
            ],
        }));

        const tick1PreflightRuns = await db.automationRun.findMany({
            where: { automationId: created.id, triggerId: preflightTriggerId },
        });
        expect(tick1PreflightRuns).toMatchObject([{ state: "skipped", errorCode: "no_work" }]);
        const preflightTriggerAfter1 = await db.automationTrigger.findUniqueOrThrow({
            where: { id: preflightTriggerId },
            select: { nextRunAt: true },
        });
        expect(preflightTriggerAfter1.nextRunAt?.getTime()).toBe(dueAt.getTime() + 60_000);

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
        await inTx((tx) => admitDueAutomationScheduleTriggersTx({
            tx,
            accountId,
            now: secondDue,
            candidates: [
                {
                    triggerId: overlapTriggerId,
                    expectedRevision: overlapTrigger.revision,
                    expectedNextRunAt: secondDue,
                    overlapPolicy: "keep_latest",
                },
            ],
        }));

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
    });

    it.each([undefined, "keep_latest"] as const)("retains only the newest pending Session schedule tick (%s)", async (overlapPolicy) => {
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
                    ...(overlapPolicy ? { overlapPolicy } : {}),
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
