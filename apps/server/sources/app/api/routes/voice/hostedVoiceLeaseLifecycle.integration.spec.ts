import fastifyRateLimit from "@fastify/rate-limit";
import { randomUUID } from "node:crypto";
import { emptyHostedVoiceProviderUsage, voiceHeartbeatGraceMs, voiceHeartbeatIntervalMs } from "@happier-dev/protocol/voice/hostedVoice";
import { expect, it, vi } from "vitest";
import { createAuthenticatedTestApp } from "@/app/api/testkit/sqliteFastify";
import { startVoiceBridgeInternalApi } from "@/app/api/voiceBridgeInternalApi";
import { createDatabaseIntegrationHarness } from "@/testkit/databaseIntegrationHarness";
import { db } from "@/storage/db";
import { eventRouter } from "@/app/events/connectionEventRouter";
import { inTx } from "@/storage/inTx";
import { reconcileVoicePackOrdersInTx } from "@/app/voice/voicePackLedger";
import { sweepHostedVoiceLeases } from "@/app/voice/hostedVoiceLeaseSweeper";
import { registerHomeEconomicsRoutes } from "@/app/economics/homeEconomicsRoutes";
import { measuredVoice, refreshPriorDayVoiceCosts } from "@/app/economics/operatorCosts";
import { readOperatorEconomicsPeriod } from "@/app/economics/operatorEconomicsRead";
import { voiceReconnectWindowMs } from "@/app/voice/hostedVoiceLeaseLifecycle";
import { hostedRealtimeBridgeProviderId } from "@/voice/providers/hostedRealtimeBridge";
import { registerVoiceBridgeLeaseRoutes } from "./registerVoiceBridgeLeaseRoutes";
import { voiceRoutes } from "./voiceRoutes";

it("keeps authenticated bridge callbacks off the public Voice listener", async () => {
    const harness = await createDatabaseIntegrationHarness({ tempDirPrefix: "voice-internal-listener-", env: {
        VOICE_BRIDGE_INTERNAL_SECRET: "fixture-internal-secret",
    } });
    const internal = await startVoiceBridgeInternalApi({ VOICE_BRIDGE_INTERNAL_PORT: "0", VOICE_BRIDGE_INTERNAL_SECRET: "fixture-internal-secret" });
    if (!internal) throw new Error("Internal listener did not start");
    const publicApi = createAuthenticatedTestApp();
    publicApi.register(fastifyRateLimit, { global: false });
    voiceRoutes(publicApi, () => false);
    try {
        const account = await db.account.create({ data: { encryptionMode: "plain" } });
        const lease = await db.voiceSessionLease.create({ data: {
            accountId: account.id, providerId: hostedRealtimeBridgeProviderId, periodKey: "2026-12",
            grantedBy: "free", reservedSeconds: 120, expiresAt: new Date(Date.now() + 120_000),
        } });
        const request = {
            method: "POST" as const, url: `/internal/voice/leases/${lease.id}/claim`,
            headers: { authorization: "Bearer fixture-internal-secret" }, payload: { sessionId: "bridge-session" },
        };
        const address = internal.server.address();
        if (!address || typeof address === "string") throw new Error("Expected TCP listener");
        const endpoint = `http://127.0.0.1:${address.port}${request.url}`;
        const send = (headers: Record<string, string>) => fetch(endpoint, { method: "POST",
            headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(request.payload) });
        expect((await send({})).status).toBe(401);
        const admitted = await send(request.headers);
        expect(admitted.status).toBe(200);
        expect(await admitted.json()).toMatchObject({ ok: true, reservedSeconds: 120, attestedDurationSeconds: 0 });
        expect((await publicApi.inject(request)).statusCode).toBe(404);
    } finally {
        await internal.close();
        await publicApi.close();
        await harness.close();
    }
});

it("fences reconnects and preserves cumulative provider usage only inside the recovery window", async () => {
    const harness = await createDatabaseIntegrationHarness({ tempDirPrefix: "voice-reconnect-", env: {
        VOICE_BRIDGE_INTERNAL_SECRET: "fixture-internal-secret",
    } });
    const app = createAuthenticatedTestApp();
    const wakeSweeper = vi.fn();
    registerVoiceBridgeLeaseRoutes(app, wakeSweeper);
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
        const account = await db.account.create({ data: { encryptionMode: "plain" } });
        const lease = await db.voiceSessionLease.create({ data: {
            accountId: account.id, providerId: hostedRealtimeBridgeProviderId, periodKey: "2026-12",
            grantedBy: "free", reservedSeconds: 120, expiresAt: new Date(Date.now() + 120_000),
        } });
        const post = (action: string, payload: object) => app.inject({ method: "POST",
            url: `/internal/voice/leases/${lease.id}/${action}`,
            headers: { authorization: "Bearer fixture-internal-secret" }, payload,
        });
        const initialTime = Date.now();
        const legacyUsage = { inputTokens: 100, outputTokens: 20, cachedInputTokens: 30,
            sttAudioBytes: 6400, ttsCharacters: 40, llmUsageIncomplete: false };
        const modalityUsage = { textInputTokens: 45, imageInputTokens: 30, audioInputTokens: 10,
            cachedTextInputTokens: 15, cachedImageInputTokens: 8, cachedAudioInputTokens: 2 };
        const providerUsage = { ...legacyUsage, ...modalityUsage };
        expect((await post("claim", { sessionId: "first" })).statusCode).toBe(200);
        expect((await post("claim", { sessionId: "competing" })).statusCode).toBe(409);
        vi.setSystemTime(initialTime + 15_000);
        expect((await post("heartbeat", { sessionId: "first", durationSeconds: 15, providerUsage })).statusCode).toBe(200);
        wakeSweeper.mockClear();
        const close = { sessionId: "first", durationSeconds: 15, providerUsage: legacyUsage,
            startedAtMs: initialTime, endedAtMs: Date.now() };
        expect((await post("close", close)).statusCode).toBe(200);
        expect(wakeSweeper).toHaveBeenCalledOnce();
        expect((await post("close", close)).statusCode).toBe(200);
        expect(wakeSweeper).toHaveBeenCalledOnce();
        vi.setSystemTime(initialTime + 16_000);
        const claims = await Promise.all([post("claim", { sessionId: "second" }), post("claim", { sessionId: "rival" })]);
        expect(claims.map(response => response.statusCode).sort()).toEqual([200, 409]);
        const reconnected = claims.find(response => response.statusCode === 200)!;
        const sessionId = claims[0].statusCode === 200 ? "second" : "rival";
        expect(reconnected.statusCode, reconnected.body).toBe(200);
        expect(reconnected.json()).toMatchObject({ attestedDurationSeconds: 15, providerUsage });
        await post("close", { sessionId: "first", durationSeconds: 120,
            providerUsage: { ...providerUsage, outputTokens: 999 }, startedAtMs: initialTime, endedAtMs: Date.now() });
        expect(await db.voiceSessionLease.findUniqueOrThrow({ where: { id: lease.id } }))
            .toMatchObject({ providerConversationId: sessionId, endedAt: null, attestedDurationSeconds: 15 });
        const invalidImageUsage = { ...providerUsage, inputTokens: 140, cachedInputTokens: 70,
            imageInputTokens: 10, cachedImageInputTokens: 50, outputTokens: 22 };
        expect((await post("heartbeat", { sessionId, durationSeconds: 15, providerUsage: invalidImageUsage })).statusCode).toBe(200);
        const retainedUsage = { ...providerUsage, inputTokens: 140, cachedInputTokens: 70, outputTokens: 22, llmUsageIncomplete: true };
        expect(await db.voiceSessionLease.findUniqueOrThrow({ where: { id: lease.id } }))
            .toMatchObject({ providerUsage: retainedUsage });
        const invalidAudioUsage = { ...providerUsage, inputTokens: 140, cachedInputTokens: 70,
            audioInputTokens: 5, cachedAudioInputTokens: 40 };
        expect((await post("heartbeat", { sessionId, durationSeconds: 15, providerUsage: invalidAudioUsage })).statusCode).toBe(200);
        expect(await db.voiceSessionLease.findUniqueOrThrow({ where: { id: lease.id } }))
            .toMatchObject({ providerUsage: retainedUsage });
        const resumedUsage = { ...providerUsage, inputTokens: 110, imageInputTokens: 40, outputTokens: 25, llmUsageIncomplete: true };
        expect((await post("heartbeat", { sessionId, durationSeconds: 15, providerUsage: resumedUsage })).statusCode).toBe(200);
        // A delayed report cannot regress counters or erase a known incomplete LLM usage record.
        expect((await post("heartbeat", { sessionId, durationSeconds: 15, providerUsage })).statusCode).toBe(200);
        expect(await db.voiceSessionLease.findUniqueOrThrow({ where: { id: lease.id } }))
            .toMatchObject({ providerUsage: { ...retainedUsage, imageInputTokens: 40, outputTokens: 25 } });
        expect((await post("close", { sessionId, durationSeconds: 16,
            startedAtMs: initialTime + 16_000, endedAtMs: Date.now() })).statusCode).toBe(200);
        expect(await db.voiceSessionLease.findUniqueOrThrow({ where: { id: lease.id } }))
            .toMatchObject({ providerUsage: { ...retainedUsage, imageInputTokens: 40, outputTokens: 25 } });
        vi.setSystemTime(Date.now() + 30_000);
        expect((await post("claim", { sessionId: "too-late" })).statusCode).toBe(404);
    } finally {
        vi.useRealTimers();
        await app.close();
        await harness.close();
    }
});

it.each([
    { managed: false, purpose: "conversation", supportsImageInput: true },
    { managed: true, purpose: "conversation", supportsImageInput: true },
    { managed: true, purpose: "dictation", supportsImageInput: undefined },
] as const)("keeps the $purpose image offer through a catalog change (managed at mint: $managed)", async ({
    managed, purpose, supportsImageInput,
}) => {
    const internalSecret = "fixture-internal-secret";
    const harness = await createDatabaseIntegrationHarness({ tempDirPrefix: "voice-image-admission-", env: {
        HAPPIER_FEATURE_VOICE__ENABLED: "true",
        HAPPIER_PLANS__CONFIG: managed ? "cloud" : undefined,
        VOICE_FREE_MINUTES_PER_MONTH: "2",
        VOICE_BRIDGE_WS_URL: "ws://localhost:9999/v1/realtime",
        VOICE_BRIDGE_SIGNING_SECRET: "fixture-signing-secret",
        VOICE_BRIDGE_INTERNAL_SECRET: internalSecret,
        VOICE_GLOBAL_PROVIDER_USD_PER_DAY_MAX: "10",
        VOICE_PROVIDER_USD_PER_MINUTE: "0.1",
    } });
    const app = createAuthenticatedTestApp();
    app.register(fastifyRateLimit, { global: false });
    voiceRoutes(app, () => true);
    registerVoiceBridgeLeaseRoutes(app);
    try {
        const account = await db.account.create({ data: {
            encryptionMode: "plain", ...(managed ? { plan: "plus", planSource: "manual" } : {}),
        } });
        const minted = await app.inject({ method: "POST", url: "/v1/voice/token",
            headers: { "x-test-user-id": account.id }, payload: { purpose } });
        expect(minted.statusCode, minted.body).toBe(200);
        const { leaseId } = minted.json();
        const post = (action: string, payload: object) => app.inject({ method: "POST",
            url: `/internal/voice/leases/${leaseId}/${action}`,
            headers: { authorization: `Bearer ${internalSecret}` }, payload,
        });
        const changeCatalog = () => harness.resetEnv({ HAPPIER_PLANS__CONFIG: managed ? undefined : "cloud" });
        if (!managed) changeCatalog();
        const first = await post("claim", { sessionId: "first" });
        expect(first.statusCode, first.body).toBe(200);
        expect(first.json().supportsImageInput).toBe(supportsImageInput);
        const now = Date.now();
        expect((await post("close", { sessionId: "first", durationSeconds: 1, startedAtMs: now - 1_000, endedAtMs: now })).statusCode).toBe(200);
        if (managed) changeCatalog();
        const resumed = await post("claim", { sessionId: "resumed" });
        expect(resumed.statusCode, resumed.body).toBe(200);
        expect(resumed.json().supportsImageInput).toBe(supportsImageInput);
    } finally {
        await app.close();
        await harness.close();
    }
});

it("keeps a call whose Home heard nothing for 60 seconds and ends one after the grace", async () => {
    const harness = await createDatabaseIntegrationHarness({ tempDirPrefix: "voice-home-restart-", env: {
        VOICE_BRIDGE_INTERNAL_SECRET: "fixture-internal-secret",
    } });
    vi.useFakeTimers({ toFake: ["Date"] });
    const app = createAuthenticatedTestApp();
    registerVoiceBridgeLeaseRoutes(app);
    try {
        const account = await db.account.create({ data: { encryptionMode: "plain" } });
        const startedAt = Date.now();
        const { id } = await db.voiceSessionLease.create({ data: {
            accountId: account.id, providerId: hostedRealtimeBridgeProviderId, periodKey: "2026-12",
            providerBindingNonce: "home-restart", providerConversationId: "running",
            claimedAt: new Date(startedAt), lastHeartbeatAt: new Date(startedAt), attestedDurationSeconds: 0,
            grantedBy: "free", reservedSeconds: 600, expiresAt: new Date(startedAt + 600_000),
        } });
        const heartbeat = async (durationSeconds: number) => (await app.inject({ method: "POST",
            url: `/internal/voice/leases/${id}/heartbeat`,
            headers: { authorization: "Bearer fixture-internal-secret" },
            payload: { sessionId: "running", durationSeconds },
        })).statusCode;
        const row = () => db.voiceSessionLease.findUniqueOrThrow({ where: { id } });

        // A starting Home sweeps before the bridge can report again.
        vi.setSystemTime(startedAt + 60_000);
        await sweepHostedVoiceLeases();
        expect(await heartbeat(60)).toBe(200);
        expect(await row()).toMatchObject({ endedAt: null, attestedDurationSeconds: 60 });

        // The silent time after the last report is not charged.
        vi.setSystemTime(startedAt + 60_000 + voiceHeartbeatGraceMs);
        await sweepHostedVoiceLeases();
        expect(await heartbeat(135)).toBe(404);
        expect(await row()).toMatchObject({
            endedAt: new Date(startedAt + 60_000 + voiceHeartbeatGraceMs), attestedDurationSeconds: 60,
        });
    } finally {
        vi.useRealTimers();
        await app.close();
        await harness.close();
    }
});

it("sweeps a lost close, admits one fenced reconnect, then settles unattended usage", async () => {
    const harness = await createDatabaseIntegrationHarness({ tempDirPrefix: "voice-sweeper-", env: {
        VOICE_BRIDGE_INTERNAL_SECRET: "fixture-internal-secret",
    } });
    vi.useFakeTimers({ toFake: ["Date"] });
    let app: Awaited<ReturnType<typeof startVoiceBridgeInternalApi>> = null;
    try {
        const account = await db.account.create({ data: { encryptionMode: "plain" } });
        const initialTime = Date.now();
        const lease = await db.voiceSessionLease.create({ data: {
            accountId: account.id, providerId: hostedRealtimeBridgeProviderId, periodKey: "2026-12",
            providerBindingNonce: "sweeper-binding", providerConversationId: "abandoned",
            claimedAt: new Date(initialTime), attestedDurationSeconds: 15,
            grantedBy: "free", reservedSeconds: 120, expiresAt: new Date(initialTime + 240_000),
        } });
        vi.setSystemTime(initialTime + voiceHeartbeatGraceMs);
        const callbacksBeforeSweep = createAuthenticatedTestApp();
        registerVoiceBridgeLeaseRoutes(callbacksBeforeSweep);
        try {
            expect((await callbacksBeforeSweep.inject({ method: "POST",
                url: `/internal/voice/leases/${lease.id}/heartbeat`,
                headers: { authorization: "Bearer fixture-internal-secret" },
                payload: { sessionId: "abandoned", durationSeconds: 30 },
            })).statusCode).toBe(404);
        } finally { await callbacksBeforeSweep.close(); }
        await sweepHostedVoiceLeases();
        app = await startVoiceBridgeInternalApi({ VOICE_BRIDGE_INTERNAL_PORT: "0", VOICE_BRIDGE_INTERNAL_SECRET: "fixture-internal-secret" });
        if (!app) throw new Error("Internal listener did not start");
        await vi.waitFor(async () => expect(await db.voiceSessionLease.findUniqueOrThrow({ where: { id: lease.id } }))
            .toMatchObject({ endedAt: new Date(initialTime + voiceHeartbeatGraceMs) }));
        const internal = app;
        const post = (action: string, payload: object) => internal.inject({ method: "POST",
            url: `/internal/voice/leases/${lease.id}/${action}`,
            headers: { authorization: "Bearer fixture-internal-secret" }, payload,
        });
        expect((await post("heartbeat", { sessionId: "abandoned", durationSeconds: 20 })).statusCode).toBe(404);
        expect((await post("claim", { sessionId: "recovered" })).statusCode).toBe(200);
        expect((await post("heartbeat", { sessionId: "abandoned", durationSeconds: 30 })).statusCode).toBe(404);
        const { lastHeartbeatAt } = await db.voiceSessionLease.findUniqueOrThrow({ where: { id: lease.id } });
        expect(lastHeartbeatAt).toBeInstanceOf(Date);
        const afterRecovery = new Date(lastHeartbeatAt!.getTime() + voiceHeartbeatGraceMs + voiceReconnectWindowMs);
        vi.setSystemTime(afterRecovery);
        await sweepHostedVoiceLeases(afterRecovery);
        await vi.waitFor(async () => expect(await db.voiceConversation.findUnique({ where: { leaseId: lease.id } }))
            .toMatchObject({ durationSeconds: 15, providerConversationId: "recovered" }));
        expect((await post("claim", { sessionId: "settled" })).statusCode).toBe(404);
        vi.setSystemTime(initialTime + 240_000);
        await sweepHostedVoiceLeases();
        expect(await db.voiceConversation.count({ where: { leaseId: lease.id } })).toBe(1);
    } finally {
        await app?.close();
        vi.useRealTimers();
        await harness.close();
    }
});

it("moves a person's running call to their other device, counted once, and never touches or reveals another person's", async () => {
    const harness = await createDatabaseIntegrationHarness({ tempDirPrefix: "voice-move-here-", env: {
        HAPPIER_FEATURE_VOICE__ENABLED: "true",
        VOICE_FREE_MINUTES_PER_MONTH: "10",
        VOICE_MAX_SESSION_SECONDS: "120",
        VOICE_BRIDGE_WS_URL: "ws://localhost/v1/realtime",
        VOICE_BRIDGE_SIGNING_SECRET: "fixture-signing-secret",
        VOICE_BRIDGE_INTERNAL_SECRET: "fixture-internal-secret",
    } });
    const app = createAuthenticatedTestApp();
    app.register(fastifyRateLimit, { global: false });
    voiceRoutes(app, () => true);
    const internalApp = createAuthenticatedTestApp();
    registerVoiceBridgeLeaseRoutes(internalApp);
    vi.useFakeTimers({ toFake: ["Date"] });
    const startedAt = new Date("2026-12-12T12:00:00Z").getTime();
    vi.setSystemTime(startedAt);
    const wakes: unknown[] = [];
    // Capture the Socket.IO adapter boundary, keeping the real room selection.
    eventRouter.setIo({ to: room => ({
        emit: (event, payload) => {
            if (event === "ephemeral" && (payload as { type?: string }).type === "hosted-voice-conversation-changed") wakes.push(room);
        },
        disconnectSockets: () => {},
    }) });
    try {
        const [person, other, idle] = await Promise.all([1, 2, 3].map(() => db.account.create({ data: { encryptionMode: "plain" } })));
        const mint = (accountId: string) => app.inject({ method: "POST", url: "/v1/voice/token",
            headers: { "x-test-user-id": accountId }, payload: {} });
        const moveHere = (accountId: string) => app.inject({ method: "POST", url: "/v1/voice/session/release",
            headers: { "x-test-user-id": accountId }, payload: { endRunning: true } });
        const bridge = (leaseId: string, action: string, payload: object) => internalApp.inject({ method: "POST",
            url: `/internal/voice/leases/${leaseId}/${action}`,
            headers: { authorization: "Bearer fixture-internal-secret" }, payload });
        const settled = (leaseId: string) => db.voiceConversation.findMany({ where: { leaseId }, select: { durationSeconds: true } });
        const startCall = async (accountId: string, sessionId: string) => {
            const minted = await mint(accountId);
            expect(minted.statusCode, minted.body).toBe(200);
            const { leaseId } = minted.json() as { leaseId: string };
            expect((await bridge(leaseId, "claim", { sessionId })).statusCode).toBe(200);
            return leaseId;
        };
        const running = async (accountId: string) => {
            const response = await app.inject({ method: "GET", url: "/v1/voice/balance", headers: { "x-test-user-id": accountId } });
            expect(response.statusCode).toBe(200);
            return response.json().hasRunningConversation;
        };
        const personRoom = `user-scoped:${person.id}`;
        expect(await running(person.id)).toBe(false);
        const phone = await startCall(person.id, "phone");
        expect(wakes.splice(0)).toEqual([personRoom]);
        expect(await running(person.id)).toBe(true);
        expect(await running(other.id)).toBe(false);
        const stranger = await startCall(other.id, "stranger");
        expect(wakes.splice(0)).toEqual([`user-scoped:${other.id}`]);
        vi.setSystemTime(startedAt + 10_000);
        expect((await bridge(phone, "heartbeat", { sessionId: "phone", durationSeconds: 10 })).statusCode).toBe(200);
        vi.setSystemTime(startedAt + 14_000);
        const refused = await mint(person.id);
        expect([refused.statusCode, refused.json()]).toEqual([429, { allowed: false, reason: "too_many_sessions" }]);

        // Somebody without a call gets the same answer as somebody whose call ended.
        const nothingToMove = await moveHere(idle.id);
        expect([nothingToMove.statusCode, nothingToMove.json()]).toEqual([200, { ok: true }]);
        expect(await settled(phone)).toEqual([]);

        // An ending that cannot be saved is reported, and the call goes on.
        const transaction = db.$transaction;
        db.$transaction = (() => Promise.reject(new Error("fixture database refused the write"))) as typeof transaction;
        try {
            expect((await moveHere(person.id)).statusCode).toBe(503);
        } finally { db.$transaction = transaction; }
        expect((await bridge(phone, "heartbeat", { sessionId: "phone", durationSeconds: 10 })).statusCode).toBe(200);
        vi.setSystemTime(startedAt + 18_000);

        const moved = await moveHere(person.id);
        expect([moved.statusCode, moved.json()]).toEqual([200, { ok: true }]);
        // Reported seconds plus the time since that report, so moving is never a way around the minutes.
        expect(await settled(phone)).toEqual([{ durationSeconds: 14 }]);
        expect(wakes.splice(0)).toEqual([personRoom]);
        expect(await running(person.id)).toBe(false);
        expect(await running(other.id)).toBe(true);
        const desktop = await startCall(person.id, "desktop");
        expect(desktop).not.toBe(phone);

        // The first device's carrier learns at its next report, and cannot come back or be counted again.
        expect((await bridge(phone, "heartbeat", { sessionId: "phone", durationSeconds: 25 })).statusCode).toBe(404);
        // The day's costs were already figured when the last counters arrive with the late close.
        const costEnv = { HAPPIER_PLANS__CONFIG: "cloud", HAPPIER_COST_RATES__CONFIG: JSON.stringify({ v: 1, voice: {
            inputPerMillionTokens: 0, cachedInputPerMillionTokens: 0, outputPerMillionTokens: 0, sttPerMinute: 0,
            ttsPerMillionCharacters: 100_000 }, storageUsdPerGiBMonth: 0 }) };
        const { createdAt } = await db.voiceConversation.findFirstOrThrow({ where: { leaseId: phone } });
        const callDay = createdAt.toISOString().slice(0, 10);
        const dayAfter = new Date(Date.parse(callDay) + 86_400_000).toISOString().slice(0, 10);
        const voiceCents = async () => (await readOperatorEconomicsPeriod(callDay, dayAfter, person.id)).costs.map(cost => cost.voiceCents);
        await refreshPriorDayVoiceCosts(costEnv, callDay);
        expect(await voiceCents()).toEqual([0]);
        const used = { inputTokens: 900, outputTokens: 40, cachedInputTokens: 0, sttAudioBytes: 480_000, ttsCharacters: 120, llmUsageIncomplete: false };
        const close = (providerUsage: typeof used) => bridge(phone, "close", {
            sessionId: "phone", durationSeconds: 25, startedAtMs: startedAt, endedAtMs: Date.now(), providerUsage,
        });
        expect((await close(used)).statusCode).toBe(200);
        // What the first device's call used since its last report still counts as cost, once.
        expect(await db.voiceConversation.findMany({ where: { leaseId: phone }, select: { providerUsage: true } })).toEqual([{ providerUsage: used }]);
        expect(await voiceCents()).toEqual([1200]);
        await refreshPriorDayVoiceCosts(costEnv, callDay);
        const rollup = () => db.accountDailyCostRollup.findMany({
            where: { accountId: person.id }, select: { voiceCents: true, voiceConversationCount: true },
        });
        expect(await rollup()).toEqual([{ voiceCents: 1200, voiceConversationCount: 1 }]);
        for (const providerUsage of [used, { ...used, ttsCharacters: 0 }]) {
            expect((await close(providerUsage)).statusCode).toBe(200);
            expect(await rollup()).toEqual([{ voiceCents: 1200, voiceConversationCount: 1 }]);
        }
        expect((await bridge(phone, "claim", { sessionId: "phone-again" })).statusCode).toBe(404);
        expect(await settled(phone)).toEqual([{ durationSeconds: 14 }]);
        expect(await settled(stranger)).toEqual([]);
        expect((await bridge(stranger, "heartbeat", { sessionId: "stranger", durationSeconds: 18 })).statusCode).toBe(200);

        // A device that missed its report is counted by what it last reported, as when nobody moves the call.
        vi.setSystemTime(startedAt + 18_000 + voiceHeartbeatIntervalMs + 1_000);
        expect((await moveHere(person.id)).statusCode).toBe(200);
        expect(await settled(desktop)).toEqual([{ durationSeconds: 0 }]);
        wakes.length = 0;
        const endedNormally = await startCall(person.id, "normal-close");
        expect(wakes.splice(0)).toEqual([personRoom]);
        expect((await bridge(endedNormally, "close", { sessionId: "normal-close", durationSeconds: 0,
            startedAtMs: Date.now(), endedAtMs: Date.now() })).statusCode).toBe(200);
        expect(wakes.splice(0)).toEqual([personRoom]);
        expect(await running(person.id)).toBe(false);

        vi.setSystemTime(Date.now() + voiceReconnectWindowMs + 1);
        await sweepHostedVoiceLeases();
        const lost = await startCall(person.id, "lost-bridge");
        expect(wakes.splice(0)).toContain(personRoom);
        expect(await running(person.id)).toBe(true);
        vi.setSystemTime(Date.now() + voiceHeartbeatGraceMs + 1);
        await sweepHostedVoiceLeases();
        expect(wakes.splice(0)).toContain(personRoom);
        expect(await running(person.id)).toBe(false);
        expect((await bridge(lost, "heartbeat", { sessionId: "lost-bridge", durationSeconds: 0 })).statusCode).toBe(404);
    } finally {
        eventRouter.clearIo();
        vi.useRealTimers();
        await internalApp.close();
        await app.close();
        await harness.close();
    }
});

it("reports a swept call’s request count as unknown until its socket supplies final usage", async () => {
    const harness = await createDatabaseIntegrationHarness({ tempDirPrefix: "voice-swept-cost-", env: {
        HAPPIER_FEATURE_VOICE__ENABLED: "true",
        VOICE_FREE_MINUTES_PER_MONTH: "1",
        VOICE_MAX_SESSION_SECONDS: "120",
        VOICE_BRIDGE_WS_URL: "ws://localhost/v1/realtime",
        VOICE_BRIDGE_SIGNING_SECRET: "fixture-signing-secret",
        VOICE_BRIDGE_INTERNAL_SECRET: "fixture-internal-secret",
    } });
    const app = createAuthenticatedTestApp();
    app.register(fastifyRateLimit, { global: false });
    voiceRoutes(app, () => true);
    registerHomeEconomicsRoutes(app, { HAPPIER_PLANS__CONFIG: "cloud" });
    registerVoiceBridgeLeaseRoutes(app);
    vi.useFakeTimers({ toFake: ["Date"] });
    const startedAt = Date.parse("2026-12-12T12:00:00Z");
    vi.setSystemTime(startedAt);
    try {
        const { id: accountId } = await db.account.create({ data: { encryptionMode: "plain" } });
        const { id: ownerId } = await db.account.create({ data: { encryptionMode: "plain", homeRole: "owner" } });
        const headers = { "x-test-user-id": accountId };
        await inTx(tx => reconcileVoicePackOrdersInTx(tx, accountId, [{ id: randomUUID(), grantSeconds: 60, refund: null }]));
        const balance = async () => {
            const response = await app.inject({ method: "GET", url: "/v1/voice/balance", headers });
            expect(response.statusCode, response.body).toBe(200);
            return response.json();
        };
        const before = await balance();
        expect(before).toMatchObject({ remainingSeconds: 120, monthlyIncludedSeconds: 60, packRemainingSeconds: 60 });
        const mint = await app.inject({ method: "POST", url: "/v1/voice/token", headers, payload: {} });
        expect(mint.statusCode, mint.body).toBe(200);
        expect(mint.json()).toMatchObject({ reservedSeconds: 120 });
        const { leaseId } = mint.json();
        const post = (action: string, payload: object) => app.inject({ method: "POST",
            url: `/internal/voice/leases/${leaseId}/${action}`,
            headers: { authorization: "Bearer fixture-internal-secret" }, payload,
        });
        const sessionId = "socket";
        const claim = await post("claim", { sessionId });
        expect(claim.statusCode, claim.body).toBe(200);
        const { providerUsage } = claim.json();
        expect(providerUsage.modelRequestCount).toBe(0);
        expect((await post("heartbeat", { sessionId, durationSeconds: 0, billableForMs: 120_000, providerUsage })).statusCode).toBe(200);
        // The socket disappears with its final report still outstanding.
        vi.setSystemTime(Date.now() + voiceHeartbeatGraceMs + voiceReconnectWindowMs);
        await sweepHostedVoiceLeases();
        const call = () => db.voiceConversation.findUniqueOrThrow({ where: { leaseId } });
        const { id: voiceConversationId, createdAt } = await call();
        const dayKey = createdAt.toISOString().slice(0, 10);
        const toDay = new Date(Date.parse(dayKey) + 86_400_000).toISOString().slice(0, 10);
        const economics = async () => {
            const response = await app.inject({
                method: "POST", url: "/v1/home/economics/period", headers: { "x-test-user-id": ownerId },
                payload: { fromDay: dayKey, toDay, accountId, voiceConversationId },
            });
            expect(response.statusCode, response.body).toBe(200);
            return response.json();
        };
        const expectSettlement = async () => {
            expect(await call()).toMatchObject({ durationSeconds: 0, billedUnits: 0 });
            expect(await db.voicePackCreditEntry.findUnique({ where: { key: `voice:lease:${leaseId}` } })).toBeNull();
            expect(await balance()).toEqual(before);
        };
        const costEnv = { HAPPIER_PLANS__CONFIG: "cloud", HAPPIER_COST_RATES__CONFIG: JSON.stringify({ v: 1, voice: {
            inputPerMillionTokens: 2, cachedInputPerMillionTokens: 0.5, outputPerMillionTokens: 8,
            sttPerMinute: 0.2, ttsPerMillionCharacters: 10 }, storageUsdPerGiBMonth: 0 }) };
        const rollup = () => db.accountDailyCostRollup.findUniqueOrThrow({ where: { accountId_dayKey: { accountId, dayKey } } });
        const close = (socket: string) => post("close", {
            sessionId: socket, durationSeconds: 16, providerUsage, startedAtMs: startedAt, endedAtMs: startedAt + 16_000,
        });
        await refreshPriorDayVoiceCosts(costEnv, dayKey);
        expect((await rollup()).measuredMask & measuredVoice).toBe(0);
        await expectSettlement();
        expect(await economics()).toMatchObject({ voiceConversation: { modelRequestCount: null } });
        expect((await close("other-socket")).statusCode).toBe(404);
        expect((await rollup()).measuredMask & measuredVoice).toBe(0);
        expect((await close(sessionId)).statusCode).toBe(200);
        await refreshPriorDayVoiceCosts(costEnv, dayKey);
        const final = await rollup();
        expect(final.voiceCents).toBe(0);
        expect(final.measuredMask & measuredVoice).toBe(measuredVoice);
        expect(await economics()).toMatchObject({ voiceConversation: { modelRequestCount: 0 } });
        await expectSettlement();
    } finally {
        vi.useRealTimers();
        await app.close();
        await harness.close();
    }
});

it.each(["no report", "heartbeat only", "final report"] as const)(
    "charges a reconnected lease once and measures cost only with both final reports (first socket: %s)", async firstReport => {
    const harness = await createDatabaseIntegrationHarness({ tempDirPrefix: "voice-reconnected-cost-", env: {
        HAPPIER_FEATURE_VOICE__ENABLED: "true",
        VOICE_FREE_MINUTES_PER_MONTH: "10",
        VOICE_MAX_SESSION_SECONDS: "240",
        VOICE_BRIDGE_WS_URL: "ws://localhost/v1/realtime",
        VOICE_BRIDGE_SIGNING_SECRET: "fixture-signing-secret",
        VOICE_BRIDGE_INTERNAL_SECRET: "fixture-internal-secret",
    } });
    const app = createAuthenticatedTestApp();
    app.register(fastifyRateLimit, { global: false });
    voiceRoutes(app, () => true);
    const bridge = createAuthenticatedTestApp();
    registerVoiceBridgeLeaseRoutes(bridge);
    vi.useFakeTimers({ toFake: ["Date"] });
    const startedAtMs = Date.parse("2026-12-12T12:00:00Z");
    // The cases share one database where the contract runs on Postgres.
    const [first, replacement] = [`first-${randomUUID()}`, `replacement-${randomUUID()}`];
    vi.setSystemTime(startedAtMs);
    try {
        const { id: accountId } = await db.account.create({ data: { encryptionMode: "plain" } });
        const headers = { "x-test-user-id": accountId };
        const balance = async () => (await app.inject({ method: "GET", url: "/v1/voice/balance", headers })).json();
        expect(await balance()).toMatchObject({ remainingSeconds: 600 });
        const mint = await app.inject({ method: "POST", url: "/v1/voice/token", headers, payload: {} });
        expect(mint.statusCode, mint.body).toBe(200);
        const { leaseId } = mint.json() as { leaseId: string };
        const post = (action: string, payload: object) => bridge.inject({ method: "POST",
            url: `/internal/voice/leases/${leaseId}/${action}`,
            headers: { authorization: "Bearer fixture-internal-secret" }, payload,
        });
        expect((await post("claim", { sessionId: first })).statusCode).toBe(200);
        const firstDuration = firstReport === "no report" ? 0 : voiceHeartbeatIntervalMs / 1000;
        const firstUsage = { ...emptyHostedVoiceProviderUsage, ttsCharacters: 100 };
        if (firstReport !== "no report") {
            vi.setSystemTime(startedAtMs + voiceHeartbeatIntervalMs);
            expect((await post("heartbeat", {
                sessionId: first, durationSeconds: firstDuration, providerUsage: firstUsage,
            })).statusCode).toBe(200);
        }
        if (firstReport === "final report") {
            expect((await post("close", {
                sessionId: first, durationSeconds: firstDuration, startedAtMs, endedAtMs: Date.now(), providerUsage: firstUsage,
            })).statusCode).toBe(200);
        } else {
            vi.setSystemTime(Date.now() + voiceHeartbeatGraceMs);
        }
        await sweepHostedVoiceLeases();
        const claim = await post("claim", { sessionId: replacement });
        expect(claim.statusCode, claim.body).toBe(200);
        const providerUsage = firstReport === "no report" ? emptyHostedVoiceProviderUsage : firstUsage;
        expect(claim.json()).toMatchObject({ attestedDurationSeconds: firstDuration, providerUsage });
        const replacementStartedAt = Date.now();
        const billedSeconds = firstDuration + 5;
        vi.setSystemTime(replacementStartedAt + 3_000);
        expect((await post("heartbeat", { sessionId: replacement, durationSeconds: firstDuration + 3,
            billableForMs: 2000, providerUsage: { ...providerUsage, ttsCharacters: 150 } })).statusCode).toBe(200);
        vi.setSystemTime(replacementStartedAt + 5_000);
        expect((await post("close", {
            sessionId: replacement, durationSeconds: billedSeconds, startedAtMs: replacementStartedAt, endedAtMs: Date.now(),
            providerUsage: { ...providerUsage, ttsCharacters: 200 },
        })).statusCode).toBe(200);
        const completed = await app.inject({ method: "POST", url: "/v1/voice/session/complete", headers,
            payload: { leaseId, providerConversationId: replacement } });
        expect(completed.statusCode, completed.body).toBe(200);
        expect(completed.json()).toMatchObject({ ok: true, durationSeconds: billedSeconds });
        const remainingSeconds = 600 - billedSeconds;
        expect(await balance()).toMatchObject({ remainingSeconds });
        const call = () => db.voiceConversation.findUniqueOrThrow({ where: { leaseId } });
        const settled = await call();
        expect((await post("close", {
            sessionId: first, durationSeconds: firstDuration + 1, startedAtMs, endedAtMs: replacementStartedAt,
            providerUsage: { ...firstUsage, ttsCharacters: 500 },
        })).statusCode).toBe(404);
        expect(await balance()).toMatchObject({ remainingSeconds });
        expect(await db.voiceConversation.findMany({ where: { accountId },
            select: { leaseId: true, billedUnits: true } })).toEqual([{ leaseId, billedUnits: billedSeconds }]);
        expect((await call()).providerUsage).toEqual(settled.providerUsage);

        const { createdAt } = settled;
        const dayKey = createdAt.toISOString().slice(0, 10);
        const dayAfter = new Date(Date.parse(dayKey) + 86_400_000).toISOString().slice(0, 10);
        await refreshPriorDayVoiceCosts({ HAPPIER_PLANS__CONFIG: "cloud", HAPPIER_COST_RATES__CONFIG: JSON.stringify({ v: 1, voice: {
            inputPerMillionTokens: 0, cachedInputPerMillionTokens: 0, outputPerMillionTokens: 0, sttPerMinute: 0,
            ttsPerMillionCharacters: 100_000 }, storageUsdPerGiBMonth: 0 }) }, dayKey);
        const { costs } = await readOperatorEconomicsPeriod(dayKey, dayAfter, accountId);
        expect(costs.map(cost => [cost.voiceCents, cost.measuredMask & measuredVoice]))
            .toEqual([[2000, firstReport === "final report" ? measuredVoice : 0]]);
    } finally {
        vi.useRealTimers();
        await bridge.close();
        await app.close();
        await harness.close();
    }
});

it("holds a stale unsettled reservation against monthly and Pack credit until settlement releases the unused part", async () => {
    const harness = await createDatabaseIntegrationHarness({ tempDirPrefix: "voice-stale-hold-", env: {
        HAPPIER_FEATURE_VOICE__ENABLED: "true",
        VOICE_FREE_MINUTES_PER_MONTH: "1",
        VOICE_MAX_SESSION_SECONDS: "120",
        VOICE_BRIDGE_WS_URL: "ws://localhost/v1/realtime",
        VOICE_BRIDGE_SIGNING_SECRET: "fixture-signing-secret",
        VOICE_BRIDGE_INTERNAL_SECRET: "fixture-internal-secret",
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
        await inTx(tx => reconcileVoicePackOrdersInTx(tx, account.id, [{ id: randomUUID(), grantSeconds: 60, refund: null }]));
        const balance = async () => (await app.inject({ method: "GET", url: "/v1/voice/balance", headers })).json();
        const mint = async () => {
            const response = await app.inject({ method: "POST", url: "/v1/voice/token", headers, payload: {} });
            expect(response.statusCode, response.body).toBe(200);
            return response.json() as { leaseId: string; reservedSeconds: number; expiresAtMs: number };
        };
        const callbacks = (leaseId: string) => (action: string, payload: object) => internalApp.inject({
            method: "POST", url: `/internal/voice/leases/${leaseId}/${action}`,
            headers: { authorization: "Bearer fixture-internal-secret" }, payload,
        });
        const complete = async (leaseId: string, providerConversationId: string) => (await app.inject({
            method: "POST", url: "/v1/voice/session/complete", headers, payload: { leaseId, providerConversationId },
        })).json();
        expect(await balance()).toMatchObject({ remainingSeconds: 120, packRemainingSeconds: 60 });

        // 60 monthly + 60 Pack seconds are reserved in full at admission.
        const stale = await mint();
        expect(stale.reservedSeconds).toBe(120);
        const staleCallback = callbacks(stale.leaseId);
        const startedAtMs = Date.now();
        expect((await staleCallback("claim", { sessionId: "stale-bridge" })).statusCode).toBe(200);
        vi.setSystemTime(startedAtMs + 10_000);
        expect((await staleCallback("heartbeat", { sessionId: "stale-bridge", durationSeconds: 10 })).statusCode).toBe(200);
        expect(await balance()).toMatchObject({ remainingSeconds: 0, packRemainingSeconds: 0 });

        // Past expiry and heartbeat grace, with no close and no sweep, the bridge can still report.
        vi.setSystemTime(stale.expiresAtMs + voiceHeartbeatGraceMs + 1_000);
        expect(await balance()).toMatchObject({ remainingSeconds: 0, packRemainingSeconds: 0 });
        expect((await staleCallback("close", { sessionId: "stale-bridge", durationSeconds: 75,
            startedAtMs, endedAtMs: Date.now() })).statusCode).toBe(200);
        expect(await balance()).toMatchObject({ remainingSeconds: 0, packRemainingSeconds: 0 });

        // Settlement releases exactly the 45 unused seconds, from Pack after the monthly 60.
        expect(await complete(stale.leaseId, "stale-bridge")).toMatchObject({ ok: true, durationSeconds: 75 });
        expect(await balance()).toMatchObject({ remainingSeconds: 45, packRemainingSeconds: 45 });
        expect(await db.voicePackCreditEntry.findUnique({ where: { key: `voice:lease:${stale.leaseId}` } }))
            .toMatchObject({ seconds: -15 });

        // A final attestation above the reservation settles at the reservation.
        const capped = await mint();
        expect(capped.reservedSeconds).toBe(45);
        const cappedCallback = callbacks(capped.leaseId);
        const cappedStartedAtMs = Date.now();
        expect((await cappedCallback("claim", { sessionId: "capped-bridge" })).statusCode).toBe(200);
        vi.setSystemTime(capped.expiresAtMs);
        expect((await cappedCallback("close", { sessionId: "capped-bridge", durationSeconds: 9_999,
            startedAtMs: cappedStartedAtMs, endedAtMs: Date.now() })).statusCode).toBe(200);
        expect(await complete(capped.leaseId, "capped-bridge")).toMatchObject({ ok: true, durationSeconds: 45 });
        expect(await balance()).toMatchObject({ remainingSeconds: 0, packRemainingSeconds: 0 });
    } finally {
        vi.useRealTimers();
        await internalApp.close();
        await app.close();
        await harness.close();
    }
});
