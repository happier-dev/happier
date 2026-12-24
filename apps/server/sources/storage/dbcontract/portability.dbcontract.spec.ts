import { beforeAll, afterAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { userRoutes } from "@/app/api/routes/user/userRoutes";
import { createRouteTestBuilder } from "@/app/api/testkit/routeTestBuilder";
import { db, initDbMysql, initDbPostgres, isPrismaErrorCode } from "@/storage/db";
import { reconcileSessionPendingQueueState } from "@/app/session/pending/reconcileSessionPendingQueueState";
import { inTx } from "@/storage/inTx";

function resolveContractProviderFromEnv(): "postgres" | "mysql" {
    const raw = (process.env.HAPPIER_DB_PROVIDER ?? process.env.HAPPY_DB_PROVIDER ?? "postgres")
        .toString()
        .trim()
        .toLowerCase();

    if (raw === "postgresql" || raw === "postgres") return "postgres";
    if (raw === "mysql") return "mysql";
    throw new Error(
        `Unsupported contract provider: ${raw}. Set HAPPIER_DB_PROVIDER=postgres|mysql (or HAPPY_DB_PROVIDER=postgres|mysql)`,
    );
}

function uniq(prefix: string): string {
    return `${prefix}-${randomUUID()}`;
}

describe("db portability contract", () => {
    const provider = resolveContractProviderFromEnv();
    let dbConnected = false;

    beforeAll(async () => {
        if (!process.env.DATABASE_URL) {
            throw new Error("Missing DATABASE_URL (required for db contract tests).");
        }
        if (provider === "mysql") {
            await initDbMysql();
        } else {
            initDbPostgres();
        }
        await db.$connect();
        dbConnected = true;
    });

    afterAll(async () => {
        if (!dbConnected) return;
        await db.$disconnect();
    });

    it("round-trips BigInt fields", async () => {
        const feedSeq = 9_007_199_254_740_993n;
        const account = await db.account.create({
            data: {
                publicKey: uniq("contract-bigint-pubkey"),
                feedSeq,
            },
            select: { id: true },
        });

        const reread = await db.account.findUniqueOrThrow({
            where: { id: account.id },
            select: { feedSeq: true },
        });

        expect(reread.feedSeq).toBe(feedSeq);
    });

    it("defaults and atomically increments private SessionMessage row revisions", async () => {
        const account = await db.account.create({
            data: { publicKey: uniq("contract-message-revision-pubkey") },
            select: { id: true },
        });
        const session = await db.session.create({
            data: {
                accountId: account.id,
                tag: uniq("contract-message-revision-session"),
                metadata: "{}",
            },
            select: { id: true },
        });
        const message = await db.sessionMessage.create({
            data: {
                sessionId: session.id,
                seq: 1,
                content: { t: "encrypted", c: "contract-message-revision" },
            },
            select: { id: true, rowRevision: true },
        });
        expect(message.rowRevision).toBe(0n);

        await expect(db.sessionMessage.update({
            where: { id: message.id },
            data: { rowRevision: { increment: 1 } },
            select: { rowRevision: true },
        })).resolves.toEqual({ rowRevision: 1n });
    });

    it("round-trips Json fields", async () => {
        const account = await db.account.create({
            data: { publicKey: uniq("contract-json-pubkey") },
            select: { id: true },
        });
        const session = await db.session.create({
            data: {
                accountId: account.id,
                tag: uniq("contract-session"),
                metadata: "{}",
            },
            select: { id: true },
        });

        const hint = { test: true, nested: { a: 1 }, provider };
        await db.accountChange.create({
            data: {
                accountId: account.id,
                kind: "contract",
                entityId: uniq("entity"),
                cursor: 1,
                hint,
                sessionId: session.id,
            },
            select: { accountId: true },
        });

        const reread = await db.accountChange.findFirstOrThrow({
            where: { accountId: account.id, kind: "contract" },
            select: { hint: true },
        });

        expect(reread.hint).toEqual(hint);
    });

    it("searches usernames by prefix regardless of case", async () => {
        const username = uniq("contract-search");
        const account = await db.account.create({
            data: {
                publicKey: uniq("contract-search-pubkey"),
                username,
                AccountIdentity: { create: { provider: "github", providerUserId: uniq("contract-search-github") } },
            },
            select: { id: true },
        });
        const search = createRouteTestBuilder({
            method: "GET",
            path: "/v1/user/search",
            registerRoutes: (app) => void userRoutes(app as any),
        });

        const { response } = await search.invoke({ userId: account.id, query: { query: username.toUpperCase() } });

        expect(response).toMatchObject({ users: [{ id: account.id }] });
    });

    it("enforces unique constraints via Prisma P2002", async () => {
        const publicKey = uniq("contract-unique-pubkey");
        await db.account.create({ data: { publicKey }, select: { id: true } });

        let err: unknown = null;
        try {
            await db.account.create({ data: { publicKey }, select: { id: true } });
        } catch (e) {
            err = e;
        }

        expect(isPrismaErrorCode(err, "P2002")).toBe(true);
    });

    it("sets AccountChange.sessionId to NULL when a Session is deleted (ON DELETE SET NULL)", async () => {
        const account = await db.account.create({
            data: { publicKey: uniq("contract-setnull-pubkey") },
            select: { id: true },
        });
        const session = await db.session.create({
            data: {
                accountId: account.id,
                tag: uniq("contract-setnull-session"),
                metadata: "{}",
            },
            select: { id: true },
        });

        await db.accountChange.create({
            data: {
                accountId: account.id,
                kind: "contract-setnull",
                entityId: uniq("entity"),
                cursor: 1,
                sessionId: session.id,
            },
            select: { accountId: true },
        });

        await db.session.delete({ where: { id: session.id }, select: { id: true } });

        const reread = await db.accountChange.findFirstOrThrow({
            where: { accountId: account.id, kind: "contract-setnull" },
            select: { sessionId: true },
        });

        expect(reread.sessionId).toBeNull();
    });

    it("preserves Queue V2 pending counts without hidden attempt rows", async () => {
        const account = await db.account.create({
            data: { publicKey: uniq("contract-queue-pubkey") },
            select: { id: true },
        });
        const session = await db.session.create({
            data: {
                accountId: account.id,
                tag: uniq("contract-queue-session"),
                metadata: "{}",
                pendingCount: 0,
            },
            select: { id: true, pendingCount: true, pendingBlockedCount: true, pendingVersion: true },
        });

        const queuedLocalIds = [uniq("contract-queue-first"), uniq("contract-queue-second")];
        await db.sessionPendingMessage.createMany({
            data: queuedLocalIds.map((localId, index) => ({
                sessionId: session.id,
                localId,
                content: { t: "encrypted", c: `ciphertext-${index}` },
                status: "queued",
                position: index + 1,
                authorAccountId: account.id,
                requestedAction: { v: 1, kind: "enqueue" },
            })),
        });

        await expect(reconcileSessionPendingQueueState({
            sessionId: session.id,
            pendingCount: session.pendingCount,
            pendingBlockedCount: session.pendingBlockedCount,
            pendingVersion: session.pendingVersion,
        })).resolves.toMatchObject({ pendingCount: 2, pendingBlockedCount: 0, didRepair: true });
        await expect(db.sessionMessage.count({
            where: { sessionId: session.id, localId: { in: queuedLocalIds } },
        })).resolves.toBe(0);
        await expect(db.sessionPendingMessage.findMany({
            where: { sessionId: session.id },
            select: { localId: true, status: true },
            orderBy: { position: "asc" },
        })).resolves.toEqual([
            { localId: queuedLocalIds[0], status: "queued" },
            { localId: queuedLocalIds[1], status: "queued" },
        ]);
        await expect(db.session.findUniqueOrThrow({
            where: { id: session.id },
            select: { pendingCount: true, pendingBlockedCount: true },
        })).resolves.toEqual({ pendingCount: 2, pendingBlockedCount: 0 });
    });

});
