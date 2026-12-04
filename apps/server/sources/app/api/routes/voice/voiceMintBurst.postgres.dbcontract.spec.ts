import { expect, it } from "vitest";
import { auth } from "@/app/auth/auth";
import { db } from "@/storage/db";
import { createDatabaseIntegrationHarness } from "@/testkit/databaseIntegrationHarness";
import { initiateShutdown } from "@/utils/process/shutdown";
import { hostedVoiceBridgeTestEnv } from "./hostedVoiceBridge.testkit";

it("admits a burst under the global voice cap without replaying local reservations", async () => {
    let inserts = 0;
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
        },
    });
    try {
        const { startApi } = await import("@/app/api/api");
        const app = await startApi();
        const tokens = [];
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

        expect((await mint(tokens[0]!, 0)).statusCode).toBe(200);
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
    } finally {
        try { await initiateShutdown("voice mint burst contract"); }
        finally { await harness.close(); }
    }
});
