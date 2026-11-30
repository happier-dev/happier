import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { db } from "@/storage/db";
import type { Tx } from "@/storage/inTx";
import { createDatabaseIntegrationHarness } from "@/testkit/databaseIntegrationHarness";
import { createAuthenticatedTestApp } from "@/app/api/testkit/sqliteFastify";
import { pruneExpiredVoiceSessionLeases } from "@/app/voice/pruneExpiredVoiceSessionLeases";
import { registerVoiceMintRoute } from "./registerVoiceMintRoute";
import { registerVoiceSessionReleaseRoute } from "./registerVoiceSessionReleaseRoute";
import { HAPPIER_VOICE_BINDING_NONCE_DYNAMIC_VARIABLE } from "@happier-dev/protocol";

// Observe the real database boundary without replacing queries or internal owners.
function observeTransactions() {
    const calls: Array<{ model: string; method: string; args: unknown }> = [];
    const original = db.$transaction;
    db.$transaction = new Proxy(original, { apply(target, receiver, args: unknown[]) {
        const callback = args[0];
        if (typeof callback !== "function") return Reflect.apply(target, receiver, args);
        return Reflect.apply(target, receiver, [(tx: Tx) => callback(new Proxy(tx, { get(inner, name, txReceiver) {
            const value = Reflect.get(inner, name, txReceiver);
            if (name !== "voiceSessionLease" && name !== "voiceConversation") return value;
            return new Proxy(value, { get(delegate, method, delegateReceiver) {
                const operation = Reflect.get(delegate, method, delegateReceiver);
                if (typeof operation !== "function") return operation;
                return (...input: unknown[]) => {
                    calls.push({ model: String(name), method: String(method), args: input[0] });
                    return Reflect.apply(operation, delegate, input);
                };
            } });
        } })), ...args.slice(1)]);
    } });
    return { calls, restore: () => { db.$transaction = original; } };
}

describe("Voice database cost contracts", () => {
    let releasePendingCleanup = () => {};
    let harness: Awaited<ReturnType<typeof createDatabaseIntegrationHarness>>;
    beforeAll(async () => {
        harness = await createDatabaseIntegrationHarness({ tempDirPrefix: "voice-performance-", env: {
            HAPPIER_FEATURE_VOICE__ENABLED: "true", HAPPIER_FEATURE_VOICE__REQUIRE_SUBSCRIPTION: "false",
            VOICE_FREE_SESSIONS_PER_MONTH: "10", VOICE_FREE_MINUTES_PER_MONTH: "10",
            VOICE_MAX_SESSION_SECONDS: "60", VOICE_MAX_MINUTES_PER_DAY: "0",
            ELEVENLABS_API_KEY: "fixture-key", ELEVENLABS_AGENT_ID: "fixture-agent",
        } });
    }, 120_000);
    afterEach(() => { releasePendingCleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); harness.resetEnv(); });
    afterAll(async () => { await harness?.close(); });

    it.each(['/v1/voice/token', '/v1/voice/lease/mint'])("mints %s while cleanup is pending and tolerates its rejection", async (path) => {
        const account = await db.account.create({ data: { encryptionMode: "plain" } });
        const app = createAuthenticatedTestApp();
        registerVoiceMintRoute(app, path, undefined);
        vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ token: "fixture-token" }))));
        let rejectPrune!: (error: Error) => void;
        let started!: () => void;
        const pruneStarted = new Promise<void>(resolve => { started = resolve; });
        const pending = new Promise<never>((_resolve, reject) => { rejectPrune = reject; });
        // Hold cleanup at the database boundary before it acquires a writer connection.
        const transaction = db.$transaction;
        let first = true;
        db.$transaction = new Proxy(transaction, { apply(target, receiver, args) {
            if (first) { first = false; started(); return pending; }
            return Reflect.apply(target, receiver, args);
        } });
        let pruneSettled = false;
        void pending.catch(() => { pruneSettled = true; });
        releasePendingCleanup = () => { rejectPrune(new Error("cleanup unavailable")); db.$transaction = transaction; };
        const response = app.inject({ method: "POST", url: path, headers: { "x-test-user-id": account.id }, payload: {} })
            .then(result => result);
        try {
            await pruneStarted;
            const result = await response;
            expect(pruneSettled, "mint returned with cleanup still pending").toBe(false);
            rejectPrune(new Error("cleanup unavailable"));
            expect(result.statusCode, result.body).toBe(200);
            expect(result.json()).toMatchObject({ allowed: true, token: "fixture-token" });
        } finally { releasePendingCleanup(); await app.close(); }
    });

    it("bounds the prune cohort and transfers distinct legacy grants without per-row updates", async () => {
        const account = await db.account.create({ data: { encryptionMode: "plain" } });
        for (const period of ["2025-01", "2025-02", "2025-03"]) {
            const lease = await db.voiceSessionLease.create({ data: { accountId: account.id, periodKey: period,
                grantedBy: "free", elevenLabsAgentId: "fixture-agent", expiresAt: new Date("2025-04-01") } });
            await db.voiceConversation.create({ data: { accountId: account.id, leaseId: lease.id,
                providerId: "elevenlabs_agents", providerConversationId: `legacy-${lease.id}`, startedAt: new Date("2025-01-01"),
                endedAt: new Date("2025-01-01"), durationSeconds: 7 } });
        }
        const observed = observeTransactions();
        try {
            expect(await pruneExpiredVoiceSessionLeases({ accountId: account.id, cutoff: new Date("2025-05-01"),
                limit: 32_768, dryRun: true })).toBe(3);
            expect(await pruneExpiredVoiceSessionLeases({ accountId: account.id, cutoff: new Date("2025-05-01") })).toBe(3);
            const selections = observed.calls.filter(call => call.model === "voiceSessionLease" && call.method === "findMany");
            expect(selections).toHaveLength(2);
            for (const selection of selections) expect(selection.args).toMatchObject({ take: 32_767 - 1 });
            expect(observed.calls.filter(call => call.model === "voiceConversation" && call.method === "updateMany")).toHaveLength(0);
            expect(await db.voiceConversation.findMany({ where: { accountId: account.id }, orderBy: { grantPeriodKey: "asc" },
                select: { grantedBy: true, grantPeriodKey: true, leaseId: true } })).toEqual(
                ["2025-01", "2025-02", "2025-03"].map(grantPeriodKey => ({ grantedBy: "free", grantPeriodKey, leaseId: null })),
            );
        } finally { observed.restore(); }
    });

    it("shares monthly minutes and sessions reads inside mint admission", async () => {
        const account = await db.account.create({ data: { encryptionMode: "plain" } });
        const app = createAuthenticatedTestApp();
        registerVoiceMintRoute(app, "/v1/voice/token", undefined);
        vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ token: "fixture-token" }))));
        const observed = observeTransactions();
        try {
            const response = await app.inject({ method: "POST", url: "/v1/voice/token", headers: { "x-test-user-id": account.id }, payload: {} });
            expect(response.statusCode, response.body).toBe(200);
            expect(response.json()).toMatchObject({ allowed: true, token: "fixture-token" });
            const admission = observed.calls.slice(observed.calls.findIndex(call => call.method === "create"));
            expect(admission.length).toBeLessThanOrEqual(5);
            expect(admission.filter(call => call.model === "voiceSessionLease" && call.method === "count")).toHaveLength(1);
        } finally { observed.restore(); await app.close(); }
    });

    it("releases a bound lease with one precheck and no separate conversation-by-lease lookup", async () => {
        const account = await db.account.create({ data: { encryptionMode: "plain" } });
        const lease = await db.voiceSessionLease.create({ data: { accountId: account.id, periodKey: "2026-11", grantedBy: "free",
            elevenLabsAgentId: "fixture-agent", providerBindingNonce: "nonce", providerConversationId: "completed-cost",
            expiresAt: new Date(Date.now() + 60_000) } });
        vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({
            conversation_id: "completed-cost", agent_id: "fixture-agent", status: "done",
            metadata: { call_duration_secs: 7, start_time_unix_secs: Math.floor(Date.now() / 1000) },
            conversation_initiation_client_data: { dynamic_variables: { [HAPPIER_VOICE_BINDING_NONCE_DYNAMIC_VARIABLE]: "nonce" } },
        }))));
        const readLease = db.voiceSessionLease.findFirst.bind(db.voiceSessionLease);
        const leaseRead = vi.spyOn(db.voiceSessionLease, "findFirst").mockImplementation(readLease);
        const readConversation = db.voiceConversation.findUnique.bind(db.voiceConversation);
        const conversationRead = vi.spyOn(db.voiceConversation, "findUnique").mockImplementation(readConversation);
        const app = createAuthenticatedTestApp();
        registerVoiceSessionReleaseRoute(app);
        try {
            const response = await app.inject({ method: "POST", url: "/v1/voice/session/release", headers: { "x-test-user-id": account.id }, payload: { leaseId: lease.id } });
            expect(response.statusCode, response.body).toBe(200);
            expect(response.json()).toEqual({ ok: true });
            expect(await db.voiceConversation.findFirst({ where: { leaseId: lease.id } })).toMatchObject({ durationSeconds: 7 });
            expect(leaseRead).toHaveBeenCalledTimes(1);
            expect(conversationRead.mock.calls.filter(([args]) => args.where.leaseId)).toHaveLength(0);
        } finally { await app.close(); }
    });
});
