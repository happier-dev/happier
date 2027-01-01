import { DatabaseSync } from "node:sqlite";
import { createHash, randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { serializeAutomationRunExecutionRecipeV1 } from "@happier-dev/protocol/automations/automationRunExecutionRecipeV1";

import { db } from "@/storage/db";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { captureSqlTelemetry } from "@/utils/sqlTelemetry";
import { claimAutomationRun } from "./automationClaimService";

function countTableVerb(
    summary: NonNullable<Awaited<ReturnType<typeof captureSqlTelemetry>>["summary"]>,
    verb: string,
    table: string,
): number {
    return (summary.sqlFingerprints ?? [])
        .filter((fp) => fp.verb === verb && fp.table === table)
        .reduce((total, fp) => total + fp.count, 0);
}

function makePlainRecipe(machineId: string): string {
    const res = serializeAutomationRunExecutionRecipeV1({
        v: 1,
        templateVersion: 1,
        template: { t: "plain", v: { v: 1, prompt: "W55-F claim cost check" } },
        triggerEvidence: null,
        target: {
            kind: "newSession",
            spawn: {
                executionTarget: { serverId: "server-1", machineId },
                directory: { kind: "path", path: "/repo" },
                agentTarget: { kind: "agent", identity: { pluginId: "happier.agent.codex", localId: "codex" } },
            },
        },
        assignmentMachineIds: [machineId],
    });
    if (res.kind !== "available") throw new Error("Failed to serialize recipe");
    return res.serialized;
}

describe("W55-F Pillar 1: Automation claim worker hot-path N+1 cost contracts", () => {
    let harness: LightSqliteHarness | undefined;

    beforeAll(async () => {
        vi.stubEnv("HAPPIER_SQL_TELEMETRY", "1");
        vi.stubEnv("HAPPIER_SQL_TELEMETRY_FINGERPRINTS", "1");
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-w55f-claim-cost-",
            initAuth: false,
            env: {
                HAPPIER_FEATURE_AUTOMATIONS__ENABLED: "1",
                HAPPIER_SQL_TELEMETRY: "1",
                HAPPIER_SQL_TELEMETRY_FINGERPRINTS: "1",
            },
        });
    }, 180_000);

    afterAll(async () => {
        if (harness) await harness.close();
    });

    it("bounds SQLite candidate reads by eligible state and due date and claims tied Runs in order", async () => {
        const account = await db.account.create({
            data: { publicKey: `w55f-claim-order-${randomUUID()}`, encryptionMode: "plain" },
        });
        const machine = await db.machine.create({
            data: { id: `m-w55f-order-${randomUUID()}`, accountId: account.id, metadata: "{}", kind: "persistent", installationId: "inst-order" },
        });
        const automation = await db.automation.create({
            data: { accountId: account.id, name: "claim order", enabled: true, targetType: "new_session", templateCiphertext: "{}" },
        });
        const trigger = await db.automationTrigger.create({
            data: { automationId: automation.id, kind: "schedule", enabled: true, scheduleKind: "interval", everyMs: 60_000 },
        });
        const due = new Date(Date.now() - 60_000);
        const recipe = makePlainRecipe(machine.id);
        const createRun = (id: string, state: "queued" | "succeeded", dueAt: Date) => db.automationRun.create({
            data: {
                id: `${account.id}-${id}`, accountId: account.id, automationId: automation.id, triggerId: trigger.id,
                state, dueAt, scheduledAt: dueAt, createdAt: due, causeKind: "trigger", causeTriggerKind: "schedule",
                causeTriggerRevision: 1, occurrenceKey: createHash("sha256").update(randomUUID()).digest("base64url"),
                causeScheduledFor: dueAt, causeOccurredAt: dueAt, executionInputEnvelope: recipe,
                assignments: { create: [{ machineId: machine.id, priority: 100 }] },
            },
        });
        await createRun("old", "succeeded", new Date(due.getTime() - 1));
        await createRun("future", "queued", new Date(due.getTime() + 120_000));
        const second = await createRun("b", "queued", due);
        const first = await createRun("a", "queued", due);
        const claim = () => claimAutomationRun({
            accountId: account.id, machineId: machine.id, leaseDurationMs: 30_000,
        });

        const prepare = vi.spyOn(DatabaseSync.prototype, "prepare");
        let candidateQueries: string[];
        try {
            expect((await claim()).run?.id).toBe(first.id);
            expect((await claim()).run?.id).toBe(second.id);
            expect((await claim()).run).toBeNull();
            candidateQueries = prepare.mock.calls.map(([sql]) => sql).filter(sql =>
                /^\s*SELECT\b/i.test(sql) && /FROM [^\n]*?AutomationRun["`]/i.test(sql)
                && sql.includes("ORDER BY") && sql.includes("dueAt") && sql.includes("leaseExpiresAt"));
        } finally {
            prepare.mockRestore();
        }

        const connection = new DatabaseSync(harness!.dbPath, { readOnly: true });
        try {
            expect(candidateQueries.length).toBeGreaterThan(0);
            for (const sql of candidateQueries) {
                const plan = connection.prepare(`EXPLAIN QUERY PLAN ${sql}`)
                    .all(...Array.from(sql.matchAll(/\?/g), () => null))
                    .map(row => String(row.detail));
                expect(plan.join("\n")).toMatch(/SEARCH main\.AutomationRun USING INDEX AutomationRun_accountId_state_dueAt_idx \(accountId=\? AND state=\? AND dueAt<\?\)/);
            }
        } finally {
            connection.close();
        }
    });

    it("skips trigger lock UPDATEs for unscoped automations and batches maxConcurrentRuns occupancy into 1 groupBy", async () => {
        const account = await db.account.create({
            data: { publicKey: `w55f-claim-unscoped-${randomUUID()}`, encryptionMode: "plain" },
        });
        const machine = await db.machine.create({
            data: {
                id: `m-w55f-u-${randomUUID()}`,
                accountId: account.id,
                metadata: "{}",
                kind: "persistent",
                installationId: "inst-w55f-u",
            },
        });

        const SKIPPED_COUNT = 6;
        const baseTime = Date.now() - 60_000;
        const validRecipe = makePlainRecipe(machine.id);
        const unclaimableEncryptedEnvelope = JSON.stringify({ v: 1, t: "encrypted", c: "unclaimable-in-plain-mode" });

        // 6 distinct unscoped automations with maxConcurrentRuns=2 (under capacity), each having 1 skipped queued run
        for (let i = 0; i < SKIPPED_COUNT; i++) {
            const automation = await db.automation.create({
                data: {
                    accountId: account.id,
                    name: `W55F Unscoped Capped ${i}`,
                    enabled: true,
                    targetType: "new_session",
                    templateCiphertext: "{}",
                    maxConcurrentRuns: 2,
                    scopeSessionId: null,
                },
            });
            const trigger = await db.automationTrigger.create({
                data: {
                    automationId: automation.id,
                    kind: "schedule",
                    enabled: true,
                    scheduleKind: "interval",
                    everyMs: 60_000,
                },
            });
            await db.automationRun.create({
                data: {
                    accountId: account.id,
                    automationId: automation.id,
                    triggerId: trigger.id,
                    state: "queued",
                    dueAt: new Date(baseTime + i * 100),
                    scheduledAt: new Date(baseTime + i * 100),
                    createdAt: new Date(baseTime + i * 100),
                    causeKind: "trigger",
                    causeTriggerKind: "schedule",
                    causeTriggerRevision: 1,
                    occurrenceKey: createHash("sha256").update(randomUUID()).digest("base64url"),
                    causeScheduledFor: new Date(baseTime + i * 100),
                    causeOccurredAt: new Date(baseTime + i * 100),
                    executionInputEnvelope: unclaimableEncryptedEnvelope,
                    assignments: {
                        create: [{ machineId: machine.id, priority: 100 }],
                    },
                },
            });
        }

        // 7th unscoped automation with maxConcurrentRuns=2 that IS claimable
        const winnerAuto = await db.automation.create({
            data: {
                accountId: account.id,
                name: "W55F Unscoped Winner",
                enabled: true,
                targetType: "new_session",
                templateCiphertext: "{}",
                maxConcurrentRuns: 2,
                scopeSessionId: null,
            },
        });
        const winnerTrigger = await db.automationTrigger.create({
            data: {
                automationId: winnerAuto.id,
                kind: "schedule",
                enabled: true,
                scheduleKind: "interval",
                everyMs: 60_000,
            },
        });
        const winnerRun = await db.automationRun.create({
            data: {
                accountId: account.id,
                automationId: winnerAuto.id,
                triggerId: winnerTrigger.id,
                state: "queued",
                dueAt: new Date(baseTime + SKIPPED_COUNT * 100 + 500),
                scheduledAt: new Date(baseTime + SKIPPED_COUNT * 100 + 500),
                createdAt: new Date(baseTime + SKIPPED_COUNT * 100 + 500),
                causeKind: "trigger",
                causeTriggerKind: "schedule",
                causeTriggerRevision: 1,
                occurrenceKey: createHash("sha256").update(randomUUID()).digest("base64url"),
                causeScheduledFor: new Date(baseTime + SKIPPED_COUNT * 100 + 500),
                causeOccurredAt: new Date(baseTime + SKIPPED_COUNT * 100 + 500),
                executionInputEnvelope: validRecipe,
                assignments: {
                    create: [{ machineId: machine.id, priority: 100 }],
                },
            },
        });

        const t0 = performance.now();
        const { result, summary } = await captureSqlTelemetry(() =>
            claimAutomationRun({
                accountId: account.id,
                machineId: machine.id,
                leaseDurationMs: 30_000,
                scope: "execution",
            }),
        );
        const durationMs = Number((performance.now() - t0).toFixed(2));
        const triggerUpdates = countTableVerb(summary!, "UPDATE", "AutomationTrigger");
        const runSelects = countTableVerb(summary!, "SELECT", "AutomationRun");
        console.log("[W55F-P1-UNSCOPED]", JSON.stringify({
            durationMs,
            claimedRunId: result.run?.id ?? null,
            expectedRunId: winnerRun.id,
            totalQueries: summary!.sqlCount,
            ormQueries: summary!.ormCount,
            triggerUpdates,
            runSelects,
            fingerprints: summary!.sqlFingerprints,
        }));

        expect(result.run).toBeNull();
        // BEFORE: 7 wasted UPDATE AutomationTrigger (1 per unscoped trigger) + 7 separate COUNT(*) on AutomationRun.
        // AFTER: 0 UPDATE AutomationTrigger + 1 batched GROUP BY occupancy query (total SELECT AutomationRun = 2).
        expect(triggerUpdates).toBe(0);
        expect(runSelects).toBeLessThanOrEqual(3);

        // Verify a real claim of an unscoped capped run succeeds with 0 trigger lock UPDATEs
        const directMachine = await db.machine.create({
            data: { id: `m-w55f-u-win-${randomUUID()}`, accountId: account.id, metadata: "{}", kind: "persistent", installationId: "inst-w55f-u-win" },
        });
        const directWinner = await db.automationRun.create({
            data: {
                accountId: account.id,
                automationId: winnerAuto.id,
                triggerId: winnerTrigger.id,
                state: "queued",
                dueAt: new Date(baseTime),
                scheduledAt: new Date(baseTime),
                createdAt: new Date(baseTime),
                causeKind: "trigger",
                causeTriggerKind: "schedule",
                causeTriggerRevision: 1,
                occurrenceKey: createHash("sha256").update(randomUUID()).digest("base64url"),
                causeScheduledFor: new Date(baseTime),
                causeOccurredAt: new Date(baseTime),
                executionInputEnvelope: makePlainRecipe(directMachine.id),
                assignments: { create: [{ machineId: directMachine.id, priority: 100 }] },
            },
        });
        const directClaim = await captureSqlTelemetry(() =>
            claimAutomationRun({
                accountId: account.id,
                machineId: directMachine.id,
                leaseDurationMs: 30_000,
            }),
        );
        expect(directClaim.result.run?.id).toBe(directWinner.id);
        expect(countTableVerb(directClaim.summary!, "UPDATE", "AutomationTrigger")).toBe(0);
    });

    it("batches scoped-trigger locks and active-run checks into O(1) queries while preserving busy-trigger exclusion", async () => {
        const account = await db.account.create({
            data: { publicKey: `w55f-claim-scoped-${randomUUID()}`, encryptionMode: "plain" },
        });
        const machine = await db.machine.create({
            data: {
                id: `m-w55f-s-${randomUUID()}`,
                accountId: account.id,
                metadata: "{}",
                kind: "persistent",
                installationId: "inst-w55f-s",
            },
        });
        const scopeSession = await db.session.create({
            data: {
                accountId: account.id,
                tag: `tag-${randomUUID()}`,
                metadata: "{}",
                encryptionMode: "plain",
            },
        });

        const SKIPPED_COUNT = 6;
        const baseTime = Date.now() - 60_000;
        const validRecipe = makePlainRecipe(machine.id);
        const unclaimableEncryptedEnvelope = JSON.stringify({ v: 1, t: "encrypted", c: "unclaimable-in-plain-mode" });

        // 6 distinct session-scoped triggers with skipped queued runs
        for (let i = 0; i < SKIPPED_COUNT; i++) {
            const automation = await db.automation.create({
                data: {
                    accountId: account.id,
                    name: `W55F Scoped Skipped ${i}`,
                    enabled: true,
                    targetType: "new_session",
                    templateCiphertext: "{}",
                    scopeSessionId: scopeSession.id,
                },
            });
            const trigger = await db.automationTrigger.create({
                data: {
                    automationId: automation.id,
                    kind: "schedule",
                    enabled: true,
                    scheduleKind: "interval",
                    everyMs: 60_000,
                },
            });
            await db.automationRun.create({
                data: {
                    accountId: account.id,
                    automationId: automation.id,
                    triggerId: trigger.id,
                    state: "queued",
                    dueAt: new Date(baseTime + i * 100),
                    scheduledAt: new Date(baseTime + i * 100),
                    createdAt: new Date(baseTime + i * 100),
                    causeKind: "trigger",
                    causeTriggerKind: "schedule",
                    causeTriggerRevision: 1,
                    occurrenceKey: createHash("sha256").update(randomUUID()).digest("base64url"),
                    causeScheduledFor: new Date(baseTime + i * 100),
                    causeOccurredAt: new Date(baseTime + i * 100),
                    executionInputEnvelope: unclaimableEncryptedEnvelope,
                    assignments: {
                        create: [{ machineId: machine.id, priority: 100 }],
                    },
                },
            });
        }

        // 7th scoped automation with a claimable queued run
        const winnerAuto = await db.automation.create({
            data: {
                accountId: account.id,
                name: "W55F Scoped Winner",
                enabled: true,
                targetType: "new_session",
                templateCiphertext: "{}",
                scopeSessionId: scopeSession.id,
            },
        });
        const winnerTrigger = await db.automationTrigger.create({
            data: {
                automationId: winnerAuto.id,
                kind: "schedule",
                enabled: true,
                scheduleKind: "interval",
                everyMs: 60_000,
            },
        });
        const winnerRun = await db.automationRun.create({
            data: {
                accountId: account.id,
                automationId: winnerAuto.id,
                triggerId: winnerTrigger.id,
                state: "queued",
                dueAt: new Date(baseTime + SKIPPED_COUNT * 100 + 500),
                scheduledAt: new Date(baseTime + SKIPPED_COUNT * 100 + 500),
                createdAt: new Date(baseTime + SKIPPED_COUNT * 100 + 500),
                causeKind: "trigger",
                causeTriggerKind: "schedule",
                causeTriggerRevision: 1,
                occurrenceKey: createHash("sha256").update(randomUUID()).digest("base64url"),
                causeScheduledFor: new Date(baseTime + SKIPPED_COUNT * 100 + 500),
                causeOccurredAt: new Date(baseTime + SKIPPED_COUNT * 100 + 500),
                executionInputEnvelope: validRecipe,
                assignments: {
                    create: [{ machineId: machine.id, priority: 100 }],
                },
            },
        });

        const t0 = performance.now();
        const { result, summary } = await captureSqlTelemetry(() =>
            claimAutomationRun({
                accountId: account.id,
                machineId: machine.id,
                leaseDurationMs: 30_000,
                scope: "execution",
            }),
        );
        const durationMs = Number((performance.now() - t0).toFixed(2));
        const triggerUpdates = countTableVerb(summary!, "UPDATE", "AutomationTrigger");
        const triggerSelects = countTableVerb(summary!, "SELECT", "AutomationTrigger");
        const runSelects = countTableVerb(summary!, "SELECT", "AutomationRun");
        console.log("[W55F-P1-SCOPED]", JSON.stringify({
            durationMs,
            claimedRunId: result.run?.id ?? null,
            expectedRunId: winnerRun.id,
            totalQueries: summary!.sqlCount,
            ormQueries: summary!.ormCount,
            triggerUpdates,
            triggerSelects,
            runSelects,
            fingerprints: summary!.sqlFingerprints,
        }));

        expect(result.run).toBeNull();
        // BEFORE: 7 UPDATE AutomationTrigger + 7 SELECT AutomationTrigger + 7 findFirst on AutomationRun.
        // AFTER: 1 batched UPDATE AutomationTrigger + 0 follow-up SELECT AutomationTrigger + 1 batched active-run SELECT.
        expect(triggerUpdates).toBe(1);
        expect(triggerSelects).toBe(0);
        expect(runSelects).toBeLessThanOrEqual(3);

        // Verify busy scoped trigger exclusion still blocks a second concurrent queued run
        const busyMachine = await db.machine.create({
            data: { id: `m-w55f-s-busy-${randomUUID()}`, accountId: account.id, metadata: "{}", kind: "persistent", installationId: "inst-w55f-s-busy" },
        });
        await db.automationRun.create({
            data: {
                accountId: account.id,
                automationId: winnerAuto.id,
                triggerId: winnerTrigger.id,
                state: "running",
                dueAt: new Date(baseTime),
                scheduledAt: new Date(baseTime),
                createdAt: new Date(baseTime),
                leaseExpiresAt: new Date(Date.now() + 60_000),
                causeKind: "trigger",
                causeTriggerKind: "schedule",
                causeTriggerRevision: 1,
                occurrenceKey: createHash("sha256").update(randomUUID()).digest("base64url"),
                causeScheduledFor: new Date(baseTime),
                causeOccurredAt: new Date(baseTime),
                executionInputEnvelope: makePlainRecipe(busyMachine.id),
                assignments: { create: [{ machineId: busyMachine.id, priority: 100 }] },
            },
        });
        await db.automationRun.create({
            data: {
                accountId: account.id,
                automationId: winnerAuto.id,
                triggerId: winnerTrigger.id,
                state: "queued",
                dueAt: new Date(baseTime + 100),
                scheduledAt: new Date(baseTime + 100),
                createdAt: new Date(baseTime + 100),
                causeKind: "trigger",
                causeTriggerKind: "schedule",
                causeTriggerRevision: 1,
                occurrenceKey: createHash("sha256").update(randomUUID()).digest("base64url"),
                causeScheduledFor: new Date(baseTime + 100),
                causeOccurredAt: new Date(baseTime + 100),
                executionInputEnvelope: makePlainRecipe(busyMachine.id),
                assignments: { create: [{ machineId: busyMachine.id, priority: 100 }] },
            },
        });
        const blocked = await claimAutomationRun({
            accountId: account.id,
            machineId: busyMachine.id,
            leaseDurationMs: 30_000,
        });
        expect(blocked.run).toBeNull();
    });
});
