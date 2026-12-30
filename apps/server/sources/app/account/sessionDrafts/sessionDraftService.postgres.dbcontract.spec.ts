import { randomUUID } from "node:crypto";

import { SESSION_DRAFT_ROUTE_MUTATE } from "@happier-dev/protocol";
import type { FastifyInstance } from "fastify";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { createAuthenticatedTestApp } from "@/app/api/testkit/sqliteFastify";
import { mutateAccountScopedKvRowsInTx } from "@/app/kv/accountScopedKv";
import { db, initDbPostgres } from "@/storage/db";
import { inTx, type Tx } from "@/storage/inTx";
import { getDbProviderFromEnv } from "@/storage/prisma";
import { registerSessionDraftRoutes } from "./registerSessionDraftRoutes";
import { mutateSessionDraft, readSessionDraft, sessionDraftPhysicalKey } from "./sessionDraftService";

describe.skipIf(getDbProviderFromEnv(process.env, "postgres") !== "postgres")("PostgreSQL session draft contention", () => {
    let app: FastifyInstance;

    beforeAll(async () => {
        if (!process.env.DATABASE_URL) throw new Error("Missing DATABASE_URL for DB contract test");
        initDbPostgres();
        await db.$connect();
        const testApp = createAuthenticatedTestApp();
        registerSessionDraftRoutes(testApp);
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
            const [{ pid }] = await tx.$queryRaw<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
            pending = write();
            pending.catch(() => {});
            await expect.poll(async () => {
                const [blocked] = await db.$queryRaw<{ count: bigint }[]>`
                    SELECT COUNT(*) AS count FROM pg_stat_activity
                    WHERE datname = current_database() AND ${pid}::int = ANY(pg_blocking_pids(pid))
                `;
                return Number(blocked.count);
            }, { timeout: 10_000 }).toBeGreaterThan(0);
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
        const response = await whileHeld(bump(ownerId), async () => await app.inject({
            method: "POST",
            url: SESSION_DRAFT_ROUTE_MUTATE,
            headers: { "x-test-user-id": ownerId },
            payload: {
                address: { kind: "session", sessionId },
                expectedRevision: revision,
                content: { t: "encrypted", c: "second" },
            },
        }));
        expect(response.statusCode).toBe(200);
        expect(response.json()).toMatchObject({ status: "updated", record: { revision: revision + 1, content: { c: "second" } } });
    });

    it.each(["session", "newSession"] as const)("leaves Account publication available while a %s draft waits for a lifecycle writer", async (kind) => {
        vi.stubEnv("HAPPIER_DB_TX_MAX_RETRIES", "0");
        const { ownerId, sessionId } = await sharedSession();
        const address = kind === "session" ? { kind, sessionId } : { kind, draftId: randomUUID() };
        const key = sessionDraftPhysicalKey(address)!;
        const saved = await mutateSessionDraft({ accountId: ownerId, address, expectedRevision: "absent", content: { t: "encrypted", c: "first" } });
        if (saved.status !== "updated") throw new Error(`fixture: ${saved.status}`);

        const outcome = await whileHeld(async tx => {
            if (kind === "session") {
                await tx.$queryRaw`SELECT "id" FROM "Session" WHERE "id" = ${sessionId} FOR NO KEY UPDATE`;
            }
            await tx.$queryRaw`SELECT "key" FROM "UserKVStore" WHERE "accountId" = ${ownerId} AND "key" = ${key} FOR NO KEY UPDATE`;
        }, () => mutateSessionDraft({
            accountId: ownerId, address, expectedRevision: saved.record.revision, content: { t: "encrypted", c: "second" },
        }), async tx => {
            await tx.$queryRaw`SELECT "id" FROM "Account" WHERE "id" = ${ownerId} FOR NO KEY UPDATE NOWAIT`;
            await bump(ownerId)(tx);
        });
        expect(outcome).toMatchObject({ status: "updated", record: { content: { c: "second" } } });
    });

    it("rolls back a newly created draft when Account mode changes before publication", async () => {
        vi.stubEnv("HAPPIER_DB_TX_MAX_RETRIES", "0");
        const { ownerId } = await sharedSession();
        const address = { kind: "newSession" as const, draftId: randomUUID() };
        const outcome = await whileHeld(
            tx => tx.account.update({ where: { id: ownerId }, data: { encryptionMode: "plain" } }),
            () => mutateSessionDraft({
                accountId: ownerId, address, expectedRevision: "absent", content: { t: "encrypted", c: "stale-mode" },
            }),
        );
        expect(outcome).toEqual({ status: "invalidContentMode" });
        expect(await db.userKVStore.count({ where: { accountId: ownerId } })).toBe(0);
        expect(await db.accountChange.count({ where: { accountId: ownerId } })).toBe(0);
    });

    it.each(["session", "newSession"] as const)("lets exactly one writer replace the same %s draft revision", async (kind) => {
        const { ownerId, sessionId } = await sharedSession();
        const address = kind === "session" ? { kind, sessionId } : { kind, draftId: randomUUID() };
        const initial = await mutateSessionDraft({
            accountId: ownerId, address, expectedRevision: "absent", content: { t: "encrypted", c: "first" },
        });
        if (initial.status !== "updated") throw new Error(`fixture: ${initial.status}`);
        vi.stubEnv("HAPPIER_DB_TX_MAX_RETRIES", "0");
        const results = await Promise.all(Array.from({ length: 8 }, (_, index) => mutateSessionDraft({
            accountId: ownerId, address, expectedRevision: initial.record.revision, content: { t: "encrypted", c: `writer-${index}` },
        })));
        const winners = results.flatMap((result, index) => result.status === "updated" ? [index] : []);
        expect(winners).toHaveLength(1);
        expect(results.filter((result) => result.status === "conflict")).toHaveLength(7);
        await expect(readSessionDraft({ accountId: ownerId, address }))
            .resolves.toMatchObject({ status: "present", record: { content: { c: `writer-${winners[0]}` } } });
    });

    it("reports conflict when another writer creates a new-session draft before the insert settles", async () => {
        vi.stubEnv("HAPPIER_DB_TX_MAX_RETRIES", "0");
        const { ownerId } = await sharedSession();
        const address = { kind: "newSession" as const, draftId: randomUUID() };
        const outcome = await whileHeld(
            async tx => {
                await expect(mutateAccountScopedKvRowsInTx(tx, {
                    accountId: ownerId,
                    mutations: [{
                        key: sessionDraftPhysicalKey(address)!,
                        value: new TextEncoder().encode(JSON.stringify({ t: "encrypted", c: "first" })),
                        expectedVersion: -1,
                    }],
                })).resolves.toMatchObject({ status: "updated" });
                await bump(ownerId)(tx);
            },
            () => mutateSessionDraft({
                accountId: ownerId, address, expectedRevision: "absent", content: { t: "encrypted", c: "second" },
            }),
        );
        expect(outcome).toMatchObject({ status: "conflict", current: { revision: 0, content: { c: "first" } } });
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

});
