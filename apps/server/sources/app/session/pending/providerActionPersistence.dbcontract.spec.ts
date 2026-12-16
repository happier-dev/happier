import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createSessionPublisherPresence } from "@/app/presence/sessionPublisherPresence";
import { db, initDbMysql, initDbPostgres } from "@/storage/db";
import { materializeNextPendingMessageForCurrentPublisherInTx } from "./materializeNextPendingMessage";

const allowedProviderActions = ["send", "steer", "interrupt_and_send"] as const;

function resolveContractProvider(): "postgres" | "mysql" {
    const raw = (process.env.HAPPIER_DB_PROVIDER ?? process.env.HAPPY_DB_PROVIDER ?? "postgres")
        .trim()
        .toLowerCase();
    if (raw === "postgres" || raw === "postgresql") return "postgres";
    if (raw === "mysql") return "mysql";
    throw new Error(`Unsupported provider-action contract provider: ${raw}`);
}

describe("SessionPendingMessage providerAction DB contract", () => {
    const provider = resolveContractProvider();

    beforeAll(async () => {
        if (!process.env.DATABASE_URL) throw new Error("Missing DATABASE_URL for DB contract test");
        if (provider === "mysql") await initDbMysql();
        else initDbPostgres();
        await db.$connect();
    });

    afterAll(async () => {
        await db.$disconnect();
    });

    it("selects an explicit Send Now behind the FIFO head after live acceptance", async () => {
        const account = await db.account.create({ data: { publicKey: randomUUID() } });
        const session = await db.session.create({ data: {
            accountId: account.id, tag: randomUUID(), metadata: "{}", pendingCount: 3,
        } });
        const machine = await db.machine.create({ data: { id: randomUUID(), accountId: account.id, metadata: "{}" } });
        const binding = { accountId: account.id, sessionId: session.id, machineId: machine.id };
        await db.accessKey.create({ data: { ...binding, data: "encrypted" } });
        const socket = {};
        const publisher = createSessionPublisherPresence();
        await expect(publisher.registerPublisher({
            socket, binding, completeActivitySnapshot: { state: "active", activeCount: 1 },
        })).resolves.toMatchObject({ status: "registered" });

        const accepted = randomUUID();
        const queued = randomUUID();
        const explicit = randomUUID();
        const row = { sessionId: session.id, content: { t: "encrypted" as const, c: "test" }, messageRole: "user" };
        await db.sessionPendingMessage.createMany({ data: [
            { ...row, position: 0, localId: accepted, requestedAction: { v: 1, kind: "send_now" },
                deliveryState: "delivering", providerAction: "interrupt_and_send" },
            { ...row, position: 1, localId: queued, requestedAction: { v: 1, kind: "enqueue" } },
            { ...row, position: 2, localId: explicit, requestedAction: { v: 1, kind: "send_now" } },
        ] });

        await expect(publisher.runAsCurrentPublisherInTx({
            socket, binding, deadlineAtMs: Date.now() + 5_000,
            action: (current, tx) => materializeNextPendingMessageForCurrentPublisherInTx({
                actorUserId: account.id, sessionId: session.id, tx,
                trustedPublisherFence: { ...binding, publisherGeneration: current.publisherGeneration },
                deliveryTiming: "after_foreground_ready", foregroundState: "active_steerable",
                acceptedCustodyLocalIds: [accepted],
            }),
        })).resolves.toMatchObject({ status: "current", value: { ok: true, didMaterialize: true,
            message: { localId: explicit, providerAction: "interrupt_and_send" } } });
    });

    it("persists null and the strict frozen provider-action enum", async () => {
        const account = await db.account.create({
            data: { publicKey: `pk-provider-action-${randomUUID()}` },
            select: { id: true },
        });
        const session = await db.session.create({
            data: {
                accountId: account.id,
                tag: `provider-action-${randomUUID()}`,
                metadata: "{}",
            },
            select: { id: true },
        });
        const pending = await db.sessionPendingMessage.create({
            data: {
                sessionId: session.id,
                localId: `provider-action-${randomUUID()}`,
                content: { t: "encrypted", c: "ciphertext" },
                status: "queued",
                position: 1,
                requestedAction: { v: 1, kind: "enqueue" },
            },
            select: { id: true, providerAction: true },
        });
        expect(pending.providerAction).toBeNull();

        for (const providerAction of allowedProviderActions) {
            const updated = await db.sessionPendingMessage.update({
                where: { id: pending.id },
                data: { providerAction },
                select: { providerAction: true },
            });
            expect(updated.providerAction).toBe(providerAction);
        }

        const table = provider === "mysql" ? "`SessionPendingMessage`" : '"SessionPendingMessage"';
        const column = provider === "mysql" ? "`providerAction`" : '"providerAction"';
        const idColumn = provider === "mysql" ? "`id`" : '"id"';
        await expect(db.$executeRawUnsafe(
            `UPDATE ${table} SET ${column} = 'retry' WHERE ${idColumn} = '${pending.id}'`,
        )).rejects.toThrow();
    });
});
