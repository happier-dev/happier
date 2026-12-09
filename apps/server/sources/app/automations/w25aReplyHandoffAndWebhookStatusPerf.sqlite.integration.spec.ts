import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import { db } from "@/storage/db";
import { createDatabaseIntegrationHarness } from "@/testkit/databaseIntegrationHarness";
import { observePrismaRequests } from "@/testkit/observeSqliteRequests";

import {
    claimNextAutomationReplyHandoff,
    settleAutomationReplyHandoff,
} from "./automationReplyHandoffService";
import { startAutomationReplyHandoffWorker } from "./automationReplyHandoffWorker";

const ACCOUNT_ID = "account-w25a-reply-perf";
const AUTOMATION_ID = "automation-w25a-reply-perf";
const NOW = new Date("2026-08-10T12:00:00.000Z");

describe("W25-A Automation reply handoff SQL & concurrency cost contracts", () => {
    let harness: Awaited<ReturnType<typeof createDatabaseIntegrationHarness>> | undefined;

    beforeAll(async () => {
        harness = await createDatabaseIntegrationHarness({
            tempDirPrefix: "happier-w25a-reply-handoff-perf-",
            initAuth: false,
        });
    }, 120_000);

    afterAll(async () => await harness?.close());

    afterEach(async () => {
        await harness?.resetDbTables([
            () => db.automationRunEvent.deleteMany(),
            () => db.automationRun.deleteMany(),
            () => db.automation.deleteMany(),
            () => db.machine.deleteMany(),
            () => db.account.deleteMany(),
        ]);
    });

    async function seedRuns(count: number): Promise<void> {
        await db.account.create({
            data: { id: ACCOUNT_ID, publicKey: null, encryptionMode: "plain" },
        });
        await db.machine.create({
            data: {
                id: "machine-1",
                accountId: ACCOUNT_ID,
                installationId: "installation-1",
                active: true,
                lastActiveAt: NOW,
                metadata: "{}",
            },
        });
        await db.automation.create({
            data: {
                id: AUTOMATION_ID,
                accountId: ACCOUNT_ID,
                name: "Conversation reply",
                enabled: true,
                targetType: "new_session",
                templateCiphertext: JSON.stringify({
                    kind: "happier_automation_template_plain_v1",
                    payload: { prompt: "reply" },
                }),
                templateVersion: 1,
            },
        });
        for (let i = 1; i <= count; i += 1) {
            const runId = `run-w25a-${i}`;
            const handoffId = `handoff-w25a-${i}`;
            const occurrenceKey = `${String(i).padStart(4, "0")}${"A".repeat(39)}`;
            await db.automationRun.create({
                data: {
                    id: runId,
                    automationId: AUTOMATION_ID,
                    accountId: ACCOUNT_ID,
                    state: "succeeded",
                    triggerId: null,
                    causeKind: "conversation",
                    causeOccurredAt: NOW,
                    occurrenceKey,
                    triggerEvidenceEnvelope: JSON.stringify({ t: "plain", v: {} }),
                    resultEnvelope: JSON.stringify({
                        t: "plain",
                        v: {
                            v: 1,
                            correspondence: { accountId: ACCOUNT_ID, automationId: AUTOMATION_ID, runId, handoffId },
                            result: { v: 1, kind: "text", text: `Reply ${i}` },
                        },
                    }),
                    replyContextEnvelope: JSON.stringify({
                        t: "plain",
                        v: {
                            v: 1,
                            correspondence: { automationId: AUTOMATION_ID, occurrenceKey },
                            opaqueContext: { conversationId: `conv-${i}`, messageId: `msg-${i}` },
                        },
                    }),
                    replyHandoffActionPluginId: "happier.channels",
                    replyHandoffActionLocalId: "automation/result-deliver-v1",
                    replyHandoffTargetMachineId: "machine-1",
                    replyHandoffTargetMachineInstallationId: "installation-1",
                    replyHandoffTargetMaterializationId: "materialization-1",
                    replyHandoffId: handoffId,
                    replyHandoffState: "ready",
                    replyHandoffAttempt: 0,
                    replyHandoffDueAt: NOW,
                    scheduledAt: NOW,
                    dueAt: NOW,
                    finishedAt: NOW,
                },
            });
        }
    }

    it("eliminates redundant post-update AutomationRun.findUnique reads during claim and settle", async () => {
        await seedRuns(1);
        let runFindUniqueCount = 0;
        const release = observePrismaRequests(db, {
            before: (request) => {
                if (request.model === "AutomationRun" && request.action === "findUnique") {
                    runFindUniqueCount += 1;
                }
            },
        });
        try {
            const claim = await claimNextAutomationReplyHandoff({ now: NOW });
            expect(claim).not.toBeNull();
            const account = await db.account.findUniqueOrThrow({
                where: { id: ACCOUNT_ID },
                select: { seq: true },
            });
            const settled = await settleAutomationReplyHandoff({
                claim: claim!,
                now: NOW,
                outcome: { kind: "accepted" },
                accountCurrentness: { mode: "plain", version: account.seq, contentKeyFingerprint: null },
            });
            expect(settled.applied).toBe(true);
            // Before: 2 post-update AutomationRun.findUnique reads (1 in claim, 1 in settle).
            // After: 0 post-update AutomationRun.findUnique reads.
            expect(runFindUniqueCount).toBe(0);
        } finally {
            release();
        }
    });

    it("dispatches due channel reply handoffs concurrently instead of serially 1-by-1", async () => {
        const count = 8;
        await seedRuns(count);
        let activeDispatches = 0;
        let peakConcurrentDispatches = 0;
        let settledCount = 0;

        const worker = startAutomationReplyHandoffWorker({
            dispatch: async () => {
                activeDispatches += 1;
                peakConcurrentDispatches = Math.max(peakConcurrentDispatches, activeDispatches);
                await new Promise((resolve) => setTimeout(resolve, 40));
                const account = await db.account.findUniqueOrThrow({
                    where: { id: ACCOUNT_ID },
                    select: { seq: true },
                });
                activeDispatches -= 1;
                settledCount += 1;
                return {
                    kind: "settled",
                    settlement: { kind: "accepted" },
                    accountCurrentness: { mode: "plain", version: account.seq, contentKeyFingerprint: null },
                };
            },
        });
        try {
            await new Promise<void>((resolve, reject) => {
                const deadline = Date.now() + 10_000;
                const check = async () => {
                    const accepted = await db.automationRun.count({
                        where: { accountId: ACCOUNT_ID, replyHandoffState: "accepted" },
                    });
                    if (accepted === count) {
                        resolve();
                        return;
                    }
                    if (Date.now() > deadline) {
                        reject(new Error(`Timed out waiting for ${count} accepted handoffs (got ${accepted})`));
                        return;
                    }
                    setTimeout(() => void check(), 20);
                };
                void check();
            });
            expect(settledCount).toBe(count);
            // Before: serial while loop -> peakConcurrentDispatches === 1.
            // After: bounded concurrent dispatch -> peakConcurrentDispatches >= 4.
            expect(peakConcurrentDispatches).toBeGreaterThanOrEqual(4);
        } finally {
            await worker.stop();
        }
    });
});
