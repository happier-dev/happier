import { hostedVoiceBridgeTestEnv } from "@/app/api/routes/voice/hostedVoiceBridge.testkit";
import fastifyRateLimit from "@fastify/rate-limit";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { db } from "@/storage/db";
import { resolveApiRateLimitPluginOptions } from "@/app/api/utils/apiRateLimitPolicy";
import { createAuthenticatedTestApp } from "@/app/api/testkit/sqliteFastify";
import { registerVoiceBridgeLeaseRoutes } from "./registerVoiceBridgeLeaseRoutes";
import { voiceRoutes } from "./voiceRoutes";
import { createAppCloseTracker } from "../../testkit/appLifecycle";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";

const { trackApp, closeTrackedApps } = createAppCloseTracker();

// The synthetic bearer token falls back to the fixed app.inject IP.
async function createTestApp() {
    const app = createAuthenticatedTestApp();
    await app.register(fastifyRateLimit, resolveApiRateLimitPluginOptions(process.env));
    voiceRoutes(app, () => true);
    await app.ready();
    return trackApp(app);
}

describe("voiceRoutes (mint rate limit, sqlite)", () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-voice-rl-",
            initAuth: true,
            initEncrypt: true,
            env: {
                HAPPIER_FEATURE_VOICE__ENABLED: "true",
                VOICE_MAX_CONCURRENT_SESSIONS: "100",
                VOICE_MAX_SESSION_SECONDS: "60",
                ...hostedVoiceBridgeTestEnv,
                VOICE_FREE_MINUTES_PER_MONTH: "120",
                HAPPIER_API_RATE_LIMITS_ENABLED: "true",
                // Tight per-user budget so the bucket exhausts within the test.
                HAPPIER_VOICE_TOKEN_RATE_LIMIT_MAX: "2",
                HAPPIER_VOICE_TOKEN_RATE_LIMIT_WINDOW: "1 minute",
            },
        });
    }, 120_000);

    afterAll(async () => {
        await harness.close();
    });
    afterEach(async () => {
        await closeTrackedApps();
        harness.resetEnv();
        vi.unstubAllGlobals();
        await db.voiceConversation.deleteMany().catch(() => {});
        await db.voiceSessionLease.deleteMany().catch(() => {});
        await db.account.deleteMany().catch(() => {});
    });


    async function mint(app: Awaited<ReturnType<typeof createTestApp>>, url: "/v1/voice/token" | "/v1/voice/lease/mint", userId: string) {
        return app.inject({
            method: "POST",
            url,
            headers: { "content-type": "application/json", authorization: "Bearer tkn", "x-test-user-id": userId },
            payload: {},
        });
    }

    function expectThrottled(res: { statusCode: number; json: () => unknown }) {
        expect(res.statusCode).toBe(429);
        expect(res.json()).toMatchObject({ statusCode: 429, message: expect.any(String) });
        expect(res.json()).not.toHaveProperty("reason");
    }

    it("returns the standard request-limit response without an active call", async () => {
        const user = await db.account.create({ data: { publicKey: "pk-voice-rl" }, select: { id: true } });
        const app = await createTestApp();

        for (let request = 0; request < 2; request++) {
            const admission = await mint(app, "/v1/voice/token", user.id);
            expect(admission.statusCode).toBe(200);
            const release = await app.inject({
                method: "POST",
                url: "/v1/voice/session/release",
                headers: { "x-test-user-id": user.id },
                payload: { leaseId: admission.json().leaseId },
            });
            expect(release.statusCode).toBe(200);
        }
        expect(await db.voiceSessionLease.count({ where: { accountId: user.id, expiresAt: { gt: new Date() } } })).toBe(0);
        expectThrottled(await mint(app, "/v1/voice/token", user.id));
    });

    it("leaves the retired mint alias unavailable", async () => {
        const user = await db.account.create({ data: { publicKey: "pk-voice-old-alias" }, select: { id: true } });
        const app = await createTestApp();
        expect((await mint(app, "/v1/voice/lease/mint", user.id)).statusCode).toBe(404);
    });

    it("keeps the active call refusal while mint requests still fit the budget", async () => {
        harness.resetEnv({ VOICE_MAX_CONCURRENT_SESSIONS: "1", HAPPIER_VOICE_TOKEN_RATE_LIMIT_MAX: "4" });
        const user = await db.account.create({ data: { publicKey: "pk-voice-occupied" }, select: { id: true } });
        const app = await createTestApp();
        const callbacks = trackApp(createAuthenticatedTestApp());
        registerVoiceBridgeLeaseRoutes(callbacks);

        const admission = await mint(app, "/v1/voice/token", user.id);
        expect(admission.statusCode).toBe(200);
        const claim = await callbacks.inject({
            method: "POST",
            url: `/internal/voice/leases/${admission.json().leaseId}/claim`,
            headers: { authorization: `Bearer ${hostedVoiceBridgeTestEnv.VOICE_BRIDGE_INTERNAL_SECRET}` },
            payload: { sessionId: "active-call" },
        });
        expect(claim.statusCode).toBe(200);
        const refusals = await Promise.all([
            mint(app, "/v1/voice/token", user.id),
            mint(app, "/v1/voice/token", user.id),
        ]);
        for (const response of refusals) {
            expect(response.statusCode).toBe(429);
            expect(response.json()).toEqual({ allowed: false, reason: "too_many_sessions" });
        }
    });

    it("does not turn retained successful issuances into a second mint limiter after an API process restart", async () => {
        const user = await db.account.create({ data: { publicKey: "pk-voice-rl-restart" }, select: { id: true } });
        const firstProcess = await createTestApp();

        expect((await mint(firstProcess, "/v1/voice/token", user.id)).statusCode).toBe(200);
        expect((await mint(firstProcess, "/v1/voice/token", user.id)).statusCode).toBe(200);
        expectThrottled(await mint(firstProcess, "/v1/voice/token", user.id));
        await firstProcess.close();

        // The configured limiter is the Fastify request limiter. Its in-memory
        // bucket has the same process lifetime as every other route limiter;
        // lease retention must not silently extend that policy.
        const restartedProcess = await createTestApp();
        expect((await mint(restartedProcess, "/v1/voice/token", user.id)).statusCode).toBe(200);
    });
});
