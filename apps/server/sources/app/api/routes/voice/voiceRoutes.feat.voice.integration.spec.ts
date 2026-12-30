import Fastify from "fastify";
import fastifyRateLimit from "@fastify/rate-limit";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { serializerCompiler, validatorCompiler, ZodTypeProvider } from "fastify-type-provider-zod";

import { db } from "@/storage/db";
import { resolveApiRateLimitPluginOptions } from "@/app/api/utils/apiRateLimitPolicy";
import { hostedRealtimeBridgeProviderId } from "@/voice/providers/hostedRealtimeBridge";
import { hostedVoiceBridgeTestEnv } from "./hostedVoiceBridge.testkit";
import { voiceRoutes } from "./voiceRoutes";
import { createAppCloseTracker } from "../../testkit/appLifecycle";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { deriveVoiceProviderConversationKey } from "./voiceProviderConversationIdentity";

const { trackApp, closeTrackedApps } = createAppCloseTracker();


function createTestApp() {
    const app = Fastify();
    app.register(fastifyRateLimit, resolveApiRateLimitPluginOptions(process.env));
    app.setValidatorCompiler(validatorCompiler);
    app.setSerializerCompiler(serializerCompiler);
    const typed = app.withTypeProvider<ZodTypeProvider>() as any;

    typed.decorate("authenticate", async (request: any, reply: any) => {
        const userId = request.headers["x-test-user-id"];
        if (typeof userId !== "string" || !userId) {
            return reply.code(401).send({ error: "Unauthorized" });
        }
        request.userId = userId;
    });

    return trackApp(typed);
}

async function mintVoiceLease(app: any, userId: string, sessionId: string): Promise<string> {
    return (await mintVoiceLeaseWithBindingNonce(app, userId, sessionId)).leaseId;
}

async function mintVoiceLeaseWithBindingNonce(
    app: any,
    userId: string,
    sessionId: string,
): Promise<{ leaseId: string; bindingNonce: string }> {
    const res = await app.inject({
        method: "POST",
        url: "/v1/voice/token",
        headers: { "content-type": "application/json", "x-test-user-id": userId },
        payload: { sessionId },
    });
    expect(res.statusCode).toBe(200);
    const json = res.json() as any;
    expect(typeof json.bindingNonce).toBe("string");
    return { leaseId: json.leaseId as string, bindingNonce: json.bindingNonce as string };
}

async function recordClosedLease(leaseId: string, providerConversationId: string, durationSeconds: number) {
    const endedAt = new Date();
    await db.voiceSessionLease.update({
        where: { id: leaseId },
        data: { providerConversationId, attestedDurationSeconds: durationSeconds,
            claimedAt: new Date(endedAt.getTime() - durationSeconds * 1000), endedAt },
    });
}

async function bindVoiceSession(app: any, userId: string, leaseId: string, providerConversationId: string) {
    return app.inject({
        method: "POST",
        url: "/v1/voice/session/start",
        headers: { "content-type": "application/json", "x-test-user-id": userId },
        payload: { leaseId, providerConversationId },
    });
}

async function completeVoiceSession(app: any, userId: string, leaseId: string, providerConversationId: string) {
    return app.inject({
        method: "POST",
        url: "/v1/voice/session/complete",
        headers: { "content-type": "application/json", "x-test-user-id": userId },
        payload: { leaseId, providerConversationId },
    });
}

describe("voiceRoutes (integration, sqlite)", () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-voice-routes-",
            initAuth: true,
            initEncrypt: true,
            env: {
                HAPPIER_FEATURE_VOICE__ENABLED: "true",
                VOICE_MAX_CONCURRENT_SESSIONS: "1",
                VOICE_MAX_SESSION_SECONDS: "60",
                VOICE_FREE_MINUTES_PER_MONTH: "120",
                ...hostedVoiceBridgeTestEnv,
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

    it("mints a voice token, persists a lease, and does not persist a VoiceConversation until completion", async () => {
        const user = await db.account.create({ data: { publicKey: "pk-voice-u1" }, select: { id: true } });

        const app = createTestApp();
        voiceRoutes(app as any, () => true);
        await app.ready();

        const res = await app.inject({
            method: "POST",
            url: "/v1/voice/token",
            headers: { "content-type": "application/json", "x-test-user-id": user.id },
            payload: { sessionId: "s1" },
        });
        expect(res.statusCode).toBe(200);
        const json = res.json() as any;
        expect(json.allowed).toBe(true);
        expect(typeof json.token).toBe("string");
        expect(typeof json.leaseId).toBe("string");

        expect(typeof json.bindingNonce).toBe("string");
        expect(json.bindingNonce.length).toBeGreaterThan(20);

        const lease = await db.voiceSessionLease.findUnique({
            where: { id: json.leaseId },
            select: { accountId: true, sessionId: true, providerBindingNonce: true },
        });
        expect(lease).toEqual({ accountId: user.id, sessionId: "s1", providerBindingNonce: json.bindingNonce });

        const conversations = await db.voiceConversation.count();
        expect(conversations).toBe(0);
    });

    it("mints a voice token without a sessionId", async () => {
        const user = await db.account.create({ data: { publicKey: "pk-voice-account-u1" }, select: { id: true } });

        const app = createTestApp();
        voiceRoutes(app as any, () => true);
        await app.ready();

        const res = await app.inject({
            method: "POST",
            url: "/v1/voice/token",
            headers: { "content-type": "application/json", "x-test-user-id": user.id },
            payload: {},
        });
        expect(res.statusCode).toBe(200);
        const json = res.json() as any;
        expect(json.allowed).toBe(true);
        expect(typeof json.token).toBe("string");
        expect(typeof json.leaseId).toBe("string");

        const lease = await db.voiceSessionLease.findUnique({
            where: { id: json.leaseId },
            select: { accountId: true, sessionId: true },
        });
        expect(lease).toEqual({ accountId: user.id, sessionId: null });
    });

    it("keeps one usable lease when two devices start at the same moment", async () => {
        const user = await db.account.create({ data: { publicKey: "pk-voice-u2" }, select: { id: true } });

        const app = createTestApp();
        voiceRoutes(app as any, () => true);
        await app.ready();

        const [r1, r2] = await Promise.all([
            app.inject({ method: "POST", url: "/v1/voice/token", headers: { "content-type": "application/json", "x-test-user-id": user.id }, payload: { sessionId: "s1" } }),
            app.inject({ method: "POST", url: "/v1/voice/token", headers: { "content-type": "application/json", "x-test-user-id": user.id }, payload: { sessionId: "s2" } }),
        ]);

        const codes = [r1.statusCode, r2.statusCode].sort();
        expect(codes).toEqual([200, 200]);

        // The later start wins; the earlier lease was never claimed.
        const usable = await db.voiceSessionLease.count({ where: { expiresAt: { gt: new Date() } } });
        expect(usable).toBe(1);
    });

    it("leaves at most VOICE_MAX_CONCURRENT_SESSIONS usable leases after a concurrent mint burst", async () => {
        const user = await db.account.create({ data: { publicKey: "pk-voice-toctou" }, select: { id: true } });
        const maxConcurrent = 3;
        const burst = 8;
        // Raise the per-user mint budget above the burst so this test isolates
        // the concurrency winners check (not the shared mint throttle).
        harness.resetEnv({ VOICE_MAX_CONCURRENT_SESSIONS: String(maxConcurrent), HAPPIER_VOICE_TOKEN_RATE_LIMIT_MAX: "100" });

        const app = createTestApp();
        voiceRoutes(app as any, () => true);
        await app.ready();

        const balance = await app.inject({ method: "GET", url: "/v1/voice/balance", headers: { "x-test-user-id": user.id } });
        expect(balance.statusCode).toBe(200);
        expect(balance.json()).toMatchObject({ maxConcurrentSessions: maxConcurrent });

        const results = await Promise.all(
            Array.from({ length: burst }, (_, i) =>
                app.inject({
                    method: "POST",
                    url: "/v1/voice/token",
                    headers: { "content-type": "application/json", "x-test-user-id": user.id },
                    payload: { sessionId: `s${i}` },
                }),
            ),
        );

        expect(results.every((r) => r.statusCode === 200)).toBe(true);
        // A later start replaces unclaimed leases, never adds one beyond the configured concurrency.
        const usable = await db.voiceSessionLease.count({ where: { accountId: user.id, expiresAt: { gt: new Date() } } });
        expect(usable).toBeGreaterThanOrEqual(1);
        expect(usable).toBeLessThanOrEqual(maxConcurrent);
    });

    it("does not over-grant the daily minute cap under a concurrent mint burst (FIND-019)", async () => {
        const user = await db.account.create({ data: { publicKey: "pk-voice-minute-race" }, select: { id: true } });
        const maxMinutesPerDay = 2;
        const maxSessionSeconds = 60;
        const burst = 8;
        // Isolate the daily minute cap from the concurrency and mint-throttle gates: raise both well
        // above the burst. With a 60s pending-lease charge and a 120s/day cap, at most 2 mints may be
        // granted. If the minute check ran outside the lock, all 8 would observe the same 0s budget
        // and over-grant.
        harness.resetEnv({
            VOICE_MAX_CONCURRENT_SESSIONS: String(burst),
            VOICE_MAX_SESSION_SECONDS: String(maxSessionSeconds),
            VOICE_MAX_MINUTES_PER_DAY: String(maxMinutesPerDay),
            HAPPIER_VOICE_TOKEN_RATE_LIMIT_MAX: "100",
        });

        const app = createTestApp();
        voiceRoutes(app as any, () => true);
        await app.ready();

        const results = await Promise.all(
            Array.from({ length: burst }, (_, i) =>
                app.inject({
                    method: "POST",
                    url: "/v1/voice/token",
                    headers: { "content-type": "application/json", "x-test-user-id": user.id },
                    payload: { sessionId: `m${i}` },
                }),
            ),
        );

        expect(results.every((r) => r.statusCode === 200)).toBe(true);
        // The leases a call can still claim together fit in the daily cap.
        const usable = await db.voiceSessionLease.findMany({
            where: { accountId: user.id, expiresAt: { gt: new Date() } }, select: { id: true, reservedSeconds: true },
        });
        expect(usable.length).toBeGreaterThanOrEqual(1);
        expect(usable.reduce((sum, lease) => sum + lease.reservedSeconds, 0)).toBeLessThanOrEqual(maxMinutesPerDay * 60);

        // Once calls hold those minutes, the daily cap refuses the next start.
        await db.voiceSessionLease.updateMany({
            where: { id: { in: usable.map((lease) => lease.id) } }, data: { claimedAt: new Date() },
        });
        const mintOnce = () => app.inject({
            method: "POST", url: "/v1/voice/token",
            headers: { "content-type": "application/json", "x-test-user-id": user.id }, payload: {},
        });
        for (let index = usable.length; index < maxMinutesPerDay; index++) {
            const { leaseId } = (await mintOnce()).json() as { leaseId: string };
            await db.voiceSessionLease.update({ where: { id: leaseId }, data: { claimedAt: new Date() } });
        }
        const denied = await mintOnce();
        expect(denied.statusCode).toBe(403);
        expect(denied.json()).toEqual({ allowed: false, reason: "voice_daily_cap_reached" });
    });

    it("completes a voice session and persists VoiceConversation linked to the lease", async () => {
        const user = await db.account.create({ data: { publicKey: "pk-voice-u3" }, select: { id: true } });
        const providerConversationId = "conv_123";


        const app = createTestApp();
        voiceRoutes(app as any, () => true);
        await app.ready();

        const tokenRes = await app.inject({
            method: "POST",
            url: "/v1/voice/token",
            headers: { "content-type": "application/json", "x-test-user-id": user.id },
            payload: { sessionId: "s1" },
        });
        expect(tokenRes.statusCode).toBe(200);
        const tokenJson = tokenRes.json() as any;
        const leaseId = tokenJson.leaseId as string;
        const startRes = await bindVoiceSession(app, user.id, leaseId, providerConversationId);
        expect(startRes.statusCode).toBe(200);
        expect(await db.voiceSessionLease.findUnique({
            where: { id: leaseId },
            select: { providerId: true, providerConversationId: true },
        })).toEqual({ providerId: hostedRealtimeBridgeProviderId, providerConversationId: null });

        await recordClosedLease(leaseId, providerConversationId, 12);
        const completeRes = await app.inject({
            method: "POST",
            url: "/v1/voice/session/complete",
            headers: { "content-type": "application/json", "x-test-user-id": user.id },
            payload: { leaseId, providerConversationId },
        });
        expect(completeRes.statusCode).toBe(200);
        expect(completeRes.json()).toMatchObject({ ok: true, durationSeconds: 12 });

        const row = await db.voiceConversation.findUnique({
            where: {
                providerId_providerConversationKey: {
                    providerId: hostedRealtimeBridgeProviderId,
                    providerConversationKey: deriveVoiceProviderConversationKey({
                        providerId: hostedRealtimeBridgeProviderId,
                        providerConversationId,
                    }),
                },
            },
            select: { accountId: true, leaseId: true, durationSeconds: true },
        });
        expect(row).toEqual({ accountId: user.id, leaseId, durationSeconds: 12 });

        const repeatedCompleteRes = await completeVoiceSession(app, user.id, leaseId, providerConversationId);
        expect(repeatedCompleteRes.statusCode).toBe(200);
        expect(repeatedCompleteRes.json()).toMatchObject({ ok: true, durationSeconds: 12 });
        expect(await db.voiceConversation.count()).toBe(1);

    });

    it("completes securely when the start binding request was lost and the bridge attests the lease", async () => {
        const user = await db.account.create({ data: { publicKey: "pk-voice-unbound-complete" }, select: { id: true } });
        const providerConversationId = "conv_unbound_complete";


        const app = createTestApp();
        voiceRoutes(app as any, () => true);
        await app.ready();

        const minted = await mintVoiceLeaseWithBindingNonce(app, user.id, "s-unbound");
        const leaseId = minted.leaseId;
        await recordClosedLease(minted.leaseId, providerConversationId, 7);
        const completeRes = await completeVoiceSession(app, user.id, leaseId, providerConversationId);

        expect(completeRes.statusCode).toBe(200);
        expect(completeRes.json()).toMatchObject({ ok: true, durationSeconds: 7 });
        expect(await db.voiceConversation.count()).toBe(1);
    });

    it("persists a bridge-attested completion after lease expiry when provider timing is inside the allowed window", async () => {
        const user = await db.account.create({ data: { publicKey: "pk-voice-expired-complete" }, select: { id: true } });
        const providerConversationId = "conv_expired_complete";


        const app = createTestApp();
        voiceRoutes(app as any, () => true);
        await app.ready();

        const minted = await mintVoiceLeaseWithBindingNonce(app, user.id, "s-expired-complete");
        await recordClosedLease(minted.leaseId, providerConversationId, 1);
        await db.voiceSessionLease.update({
            where: { id: minted.leaseId },
            data: { expiresAt: new Date(Date.now() - 1_000) },
        });

        const completed = await completeVoiceSession(app, user.id, minted.leaseId, providerConversationId);
        expect(completed.statusCode).toBe(200);
        expect(completed.json()).toMatchObject({ ok: true, durationSeconds: 1 });
        expect(await db.voiceConversation.count()).toBe(1);
    });

    it("upgrades a matching legacy completed conversation with its digest during idempotent completion", async () => {
        const user = await db.account.create({ data: { publicKey: "pk-voice-legacy-idempotent" }, select: { id: true } });
        const providerConversationId = "conv_legacy_idempotent";


        const app = createTestApp();
        voiceRoutes(app as any, () => true);
        await app.ready();

        const minted = await mintVoiceLeaseWithBindingNonce(app, user.id, "s-legacy-idempotent");
        const legacyConversation = await db.voiceConversation.create({
            data: {
                accountId: user.id,
                leaseId: minted.leaseId,
                providerId: hostedRealtimeBridgeProviderId,
                providerConversationId,
                providerConversationKey: null,
                durationSeconds: 6,
            },
            select: { id: true },
        });

        const completed = await completeVoiceSession(app, user.id, minted.leaseId, providerConversationId);
        expect(completed.statusCode).toBe(200);
        expect(await db.voiceConversation.findUnique({
            where: { id: legacyConversation.id },
            select: { providerConversationKey: true },
        })).toEqual({
            providerConversationKey: deriveVoiceProviderConversationKey({
                providerId: hostedRealtimeBridgeProviderId,
                providerConversationId,
            }),
        });
    });

    it("refuses to overwrite a different durable session binding", async () => {
        const user = await db.account.create({ data: { publicKey: "pk-voice-stale-advisory" }, select: { id: true } });
        const providerConversationId = "conv_authoritative";


        const app = createTestApp();
        voiceRoutes(app as any, () => true);
        await app.ready();

        const minted = await mintVoiceLeaseWithBindingNonce(app, user.id, "s-stale-advisory");
        await db.voiceSessionLease.update({
            where: { id: minted.leaseId },
            data: {
                providerId: hostedRealtimeBridgeProviderId,
                providerConversationId: "conv_stale_wrong",
            },
        });

        const completeRes = await completeVoiceSession(app, user.id, minted.leaseId, providerConversationId);
        expect(completeRes.statusCode).toBe(404);
        expect(await db.voiceSessionLease.findUnique({
            where: { id: minted.leaseId },
            select: { providerId: true, providerConversationId: true },
        })).toEqual({ providerId: hostedRealtimeBridgeProviderId, providerConversationId: "conv_stale_wrong" });
    });

    it("rolls back all lease changes when a verified conversation is already owned by another lease", async () => {
        const owner = await db.account.create({ data: { publicKey: "pk-voice-rollback-owner" }, select: { id: true } });
        const contender = await db.account.create({ data: { publicKey: "pk-voice-rollback-contender" }, select: { id: true } });
        const providerConversationId = "conv_rollback_conflict";

        harness.resetEnv({ VOICE_MAX_CONCURRENT_SESSIONS: "2", HAPPIER_VOICE_TOKEN_RATE_LIMIT_MAX: "100" });
        const app = createTestApp();
        voiceRoutes(app as any, () => true);
        await app.ready();

        const ownerMint = await mintVoiceLeaseWithBindingNonce(app, owner.id, "s-rollback-owner");
        const contenderMint = await mintVoiceLeaseWithBindingNonce(app, contender.id, "s-rollback-contender");
        await db.voiceSessionLease.update({
            where: { id: ownerMint.leaseId },
            data: { providerId: hostedRealtimeBridgeProviderId, providerConversationId },
        });
        await db.voiceConversation.create({
            data: {
                accountId: owner.id,
                leaseId: ownerMint.leaseId,
                providerId: hostedRealtimeBridgeProviderId,
                providerConversationId,
                durationSeconds: 4,
            },
        });


        await recordClosedLease(contenderMint.leaseId, providerConversationId, 9);
        const beforeLeases = await db.voiceSessionLease.findMany({
            orderBy: { id: "asc" },
            select: { id: true, providerId: true, providerConversationId: true },
        });
        const beforeConversations = await db.voiceConversation.findMany({
            orderBy: { id: "asc" },
            select: { id: true, accountId: true, leaseId: true, providerId: true, providerConversationId: true, durationSeconds: true },
        });

        const completeRes = await completeVoiceSession(app, contender.id, contenderMint.leaseId, providerConversationId);
        expect(completeRes.statusCode).toBe(404);
        expect(await db.voiceSessionLease.findMany({
            orderBy: { id: "asc" },
            select: { id: true, providerId: true, providerConversationId: true },
        })).toEqual(beforeLeases);
        expect(await db.voiceConversation.findMany({
            orderBy: { id: "asc" },
            select: { id: true, accountId: true, leaseId: true, providerId: true, providerConversationId: true, durationSeconds: true },
        })).toEqual(beforeConversations);
    });

    it("fails closed before mutation when a digest-key hit has a different exact identifier", async () => {
        const owner = await db.account.create({ data: { publicKey: "pk-voice-collision-owner" }, select: { id: true } });
        const contender = await db.account.create({ data: { publicKey: "pk-voice-collision-contender" }, select: { id: true } });
        const requestedConversationId = "conv_collision_requested";
        const collisionKey = deriveVoiceProviderConversationKey({
            providerId: hostedRealtimeBridgeProviderId,
            providerConversationId: requestedConversationId,
        });

        harness.resetEnv({ VOICE_MAX_CONCURRENT_SESSIONS: "2", HAPPIER_VOICE_TOKEN_RATE_LIMIT_MAX: "100" });
        const app = createTestApp();
        voiceRoutes(app as any, () => true);
        await app.ready();

        const ownerMint = await mintVoiceLeaseWithBindingNonce(app, owner.id, "s-collision-owner");
        const contenderMint = await mintVoiceLeaseWithBindingNonce(app, contender.id, "s-collision-contender");
        await db.voiceConversation.create({
            data: {
                accountId: owner.id,
                leaseId: ownerMint.leaseId,
                providerId: hostedRealtimeBridgeProviderId,
                providerConversationId: "conv_collision_stored_other_raw_value",
                providerConversationKey: collisionKey,
                durationSeconds: 1,
            },
        });


        await recordClosedLease(contenderMint.leaseId, requestedConversationId, 2);
        const before = await db.voiceSessionLease.findUnique({
            where: { id: contenderMint.leaseId },
            select: { providerId: true, providerConversationId: true, providerConversationKey: true },
        });
        const completed = await completeVoiceSession(app, contender.id, contenderMint.leaseId, requestedConversationId);
        expect(completed.statusCode).toBe(503);
        expect(await db.voiceSessionLease.findUnique({
            where: { id: contenderMint.leaseId },
            select: { providerId: true, providerConversationId: true, providerConversationKey: true },
        })).toEqual(before);
    });

    it("accepts exactly one concurrent owner and leaves the losing lease unpoisoned", async () => {
        const user = await db.account.create({ data: { publicKey: "pk-voice-concurrent-completion" }, select: { id: true } });
        const providerConversationId = "conv_concurrent_completion";

        harness.resetEnv({ VOICE_MAX_CONCURRENT_SESSIONS: "2", HAPPIER_VOICE_TOKEN_RATE_LIMIT_MAX: "100" });

        const app = createTestApp();
        voiceRoutes(app as any, () => true);
        await app.ready();

        const first = await mintVoiceLeaseWithBindingNonce(app, user.id, "s-concurrent-completion-1");
        const second = await mintVoiceLeaseWithBindingNonce(app, user.id, "s-concurrent-completion-2");
        // A real conversation has one stable nonce, regardless of request arrival order.
        await recordClosedLease(first.leaseId, providerConversationId, 3);

        const attempts = await Promise.all([
            completeVoiceSession(app, user.id, first.leaseId, providerConversationId),
            completeVoiceSession(app, user.id, second.leaseId, providerConversationId),
        ]);
        expect(attempts.map((attempt) => attempt.statusCode).sort()).toEqual([200, 404]);
        expect(await db.voiceConversation.count()).toBe(1);

        const winnerIndex = attempts.findIndex((attempt) => attempt.statusCode === 200);
        const loserLeaseId = winnerIndex === 0 ? second.leaseId : first.leaseId;
        expect(await db.voiceSessionLease.findUnique({
            where: { id: loserLeaseId },
            select: { providerId: true, providerConversationId: true, providerConversationKey: true },
        })).toEqual({ providerId: hostedRealtimeBridgeProviderId, providerConversationId: null, providerConversationKey: null });
    });

    it("rejects completion when the provider conversation is bound to another account's lease", async () => {
        const owner = await db.account.create({ data: { publicKey: "pk-voice-binding-owner" }, select: { id: true } });
        const other = await db.account.create({ data: { publicKey: "pk-voice-binding-other" }, select: { id: true } });
        const providerConversationId = "conv_cross_account_binding";


        const app = createTestApp();
        voiceRoutes(app as any, () => true);
        await app.ready();

        const ownerMint = await mintVoiceLeaseWithBindingNonce(app, owner.id, "s-owner");
        const ownerLeaseId = ownerMint.leaseId;
        await recordClosedLease(ownerMint.leaseId, providerConversationId, 9);
        const otherLeaseId = await mintVoiceLease(app, other.id, "s-other");
        const bindRes = await bindVoiceSession(app, owner.id, ownerLeaseId, providerConversationId);
        expect(bindRes.statusCode).toBe(200);

        const stolenCompleteRes = await completeVoiceSession(app, other.id, otherLeaseId, providerConversationId);
        expect(stolenCompleteRes.statusCode).toBe(404);
        expect(stolenCompleteRes.json()).toEqual({ ok: false, reason: "not_found" });

        const rightfulCompleteRes = await completeVoiceSession(app, owner.id, ownerLeaseId, providerConversationId);
        expect(rightfulCompleteRes.statusCode).toBe(200);
        expect(rightfulCompleteRes.json()).toMatchObject({ ok: true, durationSeconds: 9 });
    });

    it("rejects attacker-first provider conversation binding and lets the attested lease complete", async () => {
        const owner = await db.account.create({ data: { publicKey: "pk-voice-attacker-owner" }, select: { id: true } });
        const attacker = await db.account.create({ data: { publicKey: "pk-voice-attacker" }, select: { id: true } });
        const providerConversationId = "conv_attacker_first";


        const app = createTestApp();
        voiceRoutes(app as any, () => true);
        await app.ready();

        harness.resetEnv({ VOICE_MAX_CONCURRENT_SESSIONS: "2", HAPPIER_VOICE_TOKEN_RATE_LIMIT_MAX: "100" });
        const ownerMint = await mintVoiceLeaseWithBindingNonce(app, owner.id, "s-owner-attacker-first");
        const attackerMint = await mintVoiceLeaseWithBindingNonce(app, attacker.id, "s-attacker-first");
        await recordClosedLease(ownerMint.leaseId, providerConversationId, 11);

        const attackerStart = await bindVoiceSession(app, attacker.id, attackerMint.leaseId, providerConversationId);
        expect(attackerStart.statusCode).toBe(200);

        const attackerComplete = await completeVoiceSession(app, attacker.id, attackerMint.leaseId, providerConversationId);
        expect(attackerComplete.statusCode).toBe(404);

        const ownerComplete = await completeVoiceSession(app, owner.id, ownerMint.leaseId, providerConversationId);
        expect(ownerComplete.statusCode).toBe(200);
        expect(ownerComplete.json()).toMatchObject({ ok: true, durationSeconds: 11 });

        const row = await db.voiceConversation.findUnique({
            where: {
                providerId_providerConversationKey: {
                    providerId: hostedRealtimeBridgeProviderId,
                    providerConversationKey: deriveVoiceProviderConversationKey({
                        providerId: hostedRealtimeBridgeProviderId,
                        providerConversationId,
                    }),
                },
            },
            select: { accountId: true, leaseId: true },
        });
        expect(row).toEqual({ accountId: owner.id, leaseId: ownerMint.leaseId });
    });

    it("allows concurrent start associations and leaves ownership to bridge-attested completion", async () => {
        const user = await db.account.create({ data: { publicKey: "pk-voice-concurrent-binding" }, select: { id: true } });
        const providerConversationId = "conv_concurrent_binding";

        harness.resetEnv({ VOICE_MAX_CONCURRENT_SESSIONS: "2", HAPPIER_VOICE_TOKEN_RATE_LIMIT_MAX: "100" });
        const app = createTestApp();
        voiceRoutes(app as any, () => true);
        await app.ready();

        const firstLeaseId = await mintVoiceLease(app, user.id, "s-concurrent-1");
        const secondLeaseId = await mintVoiceLease(app, user.id, "s-concurrent-2");
        const results = await Promise.all([
            bindVoiceSession(app, user.id, firstLeaseId, providerConversationId),
            bindVoiceSession(app, user.id, secondLeaseId, providerConversationId),
        ]);

        expect(results.map((result) => result.statusCode).sort()).toEqual([200, 200]);
    });

    it("rejects blank, invalid-Unicode, or oversized opaque ids at the voice lifecycle boundary", async () => {
        const user = await db.account.create({ data: { publicKey: "pk-voice-lifecycle-validation" }, select: { id: true } });
        const fetchSpy = vi.fn();
        vi.stubGlobal("fetch", fetchSpy);
        const app = createTestApp();
        voiceRoutes(app as any, () => true);
        await app.ready();

        const blankStart = await bindVoiceSession(app, user.id, "lease_validation", "   ");
        expect(blankStart.statusCode).toBe(400);

        const oversizedProviderConversationId = "c".repeat(192);
        const oversizedStart = await bindVoiceSession(app, user.id, "lease_validation", oversizedProviderConversationId);
        expect(oversizedStart.statusCode).toBe(400);

        const invalidUnicodeStart = await bindVoiceSession(app, user.id, "lease_validation", "conv_\ud800");
        expect(invalidUnicodeStart.statusCode).toBe(400);

        const blankComplete = await completeVoiceSession(app, user.id, "lease_validation", "   ");
        expect(blankComplete.statusCode).toBe(400);

        const oversizedComplete = await completeVoiceSession(app, user.id, "lease_validation", oversizedProviderConversationId);
        expect(oversizedComplete.statusCode).toBe(400);

        expect(fetchSpy).not.toHaveBeenCalled();

        const oversizedSession = await app.inject({
            method: "POST",
            url: "/v1/voice/token",
            headers: { "content-type": "application/json", "x-test-user-id": user.id },
            payload: { sessionId: "🙂".repeat(513) },
        });
        expect(oversizedSession.statusCode).toBe(400);

        const blankSession = await app.inject({
            method: "POST",
            url: "/v1/voice/token",
            headers: { "content-type": "application/json", "x-test-user-id": user.id },
            payload: { sessionId: "   " },
        });
        expect(blankSession.statusCode).toBe(400);

        const invalidUnicodeSession = await app.inject({
            method: "POST",
            url: "/v1/voice/token",
            headers: { "content-type": "application/json", "x-test-user-id": user.id },
            payload: { sessionId: "session_\udfff" },
        });
        expect(invalidUnicodeSession.statusCode).toBe(400);
    });

    it("preserves max-length multibyte session and portable provider identifiers with a digest identity", async () => {
        const user = await db.account.create({ data: { publicKey: "pk-voice-max-opaque-identifiers" }, select: { id: true } });
        const sessionId = "🙂".repeat(512);
        const providerConversationId = "a".repeat(191);

        expect([...sessionId]).toHaveLength(512);
        expect([...providerConversationId]).toHaveLength(191);

        const app = createTestApp();
        voiceRoutes(app as any, () => true);
        await app.ready();

        const minted = await mintVoiceLeaseWithBindingNonce(app, user.id, sessionId);
        await recordClosedLease(minted.leaseId, providerConversationId, 8);
        expect(await db.voiceSessionLease.findUnique({
            where: { id: minted.leaseId },
            select: { sessionId: true },
        })).toEqual({ sessionId });

        const completed = await completeVoiceSession(app, user.id, minted.leaseId, providerConversationId);
        expect(completed.statusCode).toBe(200);
        expect(await db.voiceConversation.findUnique({
            where: { leaseId: minted.leaseId },
            select: { providerConversationId: true, providerConversationKey: true },
        })).toEqual({
            providerConversationId,
            providerConversationKey: deriveVoiceProviderConversationKey({
                providerId: hostedRealtimeBridgeProviderId,
                providerConversationId,
            }),
        });
    });

    it("retains a released reservation until provider-terminal usage is settled", async () => {
        const user = await db.account.create({ data: { publicKey: "pk-voice-terminal-reservation" }, select: { id: true } });
        const providerConversationId = "conv_terminal_reservation";
        const app = createTestApp();
        voiceRoutes(app, () => true);
        await app.ready();
        const minted = await mintVoiceLeaseWithBindingNonce(app, user.id, "s-terminal");
        const initialLease = await db.voiceSessionLease.findUniqueOrThrow({ where: { id: minted.leaseId } });

        await db.voiceSessionLease.update({
            where: { id: minted.leaseId },
            data: { providerConversationId, claimedAt: new Date(), attestedDurationSeconds: 0 },
        });
        {
            const complete = await completeVoiceSession(app, user.id, minted.leaseId, providerConversationId);
            expect(complete.statusCode).toBe(503);
            const release = await app.inject({
                method: "POST", url: "/v1/voice/session/release",
                headers: { "x-test-user-id": user.id }, payload: { leaseId: minted.leaseId },
            });
            expect(release.statusCode).toBe(503);
            expect(await db.voiceConversation.count({ where: { leaseId: minted.leaseId } })).toBe(0);
            expect((await db.voiceSessionLease.findUniqueOrThrow({ where: { id: minted.leaseId } })).expiresAt)
                .toEqual(initialLease.expiresAt);
        }
        const blockedMint = await app.inject({
            method: "POST", url: "/v1/voice/token", headers: { "x-test-user-id": user.id }, payload: { sessionId: "s-blocked" },
        });
        expect(blockedMint.statusCode).toBe(429);
        await recordClosedLease(minted.leaseId, providerConversationId, 5);
        const release = await app.inject({
            method: "POST", url: "/v1/voice/session/release",
            headers: { "x-test-user-id": user.id }, payload: { leaseId: minted.leaseId },
        });
        expect(release.statusCode).toBe(200);
        expect(await db.voiceConversation.findUnique({ where: { leaseId: minted.leaseId }, select: { durationSeconds: true } }))
            .toEqual({ durationSeconds: 5 });
        const completed = await completeVoiceSession(app, user.id, minted.leaseId, providerConversationId);
        expect(completed.json()).toMatchObject({ ok: true, durationSeconds: 5 });
        expect(await db.voiceConversation.count({ where: { leaseId: minted.leaseId } })).toBe(1);
        expect(await mintVoiceLease(app, user.id, "s-next")).toEqual(expect.any(String));
    });

    it("reclaims an unconnected lease only for its owner and never bills it", async () => {
        const user = await db.account.create({ data: { publicKey: "pk-voice-unidentified-release" }, select: { id: true } });
        const other = await db.account.create({ data: { publicKey: "pk-voice-other-release" }, select: { id: true } });
        vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ token: "token_without_id" }))));
        const app = createTestApp();
        voiceRoutes(app, () => true);
        await app.ready();
        const minted = await mintVoiceLeaseWithBindingNonce(app, user.id, "s-unidentified");
        const lease = await db.voiceSessionLease.findUniqueOrThrow({ where: { id: minted.leaseId } });
        const release = async (leaseId: string, userId: string) => {
            const response = await app.inject({
                method: "POST", url: "/v1/voice/session/release",
                headers: { "x-test-user-id": userId }, payload: { leaseId },
            });
            expect(response.statusCode).toBe(200);
            expect(response.json()).toEqual({ ok: true });
        };
        await release("unknown-lease", user.id);
        await release(minted.leaseId, other.id);
        expect((await db.voiceSessionLease.findUniqueOrThrow({ where: { id: minted.leaseId } })).expiresAt).toEqual(lease.expiresAt);

        await release(minted.leaseId, user.id);
        await release(minted.leaseId, user.id);
        expect(await db.voiceConversation.findUnique({ where: { leaseId: minted.leaseId } })).toBeNull();
        expect((await db.voiceSessionLease.findUniqueOrThrow({ where: { id: minted.leaseId } })).expiresAt.getTime())
            .toBeLessThan(lease.expiresAt.getTime());
        expect(await mintVoiceLease(app, user.id, "s-after-release")).not.toBe(minted.leaseId);
    });

    it("allows a new token immediately after completion when max concurrent sessions is 1", async () => {
        const user = await db.account.create({ data: { publicKey: "pk-voice-u4" }, select: { id: true } });
        const providerConversationId = "conv_456";


        const app = createTestApp();
        voiceRoutes(app as any, () => true);
        await app.ready();

        const firstTokenRes = await app.inject({
            method: "POST",
            url: "/v1/voice/token",
            headers: { "content-type": "application/json", "x-test-user-id": user.id },
            payload: { sessionId: "s1" },
        });
        expect(firstTokenRes.statusCode).toBe(200);
        const firstTokenJson = firstTokenRes.json() as any;
        const firstLeaseId = firstTokenJson.leaseId as string;
        await recordClosedLease(firstTokenJson.leaseId, providerConversationId, 5);
        const startRes = await bindVoiceSession(app, user.id, firstLeaseId, providerConversationId);
        expect(startRes.statusCode).toBe(200);

        const completeRes = await app.inject({
            method: "POST",
            url: "/v1/voice/session/complete",
            headers: { "content-type": "application/json", "x-test-user-id": user.id },
            payload: { leaseId: firstLeaseId, providerConversationId },
        });
        expect(completeRes.statusCode).toBe(200);
        expect(completeRes.json()).toMatchObject({ ok: true, durationSeconds: 5 });

        const secondTokenRes = await app.inject({
            method: "POST",
            url: "/v1/voice/token",
            headers: { "content-type": "application/json", "x-test-user-id": user.id },
            payload: { sessionId: "s2" },
        });
        expect(secondTokenRes.statusCode).toBe(200);
        expect((secondTokenRes.json() as any).allowed).toBe(true);
    });

    it("fails closed when completing a lease that is not owned by the caller", async () => {
        const u1 = await db.account.create({ data: { publicKey: "pk-voice-owner" }, select: { id: true } });
        const u2 = await db.account.create({ data: { publicKey: "pk-voice-not-owner" }, select: { id: true } });


        const app = createTestApp();
        voiceRoutes(app as any, () => true);
        await app.ready();

        const tokenRes = await app.inject({
            method: "POST",
            url: "/v1/voice/token",
            headers: { "content-type": "application/json", "x-test-user-id": u1.id },
            payload: { sessionId: "s1" },
        });
        expect(tokenRes.statusCode).toBe(200);
        const leaseId = (tokenRes.json() as any).leaseId as string;

        const completeRes = await app.inject({
            method: "POST",
            url: "/v1/voice/session/complete",
            headers: { "content-type": "application/json", "x-test-user-id": u2.id },
            payload: { leaseId, providerConversationId: "conv_wrong_user" },
        });
        expect(completeRes.statusCode).toBe(404);
        expect(completeRes.json()).toEqual({ ok: false, reason: "not_found" });

        expect(await db.voiceConversation.count()).toBe(0);
    });

    it("fails closed when the lease has no durable bridge claim", async () => {
        const user = await db.account.create({ data: { publicKey: "pk-voice-binding-u1" }, select: { id: true } });
        const providerConversationId = "conv_binding_mismatch";
        const app = createTestApp();
        voiceRoutes(app as any, () => true);
        await app.ready();

        const tokenRes = await app.inject({
            method: "POST",
            url: "/v1/voice/token",
            headers: { "content-type": "application/json", "x-test-user-id": user.id },
            payload: { sessionId: "s-bind" },
        });
        expect(tokenRes.statusCode).toBe(200);
        const tokenJson = tokenRes.json() as any;
        const leaseId = tokenJson.leaseId as string;
        const startRes = await bindVoiceSession(app, user.id, leaseId, providerConversationId);
        expect(startRes.statusCode).toBe(200);

        const completeRes = await app.inject({
            method: "POST",
            url: "/v1/voice/session/complete",
            headers: { "content-type": "application/json", "x-test-user-id": user.id },
            payload: { leaseId, providerConversationId },
        });
        expect(completeRes.statusCode).toBe(404);
        expect(completeRes.json()).toEqual({ ok: false, reason: "not_found" });

        expect(await db.voiceConversation.count()).toBe(0);
        expect(await db.voiceSessionLease.findUnique({
            where: { id: leaseId },
            select: { providerId: true, providerConversationId: true, providerConversationKey: true },
        })).toEqual({ providerId: hostedRealtimeBridgeProviderId, providerConversationId: null, providerConversationKey: null });
    });
});
