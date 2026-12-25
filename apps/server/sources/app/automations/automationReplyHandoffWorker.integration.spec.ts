import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import type { AutomationReplyHandoffDispatchRequestV1 } from "@happier-dev/protocol";
import { AutomationReplyHandoffDispatchRequestV1Schema } from "@happier-dev/protocol/automations/event";
import { connectAutomationWorkerRuntime, startWorkerSocket } from "@/app/api/socket/workerSocket";

import { toAutomationRunV3DetailApiDto } from "./automationApiProjection";
import { getAutomationRun } from "./automationCrudService";
import { db } from "@/storage/db";
import { inTx } from "@/storage/inTx";
import { createDatabaseIntegrationHarness } from "@/testkit/databaseIntegrationHarness";
import { observePrismaRequests } from "@/testkit/observeSqliteRequests";
import * as logging from "@/utils/logging/log";

import {
    DEFAULT_AUTOMATION_REPLY_HANDOFF_LEASE_DURATION_MS,
    MAX_AUTOMATION_REPLY_HANDOFF_ATTEMPTS,
    rearmParkedAutomationReplyHandoffsForMachine,
    retryBlockedAutomationReplyHandoff,
    settleAutomationReplyHandoffsForRevokedMachineTx,
} from "./automationReplyHandoffService";
import { runAutomationReplyHandoffWorkerPass, startAutomationReplyHandoffWorker, type AutomationReplyHandoffDispatcher } from "./automationReplyHandoffWorker";

const ACCOUNT_ID = "account-reply-handoff-worker";
const AUTOMATION_ID = "automation-reply-handoff-worker";
const RUN_ID = "run-reply-handoff-worker";
const HANDOFF_ID = "handoff-reply-handoff-worker";
const OCCURRENCE_KEY = "A".repeat(43);
const NOW = new Date("2026-08-10T12:00:00.000Z");

function observeDeadlineClock() {
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    const timers = vi.spyOn(globalThis, "setTimeout");
    return {
        async waitForArm(count: number) { await vi.waitFor(() => expect(timers.mock.calls.filter(([, delay]) => typeof delay === "number" && (delay === 10_000 || delay > 500_000)).length).toBeGreaterThanOrEqual(count)); },
        close() { timers.mockRestore(); vi.useRealTimers(); },
    };
}

const RESULT_ENVELOPE = {
    t: "plain" as const,
    v: {
        v: 1 as const,
        correspondence: {
            accountId: ACCOUNT_ID,
            automationId: AUTOMATION_ID,
            runId: RUN_ID,
            handoffId: HANDOFF_ID,
        },
        result: { v: 1 as const, kind: "text" as const, text: "Finished" },
    },
};
const REPLY_CONTEXT_ENVELOPE = {
    t: "plain" as const,
    v: {
        v: 1 as const,
        correspondence: {
            automationId: AUTOMATION_ID,
            occurrenceKey: OCCURRENCE_KEY,
        },
        opaqueContext: {
            conversationId: "conversation-1",
            messageId: "message-1",
        },
    },
};

describe("Automation reply handoff worker", () => {
    let harness: Awaited<ReturnType<typeof createDatabaseIntegrationHarness>> | undefined;

    beforeAll(async () => {
        harness = await createDatabaseIntegrationHarness({
            tempDirPrefix: "happier-automation-reply-handoff-worker-",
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

    async function seedReadyHandoff(options?: Readonly<{ machineOnline?: boolean }>): Promise<void> {
        await db.account.create({
            data: { id: ACCOUNT_ID, publicKey: null, encryptionMode: "plain" },
        });
        await db.machine.create({
            data: {
                id: "machine-1",
                accountId: ACCOUNT_ID,
                installationId: "installation-1",
                active: options?.machineOnline ?? false,
                lastActiveAt: options?.machineOnline ? NOW : new Date(NOW.getTime() - 600_000),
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
                // Channel admission supplies the direct Conversation Run cause;
                // the reusable Automation needs no automatic trigger.
            },
        });
        await db.automationRun.create({
            data: {
                id: RUN_ID,
                automationId: AUTOMATION_ID,
                accountId: ACCOUNT_ID, linkedAccountId: ACCOUNT_ID,
                state: "succeeded",
                triggerId: null,
                causeKind: "conversation",
                causeOccurredAt: NOW,
                occurrenceKey: OCCURRENCE_KEY,
                triggerEvidenceEnvelope: JSON.stringify({ t: "plain", v: {} }),
                resultEnvelope: JSON.stringify(RESULT_ENVELOPE),
                replyContextEnvelope: JSON.stringify(REPLY_CONTEXT_ENVELOPE),
                replyHandoffActionPluginId: "happier.channels",
                replyHandoffActionLocalId: "automation/result-deliver-v1",
                replyHandoffTargetMachineId: "machine-1",
                replyHandoffTargetMachineInstallationId: "installation-1",
                replyHandoffTargetMaterializationId: "materialization-1",
                replyHandoffId: HANDOFF_ID,
                replyHandoffState: "ready",
                replyHandoffAttempt: 0,
                replyHandoffDueAt: NOW,
                scheduledAt: NOW,
                dueAt: NOW,
                finishedAt: NOW,
            },
        });
    }

    it("does no idle scans and wakes for a committed retry before a future handoff deadline", async () => {
        await seedReadyHandoff();
        await db.automationRun.update({ where: { id: RUN_ID }, data: { replyHandoffDueAt: new Date(Date.now() + 600_000) } });
        const clock = observeDeadlineClock();
        let reads = 0;
        let dispatches = 0;
        const releaseIdle = observePrismaRequests(db, { before: request => {
            if (request.model === "AutomationRun" && request.action.startsWith("find")) reads += 1;
        } });
        const live = startAutomationReplyHandoffWorker({ dispatch: async () => {
            dispatches += 1;
            return { kind: "settled", settlement: { kind: "accepted" }, accountCurrentness: await readCurrentness() };
        } });
        try {
            await clock.waitForArm(1);
            const startupReads = reads;
            await vi.advanceTimersByTimeAsync(60_000);
            expect(reads - startupReads).toBe(0);
            expect(dispatches).toBe(0);
            await db.automationRun.update({ where: { id: RUN_ID }, data: { replyHandoffState: "blocked" } });
            await retryBlockedAutomationReplyHandoff({ accountId: ACCOUNT_ID, runId: RUN_ID, now: new Date() });
            await vi.waitFor(() => expect(dispatches).toBe(1));
            await vi.waitFor(async () => expect(await db.automationRun.findUniqueOrThrow({ where: { id: RUN_ID }, select: { replyHandoffState: true } })).toEqual({ replyHandoffState: "accepted" }));
        } finally { await live.stop(); releaseIdle(); clock.close(); }
    });

    it("retains a committed wake that arrives while its initial database scan is in flight", async () => {
        await seedReadyHandoff();
        await db.automationRun.update({ where: { id: RUN_ID }, data: { replyHandoffState: "blocked" } });
        let scanStarted!: () => void;
        let releaseScan!: () => void;
        const started = new Promise<void>(resolve => { scanStarted = resolve; });
        const held = new Promise<void>(resolve => { releaseScan = resolve; });
        let holdFirstScan = true;
        const release = observePrismaRequests(db, { after: async request => {
            if (holdFirstScan && request.model === "AutomationRun" && request.action === "findMany") {
                holdFirstScan = false;
                scanStarted();
                await held;
            }
        } });
        let dispatches = 0;
        const worker = startAutomationReplyHandoffWorker({ dispatch: async () => {
            dispatches += 1;
            return { kind: "settled", settlement: { kind: "accepted" }, accountCurrentness: await readCurrentness() };
        } });
        try {
            await started;
            await retryBlockedAutomationReplyHandoff({ accountId: ACCOUNT_ID, runId: RUN_ID, now: new Date() });
            releaseScan();
            await vi.waitFor(() => expect(dispatches).toBe(1));
            await vi.waitFor(async () => expect(await db.automationRun.findUniqueOrThrow({ where: { id: RUN_ID },
                select: { replyHandoffState: true } })).toEqual({ replyHandoffState: "accepted" }));
        } finally { releaseScan(); await worker.stop(); release(); }
    });

    async function readCurrentness() {
        const account = await db.account.findUniqueOrThrow({
            where: { id: ACCOUNT_ID },
            select: { encryptionMode: true, seq: true },
        });
        expect(account.encryptionMode).toBe("plain");
        return { mode: "plain" as const, version: account.seq, contentKeyFingerprint: null };
    }

    it("reports database failures privately and retains one failure recovery wake", async () => {
        await seedReadyHandoff();
        await db.automationRun.update({ where: { id: RUN_ID }, data: { replyHandoffState: "blocked" } });
        const clock = observeDeadlineClock();
        const privateDetails = "private-prompt result-envelope account-secret";
        const warnings = vi.spyOn(logging, "warn").mockImplementation(() => {});
        let unavailable = true;
        const release = observePrismaRequests(db, { before: request => {
            if (unavailable && request.model === "AutomationRun" && request.action.startsWith("find")) {
                throw Object.assign(new Error(privateDetails), { code: "P1001" });
            }
        } });
        const worker = startAutomationReplyHandoffWorker({ dispatch: async () => ({ kind: "settled",
            settlement: { kind: "accepted" }, accountCurrentness: await readCurrentness() }) });
        try {
            await vi.waitFor(() => expect(warnings).toHaveBeenCalledWith(
                { module: "automation-reply-handoff-worker", operation: "pass",
                    failureCause: { phase: "automation.reply_handoff.pass", errorClass: "Error", errorCode: "P1001", httpStatus: null } }, expect.any(String)));
            await clock.waitForArm(1);
            unavailable = false;
            await db.automationRun.update({ where: { id: RUN_ID }, data: { replyHandoffState: "ready" } });
            await vi.advanceTimersByTimeAsync(10_000);
            await vi.waitFor(async () => expect(await db.automationRun.findUniqueOrThrow({ where: { id: RUN_ID },
                select: { replyHandoffState: true } })).toEqual({ replyHandoffState: "accepted" }));
            expect(JSON.stringify(warnings.mock.calls)).not.toContain(privateDetails);
        } finally { await worker.stop(); release(); warnings.mockRestore(); clock.close(); }
    });

    it.each(["throw", "unavailable", "malformed"] as const)("retains a private-safe %s cause beside the durable settlement", async (failure) => {
        await seedReadyHandoff();
        const privateDetails = "private reply envelope credential";
        const warnings = vi.spyOn(logging, "warn").mockImplementation(() => {});
        let dispatches = 0;
        try {
            await runAutomationReplyHandoffWorkerPass({ now: () => NOW, dispatch: async () => {
                dispatches += 1;
                if (failure === "throw") throw Object.assign(new Error(privateDetails), { code: "ECONNRESET" });
                if (failure === "unavailable") return { kind: "unavailable", code: "actionUnavailable" };
                return { kind: "settled", settlement: { kind: "accepted" }, privateDetails } as never;
            } });
            const code = failure === "throw" ? "targetUnavailable" : failure === "unavailable" ? "actionUnavailable" : "contractInvalid";
            expect(warnings).toHaveBeenCalledWith(expect.objectContaining({
                module: "automation-reply-handoff-worker", runId: RUN_ID, handoffId: HANDOFF_ID, code,
                ...(failure === "throw" ? { failureCause: { phase: "automation.reply_handoff.dispatch", errorClass: "Error", errorCode: "ECONNRESET", httpStatus: null } } : {}),
            }), expect.any(String));
            expect(JSON.stringify(warnings.mock.calls)).not.toContain(privateDetails);
            expect(dispatches).toBe(1);
            await expect(db.automationRun.findUniqueOrThrow({ where: { id: RUN_ID },
                select: { replyHandoffId: true, replyHandoffState: true } })).resolves.toEqual({
                replyHandoffId: HANDOFF_ID, replyHandoffState: failure === "unavailable" ? "blocked" : "ready",
            });
        } finally { warnings.mockRestore(); }
    });

    it.each([0, 1_234])("settles a late RPC retry hint %i at the response clock while retaining the same high-attempt handoff", async (retryAfterMs) => {
        await seedReadyHandoff();
        await db.automationRun.update({ where: { id: RUN_ID }, data: { replyHandoffAttempt: 2 } });
        let clock = NOW;
        const responseAt = new Date(NOW.getTime() + DEFAULT_AUTOMATION_REPLY_HANDOFF_LEASE_DURATION_MS + 5_000);
        await runAutomationReplyHandoffWorkerPass({
            now: () => clock,
            dispatch: async () => {
                clock = responseAt;
                return { kind: "settled", settlement: { kind: "retry", retryAfterMs }, accountCurrentness: await readCurrentness() };
            },
        });
        await expect(db.automationRun.findUniqueOrThrow({ where: { id: RUN_ID },
            select: { replyHandoffId: true, replyHandoffAttempt: true, replyHandoffState: true, replyHandoffDueAt: true } }))
            .resolves.toEqual({ replyHandoffId: HANDOFF_ID, replyHandoffAttempt: 3, replyHandoffState: "ready",
                replyHandoffDueAt: retryAfterMs > 0 ? new Date(responseAt.getTime() + retryAfterMs)
                    : new Date(NOW.getTime() + DEFAULT_AUTOMATION_REPLY_HANDOFF_LEASE_DURATION_MS) });
    });

    it("recovers an expired dispatch at its persisted lease boundary with no idle fallback", async () => {
        await seedReadyHandoff();
        const clock = observeDeadlineClock();
        let dispatches = 0;
        const worker = startAutomationReplyHandoffWorker({ dispatch: async () => {
            dispatches += 1;
            if (dispatches === 1) {
                vi.setSystemTime(Date.now() + DEFAULT_AUTOMATION_REPLY_HANDOFF_LEASE_DURATION_MS + 1);
                return { kind: "unavailable", code: "contractInvalid" };
            }
            return { kind: "settled", settlement: { kind: "accepted" }, accountCurrentness: await readCurrentness() };
        } });
        try {
            await vi.waitFor(() => expect(dispatches).toBe(2));
            await vi.waitFor(async () => expect(await db.automationRun.findUniqueOrThrow({ where: { id: RUN_ID },
                select: { replyHandoffState: true, replyHandoffAttempt: true } })).toEqual({ replyHandoffState: "accepted", replyHandoffAttempt: 2 }));
        } finally { await worker.stop(); clock.close(); }
    });

    it("discovers a committed retry while an unrelated future retry is sleeping", async () => {
        await seedReadyHandoff();
        const retryAt = new Date(Date.now() + 600_000);
        const futureRun = await db.automationRun.update({
            where: { id: RUN_ID },
            data: { replyHandoffDueAt: retryAt, replyHandoffAttempt: 3 },
        });
        const clock = observeDeadlineClock();
        let deadlineReads = 0;
        const release = observePrismaRequests(db, { before: request => {
            if (request.model === "AutomationRun" && request.action === "findMany" && request.transactionId === undefined) {
                deadlineReads += 1;
            }
        } });
        const worker = startAutomationReplyHandoffWorker({
            dispatch: async () => ({
                kind: "settled",
                settlement: { kind: "accepted" },
                accountCurrentness: await readCurrentness(),
            }),
        });
        try {
            await clock.waitForArm(1);
            const startupDeadlineReads = deadlineReads;
            const runId = `${RUN_ID}-new`;
            const handoffId = `${HANDOFF_ID}-new`;
            const occurrenceKey = `${"B".repeat(42)}A`;
            await db.automationRun.create({
                data: {
                    ...futureRun,
                    id: runId,
                    occurrenceKey,
                    replyHandoffId: handoffId,
                    replyHandoffDueAt: new Date(),
                    replyHandoffState: "blocked",
                    replyHandoffAttempt: 0,
                    resultEnvelope: JSON.stringify({
                        ...RESULT_ENVELOPE,
                        v: { ...RESULT_ENVELOPE.v, correspondence: {
                            ...RESULT_ENVELOPE.v.correspondence, runId, handoffId,
                        } },
                    }),
                    replyContextEnvelope: JSON.stringify({
                        ...REPLY_CONTEXT_ENVELOPE,
                        v: { ...REPLY_CONTEXT_ENVELOPE.v, correspondence: {
                            automationId: AUTOMATION_ID, occurrenceKey,
                        } },
                    }),
                },
            });
            await retryBlockedAutomationReplyHandoff({ accountId: ACCOUNT_ID, runId, now: new Date() });
            await vi.waitFor(async () => {
                await expect(db.automationRun.findUniqueOrThrow({
                    where: { id: runId },
                    select: { replyHandoffState: true, replyHandoffAttempt: true },
                })).resolves.toEqual({ replyHandoffState: "accepted", replyHandoffAttempt: 1 });
            }, { timeout: 2_000, interval: 20 });
            await clock.waitForArm(2);
            expect(deadlineReads - startupDeadlineReads).toBe(2);
            await expect(db.automationRun.findUniqueOrThrow({
                where: { id: RUN_ID },
                select: { replyHandoffState: true, replyHandoffDueAt: true, replyHandoffAttempt: true },
            })).resolves.toEqual({ replyHandoffState: "ready", replyHandoffDueAt: retryAt, replyHandoffAttempt: 3 });
        } finally {
            await worker.stop();
            release();
            clock.close();
        }
    });

    it("routes only the frozen target and opaque stored envelopes, then persists accepted custody", async () => {
        await seedReadyHandoff();
        const claimedCurrentness = await readCurrentness();
        let dispatched: unknown = null;

        await runAutomationReplyHandoffWorkerPass({
            now: () => NOW,
            dispatch: async (request) => {
                dispatched = request;
                const accountCurrentness = await readCurrentness();
                return {
                    kind: "settled",
                    settlement: { kind: "accepted" },
                    accountCurrentness,
                };
            },
        });

        expect(dispatched).toEqual({
            v: 1,
            kind: "automation.replyHandoff.dispatch",
            target: {
                accountId: ACCOUNT_ID,
                machineId: "machine-1",
                machineInstallationId: "installation-1",
                materializationId: "materialization-1",
                actionRef: {
                    pluginId: "happier.channels",
                    localId: "automation/result-deliver-v1",
                },
            },
            handoff: {
                handoffId: HANDOFF_ID,
                runId: RUN_ID,
                automationId: AUTOMATION_ID,
                occurrenceKey: OCCURRENCE_KEY,
                cause: {
                    kind: "conversation",
                    occurrenceKey: OCCURRENCE_KEY,
                    occurredAt: NOW.getTime(),
                },
                accountCurrentness: claimedCurrentness,
                recipeKind: "legacy",
                resultEnvelope: RESULT_ENVELOPE,
                replyContextEnvelope: REPLY_CONTEXT_ENVELOPE,
            },
        });
        await expect(db.automationRun.findUniqueOrThrow({
            where: { id: RUN_ID },
            select: { replyHandoffState: true },
        })).resolves.toEqual({
            replyHandoffState: "accepted",
        });
    });

    it("returns cancelled to the same stable ready handoff with the bounded retry", async () => {
        await seedReadyHandoff();

        await runAutomationReplyHandoffWorkerPass({
            now: () => NOW,
            dispatch: async () => ({ kind: "unavailable", code: "cancelled" }),
        });

        await expect(db.automationRun.findUniqueOrThrow({
            where: { id: RUN_ID },
            select: {
                replyHandoffState: true,
                replyHandoffAttempt: true,
                replyHandoffDueAt: true,
            },
        })).resolves.toEqual({
            replyHandoffState: "ready",
            replyHandoffAttempt: 1,
            replyHandoffDueAt: new Date(NOW.getTime() + DEFAULT_AUTOMATION_REPLY_HANDOFF_LEASE_DURATION_MS),
        });
    });

    it("parks on targetUnavailable with zero idle polling until the target Machine reconnects", async () => {
        await seedReadyHandoff();
        const unavailableDispatch = async () =>
            ({ kind: "unavailable" as const, code: "targetUnavailable" as const });

        await runAutomationReplyHandoffWorkerPass({ now: () => NOW, dispatch: unavailableDispatch });
        await expect(db.automationRun.findUniqueOrThrow({
            where: { id: RUN_ID },
            select: {
                replyHandoffState: true,
                replyHandoffAttempt: true,
                replyHandoffDueAt: true,
            },
        })).resolves.toEqual({
            replyHandoffState: "ready",
            // Waiting for a computer that is off is no try.
            replyHandoffAttempt: 0,
            replyHandoffDueAt: null,
        });

        // No further worker passes claim the parked handoff while the target remains offline.
        const later = new Date(NOW.getTime() + DEFAULT_AUTOMATION_REPLY_HANDOFF_LEASE_DURATION_MS * 10);
        await expect(runAutomationReplyHandoffWorkerPass({
            now: () => later,
            dispatch: unavailableDispatch,
        })).resolves.toEqual({ claimed: false, settled: false });

        // Reconnect re-arms the parked handoff so the next pass delivers it.
        const rearmed = await rearmParkedAutomationReplyHandoffsForMachine({
            accountId: ACCOUNT_ID,
            machineId: "machine-1",
            installationId: "installation-1",
            now: later,
        });
        expect(rearmed).toBe(1);
        await runAutomationReplyHandoffWorkerPass({
            now: () => later,
            dispatch: async (req) => ({
                kind: "settled",
                settlement: { kind: "accepted" },
                accountCurrentness: (req as { handoff: { accountCurrentness: never } }).handoff.accountCurrentness,
            }),
        });
        await expect(db.automationRun.findUniqueOrThrow({
            where: { id: RUN_ID },
            select: { replyHandoffState: true, replyHandoffDueAt: true },
        })).resolves.toEqual({ replyHandoffState: "accepted", replyHandoffDueAt: null });
    });

    it("does not park when the target Machine is already online (closes reconnect TOCTOU and online targetUnavailable strand)", async () => {
        await seedReadyHandoff({ machineOnline: true });

        await runAutomationReplyHandoffWorkerPass({
            now: () => NOW,
            dispatch: async () => ({ kind: "unavailable", code: "targetUnavailable" }),
        });

        await expect(db.automationRun.findUniqueOrThrow({
            where: { id: RUN_ID },
            select: { replyHandoffState: true, replyHandoffAttempt: true, replyHandoffDueAt: true },
        })).resolves.toEqual({
            replyHandoffState: "ready",
            replyHandoffAttempt: 1,
            replyHandoffDueAt: new Date(NOW.getTime() + DEFAULT_AUTOMATION_REPLY_HANDOFF_LEASE_DURATION_MS),
        });
    });

    const LEASE_MS = DEFAULT_AUTOMATION_REPLY_HANDOFF_LEASE_DURATION_MS;
    const unreachable = async () => ({ kind: "unavailable" as const, code: "targetUnavailable" as const });
    const failing = async () => ({ kind: "unavailable" as const, code: "actionExecutionFailed" as const });
    const readHandoff = async () => await db.automationRun.findUniqueOrThrow({
        where: { id: RUN_ID },
        select: { replyHandoffId: true, replyHandoffState: true, replyHandoffAttempt: true, replyHandoffDueAt: true },
    });
    const readBlockedCodes = async () => (await db.automationRunEvent.findMany({
        where: { runId: RUN_ID, type: "reply_handoff_blocked" }, orderBy: { ts: "asc" }, select: { payload: true },
    })).map(event => event.payload);

    /** Lets the worker try until it stops by itself; the target answers the same each time. */
    async function tryUntilSettled(dispatch: AutomationReplyHandoffDispatcher, from: Date): Promise<Readonly<{ tries: number; at: Date }>> {
        let at = from;
        for (let tries = 0; tries < MAX_AUTOMATION_REPLY_HANDOFF_ATTEMPTS * 3; tries += 1) {
            const now = at;
            // The computer keeps reporting while it is on.
            await db.machine.updateMany({ where: { id: "machine-1", active: true }, data: { lastActiveAt: now } });
            const pass = await runAutomationReplyHandoffWorkerPass({ now: () => now, dispatch });
            if (!pass.claimed) return { tries, at };
            at = new Date(at.getTime() + LEASE_MS);
        }
        throw new Error("The worker never stopped trying");
    }

    it("stops after the same number of tries when the computer is on but cannot take the answer, and says why", async () => {
        await seedReadyHandoff({ machineOnline: true });

        await expect(tryUntilSettled(unreachable, NOW)).resolves.toMatchObject({ tries: MAX_AUTOMATION_REPLY_HANDOFF_ATTEMPTS });
        await expect(readHandoff()).resolves.toMatchObject({ replyHandoffState: "blocked", replyHandoffDueAt: null });
        await expect(readBlockedCodes()).resolves.toEqual([{ errorCode: "targetUnavailable" }]);
    });

    it("gives a pressed Retry a full round of tries", async () => {
        await seedReadyHandoff();
        const first = await tryUntilSettled(failing, NOW);
        expect(first.tries).toBe(MAX_AUTOMATION_REPLY_HANDOFF_ATTEMPTS);

        await expect(retryBlockedAutomationReplyHandoff({ accountId: ACCOUNT_ID, runId: RUN_ID, now: first.at }))
            .resolves.toMatchObject({ replyHandoffId: HANDOFF_ID, replyHandoffState: "ready", replyHandoffAttempt: 0 });
        await expect(tryUntilSettled(failing, first.at)).resolves.toMatchObject({ tries: MAX_AUTOMATION_REPLY_HANDOFF_ATTEMPTS });
        await expect(readBlockedCodes()).resolves.toEqual([{ errorCode: "retryExhausted" }, { errorCode: "retryExhausted" }]);
    });

    it("counts no try while the computer is off, however often it comes and goes", async () => {
        await seedReadyHandoff();
        let at = NOW;
        for (let round = 0; round < MAX_AUTOMATION_REPLY_HANDOFF_ATTEMPTS + 1; round += 1) {
            const now = at;
            await runAutomationReplyHandoffWorkerPass({ now: () => now, dispatch: unreachable });
            await expect(readHandoff()).resolves.toMatchObject({ replyHandoffState: "ready", replyHandoffAttempt: 0, replyHandoffDueAt: null });
            at = new Date(at.getTime() + LEASE_MS);
            await rearmParkedAutomationReplyHandoffsForMachine({
                accountId: ACCOUNT_ID, machineId: "machine-1", installationId: "installation-1", now: at,
            });
        }

        await runAutomationReplyHandoffWorkerPass({ now: () => at, dispatch: failing });
        await expect(readHandoff()).resolves.toMatchObject({ replyHandoffState: "ready", replyHandoffAttempt: 1 });
    });

    it("keeps an answer that waited for a computer to come back in sight when that computer is removed", async () => {
        await seedReadyHandoff();
        await runAutomationReplyHandoffWorkerPass({ now: () => NOW, dispatch: unreachable });

        await inTx(async tx => await settleAutomationReplyHandoffsForRevokedMachineTx({
            tx, accountId: ACCOUNT_ID, machineId: "machine-1", now: NOW,
        }));
        await expect(readHandoff()).resolves.toMatchObject({ replyHandoffState: "blocked" });
        await expect(readBlockedCodes()).resolves.toEqual([{ errorCode: "targetUnavailable" }]);
    });

    it("tries an answer that could not reach its computer once more when that computer reconnects", async () => {
        await seedReadyHandoff({ machineOnline: true });
        const { at } = await tryUntilSettled(unreachable, NOW);
        const reconnect = async (installationId: string) => await rearmParkedAutomationReplyHandoffsForMachine({
            accountId: ACCOUNT_ID, machineId: "machine-1", installationId, now: at,
        });

        await expect(reconnect("another-installation")).resolves.toBe(0);
        await expect(reconnect("installation-1")).resolves.toBe(1);
        await expect(readHandoff()).resolves.toEqual({
            replyHandoffId: HANDOFF_ID, replyHandoffState: "ready", replyHandoffAttempt: 0, replyHandoffDueAt: at,
        });
        // One round for one reconnect: it stops again by itself.
        await expect(tryUntilSettled(unreachable, at)).resolves.toMatchObject({ tries: MAX_AUTOMATION_REPLY_HANDOFF_ATTEMPTS });
        await expect(readHandoff()).resolves.toMatchObject({ replyHandoffState: "blocked" });
    });

    it("leaves an answer whose Action failed to the person when its computer reconnects, whatever stopped it before", async () => {
        await seedReadyHandoff({ machineOnline: true });
        const unreachableRound = await tryUntilSettled(unreachable, NOW);
        await retryBlockedAutomationReplyHandoff({ accountId: ACCOUNT_ID, runId: RUN_ID, now: unreachableRound.at });
        const failedRound = await tryUntilSettled(failing, unreachableRound.at);
        await expect(readBlockedCodes()).resolves.toEqual([{ errorCode: "targetUnavailable" }, { errorCode: "retryExhausted" }]);

        await expect(rearmParkedAutomationReplyHandoffsForMachine({
            accountId: ACCOUNT_ID, machineId: "machine-1", installationId: "installation-1", now: failedRound.at,
        })).resolves.toBe(0);
        await expect(readHandoff()).resolves.toMatchObject({ replyHandoffState: "blocked" });
    });

    it("puts the answer into the chat once when the first try succeeds late, after Retry", async () => {
        await seedReadyHandoff();
        // The receiving side keeps one delivery for one handoff id, as Channels does.
        const delivered = new Set<string>();
        const deliver = (request: unknown) => {
            const { handoff } = AutomationReplyHandoffDispatchRequestV1Schema.parse(request);
            delivered.add(handoff.handoffId);
            return { kind: "settled" as const, settlement: { kind: "accepted" as const }, accountCurrentness: handoff.accountCurrentness };
        };
        const heldAnswer = () => {
            let release!: () => void;
            const held = new Promise<void>(resolve => { release = resolve; });
            let begin!: () => void;
            const begun = new Promise<void>(resolve => { begin = resolve; });
            return { release, begun, dispatch: async (request: unknown) => {
                const answer = deliver(request);
                begin();
                await held;
                return answer;
            } };
        };

        // The first try reaches the chat, but its answer stays away until after Retry.
        const first = heldAnswer();
        const firstPass = runAutomationReplyHandoffWorkerPass({ now: () => NOW, dispatch: first.dispatch });
        await first.begun;
        const { at } = await tryUntilSettled(failing, new Date(NOW.getTime() + LEASE_MS + 1));
        await expect(readHandoff()).resolves.toMatchObject({ replyHandoffState: "blocked" });

        // Retry starts counting anew, so this try has the number of the one still out.
        await retryBlockedAutomationReplyHandoff({ accountId: ACCOUNT_ID, runId: RUN_ID, now: at });
        const second = heldAnswer();
        const secondPass = runAutomationReplyHandoffWorkerPass({ now: () => at, dispatch: second.dispatch });
        await second.begun;
        first.release();
        await firstPass;
        second.release();
        await secondPass;

        await tryUntilSettled(async request => deliver(request), at);
        await expect(readHandoff()).resolves.toMatchObject({ replyHandoffId: HANDOFF_ID, replyHandoffState: "accepted" });
        expect([...delivered]).toEqual([HANDOFF_ID]);
        // Nothing is left that could send it again.
        await expect(retryBlockedAutomationReplyHandoff({ accountId: ACCOUNT_ID, runId: RUN_ID, now: at })).resolves.toBeNull();
        await expect(runAutomationReplyHandoffWorkerPass({
            now: () => new Date(at.getTime() + LEASE_MS * 100), dispatch: failing,
        })).resolves.toEqual({ claimed: false, settled: false });
    });

    it("blocks a permanent non-retryable actionExecutionFailed immediately instead of retrying forever", async () => {
        await seedReadyHandoff();

        await runAutomationReplyHandoffWorkerPass({
            now: () => NOW,
            dispatch: async () => ({
                kind: "unavailable",
                code: "actionExecutionFailed",
                retryable: false,
            }) as never,
        });

        await expect(db.automationRun.findUniqueOrThrow({
            where: { id: RUN_ID },
            select: { replyHandoffState: true, replyHandoffDueAt: true },
        })).resolves.toEqual({ replyHandoffState: "blocked", replyHandoffDueAt: null });
    });

    it("makes an unavailable Action durable attention instead of retrying a contract failure", async () => {
        await seedReadyHandoff();

        await runAutomationReplyHandoffWorkerPass({
            now: () => NOW,
            dispatch: async () => ({ kind: "unavailable", code: "actionUnavailable" }),
        });

        await expect(db.automationRun.findUniqueOrThrow({
            where: { id: RUN_ID },
            select: { replyHandoffState: true, replyHandoffDueAt: true },
        })).resolves.toEqual({ replyHandoffState: "blocked", replyHandoffDueAt: null });
        const run = await getAutomationRun({ accountId: ACCOUNT_ID, automationId: AUTOMATION_ID, runId: RUN_ID });
        expect(run).not.toBeNull();
        expect(toAutomationRunV3DetailApiDto(run!, "plain")).toMatchObject({
            state: "succeeded",
            replyHandoffState: "blocked",
            events: expect.arrayContaining([
                expect.objectContaining({ type: "reply_handoff_blocked", errorCode: "actionUnavailable" }),
            ]),
        });
    });

    it("blocks a stable pre-effect invalid dispatch request instead of retrying immutable claim bytes", async () => {
        await seedReadyHandoff();

        await runAutomationReplyHandoffWorkerPass({
            now: () => NOW,
            dispatch: async () => ({ kind: "unavailable", code: "invalidRequest" }),
        });

        await expect(db.automationRun.findUniqueOrThrow({
            where: { id: RUN_ID },
            select: { replyHandoffState: true, replyHandoffDueAt: true },
        })).resolves.toEqual({ replyHandoffState: "blocked", replyHandoffDueAt: null });
    });

    it("retries an Action execution failure because the target handler effect may be ambiguous", async () => {
        await seedReadyHandoff();

        await runAutomationReplyHandoffWorkerPass({
            now: () => NOW,
            dispatch: async () => ({ kind: "unavailable", code: "actionExecutionFailed" }),
        });

        await expect(db.automationRun.findUniqueOrThrow({
            where: { id: RUN_ID },
            select: { replyHandoffState: true, replyHandoffDueAt: true },
        })).resolves.toEqual({
            replyHandoffState: "ready",
            replyHandoffDueAt: new Date(NOW.getTime() + DEFAULT_AUTOMATION_REPLY_HANDOFF_LEASE_DURATION_MS),
        });
    });

    it("retries an invalid matched-Action result because custody may already have committed", async () => {
        await seedReadyHandoff();

        await runAutomationReplyHandoffWorkerPass({
            now: () => NOW,
            dispatch: async () => ({ kind: "unavailable", code: "contractInvalid" }),
        });

        await expect(db.automationRun.findUniqueOrThrow({
            where: { id: RUN_ID },
            select: { replyHandoffState: true, replyHandoffDueAt: true },
        })).resolves.toEqual({
            replyHandoffState: "ready",
            replyHandoffDueAt: new Date(NOW.getTime() + DEFAULT_AUTOMATION_REPLY_HANDOFF_LEASE_DURATION_MS),
        });
    });

    function dispatchedFrozenIdentity(request: AutomationReplyHandoffDispatchRequestV1) {
        // The durable custody obligation Channels dedupes by. `Account.seq`
        // advances with every claim/settlement publication, so the claim-time
        // currentness witness is deliberately excluded from this identity.
        return {
            handoffId: request.handoff.handoffId,
            runId: request.handoff.runId,
            automationId: request.handoff.automationId,
            occurrenceKey: request.handoff.occurrenceKey,
            cause: request.handoff.cause,
            resultEnvelope: request.handoff.resultEnvelope,
            replyContextEnvelope: request.handoff.replyContextEnvelope,
            target: request.target,
        };
    }


    it.skipIf(process.platform === "win32")("rejoins the durable claim after an API socket loses the reply acknowledgment", async () => {
        await seedReadyHandoff();
        const directory = await mkdtemp(join(tmpdir(), "reply-handoff-"));
        const firstPath = join(directory, "first.sock");
        const secondPath = join(directory, "second.sock");
        const logWarning = vi.spyOn(logging, "warn").mockImplementation(() => undefined);
        const firstRequests: unknown[] = [];
        const first = createServer(incoming => {
            incoming.setEncoding("utf8");
            let body = "";
            incoming.on("data", chunk => { body += String(chunk); });
            incoming.on("end", () => {
                firstRequests.push(JSON.parse(body));
                incoming.socket.destroy();
            });
        });
        const secondRequests: AutomationReplyHandoffDispatchRequestV1[] = [];
        let closeSecond: (() => Promise<void>) | undefined;
        const closeFirst = () => first.listening
            ? new Promise<void>((resolve, reject) => first.close(error => error ? reject(error) : resolve()))
            : Promise.resolve();
        try {
            first.listen(firstPath);
            await once(first, "listening");
            closeSecond = await startWorkerSocket(secondPath, {
                replyHandoff: ({ input }) => {
                    secondRequests.push(input);
                    return { kind: "settled", settlement: { kind: "accepted" }, accountCurrentness: input.handoff.accountCurrentness };
                },
            });
            const { dispatchReplyHandoff: dispatch } = connectAutomationWorkerRuntime([firstPath, secondPath]);
            await runAutomationReplyHandoffWorkerPass({ now: () => NOW, dispatch });
            expect(logWarning).toHaveBeenCalledWith(
                expect.objectContaining({ handoffId: HANDOFF_ID, code: "outcome_uncertain" }), expect.any(String),
            );
            expect(secondRequests).toEqual([]);

            const row = await db.automationRun.findUniqueOrThrow({ where: { id: RUN_ID } });
            const deadline = new Date(NOW.getTime() + DEFAULT_AUTOMATION_REPLY_HANDOFF_LEASE_DURATION_MS);
            expect(row).toMatchObject({ replyHandoffId: HANDOFF_ID, replyHandoffState: "ready",
                replyHandoffAttempt: 1, replyHandoffDueAt: deadline });
            await expect(runAutomationReplyHandoffWorkerPass({
                now: () => new Date(deadline.getTime() - 1), dispatch,
            })).resolves.toMatchObject({ claimed: false });

            await closeFirst();
            await runAutomationReplyHandoffWorkerPass({ now: () => deadline, dispatch });
            const [forwarded] = firstRequests as { input?: unknown }[];
            const firstDispatch = AutomationReplyHandoffDispatchRequestV1Schema.parse(forwarded?.input);
            expect(secondRequests.map(dispatchedFrozenIdentity)).toEqual([dispatchedFrozenIdentity(firstDispatch)]);
            await expect(db.automationRun.findUniqueOrThrow({ where: { id: RUN_ID } })).resolves.toMatchObject({
                replyHandoffId: HANDOFF_ID, replyHandoffState: "accepted", replyHandoffAttempt: 2,
            });
        } finally {
            logWarning.mockRestore();
            try {
                await Promise.all([closeFirst(), closeSecond?.()]);
            } finally {
                await rm(directory, { recursive: true, force: true });
            }
        }
    });

    it("rejoins repeated malformed dispatch responses without changing the frozen identity", async () => {
        await seedReadyHandoff();
        const dispatched: AutomationReplyHandoffDispatchRequestV1[] = [];
        const retryAt = new Date(NOW.getTime() + DEFAULT_AUTOMATION_REPLY_HANDOFF_LEASE_DURATION_MS);
        const reopenAt = new Date(retryAt.getTime() + DEFAULT_AUTOMATION_REPLY_HANDOFF_LEASE_DURATION_MS);

        await runAutomationReplyHandoffWorkerPass({
            now: () => NOW,
            dispatch: async (request) => {
                dispatched.push(request as AutomationReplyHandoffDispatchRequestV1);
                return { kind: "settled", settlement: { kind: "accepted" } } as never;
            },
        });
        await expect(db.automationRun.findUniqueOrThrow({
            where: { id: RUN_ID },
            select: {
                replyHandoffState: true,
                replyHandoffAttempt: true,
                replyHandoffDueAt: true,
            },
        })).resolves.toEqual({
            replyHandoffState: "ready",
            replyHandoffAttempt: 1,
            replyHandoffDueAt: retryAt,
        });

        await runAutomationReplyHandoffWorkerPass({
            now: () => retryAt,
            dispatch: async (request) => {
                dispatched.push(request as AutomationReplyHandoffDispatchRequestV1);
                return { kind: "settled", settlement: { kind: "accepted" } } as never;
            },
        });
        await expect(db.automationRun.findUniqueOrThrow({
            where: { id: RUN_ID },
            select: {
                replyHandoffState: true,
                replyHandoffAttempt: true,
                replyHandoffDueAt: true,
            },
        })).resolves.toEqual({
            replyHandoffState: "ready",
            replyHandoffAttempt: 2,
            replyHandoffDueAt: reopenAt,
        });

        await expect(retryBlockedAutomationReplyHandoff({
            accountId: ACCOUNT_ID,
            runId: RUN_ID,
            now: reopenAt,
        })).resolves.toMatchObject({ id: RUN_ID, replyHandoffState: "ready" });
        await runAutomationReplyHandoffWorkerPass({
            now: () => reopenAt,
            dispatch: async (request) => {
                dispatched.push(request as AutomationReplyHandoffDispatchRequestV1);
                const accountCurrentness = await readCurrentness();
                return {
                    kind: "settled" as const,
                    settlement: { kind: "accepted" as const },
                    accountCurrentness,
                };
            },
        });
        await expect(db.automationRun.findUniqueOrThrow({
            where: { id: RUN_ID },
            select: {
                replyHandoffState: true,
                replyHandoffDueAt: true,
            },
        })).resolves.toMatchObject({
            replyHandoffState: "accepted",
            replyHandoffDueAt: null,
        });

        expect(dispatched).toHaveLength(3);
        const frozenIdentity = dispatchedFrozenIdentity(dispatched[0]!);
        for (const request of dispatched) {
            expect(dispatchedFrozenIdentity(request)).toEqual(frozenIdentity);
        }
        await expect(db.automationRun.count()).resolves.toBe(1);
    });
});
