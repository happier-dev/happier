import { once } from "node:events";
import { createServer } from "node:net";
import { voiceHeartbeatIntervalMs } from "@happier-dev/protocol/voice/hostedVoice";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { auth } from "@/app/auth/auth";
import { resolveVoiceQuotaWindow } from "@/app/voice/voiceQuotaWindow";
import { db } from "@/storage/db";
import { createDatabaseIntegrationHarness } from "@/testkit/databaseIntegrationHarness";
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

beforeEach(async () => {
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
    try { await stopApi(); }
    finally { await harness?.close(); }
});

async function createMintAccount() {
    const account = await db.account.create({ data: { encryptionMode: "plain" } });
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
    const account = await db.account.create({ data: { encryptionMode: "plain" } });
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

it("keeps one heartbeat interval while Home is running and clears it on close", async () => {
    const { startApi } = await import("@/app/api/api");
    let fires = 0;
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    const schedule = globalThis.setInterval;
    const observeTimer = vi.spyOn(globalThis, "setInterval").mockImplementation((callback, delay, ...args) => {
        if (delay !== voiceHeartbeatIntervalMs) return schedule(callback, delay, ...args);
        return schedule(() => {
            fires++;
            callback(...args);
        }, delay);
    });
    try {
        await startApi();
        await vi.advanceTimersByTimeAsync(voiceHeartbeatIntervalMs - 1);
        expect(fires).toBe(0);
        await vi.advanceTimersByTimeAsync(1);
        expect(fires).toBe(1);
        await vi.advanceTimersByTimeAsync(voiceHeartbeatIntervalMs);
        expect(fires).toBe(2);
        await stopApi();
        await vi.advanceTimersByTimeAsync(4 * voiceHeartbeatIntervalMs);
        expect(fires).toBe(2);
    } finally {
        observeTimer.mockRestore();
        vi.useRealTimers();
    }
});
