import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { withAuthenticatedTestApp } from "@/app/api/testkit/sqliteFastify";
import { db, getDbProviderFromEnv, initDbMysql, shutdownDbClient } from "@/storage/db";
import { registerSessionMessageRoutes } from "./registerSessionMessageRoutes";

describe.skipIf(getDbProviderFromEnv(process.env, "postgres") !== "mysql")("MySQL historical transcript import", () => {
    beforeAll(async () => {
        if (!process.env.DATABASE_URL) throw new Error("The disposable MySQL DB-contract DATABASE_URL is required");
        vi.stubEnv("HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY", "optional");
        await initDbMysql();
        await db.$connect();
    });

    afterAll(async () => {
        await shutdownDbClient();
        vi.unstubAllEnvs();
    });

    it.each([2, 3])("v%i rejects an oversized local ID atomically and replays one at the column width", async epoch => {
        const [mode] = await db.$queryRaw<Array<{ sqlMode: string }>>`SELECT @@SESSION.sql_mode AS sqlMode`;
        expect(mode?.sqlMode).toMatch(/\bSTRICT_(TRANS|ALL)_TABLES\b/);
        const account = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: "plain" } });
        const session = await db.session.create({ data: {
            accountId: account.id, tag: randomUUID(), metadata: "{}", encryptionMode: "plain", currentStorageState: "hosted",
        } });
        try {
            await withAuthenticatedTestApp(registerSessionMessageRoutes, async app => {
                const post = (localIds: string[]) => app.inject({
                    method: "POST",
                    url: `/v${epoch}/sessions/${session.id}/transcript/import`,
                    headers: { "x-test-user-id": account.id },
                    payload: { items: localIds.map(localId => ({
                        localId, content: { t: "plain", v: { role: "user", content: { type: "text", text: "Imported message" } } },
                    })) },
                });
                const validId = "a".repeat(191);
                const rejected = await post([validId, "z".repeat(192)]);
                expect(rejected.statusCode, rejected.body).toBe(400);
                expect(rejected.json()).toEqual({ error: "Invalid parameters", code: "invalid-item" });
                const where = { sessionId: session.id };
                expect(await db.sessionMessage.count({ where })).toBe(0);
                expect(await db.session.findUniqueOrThrow({ where: { id: session.id }, select: { seq: true } })).toEqual({ seq: 0 });

                for (const response of [await post([validId]), await post([validId])]) {
                    expect(response.statusCode, response.body).toBe(200);
                    expect(response.json()).toEqual({ imported: 1, cursor: 1 });
                }
                expect(await db.sessionMessage.findMany({ where, select: { localId: true, seq: true } }))
                    .toEqual([{ localId: validId, seq: 1 }]);
            });
        } finally {
            await db.sessionMessage.deleteMany({ where: { sessionId: session.id } });
            await db.session.delete({ where: { id: session.id } });
            await db.account.delete({ where: { id: account.id } });
        }
    });
});
