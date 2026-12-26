import { sessionDraftPhysicalKey } from "@/app/account/sessionDrafts/sessionDraftPhysicalKey";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { AccountErasureResponseV1Schema } from "@happier-dev/protocol/auth/accountErasure";

import { registerAccountErasureRoute } from "@/app/api/routes/auth/registerAccountErasureRoute";
import { withAuthenticatedTestApp } from "@/app/api/testkit/sqliteFastify";
import { auth } from "@/app/auth/auth";
import { initEncrypt } from "@/modules/encrypt";
import { db, initDbPostgres } from "@/storage/db";
import { portableQueryChunks } from "@/storage/portableQueryChunks";
import { observePrismaRequests } from "@/testkit/observeSqliteRequests";

beforeAll(async () => {
    const url = process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL;
    if (!url || process.env.DATABASE_URL !== url) throw new Error("Run with a disposable PostgreSQL DB-contract database");
    vi.stubEnv("HANDY_MASTER_SECRET", "disposable-account-erasure-scale");
    vi.stubEnv("AUTH_REQUIRED_LOGIN_PROVIDERS", "");
    initDbPostgres();
    await db.$connect();
    await initEncrypt();
    await auth.init();
});

afterAll(async () => {
    await db.$disconnect();
    vi.unstubAllEnvs();
});

it.each(["sessionId", "machineId", "artifactId"])("indexes the %s foreign key that a delete clears in every retained AccountChange", async column => {
    const [result] = await db.$queryRaw<Array<{ indexed: boolean }>>`
        SELECT EXISTS (
            SELECT 1
            FROM pg_index AS i
            JOIN pg_attribute AS a ON a.attrelid = i.indrelid AND a.attnum = i.indkey[0]
            WHERE i.indrelid = '"AccountChange"'::regclass
              AND a.attname = ${column}
              AND i.indisvalid
              AND i.indpred IS NULL
        ) AS indexed
    `;
    expect(result?.indexed).toBe(true);
});

it("retires and purges the 800-Session Usage cohort without a cursor fence or delete for each Session", async () => {
    await withAuthenticatedTestApp(app => {
        app.decorate("disconnectAccountSockets", () => {});
        registerAccountErasureRoute(app);
    }, async app => {
        const erase = async (sessionCount: number, nativeCount: number) => {
            const account = await db.account.create({ data: { encryptionMode: "plain" } });
            const sessionIds = Array.from({ length: sessionCount }, () => randomUUID());
            await db.session.createMany({ data: sessionIds.map(id => ({
                id, accountId: account.id, tag: id, metadata: "{}", encryptionMode: "plain",
            })) });
            await db.sessionMessage.createMany({ data: sessionIds.flatMap(sessionId => [1, 2].map(seq => ({
                sessionId, seq, content: { t: "plain", v: {} },
            }))) });
            // Unsent text outlives a lost Session access, but not its author's Account.
            await db.userKVStore.createMany({ data: sessionIds.map(sessionId => ({
                accountId: account.id, key: sessionDraftPhysicalKey({ kind: "session", sessionId })!, value: new Uint8Array([1]),
            })) });
            const observedAt = new Date();
            const observer = await db.account.create({ data: { encryptionMode: "plain" } });
            await db.accountChange.createMany({
                data: sessionIds.map((sessionId, index) => ({
                    accountId: observer.id, kind: "session", entityId: sessionId, cursor: index + 1, sessionId,
                })),
            });
            await db.usageEvent.createMany({
                data: [...sessionIds, ...Array.from({ length: nativeCount }, () => null)].map(sessionId => ({
                    accountId: account.id, sessionId, observedAt, agentId: "codex",
                    source: sessionId ? "runtime" : "native", scope: "turn_delta", totalTokens: 32_156,
                })),
            });
            const token = await auth.createToken(account.id, undefined, {
                signIn: "new", kind: "account", authority: "present_user",
            });
            let sessionDeletes = 0;
            let sessionCursorFences = 0;
            let retirementTransactionId: string | undefined;
            let retirementProjectionWrites = 0;
            const sparseRelationshipReads = { AccountSessionFollow: 0, SessionFollowEdge: 0 };
            const stop = observePrismaRequests(db, { before: request => {
                if (request.model === "Session" && (request.action === "deleteMany" || request.action === "deleteOne")) {
                    sessionDeletes++;
                }
                if (request.model === "Account" && request.action === "updateOne"
                    && request.args && typeof request.args === "object" && "data" in request.args) {
                    const { data } = request.args;
                    if (data && typeof data === "object" && "status" in data && data.status === "disabled") {
                        retirementTransactionId = request.transactionId;
                    }
                }
                const query: unknown = Array.isArray(request.args) ? request.args[0]
                    : request.args && typeof request.args === "object" && "query" in request.args
                        ? request.args.query : undefined;
                const rawSql = typeof query === "string" ? query : undefined;
                if (retirementTransactionId && request.transactionId === retirementTransactionId) {
                    if (request.action === "findMany" && (request.model === "AccountSessionFollow"
                        || request.model === "SessionFollowEdge")) {
                        sparseRelationshipReads[request.model]++;
                    }
                    if (rawSql?.includes('INSERT INTO "AccountChange"')) {
                        retirementProjectionWrites++;
                    }
                }
                if (rawSql?.includes('FROM "Session"') && rawSql.includes("FOR NO KEY UPDATE")) {
                    sessionCursorFences++;
                }
            } });
            try {
                const response = await app.inject({
                    method: "POST",
                    url: "/v1/auth/account/delete",
                    headers: { authorization: `Bearer ${token}` },
                    payload: { confirmation: "DELETE", storeCancellationAcknowledged: true },
                });
                return { accountId: account.id, observerId: observer.id, sessionIds, sessionDeletes, sessionCursorFences,
                    sparseRelationshipReads, retirementProjectionWrites, response };
            } finally {
                stop();
            }
        };
        const control = await erase(1, 0);
        const scale = await erase(800, 200);
        expect(control.response.statusCode).toBe(200);
        expect(AccountErasureResponseV1Schema.parse(control.response.json())).toEqual({ status: "deleted", unconfirmedExternalSteps: [] });
        expect(control.sessionCursorFences).toBeGreaterThan(0);
        // Sessions go in rounds of 100, over as many committed steps as the worker's speed needs.
        expect(scale.sessionDeletes).toBeLessThanOrEqual(800 / 100);
        expect(scale.sessionCursorFences).toBeLessThanOrEqual(control.sessionCursorFences * (800 / 100));
        // After the Account is disabled, relationship census work grows only
        // with portable SQL chunks. Admission and physical purge have their own shapes.
        for (const model of ["AccountSessionFollow", "SessionFollowEdge"] as const) {
            const relationChunks = portableQueryChunks({
                values: scale.sessionIds,
                bindingsPerValue: 2,
                fixedBindings: 4,
            }).length;
            expect(control.sparseRelationshipReads[model], model).toBeGreaterThan(0);
            expect(scale.sparseRelationshipReads[model], model)
                .toBeLessThanOrEqual(control.sparseRelationshipReads[model] * relationChunks);
        }
        expect(control.retirementProjectionWrites).toBeGreaterThan(0);
        expect(scale.retirementProjectionWrites).toBe(control.retirementProjectionWrites);
        expect(scale.response.statusCode).toBe(200);
        expect(AccountErasureResponseV1Schema.parse(scale.response.json())).toEqual({ status: "deleted", unconfirmedExternalSteps: [] });
        await expect(db.account.findUnique({ where: { id: scale.accountId } })).resolves.toBeNull();
        await expect(db.session.count({ where: { accountId: scale.accountId } })).resolves.toBe(0);
        await expect(db.sessionMessage.count({ where: { sessionId: { in: scale.sessionIds } } })).resolves.toBe(0);
        await expect(db.usageEvent.count({ where: { accountId: scale.accountId } })).resolves.toBe(0);
        await expect(db.userKVStore.count({ where: { accountId: scale.accountId } })).resolves.toBe(0);
        await expect(db.accountChange.count({ where: { accountId: scale.observerId, sessionId: null } })).resolves.toBe(800);
    }, { authentication: "real" });
});
