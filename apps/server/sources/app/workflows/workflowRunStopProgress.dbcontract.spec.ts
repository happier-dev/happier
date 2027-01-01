import { randomUUID } from "node:crypto";
import { AutomationRunCauseSchema } from "@happier-dev/protocol";
import type { Prisma } from "@prisma/client";
import { afterAll, afterEach, beforeAll, expect, it } from "vitest";

import { encodeAutomationRunCause } from "@/app/automations/automationRunCauseCodec";
import { db, initDbPostgres } from "@/storage/db";
import type { Tx } from "@/storage/inTx";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";

import { cancelWorkflowRun, cancelWorkflowRunAsMachineOwner } from "./workflowRunService";

const postgres = process.env.HAPPIER_DB_PROVIDER === "postgres";
let sqlite: LightSqliteHarness | undefined;
let restoreTransport: (() => void) | undefined;

beforeAll(async () => {
    if (postgres) {
        if (!process.env.DATABASE_URL) throw new Error("Missing disposable DATABASE_URL for Workflow DB contract");
        initDbPostgres();
        await db.$connect();
    } else {
        sqlite = await createLightSqliteHarness({ tempDirPrefix: "workflow-stop-progress-" });
    }
});

afterEach(() => {
    restoreTransport?.();
    restoreTransport = undefined;
});

afterAll(async () => {
    if (postgres) await db.$disconnect();
    else await sqlite?.close();
});

async function account() {
    const { id } = await db.account.create({ data: { encryptionMode: "plain" } });
    const machine = await db.machine.create({ data: { id: randomUUID(), accountId: id, metadata: "{}" } });
    return { id, machineId: machine.id };
}

/**
 * Write progress once, right after Stop read the Run. Only the database transport is wrapped: Stop, its locks, its
 * compare and the transaction replay are the real ones. PostgreSQL commits the progress on another connection.
 * SQLite lets one writer in at a time, so there the write goes through Stop's own transaction, and is repeated
 * when that transaction rolls back, as if another writer had committed it.
 */
function progressAfterStopRead(runId: string, data: Prisma.AutomationRunUncheckedUpdateManyInput) {
    const original = db.$transaction.bind(db);
    const observed = { stopReads: 0 };
    const progress = (client: Pick<Tx, "automationRun">) => client.automationRun.updateMany({ where: { id: runId }, data });
    const interleaved = async (work: (tx: Tx) => Promise<unknown>, options?: Parameters<typeof original>[1]) => {
        let wroteInside = false;
        try {
            return await original(async tx => {
                const runs = new Proxy(tx.automationRun, { get(target, property, receiver) {
                    if (property !== "findFirst") return Reflect.get(target, property, receiver);
                    return async (args: Prisma.AutomationRunFindFirstArgs) => {
                        const row = await target.findFirst(args);
                        // Stop is the reader that admits this revision or a later one.
                        if (args.where?.id !== runId || args.where.revision === undefined) return row;
                        if (++observed.stopReads === 1) {
                            await progress(postgres ? db : tx);
                            wroteInside = !postgres;
                        }
                        return row;
                    };
                } });
                return work(new Proxy(tx, { get: (target, property, receiver) =>
                    property === "automationRun" ? runs : Reflect.get(target, property, receiver) }));
            }, options);
        } catch (error) {
            if (wroteInside) await progress(db);
            throw error;
        }
    };
    db.$transaction = interleaved as typeof db.$transaction;
    restoreTransport = () => { db.$transaction = original; };
    return observed;
}

async function runningWorkflow(owner: Awaited<ReturnType<typeof account>>) {
    return await db.automationRun.create({ data: {
        accountId: owner.id, originKind: "direct", causeKind: null, state: "running", revision: 4, attempt: 1,
        claimedByMachineId: owner.machineId, leaseExpiresAt: new Date(Date.now() + 30_000),
        scheduledAt: new Date(), dueAt: new Date(), workflowCustodyState: "pending", workflowAcceptedSnapshotEnvelope: "{}",
        assignments: { create: { machineId: owner.machineId, priority: 0 } },
    } });
}

it("stops a Run that reaches review while Stop is on its way, and nobody else's", async () => {
    const owner = await account();
    const stranger = await account();
    const run = await runningWorkflow(owner);
    const input = { accountId: owner.id, runId: run.id, expectedRevision: run.revision };
    await expect(cancelWorkflowRun({ ...input, accountId: stranger.id })).rejects.toMatchObject({ code: "run_not_found" });
    await expect(cancelWorkflowRunAsMachineOwner({ ...input, accountId: stranger.id, machineId: stranger.machineId }))
        .rejects.toMatchObject({ code: "run_not_found" });

    const observed = progressAfterStopRead(run.id, { state: "waiting_for_review", revision: { increment: 1 } });
    await expect(cancelWorkflowRun(input)).resolves.toMatchObject({
        intent: "cancelled", run: { id: run.id, state: "cancelled", revision: run.revision + 2, workflowCustodyState: "settled" },
    });
    expect(observed.stopReads).toBe(2);
    await expect(cancelWorkflowRun(input)).rejects.toMatchObject({ code: "currentness_conflict" });
});

it("stops a queued Automation Run that its computer claims while Stop is on its way", async () => {
    const owner = await account();
    const automation = await db.automation.create({ data: { accountId: owner.id, name: "Stop while claimed",
        targetType: null, templateCiphertext: "{}" } });
    const run = await db.automationRun.create({ data: {
        accountId: owner.id, automationId: automation.id, originKind: "automation", state: "queued",
        ...encodeAutomationRunCause(AutomationRunCauseSchema.parse({ kind: "manual", invokedAt: Date.now() })),
        scheduledAt: new Date(), dueAt: new Date(), assignments: { create: { machineId: owner.machineId, priority: 0 } },
    } });
    progressAfterStopRead(run.id, { state: "claimed", claimedByMachineId: owner.machineId, claimedAt: new Date(),
        leaseExpiresAt: new Date(Date.now() + 30_000), attempt: 1, revision: { increment: 1 } });
    await expect(cancelWorkflowRun({ accountId: owner.id, runId: run.id, expectedRevision: run.revision }))
        .resolves.toMatchObject({ intent: "cancelled", run: { id: run.id, state: "cancelled", revision: run.revision + 2 } });
});

it("still refuses Stop for a Run that ends while Stop is on its way", async () => {
    const owner = await account();
    const run = await runningWorkflow(owner);
    progressAfterStopRead(run.id, { state: "succeeded", workflowCustodyState: "settled", finishedAt: new Date(), revision: { increment: 1 } });
    await expect(cancelWorkflowRun({ accountId: owner.id, runId: run.id, expectedRevision: run.revision }))
        .rejects.toMatchObject({ code: "currentness_conflict" });
    await expect(db.automationRun.findUniqueOrThrow({ where: { id: run.id }, select: { state: true, revision: true } }))
        .resolves.toEqual({ state: "succeeded", revision: run.revision + 1 });
});
