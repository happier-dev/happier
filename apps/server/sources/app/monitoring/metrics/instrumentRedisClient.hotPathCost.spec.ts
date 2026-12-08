import { beforeEach, describe, expect, it } from "vitest";

import { instrumentRedisClient } from "./instrumentRedisClient";
import { register } from "./registry";

async function readCounterValue(name: string, command: string, result: string): Promise<number> {
    const metrics = await register.getMetricsAsJSON();
    const metric = metrics.find((entry) => entry.name === name);
    if (!metric) return 0;
    const match = metric.values.find(
        (v) => v.labels?.command === command && v.labels?.result === result,
    );
    return match ? Number(match.value) : 0;
}

describe("W18-B instrumentRedisClient & redisMetrics hot-path cost contracts", () => {
    beforeEach(() => {
        register.resetMetrics();
    });

    it("resolves cached wrapped methods without re-invoking underlying property getters on hot calls", async () => {
        let getterInvocations = 0;
        const publishFn = async (_channel: string, _payload: string) => 1;
        const target = Object.defineProperty({}, "publish", {
            configurable: true,
            enumerable: true,
            get() {
                getterInvocations += 1;
                return publishFn;
            },
        }) as { publish: (channel: string, payload: string) => Promise<number> };

        const client = instrumentRedisClient(target);
        for (let i = 0; i < 50; i += 1) {
            await expect(client.publish("ch", "msg")).resolves.toBe(1);
        }

        // Underlying property getter must be read once when caching the method wrapper, not 50 times.
        expect(getterInvocations).toBe(1);
        expect(await readCounterValue("redis_commands_total", "publish", "ok")).toBe(50);

        // Pre-bound metric observers must keep working cleanly after register.resetMetrics().
        register.resetMetrics();
        expect(await readCounterValue("redis_commands_total", "publish", "ok")).toBe(0);
        await expect(client.publish("ch", "after-reset")).resolves.toBe(1);
        expect(await readCounterValue("redis_commands_total", "publish", "ok")).toBe(1);
    });

    it("handles sync, Promise, non-Promise thenable, and error results identically", async () => {
        const client = instrumentRedisClient({
            syncOp: (x: number) => x + 1,
            thenableOp: () => ({
                then(onFulfilled?: (v: string) => unknown) {
                    return Promise.resolve(onFulfilled ? onFulfilled("ok-thenable") : "ok-thenable");
                },
            }),
            failSync: () => {
                throw new Error("socket timeout");
            },
            failAsync: async () => {
                throw new Error("connection closed");
            },
        });

        expect(client.syncOp(41)).toBe(42);
        await expect(client.thenableOp()).resolves.toBe("ok-thenable");
        expect(() => client.failSync()).toThrow("socket timeout");
        await expect(client.failAsync()).rejects.toThrow("connection closed");

        expect(await readCounterValue("redis_commands_total", "syncOp", "ok")).toBe(1);
        expect(await readCounterValue("redis_commands_total", "thenableOp", "ok")).toBe(1);
        expect(await readCounterValue("redis_commands_total", "failSync", "error")).toBe(1);
        expect(await readCounterValue("redis_commands_total", "failAsync", "error")).toBe(1);
    });
});
