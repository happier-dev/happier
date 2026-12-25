import { once } from "node:events";
import { createServer } from "node:net";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { voiceHeartbeatIntervalMs } from "@happier-dev/protocol/voice/hostedVoice";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { auth } from "@/app/auth/auth";
import { getHostedWorkerRolesFromEnv, getServerRoleFromEnv } from "@/config/backends";
import { prepareServerRoleWork } from "@/app/workers/serverRoleWork";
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
            VOICE_FREE_MINUTES_PER_MONTH: "2",
            VOICE_MAX_CONCURRENT_SESSIONS: "3",
            VOICE_MAX_SESSION_SECONDS: "30",
            VOICE_BRIDGE_INTERNAL_PORT: undefined,
        },
    });
});

async function startRoleApi() {
    const { startApi } = await import("@/app/api/api");
    const roleWork = prepareServerRoleWork({ env: process.env, role: getServerRoleFromEnv(process.env),
        roles: getHostedWorkerRolesFromEnv(process.env) });
    const app = await startApi(roleWork.voiceMint);
    shutdownHandlers.set("server-role-work", await roleWork.start(app));
    return app;
}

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
        mint: (baseUrl: string) => fetch(`${baseUrl}/v1/voice/token`, { method: "POST", headers, body: "{}" }),
    };
}

it("refuses hosted mint without private callbacks and admits Voice once configured", async () => {
    const { account, mint } = await createMintAccount();

    harness.resetEnv({ VOICE_BRIDGE_INTERNAL_PORT: "0" });
    const configuredApp = await startRoleApi();
    const admitted = await mint(configuredApp.listeningOrigin);
    expect(admitted.status).toBe(200);
    expect(await admitted.json()).toMatchObject({ allowed: true, leaseId: expect.any(String), token: expect.any(String) });
    await stopApi();

    harness.resetEnv();
    const unconfiguredApp = await startRoleApi();
    const refused = await mint(unconfiguredApp.listeningOrigin);
    expect(refused.status).toBe(503);
    expect(await refused.json()).toEqual({ allowed: false, reason: "voice_bridge_unavailable" });
    expect(await db.voiceSessionLease.count({ where: { accountId: account.id } })).toBe(1);
});

it("keeps Home HTTP available and refuses minting when the private callback listener fails to bind", async () => {
    const occupied = createServer();
    const listening = once(occupied, "listening");
    occupied.listen(0, "127.0.0.1");
    await listening;
    try {
        const address = occupied.address();
        if (!address || typeof address === "string") throw new Error("Missing TCP fixture address");
        harness.resetEnv({ VOICE_BRIDGE_INTERNAL_PORT: String(address.port) });
        const { account, mint } = await createMintAccount();
        const app = await startRoleApi();
        const refused = await mint(app.listeningOrigin);
        expect(refused.status).toBe(503);
        expect(await refused.json()).toEqual({ allowed: false, reason: "voice_bridge_unavailable" });
        expect(await db.voiceSessionLease.count({ where: { accountId: account.id } })).toBe(0);
    } finally {
        await new Promise<void>((resolve, reject) => occupied.close(error => error ? reject(error) : resolve()));
    }
});

it("refuses an unavailable Hosted Voice plan without reserving any minutes", async () => {
    harness.resetEnv({ VOICE_BRIDGE_INTERNAL_PORT: "0", HAPPIER_PLANS__CONFIG: "invalid" });
    const { account, mint } = await createMintAccount();
    const app = await startRoleApi();
    const refused = await mint(app.listeningOrigin);
    expect(refused.status).toBe(503);
    expect(await refused.json()).toEqual({ allowed: false, reason: "plan_config_unavailable" });
    expect(await db.voiceSessionLease.count({ where: { accountId: account.id } })).toBe(0);
});

it("starts recovery of expired attested leases even with the private listener disabled", async () => {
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

    await startRoleApi();
    await stopApi();

    expect(await db.voiceConversation.findMany({
        where: { accountId: account.id, leaseId: { in: [expired.id, fresh.id] } },
        select: { leaseId: true, durationSeconds: true },
    })).toEqual([{ leaseId: expired.id, durationSeconds: 20 }]);
});

it("keeps committed mint, claim and close off the lease scan until the due deadline", async () => {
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
            if (request.model !== "VoiceSessionLease" || request.action !== "findMany") return;
            const where = (request.args as { where?: { endedAt?: null; claimedAt?: unknown; accountId?: string } }).where;
            // Count the stale-candidate read once per sweep, separate from callback and quota reads.
            if (where?.endedAt === null && where.claimedAt && !where.accountId) leaseReads++;
        },
    });
    try {
        const app = await startRoleApi();
        await vi.waitFor(() => expect(leaseReads).toBe(1));
        await vi.advanceTimersByTimeAsync(4 * voiceHeartbeatIntervalMs);
        expect(leaseReads, "empty Home performs zero recurring lease reads").toBe(1);

        const admitted = await mint(app.listeningOrigin);
        expect(admitted.status).toBe(200);
        const granted = await admitted.json() as { leaseId: string; expiresAtMs: number };
        expect(granted).toMatchObject({ allowed: true, leaseId: expect.any(String), expiresAtMs: expect.any(Number) });
        await vi.advanceTimersByTimeAsync(0);
        await vi.advanceTimersByTimeAsync(granted.expiresAtMs - Date.now() - 1);
        expect(leaseReads, "mint does not scan before the committed expiry").toBe(1);

        // An unclaimed mint stops needing recovery at its reservation deadline.
        await vi.advanceTimersByTimeAsync(1);
        await vi.waitFor(() => expect(leaseReads).toBe(2));
        await vi.advanceTimersByTimeAsync(4 * voiceHeartbeatIntervalMs);
        expect(leaseReads).toBe(2);

        // A callback can reach this Home for a lease minted by a different replica.
        const now = new Date();
        const lease = await db.voiceSessionLease.create({ data: {
            accountId: account.id, providerId: hostedRealtimeBridgeProviderId, periodKey: resolveVoiceQuotaWindow(now).periodKey,
            providerBindingNonce: "fixture-remote-mint", grantedBy: "free", reservedSeconds: 30,
            expiresAt: new Date(now.getTime() + 2 * voiceHeartbeatIntervalMs),
        } });
        const post = (action: string, payload: object, leaseId = lease.id) => fetch(
            `http://127.0.0.1:${address.port}/internal/voice/leases/${leaseId}/${action}`,
            { method: "POST", headers: {
                authorization: `Bearer ${hostedVoiceBridgeTestEnv.VOICE_BRIDGE_INTERNAL_SECRET}`,
                "content-type": "application/json",
                connection: "close",
            }, body: JSON.stringify(payload) },
        );
        const sessionId = "fixture-remote-bridge";
        const claimed = await post("claim", { sessionId });
        expect(claimed.status).toBe(200);
        expect(await claimed.json()).toMatchObject({ ok: true, reservedSeconds: 30, attestedDurationSeconds: 0 });
        // Keep the heartbeat live beyond signed expiry to exercise the final report's ownership.
        await vi.advanceTimersByTimeAsync(1000);
        expect(leaseReads, "claim does not scan before the committed heartbeat grace").toBe(2);
        const heartbeat = await post("heartbeat", { sessionId, durationSeconds: 9 });
        expect(heartbeat.status).toBe(200);
        expect(await heartbeat.json()).toEqual({ ok: true });

        const readsAfterClaim = leaseReads;
        await vi.advanceTimersByTimeAsync(voiceHeartbeatIntervalMs);
        expect(leaseReads).toBe(readsAfterClaim);
        await vi.advanceTimersByTimeAsync(lease.expiresAt.getTime() - Date.now());
        expect(await db.voiceConversation.findUnique({ where: { leaseId: lease.id } })).toBeNull();
        const close = await post("close", { sessionId, durationSeconds: 30,
            startedAtMs: now.getTime(), endedAtMs: lease.expiresAt.getTime() });
        expect(close.status).toBe(200);
        await vi.advanceTimersByTimeAsync(1);
        await vi.waitFor(async () => expect(await db.voiceConversation.findUnique({ where: { leaseId: lease.id } }))
            .toMatchObject({ durationSeconds: 30, providerConversationId: sessionId }));
        const readsAfterSettlement = leaseReads;
        await vi.advanceTimersByTimeAsync(4 * voiceHeartbeatIntervalMs);
        expect(leaseReads).toBe(readsAfterSettlement);

        const finalMint = await mint(app.listeningOrigin);
        expect(finalMint.status).toBe(200);
        const finalLease = await finalMint.json() as { leaseId: string; expiresAtMs: number };
        const finalStartedAt = Date.now();
        expect((await post("claim", { sessionId: "early-close" }, finalLease.leaseId)).status).toBe(200);
        await vi.advanceTimersByTimeAsync(1000);
        expect((await post("close", { sessionId: "early-close", startedAtMs: finalStartedAt,
            endedAtMs: Date.now(), durationSeconds: 1 }, finalLease.leaseId)).status).toBe(200);
        await vi.advanceTimersByTimeAsync(finalLease.expiresAtMs - Date.now() - 1);
        expect(leaseReads, "close does not scan before the committed recovery deadline").toBe(readsAfterSettlement);
        await vi.advanceTimersByTimeAsync(1);
        await vi.waitFor(async () => expect(await db.voiceConversation.findUnique({ where: { leaseId: finalLease.leaseId } }))
            .toMatchObject({ durationSeconds: 1, providerConversationId: "early-close" }));
        expect(leaseReads).toBe(readsAfterSettlement + 1);

        await stopApi();
        const readsOnClose = leaseReads;
        await vi.advanceTimersByTimeAsync(4 * voiceHeartbeatIntervalMs);
        expect(leaseReads).toBe(readsOnClose);
    } finally {
        vi.useRealTimers();
        await stopApi();
        stopObserving();
    }
});

it.skipIf(process.platform === "win32")("keeps both API replicas free of worker lifecycles and mints only with the worker's bound callback", async () => {
    const directory = await mkdtemp(join(tmpdir(), "u4-"));
    harness.resetEnv({ SERVER_ROLE: "api", VOICE_BRIDGE_INTERNAL_PORT: "0",
        HAPPIER_VOICE_WORKER_SOCKET: join(directory, "voice.sock") });
    const { account, mint } = await createMintAccount();
    const publicApis: Awaited<ReturnType<typeof startRoleApi>>[] = [];
    let stopWorker: (() => Promise<void>) | undefined;
    const owners = new Set<string>();
    const stopObserving = observePrismaRequests(db, {
        after(request) {
            if (!request.action.startsWith("find")) return;
            if (request.model === "AutomationTrigger") owners.add("schedule");
            if (request.model === "AutomationRun") owners.add("reply");
            if (request.model === "VoiceSessionLease") owners.add("voice");
        },
    });
    try {
        for (let i = 0; i < 2; i++) {
            const app = await startRoleApi();
            publicApis.push(app);
            const refused = await mint(app.listeningOrigin);
            expect(refused.status).toBe(503);
            expect(await refused.json()).toEqual({ allowed: false, reason: "voice_bridge_unavailable" });
        }
        expect([...owners]).toEqual([]);

        const worker = prepareServerRoleWork({ env: process.env, role: "worker",
            roles: new Set(["runtime_worker", "connection_worker"]) });
        stopWorker = await worker.start();
        await vi.waitFor(() => expect(owners).toEqual(new Set(["voice", "schedule", "reply"])));
        const admitted = await mint(publicApis[1]!.listeningOrigin);
        expect(admitted.status).toBe(200);
        expect(await admitted.json()).toMatchObject({ allowed: true, leaseId: expect.any(String) });
        await stopWorker();
        stopWorker = undefined;
        const refusedAfterStop = await mint(publicApis[0]!.listeningOrigin);
        expect(refusedAfterStop.status).toBe(503);
        expect(await refusedAfterStop.json()).toEqual({ allowed: false, reason: "voice_bridge_unavailable" });

        const unconfiguredWorker = prepareServerRoleWork({
            env: { ...process.env, VOICE_BRIDGE_INTERNAL_SECRET: undefined },
            role: "worker",
            roles: new Set(["runtime_worker"]),
        });
        stopWorker = await unconfiguredWorker.start();
        const refusedWithoutSecret = await mint(publicApis[0]!.listeningOrigin);
        expect(refusedWithoutSecret.status).toBe(503);
        expect(await refusedWithoutSecret.json()).toEqual({ allowed: false, reason: "voice_bridge_unavailable" });
        expect(await db.voiceSessionLease.count({ where: { accountId: account.id } })).toBe(1);
    } finally {
        stopObserving();
        await stopWorker?.();
        await Promise.all(publicApis.map(app => app.close()));
        await rm(directory, { recursive: true, force: true });
    }
});

async function holdPort(port = 0) {
    const holder = createServer();
    holder.listen(port, "127.0.0.1");
    await once(holder, "listening");
    const address = holder.address();
    if (!address || typeof address === "string") throw new Error("The port holder has no TCP address");
    return { port: address.port, release: async () => { holder.close(); await once(holder, "close"); } };
}

it("takes the bridge callback port once the previous Home lets go of it, and leaves it alone after it stopped", async () => {
    const previous = await holdPort();
    const start = () => prepareServerRoleWork({
        env: { ...process.env, VOICE_BRIDGE_INTERNAL_PORT: String(previous.port) },
        role: "worker", roles: new Set(["runtime_worker"]),
    }).start();
    const claim = () => fetch(`http://127.0.0.1:${previous.port}/internal/voice/leases/test-lease/claim`, {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ sessionId: "test-session", durationSeconds: 1 }),
    }).then(response => response.status);

    let stop: (() => Promise<void>) | undefined = await start();
    let held: Awaited<ReturnType<typeof holdPort>> | undefined = previous;
    try {
        await held.release();
        held = undefined;
        await vi.waitFor(async () => expect(await claim()).toBe(401), { timeout: 5_000 });
        await stop();
        stop = undefined;

        held = await holdPort(previous.port);
        stop = await start();
        await stop();
        stop = undefined;
        await held.release();
        held = undefined;
        await new Promise(resolve => setTimeout(resolve, 1_500));
        await expect(claim()).rejects.toThrow();
    } finally {
        await stop?.();
        await held?.release();
    }
});
