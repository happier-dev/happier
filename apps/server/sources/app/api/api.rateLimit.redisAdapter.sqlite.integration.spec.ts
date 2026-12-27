import { Redis } from "ioredis";
import { expect, it, vi } from "vitest";

import { createLightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { initiateShutdown } from "@/utils/process/shutdown";

import { resolveRedisAdapterValidationRedisUrl } from "../../../scripts/resolveRedisAdapterValidationRedisUrl";
import { resolveApiRateLimitRedisNamespace } from "./utils/apiRateLimitPolicy";

it("keeps the request counters in Redis for every server of the Home when the API starts with it", async () => {
    const { redisUrl, redisMemory } = await resolveRedisAdapterValidationRedisUrl({ env: process.env });
    const env = {
        PORT: "0",
        HAPPIER_SERVER_HOST: "127.0.0.1",
        HAPPIER_SOCKET_ADAPTER: "redis-streams",
        HAPPIER_SOCKET_ADAPTER_SCOPE: `rate-limit-start-${process.pid}`,
        REDIS_URL: redisUrl,
        HAPPIER_API_RATE_LIMITS_ENABLED: "true",
        HAPPIER_API_RATE_LIMITS_GLOBAL_MAX: "0",
        HAPPIER_AUTH_KEY_CHALLENGE_REDEEM_RATE_LIMIT_MAX: "1",
    };
    const harness = await createLightSqliteHarness({ tempDirPrefix: "happier-auth-rate-limit-redis-", initAuth: true, env });
    const redis = new Redis(redisUrl);

    try {
        const { startApi } = await import("./api");
        const app = await startApi();
        const redeem = (remoteAddress: string) => app.inject({ method: "POST", url: "/v1/auth", remoteAddress, payload: {} });
        const counters = () => redis.keys(`${resolveApiRateLimitRedisNamespace(env)}*`);

        // Until its Redis connection is ready a server counts for itself, so each try has a fresh address.
        let address = 0;
        await vi.waitFor(async () => {
            address += 1;
            expect((await redeem(`192.0.2.${address}`)).statusCode).toBe(400);
            expect(await counters()).toHaveLength(1);
        }, { timeout: 10_000, interval: 100 });
        const limited = await redeem(`192.0.2.${address}`);
        expect(limited.statusCode, limited.body).toBe(429);
    } finally {
        try {
            await initiateShutdown("test cleanup");
        } finally {
            redis.disconnect();
            await harness.close();
            await redisMemory?.stop();
        }
    }
});
