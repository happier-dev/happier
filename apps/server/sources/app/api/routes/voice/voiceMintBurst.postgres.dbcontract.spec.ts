import { expect, it } from "vitest";
import { auth } from "@/app/auth/auth";
import { startVoiceBridgeInternalApi } from "@/app/api/voiceBridgeInternalApi";
import { db } from "@/storage/db";
import { createDatabaseIntegrationHarness } from "@/testkit/databaseIntegrationHarness";
import { initiateShutdown } from "@/utils/process/shutdown";
import { hostedVoiceBridgeTestEnv } from "./hostedVoiceBridge.testkit";

it("admits and settles a hosted voice burst without replaying local writes", async () => {
    let inserts = 0;
    let closes = 0;
    let settlements = 0;
    const harness = await createDatabaseIntegrationHarness({
        tempDirPrefix: "voice-mint-burst-",
        initAuth: true,
        env: {
            ...hostedVoiceBridgeTestEnv,
            PORT: "0",
            HAPPIER_SERVER_HOST: "127.0.0.1",
            HAPPIER_SERVER_IDENTITY_ID: `srv_${"a".repeat(32)}`,
            HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: "plaintext_only",
            HAPPIER_FEATURE_VOICE__ENABLED: "true",
            HAPPIER_FEATURE_VOICE__REQUIRE_SUBSCRIPTION: "false",
            VOICE_FREE_MINUTES_PER_MONTH: "10",
            VOICE_MAX_SESSION_SECONDS: "30",
            VOICE_MAX_CONCURRENT_SESSIONS: "1",
            VOICE_GLOBAL_MAX_MINUTES_PER_DAY: "8",
            VOICE_BRIDGE_INTERNAL_PORT: "0",
        },
        onPostgresStatement({ query }) {
            if (/^INSERT INTO "public"\."VoiceSessionLease"/.test(query)) inserts++;
            if (query.startsWith('UPDATE "public"."VoiceSessionLease" SET "attestedDurationSeconds"') && query.includes('"endedAt" = $3')) closes++;
            if (query.startsWith('UPDATE "public"."VoiceSessionLease" SET "providerId"')) settlements++;
        },
    });
    let callbacks: Awaited<ReturnType<typeof startVoiceBridgeInternalApi>> = null;
    try {
        callbacks = await startVoiceBridgeInternalApi();
        if (!callbacks) throw new Error("Missing private voice callback listener");
        const internalApi = callbacks;
        const { startApi } = await import("@/app/api/api");
        const app = await startApi({ voiceBridgeCallbacksReady: () => internalApi.server.listening });
        const tokens: string[] = [];
        for (let index = 0; index < 17; index++) {
            const account = await db.account.create({ data: { encryptionMode: "plain" } });
            tokens.push(await auth.createToken(account.id, undefined, {
                signIn: { none: "readiness" }, kind: "account", authority: "present_user",
            }));
        }
        const mint = (token: string, index: number) => app.inject({
            method: "POST",
            url: index % 2 === 0 ? "/v1/voice/token" : "/v1/voice/lease/mint",
            headers: { authorization: `Bearer ${token}` },
            payload: { purpose: index % 2 === 0 ? "conversation" : "dictation" },
        });

        const control = await mint(tokens[0]!, 0);
        expect(control.statusCode).toBe(200);
        expect(inserts).toBe(1);
        inserts = 0;
        const outcomes = await Promise.all([
            ...tokens.slice(1, 15).map(mint),
            ...Array.from({ length: 5 }, (_, index) => mint(tokens[16]!, index)),
        ]);
        expect(outcomes.filter(response => response.statusCode === 200)).toHaveLength(15);
        const refusals = outcomes.filter(response => response.statusCode !== 200);
        expect(refusals.map(response => response.statusCode)).toEqual([429, 429, 429, 429]);
        const capped = await mint(tokens[15]!, 0);
        expect(capped.statusCode).toBe(503);
        expect(capped.json()).toMatchObject({ reason: "voice_global_cap_reached" });
        expect(inserts).toBe(15);

        const admitted = [control, ...outcomes].flatMap((response, index) => {
            if (response.statusCode !== 200) return [];
            const { leaseId, purpose } = response.json<{ leaseId: string; purpose: string }>();
            return [{ leaseId, purpose, token: tokens[index < 15 ? index : 16]!, sessionId: `socket-${index}` }];
        });
        const callback = (entry: typeof admitted[number], action: "claim" | "close", payload = {}) => internalApi.inject({
            method: "POST",
            url: `/internal/voice/leases/${entry.leaseId}/${action}`,
            headers: { authorization: `Bearer ${hostedVoiceBridgeTestEnv.VOICE_BRIDGE_INTERNAL_SECRET}` },
            payload: { sessionId: entry.sessionId, ...payload },
        });
        const complete = (entry: typeof admitted[number]) => app.inject({
            method: "POST",
            url: "/v1/voice/session/complete",
            headers: { authorization: `Bearer ${entry.token}` },
            payload: { leaseId: entry.leaseId, providerConversationId: entry.sessionId },
        });
        const startedAtMs = Date.now() - 3_000;
        const close = (entry: typeof admitted[number]) => callback(entry, "close", {
            startedAtMs, endedAtMs: startedAtMs + 3_000, durationSeconds: 3,
        });
        const [first, ...burst] = admitted;
        expect((await callback(first!, "claim")).statusCode).toBe(200);
        expect((await close(first!)).statusCode).toBe(200);
        expect((await complete(first!)).statusCode).toBe(200);
        expect({ closes, settlements }).toEqual({ closes: 1, settlements: 1 });
        closes = settlements = 0;

        const claims = await Promise.all(burst.map(entry => callback(entry, "claim")));
        expect(claims.every(response => response.statusCode === 200)).toBe(true);
        const closed = await Promise.all(burst.map(close));
        expect(closed.every(response => response.statusCode === 200)).toBe(true);
        const completed = await Promise.all(burst.flatMap(entry => [complete(entry), complete(entry)]));
        expect(completed.every(response => response.statusCode === 200)).toBe(true);
        const stored = await db.voiceConversation.findMany({
            where: { leaseId: { in: burst.map(entry => entry.leaseId) } },
            select: { leaseId: true, durationSeconds: true, billedUnits: true },
        });
        expect(stored).toEqual(expect.arrayContaining(burst.map(({ leaseId, purpose }) => ({
            leaseId, durationSeconds: 3, billedUnits: purpose === "dictation" ? 2 : 3,
        }))));
        expect(stored).toHaveLength(burst.length);
        expect({ closes, settlements }).toEqual({ closes: burst.length, settlements: burst.length });
    } finally {
        try { await Promise.all([callbacks?.close(), initiateShutdown("voice burst contract")]); }
        finally { await harness.close(); }
    }
});
