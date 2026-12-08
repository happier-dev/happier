import { voiceHeartbeatGraceMs } from "@happier-dev/protocol/voice/hostedVoice";
import { expect, it, vi } from "vitest";
import { createAuthenticatedTestApp } from "@/app/api/testkit/sqliteFastify";
import { createDatabaseIntegrationHarness } from "@/testkit/databaseIntegrationHarness";
import { db } from "@/storage/db";
import { sweepHostedVoiceLeases } from "@/app/voice/hostedVoiceLeaseSweeper";
import { voiceReconnectWindowMs } from "@/app/voice/hostedVoiceLeaseLifecycle";
import { hostedRealtimeBridgeProviderId } from "@/voice/providers/hostedRealtimeBridge";
import { registerVoiceBridgeLeaseRoutes } from "./registerVoiceBridgeLeaseRoutes";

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
        const providerUsage = { inputTokens: 100, outputTokens: 20, cachedInputTokens: 30,
            sttAudioBytes: 6400, ttsCharacters: 40, llmUsageIncomplete: false };
        expect((await post("claim", { sessionId: "first" })).statusCode).toBe(200);
        expect((await post("claim", { sessionId: "competing" })).statusCode).toBe(409);
        vi.setSystemTime(initialTime + 15_000);
        expect((await post("heartbeat", { sessionId: "first", durationSeconds: 15, providerUsage })).statusCode).toBe(200);
        wakeSweeper.mockClear();
        const close = { sessionId: "first", durationSeconds: 15, providerUsage, startedAtMs: initialTime, endedAtMs: Date.now() };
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
        await post("heartbeat", { sessionId, durationSeconds: 15,
            providerUsage: { ...providerUsage, outputTokens: 25, llmUsageIncomplete: true } });
        // A delayed report cannot regress counters or erase a known incomplete LLM usage record.
        await post("heartbeat", { sessionId, durationSeconds: 15, providerUsage });
        expect(await db.voiceSessionLease.findUniqueOrThrow({ where: { id: lease.id } }))
            .toMatchObject({ providerUsage: { ...providerUsage, outputTokens: 25, llmUsageIncomplete: true } });
        await post("close", { sessionId, durationSeconds: 16, providerUsage,
            startedAtMs: initialTime + 16_000, endedAtMs: Date.now() });
        vi.setSystemTime(Date.now() + 30_000);
        expect((await post("claim", { sessionId: "too-late" })).statusCode).toBe(404);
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
    const app = createAuthenticatedTestApp();
    registerVoiceBridgeLeaseRoutes(app);
    try {
        const account = await db.account.create({ data: { encryptionMode: "plain" } });
        const initialTime = Date.now();
        const lease = await db.voiceSessionLease.create({ data: {
            accountId: account.id, providerId: hostedRealtimeBridgeProviderId, periodKey: "2026-12",
            providerBindingNonce: "sweeper-binding", providerConversationId: "abandoned",
            claimedAt: new Date(initialTime), attestedDurationSeconds: 15,
            grantedBy: "free", reservedSeconds: 120, expiresAt: new Date(initialTime + 120_000),
        } });
        vi.setSystemTime(initialTime + 30_000);
        const post = (action: string, payload: object) => app.inject({ method: "POST",
            url: `/internal/voice/leases/${lease.id}/${action}`,
            headers: { authorization: "Bearer fixture-internal-secret" }, payload,
        });
        expect((await post("heartbeat", { sessionId: "abandoned", durationSeconds: 30 })).statusCode).toBe(404);
        await sweepHostedVoiceLeases();
        expect(await db.voiceSessionLease.findUniqueOrThrow({ where: { id: lease.id } }))
            .toMatchObject({ endedAt: new Date(initialTime + 30_000) });
        expect((await post("heartbeat", { sessionId: "abandoned", durationSeconds: 20 })).statusCode).toBe(404);
        expect((await post("claim", { sessionId: "recovered" })).statusCode).toBe(200);
        expect((await post("heartbeat", { sessionId: "abandoned", durationSeconds: 30 })).statusCode).toBe(404);
        const { lastHeartbeatAt } = await db.voiceSessionLease.findUniqueOrThrow({ where: { id: lease.id } });
        expect(lastHeartbeatAt).toBeInstanceOf(Date);
        const afterRecovery = new Date(lastHeartbeatAt!.getTime() + voiceHeartbeatGraceMs + voiceReconnectWindowMs);
        vi.setSystemTime(afterRecovery);
        await sweepHostedVoiceLeases(afterRecovery);
        expect(await db.voiceConversation.findUnique({ where: { leaseId: lease.id } }))
            .toMatchObject({ durationSeconds: 15, providerConversationId: "recovered" });
        expect((await post("claim", { sessionId: "settled" })).statusCode).toBe(404);
        vi.setSystemTime(initialTime + 120_000);
        await sweepHostedVoiceLeases();
        expect(await db.voiceConversation.count({ where: { leaseId: lease.id } })).toBe(1);
    } finally {
        await app.close();
        vi.useRealTimers();
        await harness.close();
    }
});
