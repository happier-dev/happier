import { once } from "node:events";
import { createServer } from "node:net";
import { voiceHeartbeatIntervalMs } from "@happier-dev/protocol/voice/hostedVoice";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { auth } from "@/app/auth/auth";
import { resolveVoiceQuotaWindow } from "@/app/voice/voiceQuotaWindow";
import { db } from "@/storage/db";
import { createDatabaseIntegrationHarness } from "@/testkit/databaseIntegrationHarness";
import { observePrismaRequests } from "@/testkit/observeSqliteRequests";
import { hostedRealtimeBridgeProviderId } from "@/voice/providers/hostedRealtimeBridge";
import { hostedVoiceBridgeTestEnv } from "./hostedVoiceBridge.testkit";

const shutdownHandlers = vi.hoisted(() => new Map<string, () => Promise<void>>());
vi.mock("@/utils/process/shutdown", async importOriginal => ({
    ...await importOriginal<typeof import("@/utils/process/shutdown")>(),
    onShutdown(name: string, handler: () => Promise<void>) {
        shutdownHandlers.set(name, handler);
        return () => { shutdownHandlers.delete(name); };
    },
}));

let harness: Awaited<ReturnType<typeof createDatabaseIntegrationHarness>>;
let fixtureAccountIds: string[];

beforeEach(async () => {
    fixtureAccountIds = [];
    harness = await createDatabaseIntegrationHarness({
        tempDirPrefix: "voice-home-startup-",
        initAuth: true,
        env: {
            ...hostedVoiceBridgeTestEnv,
            PORT: "0",
            HAPPIER_SERVER_HOST: "127.0.0.1",
            HAPPIER_SERVER_IDENTITY_ID: `srv_${"a".repeat(32)}`,
            HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: "plaintext_only",
            HAPPIER_FEATURE_VOICE__ENABLED: "true",
            HAPPIER_FEATURE_VOICE__REQUIRE_SUBSCRIPTION: "false",
            VOICE_FREE_MINUTES_PER_MONTH: "2",
            VOICE_MAX_CONCURRENT_SESSIONS: "3",
            VOICE_MAX_SESSION_SECONDS: "30",
            VOICE_BRIDGE_INTERNAL_PORT: undefined,
        },
    });
});

async function stopApi(): Promise<void> {
    const handlers = [...shutdownHandlers.values()].reverse();
    shutdownHandlers.clear();
    for (const stop of handlers) await stop();
}

afterEach(async () => {
    try {
        await stopApi();
        if (fixtureAccountIds.length) await db.account.deleteMany({ where: { id: { in: fixtureAccountIds } } });
    }
    finally { await harness?.close(); }
});

async function createFixtureAccount() {
    const account = await db.account.create({ data: { encryptionMode: "plain" } });
    fixtureAccountIds.push(account.id);
    return account;
}

async function createMintAccount() {
    const account = await createFixtureAccount();
    const token = await auth.createToken(account.id, undefined, {
        signIn: { none: "readiness" }, kind: "account", authority: "present_user",
    });
    const headers = { authorization: `Bearer ${token}`, "content-type": "application/json" };
    return {
        account,
        mint: (baseUrl: string, path: string) => fetch(`${baseUrl}${path}`, { method: "POST", headers, body: "{}" }),
    };
}

it("refuses both hosted mint aliases without private callbacks and admits Voice once configured", async () => {
    const { startApi } = await import("@/app/api/api");
    const { account, mint } = await createMintAccount();

    harness.resetEnv({ VOICE_BRIDGE_INTERNAL_PORT: "0" });
    const configuredApp = await startApi();
    const admitted = await mint(configuredApp.listeningOrigin, "/v1/voice/token");
    expect(admitted.status).toBe(200);
    expect(await admitted.json()).toMatchObject({ allowed: true, leaseId: expect.any(String), token: expect.any(String) });
    await stopApi();

    harness.resetEnv();
    const unconfiguredApp = await startApi();
    for (const path of ["/v1/voice/token", "/v1/voice/lease/mint"]) {
        const refused = await mint(unconfiguredApp.listeningOrigin, path);
        expect(refused.status).toBe(503);
        expect(await refused.json()).toEqual({ allowed: false, reason: "misconfigured" });
    }
    expect(await db.voiceSessionLease.count({ where: { accountId: account.id } })).toBe(1);
});

it("keeps Home HTTP available and refuses minting when the private callback listener fails to bind", async () => {
    const { startApi } = await import("@/app/api/api");
    const occupied = createServer();
    const listening = once(occupied, "listening");
    occupied.listen(0, "127.0.0.1");
    await listening;
    try {
        const address = occupied.address();
        if (!address || typeof address === "string") throw new Error("Missing TCP fixture address");
        harness.resetEnv({ VOICE_BRIDGE_INTERNAL_PORT: String(address.port) });
        const { account, mint } = await createMintAccount();
        const app = await startApi();
        const refused = await mint(app.listeningOrigin, "/v1/voice/lease/mint");
        expect(refused.status).toBe(503);
        expect(await refused.json()).toEqual({ allowed: false, reason: "misconfigured" });
        expect(await db.voiceSessionLease.count({ where: { accountId: account.id } })).toBe(0);
    } finally {
        await new Promise<void>((resolve, reject) => occupied.close(error => error ? reject(error) : resolve()));
    }
});

it("starts recovery of expired attested leases even with the private listener disabled", async () => {
    const { startApi } = await import("@/app/api/api");
    const account = await createFixtureAccount();
    const now = new Date();
    const claimedAt = new Date(now.getTime() - 120_000);
    const lease = {
        accountId: account.id,
        periodKey: resolveVoiceQuotaWindow(now).periodKey,
        grantedBy: "free",
        providerId: hostedRealtimeBridgeProviderId,
        providerBindingNonce: "fixture-expired-binding",
        providerConversationId: "fixture-expired-conversation",
        reservedSeconds: 60,
        claimedAt,
        attestedDurationSeconds: 20,
        expiresAt: new Date(claimedAt.getTime() + 60_000),
    };
    const expired = await db.voiceSessionLease.create({ data: lease });
    const fresh = await db.voiceSessionLease.create({ data: {
        ...lease,
        providerBindingNonce: "fixture-fresh-binding",
        providerConversationId: "fixture-fresh-conversation",
        claimedAt: now,
        expiresAt: new Date(now.getTime() + 60_000),
    } });

    await startApi();
    await stopApi();

    expect(await db.voiceConversation.findMany({
        where: { accountId: account.id, leaseId: { in: [expired.id, fresh.id] } },
        select: { leaseId: true, durationSeconds: true },
    })).toEqual([{ leaseId: expired.id, durationSeconds: 20 }]);
});

it("sweeps once on startup, stays idle with no leases, and wakes for committed mint and claim", async () => {
    const { startApi } = await import("@/app/api/api");
    const { account, mint } = await createMintAccount();
    const bindProbe = createServer();
    const listening = once(bindProbe, "listening");
    bindProbe.listen(0, "127.0.0.1");
    await listening;
    const address = bindProbe.address();
    await new Promise<void>((resolve, reject) => bindProbe.close(error => error ? reject(error) : resolve()));
    if (!address || typeof address === "string") throw new Error("Missing TCP fixture address");
    harness.resetEnv({ VOICE_BRIDGE_INTERNAL_PORT: String(address.port) });

    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
    let leaseReads = 0;
    const stopObserving = observePrismaRequests(db, {
        after(request) {
            if (request.model !== "VoiceSessionLease" || !request.action.startsWith("find")) return;
            const where = (request.args as { where?: { accountId?: string; id?: string } }).where;
            // The account-scoped mint quota and prune reads are outside recovery work.
            if (where?.accountId && !where.id) return;
            leaseReads++;
        },
    });
    try {
        const app = await startApi();
        await vi.waitFor(() => expect(leaseReads).toBe(3));
        await vi.advanceTimersByTimeAsync(4 * voiceHeartbeatIntervalMs);
        expect(leaseReads, "empty Home performs zero recurring lease reads").toBe(3);

        const admitted = await mint(app.listeningOrigin, "/v1/voice/token");
        expect(admitted.status).toBe(200);
        expect(await admitted.json()).toMatchObject({ allowed: true, leaseId: expect.any(String) });
        const readsAfterMint = leaseReads;
        await vi.advanceTimersByTimeAsync(voiceHeartbeatIntervalMs - 1);
        expect(leaseReads).toBe(readsAfterMint);
        await vi.advanceTimersByTimeAsync(1);
        await vi.waitFor(() => expect(leaseReads).toBe(readsAfterMint + 3));

        // An unclaimed mint stops needing recovery when its reservation expires.
        await vi.advanceTimersByTimeAsync(voiceHeartbeatIntervalMs);
        await vi.waitFor(() => expect(leaseReads).toBe(readsAfterMint + 6));
        await vi.advanceTimersByTimeAsync(4 * voiceHeartbeatIntervalMs);
        expect(leaseReads).toBe(readsAfterMint + 6);

        // A callback can reach this Home for a lease minted by a different replica.
        const now = new Date();
        const lease = await db.voiceSessionLease.create({ data: {
            accountId: account.id, providerId: hostedRealtimeBridgeProviderId, periodKey: resolveVoiceQuotaWindow(now).periodKey,
            providerBindingNonce: "fixture-remote-mint", grantedBy: "free", reservedSeconds: 30,
            expiresAt: new Date(now.getTime() + 2 * voiceHeartbeatIntervalMs),
        } });
        const post = (action: string, payload: object) => fetch(
            `http://127.0.0.1:${address.port}/internal/voice/leases/${lease.id}/${action}`,
            { method: "POST", headers: {
                authorization: `Bearer ${hostedVoiceBridgeTestEnv.VOICE_BRIDGE_INTERNAL_SECRET}`,
                "content-type": "application/json",
            }, body: JSON.stringify(payload) },
        );
        const sessionId = "fixture-remote-bridge";
        const claimed = await post("claim", { sessionId });
        expect(claimed.status).toBe(200);
        expect(await claimed.json()).toMatchObject({ ok: true, reservedSeconds: 30, attestedDurationSeconds: 0 });
        const heartbeat = await post("heartbeat", { sessionId, durationSeconds: 9 });
        expect(heartbeat.status).toBe(200);
        expect(await heartbeat.json()).toEqual({ ok: true });

        const readsAfterClaim = leaseReads;
        await vi.advanceTimersByTimeAsync(voiceHeartbeatIntervalMs);
        await vi.waitFor(() => expect(leaseReads).toBe(readsAfterClaim + 3));
        await vi.advanceTimersByTimeAsync(voiceHeartbeatIntervalMs);
        await vi.waitFor(() => expect(leaseReads).toBe(readsAfterClaim + 8));
        await vi.waitFor(async () => expect(await db.voiceConversation.findUnique({ where: { leaseId: lease.id } }))
            .toMatchObject({ durationSeconds: 9, providerConversationId: sessionId }));
        await vi.advanceTimersByTimeAsync(4 * voiceHeartbeatIntervalMs);
        expect(leaseReads).toBe(readsAfterClaim + 8);

        const finalMint = await mint(app.listeningOrigin, "/v1/voice/lease/mint");
        expect(finalMint.status).toBe(200);
        await stopApi();
        const readsOnClose = leaseReads;
        await vi.advanceTimersByTimeAsync(4 * voiceHeartbeatIntervalMs);
        expect(leaseReads).toBe(readsOnClose);
    } finally {
        await stopApi();
        stopObserving();
        vi.useRealTimers();
    }
});
