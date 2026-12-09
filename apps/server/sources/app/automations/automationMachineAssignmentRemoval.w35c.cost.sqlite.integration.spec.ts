import { randomUUID } from "node:crypto";

import {
    AutomationTriggerIdSchema,
    serializeAutomationStoredDefinitionExecutionRecipeV1,
} from "@happier-dev/protocol";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import { db } from "@/storage/db";
import { inTx } from "@/storage/inTx";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { captureSqlTelemetry } from "@/utils/sqlTelemetry";

import { runAutomationNow } from "./automationCrudService";
import { removeAutomationMachineAssignmentsTx } from "./automationMachineAssignmentRemoval";

type TelemetrySummary = NonNullable<Awaited<ReturnType<typeof captureSqlTelemetry>>["summary"]>;

function countStatements(summary: TelemetrySummary, verb: string, table: string): number {
    return (summary.sqlFingerprints ?? [])
        .filter((entry) => entry.verb === verb && entry.table === table)
        .reduce((acc, entry) => acc + entry.count, 0);
}

function storedRecipe(templateVersion: number): string {
    const serialized = serializeAutomationStoredDefinitionExecutionRecipeV1({
        v: 1,
        templateVersion,
        template: { t: "plain", v: { v: 1, prompt: "W35-C machine assignment removal cost recipe" } },
        triggerEvidence: null,
        target: {
            kind: "newSession",
            spawn: {
                executionTarget: { serverId: "server", machineId: "machine" },
                directory: { kind: "path", path: "/tmp/w35c-machine-assignment-removal" },
                agentTarget: {
                    kind: "agent",
                    identity: { pluginId: "happier.agent.codex", localId: "codex" },
                },
            },
        },
    });
    if (serialized.kind !== "available") throw new Error("Test recipe did not serialize");
    return serialized.serialized;
}

describe("W35-C automationMachineAssignmentRemoval SQL cost contract (SQLite)", () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-w35c-removal-cost-",
            initEncrypt: false,
            initAuth: false,
            env: {
                HAPPIER_SQL_TELEMETRY: "1",
                HAPPIER_SQL_TELEMETRY_FINGERPRINTS: "1",
            },
        });
    }, 180_000);

    afterAll(async () => {
        await harness?.close();
    });

    afterEach(async () => {
        harness.resetEnv();
        await harness.resetDbTables([
            () => db.accountChange.deleteMany(),
            () => db.automationEventCatalogState.deleteMany(),
            () => db.automationRunEvent.deleteMany(),
            () => db.automationRunAssignment.deleteMany(),
            () => db.automationRun.deleteMany(),
            () => db.automationTrigger.deleteMany(),
            () => db.automationAssignment.deleteMany(),
            () => db.automation.deleteMany(),
            () => db.machine.deleteMany(),
            () => db.account.deleteMany(),
        ]);
    });

    async function seedScenario(automationCount: number, openRunCount: number) {
        const account = await db.account.create({
            data: { encryptionMode: "plain" },
            select: { id: true },
        });
        const machineId = `mach-w35c-${randomUUID()}`;
        await db.machine.create({
            data: { id: machineId, accountId: account.id, metadata: "{}" },
            select: { id: true },
        });

        const automationIds: string[] = [];
        const runIds: string[] = [];
        const runningRunIds: string[] = [];
        const cursorDueAt = new Date("2026-09-01T12:00:00.000Z");

        for (let i = 0; i < automationCount; i += 1) {
            const automationId = `auto-w35c-${i}-${randomUUID()}`;
            const triggerId = AutomationTriggerIdSchema.parse(randomUUID());
            await db.automation.create({
                data: {
                    id: automationId,
                    accountId: account.id,
                    name: `W35-C Auto ${i}`,
                    enabled: true,
                    targetType: "new_session",
                    templateCiphertext: storedRecipe(1),
                    templateVersion: 1,
                    assignments: {
                        create: { machineId, enabled: true, priority: 0 },
                    },
                    triggers: {
                        create: {
                            id: triggerId,
                            kind: "schedule",
                            enabled: true,
                            revision: 0,
                            scheduleKind: "interval",
                            everyMs: 60_000,
                            nextRunAt: cursorDueAt,
                        },
                    },
                },
                select: { id: true },
            });
            automationIds.push(automationId);
        }

        for (let i = 0; i < openRunCount; i += 1) {
            const automationId = automationIds[i % automationIds.length]!;
            const admitted = await runAutomationNow({
                accountId: account.id,
                automationId,
                idempotencyKey: `w35c-run-${i}-${randomUUID()}`,
            });
            if (!admitted) throw new Error("Failed to admit run");
            runIds.push(admitted.id);
            // Make half the open runs running so both cancelled and outcome_uncertain paths execute.
            if (i % 2 === 1) {
                runningRunIds.push(admitted.id);
                await db.automationRun.update({
                    where: { id: admitted.id },
                    data: {
                        state: "running",
                        startedAt: new Date(),
                        claimedByMachineId: machineId,
                        leaseExpiresAt: new Date(Date.now() + 30_000),
                        attempt: 1,
                    },
                });
            }
        }

        return { accountId: account.id, machineId, automationIds, runIds, runningRunIds };
    }

    it("revoking 1 machine with 20 automations + 10 open runs stays O(1) in SQL (batched changes & stranded run settlement)", async () => {
        const small = await seedScenario(4, 2);
        const large = await seedScenario(20, 10);

        const smallMeasure = await captureSqlTelemetry(
            async () =>
                inTx(async (tx) =>
                    removeAutomationMachineAssignmentsTx({
                        tx,
                        accountId: small.accountId,
                        machineId: small.machineId,
                        markMachineUnavailableTx: async (fencedTx) => {
                            await fencedTx.machine.update({
                                where: { id: small.machineId },
                                data: { revokedAt: new Date() },
                            });
                        },
                    }),
                ),
        );

        const largeStartMs = performance.now();
        const largeMeasure = await captureSqlTelemetry(
            async () =>
                inTx(async (tx) =>
                    removeAutomationMachineAssignmentsTx({
                        tx,
                        accountId: large.accountId,
                        machineId: large.machineId,
                        markMachineUnavailableTx: async (fencedTx) => {
                            await fencedTx.machine.update({
                                where: { id: large.machineId },
                                data: { revokedAt: new Date() },
                            });
                        },
                    }),
                ),
        );
        const largeWallMs = performance.now() - largeStartMs;

        const s = smallMeasure.summary!;
        const l = largeMeasure.summary!;

        const metrics = {
            smallSql: s.sqlCount,
            largeSql: l.sqlCount,
            largeOrm: l.ormCount,
            largeWallMs: Number(largeWallMs.toFixed(2)),
            accountUpdates: countStatements(l, "UPDATE", "Account"),
            accountChangeInserts: countStatements(l, "INSERT", "AccountChange"),
            runSelects: countStatements(l, "SELECT", "AutomationRun"),
            runUpdates: countStatements(l, "UPDATE", "AutomationRun"),
            runEventInserts: countStatements(l, "INSERT", "AutomationRunEvent"),
        };
        // eslint-disable-next-line no-console
        console.log("[W35-C removal metrics]", JSON.stringify(metrics));

        // Verify correctness on all 20 automations and 10 runs.
        expect(largeMeasure.result.affectedAutomationIds).toHaveLength(20);
        expect(largeMeasure.result.disabledAutomationIds).toHaveLength(20);
        const disabledCount = await db.automation.count({
            where: { id: { in: large.automationIds }, enabled: false },
        });
        expect(disabledCount).toBe(20);

        const settledRuns = await db.automationRun.findMany({
            where: { id: { in: large.runIds } },
            select: { id: true, state: true, errorCode: true, finishedAt: true },
        });
        const runningSet = new Set(large.runningRunIds);
        for (const run of settledRuns) {
            expect(run.finishedAt).not.toBeNull();
            if (runningSet.has(run.id)) {
                expect(run.state).toBe("outcome_uncertain");
                expect(run.errorCode).toBe("execution_run_outcome_unknown");
            } else {
                expect(run.state).toBe("cancelled");
                expect(run.errorCode).toBeNull();
            }
        }
        const events = await db.automationRunEvent.findMany({
            where: { runId: { in: large.runIds } },
            select: { runId: true, type: true, payload: true },
        });
        expect(events).toHaveLength(10);
        for (const event of events) {
            if (runningSet.has(event.runId)) {
                expect(event.type).toBe("run_outcome_uncertain");
                expect(event.payload).toEqual({ reason: "cancelled_while_running" });
            } else {
                expect(event.type).toBe("run_cancelled");
            }
        }
        const automationChanges = await db.accountChange.count({
            where: { accountId: large.accountId, kind: "automation" },
        });
        // 20 automation definition changes + 10 automation run summary changes
        expect(automationChanges).toBe(30);
        const workflowRunChanges = await db.accountChange.count({
            where: { accountId: large.accountId, kind: "account", entityId: { startsWith: "workflow-run:" } },
        });
        expect(workflowRunChanges).toBe(10);

        // O(1) cost contract: 5x scale (4/2 -> 20/10) must NOT scale SQL linearly.
        expect(l.sqlCount).toBe(s.sqlCount);
        expect(l.sqlCount).toBeLessThanOrEqual(56);
        expect(metrics.accountUpdates).toBeLessThanOrEqual(6);
        expect(metrics.runSelects).toBeLessThanOrEqual(6);
        expect(metrics.runUpdates).toBeLessThanOrEqual(3);
        expect(metrics.runEventInserts).toBeLessThanOrEqual(2);
    });
});
