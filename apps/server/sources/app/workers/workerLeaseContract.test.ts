import { describe, expect, it } from "vitest";

import {
    isWorkerLeaseActive,
    isWorkerLeaseExpired,
    resolveWorkerLeaseExpiresAt,
    workerLeaseActiveWhere,
    workerLeaseExpiredWhere,
} from "./workerLeaseContract";

describe("workerLeaseContract", () => {
    const now = new Date("2026-12-02T15:00:00.000Z");

    it("treats leaseExpiresAt <= now as expired and > now as active without +1ms quirks", () => {
        const before = new Date(now.getTime() - 1);
        const after = new Date(now.getTime() + 1);

        expect(isWorkerLeaseExpired(before, now)).toBe(true);
        expect(isWorkerLeaseExpired(now, now)).toBe(true);
        expect(isWorkerLeaseExpired(after, now)).toBe(false);
        expect(isWorkerLeaseExpired(null, now)).toBe(false);

        expect(isWorkerLeaseActive(before, now)).toBe(false);
        expect(isWorkerLeaseActive(now, now)).toBe(false);
        expect(isWorkerLeaseActive(after, now)).toBe(true);
        expect(isWorkerLeaseActive(null, now)).toBe(false);
    });

    it("builds matching Prisma where predicates", () => {
        expect(workerLeaseExpiredWhere(now)).toEqual({ lte: now });
        expect(workerLeaseActiveWhere(now)).toEqual({ gt: now });
    });

    it("computes future lease expiry with fallback on invalid durations", () => {
        expect(resolveWorkerLeaseExpiresAt({ now, leaseDurationMs: 45_000 }).getTime() - now.getTime()).toBe(45_000);
        expect(resolveWorkerLeaseExpiresAt({ now, leaseDurationMs: Number.NaN, defaultDurationMs: 30_000 }).getTime() - now.getTime()).toBe(30_000);
        expect(resolveWorkerLeaseExpiresAt({ now, leaseDurationMs: 0, defaultDurationMs: 15_000 }).getTime() - now.getTime()).toBe(15_000);
    });
});
