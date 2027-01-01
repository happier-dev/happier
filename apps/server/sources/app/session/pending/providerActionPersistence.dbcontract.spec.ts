import { randomUUID } from "node:crypto";
import type { Prisma } from "@prisma/client";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { DIRECT_SIGN_IN_RESTART_FAILURE_PHASE } from "@happier-dev/protocol/sessions/messages/pendingDeliveryBlockedReason";
import { PENDING_NATIVE_ANSWER_REQUESTED_ACTION } from "@happier-dev/protocol/sessions/pending/pendingRequestedActionV1";

import { db, initDbMysql, initDbPostgres } from "@/storage/db";
import { inTx } from "@/storage/inTx";
import { releaseUndispatchedPendingInputsInTx } from "./retainedPendingContext";

const allowedProviderActions = ["send", "steer", "interrupt_and_send"] as const;

function resolveContractProvider(): "postgres" | "mysql" {
    const raw = (process.env.HAPPIER_DB_PROVIDER ?? process.env.HAPPY_DB_PROVIDER ?? "postgres")
        .trim()
        .toLowerCase();
    if (raw === "postgres" || raw === "postgresql") return "postgres";
    if (raw === "mysql") return "mysql";
    throw new Error(`Unsupported provider-action contract provider: ${raw}`);
}

describe("SessionPendingMessage DB contract", () => {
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
                requestedAction: { v: 1, kind: "enqueue" },
                status: "queued",
                position: 1,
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

    it("releases only the restart-held ordinary and native inputs and readdresses the admission receipt", async () => {
        const account = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: "plain" } });
        const session = await db.session.create({
            data: { accountId: account.id, tag: randomUUID(), metadata: "{}", encryptionMode: "plain" },
        });
        const target = {
            homeId: "test-home", accountId: account.id, sessionId: session.id,
            machineId: randomUUID(), installationId: randomUUID(),
        };
        const receipt = {
            v: 1, issuer: "authenticatedAccount", actorAccountId: account.id, sessionRelationship: "owner",
            admittedTarget: { ...target, machineId: randomUUID(), installationId: randomUUID() },
        };
        const held = {
            sessionId: session.id, authorAccountId: account.id,
            content: { t: "plain", v: { role: "user", content: { type: "text", text: "waiting" } } },
            requestedAction: { v: 1, kind: "enqueue" }, status: "queued", deliveryState: "blocked",
        } satisfies Omit<Prisma.SessionPendingMessageCreateManyInput, "localId" | "position">;
        await db.sessionPendingMessage.createMany({
            data: [
                {
                    ...held, localId: "sign-in-restart", position: 1, deliveryBlockedReason: "runtime_config_blocked",
                    inputAdmissionReceipt: receipt,
                    deliveryFailure: {
                        v: 1, scope: "primary_session", status: "failed", source: "agent_session_error",
                        code: "agent_signed_out", occurredAt: 2,
                        failureCause: {
                            phase: "client_start", failureReason: "unknown",
                            actionCause: {
                                phase: DIRECT_SIGN_IN_RESTART_FAILURE_PHASE, errorClass: "Error",
                                errorCode: "agent_signed_out", httpStatus: null,
                            },
                        },
                    },
                },
                { ...held, localId: "config-block", position: 2, deliveryBlockedReason: "runtime_config_blocked" },
                {
                    ...held, localId: "native-answer", position: 3, deliveryBlockedReason: "host_retired_before_dispatch",
                    requestedAction: PENDING_NATIVE_ANSWER_REQUESTED_ACTION,
                },
                {
                    ...held, localId: "run-input", position: 4, deliveryBlockedReason: "host_retired_before_dispatch",
                    targetExecutionRunId: "child-run",
                },
            ],
        });

        const result = await inTx(tx => releaseUndispatchedPendingInputsInTx(tx, session.id, target));
        expect(result).toBe(2);
        const rows = await db.sessionPendingMessage.findMany({
            where: { sessionId: session.id },
            select: { localId: true, deliveryState: true, inputAdmissionReceipt: true },
            orderBy: { position: "asc" },
        });
        expect(rows).toEqual([
            { localId: "sign-in-restart", deliveryState: null, inputAdmissionReceipt: { ...receipt, admittedTarget: target } },
            { localId: "config-block", deliveryState: "blocked", inputAdmissionReceipt: null },
            { localId: "native-answer", deliveryState: null, inputAdmissionReceipt: null },
            { localId: "run-input", deliveryState: "blocked", inputAdmissionReceipt: null },
        ]);

        await expect(inTx(tx => releaseUndispatchedPendingInputsInTx(tx, session.id, target))).resolves.toBe(0);
    });
});
