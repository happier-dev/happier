import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, expect, it } from "vitest";

import { createAuthenticatedTestApp } from "@/app/api/testkit/sqliteFastify";
import { auth } from "@/app/auth/auth";
import { db } from "@/storage/db";
import { inTx } from "@/storage/inTx";
import { createDatabaseIntegrationHarness } from "@/testkit/databaseIntegrationHarness";
import { createDeferred } from "@/testkit/createDeferred";
import { makeOtherComputerSignIn } from "@/testkit/otherComputerSignIn.testkit";
import {
    ACCOUNT_SIGN_INS_LIST_HTTP_PATH_V1,
    ACCOUNT_SIGN_INS_REVOKE_HTTP_PATH_V1,
    AccountSignInsListOutputSchema,
} from "@happier-dev/protocol/auth/accountSignIns";

import { registerAccountSignInRoutes } from "./registerAccountSignInRoutes";

let harness: Awaited<ReturnType<typeof createDatabaseIntegrationHarness>>;

beforeAll(async () => {
    if (process.env.HAPPIER_DB_PROVIDER !== "postgres" || !process.env.HAPPIER_DB_CONTRACT_CONTAINER_ID) {
        throw new Error("Run with the disposable PostgreSQL DB-contract harness");
    }
    harness = await createDatabaseIntegrationHarness({ tempDirPrefix: "happier-other-computer-sign-in-", initAuth: true });
}, 120_000);

afterAll(async () => { await harness?.close(); });

it("lists one sign-in for two simultaneous first starts on another computer and ends both together", async () => {
    const app = createAuthenticatedTestApp({ authentication: "real" });
    registerAccountSignInRoutes(app);
    const { id: accountId } = await db.account.create({ data: { encryptionMode: "plain" } });
    const token = await auth.createToken(accountId, undefined, { signIn: "new", kind: "account", authority: "present_user" });
    const machineId = randomUUID();
    const locked = createDeferred<void>();
    const release = createDeferred<void>();
    const holder = inTx(async tx => {
        // Let requests read sign-ins while holding their inserts until both have reached the DB.
        await tx.$executeRawUnsafe('LOCK TABLE "AccountSignIn" IN SHARE MODE');
        locked.resolve();
        await release.promise;
    });
    const post = (caller: string, url: string, payload: object) => app.inject({
        method: "POST", url, headers: { authorization: `Bearer ${caller}` }, payload,
    });
    try {
        await Promise.race([locked.promise, holder]);
        const starts = Promise.allSettled([
            makeOtherComputerSignIn(app, token, machineId),
            makeOtherComputerSignIn(app, token, machineId),
        ]);
        try {
            await expect.poll(async () => {
                const [row] = await db.$queryRaw<Array<{ count: number }>>`
                    SELECT count(*)::int AS count FROM pg_stat_activity
                    WHERE datname = current_database() AND cardinality(pg_blocking_pids(pid)) > 0
                `;
                return row?.count;
            }).toBe(2);
        } finally {
            release.resolve();
            await holder;
            await starts;
        }
        const workTokens = (await starts).map(start => {
            if (start.status === "rejected") throw start.reason;
            return start.value;
        });
        const list = await post(token, ACCOUNT_SIGN_INS_LIST_HTTP_PATH_V1, {});
        expect(list.statusCode).toBe(200);
        const workSignIns = AccountSignInsListOutputSchema.parse(list.json()).signIns.filter(row => row.machineId === machineId);
        expect(workSignIns).toHaveLength(1);
        const revoked = await post(token, ACCOUNT_SIGN_INS_REVOKE_HTTP_PATH_V1, { signInId: workSignIns[0]!.id });
        expect(revoked.statusCode).toBe(200);
        expect(await Promise.all(workTokens.map(async workToken =>
            (await post(workToken, ACCOUNT_SIGN_INS_LIST_HTTP_PATH_V1, {})).statusCode))).toEqual([401, 401]);
    } finally {
        await app.close();
        await db.account.delete({ where: { id: accountId } });
    }
});
