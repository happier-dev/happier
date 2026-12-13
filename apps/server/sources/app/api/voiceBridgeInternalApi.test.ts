import fastifyRateLimit from "@fastify/rate-limit";
import { expect, it, vi } from "vitest";
import { createAuthenticatedTestApp } from "./testkit/sqliteFastify";
import { voiceRoutes } from "./routes/voice/voiceRoutes";

it("does not expose bridge lease callbacks on public Home routes, even with the bridge secret", async () => {
    vi.stubEnv("VOICE_BRIDGE_INTERNAL_SECRET", "private-callback-secret");
    const app = createAuthenticatedTestApp();
    app.register(fastifyRateLimit, { global: false });
    voiceRoutes(app, () => false);
    try {
        for (const action of ["claim", "heartbeat", "close"]) {
            for (const authorization of ["Bearer incorrect-secret", "Bearer private-callback-secret"]) {
                const response = await app.inject({
                    method: "POST", url: `/internal/voice/leases/test-lease/${action}`,
                    headers: { authorization },
                    payload: { sessionId: "test-session", durationSeconds: 1 },
                });
                expect(response.statusCode).toBe(404);
            }
        }
    } finally {
        await app.close();
        vi.unstubAllEnvs();
    }
});

it("binds callbacks privately and keeps their typed secret refusals", async () => {
    const { startVoiceBridgeInternalApi } = await import("./voiceBridgeInternalApi");
    const env = { VOICE_BRIDGE_INTERNAL_PORT: "0", VOICE_BRIDGE_INTERNAL_SECRET: "private-callback-secret" };
    vi.stubEnv("VOICE_BRIDGE_INTERNAL_SECRET", "");
    const app = await startVoiceBridgeInternalApi(env);
    if (!app) throw new Error("Internal listener did not start");
    try {
        expect(app.server.address()).toMatchObject({ address: "127.0.0.1" });
        const post = (action: string, authorization?: string) => fetch(`${app.listeningOrigin}/internal/voice/leases/test-lease/${action}`, {
            method: "POST",
            headers: { "content-type": "application/json", ...(authorization ? { authorization } : {}) },
            body: JSON.stringify({ sessionId: "test-session", durationSeconds: 1 }),
        });
        for (const action of ["claim", "heartbeat", "close"]) {
            for (const authorization of [undefined, "Bearer incorrect-secret"]) {
                const response = await post(action, authorization);
                expect(response.status).toBe(401);
                expect(await response.json()).toEqual({ ok: false, reason: "unauthorized" });
            }
        }
        expect((await fetch(`${app.listeningOrigin}/v1/voice/balance`)).status).toBe(404);
    } finally {
        await app.close();
        vi.unstubAllEnvs();
    }
});

it("leaves the callback listener disabled without a port or callback secret", async () => {
    const { startVoiceBridgeInternalApi } = await import("./voiceBridgeInternalApi");
    expect(await startVoiceBridgeInternalApi({ VOICE_BRIDGE_INTERNAL_SECRET: "private-callback-secret" })).toBeNull();
    expect(await startVoiceBridgeInternalApi({ VOICE_BRIDGE_INTERNAL_PORT: "0", VOICE_BRIDGE_INTERNAL_SECRET: " " })).toBeNull();
});
