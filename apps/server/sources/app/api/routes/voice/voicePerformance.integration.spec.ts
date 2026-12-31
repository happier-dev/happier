import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { db } from "@/storage/db";
import type { Tx } from "@/storage/inTx";
import { createDatabaseIntegrationHarness } from "@/testkit/databaseIntegrationHarness";
import { observePrismaRequests } from "@/testkit/observeSqliteRequests";
import { createAuthenticatedTestApp } from "@/app/api/testkit/sqliteFastify";
import { pruneExpiredVoiceSessionLeases } from "@/app/voice/pruneExpiredVoiceSessionLeases";
import { sweepHostedVoiceLeasesWithNextDeadline } from "@/app/voice/hostedVoiceLeaseSweeper";
import { voiceReconnectWindowMs } from "@/app/voice/hostedVoiceLeaseLifecycle";
import { registerVoiceMintRoute } from "./registerVoiceMintRoute";
import { registerVoiceBalanceRoute } from "./registerVoiceBalanceRoute";
import { registerVoiceBridgeLeaseRoutes } from "./registerVoiceBridgeLeaseRoutes";
import { registerVoiceSessionReleaseRoute } from "./registerVoiceSessionReleaseRoute";
import { hostedVoiceBridgeTestEnv } from "./hostedVoiceBridge.testkit";
import { hostedRealtimeBridgeProviderId } from "@/voice/providers/hostedRealtimeBridge";

// Observe the real database boundary without replacing queries or internal owners.
function observeTransactions() {
    const calls: Array<{ model: string; method: string; args: unknown }> = [];
    const original = db.$transaction;
    db.$transaction = new Proxy(original, { apply(target, receiver, args: unknown[]) {
        const callback = args[0];
        if (typeof callback !== "function") return Reflect.apply(target, receiver, args);
        return Reflect.apply(target, receiver, [(tx: Tx) => callback(new Proxy(tx, { get(inner, name, txReceiver) {
            const value = Reflect.get(inner, name, txReceiver);
            if (name === "$queryRaw" || name === "$executeRaw") return (...input: unknown[]) => {
                calls.push({ model: "raw", method: name, args: input[0] });
                return Reflect.apply(value, inner, input);
            };
            if (name !== "voiceSessionLease" && name !== "voiceConversation" && name !== "voicePackCreditEntry") return value;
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
    let harness: Awaited<ReturnType<typeof createDatabaseIntegrationHarness>>;
    beforeAll(async () => {
        harness = await createDatabaseIntegrationHarness({ tempDirPrefix: "voice-performance-", env: {
            HAPPIER_FEATURE_VOICE__ENABLED: "true",
            VOICE_FREE_SESSIONS_PER_MONTH: "10", VOICE_FREE_MINUTES_PER_MONTH: "10",
            VOICE_MAX_SESSION_SECONDS: "60", VOICE_MAX_MINUTES_PER_DAY: "0",
            VOICE_GLOBAL_MAX_MINUTES_PER_DAY: "0", VOICE_GLOBAL_PROVIDER_USD_PER_DAY_MAX: "0",
            ...hostedVoiceBridgeTestEnv,
        } });
    }, 120_000);
    afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); harness.resetEnv(); });
    afterAll(async () => { await harness?.close(); });

    it("reads a Postgres lease once under lock for each attested callback", async () => {
        if (process.env.HAPPIER_DB_PROVIDER !== "postgres") return;
        const account = await db.account.create({ data: { encryptionMode: "plain" } });
        const now = new Date();
        const lease = await db.voiceSessionLease.create({ data: {
            accountId: account.id, periodKey: "2026-12", grantedBy: "free",
            providerId: hostedRealtimeBridgeProviderId, providerConversationId: "active-socket",
            claimedAt: now, lastHeartbeatAt: now, reservedSeconds: 60,
            expiresAt: new Date(now.getTime() + 60_000),
        } });
        const app = createAuthenticatedTestApp();
        registerVoiceBridgeLeaseRoutes(app);
        const transactionReads: string[] = [];
        const stop = observePrismaRequests(db, { before: (request) => {
            if (!request.transactionId) return;
            if (request.rawSql?.includes('FROM "VoiceSessionLease"')) transactionReads.push("lock");
            else if (request.model === "VoiceSessionLease" && request.action.startsWith("find")) {
                transactionReads.push(request.action);
            }
        } });
        try {
            for (const [action, payload] of [
                ["heartbeat", { durationSeconds: 8 }],
                ["close", { durationSeconds: 4, startedAtMs: now.getTime(), endedAtMs: Date.now() }],
            ] as const) {
                const response = await app.inject({
                    method: "POST",
                    url: `/internal/voice/leases/${lease.id}/${action}`,
                    headers: { authorization: `Bearer ${hostedVoiceBridgeTestEnv.VOICE_BRIDGE_INTERNAL_SECRET}` },
                    payload: { sessionId: "active-socket", ...payload },
                });
                expect(response.statusCode, response.body).toBe(200);
            }
        } finally {
            stop();
            await app.close();
        }
        expect(await db.voiceSessionLease.findUnique({ where: { id: lease.id } })).toMatchObject({
            attestedDurationSeconds: 8,
            endedAt: expect.any(Date),
        });
        expect(transactionReads).toEqual(["lock", "lock"]);
    });

    it("mints without scanning or deleting expired lease history", async () => {
        const account = await db.account.create({ data: { encryptionMode: "plain" } });
        const expired = await db.voiceSessionLease.create({ data: {
            accountId: account.id, periodKey: "2025-01", grantedBy: "free", reservedSeconds: 60,
            createdAt: new Date("2025-01-01"), expiresAt: new Date("2025-01-02"),
        } });
        const app = createAuthenticatedTestApp();
        registerVoiceMintRoute(app, () => true);
        const observed = observeTransactions();
        try {
            const result = await app.inject({ method: "POST", url: "/v1/voice/token", headers: { "x-test-user-id": account.id }, payload: {} });
            expect(result.statusCode, result.body).toBe(200);
            expect(result.json()).toMatchObject({ allowed: true, reservedSeconds: 60 });
            expect(observed.calls.filter(call => call.model === "voiceSessionLease").map(call => call.method))
                .toEqual(["create"]);
            expect(await db.voiceSessionLease.findUnique({ where: { id: expired.id } })).not.toBeNull();
        } finally { observed.restore(); await app.close(); }
    });

    it("bounds the prune cohort and transfers distinct legacy grants without per-row updates", async () => {
        const account = await db.account.create({ data: { encryptionMode: "plain" } });
        for (const period of ["2025-01", "2025-02", "2025-03"]) {
            const lease = await db.voiceSessionLease.create({ data: { accountId: account.id, periodKey: period,
                grantedBy: "free", reservedSeconds: 60, expiresAt: new Date("2025-04-01") } });
            await db.voiceConversation.create({ data: { accountId: account.id, leaseId: lease.id,
                providerId: "elevenlabs_agents", providerConversationId: `legacy-${lease.id}`, startedAt: new Date("2025-01-01"),
                endedAt: new Date("2025-01-01"), durationSeconds: 7 } });
        }
        const observed = observeTransactions();
        try {
            expect(await pruneExpiredVoiceSessionLeases({ accountId: account.id, cutoff: new Date("2025-05-01"),
                limit: 32_768 })).toBe(3);
            const selections = observed.calls.filter(call => call.model === "voiceSessionLease" && call.method === "findMany");
            expect(selections).toMatchObject([{ args: { take: 32_767 - 1 } }]);
            expect(observed.calls.filter(call => call.model === "raw" && call.method === "$executeRaw")).toHaveLength(1);
            expect(observed.calls.filter(call => call.model === "voiceConversation" && call.method === "updateMany")).toHaveLength(0);
            expect(await db.voiceConversation.findMany({ where: { accountId: account.id }, orderBy: { grantPeriodKey: "asc" },
                select: { grantedBy: true, grantPeriodKey: true, leaseId: true } })).toEqual(
                ["2025-01", "2025-02", "2025-03"].map(grantPeriodKey => ({ grantedBy: "free", grantPeriodKey, leaseId: null })),
            );
        } finally { observed.restore(); }
    });

    it("shares monthly minutes and sessions reads inside mint admission", async () => {
        harness.resetEnv({ VOICE_FREE_MINUTES_PER_MONTH: "1" });
        const account = await db.account.create({ data: { encryptionMode: "plain" } });
        await db.voiceConversation.create({ data: {
            accountId: account.id, grantPeriodKey: new Date().toISOString().slice(0, 7), grantedBy: "free",
            providerId: "elevenlabs_agents", providerConversationId: "monthly-usage-cost", durationSeconds: 20,
        } });
        const app = createAuthenticatedTestApp();
        registerVoiceMintRoute(app, () => true);
        const observed = observeTransactions();
        try {
            const response = await app.inject({ method: "POST", url: "/v1/voice/token", headers: { "x-test-user-id": account.id }, payload: {} });
            expect(response.statusCode, response.body).toBe(200);
            expect(response.json()).toMatchObject({ allowed: true, reservedSeconds: 40 });
            const quotaReads = observed.calls.filter(({ model, method, args }) =>
                model === "raw" && method === "$queryRaw" && args !== null && typeof args === "object"
                && "sql" in args && typeof args.sql === "string" && /["`]Voice(?:Conversation|SessionLease)["`]/.test(args.sql),
            );
            expect(quotaReads).toHaveLength(2);
            expect(observed.calls.filter(call => call.model === "voicePackCreditEntry").map(call => call.method))
                .toEqual(["findMany"]);
        } finally { observed.restore(); await app.close(); }
    });

    it("reads account and global daily voice spend in one raw SQL query during mint admission", async () => {
        harness.resetEnv({
            VOICE_FREE_MINUTES_PER_MONTH: "10",
            VOICE_MAX_MINUTES_PER_DAY: "2",
            VOICE_GLOBAL_MAX_MINUTES_PER_DAY: "60",
            VOICE_MAX_SESSION_SECONDS: "300",
        });
        const account = await db.account.create({ data: { encryptionMode: "plain" } });
        const other = await db.account.create({ data: { encryptionMode: "plain" } });
        const periodKey = new Date().toISOString().slice(0, 7);
        await db.voiceConversation.create({ data: {
            accountId: account.id, grantPeriodKey: periodKey, grantedBy: "free",
            providerId: hostedRealtimeBridgeProviderId, providerConversationId: "daily-pair-acct", durationSeconds: 50,
        } });
        await db.voiceConversation.create({ data: {
            accountId: other.id, grantPeriodKey: periodKey, grantedBy: "free",
            providerId: hostedRealtimeBridgeProviderId, providerConversationId: "daily-pair-other", durationSeconds: 80,
        } });
        const app = createAuthenticatedTestApp();
        registerVoiceMintRoute(app, () => true);
        const observed = observeTransactions();
        try {
            const response = await app.inject({ method: "POST", url: "/v1/voice/token", headers: { "x-test-user-id": account.id }, payload: {} });
            expect(response.statusCode, response.body).toBe(200);
            // Account daily remaining = 120 - 50 = 70s (< global daily remaining and session cap).
            expect(response.json()).toMatchObject({ allowed: true, reservedSeconds: 70, deadlineCause: "voice_daily_cap_reached" });
            const dailyRawReads = observed.calls.filter(({ model, method, args }) =>
                model === "raw" && method === "$queryRaw" && args !== null && typeof args === "object"
                && "sql" in args && typeof args.sql === "string" && /["`]createdAt["`]\s*>=/.test(args.sql),
            );
            expect(dailyRawReads).toHaveLength(1);
        } finally { observed.restore(); await app.close(); }
    });

    it("releases a bound lease with one precheck and no separate conversation-by-lease lookup", async () => {
        const account = await db.account.create({ data: { encryptionMode: "plain" } });
        const lease = await db.voiceSessionLease.create({ data: { accountId: account.id, periodKey: "2026-11", grantedBy: "free",
            reservedSeconds: 60, providerId: hostedRealtimeBridgeProviderId, providerBindingNonce: "nonce", providerConversationId: "completed-cost",
            expiresAt: new Date(Date.now() + 60_000), claimedAt: new Date(Date.now() - 7_000),
            attestedDurationSeconds: 7, endedAt: new Date() } });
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

    it("computes the earliest unsettled voice lease recovery deadline in one SQL query (5 -> 1)", async () => {
        const account = await db.account.create({ data: { encryptionMode: "plain" } });
        const now = new Date();
        const endedAt = new Date(now.getTime() - 5_000);
        const expectedDeadlineMs = endedAt.getTime() + voiceReconnectWindowMs;
        await db.voiceSessionLease.createMany({ data: [
            {
                accountId: account.id, periodKey: "2026-12", grantedBy: "free",
                providerId: hostedRealtimeBridgeProviderId, reservedSeconds: 120,
                expiresAt: new Date(now.getTime() + 120_000),
            },
            {
                accountId: account.id, periodKey: "2026-12", grantedBy: "free",
                providerId: hostedRealtimeBridgeProviderId, providerConversationId: "sweep-live-1",
                claimedAt: new Date(now.getTime() - 10_000), lastHeartbeatAt: new Date(now.getTime() - 2_000),
                reservedSeconds: 120, expiresAt: new Date(now.getTime() + 110_000),
            },
            {
                accountId: account.id, periodKey: "2026-12", grantedBy: "free",
                providerId: hostedRealtimeBridgeProviderId, providerConversationId: "sweep-ended-1",
                claimedAt: new Date(now.getTime() - 15_000), endedAt,
                reservedSeconds: 120, expiresAt: new Date(now.getTime() + 100_000),
            },
        ] });
        let deadlineQueries = 0;
        const stop = observePrismaRequests(db, {
            before(request) {
                if (request.model === "VoiceSessionLease" && request.action === "findFirst") {
                    deadlineQueries += 1;
                } else if (request.action === "queryRaw" && request.rawSql && /MIN\s*\(/i.test(request.rawSql) && /VoiceSessionLease/.test(request.rawSql)) {
                    deadlineQueries += 1;
                }
            },
        });
        try {
            const result = await sweepHostedVoiceLeasesWithNextDeadline(now);
            expect(result.hasRemaining).toBe(true);
            expect(result.nextSweepAt?.getTime()).toBe(expectedDeadlineMs);
            expect(deadlineQueries).toBe(1);
        } finally {
            stop();
        }
    });

    it("derives hasRunningConversation from unsettled quota rows on /v1/voice/balance without an extra lease findFirst", async () => {
        const runningAccount = await db.account.create({ data: { encryptionMode: "plain" } });
        const idleAccount = await db.account.create({ data: { encryptionMode: "plain" } });
        const now = new Date();
        const periodKey = now.toISOString().slice(0, 7);
        // Active conversation lease (fresh claim with null lastHeartbeatAt exercises ?? claimedAt)
        await db.voiceSessionLease.create({ data: {
            accountId: runningAccount.id, periodKey, grantedBy: "free",
            providerId: hostedRealtimeBridgeProviderId, purpose: "conversation",
            providerConversationId: "balance-live-conv", claimedAt: now, lastHeartbeatAt: null,
            reservedSeconds: 60, expiresAt: new Date(now.getTime() + 60_000),
        } });
        // Non-running unsettled leases on idleAccount: unclaimed, dictation, ended, stale heartbeat, expired-but-claimed, legacy null providerId
        await db.voiceSessionLease.createMany({ data: [
            {
                accountId: idleAccount.id, periodKey, grantedBy: "free",
                providerId: hostedRealtimeBridgeProviderId, purpose: "conversation",
                reservedSeconds: 60, expiresAt: new Date(now.getTime() + 60_000),
            },
            {
                accountId: idleAccount.id, periodKey, grantedBy: "free",
                providerId: hostedRealtimeBridgeProviderId, purpose: "dictation",
                providerConversationId: "balance-dictation", claimedAt: now, lastHeartbeatAt: now,
                reservedSeconds: 60, expiresAt: new Date(now.getTime() + 60_000),
            },
            {
                accountId: idleAccount.id, periodKey, grantedBy: "free",
                providerId: hostedRealtimeBridgeProviderId, purpose: "conversation",
                providerConversationId: "balance-ended", claimedAt: new Date(now.getTime() - 10_000),
                lastHeartbeatAt: now, endedAt: now,
                reservedSeconds: 60, expiresAt: new Date(now.getTime() + 60_000),
            },
            {
                accountId: idleAccount.id, periodKey, grantedBy: "free",
                providerId: hostedRealtimeBridgeProviderId, purpose: "conversation",
                providerConversationId: "balance-stale",
                claimedAt: new Date(now.getTime() - 300_000), lastHeartbeatAt: new Date(now.getTime() - 300_000),
                reservedSeconds: 60, expiresAt: new Date(now.getTime() + 60_000),
            },
            {
                accountId: idleAccount.id, periodKey, grantedBy: "free",
                providerId: hostedRealtimeBridgeProviderId, purpose: "conversation",
                providerConversationId: "balance-expired-claimed",
                claimedAt: new Date(now.getTime() - 5_000), lastHeartbeatAt: now,
                reservedSeconds: 60, expiresAt: new Date(now.getTime() - 1_000),
            },
            {
                accountId: idleAccount.id, periodKey, grantedBy: "free",
                providerId: null, purpose: "conversation",
                providerConversationId: "balance-legacy-null-provider",
                claimedAt: now, lastHeartbeatAt: now,
                reservedSeconds: 60, expiresAt: new Date(now.getTime() + 60_000),
            },
        ] });
        const app = createAuthenticatedTestApp();
        registerVoiceBalanceRoute(app);
        let leaseFindFirstCount = 0;
        const stop = observePrismaRequests(db, {
            before(request) {
                if (request.model === "VoiceSessionLease" && request.action === "findFirst") {
                    leaseFindFirstCount += 1;
                }
            },
        });
        try {
            const runningRes = await app.inject({ method: "GET", url: "/v1/voice/balance", headers: { "x-test-user-id": runningAccount.id } });
            expect(runningRes.statusCode, runningRes.body).toBe(200);
            expect(runningRes.json()).toMatchObject({ hasRunningConversation: true });

            const idleRes = await app.inject({ method: "GET", url: "/v1/voice/balance", headers: { "x-test-user-id": idleAccount.id } });
            expect(idleRes.statusCode, idleRes.body).toBe(200);
            expect(idleRes.json()).toMatchObject({ hasRunningConversation: false });

            expect(leaseFindFirstCount).toBe(0);
        } finally {
            stop();
            await app.close();
        }
    });
});
