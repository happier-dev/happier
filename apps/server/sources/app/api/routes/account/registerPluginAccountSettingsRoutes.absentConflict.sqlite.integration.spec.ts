import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { db } from "@/storage/db";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { withAuthenticatedTestApp } from "@/app/api/testkit/sqliteFastify";
import { registerPluginAccountSettingsRoutes } from "./registerPluginAccountSettingsRoutes";

describe("POST /v1/account/plugin-settings/:pluginId absent-row conflict", () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-plugin-settings-absent-conflict-",
            sqliteConnectionLimit: 1,
            env: {
                HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: "optional",
            },
        });
        await db.account.create({
            data: {
                id: "plain-settings-account",
                publicKey: "plain-settings-key",
                encryptionMode: "plain",
                seq: 1,
            },
        });
    }, 120_000);

    afterAll(async () => {
        await harness.close();
    });

    it("returns HTTP 200 conflict with revision 'absent' (not HTTP 500) when expectedRevision: 0 conflicts with an absent row", async () => {
        await withAuthenticatedTestApp(registerPluginAccountSettingsRoutes, async (app) => {
            const response = await app.inject({
                method: "POST",
                url: "/v1/account/plugin-settings/happier.agent.opencode",
                headers: { "x-test-user-id": "plain-settings-account" },
                payload: {
                    expectedRevision: 0,
                    content: { t: "plain", v: { v: 1, values: { opencodeServerBaseUrl: "http://127.0.0.1:4096" } } },
                },
            });

            expect(response.statusCode, response.body).toBe(200);
            expect(response.json()).toEqual({ status: "conflict", revision: "absent" });

            // Retrying with expectedRevision: 'absent' succeeds with revision 1.
            const created = await app.inject({
                method: "POST",
                url: "/v1/account/plugin-settings/happier.agent.opencode",
                headers: { "x-test-user-id": "plain-settings-account" },
                payload: {
                    expectedRevision: "absent",
                    content: { t: "plain", v: { v: 1, values: { opencodeServerBaseUrl: "http://127.0.0.1:4096" } } },
                },
            });

            expect(created.statusCode, created.body).toBe(200);
            expect(created.json()).toEqual({ status: "updated", revision: 1 });

            // Conflicting against an existing row continues returning the integer revision.
            const stale = await app.inject({
                method: "POST",
                url: "/v1/account/plugin-settings/happier.agent.opencode",
                headers: { "x-test-user-id": "plain-settings-account" },
                payload: {
                    expectedRevision: 0,
                    content: { t: "plain", v: { v: 1, values: { opencodeServerBaseUrl: "http://127.0.0.1:5000" } } },
                },
            });

            expect(stale.statusCode, stale.body).toBe(200);
            expect(stale.json()).toEqual({ status: "conflict", revision: 1 });
        });
    });
});
