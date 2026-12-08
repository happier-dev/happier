import { afterEach, describe, expect, it, vi } from "vitest";

const acquireGlobalLockMock = vi.fn();
const runVoiceProviderIdentityBackfillMock = vi.fn();

vi.mock("@/storage/globalLock", () => ({
    acquireGlobalLock: (...args: unknown[]) => acquireGlobalLockMock(...args),
}));

vi.mock("./run", () => ({
    runVoiceProviderIdentityBackfill: (...args: unknown[]) => runVoiceProviderIdentityBackfillMock(...args),
}));

import {
    assertVoiceProviderIdentityBackfillMonitorSuccess,
    startVoiceProviderIdentityBackfillWorker,
} from "./worker";

describe("assertVoiceProviderIdentityBackfillMonitorSuccess", () => {
    it("turns a handled backfill failure into a bounded monitor failure", () => {
        expect(() => assertVoiceProviderIdentityBackfillMonitorSuccess({
            status: "failed",
            reason: "collision",
        })).toThrow("voice_provider_identity_backfill_failed:collision");
    });

    it("does not fail the monitor for successful, disabled, or contended passes", () => {
        expect(() => assertVoiceProviderIdentityBackfillMonitorSuccess({
            status: "disabled",
        })).not.toThrow();
        expect(() => assertVoiceProviderIdentityBackfillMonitorSuccess({
            status: "locked",
        })).not.toThrow();
        expect(() => assertVoiceProviderIdentityBackfillMonitorSuccess({
            status: "completed",
            result: {
                stopReason: "zero",
                batches: 1,
                conversationsProcessed: 0,
                leasesProcessed: 0,
                remainingConversations: 0,
                remainingLeases: 0,
            },
        })).not.toThrow();
    });
});

describe("startVoiceProviderIdentityBackfillWorker", () => {
    afterEach(() => {
        acquireGlobalLockMock.mockReset();
        runVoiceProviderIdentityBackfillMock.mockReset();
        vi.useRealTimers();
    });

    it("parks with zero timers and zero further polls once stopReason reaches zero", async () => {
        vi.useFakeTimers();
        acquireGlobalLockMock.mockResolvedValue({
            renew: vi.fn(async () => true),
            release: vi.fn(async () => undefined),
        });
        runVoiceProviderIdentityBackfillMock
            .mockResolvedValueOnce({
                stopReason: "time_budget",
                batches: 1,
                conversationsProcessed: 100,
                leasesProcessed: 0,
                remainingConversations: 25,
                remainingLeases: 0,
            })
            .mockResolvedValueOnce({
                stopReason: "zero",
                batches: 1,
                conversationsProcessed: 25,
                leasesProcessed: 0,
                remainingConversations: 0,
                remainingLeases: 0,
            });

        const worker = startVoiceProviderIdentityBackfillWorker({
            provider: "sqlite",
            env: {
                HAPPIER_VOICE_PROVIDER_IDENTITY_BACKFILL_ENABLED: "true",
                HAPPIER_VOICE_PROVIDER_IDENTITY_BACKFILL_INTERVAL_MS: "60000",
            },
        });
        expect(worker).not.toBeNull();

        // Startup pass hits time_budget -> must schedule one next pass.
        await vi.advanceTimersByTimeAsync(0);
        expect(runVoiceProviderIdentityBackfillMock).toHaveBeenCalledTimes(1);
        expect(vi.getTimerCount()).toBe(1);

        // Next interval pass drains remaining rows (stopReason === "zero") -> must park with 0 timers.
        await vi.advanceTimersByTimeAsync(60_000);
        expect(runVoiceProviderIdentityBackfillMock).toHaveBeenCalledTimes(2);
        expect(vi.getTimerCount()).toBe(0);

        // Advancing 10 more minutes must trigger 0 additional polls.
        await vi.advanceTimersByTimeAsync(10 * 60_000);
        expect(runVoiceProviderIdentityBackfillMock).toHaveBeenCalledTimes(2);
        expect(vi.getTimerCount()).toBe(0);

        await worker?.stop();
    });
});
