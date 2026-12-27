import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, onTestFinished, vi } from "vitest";

import { sessionPendingRoutes } from "@/app/api/routes/session/pendingRoutes";
import { withAuthenticatedTestApp } from "@/app/api/testkit/sqliteFastify";
import { db } from "@/storage/db";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { observeSqliteRequests, selectsField } from "@/testkit/observeSqliteRequests";
import * as logging from "@/utils/logging/log";
import { blockPendingDelivery } from "./pendingMessageService";

describe("Pending mutation publication (SQLite)", () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({ tempDirPrefix: "pending-mutation-publication-", initAuth: true });
    });
    afterAll(async () => { await harness?.close(); });

    it.each(["enqueue", "send as new"] as const)("acknowledges committed %s when Pending publication cannot read", async operation => {
        const owner = await db.account.create({ data: { publicKey: randomUUID() } });
        const session = await db.session.create({ data: { accountId: owner.id, tag: randomUUID(), metadata: "{}" } });
        const localId = "pending-publication";
        const ciphertext = "pending-publication-content";
        const headers = { "x-test-user-id": owner.id };
        const basePath = `/v2/sessions/${session.id}/pending`;
        await withAuthenticatedTestApp(sessionPendingRoutes, async app => {
            if (operation === "send as new") {
                const initial = await app.inject({ method: "POST", url: basePath, headers, payload: { localId, ciphertext } });
                expect(initial.statusCode, initial.body).toBe(200);
                await expect(blockPendingDelivery({
                    actorUserId: owner.id, sessionId: session.id, localId, reason: "delivery_outcome_uncertain",
                })).resolves.toMatchObject({ ok: true, didUpdate: true });
            }

            const publicationError = new Error("test Pending publication read failure");
            const diagnostic = vi.spyOn(logging, "log");
            onTestFinished(() => { diagnostic.mockRestore(); });
            let failedPublication = false;
            const stop = observeSqliteRequests({ before: request => {
                if (!failedPublication && request.model === "Session" && request.action === "findUnique"
                    && selectsField(request, "pendingActivationManagedTarget") && selectsField(request, "pendingMessages")) {
                    failedPublication = true;
                    throw publicationError;
                }
            } });
            const response = await app.inject({
                method: "POST",
                url: operation === "enqueue" ? basePath : `${basePath}/${localId}/delivery/send-as-new`,
                headers,
                payload: operation === "enqueue" ? { localId, ciphertext } : {},
            }).finally(stop);
            expect(failedPublication).toBe(true);

            const queued = await db.sessionPendingMessage.findMany({
                where: { sessionId: session.id, status: "queued" },
                select: { localId: true, content: true },
            });
            expect(queued).toEqual([{ localId: expect.any(String), content: { t: "encrypted", c: ciphertext } }]);
            if (operation === "send as new") {
                expect(queued[0]?.localId).not.toBe(localId);
                await expect(db.sessionPendingMessage.findUniqueOrThrow({
                    where: { sessionId_localId: { sessionId: session.id, localId } },
                    select: { status: true, discardedReason: true },
                })).resolves.toEqual({ status: "discarded", discardedReason: "resent_as_new" });
            }
            expect(response.statusCode, response.body).toBe(200);
            expect(response.json()).toMatchObject(operation === "enqueue"
                ? { didWrite: true, pending: { localId } }
                : { ok: true, newLocalId: queued[0]?.localId });
            expect(diagnostic).toHaveBeenCalledWith(
                expect.objectContaining({ level: "warn", sessionId: session.id }),
                expect.stringContaining(publicationError.message),
            );
        });
    });
});
