import { expect, it } from "vitest";

import { createLightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { initiateShutdown } from "@/utils/process/shutdown";

it("enforces the per-IP Account admission budget when the API starts", async () => {
    const harness = await createLightSqliteHarness({
        tempDirPrefix: "happier-auth-rate-limit-",
        initAuth: true,
        env: {
            PORT: "0",
            HAPPIER_SERVER_HOST: "127.0.0.1",
            HAPPIER_API_RATE_LIMITS_ENABLED: "true",
            HAPPIER_API_RATE_LIMITS_GLOBAL_MAX: "0",
            HAPPIER_AUTH_KEY_CHALLENGE_REDEEM_RATE_LIMIT_MAX: "1",
        },
    });

    try {
        const { startApi } = await import("./api");
        const app = await startApi();
        const redeem = (remoteAddress: string) => app.inject({
            method: "POST",
            url: "/v1/auth",
            remoteAddress,
            payload: {},
        });

        // Malformed proofs never create Accounts. The second request from
        // the same address should be refused before reaching validation.
        expect((await redeem("192.0.2.1")).statusCode).toBe(400);
        const limited = await redeem("192.0.2.1");
        expect(limited.statusCode, limited.body).toBe(429);
        expect(Number(limited.headers["retry-after"])).toBeGreaterThan(0);
        expect((await redeem("192.0.2.2")).statusCode).toBe(400);
    } finally {
        try {
            await initiateShutdown('test cleanup');
        } finally {
            await harness.close();
        }
    }
});
