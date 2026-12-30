import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import {
    SUPPORTER_CREDITS_PATH_V1,
    SUPPORTER_PROFILE_PATH_V1,
    SUPPORTERS_WALL_URL,
} from "@happier-dev/protocol/plans/supporterV1";
import { expect, it } from "vitest";

import { withAuthenticatedTestApp } from "@/app/api/testkit/sqliteFastify";
import { auth } from "@/app/auth/auth";
import { db } from "@/storage/db";
import { createLightSqliteHarness } from "@/testkit/lightSqliteHarness";

import { registerSupporterRoutes } from "./registerSupporterRoutes";

it("settles Supporter requests when Cloud stops responding", async () => {
    const harness = await createLightSqliteHarness({
        tempDirPrefix: "happier-supporter-timeout-",
        initAuth: true,
    });
    try {
        harness.resetEnv({ HAPPIER_FEATURE_SUPPORTER__ENABLED: "true" });
        const { id } = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: "plain" } });
        await db.supporterRecord.create({ data: { accountId: id, code: randomUUID().replaceAll("-", "") } });
        const token = await auth.createToken(id, undefined, { signIn: { none: "readiness" }, kind: "account", authority: "present_user" });
        const headers = { authorization: `Bearer ${token}` };

        const requested: string[] = [];
        let stalled = false;
        const fetchImpl: typeof fetch = async (input, init) => {
            const url = String(input);
            requested.push(`${init?.method ?? "GET"} ${new URL(url).pathname}`);
            // A test-only delayed answer keeps RED bounded if the Home never aborts.
            if (stalled) await delay(12_000, undefined, { signal: init?.signal ?? undefined });
            if (url === SUPPORTERS_WALL_URL) {
                return Response.json({ schemaVersion: 1, generatedAt: 0, total: 0, entries: [] });
            }
            if (url.endsWith("/v1/supporter/lookup")) {
                return Response.json({
                    number: null, kind: null, grantedAt: null, recurringActive: false, revokedAt: null, publicName: "Supporter",
                });
            }
            if (url.endsWith("/v1/supporter/profile")) return Response.json({ ok: true });
            throw new Error(`Unexpected Supporter URL: ${url}`);
        };

        await withAuthenticatedTestApp(
            (app) => registerSupporterRoutes(app, { billingConfigured: false, fetchImpl }),
            async (app) => {
                const requestAll = () => Promise.all([
                    app.inject({ method: "GET", url: SUPPORTER_CREDITS_PATH_V1, headers }),
                    app.inject({ method: "GET", url: SUPPORTER_PROFILE_PATH_V1, headers }),
                    app.inject({ method: "PATCH", url: SUPPORTER_PROFILE_PATH_V1, headers, payload: { publicName: "Supporter" } }),
                ]);
                expect((await requestAll()).map((response) => response.statusCode)).toEqual([200, 200, 200]);

                stalled = true;
                requested.length = 0;
                const responses = await requestAll();
                expect(responses.map((response) => [response.statusCode, response.json().error])).toEqual([
                    [502, "supporter_credits_unavailable"],
                    [502, "supporter_profile_unavailable"],
                    [502, "outcome_unknown"],
                ]);
                expect(requested.sort()).toEqual(["GET /supporters.json", "PATCH /v1/supporter/profile", "POST /v1/supporter/lookup"]);
            },
            { authentication: "real" },
        );
    } finally {
        await harness.close();
    }
}, 30_000);
