import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { setTimeout as delay } from "node:timers/promises";
import { AccountErasureResponseV1Schema } from "@happier-dev/protocol/auth/accountErasure";

import { registerAccountErasureRoute } from "@/app/api/routes/auth/registerAccountErasureRoute";
import { withAuthenticatedTestApp } from "@/app/api/testkit/sqliteFastify";
import { auth } from "@/app/auth/auth";
import { acquireAccountAndSessionFencesInTx } from "@/app/encryption/accountSessionOwnerMetadataFence";
import { initEncrypt } from "@/modules/encrypt";
import { db, initDbPostgres } from "@/storage/db";

function deferred<T>() {
    let resolve!: (value: T) => void;
    let reject!: (reason: unknown) => void;
    const promise = new Promise<T>((settle, fail) => {
        resolve = settle;
        reject = fail;
    });
    return { promise, resolve, reject };
}

beforeAll(async () => {
    const url = process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL;
    if (!url || process.env.DATABASE_URL !== url) throw new Error("Run with a disposable PostgreSQL DB-contract database");
    vi.stubEnv("HANDY_MASTER_SECRET", "disposable-account-erasure-contention");
    vi.stubEnv("AUTH_REQUIRED_LOGIN_PROVIDERS", "");
    vi.stubEnv("HAPPIER_DB_TX_TIMEOUT_MS", "2500");
    initDbPostgres();
    await db.$connect();
    await initEncrypt();
    await auth.init();
});
afterAll(async () => {
    await db.$disconnect();
    vi.unstubAllEnvs();
});

it("erases a member while a Home administrator has an unrelated Session in flight", async () => {
    const administrator = await db.account.create({ data: { encryptionMode: "plain", homeRole: "owner" } });
    const target = await db.account.create({ data: { encryptionMode: "plain" } });
    const session = await db.session.create({ data: {
        accountId: administrator.id, tag: randomUUID(), metadata: "{}", encryptionMode: "plain",
    } });
    const token = await auth.createToken(target.id, undefined, { signIn: "new", kind: "account", authority: "present_user" });
    const ready = deferred<number>();
    const release = deferred<void>();
    const writer = db.$transaction(async tx => {
        await tx.$executeRaw`SET LOCAL application_name = 'erasure-witness.session-content'`;
        await acquireAccountAndSessionFencesInTx(tx, {
            accountIds: [administrator.id], sessionIds: [session.id], intent: "content",
        });
        await tx.session.update({ where: { id: session.id }, data: { metadataVersion: { increment: 1 } } });
        const [{ pid }] = await tx.$queryRaw<Array<{ pid: number }>>`SELECT pg_backend_pid() AS pid`;
        ready.resolve(pid);
        await release.promise;
    }, { timeout: 15_000 }).catch(error => { ready.reject(error); throw error; });
    try {
        const writerPid = await ready.promise;
        await withAuthenticatedTestApp(app => {
            app.decorate("disconnectAccountSockets", () => {});
            registerAccountErasureRoute(app);
        }, async app => {
            let finished = false;
            const baseUrl = await app.listen({ host: "127.0.0.1", port: 0 });
            const deletion = fetch(`${baseUrl}/v1/auth/account/delete`, {
                method: "POST",
                headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
                body: JSON.stringify({ confirmation: "DELETE", storeCancellationAcknowledged: true }),
            }).finally(() => { finished = true; });
            while (!finished) {
                const rows = await db.$queryRaw<unknown[]>`
                    SELECT waiter.application_name AS waiter, blocker.application_name AS blocker,
                           waiter.wait_event, left(waiter.query, 240) AS statement,
                           locks.locktype, locks.mode, locks.relation::regclass::text AS relation
                    FROM pg_stat_activity waiter
                    JOIN pg_stat_activity blocker ON blocker.pid = ANY(pg_blocking_pids(waiter.pid))
                    JOIN pg_locks locks ON locks.pid = waiter.pid AND NOT locks.granted
                    WHERE blocker.pid = ${writerPid}
                `;
                if (rows.length) {
                    console.info("ACCOUNT_ERASURE_WAITER", JSON.stringify(rows));
                    break;
                }
                await delay(50);
            }
            const result = await deletion;
            const body = await result.json();
            expect(result.status, JSON.stringify(body)).toBe(200);
            expect(AccountErasureResponseV1Schema.parse(body)).toEqual({ status: "deleted", unconfirmedExternalSteps: [] });
            expect(await db.account.findUnique({ where: { id: target.id } })).toBeNull();
            expect(await db.session.findUnique({ where: { id: session.id } })).not.toBeNull();
        }, { authentication: "real" });
    } finally {
        release.resolve();
        await writer;
        await db.session.delete({ where: { id: session.id } });
        await db.account.deleteMany({ where: { id: { in: [administrator.id, target.id] } } });
    }
});
