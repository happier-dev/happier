import fastifyRateLimit from "@fastify/rate-limit";
import Fastify from "fastify";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { createAuthenticatedTestApp } from "./testkit/sqliteFastify";
import { voiceRoutes } from "./routes/voice/voiceRoutes";
import { enableErrorHandlers } from "./utils/enableErrorHandlers";
import { enableOptionalStatics } from "./utils/enableOptionalStatics";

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

it("keeps the App's pages on the public Home and off the callback listener", async () => {
    const uiDir = await mkdtemp(join(tmpdir(), "voice-callback-ui-"));
    await writeFile(join(uiDir, "index.html"), "<!doctype html><title>App</title>");
    vi.stubEnv("HAPPIER_SERVER_UI_DIR", uiDir);
    vi.stubEnv("HAPPIER_SERVER_UI_PREFIX", "/");
    const { startVoiceBridgeInternalApi } = await import("./voiceBridgeInternalApi");
    const callback = await startVoiceBridgeInternalApi({ VOICE_BRIDGE_INTERNAL_PORT: "0", VOICE_BRIDGE_INTERNAL_SECRET: "private-callback-secret" });
    const home = Fastify();
    try {
        if (!callback) throw new Error("Internal listener did not start");
        // The order in which the public Home registers them.
        enableOptionalStatics(home);
        enableErrorHandlers(home as unknown as Parameters<typeof enableErrorHandlers>[0]);
        for (const path of ["/", "/terminal/connect?key=1", "/user.profile"]) {
            const page = await home.inject({ method: "GET", url: path });
            expect([path, page.statusCode, page.headers["content-type"]]).toEqual([path, 200, "text/html; charset=utf-8"]);
            const refused = await fetch(`${callback.listeningOrigin}${path}`);
            expect([path, refused.status, refused.headers.get("content-type")]).toEqual([path, 404, "application/json; charset=utf-8"]);
        }
        const unknownApi = await home.inject({ method: "GET", url: "/v1/unknown-route" });
        expect([unknownApi.statusCode, unknownApi.json()]).toEqual([404, { error: "Not found" }]);
    } finally {
        await callback?.close();
        await home.close();
        vi.unstubAllEnvs();
        await rm(uiDir, { recursive: true, force: true });
    }
});

it("leaves the callback listener disabled without a port or callback secret", async () => {
    const { startVoiceBridgeInternalApi } = await import("./voiceBridgeInternalApi");
    expect(await startVoiceBridgeInternalApi({ VOICE_BRIDGE_INTERNAL_SECRET: "private-callback-secret" })).toBeNull();
    expect(await startVoiceBridgeInternalApi({ VOICE_BRIDGE_INTERNAL_PORT: "0", VOICE_BRIDGE_INTERNAL_SECRET: " " })).toBeNull();
});
