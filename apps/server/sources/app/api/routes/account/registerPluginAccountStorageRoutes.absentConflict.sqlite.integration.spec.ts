import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
    buildAccountStoredContentCompatibilityHttpHeadersV1,
    CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION,
} from "@happier-dev/protocol/clientCompatibility/accountStoredContentCompatibilityV1";
import { db } from "@/storage/db";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { withAuthenticatedTestApp } from "@/app/api/testkit/sqliteFastify";
import { registerPluginAccountStorageRoutes } from "./registerPluginAccountStorageRoutes";

describe("plugin Account storage revision conflict", () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-plugin-storage-conflict-",
            sqliteConnectionLimit: 1,
            env: { HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: "optional" },
        });
        await db.account.create({
            data: { id: "storage-account", publicKey: "storage-key", encryptionMode: "plain", seq: 1 },
        });
    }, 120_000);

    afterAll(async () => {
        await harness.close();
    });

    it("reports an absent revision conflict without creating the row", async () => {
        await withAuthenticatedTestApp(registerPluginAccountStorageRoutes, async app => {
            const url = "/v1/account/plugin-storage/example.storage";
            const headers = {
                "x-test-user-id": "storage-account",
                ...buildAccountStoredContentCompatibilityHttpHeadersV1(
                    CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION,
                ),
            };
            const content = { t: "plain", v: { v: 1, values: { sample: { version: 1, value: "kept" } } } };
            const write = (expectedRevision: number | "absent") => app.inject({
                method: "POST", url, headers, payload: { expectedRevision, content },
            });

            const conflict = await write(0);
            expect(conflict.statusCode).toBe(200);
            expect(conflict.json()).toEqual({ status: "conflict", revision: "absent" });

            const current = await app.inject({ method: "GET", url, headers });
            expect(current.statusCode).toBe(200);
            expect(current.json()).toEqual({ status: "absent" });

            const created = await write("absent");
            expect(created.statusCode).toBe(200);
            expect(created.json()).toEqual({ status: "updated", revision: 0 });
            const stale = await write(1);
            expect(stale.statusCode).toBe(200);
            expect(stale.json()).toEqual({ status: "conflict", revision: 0 });
        });
    });
});
