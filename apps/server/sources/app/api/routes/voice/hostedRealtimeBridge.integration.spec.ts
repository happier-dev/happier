import fastifyRateLimit from "@fastify/rate-limit";
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { on, once } from "node:events";
import { createConnection, type AddressInfo } from "node:net";
import jwt from "jsonwebtoken";
import { expect, it, vi } from "vitest";
import { z } from "zod/mini";
import { hostedVoiceBalanceSchema, hostedVoiceProviderUsageSchema, voiceHeartbeatGraceMs } from "@happier-dev/protocol/voice/hostedVoice";
import { createVoiceRealtimeBridge, voiceHeartbeatIntervalMs } from "../../../../../../../packages/voice-realtime-bridge/src/index";
import { createVoiceLeaseHttpCallbacks, createVoiceRealtimeBridgeFromEnv } from "../../../../../../../packages/voice-realtime-bridge/src/serve";
import { registerAccountPlanRoute } from "@/app/plans/registerAccountPlanRoute";
import { createAuthenticatedTestApp } from "@/app/api/testkit/sqliteFastify";
import { createPolarClient } from "@/app/billing/polarClient";
import { reconcileBillingForRef } from "@/app/billing/reconcileBilling";
import { billingRoutes } from "@/app/billing/registerBillingRoutes";
import { anonymizeAccountDailyCostsInTx, materializeDailyAccountCosts, measuredVoice, seedOperatorCostRateV1 } from "@/app/economics/operatorCosts";
import { readOperatorEconomicsPeriod } from "@/app/economics/operatorEconomicsRead";
import { applyUsageGrantInTx } from "@/app/plans/usageGrants";
import { resolveVoiceQuotaWindow } from "@/app/voice/voiceQuotaWindow";
import { sweepHostedVoiceLeasesWithNextDeadline } from "@/app/voice/hostedVoiceLeaseSweeper";
import { readVoicePackBalanceInTx, reconcileVoicePackOrdersInTx } from "@/app/voice/voicePackLedger";
import { db } from "@/storage/db";
import { inTx } from "@/storage/inTx";
import { createDatabaseIntegrationHarness } from "@/testkit/databaseIntegrationHarness";
import { registerVoiceBridgeLeaseRoutes } from "./registerVoiceBridgeLeaseRoutes";
import { registerVoiceMintRoute } from "./registerVoiceMintRoute";
import { voiceRoutes } from "./voiceRoutes";

const paidVoicePlan = {
    id: "plus", name: "Plus",
    limits: { sessionRetentionDays: 365, subagentRetentionDays: null, toolOutputRetentionDays: null,
        pinnedSessions: null, artifactStorageBytes: null, voiceMinutesPerMonth: 2 },
    prices: [{ interval: "month", amountMinor: 2400, currency: "usd" }],
};

it("admits a Voice session against a monthly grant on Cloud Free", async () => {
    const harness = await createDatabaseIntegrationHarness({ tempDirPrefix: "voice-grant-admission-", env: {
        HAPPIER_PLANS__CONFIG: "cloud",
        HAPPIER_FEATURE_VOICE__ENABLED: "true",
        VOICE_BRIDGE_WS_URL: "ws://localhost/v1/realtime",
        VOICE_BRIDGE_SIGNING_SECRET: "test-signing",
        VOICE_BRIDGE_INTERNAL_SECRET: "test-internal",
        VOICE_GLOBAL_PROVIDER_USD_PER_DAY_MAX: "10",
        VOICE_PROVIDER_USD_PER_MINUTE: "0.1",
        VOICE_MAX_SESSION_SECONDS: "120",
    } });
    const app = createAuthenticatedTestApp();
    app.register(fastifyRateLimit, { global: false });
    voiceRoutes(app, () => true);
    try {
        const account = await db.account.create({ data: {
            encryptionMode: "plain",
        } });
        const headers = { "x-test-user-id": account.id };
        const mint = () => app.inject({ method: "POST", url: "/v1/voice/token", headers, payload: {} });
        const emptyBalance = await app.inject({ method: "GET", url: "/v1/voice/balance", headers });
        expect(emptyBalance.json()).toMatchObject({ status: "no_minutes_on_plan", remainingSeconds: 0, planId: null });
        const refusal = await mint();
        expect(refusal.statusCode).toBe(403);
        expect(refusal.json()).toEqual({ allowed: false, reason: "voice_no_allowance" });
        await inTx(tx => applyUsageGrantInTx(tx, {
            ownerKind: "account", ownerId: account.id, meter: "voice_seconds", amount: 240, now: new Date(),
        }));
        const balance = await app.inject({ method: "GET", url: "/v1/voice/balance", headers });
        expect(balance.json()).toMatchObject({ remainingSeconds: 240, monthlyIncludedSeconds: 240 });
        const admitted = await mint();
        expect(admitted.statusCode, admitted.body).toBe(200);
        expect(admitted.json()).toMatchObject({ reservedSeconds: 120, deadlineCause: "voice_session_cap_reached" });
        expect(jwt.verify(admitted.json().token, "test-signing", { algorithms: ["HS256"] }))
            .toMatchObject({ deadlineCause: "voice_session_cap_reached" });
        await db.voiceSessionLease.update({ where: { id: admitted.json().leaseId }, data: { claimedAt: new Date() } });
        const concurrent = await mint();
        expect(concurrent.statusCode).toBe(429);
        expect(concurrent.json()).toEqual({ allowed: false, reason: "too_many_sessions" });
    } finally {
        await app.close();
        await harness.close();
    }
});

it("meters a Cloud Plus Voice session through the included balance hard stop", async () => {
    const harness = await createDatabaseIntegrationHarness({ tempDirPrefix: "voice-cloud-plus-", env: {
        HAPPIER_PLANS__CONFIG: "cloud",
        HAPPIER_FEATURE_VOICE__ENABLED: "true",
        VOICE_BRIDGE_WS_URL: "ws://localhost/v1/realtime",
        VOICE_BRIDGE_SIGNING_SECRET: "test-signing",
        VOICE_BRIDGE_INTERNAL_SECRET: "test-internal",
        VOICE_GLOBAL_PROVIDER_USD_PER_DAY_MAX: "10",
        VOICE_PROVIDER_USD_PER_MINUTE: "0.1",
        VOICE_MAX_SESSION_SECONDS: "60",
        VOICE_MAX_MINUTES_PER_DAY: "0",
    } });
    const app = createAuthenticatedTestApp();
    app.register(fastifyRateLimit, { global: false });
    registerAccountPlanRoute(app);
    voiceRoutes(app, () => true);
    const internalApp = createAuthenticatedTestApp();
    registerVoiceBridgeLeaseRoutes(internalApp);
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-12T12:00:00Z"));
    try {
        const account = await db.account.create({ data: { encryptionMode: "plain", plan: "plus", planSource: "manual" } });
        const headers = { "x-test-user-id": account.id };
        const plan = async () => {
            const response = await app.inject({ method: "GET", url: "/v1/account/plan?includeQuota=1", headers });
            expect(response.statusCode).toBe(200);
            return response.json();
        };
        expect(await plan()).toMatchObject({ plan: { id: "plus" }, limits: { voiceMinutesPerMonth: 20, voiceConcurrentSessions: 1 },
            quota: { meters: expect.arrayContaining([{ metric: "voice_seconds", ownerKind: "account", used: 0, baseLimit: 1200, granted: 0, limit: 1200, remaining: 1200 }]) } });
        const mint = () => app.inject({ method: "POST", url: "/v1/voice/token", headers, payload: {} });
        const settle = async (lease: { leaseId: string }, durationSeconds: number, whileActive?: () => Promise<void>) => {
            const { leaseId } = lease;
            const sessionId = randomUUID();
            const callback = (action: string, payload: object) => internalApp.inject({
                method: "POST", url: `/internal/voice/leases/${leaseId}/${action}`,
                headers: { authorization: "Bearer test-internal" }, payload: { sessionId, ...payload },
            });
            const startedAtMs = Date.now();
            expect((await callback("claim", {})).statusCode).toBe(200);
            await whileActive?.();
            const endedAtMs = startedAtMs + durationSeconds * 1000;
            vi.setSystemTime(endedAtMs);
            expect((await callback("close", { startedAtMs, endedAtMs, durationSeconds })).statusCode).toBe(200);
            const completed = await app.inject({ method: "POST", url: "/v1/voice/session/complete", headers,
                payload: { leaseId, providerConversationId: sessionId } });
            expect(completed.json()).toMatchObject({ ok: true, durationSeconds });
        };
        process.env.VOICE_MAX_SESSION_SECONDS = "1200";
        const tied = await mint();
        expect(tied.statusCode, tied.body).toBe(200);
        expect(tied.json()).toMatchObject({ reservedSeconds: 1200 });
        const tiedClaim = jwt.verify(tied.json().token, "test-signing", { algorithms: ["HS256"] });
        expect(tiedClaim).toMatchObject({ deadlineCause: "voice_balance_depleted" });
        expect(tied.json()).toMatchObject({ deadlineCause: "voice_balance_depleted" });
        await settle(tied.json(), 1200);
        expect((await mint()).json()).toEqual({ allowed: false, reason: "voice_balance_depleted" });
        expect(await plan()).toMatchObject({ quota: { meters: expect.arrayContaining([
            { metric: "voice_seconds", ownerKind: "account", used: 1200, baseLimit: 1200, granted: 0, limit: 1200, remaining: 0 },
        ]) } });

        vi.setSystemTime(new Date("2027-01-12T12:00:00Z"));
        process.env.VOICE_MAX_SESSION_SECONDS = "60";
        const short = await mint();
        expect(short.statusCode).toBe(200);
        expect(short.json()).toMatchObject({ reservedSeconds: 60, deadlineCause: "voice_session_cap_reached" });
        await settle(short.json(), 60);

        process.env.VOICE_MAX_SESSION_SECONDS = "1800";
        const remainder = await mint();
        expect(remainder.statusCode).toBe(200);
        expect(remainder.json()).toMatchObject({ reservedSeconds: 1140, deadlineCause: "voice_balance_depleted" });
        await settle(remainder.json(), 30, async () => {
            const balance = await app.inject({ method: "GET", url: "/v1/voice/balance", headers });
            expect(balance.json()).toMatchObject({ remainingSeconds: 0 });
            const occupied = await mint();
            expect(occupied.json()).toEqual({ allowed: false, reason: "too_many_sessions" });
            expect(occupied.statusCode).toBe(429);
            expect(await db.voiceSessionLease.count({ where: { accountId: account.id, endedAt: null } })).toBe(1);
        });
        const releasedCredit = await mint();
        expect(releasedCredit.statusCode).toBe(200);
        expect(releasedCredit.json()).toMatchObject({ reservedSeconds: 1110, deadlineCause: "voice_balance_depleted" });
        await settle(releasedCredit.json(), 1110);
        const depleted = await mint();
        expect(depleted.statusCode).toBe(403);
        expect(depleted.json()).toEqual({ allowed: false, reason: "voice_balance_depleted" });
        expect(await plan()).toMatchObject({ quota: { meters: expect.arrayContaining([
            { metric: "voice_seconds", ownerKind: "account", used: 1200, baseLimit: 1200, granted: 0, limit: 1200, remaining: 0 },
        ]) } });
    } finally {
        vi.useRealTimers();
        await internalApp.close();
        await app.close();
        await harness.close();
    }
});

it("lets a person start again after the answer to their first start was lost", async () => {
    const harness = await createDatabaseIntegrationHarness({ tempDirPrefix: "voice-lost-start-", env: {
        HAPPIER_FEATURE_VOICE__ENABLED: "true",
        VOICE_FREE_MINUTES_PER_MONTH: "4",
        VOICE_MAX_CONCURRENT_SESSIONS: "1",
        VOICE_MAX_SESSION_SECONDS: "60",
        VOICE_MAX_MINUTES_PER_DAY: "0",
        VOICE_BRIDGE_WS_URL: "ws://localhost/v1/realtime",
        VOICE_BRIDGE_SIGNING_SECRET: "test-signing",
        VOICE_BRIDGE_INTERNAL_SECRET: "test-internal",
    } });
    const app = createAuthenticatedTestApp();
    app.register(fastifyRateLimit, { global: false });
    voiceRoutes(app, () => true);
    const internalApp = createAuthenticatedTestApp();
    registerVoiceBridgeLeaseRoutes(internalApp);
    try {
        const [person, other] = await Promise.all([0, 1].map(() => db.account.create({ data: { encryptionMode: "plain" } })));
        const mint = (account: { id: string }) => app.inject({ method: "POST", url: "/v1/voice/token",
            headers: { "x-test-user-id": account.id }, payload: {} });
        const claim = (leaseId: string) => internalApp.inject({
            method: "POST", url: `/internal/voice/leases/${leaseId}/claim`,
            headers: { authorization: "Bearer test-internal" }, payload: { sessionId: randomUUID() },
        });
        const others = (await mint(other)).json();
        const lost = (await mint(person)).json();
        expect(lost).toMatchObject({ allowed: true });

        const again = await mint(person);
        expect(again.statusCode, again.body).toBe(200);
        expect((await claim(lost.leaseId)).statusCode).not.toBe(200);

        // One minute a day: the unused lease alone holds all of it.
        harness.resetEnv({ VOICE_MAX_MINUTES_PER_DAY: "1" });
        const withinDay = await mint(person);
        expect(withinDay.statusCode, withinDay.body).toBe(200);
        expect(withinDay.json()).toMatchObject({ reservedSeconds: 60 });

        harness.resetEnv({ VOICE_MAX_MINUTES_PER_DAY: "0" });
        expect((await claim(withinDay.json().leaseId)).statusCode).toBe(200);
        const duringCall = await mint(person);
        expect(duringCall.statusCode).toBe(429);
        expect(duringCall.json()).toEqual({ allowed: false, reason: "too_many_sessions" });
        expect((await claim(others.leaseId)).statusCode).toBe(200);
    } finally {
        await internalApp.close();
        await app.close();
        await harness.close();
    }
});

it("keeps session and daily caps separate from depletion through mint, completion and the pack offer", async () => {
    const harness = await createDatabaseIntegrationHarness({ tempDirPrefix: "voice-cap-journey-", env: {
        HAPPIER_FEATURE_VOICE__ENABLED: "true",
        VOICE_FREE_MINUTES_PER_MONTH: "1",
        VOICE_MAX_SESSION_SECONDS: "30",
        VOICE_MAX_MINUTES_PER_DAY: "1",
        VOICE_BRIDGE_WS_URL: "ws://localhost/v1/realtime",
        VOICE_BRIDGE_SIGNING_SECRET: "test-signing",
        VOICE_BRIDGE_INTERNAL_SECRET: "test-internal",
        POLAR_ACCESS_TOKEN: "fixture",
        POLAR_WEBHOOK_SECRET: "fixture",
        HAPPIER_VOICE_PACKS__CONFIG: JSON.stringify({ v: 1, packs: [
            { minutes: 75, amountMinor: 600, currency: "usd", polarProductId: randomUUID() },
        ] }),
    } });
    const app = createAuthenticatedTestApp();
    app.register(fastifyRateLimit, { global: false });
    voiceRoutes(app, () => true);
    const internalApp = createAuthenticatedTestApp();
    registerVoiceBridgeLeaseRoutes(internalApp);
    let bridge: ReturnType<typeof createVoiceRealtimeBridgeFromEnv> | undefined;
    try {
        let settle: ((status: number) => void) | undefined;
        internalApp.addHook("onResponse", async (request, reply) => {
            if (request.url.endsWith("/close")) settle?.(reply.statusCode);
        });
        const internalUrl = await internalApp.listen({ host: "127.0.0.1", port: 0 });
        bridge = createVoiceRealtimeBridgeFromEnv({
            VOICE_BRIDGE_SERVER_INTERNAL_URL: internalUrl,
            VOICE_BRIDGE_SIGNING_SECRET: "test-signing",
            VOICE_BRIDGE_INTERNAL_SECRET: "test-internal",
            VOICE_BRIDGE_STT_URL: internalUrl.replace(/^http:/u, "ws:"),
            VOICE_BRIDGE_LLM_PROVIDER: "openai",
            VOICE_BRIDGE_LLM_BASE_URL: internalUrl,
            VOICE_BRIDGE_TTS_PROVIDER: "openai",
            VOICE_BRIDGE_TTS_BASE_URL: internalUrl,
            DEEPGRAM_API_KEY: "fixture",
            OPENAI_API_KEY: "fixture",
        });
        bridge.server.listen(0, "127.0.0.1");
        await once(bridge.server, "listening");
        const endpoint = `ws://127.0.0.1:${(bridge.server.address() as AddressInfo).port}/v1/realtime`;
        harness.resetEnv({ VOICE_BRIDGE_WS_URL: endpoint });
        vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
        vi.setSystemTime(new Date("2026-12-11T12:00:00Z"));
        const account = await db.account.create({ data: { encryptionMode: "plain" } });
        await inTx(tx => applyUsageGrantInTx(tx, {
            ownerKind: "account", ownerId: account.id, meter: "voice_seconds", amount: 30, now: new Date(),
        }));
        const headers = { "x-test-user-id": account.id };
        const mint = () => app.inject({ method: "POST", url: "/v1/voice/token", headers, payload: {} });
        const readBalance = (etag?: string) => app.inject({ method: "GET", url: "/v1/voice/balance",
            headers: { ...headers, ...(etag ? { "if-none-match": etag } : {}) } });
        const finishAtDeadline = async (durationSeconds: number, deadlineCause: string) => {
            const earlierBalance = await readBalance();
            expect(typeof earlierBalance.headers.etag).toBe("string");
            const admission = await mint();
            expect(admission.statusCode, admission.body).toBe(200);
            const { leaseId, token, expiresAtMs } = admission.json();
            expect(admission.json()).toMatchObject({ reservedSeconds: durationSeconds, deadlineCause });
            const callback = new Promise<number>(resolve => { settle = resolve; });
            const socket = new WebSocket(endpoint, ["realtime", `openai-insecure-api-key.${token}`]);
            const created = new Promise<string>((resolve, reject) => {
                socket.addEventListener("error", reject, { once: true });
                socket.addEventListener("message", event => resolve(JSON.parse(event.data).session.id), { once: true });
            });
            const terminal = new Promise<unknown>(resolve => {
                socket.addEventListener("message", event => {
                    const frame = JSON.parse(event.data);
                    if (frame.type === "error") resolve(frame.error);
                });
            });
            const closed = new Promise<{ code: number; reason: string }>(resolve => {
                socket.addEventListener("close", ({ code, reason }) => resolve({ code, reason }), { once: true });
            });
            const sessionId = await created;
            await vi.advanceTimersByTimeAsync(expiresAtMs - Date.now());
            expect(await closed).toEqual({ code: 4001, reason: deadlineCause });
            expect(await terminal).toMatchObject({ code: deadlineCause });
            expect(await callback).toBe(200);
            const response = await app.inject({ method: "POST", url: "/v1/voice/session/complete", headers,
                payload: { leaseId, providerConversationId: sessionId } });
            expect(response.statusCode, response.body).toBe(200);
            expect(response.json()).toMatchObject({ ok: true, durationSeconds });
            const secondClient = await readBalance(String(earlierBalance.headers.etag));
            expect(secondClient.statusCode, secondClient.body).toBe(200);
            const balance = hostedVoiceBalanceSchema.parse((await readBalance()).json());
            expect(hostedVoiceBalanceSchema.parse(secondClient.json())).toEqual(balance);
            return balance;
        };
        expect(hostedVoiceBalanceSchema.parse((await readBalance()).json())).toMatchObject({ remainingSeconds: 90 });
        expect(await finishAtDeadline(30, "voice_session_cap_reached")).toMatchObject({ remainingSeconds: 60 });
        expect(await finishAtDeadline(30, "voice_daily_cap_reached")).toMatchObject({ remainingSeconds: 30 });
        expect((await mint()).json()).toEqual({ allowed: false, reason: "voice_daily_cap_reached" });

        vi.setSystemTime(new Date("2026-12-12T12:00:00Z"));
        harness.resetEnv({ VOICE_MAX_SESSION_SECONDS: "120", VOICE_MAX_MINUTES_PER_DAY: "0" });
        const depleted = await finishAtDeadline(30, "voice_balance_depleted");
        expect((await mint()).json()).toEqual({ allowed: false, reason: "voice_balance_depleted" });
        expect(depleted).toMatchObject({ status: "depleted", remainingSeconds: 0, canPurchaseTopUp: true,
            packOffers: [{ minutes: 75, amountMinor: 600, currency: "USD" }] });
    } finally {
        vi.useRealTimers();
        bridge?.close();
        await internalApp.close();
        await app.close();
        await harness.close();
    }
});

it("keeps a spent Voice Pack distinct from an Account that never had minutes", async () => {
    const harness = await createDatabaseIntegrationHarness({ tempDirPrefix: "voice-pack-depletion-", env: {
        HAPPIER_PLANS__CONFIG: "cloud",
        VOICE_FREE_MINUTES_PER_MONTH: "0",
        HAPPIER_FEATURE_VOICE__ENABLED: "true",
        VOICE_BRIDGE_WS_URL: "ws://localhost/v1/realtime",
        VOICE_BRIDGE_SIGNING_SECRET: "test-signing",
        VOICE_BRIDGE_INTERNAL_SECRET: "test-internal",
        VOICE_GLOBAL_PROVIDER_USD_PER_DAY_MAX: "10",
        VOICE_PROVIDER_USD_PER_MINUTE: "0.1",
    } });
    const app = createAuthenticatedTestApp();
    app.register(fastifyRateLimit, { global: false });
    voiceRoutes(app, () => true);
    const internalApp = createAuthenticatedTestApp();
    registerVoiceBridgeLeaseRoutes(internalApp);
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-12T12:00:00Z"));
    try {
        const account = await db.account.create({ data: { encryptionMode: "plain" } });
        const headers = { "x-test-user-id": account.id };
        const mint = () => app.inject({ method: "POST", url: "/v1/voice/token", headers, payload: {} });
        const buyPack = () => inTx(tx => reconcileVoicePackOrdersInTx(tx, account.id, [
            { id: randomUUID(), grantSeconds: 12, refund: null },
        ]));
        expect((await mint()).json()).toEqual({ allowed: false, reason: "voice_no_allowance" });
        await buyPack();
        const admission = await mint();
        expect(admission.statusCode, admission.body).toBe(200);
        const { leaseId, expiresAtMs } = admission.json();
        const sessionId = randomUUID();
        const callback = (action: string, payload: object) => internalApp.inject({
            method: "POST", url: `/internal/voice/leases/${leaseId}/${action}`,
            headers: { authorization: "Bearer test-internal" }, payload: { sessionId, ...payload },
        });
        const startedAtMs = Date.now();
        expect((await callback("claim", {})).statusCode).toBe(200);
        const complete = () => app.inject({ method: "POST", url: "/v1/voice/session/complete", headers,
            payload: { leaseId, providerConversationId: sessionId } });
        vi.setSystemTime(expiresAtMs);
        // Home sees the signed deadline before the bridge's final authenticated close arrives.
        await sweepHostedVoiceLeasesWithNextDeadline();
        expect((await complete()).statusCode).toBe(503);
        expect((await mint()).json()).toEqual({ allowed: false, reason: "voice_balance_depleted" });
        vi.setSystemTime(expiresAtMs + 25);
        expect((await callback("close", { startedAtMs, endedAtMs: expiresAtMs, durationSeconds: 12 })).statusCode).toBe(200);
        await sweepHostedVoiceLeasesWithNextDeadline();
        expect((await complete()).json()).toMatchObject({ ok: true, durationSeconds: 12 });
        const exhausted = await mint();
        expect(exhausted.statusCode).toBe(403);
        expect(exhausted.json()).toEqual({ allowed: false, reason: "voice_balance_depleted" });
        await buyPack();
        expect((await mint()).json()).toMatchObject({ allowed: true, reservedSeconds: 12, deadlineCause: "voice_balance_depleted" });
    } finally {
        vi.useRealTimers();
        await internalApp.close();
        await app.close();
        await harness.close();
    }
});

it("projects the authenticated account balance and admits only known personas and purposes", async () => {
    const harness = await createDatabaseIntegrationHarness({ tempDirPrefix: "voice-balance-", env: {
        HAPPIER_FEATURE_VOICE__ENABLED: "true",
        VOICE_FREE_MINUTES_PER_MONTH: "2",
        VOICE_BRIDGE_WS_URL: "ws://localhost/v1/realtime",
        VOICE_BRIDGE_SIGNING_SECRET: "test-signing",
        VOICE_BRIDGE_INTERNAL_SECRET: "test-internal",
    } });
    const app = createAuthenticatedTestApp();
    app.register(fastifyRateLimit, { global: false });
    voiceRoutes(app, () => true);
    const internalApp = createAuthenticatedTestApp();
    const onLeaseCommitted = vi.fn();
    registerVoiceBridgeLeaseRoutes(internalApp, onLeaseCommitted);
    try {
        const account = await db.account.create({ data: { encryptionMode: "plain" } });
        const headers = { "x-test-user-id": account.id };
        const mint = (payload: object) => app.inject({ method: "POST", url: "/v1/voice/token", headers, payload });
        const balance = () => app.inject({ method: "GET", url: "/v1/voice/balance", headers });
        const response = await balance();
        expect(response.statusCode).toBe(200);
        expect(response.json()).toMatchObject({
            status: "ready", remainingSeconds: 120, monthlyIncludedSeconds: 120, packRemainingSeconds: 0,
            planId: null, canPurchaseTopUp: false, resetsAt: expect.any(String),
        });
        expect((await mint({ personaId: "unknown" })).statusCode).toBe(400);
        expect((await mint({ purpose: "unknown" })).statusCode).toBe(400);
        const admission = await mint({ purpose: "dictation", personaId: "nora" });
        expect(admission.statusCode, admission.body).toBe(200);
        expect(admission.json()).toMatchObject({ purpose: "dictation", personaId: "nora", reservedSeconds: 240 });
        expect(jwt.verify(admission.json().token, "test-signing")).toMatchObject({ purpose: "dictation", personaId: "nora" });
        expect((await balance()).json()).toMatchObject({ status: "depleted", remainingSeconds: 0 });
        const { leaseId } = admission.json();
        const internalHeaders = { authorization: "Bearer test-internal" };
        const callback = (action: string, payload: object) => internalApp.inject({
            method: "POST", url: `/internal/voice/leases/${leaseId}/${action}`, headers: internalHeaders, payload,
        });
        const now = Date.now();
        const claim = await callback("claim", { sessionId: "dictation-1" });
        expect(claim.statusCode).toBe(200);
        expect(claim.json().providerUsage).toHaveProperty("modelRequestCount", 0);
        expect(claim.json().providerUsage).not.toHaveProperty("interruptedInputTokens");
        expect(claim.json().providerUsage).not.toHaveProperty("interruptedOutputTokens");
        expect(onLeaseCommitted).toHaveBeenCalledTimes(1);
        const providerUsage = { inputTokens: 10, outputTokens: 4, cachedInputTokens: 2, sttAudioBytes: 240_000,
            ttsCharacters: 0, llmUsageIncomplete: false };
        expect((await callback("heartbeat", { sessionId: "dictation-1", durationSeconds: 12,
            providerUsage: { ...providerUsage, interruptedInputTokens: 3, interruptedOutputTokens: 5 },
        })).statusCode).toBe(200);
        expect(onLeaseCommitted, "heartbeat extends the existing deadline without waking the sweeper").toHaveBeenCalledTimes(1);
        expect((await callback("close", {
            sessionId: "dictation-1", durationSeconds: 15, startedAtMs: now, endedAtMs: now + 15_000,
            providerUsage: { ...providerUsage, interruptedOutputTokens: 2 },
        })).statusCode).toBe(200);
        expect(onLeaseCommitted).toHaveBeenCalledTimes(2);
        const complete = () => app.inject({
            method: "POST", url: "/v1/voice/session/complete", headers,
            payload: { leaseId, providerConversationId: "dictation-1" },
        });
        expect((await complete()).json()).toMatchObject({ durationSeconds: 15 });
        expect((await complete()).json()).toMatchObject({ durationSeconds: 15 });
        expect((await balance()).json()).toMatchObject({ remainingSeconds: 112 });
        await db.voiceSessionLease.delete({ where: { id: leaseId } });
        expect(await db.voiceConversation.findFirst({
            where: { accountId: account.id, providerConversationId: "dictation-1" },
        })).toMatchObject({
            leaseId: null, durationSeconds: 15, billedUnits: 8,
            providerUsage: { ...providerUsage, interruptedInputTokens: 3, interruptedOutputTokens: 5 },
        });
    } finally {
        await internalApp.close();
        await app.close();
        await harness.close();
    }
});

it("reports renewable Voice separately from monthly credit after conversation and dictation complete", async () => {
    const harness = await createDatabaseIntegrationHarness({ tempDirPrefix: "voice-renewable-", env: {
        HAPPIER_PLANS__CONFIG: undefined,
        HAPPIER_FEATURE_VOICE__ENABLED: "true",
        VOICE_FREE_MINUTES_PER_MONTH: undefined,
        VOICE_MAX_SESSION_SECONDS: "1200",
        VOICE_BRIDGE_WS_URL: "ws://localhost/v1/realtime",
        VOICE_BRIDGE_SIGNING_SECRET: "test-signing",
        VOICE_BRIDGE_INTERNAL_SECRET: "test-internal",
    } });
    const app = createAuthenticatedTestApp();
    app.register(fastifyRateLimit, { global: false });
    voiceRoutes(app, () => true);
    const internalApp = createAuthenticatedTestApp();
    registerVoiceBridgeLeaseRoutes(internalApp);
    let accountId: string | undefined;
    try {
        const account = await db.account.create({ data: { encryptionMode: "plain" } });
        accountId = account.id;
        const headers = { "x-test-user-id": account.id };
        const balance = async () => {
            const response = await app.inject({ method: "GET", url: "/v1/voice/balance", headers });
            expect(response.statusCode, response.body).toBe(200);
            return hostedVoiceBalanceSchema.parse(response.json());
        };
        const finishSession = async (
            purpose: "conversation" | "dictation", durationSeconds: number, sessionId: string, monthlySeconds = 0,
        ) => {
            const admission = await app.inject({ method: "POST", url: "/v1/voice/token", headers,
                payload: { purpose, personaId: "nora" } });
            expect(admission.statusCode, admission.body).toBe(200);
            expect(admission.json()).toMatchObject({ reservedSeconds: 1200 });
            const { leaseId } = admission.json();
            const callback = (action: string, payload: object) => internalApp.inject({
                method: "POST", url: `/internal/voice/leases/${leaseId}/${action}`,
                headers: { authorization: "Bearer test-internal" }, payload,
            });
            const startedAtMs = Date.now();
            expect((await callback("claim", { sessionId })).statusCode).toBe(200);
            expect((await callback("close", {
                sessionId, durationSeconds, startedAtMs, endedAtMs: startedAtMs + durationSeconds * 1000,
            })).statusCode).toBe(200);
            const complete = () => app.inject({ method: "POST", url: "/v1/voice/session/complete", headers,
                payload: { leaseId, providerConversationId: sessionId } });
            for (const result of [await complete(), await complete()]) {
                expect(result.statusCode, result.body).toBe(200);
                expect.soft(result.json()).toEqual({
                    ok: true, durationSeconds, ...(monthlySeconds > 0 && { fundingSplit: { monthlySeconds, packSeconds: 0 } }),
                });
            }
        };
        const before = await balance();
        await finishSession("conversation", 4, "renewable-conversation");
        await finishSession("dictation", 8, "renewable-dictation");
        const after = await balance();
        expect(after).toEqual(before);
        expect(after).toMatchObject({
            planId: null, status: "ready", remainingSeconds: 0, monthlyIncludedSeconds: 0, sessionLimitSeconds: 1200,
        });
        harness.resetEnv({ VOICE_FREE_MINUTES_PER_MONTH: "0" });
        expect(await balance()).toEqual(before);
        await finishSession("conversation", 4, "zero-allowance-conversation");
        expect(await balance()).toEqual(before);
        harness.resetEnv({ VOICE_FREE_MINUTES_PER_MONTH: "20" });
        expect(await balance()).toMatchObject({ remainingSeconds: 1200, monthlyIncludedSeconds: 1200 });
        await finishSession("conversation", 4, "metered-conversation", 4);
        expect(await balance()).toMatchObject({ remainingSeconds: 1196 });
        await finishSession("dictation", 8, "metered-dictation", 4);
        expect(await balance()).toMatchObject({ remainingSeconds: 1192 });
    } finally {
        try {
            await internalApp.close();
            await app.close();
            if (accountId) await db.account.delete({ where: { id: accountId } });
        } finally {
            await harness.close();
        }
    }
});

it.each([false, true])("settles monthly before pack credit (lot expires after admission: %s)", async (expiresAfterAdmission) => {
    const harness = await createDatabaseIntegrationHarness({ tempDirPrefix: "voice-pack-metering-", env: {
        HAPPIER_FEATURE_VOICE__ENABLED: "true",
        VOICE_FREE_MINUTES_PER_MONTH: "1",
        VOICE_MAX_SESSION_SECONDS: "120",
        VOICE_BRIDGE_WS_URL: "ws://localhost/v1/realtime",
        VOICE_BRIDGE_SIGNING_SECRET: "pack-test-signing",
        VOICE_BRIDGE_INTERNAL_SECRET: "pack-test-internal",
    } });
    const app = createAuthenticatedTestApp();
    app.register(fastifyRateLimit, { global: false });
    voiceRoutes(app, () => true);
    const internalApp = createAuthenticatedTestApp();
    registerVoiceBridgeLeaseRoutes(internalApp);
    let accountId: string | undefined;
    try {
        const account = await db.account.create({ data: { encryptionMode: "plain" } });
        accountId = account.id;
        const headers = { "x-test-user-id": account.id };
        const orderId = randomUUID();
        await inTx(tx => reconcileVoicePackOrdersInTx(tx, account.id, [{ id: orderId, grantSeconds: 60, refund: null }]));
        const balance = async () => (await app.inject({ method: "GET", url: "/v1/voice/balance", headers })).json();
        expect(await balance()).toMatchObject({ remainingSeconds: 120, packRemainingSeconds: 60, monthlyIncludedSeconds: 60, canPurchaseTopUp: false });
        const mint = await app.inject({ method: "POST", url: "/v1/voice/token", headers, payload: {} });
        expect(mint.statusCode, mint.body).toBe(200);
        const { leaseId } = mint.json();
        expect(mint.json()).toMatchObject({ reservedSeconds: 120 });
        expect(await balance()).toMatchObject({ remainingSeconds: 0, packRemainingSeconds: 0 });
        const sessionId = `pack-metering-${randomUUID()}`;
        const callback = (action: string, payload: object) => internalApp.inject({
            method: "POST", url: `/internal/voice/leases/${leaseId}/${action}`,
            headers: { authorization: "Bearer pack-test-internal" }, payload,
        });
        expect((await callback("claim", { sessionId })).statusCode).toBe(200);
        const now = Date.now();
        expect((await callback("close", { sessionId, startedAtMs: now, endedAtMs: now + 75_000, durationSeconds: 75 })).statusCode).toBe(200);
        const admittedAt = new Date("2027-12-06T12:00:00Z");
        const afterExpiry = new Date("2027-12-07T12:00:00Z");
        if (expiresAfterAdmission) {
            await db.voicePackCreditEntry.update({
                where: { key: `polar:voice-pack:${orderId}` },
                data: { createdAt: new Date("2026-12-07T00:00:00Z") },
            });
            await db.voiceSessionLease.update({ where: { id: leaseId }, data: { createdAt: admittedAt } });
        }
        const complete = () => app.inject({ method: "POST", url: "/v1/voice/session/complete", headers,
            payload: { leaseId, providerConversationId: sessionId } });
        expect((await complete()).json()).toMatchObject({ ok: true, durationSeconds: 75 });
        expect((await complete()).json()).toMatchObject({ ok: true, durationSeconds: 75 });
        if (expiresAfterAdmission) {
            expect(await db.voicePackCreditEntry.findUnique({ where: { key: `voice:lease:${leaseId}` } }))
                .toMatchObject({ seconds: -15, createdAt: admittedAt });
            await inTx(tx => reconcileVoicePackOrdersInTx(tx, account.id, [{
                id: randomUUID(), grantSeconds: 60, refund: null, purchasedAt: afterExpiry,
            }]));
            expect(await inTx(tx => readVoicePackBalanceInTx(tx, account.id, afterExpiry))).toMatchObject({ balance: 60 });
            return;
        }
        expect(await balance()).toMatchObject({ remainingSeconds: 45, packRemainingSeconds: 45 });
        expect(await db.voicePackCreditEntry.findMany({ where: { accountId: account.id }, orderBy: { seconds: "desc" } }))
            .toMatchObject([{ seconds: 60 }, { seconds: -15 }]);
    } finally {
        try {
            await internalApp.close();
            await app.close();
            // The expiry case writes a future-dated lease. Keep it out of later shared daily censuses.
            if (accountId) await db.account.delete({ where: { id: accountId } });
        } finally {
            await harness.close();
        }
    }
});

it.each([
    { billingState: "past_due", monthlySeconds: 120 },
    { billingState: "past_due after retention grace", monthlySeconds: 0 },
    { billingState: "scheduled cancellation", monthlySeconds: 120 },
    { billingState: "retention grace", monthlySeconds: 0 },
] as const)("preserves Voice Pack credit through $billingState", async ({ billingState, monthlySeconds }) => {
    const harness = await createDatabaseIntegrationHarness({ tempDirPrefix: "voice-pack-grace-", env: {
        HAPPIER_FEATURE_VOICE__ENABLED: "true",
        HAPPIER_PLANS__CONFIG: JSON.stringify({ v: 1, graceDays: 90, plans: [paidVoicePlan], teams: null, supporter: null }),
        // The PostgreSQL contract shares today's provider usage with earlier fixtures.
        // Budget contention is exercised by the dedicated cross-account admission test.
        VOICE_GLOBAL_PROVIDER_USD_PER_DAY_MAX: "10",
        VOICE_PROVIDER_USD_PER_MINUTE: "0.10",
        HAPPIER_VOICE_PACKS__CONFIG: undefined,
        VOICE_MAX_SESSION_SECONDS: "360",
        VOICE_MAX_CONCURRENT_SESSIONS: "1",
        VOICE_BRIDGE_WS_URL: "ws://localhost/v1/realtime",
        VOICE_BRIDGE_SIGNING_SECRET: "pack-test-signing",
        VOICE_BRIDGE_INTERNAL_SECRET: "pack-test-internal",
    } });
    const app = createAuthenticatedTestApp();
    app.register(fastifyRateLimit, { global: false });
    voiceRoutes(app, () => true);
    const internalApp = createAuthenticatedTestApp();
    registerVoiceBridgeLeaseRoutes(internalApp);
    try {
        const account = await db.account.create({ data: { encryptionMode: "plain" } });
        const subscription = {
            id: "sub-voice", status: "active", recurring_interval: "month", cancel_at_period_end: false,
            current_period_end: new Date(Date.now() + 86_400_000).toISOString(),
            product: { metadata: { happier_kind: paidVoicePlan.id } },
        };
        const polar = createPolarClient({ accessToken: "fixture", webhookSecret: null, baseUrl: "https://api.polar.sh" }, async input => {
            const url = new URL(String(input));
            if (url.searchParams.get("metadata[reference_id]") !== account.id) return new Response(null, { status: 404 });
            if (url.pathname === "/v1/subscriptions/") return Response.json({ items: [subscription], pagination: { max_page: 1, total_count: 1 } });
            if (url.pathname === "/v1/orders/") return Response.json({ items: [], pagination: { max_page: 1, total_count: 0 } });
            return new Response(null, { status: 404 });
        });
        const reconcile = () => reconcileBillingForRef(account.id, { env: process.env, polar });
        await reconcile();
        const headers = { "x-test-user-id": account.id };
        const balance = async () => {
            const response = await app.inject({ method: "GET", url: "/v1/voice/balance", headers });
            expect(response.statusCode, response.body).toBe(200);
            return hostedVoiceBalanceSchema.parse(response.json());
        };
        const mint = () => app.inject({ method: "POST", url: "/v1/voice/token", headers, payload: { purpose: "dictation" } });
        if (billingState === "scheduled cancellation") {
            const configuredPlan = process.env.HAPPIER_PLANS__CONFIG;
            harness.resetEnv({ HAPPIER_PLANS__CONFIG: JSON.stringify({
                v: 1, graceDays: 90, teams: null, supporter: null,
                plans: [{ ...paidVoicePlan, limits: { ...paidVoicePlan.limits, voiceMinutesPerMonth: 0, voiceConcurrentSessions: 0 } }],
            }) });
            expect(await balance()).toMatchObject({ status: "no_minutes_on_plan", remainingSeconds: 0 });
            const refusal = await mint();
            expect(refusal.statusCode, refusal.body).toBe(403);
            expect(refusal.json()).toEqual({ allowed: false, reason: "voice_no_allowance" });
            harness.resetEnv({ HAPPIER_PLANS__CONFIG: configuredPlan });
        }
        await inTx(tx => reconcileVoicePackOrdersInTx(tx, account.id, [{ id: randomUUID(), grantSeconds: 60, refund: null }]));
        expect(await balance()).toMatchObject({ remainingSeconds: 180, monthlyIncludedSeconds: 120, packRemainingSeconds: 60 });

        const packEntries = () => db.voicePackCreditEntry.findMany({
            where: { accountId: account.id }, orderBy: { seconds: "desc" }, select: { seconds: true },
        });
        const graceElapsed = billingState === "past_due after retention grace";
        if (billingState === "past_due" || graceElapsed) {
            subscription.status = "past_due";
            if (graceElapsed) subscription.current_period_end = new Date(Date.now() - 91 * 86_400_000).toISOString();
            await reconcile();
            if (graceElapsed) expect(await balance()).toMatchObject({ planId: null, packRemainingSeconds: 60 });
            const refusal = await app.inject({
                method: "POST", url: "/v1/voice/token", headers, payload: { purpose: "dictation" },
            });
            expect(refusal.statusCode, refusal.body).toBe(403);
            expect(refusal.json()).toEqual({ allowed: false, reason: "voice_balance_depleted" });
            expect(await balance()).toMatchObject({ status: "depleted", remainingSeconds: 0, monthlyIncludedSeconds: 0,
                packRemainingSeconds: 60, canPurchaseTopUp: false });
            expect(await db.voiceSessionLease.count({ where: { accountId: account.id } })).toBe(0);
            expect(await packEntries()).toEqual([{ seconds: 60 }]);
            if (graceElapsed) return;

            subscription.status = "active";
        } else {
            subscription.cancel_at_period_end = true;
            if (billingState === "retention grace") {
                subscription.status = "canceled";
                subscription.current_period_end = new Date(Date.now() - 86_400_000).toISOString();
            }
        }
        await reconcile();
        expect(await balance()).toMatchObject({ status: "ready", remainingSeconds: monthlySeconds + 60,
            monthlyIncludedSeconds: monthlySeconds, packRemainingSeconds: 60 });
        const admission = await mint();
        expect(admission.statusCode, admission.body).toBe(200);
        const { leaseId, reservedSeconds } = z.object({ leaseId: z.string(), reservedSeconds: z.number() }).parse(admission.json());
        expect(reservedSeconds).toBe((monthlySeconds + 60) * 2);
        expect(await balance()).toMatchObject({ remainingSeconds: 0, packRemainingSeconds: 0 });

        const sessionId = `pack-${randomUUID()}`;
        const callback = (action: string, payload: object) => internalApp.inject({
            method: "POST", url: `/internal/voice/leases/${leaseId}/${action}`,
            headers: { authorization: "Bearer pack-test-internal" }, payload: { sessionId, ...payload },
        });
        expect((await callback("claim", {})).statusCode).toBe(200);
        const now = Date.now();
        const durationSeconds = monthlySeconds * 2 + 30;
        expect((await callback("close", { startedAtMs: now, endedAtMs: now + durationSeconds * 1000, durationSeconds })).statusCode).toBe(200);
        const complete = () => app.inject({ method: "POST", url: "/v1/voice/session/complete", headers,
            payload: { leaseId, providerConversationId: sessionId } });
        expect((await complete()).json()).toMatchObject({ ok: true, durationSeconds });
        expect((await complete()).json()).toMatchObject({ ok: true, durationSeconds });
        expect(await balance()).toMatchObject({ remainingSeconds: 45, packRemainingSeconds: 45, monthlyIncludedSeconds: monthlySeconds });
        expect(await packEntries()).toEqual([{ seconds: 60 }, { seconds: -15 }]);
    } finally {
        await internalApp.close();
        await app.close();
        await harness.close();
    }
});

it("keeps an active Team's monthly Voice through a scheduled cancellation period", async () => {
    const signingKey = Buffer.from("team-voice-polar-fixture-key");
    const productId = "897b5f06-d925-45a8-8de7-af2815372d02";
    const harness = await createDatabaseIntegrationHarness({ tempDirPrefix: "voice-team-period-", env: {
        HAPPIER_FEATURE_VOICE__ENABLED: "true",
        VOICE_GLOBAL_PROVIDER_USD_PER_DAY_MAX: "1",
        VOICE_PROVIDER_USD_PER_MINUTE: "0.10",
        HAPPIER_PLANS__CONFIG: JSON.stringify({ v: 1, graceDays: 90, plans: [paidVoicePlan], supporter: null,
            teams: { freeSeats: 0, limitsFromPlanId: paidVoicePlan.id, polarProductId: productId,
                seatPrices: [{ interval: "month", amountMinor: 2400, currency: "usd" }] } }),
        POLAR_ACCESS_TOKEN: "fixture",
        POLAR_WEBHOOK_SECRET: `whsec_${signingKey.toString("base64")}`,
        VOICE_BRIDGE_WS_URL: "ws://localhost/v1/realtime",
        VOICE_BRIDGE_SIGNING_SECRET: "team-test-signing",
        VOICE_BRIDGE_INTERNAL_SECRET: "team-test-internal",
    } });
    const app = createAuthenticatedTestApp();
    app.register(fastifyRateLimit, { global: false });
    voiceRoutes(app, () => true);
    try {
        const account = await db.account.create({ data: { encryptionMode: "plain" } });
        const team = await db.team.create({ data: { name: "Scheduled cancellation" } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: account.id, role: "owner" } });
        const periodEnd = new Date(Date.now() + 86_400_000);
        const subscription = {
            id: `sub-${randomUUID()}`, product_id: productId, status: "active", units: 1,
            recurring_interval: "month", recurring_interval_count: 1,
            current_period_end: periodEnd.toISOString(), cancel_at_period_end: false,
            metadata: { team_id: team.id }, product: { metadata: { happier_kind: "team" } },
        };
        billingRoutes(app, { env: process.env, fetchImpl: async (input) => {
            const url = new URL(String(input));
            if (url.searchParams.get("metadata[team_id]") !== team.id) return new Response(null, { status: 404 });
            if (url.pathname === "/v1/orders/") {
                return Response.json({ items: [], pagination: { max_page: 1, total_count: 0 } });
            }
            if (url.pathname === "/v1/subscriptions/") {
                return Response.json({ items: [subscription], pagination: { max_page: 1, total_count: 1 } });
            }
            return new Response(null, { status: 404 });
        } });
        const deliver = async () => {
            const body = JSON.stringify({ type: "subscription.updated", data: { metadata: subscription.metadata } });
            const id = randomUUID();
            const timestamp = String(Math.floor(Date.now() / 1000));
            const signature = createHmac("sha256", signingKey).update(`${id}.${timestamp}.${body}`).digest("base64");
            const response = await app.inject({ method: "POST", url: "/v1/billing/polar", payload: body,
                headers: { "content-type": "application/json", "webhook-id": id, "webhook-timestamp": timestamp,
                    "webhook-signature": `v1,${signature}` } });
            expect(response.statusCode, response.body).toBe(200);
        };
        const balance = async () => {
            const response = await app.inject({ method: "GET", url: "/v1/voice/balance", headers: { "x-test-user-id": account.id } });
            expect(response.statusCode, response.body).toBe(200);
            return hostedVoiceBalanceSchema.parse(response.json());
        };

        await deliver();
        expect(await balance()).toMatchObject({ remainingSeconds: 120, monthlyIncludedSeconds: 120, planId: paidVoicePlan.id });
        subscription.cancel_at_period_end = true;
        await deliver();
        expect(await balance()).toMatchObject({ remainingSeconds: 120, monthlyIncludedSeconds: 120, planId: paidVoicePlan.id });
        await expect(db.team.findUniqueOrThrow({ where: { id: team.id } })).resolves.toMatchObject({ paidSeats: 1, planEndsAt: periodEnd });

        vi.useFakeTimers({ toFake: ["Date"] });
        vi.setSystemTime(periodEnd);
        expect(await balance()).toMatchObject({ remainingSeconds: 0, monthlyIncludedSeconds: 0, planId: paidVoicePlan.id });
    } finally {
        vi.useRealTimers();
        await app.close();
        await harness.close();
    }
});

it("sends the signed final-credit cause across the real bridge socket when it ties the ordinary cap", async () => {
    const signingSecret = "signed-cap-tie-fixture";
    const internalSecret = "internal-cap-tie-fixture";
    const harness = await createDatabaseIntegrationHarness({ tempDirPrefix: "voice-cap-tie-wire-", env: {
        HAPPIER_PLANS__CONFIG: "cloud",
        HAPPIER_FEATURE_VOICE__ENABLED: "true",
        VOICE_MAX_SESSION_SECONDS: "30",
        VOICE_MAX_MINUTES_PER_DAY: "0",
        VOICE_GLOBAL_PROVIDER_USD_PER_DAY_MAX: "10",
        VOICE_PROVIDER_USD_PER_MINUTE: "0.1",
        VOICE_BRIDGE_SIGNING_SECRET: signingSecret,
        VOICE_BRIDGE_INTERNAL_SECRET: internalSecret,
    } });
    const app = createAuthenticatedTestApp();
    const internal = createAuthenticatedTestApp();
    app.register(fastifyRateLimit, { global: false });
    voiceRoutes(app, () => internal.server.listening);
    registerVoiceBridgeLeaseRoutes(internal);
    let bridge: ReturnType<typeof createVoiceRealtimeBridgeFromEnv> | undefined;
    try {
        let observeClose: (status: number) => void = () => {};
        const closeReceipt = new Promise<number>(resolve => { observeClose = resolve; });
        internal.addHook("onResponse", async (request, reply) => {
            if (request.url.endsWith("/close")) observeClose(reply.statusCode);
        });
        const internalUrl = await internal.listen({ host: "127.0.0.1", port: 0 });
        bridge = createVoiceRealtimeBridgeFromEnv({
            VOICE_BRIDGE_SERVER_INTERNAL_URL: internalUrl,
            VOICE_BRIDGE_SIGNING_SECRET: signingSecret,
            VOICE_BRIDGE_INTERNAL_SECRET: internalSecret,
            VOICE_BRIDGE_STT_URL: internalUrl.replace(/^http:/u, "ws:"),
            VOICE_BRIDGE_LLM_PROVIDER: "openai",
            VOICE_BRIDGE_LLM_BASE_URL: internalUrl,
            VOICE_BRIDGE_TTS_PROVIDER: "openai",
            VOICE_BRIDGE_TTS_BASE_URL: internalUrl,
            DEEPGRAM_API_KEY: "fixture",
            OPENAI_API_KEY: "fixture",
        });
        bridge.server.listen(0, "127.0.0.1");
        await once(bridge.server, "listening");
        const port = (bridge.server.address() as AddressInfo).port;
        const endpoint = `ws://127.0.0.1:${port}/v1/realtime`;
        harness.resetEnv({ VOICE_BRIDGE_WS_URL: endpoint });
        vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
        vi.setSystemTime(new Date("2026-12-10T12:00:00Z"));
        const account = await db.account.create({ data: { encryptionMode: "plain" } });
        await inTx(tx => applyUsageGrantInTx(tx, {
            ownerKind: "account", ownerId: account.id, meter: "voice_seconds", amount: 30, now: new Date(),
        }));
        const headers = { "x-test-user-id": account.id };
        const mint = () => app.inject({ method: "POST", url: "/v1/voice/token", headers, payload: {} });
        const admission = await mint();
        expect(admission.statusCode, admission.body).toBe(200);
        const { token, leaseId, expiresAtMs } = z.object({
            token: z.string(), leaseId: z.string(), expiresAtMs: z.number(), reservedSeconds: z.literal(30),
        }).parse(admission.json());
        const socket = new WebSocket(endpoint, ["realtime", `openai-insecure-api-key.${token}`]);
        const closed = new Promise<{ code: number; reason: string }>(resolve => {
            socket.addEventListener("close", ({ code, reason }) => resolve({ code, reason }), { once: true });
        });
        const created = new Promise<string>((resolve, reject) => {
            socket.addEventListener("error", reject, { once: true });
            socket.addEventListener("message", event => resolve(JSON.parse(event.data).session.id), { once: true });
        });
        const terminal = new Promise<unknown>(resolve => {
            socket.addEventListener("message", event => {
                const frame = JSON.parse(event.data);
                if (frame.type === "error") resolve(frame.error);
            });
        });
        const sessionId = await created;
        expect((await mint()).json()).toEqual({ allowed: false, reason: "too_many_sessions" });
        await vi.advanceTimersByTimeAsync(expiresAtMs - Date.now());
        expect(await closed).toMatchObject({ code: 4001, reason: "voice_balance_depleted" });
        expect(await terminal).toMatchObject({ code: "voice_balance_depleted" });
        expect(await closeReceipt).toBe(200);
        const completion = await app.inject({ method: "POST", url: "/v1/voice/session/complete", headers,
            payload: { leaseId, providerConversationId: sessionId } });
        expect(completion.statusCode, completion.body).toBe(200);
        expect(completion.json()).toMatchObject({ ok: true, durationSeconds: 30 });
        const next = await mint();
        expect(next.statusCode).toBe(403);
        expect(next.json()).toEqual({ allowed: false, reason: "voice_balance_depleted" });
    } finally {
        vi.useRealTimers();
        bridge?.close();
        await internal.close();
        await app.close();
        await harness.close();
    }
});

it.each([
    { scenario: "late heartbeat", reportAt: 40, moveAt: 50, attested: 30, billed: 30 },
    { scenario: "partial allowance", reportAt: 25, receiveAt: 34, moveAt: 35, attested: 25, billed: 25, finalReport: 30 },
    { scenario: "reconnect", reportAt: 40, moveAt: 50, attested: 35, billed: 35 },
    { scenario: "reordered heartbeat", reportAt: 40, moveAt: 51, attested: 40, billed: 40, finalReport: 46 },
])("settles lost Hosted Voice once after $scenario", async ({
    scenario, reportAt, receiveAt = reportAt, moveAt, attested, billed: durationSeconds, finalReport = durationSeconds,
}) => {
    const signingSecret = "move-signing-secret";
    const internalSecret = "move-internal-secret";
    const harness = await createDatabaseIntegrationHarness({ tempDirPrefix: "voice-move-metering-", env: {
        HAPPIER_FEATURE_VOICE__ENABLED: "true",
        VOICE_FREE_MINUTES_PER_MONTH: "30",
        VOICE_MAX_CONCURRENT_SESSIONS: "1",
        VOICE_MAX_SESSION_SECONDS: "120",
        VOICE_BRIDGE_SIGNING_SECRET: signingSecret,
        VOICE_BRIDGE_INTERNAL_SECRET: internalSecret,
    } });
    const app = createAuthenticatedTestApp();
    app.register(fastifyRateLimit, { global: false });
    voiceRoutes(app, () => true);
    const internalApp = createAuthenticatedTestApp();
    registerVoiceBridgeLeaseRoutes(internalApp);
    const internalUrl = await internalApp.listen({ host: "127.0.0.1", port: 0 });
    const callbacks = createVoiceLeaseHttpCallbacks(internalUrl, internalSecret);
    type Heartbeat = Parameters<typeof callbacks.heartbeatLease>[0];
    const heartbeat = Promise.withResolvers<Heartbeat>();
    const delayedHeartbeat = Promise.withResolvers<Heartbeat>();
    let close = Promise.withResolvers<Parameters<typeof callbacks.closeLease>[0]>();
    const bridge = createVoiceRealtimeBridge({
        ...callbacks,
        async heartbeatLease(usage) {
            if (scenario === "reordered heartbeat" && usage.durationSeconds === 15) {
                // The bridge times out while the network still has this report in flight.
                delayedHeartbeat.resolve(usage);
                throw new Error("Heartbeat request timed out");
            }
            // Delay the already measured report at the HTTP boundary.
            if (receiveAt !== reportAt) vi.setSystemTime(Date.now() + (receiveAt - reportAt) * 1_000);
            const result = await callbacks.heartbeatLease(usage);
            heartbeat.resolve(usage);
            return result;
        },
        async closeLease(usage) {
            await callbacks.closeLease(usage);
            close.resolve(usage);
        },
        verifyLease(token) {
            const claims = jwt.verify(token, signingSecret, { algorithms: ["HS256"] });
            return typeof claims !== "string" && typeof claims.leaseId === "string" && typeof claims.exp === "number"
                ? { leaseId: claims.leaseId, exp: claims.exp } : null;
        },
        stt() { throw new Error("No audio requested"); },
        async *llm() { throw new Error("No reply requested"); },
        async *tts() { throw new Error("No synthesis requested"); },
    });
    const sockets: ReturnType<typeof createConnection>[] = [];
    try {
        bridge.server.listen(0, "127.0.0.1");
        await once(bridge.server, "listening");
        const port = (bridge.server.address() as AddressInfo).port;
        harness.resetEnv({ VOICE_BRIDGE_WS_URL: `ws://127.0.0.1:${port}/v1/realtime` });
        vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
        vi.setSystemTime(new Date("2026-12-12T12:00:00Z"));
        const account = await db.account.create({ data: { encryptionMode: "plain" } });
        const headers = { "x-test-user-id": account.id };
        const now = new Date();
        await db.voiceConversation.create({ data: {
            accountId: account.id, providerId: "elevenlabs_agents", providerConversationId: account.id,
            startedAt: now, endedAt: now, durationSeconds: 1780, grantedBy: "free",
            grantPeriodKey: resolveVoiceQuotaWindow(now).periodKey,
        } });
        await inTx(tx => reconcileVoicePackOrdersInTx(tx, account.id, [{ id: randomUUID(), grantSeconds: 120, refund: null }]));
        const post = (url: string, payload: object) => app.inject({ method: "POST", url, headers, payload });
        const mint = async () => {
            const response = await post("/v1/voice/token", {});
            expect(response.statusCode, response.body).toBe(200);
            return z.object({ leaseId: z.string(), token: z.string(), endpointUrl: z.string() }).parse(response.json());
        };
        const balance = async () => {
            const response = await app.inject({ method: "GET", url: "/v1/voice/balance", headers });
            expect(response.statusCode).toBe(200);
            return response.json();
        };
        const connect = async (token: string) => {
            // Complete the WebSocket handshake, then read without answering pings or sending a close frame.
            const socket = createConnection(port, "127.0.0.1");
            sockets.push(socket);
            await once(socket, "connect");
            socket.write([
                "GET /v1/realtime HTTP/1.1", "Host: localhost", "Connection: Upgrade", "Upgrade: websocket",
                "Sec-WebSocket-Version: 13", "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==",
                `Authorization: Bearer ${token}`, "", "",
            ].join("\r\n"));
            const [response] = await once(socket, "data");
            expect(String(response)).toMatch(/^HTTP\/1\.1 101 Switching Protocols/);
            return socket;
        };

        expect(await balance()).toMatchObject({ remainingSeconds: 140, monthlyIncludedSeconds: 1800, packRemainingSeconds: 120 });
        const lease = await mint();
        const first = await connect(lease.token);
        const leaseRow = () => db.voiceSessionLease.findUniqueOrThrow({ where: { id: lease.leaseId } });
        let previousReport: Heartbeat | undefined;
        if (receiveAt !== reportAt) {
            // The older report was received in order. The real socket stays silent
            // throughout, so its live coverage still ends at t30.
            vi.setSystemTime(now.getTime() + 10_000);
            await vi.advanceTimersByTimeAsync(5_000);
            const { providerConversationId } = await leaseRow();
            if (providerConversationId === null) throw new Error("Bridge did not claim the lease");
            previousReport = { leaseId: lease.leaseId, sessionId: providerConversationId, durationSeconds: 15 };
            expect(await callbacks.heartbeatLease(previousReport)).toBeUndefined();
            expect(await leaseRow()).toMatchObject({ attestedDurationSeconds: 15, lastHeartbeatAt: new Date() });
        }
        if (scenario === "reconnect") {
            await vi.advanceTimersByTimeAsync(5_000);
            first.destroy();
            const firstLine = await close.promise;
            expect(firstLine.durationSeconds).toBe(5);
            close = Promise.withResolvers();
            await vi.advanceTimersByTimeAsync(10_000);
            await connect(lease.token);
        }
        if (scenario === "reordered heartbeat") {
            await vi.advanceTimersByTimeAsync(voiceHeartbeatIntervalMs);
            vi.setSystemTime(Date.now() + 1_000);
            // Give the bridge one last App message at t16 before leaving the socket silent.
            const message = Buffer.from('{"type":"session.update","session":{}}');
            const mask = randomBytes(4);
            const frames = on(first, "data");
            first.write(Buffer.concat([
                Buffer.from([0x81, 0x80 | message.length]), mask,
                message.map((byte, index) => byte ^ mask[index % mask.length]!),
            ]));
            let received = "";
            for await (const [frame] of frames) {
                received += String(frame);
                if (received.includes('"type":"session.updated"')) break;
            }
            vi.setSystemTime(now.getTime() + reportAt * 1_000 - voiceHeartbeatIntervalMs);
        } else if (!previousReport) {
            // The bridge's first report runs late while the App is silent.
            vi.setSystemTime(Date.now() + reportAt * 1_000 - voiceHeartbeatIntervalMs);
        }
        await vi.advanceTimersByTimeAsync(previousReport ? (reportAt - 15) * 1_000 : voiceHeartbeatIntervalMs);
        const appliedHeartbeat = await heartbeat.promise;
        expect(appliedHeartbeat.durationSeconds).toBe(attested);
        if (previousReport) {
            expect(Date.now() - now.getTime()).toBe(receiveAt * 1_000);
            expect(await callbacks.heartbeatLease(previousReport)).toBeUndefined();
        }
        expect(await leaseRow()).toMatchObject({
            lastHeartbeatAt: new Date(), attestedDurationSeconds: attested, endedAt: null,
        });
        expect(await balance()).toMatchObject({ remainingSeconds: 20, hasRunningConversation: true });

        const moveTime = Date.now() + (moveAt - receiveAt) * 1_000;
        if (scenario === "reordered heartbeat") {
            const older = await delayedHeartbeat.promise;
            expect(older).toMatchObject({ durationSeconds: 15 });
            expect(appliedHeartbeat).toMatchObject({ durationSeconds: 40 });
            await vi.advanceTimersByTimeAsync(1_000);
            expect(await callbacks.heartbeatLease(older)).toBeUndefined();
        }
        await vi.advanceTimersByTimeAsync(moveTime - Date.now());
        const move = () => post("/v1/voice/session/release", { endRunning: true });
        const topUpSeconds = previousReport ? 60 : 0;
        if (previousReport) {
            const [moved, claim] = await Promise.all([
                move(),
                callbacks.claimLease({ leaseId: lease.leaseId, sessionId: randomUUID() }),
                inTx(tx => reconcileVoicePackOrdersInTx(tx, account.id, [{ id: randomUUID(), grantSeconds: topUpSeconds, refund: null }])),
            ]);
            expect(moved.statusCode).toBe(200);
            expect(claim.ok).toBe(false);
        } else {
            expect((await move()).statusCode).toBe(200);
        }
        const settled = () => db.voiceConversation.findMany({
            where: { leaseId: lease.leaseId }, select: { durationSeconds: true, billedUnits: true },
        });
        const packDebits = () => db.voicePackCreditEntry.findMany({
            where: { accountId: account.id, seconds: { lt: 0 } }, orderBy: { seconds: "asc" },
            select: { key: true, seconds: true },
        });
        const expectedCharge = [{ durationSeconds, billedUnits: 20 }];
        const expectedDebit = [{ key: `voice:lease:${lease.leaseId}`, seconds: 20 - durationSeconds }];
        expect(await settled()).toEqual(expectedCharge);
        expect(await packDebits()).toEqual(expectedDebit);
        const remaining = 140 + topUpSeconds - durationSeconds;
        expect(await balance()).toMatchObject({ remainingSeconds: remaining, packRemainingSeconds: remaining });

        const replacement = await mint();
        await vi.advanceTimersByTimeAsync(5_000);
        if (previousReport) first.destroy();
        const lateClose = await close.promise;
        expect(lateClose.durationSeconds).toBe(finalReport);
        await callbacks.closeLease(lateClose);
        const replay = await post("/v1/voice/session/complete", {
            leaseId: lease.leaseId, providerConversationId: lateClose.sessionId,
        });
        expect(replay.json()).toMatchObject({ ok: true, durationSeconds, fundingSplit: { monthlySeconds: 20, packSeconds: durationSeconds - 20 } });
        expect(await settled()).toEqual(expectedCharge);
        expect(await packDebits()).toEqual(expectedDebit);

        close = Promise.withResolvers();
        const responsive = new WebSocket(replacement.endpointUrl, ["realtime", `openai-insecure-api-key.${replacement.token}`]);
        try {
            await new Promise<void>((resolve, reject) => {
                responsive.addEventListener("message", () => resolve(), { once: true });
                responsive.addEventListener("error", reject, { once: true });
            });
            await vi.advanceTimersByTimeAsync(8_000);
            responsive.close();
            const normalClose = await close.promise;
            const completed = await post("/v1/voice/session/complete", {
                leaseId: replacement.leaseId, providerConversationId: normalClose.sessionId,
            });
            expect(completed.json()).toMatchObject({ ok: true, durationSeconds: 8, fundingSplit: { monthlySeconds: 0, packSeconds: 8 } });
            const expectedDebits = [...expectedDebit, { key: `voice:lease:${replacement.leaseId}`, seconds: -8 }];
            expect(await packDebits()).toEqual(expectedDebits.sort((left, right) => left.seconds - right.seconds));
            expect(await balance()).toMatchObject({ remainingSeconds: remaining - 8, packRemainingSeconds: remaining - 8 });
        } finally {
            responsive.close();
        }
    } finally {
        for (const socket of sockets) socket.destroy();
        bridge.close();
        vi.useRealTimers();
        await internalApp.close();
        await app.close();
        await harness.close();
    }
});

it("claims the lease once across replicas and settles its durable heartbeat after a crash", async () => {
    const signingSecret = "loopback-signing-secret";
    const internalSecret = "loopback-internal-secret";
    const harness = await createDatabaseIntegrationHarness({ tempDirPrefix: "hosted-voice-", env: {
        HAPPIER_FEATURE_VOICE__ENABLED: "true",
        VOICE_FREE_MINUTES_PER_MONTH: "2",
        VOICE_MAX_CONCURRENT_SESSIONS: "1",
        VOICE_MAX_SESSION_SECONDS: "60",
        VOICE_BRIDGE_SIGNING_SECRET: signingSecret,
        VOICE_BRIDGE_INTERNAL_SECRET: internalSecret,
    } });
    const makeBridge = (apiUrl: string, loseClose: boolean) => {
        const callbacks = createVoiceLeaseHttpCallbacks(apiUrl, internalSecret);
        return createVoiceRealtimeBridge({
            ...callbacks,
            closeLease: loseClose ? async () => {} : callbacks.closeLease,
            verifyLease(token) {
                const claims = jwt.verify(token, signingSecret, { algorithms: ["HS256"] });
                return typeof claims !== "string" && typeof claims.leaseId === "string" && typeof claims.exp === "number"
                    ? { leaseId: claims.leaseId, exp: claims.exp } : null;
            },
            stt() { throw new Error("No audio requested"); },
            async *llm() { throw new Error("No reply requested"); },
            async *tts() { throw new Error("No synthesis requested"); },
        });
    };
    const app = createAuthenticatedTestApp();
    app.register(fastifyRateLimit, { global: false });
    voiceRoutes(app, () => internalApp.server.listening);
    const apiUrl = await app.listen({ host: "127.0.0.1", port: 0 });
    const internalApp = createAuthenticatedTestApp();
    registerVoiceBridgeLeaseRoutes(internalApp);
    const internalUrl = await internalApp.listen({ host: "127.0.0.1", port: 0 });
    const bridge = makeBridge(internalUrl, true);
    const replica = makeBridge(internalUrl, false);
    try {
        bridge.server.listen(0, "127.0.0.1");
        replica.server.listen(0, "127.0.0.1");
        await Promise.all([once(bridge.server, "listening"), once(replica.server, "listening")]);
        const port = (bridge.server.address() as AddressInfo).port;
        const endpointUrl = `ws://127.0.0.1:${port}/v1/realtime`;
        harness.resetEnv({ VOICE_BRIDGE_WS_URL: endpointUrl });
        // Keep real network I/O while controlling lease expiry and heartbeat time.
        vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
        const account = await db.account.create({ data: { encryptionMode: "plain" } });
        const now = new Date();
        await db.voiceConversation.create({ data: {
            accountId: account.id, providerId: "elevenlabs_agents", providerConversationId: account.id,
            startedAt: now, endedAt: now, durationSeconds: 90, grantedBy: "free",
            grantPeriodKey: resolveVoiceQuotaWindow(now).periodKey,
        } });
        const post = (path: string, payload: object) => fetch(`${apiUrl}${path}`, {
            method: "POST",
            headers: { "content-type": "application/json", "x-test-user-id": account.id },
            body: JSON.stringify(payload),
        });
        const mint = () => post("/v1/voice/token", {});
        const admission = z.object({
            allowed: z.literal(true), token: z.string(), leaseId: z.string(), bindingNonce: z.string(),
            expiresAtMs: z.number(), endpointUrl: z.literal(endpointUrl), reservedSeconds: z.literal(30),
        }).parse(await (await mint()).json());
        expect(jwt.verify(admission.token, signingSecret, { algorithms: ["HS256"] })).toMatchObject({
            leaseId: admission.leaseId, exp: admission.expiresAtMs / 1000,
            personaId: "clara", purpose: "conversation",
        });

        const internalPath = `/internal/voice/leases/${admission.leaseId}`;
        const internal = (action: string, payload: object) => fetch(internalUrl + internalPath + action, {
            method: "POST",
            headers: { "content-type": "application/json", authorization: `Bearer ${internalSecret}` },
            body: JSON.stringify(payload),
        });
        expect((await post(internalPath + "/claim", { sessionId: "client-only" })).status).toBe(404);
        const protocols = ["realtime", `openai-insecure-api-key.${admission.token}`];
        const socket = new WebSocket(admission.endpointUrl, protocols);
        const sessionId = await new Promise<string>((resolve, reject) => {
            socket.addEventListener("error", reject, { once: true });
            socket.addEventListener("message", event => resolve(JSON.parse(event.data).session.id), { once: true });
        });
        const duplicate = createConnection((replica.server.address() as AddressInfo).port, "127.0.0.1");
        await once(duplicate, "connect");
        duplicate.write([
            "GET /v1/realtime HTTP/1.1", "Host: localhost", "Connection: Upgrade", "Upgrade: websocket",
            "Sec-WebSocket-Version: 13", "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==",
            `Authorization: Bearer ${admission.token}`, "", "",
        ].join("\r\n"));
        const [rejection] = await once(duplicate, "data");
        duplicate.destroy();
        expect(String(rejection)).toMatch(/^HTTP\/1\.1 409 Conflict/);
        const closed = new Promise(resolve => socket.addEventListener("close", resolve, { once: true }));
        await vi.advanceTimersByTimeAsync(voiceHeartbeatIntervalMs);
        const row = () => db.voiceSessionLease.findUniqueOrThrow({ where: { id: admission.leaseId } });
        for (let attempt = 0; attempt < 100 && (await row()).attestedDurationSeconds !== 15; attempt++) {
            await new Promise(resolve => setTimeout(resolve, 20));
        }
        expect(await row()).toMatchObject({ attestedDurationSeconds: 15, endedAt: null });
        const complete = () => post("/v1/voice/session/complete", {
            leaseId: admission.leaseId, providerConversationId: sessionId, durationSeconds: 0,
        });
        expect((await complete()).status).toBe(503);
        for (const [id, seconds] of [[sessionId, 14], [sessionId, 31], ["wrong-session", 20]] as const) {
            const response = await internal("/heartbeat", { sessionId: id, durationSeconds: seconds });
            if (id === sessionId) {
                expect(response.status).toBe(200);
                expect(await response.json()).toEqual({ ok: true });
            } else {
                expect(response.status).toBe(404);
                expect(await response.json()).toEqual({ ok: false, reason: "not_found" });
            }
        }
        expect(await row()).toMatchObject({ attestedDurationSeconds: 15, endedAt: null });
        bridge.close();
        await closed;
        expect(await row()).toMatchObject({ attestedDurationSeconds: 15, endedAt: null });
        vi.setSystemTime(admission.expiresAtMs);
        expect((await complete()).status).toBe(503);
        expect(await (await mint()).json()).toEqual({ allowed: false, reason: "voice_balance_depleted" });
        vi.setSystemTime(admission.expiresAtMs - voiceHeartbeatIntervalMs + voiceHeartbeatGraceMs);
        await sweepHostedVoiceLeasesWithNextDeadline();

        const next = await (await mint()).json();
        expect(next).toMatchObject({ allowed: true, reservedSeconds: 15 });
        expect(await db.voiceConversation.count({ where: { leaseId: admission.leaseId } })).toBe(1);
        for (const response of [await complete(), await complete()]) {
            const body = await response.json();
            expect(response.status, JSON.stringify(body)).toBe(200);
            expect(body).toMatchObject({ ok: true, durationSeconds: 15 });
        }
        expect(await db.voiceConversation.count({ where: { leaseId: admission.leaseId } })).toBe(1);
        const { leaseId: nextLeaseId, token: nextToken } = z.object({ leaseId: z.string(), token: z.string() }).parse(next);
        const clean = new WebSocket(`ws://127.0.0.1:${(replica.server.address() as AddressInfo).port}/v1/realtime`,
            ["realtime", `openai-insecure-api-key.${nextToken}`]);
        const cleanSessionId = await new Promise<string>((resolve, reject) => {
            clean.addEventListener("error", reject, { once: true });
            clean.addEventListener("message", event => resolve(JSON.parse(event.data).session.id), { once: true });
        });
        const cleanClosed = new Promise(resolve => clean.addEventListener("close", resolve, { once: true }));
        vi.setSystemTime(Date.now() + 500);
        clean.close();
        await cleanClosed;
        const cleanRow = () => db.voiceSessionLease.findUniqueOrThrow({ where: { id: nextLeaseId } });
        for (let attempt = 0; attempt < 100 && !(await cleanRow()).endedAt; attempt++) {
            await new Promise(resolve => setTimeout(resolve, 20));
        }
        expect(await cleanRow()).toMatchObject({ attestedDurationSeconds: 1, endedAt: expect.any(Date) });
        const reconnected = new WebSocket(`ws://127.0.0.1:${(replica.server.address() as AddressInfo).port}/v1/realtime`,
            ["realtime", `openai-insecure-api-key.${nextToken}`]);
        const reconnectedId = await new Promise<string>((resolve, reject) => {
            reconnected.addEventListener("error", reject, { once: true });
            reconnected.addEventListener("message", event => resolve(JSON.parse(event.data).session.id), { once: true });
        });
        expect(reconnectedId).not.toBe(cleanSessionId);
        const reconnectedClosed = new Promise(resolve => reconnected.addEventListener("close", resolve, { once: true }));
        vi.setSystemTime(Date.now() + 500);
        reconnected.close();
        await reconnectedClosed;
        await vi.waitFor(async () => expect(await cleanRow()).toMatchObject({
            providerConversationId: reconnectedId, attestedDurationSeconds: 2, endedAt: expect.any(Date),
        }));
        expect((await post("/v1/voice/session/complete", { leaseId: nextLeaseId, providerConversationId: cleanSessionId })).status).toBe(404);
        const completion = await post("/v1/voice/session/complete", { leaseId: nextLeaseId, providerConversationId: reconnectedId });
        expect(completion.status).toBe(200);
        expect(await completion.json()).toMatchObject({ ok: true, durationSeconds: 2 });
    } finally {
        vi.useRealTimers();
        bridge.close();
        replica.close();
        await internalApp.close();
        await app.close();
        await harness.close();
    }
});


const hostedPictureCases = [
    { funding: "plan", monthly: 4, pack: 0 },
    { funding: "pack", monthly: 0, pack: 4 },
    { funding: "plan + pack", monthly: 4, pack: 4 },
].flatMap(funding => [
    { ...funding, picture: "shared", priced: true, interrupted: true },
    { ...funding, picture: "omitted", priced: true, interrupted: true },
    { ...funding, picture: "refused", priced: false, interrupted: true },
]);

it.each([
    { funding: "self-hosted", monthly: 120, pack: 0, picture: "shared", priced: true, interrupted: false },
    { funding: "self-hosted", monthly: 120, pack: 0, picture: "shared", priced: true, interrupted: true },
    ...hostedPictureCases,
])("settles a $funding tool turn with picture $picture (interrupted: $interrupted)", async ({
    funding, monthly, pack, picture, priced, interrupted,
}) => {
    const hosted = funding !== "self-hosted";
    const imageGranted = priced;
    const imageSent = picture === "shared";
    const included = monthly + pack;
    const signingSecret = "native-image-signing";
    const internalSecret = "native-image-internal";
    const harness = await createDatabaseIntegrationHarness({ tempDirPrefix: "hosted-voice-image-", env: {
        HAPPIER_FEATURE_VOICE__ENABLED: "true",
        VOICE_FREE_MINUTES_PER_MONTH: "2",
        VOICE_MAX_SESSION_SECONDS: "60",
        VOICE_BRIDGE_SIGNING_SECRET: signingSecret,
        VOICE_BRIDGE_INTERNAL_SECRET: internalSecret,
        HAPPIER_PLANS__CONFIG: hosted ? "cloud" : undefined,
        ...(hosted ? {
            VOICE_GLOBAL_PROVIDER_USD_PER_DAY_MAX: "10",
            VOICE_PROVIDER_USD_PER_MINUTE: "0.1",
        } : {}),
    } });
    const internalApp = createAuthenticatedTestApp();
    registerVoiceBridgeLeaseRoutes(internalApp);
    const app = createAuthenticatedTestApp();
    app.register(fastifyRateLimit, { global: false });
    voiceRoutes(app, () => internalApp.server.listening);
    const image = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNgaPgPAAIDAYAkYfWXAAAAAElFTkSuQmCC";
    const geminiUrl = "https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:streamGenerateContent?alt=sse";
    const providerBodies: unknown[] = [];
    let lastCloseDuration: number | undefined;
    internalApp.addHook("onResponse", async (request, reply) => {
        if (request.url.endsWith("/close") && reply.statusCode === 200) {
            lastCloseDuration = z.object({ durationSeconds: z.number() }).parse(request.body).durationSeconds;
        }
    });
    const functionCall = { id: "observe-selected-source", name: "observeSelectedSource", args: {} };
    const toolOutput = { status: "queried", state: "dialogue open" };
    const nativeFetch = globalThis.fetch;
    vi.stubGlobal("fetch", (input: string | URL | Request, init?: RequestInit) => {
        const url = new URL(input instanceof Request ? input.url : input);
        if (url.href === geminiUrl) {
            providerBodies.push(JSON.parse(String(init?.body)));
            const initial = providerBodies.length === 1;
            const imageTokens = !initial && imageSent ? 4 : 0;
            const inputTokens = initial ? 8 : 12;
            const cachedTokens = initial ? 1 : 2;
            const frame = `data: ${JSON.stringify({
                candidates: [{ content: { role: "model", parts: initial
                    ? [{ functionCall, thoughtSignature: "opaque-tool-signature" }] : [{ text: "Blue." }] },
                    ...(initial || !interrupted ? { finishReason: "STOP" } : {}) }],
                usageMetadata: {
                    promptTokenCount: inputTokens, candidatesTokenCount: 3, totalTokenCount: inputTokens + 3,
                    cachedContentTokenCount: cachedTokens,
                    promptTokensDetails: [{ modality: "TEXT", tokenCount: inputTokens - imageTokens },
                        ...(imageTokens ? [{ modality: "IMAGE", tokenCount: imageTokens }] : [])],
                    cacheTokensDetails: [{ modality: "TEXT", tokenCount: cachedTokens - Number(imageTokens > 0) },
                        ...(imageTokens ? [{ modality: "IMAGE", tokenCount: 1 }] : [])],
                },
            })}\n\n`;
            const body = interrupted && !initial ? new ReadableStream<Uint8Array>({
                start(controller) {
                    controller.enqueue(new TextEncoder().encode(frame));
                    init?.signal?.addEventListener("abort", () => controller.error(init.signal?.reason), { once: true });
                },
            }) : frame;
            return Promise.resolve(new Response(body, { headers: { "content-type": "text/event-stream" } }));
        }
        if (url.href === "https://api.openai.com/v1/audio/speech") return Promise.resolve(new Response(new Uint8Array([1, 0])));
        if (url.origin === internalOrigin) return nativeFetch(input, init);
        throw new Error("Unexpected network request in the Voice fixture");
    });
    let internalOrigin = "";
    let bridge: ReturnType<typeof createVoiceRealtimeBridgeFromEnv> | undefined;
    let socket: WebSocket | undefined;
    try {
        // A provider run keeps one database for the file: the Home's daily limit and the day's costs count only this case.
        await db.voiceSessionLease.deleteMany();
        await db.voiceConversation.deleteMany();
        await db.accountDailyCostRollup.deleteMany();
        const internalUrl = await internalApp.listen({ host: "127.0.0.1", port: 0 });
        internalOrigin = new URL(internalUrl).origin;
        bridge = createVoiceRealtimeBridgeFromEnv({
            VOICE_BRIDGE_SIGNING_SECRET: signingSecret,
            VOICE_BRIDGE_INTERNAL_SECRET: internalSecret,
            VOICE_BRIDGE_SERVER_INTERNAL_URL: internalUrl,
            DEEPGRAM_API_KEY: "test-deepgram",
            GEMINI_API_KEY: "test-gemini",
            OPENAI_API_KEY: "test-openai",
            VOICE_BRIDGE_TTS_PROVIDER: "openai",
            ...(priced ? { VOICE_BRIDGE_MAX_PROVIDER_DOLLARS_PER_LEASE: "1",
            VOICE_BRIDGE_LLM_INPUT_DOLLARS_PER_MILLION_TOKENS: "0.30",
            VOICE_BRIDGE_LLM_CACHED_INPUT_DOLLARS_PER_MILLION_TOKENS: "0.03",
            VOICE_BRIDGE_LLM_OUTPUT_DOLLARS_PER_MILLION_TOKENS: "2.50",
            VOICE_BRIDGE_STT_DOLLARS_PER_MINUTE: "0.01",
            VOICE_BRIDGE_TTS_DOLLARS_PER_MILLION_CHARACTERS: "10" } : {}),
        });
        bridge.server.listen(0, "127.0.0.1");
        await once(bridge.server, "listening");
        const endpointUrl = `ws://127.0.0.1:${(bridge.server.address() as AddressInfo).port}/v1/realtime`;
        harness.resetEnv({ VOICE_BRIDGE_WS_URL: endpointUrl });
        vi.useFakeTimers({ toFake: ["Date"] });
        vi.setSystemTime(new Date("2026-12-10T12:00:00Z"));
        const account = await db.account.create({ data: {
            encryptionMode: "plain", ...(hosted && monthly ? { plan: "plus", planSource: "manual" } : {}),
        } });
        if (hosted && monthly) {
            await db.voiceConversation.create({ data: {
                accountId: account.id, providerId: "fixture", providerConversationId: randomUUID(),
                durationSeconds: 1_200 - monthly, grantedBy: "subscription", grantPeriodKey: "2026-12",
                createdAt: new Date(),
            } });
        }
        if (pack) {
            await inTx(tx => reconcileVoicePackOrdersInTx(tx, account.id, [{
                id: randomUUID(), grantSeconds: pack, refund: null,
            }]));
        }
        const otherAccount = await db.account.create({ data: { encryptionMode: "plain" } });
        const post = (url: string, accountId: string, payload: object) => app.inject({
            method: "POST", url, headers: { "x-test-user-id": accountId }, payload,
        });
        const balance = async () => hostedVoiceBalanceSchema.parse((await app.inject({
            method: "GET", url: "/v1/voice/balance", headers: { "x-test-user-id": account.id },
        })).json());
        expect(await balance()).toMatchObject({
            remainingSeconds: included, packRemainingSeconds: pack,
        });
        const mint = await post("/v1/voice/token", account.id, {});
        expect(mint.statusCode, mint.body).toBe(200);
        const lease = z.object({ token: z.string(), leaseId: z.string(), endpointUrl: z.literal(endpointUrl), expiresAtMs: z.number() }).parse(mint.json());
        const realtime = new WebSocket(lease.endpointUrl, ["realtime", `openai-insecure-api-key.${lease.token}`]);
        socket = realtime;
        const events: Array<{
            type: string;
            session?: { id: string; happier_image_tool_results?: boolean };
            response?: { status: string };
            call_id?: string;
            error?: { code: string };
        }> = [];
        realtime.addEventListener("message", event => events.push(JSON.parse(event.data)));
        await vi.waitFor(() => expect(events[0]?.type).toBe("session.created"));
        let sessionId = events[0]?.session?.id;
        expect(sessionId).toBeTypeOf("string");
        expect(events[0]?.session?.happier_image_tool_results).toBe(imageGranted ? true : undefined);
        realtime.send(JSON.stringify({ type: "session.update", session: {
            tools: [{ type: "function", name: functionCall.name, parameters: { type: "object" } }],
        } }));
        realtime.send(JSON.stringify({ type: "conversation.item.create", item: { type: "message", role: "user", content: [
            { type: "input_text", text: "What color is my selected window?" },
        ] } }));
        realtime.send(JSON.stringify({ type: "response.create" }));
        const call = () => events.find(event => event.type === "response.function_call_arguments.done");
        await vi.waitFor(() => expect(call()?.call_id).toBe(functionCall.id));
        expect(JSON.stringify(providerBodies[0])).not.toContain(image);

        const closed = new Promise(resolve => realtime.addEventListener("close", resolve, { once: true }));
        vi.setSystemTime(Date.now() + 2_500);
        const sendResult = (includeImage: boolean) => realtime.send(JSON.stringify({ type: "conversation.item.create", item: {
            type: "function_call_output", call_id: call()?.call_id, output: JSON.stringify(toolOutput),
            ...(includeImage ? { image: { type: "input_image", image_url: `data:image/png;base64,${image}` } } : {}),
        } }));
        if (!imageGranted) {
            sendResult(true);
            await vi.waitFor(() => expect(events.find(event => event.type === "error")?.error?.code)
                .toBe("voice_image_input_unavailable"));
            expect(providerBodies).toHaveLength(1);
        }
        sendResult(imageSent);
        realtime.send(JSON.stringify({ type: "response.create", response: { output_modalities: ["text"] } }));
        if (interrupted) {
            // Text arrives after the partial usage frame, while the stream is still open.
            await vi.waitFor(() => expect(events.some(event => event.type === "response.output_text.delta")).toBe(true));
            realtime.send(JSON.stringify({ type: "response.cancel" }));
        }
        const completions = () => events.filter(event => event.type === "response.done");
        await vi.waitFor(() => expect(completions()).toHaveLength(2));
        expect(completions().at(-1)).toMatchObject({ response: { status: interrupted ? "cancelled" : "completed" } });
        expect(events.filter(event => event.type === "error").map(event => event.error?.code))
            .toEqual(imageGranted ? [] : ["voice_image_input_unavailable"]);
        expect(providerBodies).toHaveLength(2);
        if (!imageSent) expect(JSON.stringify(providerBodies[1])).not.toContain(image);
        expect(providerBodies[1]).toMatchObject({ contents: expect.arrayContaining([
            expect.objectContaining({ parts: expect.arrayContaining([{
                functionResponse: {
                    id: functionCall.id, name: functionCall.name,
                    response: { output: toolOutput, ...(!imageSent ? {} : { image: { $ref: "observation" } }) },
                    ...(!imageSent ? {} : { parts: [{ inlineData: {
                        mimeType: "image/png", data: image, displayName: "observation",
                    } }] }),
                },
            }]) }),
        ]) });

        if (realtime.readyState === WebSocket.OPEN) realtime.close();
        await closed;
        await vi.waitFor(async () => expect(await db.voiceSessionLease.findUniqueOrThrow({ where: { id: lease.leaseId } }))
            .toMatchObject({
                accountId: account.id, endedAt: expect.any(Date),
                providerUsage: {
                    inputTokens: 20, imageInputTokens: imageSent ? 4 : 0, cachedInputTokens: 3,
                    cachedImageInputTokens: imageSent ? 1 : 0, outputTokens: 6, llmUsageIncomplete: false,
                },
            }));
        if (hosted) {
            expect(lastCloseDuration).toBe(3);
            // The same server-minted lease reclaims its image offer and elapsed time.
            const resumed = new WebSocket(lease.endpointUrl, ["realtime", `openai-insecure-api-key.${lease.token}`]);
            socket = resumed;
            const reconnected = new Promise<(typeof events)[number]>((resolve, reject) => {
                resumed.addEventListener("message", event => resolve(JSON.parse(event.data)), { once: true });
                resumed.addEventListener("error", reject, { once: true });
            });
            const resumedFrame = await reconnected;
            expect(resumedFrame.type).toBe("session.created");
            expect(resumedFrame.session?.happier_image_tool_results).toBe(imageGranted ? true : undefined);
            expect(resumedFrame.session?.id).not.toBe(sessionId);
            sessionId = resumedFrame.session?.id;
            const depleted = new Promise<unknown>(resolve => resumed.addEventListener("close", resolve, { once: true }));
            vi.setSystemTime(lease.expiresAtMs);
            resumed.send(JSON.stringify({ type: "session.update", session: {} }));
            expect(await depleted).toMatchObject({ code: 4001, reason: "voice_balance_depleted" });
            await vi.waitFor(() => expect(lastCloseDuration).toBe(included));
        }
        const complete = (accountId: string) => post("/v1/voice/session/complete", accountId, {
            leaseId: lease.leaseId, providerConversationId: sessionId,
        });
        const refused = await complete(otherAccount.id);
        expect(refused.statusCode, refused.body).toBe(404);
        expect(refused.json()).toEqual({ ok: false, reason: "not_found" });
        const completed = await complete(account.id);
        expect(completed.statusCode, completed.body).toBe(200);
        const settlement = {
            ok: true,
            durationSeconds: hosted ? included : 3,
            fundingSplit: { monthlySeconds: hosted ? monthly : 3, packSeconds: pack },
        };
        const replay = await complete(account.id);
        expect(replay.statusCode, replay.body).toBe(200);
        expect.soft(completed.json(), "first completion").toEqual(settlement);
        expect.soft(replay.json(), "replayed completion").toEqual(settlement);
        const remaining = included - settlement.durationSeconds;
        expect(await balance()).toMatchObject({ remainingSeconds: remaining, packRemainingSeconds: Math.min(pack, remaining) });
        if (pack) {
            expect(await db.voicePackCreditEntry.findMany({
                where: { accountId: account.id, polarOrderId: null }, select: { seconds: true },
            })).toEqual([{ seconds: -pack }]);
        }
        if (hosted) {
            const next = await post("/v1/voice/token", account.id, {});
            expect([next.statusCode, next.json()]).toEqual([403, { allowed: false, reason: "voice_balance_depleted" }]);
        }
        const conversations = await db.voiceConversation.findMany({
            where: { leaseId: lease.leaseId }, select: { accountId: true, createdAt: true, providerUsage: true },
        });
        expect(conversations).toHaveLength(1);
        const [conversation] = conversations;
        expect(conversation!.accountId).toBe(account.id);
        const usage = hostedVoiceProviderUsageSchema.parse(conversation!.providerUsage);
        expect(usage.modelRequestCount).toBe(providerBodies.length);
        expect(usage.imageInputTokens).toBe(imageSent ? 4 : 0);
        expect(usage.llmUsageIncomplete).toBe(false);
        if (interrupted) {
            expect(usage.interruptedOutputTokens).toBeGreaterThan(0);
        } else {
            expect(usage.interruptedInputTokens ?? 0).toBe(0);
            expect(usage.interruptedOutputTokens ?? 0).toBe(0);
        }

        if (hosted) return;
        const operatorEnv = {
            HAPPIER_PLANS__CONFIG: "cloud",
            HAPPIER_COST_RATES__CONFIG: JSON.stringify({ v: 1, voice: {
                // Amplify the fixture's input cost so duplicate tokens change the rounded cents.
                inputPerMillionTokens: 10_000, cachedInputPerMillionTokens: 1_000,
                outputPerMillionTokens: 0, sttPerMinute: 0, ttsPerMillionCharacters: 0,
            }, storageUsdPerGiBMonth: 1 }),
        };
        await db.operatorCostRateVersion.deleteMany();
        expect(await seedOperatorCostRateV1(operatorEnv)).toBe(true);
        const day = conversation!.createdAt.toISOString().slice(0, 10);
        const nextDay = new Date(Date.parse(day) + 86_400_000).toISOString().slice(0, 10);
        const expectEconomics = async (measured: boolean) => {
            const { costs } = await readOperatorEconomicsPeriod(day, nextDay, account.id);
            expect(costs).toHaveLength(1);
            expect(costs[0]!.measuredMask & measuredVoice).toBe(measured ? measuredVoice : 0);
            if (!interrupted) expect(costs[0]!.voiceCents).toBe(17);
            return costs[0]!.voiceCents;
        };
        const voiceCents = await expectEconomics(false);
        await materializeDailyAccountCosts(operatorEnv, day);
        expect(await expectEconomics(!interrupted)).toBe(voiceCents);
        await inTx(tx => anonymizeAccountDailyCostsInTx(tx, account.id));
        const erased = await db.accountDailyCostRollup.findFirstOrThrow({ where: { accountId: { startsWith: "erased:" }, dayKey: day } });
        expect(erased.voiceCents).toBe(voiceCents);
        expect(erased.measuredMask & measuredVoice).toBe(interrupted ? 0 : measuredVoice);
    } finally {
        vi.useRealTimers();
        socket?.close();
        bridge?.close();
        vi.unstubAllGlobals();
        await internalApp.close();
        await app.close();
        await harness.close();
    }
});

it("requires a provider budget for a paid JSON catalog and enforces it across accounts", async () => {
    const harness = await createDatabaseIntegrationHarness({ tempDirPrefix: "voice-global-", env: {
        HAPPIER_FEATURE_VOICE__ENABLED: "true",
        HAPPIER_PLANS__CONFIG: JSON.stringify({ v: 1, graceDays: 90, plans: [paidVoicePlan], teams: null, supporter: null }),
        VOICE_MAX_SESSION_SECONDS: "60",
        VOICE_GLOBAL_MAX_MINUTES_PER_DAY: "2",
        VOICE_GLOBAL_PROVIDER_USD_PER_DAY_MAX: undefined,
        VOICE_PROVIDER_USD_PER_MINUTE: undefined,
        VOICE_BRIDGE_WS_URL: "ws://localhost/v1/realtime",
        VOICE_BRIDGE_SIGNING_SECRET: "test-signing",
        VOICE_BRIDGE_INTERNAL_SECRET: "test-internal",
    } });
    const app = createAuthenticatedTestApp();
    registerVoiceMintRoute(app, () => true);
    try {
        // Give this global census a UTC day of its own, without what the cases before it used.
        await db.voiceSessionLease.deleteMany();
        await db.voiceConversation.deleteMany();
        const now = new Date();
        now.setUTCDate(now.getUTCDate() + 2);
        now.setUTCHours(12, 0, 0, 0);
        vi.useFakeTimers({ toFake: ["Date"] });
        vi.setSystemTime(now);
        const accountData = { encryptionMode: "plain", plan: paidVoicePlan.id, planSource: "manual" } as const;
        const first = await db.account.create({ data: accountData });
        const second = await db.account.create({ data: accountData });
        const mint = (id: string) => app.inject({
            method: "POST", url: "/v1/voice/token", headers: { "x-test-user-id": id }, payload: {},
        });
        const unconfigured = await mint(first.id);
        expect(unconfigured.statusCode).toBe(503);
        expect(unconfigured.json()).toEqual({ allowed: false, reason: "misconfigured" });
        expect(await db.voiceSessionLease.count({ where: { accountId: first.id } })).toBe(0);

        vi.stubEnv("VOICE_GLOBAL_PROVIDER_USD_PER_DAY_MAX", "0.20");
        vi.stubEnv("VOICE_PROVIDER_USD_PER_MINUTE", "0.20");
        await db.voiceConversation.create({ data: {
            accountId: first.id, providerId: "elevenlabs_agents", providerConversationId: first.id,
            createdAt: now, startedAt: now, endedAt: now, durationSeconds: 37, grantedBy: "free",
            grantPeriodKey: resolveVoiceQuotaWindow(now).periodKey,
        } });
        const results = await Promise.all([mint(first.id), mint(second.id)]);
        const bodies = results.map(response => response.json());
        expect(results.map(response => response.statusCode).sort(), JSON.stringify(bodies)).toEqual([200, 503]);
        expect(bodies).toContainEqual(expect.objectContaining({ allowed: true, reservedSeconds: 23 }));
        expect(bodies).toContainEqual({ allowed: false, reason: "voice_global_cap_reached" });
    } finally {
        vi.unstubAllEnvs();
        vi.useRealTimers();
        await app.close();
        await harness.close();
    }
});
