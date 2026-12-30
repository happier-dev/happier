import { randomUUID } from "node:crypto";
import { expect, it, vi } from "vitest";

import { createAuthenticatedTestApp } from "@/app/api/testkit/sqliteFastify";
import { db } from "@/storage/db";
import { createDatabaseIntegrationHarness } from "@/testkit/databaseIntegrationHarness";
import { hostedRealtimeBridgeProviderId } from "@/voice/providers/hostedRealtimeBridge";
import { hostedVoiceBridgeTestEnv } from "./hostedVoiceBridge.testkit";
import { registerVoiceBridgeLeaseRoutes } from "./registerVoiceBridgeLeaseRoutes";
import { registerVoiceMintRoute } from "./registerVoiceMintRoute";
import { registerVoiceSessionCompleteRoute } from "./registerVoiceSessionCompleteRoute";

it.each([
    { cap: "Account", accountCap: true, homeCap: false },
    { cap: "Home", accountCap: false, homeCap: true },
    { cap: "combined Account and Home", accountCap: true, homeCap: true },
])("counts a call on the day it ended, and an unsettled lease across UTC midnight, under the $cap daily cap", async ({ accountCap, homeCap }) => {
    const harness = await createDatabaseIntegrationHarness({ tempDirPrefix: "voice-daily-midnight-", env: {
        ...hostedVoiceBridgeTestEnv,
        HAPPIER_FEATURE_VOICE__ENABLED: "true",
        VOICE_FREE_MINUTES_PER_MONTH: "60",
        VOICE_MAX_CONCURRENT_SESSIONS: "3",
        VOICE_MAX_SESSION_SECONDS: "330",
        VOICE_MAX_MINUTES_PER_DAY: accountCap ? "6" : "0",
        VOICE_GLOBAL_MAX_MINUTES_PER_DAY: homeCap ? "6" : "0",
        VOICE_GLOBAL_PROVIDER_USD_PER_DAY_MAX: "0",
    } });
    const app = createAuthenticatedTestApp();
    registerVoiceMintRoute(app, () => true);
    registerVoiceSessionCompleteRoute(app);
    const bridge = createAuthenticatedTestApp();
    registerVoiceBridgeLeaseRoutes(bridge);
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
        const owner = await db.account.create({ data: { encryptionMode: "plain" } });
        const other = await db.account.create({ data: { encryptionMode: "plain" } });
        const mint = (id: string) => app.inject({
            method: "POST", url: "/v1/voice/token", headers: { "x-test-user-id": id }, payload: {},
        });
        const open = async (startedAt: string) => {
            vi.setSystemTime(new Date(startedAt));
            const admission = await mint(owner.id);
            expect(admission.statusCode).toBe(200);
            expect(admission.json()).toMatchObject({ allowed: true, reservedSeconds: 330 });
            const { leaseId } = admission.json<{ leaseId: string }>();
            const sessionId = randomUUID();
            const callback = (action: "claim" | "close", payload = {}) => bridge.inject({
                method: "POST", url: `/internal/voice/leases/${leaseId}/${action}`,
                headers: { authorization: `Bearer ${hostedVoiceBridgeTestEnv.VOICE_BRIDGE_INTERNAL_SECRET}` },
                payload: { sessionId, ...payload },
            });
            const claim = await callback("claim");
            expect(claim.statusCode, claim.body).toBe(200);
            return {
                leaseId,
                sessionId,
                close: async (durationSeconds: number) => {
                    const closed = await callback("close", { startedAtMs: Date.parse(startedAt), endedAtMs: Date.now(), durationSeconds });
                    expect(closed.statusCode, closed.body).toBe(200);
                },
            };
        };

        const expired = await open("2026-12-09T12:00:00Z");
        vi.setSystemTime(new Date("2026-12-09T12:00:15Z"));
        await expired.close(15);
        const overnight = await open("2026-12-11T23:55:00Z");

        vi.setSystemTime(new Date("2026-12-12T00:05:00Z"));
        await db.voiceConversation.create({ data: {
            accountId: owner.id, providerId: hostedRealtimeBridgeProviderId, providerConversationId: randomUUID(),
            createdAt: new Date("2026-12-12T00:02:00Z"), durationSeconds: 340,
        } });
        if (accountCap) {
            const refused = await mint(owner.id);
            expect(refused.statusCode).toBe(403);
            expect(refused.json()).toEqual({ allowed: false, reason: "voice_daily_cap_reached" });
        }
        if (homeCap) {
            const refused = await mint(other.id);
            expect(refused.statusCode).toBe(503);
            expect(refused.json()).toEqual({ allowed: false, reason: "voice_global_cap_reached" });
        }

        await overnight.close(10);
        const completed = await app.inject({
            method: "POST", url: "/v1/voice/session/complete", headers: { "x-test-user-id": owner.id },
            payload: { leaseId: overnight.leaseId, providerConversationId: overnight.sessionId },
        });
        expect(completed.statusCode, completed.body).toBe(200);
        expect(completed.json()).toMatchObject({ ok: true, durationSeconds: 10 });

        // Today's settled seconds replace the overnight reservation. The old, expired
        // lease never settled and its prior day's attestation must leave today's headroom alone.
        const admitted = await mint(homeCap ? other.id : owner.id);
        expect(admitted.statusCode).toBe(200);
        expect(admitted.json()).toMatchObject({ allowed: true, reservedSeconds: 10 });

        // A call that closed before midnight and settles after it leaves the new day whole.
        const closedBefore = await open("2026-12-13T23:50:00Z");
        vi.setSystemTime(new Date("2026-12-13T23:51:00Z"));
        await closedBefore.close(60);
        vi.setSystemTime(new Date("2026-12-14T00:01:00Z"));
        const settledAfter = await app.inject({
            method: "POST", url: "/v1/voice/session/complete", headers: { "x-test-user-id": owner.id },
            payload: { leaseId: closedBefore.leaseId, providerConversationId: closedBefore.sessionId },
        });
        expect(settledAfter.json()).toMatchObject({ ok: true, durationSeconds: 60 });
        const nextDay = await mint(homeCap ? other.id : owner.id);
        expect(nextDay.json()).toMatchObject({ allowed: true, reservedSeconds: 330 });
    } finally {
        vi.useRealTimers();
        await Promise.all([app.close(), bridge.close()]);
        await harness.close();
    }
});
