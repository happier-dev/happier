import fastifyRateLimit from "@fastify/rate-limit";
import { once } from "node:events";
import { createConnection, type AddressInfo } from "node:net";
import jwt from "jsonwebtoken";
import { expect, it, vi } from "vitest";
import { z } from "zod/mini";
import { createVoiceRealtimeBridge, voiceHeartbeatIntervalMs } from "../../../../../../../packages/voice-realtime-bridge/src/index";
import { createVoiceLeaseHttpCallbacks } from "../../../../../../../packages/voice-realtime-bridge/src/serve";
import { createAuthenticatedTestApp } from "@/app/api/testkit/sqliteFastify";
import { resolveVoiceQuotaWindow } from "@/app/voice/voiceQuotaWindow";
import { db } from "@/storage/db";
import { createDatabaseIntegrationHarness } from "@/testkit/databaseIntegrationHarness";
import { registerVoiceMintRoute } from "./registerVoiceMintRoute";
import { voiceRoutes } from "./voiceRoutes";
import { startVoiceBridgeInternalApi } from "../../voiceBridgeInternalApi";

it("projects the authenticated account balance and admits only known personas and purposes", async () => {
    const harness = await createDatabaseIntegrationHarness({ tempDirPrefix: "voice-balance-", env: {
        HAPPIER_FEATURE_VOICE__ENABLED: "true",
        VOICE_FREE_MINUTES_PER_MONTH: "2",
        VOICE_BRIDGE_WS_URL: "ws://localhost/v1/realtime",
        VOICE_BRIDGE_SIGNING_SECRET: "test-signing",
        VOICE_BRIDGE_INTERNAL_SECRET: "test-internal",
    } });
    const app = createAuthenticatedTestApp();
    app.register(fastifyRateLimit, { global: false });
    voiceRoutes(app, () => true);
    try {
        const account = await db.account.create({ data: { encryptionMode: "plain" } });
        const headers = { "x-test-user-id": account.id };
        const mint = (payload: object) => app.inject({ method: "POST", url: "/v1/voice/token", headers, payload });
        const balance = () => app.inject({ method: "GET", url: "/v1/voice/balance", headers });
        const response = await balance();
        expect(response.statusCode).toBe(200);
        expect(response.json()).toMatchObject({
            status: "ready", remainingSeconds: 120, monthlyIncludedSeconds: 120, packRemainingSeconds: 0,
            planId: null, canPurchaseTopUp: false, resetsAt: expect.any(String),
        });
        expect((await mint({ personaId: "unknown" })).statusCode).toBe(400);
        expect((await mint({ purpose: "unknown" })).statusCode).toBe(400);
        const admission = await mint({ purpose: "dictation", personaId: "nora" });
        expect(admission.statusCode, admission.body).toBe(200);
        expect(admission.json()).toMatchObject({ purpose: "dictation", personaId: "nora", reservedSeconds: 120 });
        expect(jwt.verify(admission.json().token, "test-signing")).toMatchObject({ purpose: "dictation", personaId: "nora" });
        expect((await balance()).json()).toMatchObject({ status: "depleted", remainingSeconds: 0 });
        harness.resetEnv({ VOICE_FREE_MINUTES_PER_MONTH: "0" });
        expect((await balance()).json()).toMatchObject({ status: "no_minutes_on_plan", remainingSeconds: 0, monthlyIncludedSeconds: 0 });
        expect((await mint({})).json()).toEqual({ allowed: false, reason: "voice_balance_depleted" });
    } finally {
        await app.close();
        await harness.close();
    }
});

it("claims the lease once across replicas and settles its durable heartbeat after a crash", async () => {
    const signingSecret = "loopback-signing-secret";
    const internalSecret = "loopback-internal-secret";
    const harness = await createDatabaseIntegrationHarness({ tempDirPrefix: "hosted-voice-", env: {
        HAPPIER_FEATURE_VOICE__ENABLED: "true",
        VOICE_FREE_MINUTES_PER_MONTH: "2",
        VOICE_MAX_CONCURRENT_SESSIONS: "1",
        VOICE_MAX_SESSION_SECONDS: "60",
        VOICE_BRIDGE_SIGNING_SECRET: signingSecret,
        VOICE_BRIDGE_INTERNAL_SECRET: internalSecret,
    } });
    const makeBridge = (apiUrl: string, loseClose: boolean) => {
        const callbacks = createVoiceLeaseHttpCallbacks(apiUrl, internalSecret);
        return createVoiceRealtimeBridge({
            ...callbacks,
            closeLease: loseClose ? async () => {} : callbacks.closeLease,
            verifyLease(token) {
                const claims = jwt.verify(token, signingSecret, { algorithms: ["HS256"] });
                return typeof claims !== "string" && typeof claims.leaseId === "string" && typeof claims.exp === "number"
                    ? { leaseId: claims.leaseId, exp: claims.exp } : null;
            },
            stt() { throw new Error("No audio requested"); },
            async *llm() { throw new Error("No reply requested"); },
            async *tts() { throw new Error("No synthesis requested"); },
        });
    };
    const app = createAuthenticatedTestApp();
    app.register(fastifyRateLimit, { global: false });
    voiceRoutes(app, () => internalApp?.server.listening === true);
    const apiUrl = await app.listen({ host: "127.0.0.1", port: 0 });
    const internalApp = await startVoiceBridgeInternalApi({ VOICE_BRIDGE_INTERNAL_PORT: "0" });
    if (!internalApp) throw new Error("Internal listener did not start");
    const internalUrl = internalApp.listeningOrigin;
    const bridge = makeBridge(internalUrl, true);
    const replica = makeBridge(internalUrl, false);
    try {
        bridge.server.listen(0, "127.0.0.1");
        replica.server.listen(0, "127.0.0.1");
        await Promise.all([once(bridge.server, "listening"), once(replica.server, "listening")]);
        const port = (bridge.server.address() as AddressInfo).port;
        const endpointUrl = `ws://127.0.0.1:${port}/v1/realtime`;
        harness.resetEnv({ VOICE_BRIDGE_WS_URL: endpointUrl });
        // Keep real network I/O while controlling lease expiry and heartbeat time.
        vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
        const account = await db.account.create({ data: { encryptionMode: "plain" } });
        const now = new Date();
        await db.voiceConversation.create({ data: {
            accountId: account.id, providerId: "elevenlabs_agents", providerConversationId: account.id,
            startedAt: now, endedAt: now, durationSeconds: 90, grantedBy: "free",
            grantPeriodKey: resolveVoiceQuotaWindow(now).periodKey,
        } });
        const post = (path: string, payload: object) => fetch(`${apiUrl}${path}`, {
            method: "POST",
            headers: { "content-type": "application/json", "x-test-user-id": account.id },
            body: JSON.stringify(payload),
        });
        const mint = () => post("/v1/voice/token", {});
        const results = await Promise.all([mint(), mint()]);
        const bodies = await Promise.all(results.map(response => response.json()));
        expect(results.map(response => response.status).sort(), JSON.stringify(bodies)).toEqual([200, 403]);
        const admission = z.object({
            allowed: z.literal(true), token: z.string(), leaseId: z.string(), bindingNonce: z.string(),
            expiresAtMs: z.number(), endpointUrl: z.literal(endpointUrl), reservedSeconds: z.literal(30),
        }).parse(bodies[results.findIndex(response => response.status === 200)]);
        expect(bodies[results.findIndex(response => response.status === 403)]).toEqual({ allowed: false, reason: "voice_balance_depleted" });
        expect(jwt.verify(admission.token, signingSecret, { algorithms: ["HS256"] })).toMatchObject({
            leaseId: admission.leaseId, exp: admission.expiresAtMs / 1000,
            personaId: "clara", purpose: "conversation",
        });

        const internalPath = `/internal/voice/leases/${admission.leaseId}`;
        const internal = (action: string, payload: object) => fetch(internalUrl + internalPath + action, {
            method: "POST",
            headers: { "content-type": "application/json", authorization: `Bearer ${internalSecret}` },
            body: JSON.stringify(payload),
        });
        expect((await post(internalPath + "/claim", { sessionId: "client-only" })).status).toBe(404);
        const protocols = ["realtime", `openai-insecure-api-key.${admission.token}`];
        const socket = new WebSocket(admission.endpointUrl, protocols);
        const sessionId = await new Promise<string>((resolve, reject) => {
            socket.addEventListener("error", reject, { once: true });
            socket.addEventListener("message", event => resolve(JSON.parse(event.data).session.id), { once: true });
        });
        const duplicate = createConnection((replica.server.address() as AddressInfo).port, "127.0.0.1");
        await once(duplicate, "connect");
        duplicate.write([
            "GET /v1/realtime HTTP/1.1", "Host: localhost", "Connection: Upgrade", "Upgrade: websocket",
            "Sec-WebSocket-Version: 13", "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==",
            `Authorization: Bearer ${admission.token}`, "", "",
        ].join("\r\n"));
        const [rejection] = await once(duplicate, "data");
        duplicate.destroy();
        expect(String(rejection)).toMatch(/^HTTP\/1\.1 409 Conflict/);
        const closed = new Promise(resolve => socket.addEventListener("close", resolve, { once: true }));
        await vi.advanceTimersByTimeAsync(voiceHeartbeatIntervalMs);
        const row = () => db.voiceSessionLease.findUniqueOrThrow({ where: { id: admission.leaseId } });
        for (let attempt = 0; attempt < 100 && (await row()).attestedDurationSeconds !== 15; attempt++) {
            await new Promise(resolve => setTimeout(resolve, 20));
        }
        expect(await row()).toMatchObject({ attestedDurationSeconds: 15, endedAt: null });
        const complete = () => post("/v1/voice/session/complete", {
            leaseId: admission.leaseId, providerConversationId: sessionId, durationSeconds: 0,
        });
        expect((await complete()).status).toBe(503);
        for (const [id, seconds] of [[sessionId, 14], [sessionId, 31], ["wrong-session", 20]] as const) {
            const response = await internal("/heartbeat", { sessionId: id, durationSeconds: seconds });
            expect(response.status).toBe(200);
            expect(await response.json()).toEqual({ ok: true });
        }
        expect(await row()).toMatchObject({ attestedDurationSeconds: 15, endedAt: null });
        bridge.close();
        await closed;
        expect(await row()).toMatchObject({ attestedDurationSeconds: 15, endedAt: null });
        vi.setSystemTime(admission.expiresAtMs);

        const next = await (await mint()).json();
        expect(next).toMatchObject({ allowed: true, reservedSeconds: 15 });
        expect(await db.voiceConversation.count({ where: { leaseId: admission.leaseId } })).toBe(0);
        for (const response of [await complete(), await complete()]) {
            const body = await response.json();
            expect(response.status, JSON.stringify(body)).toBe(200);
            expect(body).toEqual({ ok: true, durationSeconds: 15 });
        }
        expect(await db.voiceConversation.count({ where: { leaseId: admission.leaseId } })).toBe(1);
        const { leaseId: nextLeaseId, token: nextToken } = z.object({ leaseId: z.string(), token: z.string() }).parse(next);
        const clean = new WebSocket(`ws://127.0.0.1:${(replica.server.address() as AddressInfo).port}/v1/realtime`,
            ["realtime", `openai-insecure-api-key.${nextToken}`]);
        const cleanSessionId = await new Promise<string>((resolve, reject) => {
            clean.addEventListener("error", reject, { once: true });
            clean.addEventListener("message", event => resolve(JSON.parse(event.data).session.id), { once: true });
        });
        const cleanClosed = new Promise(resolve => clean.addEventListener("close", resolve, { once: true }));
        vi.setSystemTime(Date.now() + 500);
        clean.close();
        await cleanClosed;
        const cleanRow = () => db.voiceSessionLease.findUniqueOrThrow({ where: { id: nextLeaseId } });
        for (let attempt = 0; attempt < 100 && !(await cleanRow()).endedAt; attempt++) {
            await new Promise(resolve => setTimeout(resolve, 20));
        }
        expect(await cleanRow()).toMatchObject({ attestedDurationSeconds: 1, endedAt: expect.any(Date) });
        const reconnected = new WebSocket(`ws://127.0.0.1:${(replica.server.address() as AddressInfo).port}/v1/realtime`,
            ["realtime", `openai-insecure-api-key.${nextToken}`]);
        const reconnectedId = await new Promise<string>((resolve, reject) => {
            reconnected.addEventListener("error", reject, { once: true });
            reconnected.addEventListener("message", event => resolve(JSON.parse(event.data).session.id), { once: true });
        });
        expect(reconnectedId).not.toBe(cleanSessionId);
        const reconnectedClosed = new Promise(resolve => reconnected.addEventListener("close", resolve, { once: true }));
        vi.setSystemTime(Date.now() + 500);
        reconnected.close();
        await reconnectedClosed;
        await vi.waitFor(async () => expect(await cleanRow()).toMatchObject({
            providerConversationId: reconnectedId, attestedDurationSeconds: 2, endedAt: expect.any(Date),
        }));
        expect((await post("/v1/voice/session/complete", { leaseId: nextLeaseId, providerConversationId: cleanSessionId })).status).toBe(404);
        const completion = await post("/v1/voice/session/complete", { leaseId: nextLeaseId, providerConversationId: reconnectedId });
        expect(completion.status).toBe(200);
        expect(await completion.json()).toEqual({ ok: true, durationSeconds: 2 });
    } finally {
        vi.useRealTimers();
        bridge.close();
        replica.close();
        await internalApp.close();
        await app.close();
        await harness.close();
    }
});


it("clamps the global UTC-day grant and refuses concurrent minting across accounts at the cap", async () => {
    const harness = await createDatabaseIntegrationHarness({ tempDirPrefix: "voice-global-", env: {
        HAPPIER_FEATURE_VOICE__ENABLED: "true",
        VOICE_FREE_MINUTES_PER_MONTH: "10",
        VOICE_MAX_SESSION_SECONDS: "60",
        VOICE_GLOBAL_MAX_MINUTES_PER_DAY: "1",
        VOICE_BRIDGE_WS_URL: "ws://localhost/v1/realtime",
        VOICE_BRIDGE_SIGNING_SECRET: "test-signing",
        VOICE_BRIDGE_INTERNAL_SECRET: "test-internal",
    } });
    const app = createAuthenticatedTestApp();
    registerVoiceMintRoute(app, "/v1/voice/token", undefined, () => true);
    try {
        // Other PostgreSQL contract files share the disposable database.
        // Give this global census a UTC day of its own.
        const now = new Date();
        now.setUTCDate(now.getUTCDate() + 2);
        now.setUTCHours(12, 0, 0, 0);
        vi.useFakeTimers({ toFake: ["Date"] });
        vi.setSystemTime(now);
        const first = await db.account.create({ data: { encryptionMode: "plain" } });
        const second = await db.account.create({ data: { encryptionMode: "plain" } });
        await db.voiceConversation.create({ data: {
            accountId: first.id, providerId: "elevenlabs_agents", providerConversationId: first.id,
            createdAt: now, startedAt: now, endedAt: now, durationSeconds: 37, grantedBy: "free",
            grantPeriodKey: resolveVoiceQuotaWindow(now).periodKey,
        } });
        const mint = (id: string) => app.inject({
            method: "POST", url: "/v1/voice/token", headers: { "x-test-user-id": id }, payload: {},
        });
        const results = await Promise.all([mint(first.id), mint(second.id)]);
        const bodies = results.map(response => response.json());
        expect(results.map(response => response.statusCode).sort(), JSON.stringify(bodies)).toEqual([200, 503]);
        expect(bodies).toContainEqual(expect.objectContaining({ allowed: true, reservedSeconds: 23 }));
        expect(bodies).toContainEqual({ allowed: false, reason: "voice_global_cap_reached" });
    } finally {
        vi.useRealTimers();
        await app.close();
        await harness.close();
    }
});
