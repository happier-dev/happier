import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import { db } from "@/storage/db";
import { createAuthenticatedTestApp } from "../../testkit/sqliteFastify";
import { registerAccountEncryptionRoutes } from "./registerAccountEncryptionRoutes";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";

describe("registerAccountEncryptionRoutes (keyless accounts) (integration)", () => {
    let harness: LightSqliteHarness;
    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-account-encryption-keyless-",
        });
    }, 120_000);

    afterEach(async () => {
        harness.resetEnv();
        await db.accountIdentity.deleteMany().catch(() => {});
        await db.account.deleteMany().catch(() => {});
    });

    afterAll(async () => {
        await harness.close();
    });

    it("rejects switching to e2ee when the account is keyless (publicKey is null)", async () => {
        harness.resetEnv({
            HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: "optional",
            HAPPIER_FEATURE_ENCRYPTION__ALLOW_ACCOUNT_OPTOUT: "1",
        });

        const account = await db.account.create({
            data: { publicKey: null, encryptionMode: "plain" },
            select: { id: true },
        });

        const app = createAuthenticatedTestApp();
        registerAccountEncryptionRoutes(app);
        await app.ready();

        const res = await app.inject({
            method: "PATCH",
            url: "/v1/account/encryption",
            headers: { "content-type": "application/json", "x-test-user-id": account.id },
            payload: { mode: "e2ee" },
        });

        expect(res.statusCode).toBe(400);
        expect(res.json()).toEqual({ error: "migration-required" });

        const stored = await db.account.findUnique({
            where: { id: account.id },
            select: { encryptionMode: true },
        });
        expect(stored?.encryptionMode).toBe("plain");

        await app.close();
    });

    it("asks for migration instead of reporting plain when an e2ee Account lost its signing material", async () => {
        const account = await db.account.create({
            data: { publicKey: null, encryptionMode: "e2ee" },
            select: { id: true },
        });

        const app = createAuthenticatedTestApp();
        registerAccountEncryptionRoutes(app);
        await app.ready();

        const res = await app.inject({
            method: "GET",
            url: "/v1/account/encryption",
            headers: { "x-test-user-id": account.id },
        });

        expect(res.statusCode).toBe(400);
        expect(res.json()).toEqual({ error: "migration-required" });

        await app.close();
    });
});
