import Fastify from "fastify";
import { describe, expect, it, vi } from "vitest";

import {
    enableApiRateLimits,
    resolveApiRateLimitPluginOptions,
    resolveRouteRateLimit,
} from "./apiRateLimitPolicy";

/**
 * Minimal in-memory Redis Lua `eval` boundary implementing the exact atomic
 * rate-limit counter contract shared across multiple API replicas.
 */
function createSharedRedisEvalBoundary() {
    const entries = new Map<string, { count: number; expiresAtMs: number }>();
    let status: "ready" | "reconnecting" | "end" = "ready";
    let failEval = false;
    let evalCalls = 0;
    const keysSeen: string[] = [];

    const client = {
        get status() {
            return status;
        },
        setStatus(next: "ready" | "reconnecting" | "end") {
            status = next;
        },
        setFailEval(next: boolean) {
            failEval = next;
        },
        get evalCalls() {
            return evalCalls;
        },
        keysSeen,
        eval: vi.fn(async (
            _script: string,
            _numKeys: number,
            key: string,
            timeWindowRaw: string,
            maxRaw: string,
            continueExceedingRaw: string,
        ): Promise<[number, number]> => {
            evalCalls += 1;
            keysSeen.push(key);
            if (failEval) {
                throw new Error("ECONNRESET: simulated Redis outage");
            }
            const now = Date.now();
            const timeWindow = Number(timeWindowRaw);
            const max = Number(maxRaw);
            const continueExceeding = continueExceedingRaw === "true";
            const existing = entries.get(key);
            let count: number;
            let expiresAtMs: number;
            if (!existing || existing.expiresAtMs <= now) {
                count = 1;
                expiresAtMs = now + timeWindow;
            } else {
                count = existing.count + 1;
                expiresAtMs = continueExceeding && count > max ? now + timeWindow : existing.expiresAtMs;
            }
            entries.set(key, { count, expiresAtMs });
            return [count, Math.max(1, expiresAtMs - now)];
        }),
    };

    return client;
}

describe("apiRateLimitPolicy multi-replica Redis store (W31-G)", () => {
    it("enforces one shared cluster-wide rate limit across two API replicas instead of multiplying limits by replica count", async () => {
        const sharedRedis = createSharedRedisEvalBoundary();
        const env = {
            HAPPIER_API_RATE_LIMITS_ENABLED: "1",
            HAPPIER_API_RATE_LIMITS_ROUTE_KEY_STRATEGY: "ip-only",
            HAPPIER_SOCKET_ADAPTER: "redis-streams",
            HAPPIER_SOCKET_ADAPTER_SCOPE: "cluster-a",
            REDIS_URL: "redis://127.0.0.1:6379",
        } as const;

        const createReplica = async () => {
            const app = Fastify();
            const pluginOptions = resolveApiRateLimitPluginOptions(env, {
                redis: sharedRedis as never,
            });
            expect(pluginOptions).toHaveProperty("store");
            await app.register(import("@fastify/rate-limit"), pluginOptions);
            app.get("/v1/hot", {
                config: {
                    rateLimit: resolveRouteRateLimit(env, {
                        maxEnvKey: "HAPPIER_HOT_TEST_MAX",
                        windowEnvKey: "HAPPIER_HOT_TEST_WINDOW",
                        defaultMax: 3,
                        defaultWindow: "1 minute",
                    }),
                },
            }, async () => ({ ok: true }));
            await app.ready();
            return app;
        };

        const [podA, podB] = await Promise.all([createReplica(), createReplica()]);
        try {
            const hit = (app: typeof podA) => app.inject({
                method: "GET",
                url: "/v1/hot",
                remoteAddress: "203.0.113.42",
            });

            // 3 requests split across 2 replicas exhaust the cluster-wide max=3 budget.
            expect((await hit(podA)).statusCode).toBe(200);
            expect((await hit(podB)).statusCode).toBe(200);
            expect((await hit(podA)).statusCode).toBe(200);

            // 4th request to Pod B MUST be rejected with 429 (zero 2x multi-replica bypass).
            expect((await hit(podB)).statusCode).toBe(429);
            expect(sharedRedis.evalCalls).toBe(4);
            expect(sharedRedis.keysSeen.every((key) => key.startsWith("happier:rate-limit:cluster-a:"))).toBe(true);
        } finally {
            await Promise.all([podA.close(), podB.close()]);
        }
    });

    it("fails closed to bounded per-pod local enforcement during a Redis outage instead of 500s or bypassing rate limits", async () => {
        const sharedRedis = createSharedRedisEvalBoundary();
        sharedRedis.setFailEval(true);
        const env = {
            HAPPIER_API_RATE_LIMITS_ENABLED: "1",
            HAPPIER_API_RATE_LIMITS_ROUTE_KEY_STRATEGY: "ip-only",
            HAPPIER_SOCKET_ADAPTER: "redis-streams",
            REDIS_URL: "redis://127.0.0.1:6379",
        } as const;

        const app = Fastify();
        await app.register(
            import("@fastify/rate-limit"),
            resolveApiRateLimitPluginOptions(env, { redis: sharedRedis as never }),
        );
        app.get("/v1/protected", {
            config: {
                rateLimit: resolveRouteRateLimit(env, {
                    maxEnvKey: "HAPPIER_PROTECTED_TEST_MAX",
                    windowEnvKey: "HAPPIER_PROTECTED_TEST_WINDOW",
                    defaultMax: 2,
                    defaultWindow: "1 minute",
                }),
            },
        }, async () => ({ ok: true }));
        await app.ready();

        try {
            const hit = () => app.inject({ method: "GET", url: "/v1/protected", remoteAddress: "198.51.100.8" });
            expect((await hit()).statusCode).toBe(200);
            expect((await hit()).statusCode).toBe(200);
            // Still rejects at max=2 even while Redis is throwing errors (never 500, never bypassed).
            expect((await hit()).statusCode).toBe(429);
            expect(sharedRedis.evalCalls).toBe(3);
        } finally {
            await app.close();
        }
    });

    it("keeps single-replica default deployments 100% in-memory with zero Redis store wiring", async () => {
        const env = {
            HAPPIER_API_RATE_LIMITS_ENABLED: "1",
            HAPPIER_API_RATE_LIMITS_GLOBAL_MAX: "10",
            HAPPIER_API_RATE_LIMITS_GLOBAL_WINDOW: "1 minute",
        } as const;

        const options = resolveApiRateLimitPluginOptions(env);
        expect(options).not.toHaveProperty("store");
        expect(options).not.toHaveProperty("redis");

        const app = Fastify();
        await enableApiRateLimits(app, env);
        app.get("/ping", async () => ({ ok: true }));
        await app.ready();
        try {
            expect((await app.inject({ method: "GET", url: "/ping" })).statusCode).toBe(200);
        } finally {
            await app.close();
        }
    });
});
