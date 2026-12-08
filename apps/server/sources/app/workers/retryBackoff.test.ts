import { describe, expect, it } from "vitest";

import { resolveEqualJitterRetryDelayMs } from "./retryBackoff";

describe("resolveEqualJitterRetryDelayMs", () => {
    it("computes equal-jitter exponential backoff windows bounded by maxCapMs", () => {
        expect(resolveEqualJitterRetryDelayMs({ attempt: 1, baseCapMs: 5_000, maxCapMs: 60_000, random: () => 0 })).toBe(2_500);
        expect(resolveEqualJitterRetryDelayMs({ attempt: 1, baseCapMs: 5_000, maxCapMs: 60_000, random: () => 0.999999 })).toBe(5_000);
        expect(resolveEqualJitterRetryDelayMs({ attempt: 2, baseCapMs: 5_000, maxCapMs: 60_000, random: () => 0 })).toBe(5_000);
        expect(resolveEqualJitterRetryDelayMs({ attempt: 10, baseCapMs: 5_000, maxCapMs: 60_000, random: () => 0 })).toBe(30_000);
        expect(resolveEqualJitterRetryDelayMs({ attempt: 10, baseCapMs: 5_000, maxCapMs: 60_000, random: () => 0.999999 })).toBe(60_000);
    });

    it("rejects invalid attempt, bounds, or randomness", () => {
        expect(() => resolveEqualJitterRetryDelayMs({ attempt: 0, baseCapMs: 1_000, maxCapMs: 5_000 })).toThrow(TypeError);
        expect(() => resolveEqualJitterRetryDelayMs({ attempt: 1, baseCapMs: 0, maxCapMs: 5_000 })).toThrow(TypeError);
        expect(() => resolveEqualJitterRetryDelayMs({ attempt: 1, baseCapMs: 5_000, maxCapMs: 1_000 })).toThrow(TypeError);
        expect(() => resolveEqualJitterRetryDelayMs({ attempt: 1, baseCapMs: 1_000, maxCapMs: 5_000, random: () => 1 })).toThrow(TypeError);
    });
});
