import { createHash } from "node:crypto";
import { createXWingDraft11Recipient } from "@happier-dev/protocol/crypto/xWingDraft11";
import * as privacyKit from "privacy-kit";
import tweetnacl from "tweetnacl";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { withAuthenticatedTestApp } from "@/app/api/testkit/sqliteFastify";
import { databaseQueryDurationHistogram } from "@/app/monitoring/metrics/databaseDriverMetrics";
import { db, initDbPostgres, shutdownDbClient } from "@/storage/db";

import { registerAccountAuthRoutes } from "./registerAccountAuthRoutes";

describe.skipIf(process.env.HAPPIER_DB_PROVIDER !== "postgres")("account QR request polling on PostgreSQL", () => {
    beforeAll(async () => {
        if (!process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL
            || process.env.DATABASE_URL !== process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL) {
            throw new Error("Use the disposable PostgreSQL DB-contract harness");
        }
        vi.stubEnv("METRICS_ENABLED", "true");
        initDbPostgres();
        await db.$connect();
    });

    afterAll(async () => {
        await shutdownDbClient();
        vi.unstubAllEnvs();
    });

    it("reads a live request once and recreates the same key after it expires", async () => {
        const key = (await createXWingDraft11Recipient(tweetnacl.randomBytes(32))).publicKey;
        const publicKey = createHash("sha256").update(key).digest("hex");
        const original = await db.accountAuthRequest.create({ data: { publicKey } });
        try {
            await withAuthenticatedTestApp(registerAccountAuthRoutes, async app => {
                const poll = () => app.inject({ method: "POST", url: "/v2/auth/account/request",
                    payload: { publicKey: privacyKit.encodeBase64(key) } });
                const statements = vi.spyOn(databaseQueryDurationHistogram, "observe");
                try {
                    const response = await poll();
                    expect(response.statusCode).toBe(200);
                    expect(response.json()).toEqual({ state: "requested" });
                    expect(statements).toHaveBeenCalledTimes(1);
                } finally {
                    statements.mockRestore();
                }
                await db.accountAuthRequest.update({ where: { id: original.id }, data: { createdAt: new Date(0) } });
                expect((await poll()).json()).toEqual({ state: "requested" });
                expect((await db.accountAuthRequest.findUniqueOrThrow({ where: { publicKey } })).id).not.toBe(original.id);
            });
        } finally {
            await db.accountAuthRequest.deleteMany({ where: { publicKey } });
        }
    });
});
