import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { db } from "@/storage/db";
import { createDatabaseIntegrationHarness } from "@/testkit/databaseIntegrationHarness";
import { createAutomationWorkflowRecipeFixture } from "@/testkit/automationWorkflowRecipe";
import { observePrismaRequests } from "@/testkit/observeSqliteRequests";
import { runAutomationScheduleWorkerPass } from "./automationScheduleWorker";

let harness: Awaited<ReturnType<typeof createDatabaseIntegrationHarness>>;
beforeAll(async () => {
    harness = await createDatabaseIntegrationHarness({ tempDirPrefix: "automation-schedule-cost-", initAuth: false });
}, 120_000);
afterAll(async () => {
    await harness?.close();
});

describe("automationScheduleWorker & schedule queue SQL cost contract", () => {
    it("probes only 1 row for the next future schedule trigger when 100 future triggers exist (not 128)", async () => {
        const now = new Date("2026-12-07T18:00:00.000Z");
        const account = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: "plain" } });
        const machine = await db.machine.create({
            data: { id: randomUUID(), accountId: account.id, metadata: "{}", active: true, lastActiveAt: now },
        });
        const automation = await db.automation.create({
            data: {
                accountId: account.id,
                name: "100 future schedules",
                enabled: true,
                templateVersion: 1,
                templateCiphertext: JSON.stringify(createAutomationWorkflowRecipeFixture({
                    templateVersion: 1,
                    directory: "/repo",
                    prompt: "Check",
                })),
                assignments: { create: { machineId: machine.id, enabled: true } },
            },
        });
        await db.automationTrigger.createMany({
            data: Array.from({ length: 100 }, (_, i) => ({
                id: randomUUID(),
                automationId: automation.id,
                kind: "schedule" as const,
                enabled: true,
                scheduleKind: "interval" as const,
                everyMs: 3_600_000,
                nextRunAt: new Date(now.getTime() + (i + 1) * 60_000),
            })),
        });

        const futureTriggerTakeSizes: number[] = [];
        const futureOpenRunInSizes: number[] = [];
        const stopObserving = observePrismaRequests(db, {
            before: (request) => {
                const args = request.args as { take?: number; where?: { nextRunAt?: { gt?: Date }; triggerId?: { in?: string[] } } } | undefined;
                if (request.model === "AutomationTrigger" && request.action === "findMany" && args?.where?.nextRunAt?.gt) {
                    futureTriggerTakeSizes.push(args.take ?? -1);
                }
                if (request.model === "AutomationRun" && request.action === "findMany" && Array.isArray(args?.where?.triggerId?.in)) {
                    futureOpenRunInSizes.push(args.where.triggerId.in.length);
                }
            },
        });

        try {
            const pass = await runAutomationScheduleWorkerPass({ now });
            expect(pass.failed).toBe(false);
            expect(pass.progressed).toBe(false);
            expect(pass.nextDueAt?.getTime()).toBe(now.getTime() + 60_000);
            // Before fix: take=128 and IN-clause of 100 trigger IDs on every idle schedule wake.
            // After fix: initial probe takes 1 row and checks 1 trigger ID.
            expect(futureTriggerTakeSizes).toEqual([1]);
            expect(futureOpenRunInSizes).toEqual([1]);
        } finally {
            stopObserving();
            await db.automation.delete({ where: { id: automation.id } });
            await db.machine.delete({ where: { id: machine.id } });
            await db.account.delete({ where: { id: account.id } });
        }
    });

    it("batches aligned recurring schedule cursor advances into 1 UPDATE instead of N per-trigger UPDATEs", async () => {
        vi.stubEnv("HAPPIER_FEATURE_WORKFLOWS__ENABLED", "1");
        const now = new Date("2026-12-07T19:00:00.000Z");
        const account = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: "plain" } });
        const machine = await db.machine.create({
            data: { id: randomUUID(), accountId: account.id, metadata: "{}", active: true, lastActiveAt: now },
        });
        const session = await db.session.create({
            data: {
                id: randomUUID(),
                accountId: account.id,
                tag: randomUUID(),
                metadata: "{}",
                active: true,
                lastActiveAt: now,
            },
        });
        // Session-scoped automations advance recurring cursors immediately upon admission.
        const COUNT = 40;
        const automationIds: string[] = [];
        for (let i = 0; i < COUNT; i += 1) {
            const automation = await db.automation.create({
                data: {
                    accountId: account.id,
                    scopeSessionId: session.id,
                    name: `Aligned hourly ${i}`,
                    enabled: true,
                    templateVersion: 1,
                    templateCiphertext: JSON.stringify(createAutomationWorkflowRecipeFixture({
                        templateVersion: 1,
                        directory: "/repo",
                        prompt: `Hourly check ${i}`,
                    })),
                    assignments: { create: { machineId: machine.id, enabled: true } },
                    triggers: {
                        create: {
                            id: randomUUID(),
                            kind: "schedule",
                            enabled: true,
                            scheduleKind: "interval",
                            everyMs: 3_600_000,
                            nextRunAt: now,
                        },
                    },
                },
            });
            automationIds.push(automation.id);
        }

        let triggerUpdateManyCalls = 0;
        let nextRunAtCursorUpdates = 0;
        const stopObserving = observePrismaRequests(db, {
            before: (request) => {
                if (request.model === "AutomationTrigger" && request.action === "updateMany") {
                    triggerUpdateManyCalls += 1;
                    const args = request.args as { data?: { nextRunAt?: unknown } } | undefined;
                    if (args?.data && "nextRunAt" in args.data) {
                        nextRunAtCursorUpdates += 1;
                    }
                }
            },
        });

        try {
            const pass = await runAutomationScheduleWorkerPass({ now });
            expect(pass.failed).toBe(false);
            expect(pass.progressed).toBe(true);
            // Before fix: 40 individual nextRunAt cursor UPDATEs (41 total AutomationTrigger updateMany calls).
            // After fix: all 40 aligned triggers share nextRunAt = now + 3_600_000 -> 1 batched cursor updateMany!
            expect(nextRunAtCursorUpdates).toBe(1);
            expect(triggerUpdateManyCalls).toBeLessThanOrEqual(2);

            const updatedTriggers = await db.automationTrigger.findMany({
                where: { automationId: { in: automationIds } },
                select: { nextRunAt: true },
            });
            expect(updatedTriggers).toHaveLength(COUNT);
            for (const row of updatedTriggers) {
                expect(row.nextRunAt?.getTime()).toBe(now.getTime() + 3_600_000);
            }
        } finally {
            stopObserving();
            await db.automationRun.deleteMany({ where: { accountId: account.id } });
            await db.automation.deleteMany({ where: { accountId: account.id } });
            await db.session.delete({ where: { id: session.id } });
            await db.machine.delete({ where: { id: machine.id } });
            await db.account.delete({ where: { id: account.id } });
            vi.unstubAllEnvs();
        }
    });
});
