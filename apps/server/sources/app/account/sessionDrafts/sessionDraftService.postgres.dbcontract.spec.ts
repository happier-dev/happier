import { randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { shareRoutes } from "@/app/api/routes/share/shareRoutes";
import { createAuthenticatedTestApp } from "@/app/api/testkit/sqliteFastify";
import { db, initDbPostgres } from "@/storage/db";
import { waitForBlockedBy } from "@/storage/dbcontract/waitForBlockedBy";
import { inTx, type Tx } from "@/storage/inTx";
import { getDbProviderFromEnv } from "@/storage/prisma";
import { mutateSessionDraft, readSessionDraft } from "./sessionDraftService";

describe.skipIf(getDbProviderFromEnv(process.env, "postgres") !== "postgres")("PostgreSQL session draft contention", () => {
    let app: FastifyInstance;

    beforeAll(async () => {
        if (!process.env.DATABASE_URL) throw new Error("Missing DATABASE_URL for DB contract test");
        initDbPostgres();
        await db.$connect();
        const testApp = createAuthenticatedTestApp();
        shareRoutes(testApp);
        app = testApp;
        await app.ready();
    });
    afterEach(() => { vi.unstubAllEnvs(); });
    afterAll(async () => {
        await app?.close();
        await db.$disconnect();
    });

    async function sharedSession() {
        const owner = await db.account.create({ data: { publicKey: randomUUID() } });
        const recipient = await db.account.create({ data: { publicKey: randomUUID() } });
        const session = await db.session.create({ data: { accountId: owner.id, tag: randomUUID(), metadata: "{}" } });
        const share = await db.sessionShare.create({ data: {
            sessionId: session.id, sharedByUserId: owner.id, sharedWithUserId: recipient.id, accessLevel: "edit",
        } });
        return { ownerId: owner.id, recipientId: recipient.id, sessionId: session.id, shareId: share.id };
    }

    function save(accountId: string, sessionId: string, text: string, expectedRevision: number | "absent") {
        return mutateSessionDraft({
            accountId,
            address: { kind: "session", sessionId },
            expectedRevision,
            content: { t: "encrypted", c: text },
        });
    }

    async function firstRevision(accountId: string, sessionId: string): Promise<number> {
        const saved = await save(accountId, sessionId, "first", "absent");
        if (saved.status !== "updated") throw new Error(`fixture: ${saved.status}`);
        return saved.record.revision;
    }

    /** Start `write` while another transaction holds the row, and commit that transaction once `write` waits for it. */
    async function whileHeld<T>(hold: (tx: Tx) => Promise<unknown>, write: () => Promise<T>, whenBlocked?: (tx: Tx) => Promise<void>): Promise<T> {
        let pending!: Promise<T>;
        await inTx(async (tx) => {
            await hold(tx);
            pending = write();
            pending.catch(() => {});
            await waitForBlockedBy(tx);
            await whenBlocked?.(tx);
        });
        return await pending;
    }

    const bump = (accountId: string) => (tx: Tx) =>
        tx.account.update({ where: { id: accountId }, data: { seq: { increment: 1 } } });

    it("saves a draft without a retry while the account cursor moves", async () => {
        vi.stubEnv("HAPPIER_DB_TX_MAX_RETRIES", "0");
        const { ownerId, sessionId } = await sharedSession();
        const revision = await firstRevision(ownerId, sessionId);
        await expect(whileHeld(bump(ownerId), () => save(ownerId, sessionId, "second", revision)))
            .resolves.toMatchObject({ status: "updated", record: { content: { c: "second" } } });
    });

    it("lets exactly one of many writers replace the same revision", async () => {
        const { ownerId, sessionId } = await sharedSession();
        const revision = await firstRevision(ownerId, sessionId);
        const results = await Promise.all(Array.from({ length: 8 }, (_, index) => save(ownerId, sessionId, `writer-${index}`, revision)));
        const winners = results.flatMap((result, index) => result.status === "updated" ? [index] : []);
        expect(winners).toHaveLength(1);
        expect(results.filter((result) => result.status === "conflict")).toHaveLength(7);
        await expect(readSessionDraft({ accountId: ownerId, address: { kind: "session", sessionId } }))
            .resolves.toMatchObject({ status: "present", record: { content: { c: `writer-${winners[0]}` } } });
    });

    it("rejects a draft from a recipient whose share is revoked while the save waits", async () => {
        const { recipientId, sessionId, shareId } = await sharedSession();
        const saved = await whileHeld(async (tx) => {
            await tx.sessionShare.delete({ where: { id: shareId } });
            await bump(recipientId)(tx);
        }, () => save(recipientId, sessionId, "late", "absent"));
        expect(saved).toEqual({ status: "sessionUnavailable" });
        expect(await db.userKVStore.count({ where: { accountId: recipientId } })).toBe(0);
    });

    it("revokes a share without holding the draft row while it waits for the recipient's Account", async () => {
        const { ownerId, recipientId, sessionId, shareId } = await sharedSession();
        await firstRevision(recipientId, sessionId);
        const revoked = await whileHeld(
            (tx) => tx.$queryRaw`SELECT "id" FROM "Account" WHERE "id" = ${recipientId} FOR NO KEY UPDATE`,
            async () => await app.inject({
                method: "DELETE",
                url: `/v1/sessions/${sessionId}/shares/${shareId}`,
                headers: { "x-test-user-id": ownerId },
            }),
            async (tx) => {
                await expect(tx.$queryRaw`SELECT "key" FROM "UserKVStore" WHERE "accountId" = ${recipientId} FOR UPDATE NOWAIT`)
                    .resolves.toHaveLength(1);
            },
        );
        expect(revoked.statusCode).toBe(200);
        expect(await db.userKVStore.count({ where: { accountId: recipientId, value: { not: null } } })).toBe(0);
    });
});
