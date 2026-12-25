import { createDeferred } from '@/testkit/createDeferred';
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { voiceHeartbeatGraceMs, voiceHeartbeatIntervalMs } from "@happier-dev/protocol/voice/hostedVoice";
import { createDbMocks, installDbModuleMock } from "@/app/api/testkit/dbMocks";
import { voiceReconnectWindowMs } from "./hostedVoiceLeaseLifecycle";

vi.mock(import('@/storage/prisma'), async (original) => {
    const actual = await original();
    return { ...actual, getActivePrismaRuntime: () => actual.prismaRuntime };
});

const { inHostedVoiceWrite, completeVoiceSession } = vi.hoisted(() => ({
    inHostedVoiceWrite: vi.fn(),
    completeVoiceSession: vi.fn(),
}));

const dbMocks = createDbMocks({
    voiceSessionLease: ["findMany", "findFirst", "updateMany"],
} as const);
const queryRaw = vi.fn();
installDbModuleMock({ db: { ...dbMocks.db, $queryRaw: queryRaw } });

vi.mock("./inHostedVoiceWrite", () => ({ inHostedVoiceWrite }));
vi.mock("@/app/api/routes/voice/voiceSessionComplete", () => ({ completeVoiceSession }));
vi.mock("@/utils/logging/log", () => ({ log: vi.fn(), warn: vi.fn() }));

describe("hostedVoiceLeaseSweeper W26-V exact-deadline arming cost contract", () => {
    beforeEach(() => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date("2026-12-07T18:00:00.000Z"));
        vi.clearAllMocks();
        dbMocks.reset();
        inHostedVoiceWrite.mockImplementation(async (fn: (tx: unknown) => Promise<unknown>) => fn(dbMocks.db));
        completeVoiceSession.mockResolvedValue({ ok: true });
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    it("arms for exact unclaimed reservation expiry with 0 wasted 15s polls between t=0 and expiry", async () => {
        const { startHostedVoiceLeaseSweeper } = await import("./hostedVoiceLeaseSweeper");
        const t0 = Date.now();
        const expiresAt = new Date(t0 + 120_000);
        let sweepCount = 0;

        dbMocks.db.voiceSessionLease.findMany.mockImplementation(async (args?: { where?: { endedAt?: null } }) => {
            if (args?.where && "endedAt" in args.where && args.where.endedAt === null) {
                sweepCount += 1;
            }
            return [];
        });
        queryRaw.mockImplementation(async () => {
            if (Date.now() >= expiresAt.getTime()) {
                return [{ remainingCount: 0, minEndedAt: null, minLastHeartbeatAt: null, minClaimedOnlyAt: null, minRelevantExpiresAt: null }];
            }
            return [{ remainingCount: 1, minEndedAt: null, minLastHeartbeatAt: null, minClaimedOnlyAt: null, minRelevantExpiresAt: expiresAt }];
        });

        const sweeper = startHostedVoiceLeaseSweeper();
        try {
            await vi.advanceTimersByTimeAsync(0);
            expect(sweepCount).toBe(1);

            // Advance 105s (7x the old 15s polling interval) before the 120s reservation expiry:
            // BEFORE: 7 wasted 15s polls (21 wasted SQL queries).
            // AFTER: 0 wasted polls until exact expiresAt.
            await vi.advanceTimersByTimeAsync(105_000);
            expect(sweepCount).toBe(1);

            // Advance across exact expiry (120s): fires once, sees no remaining leases, arms 0 idle timers.
            await vi.advanceTimersByTimeAsync(15_000);
            expect(sweepCount).toBe(2);

            // Settled idle: 0 further polls across another 5 minutes.
            await vi.advanceTimersByTimeAsync(300_000);
            expect(sweepCount).toBe(2);
        } finally {
            await sweeper.stop();
        }
    });

    it("arms for exact heartbeat grace deadline on active claimed lease and shortens timer immediately on wake()", async () => {
        const { startHostedVoiceLeaseSweeper } = await import("./hostedVoiceLeaseSweeper");
        const t0 = Date.now();
        let sweepCount = 0;
        let lease: {
            id: string;
            expiresAt: Date;
            claimedAt: Date | null;
            lastHeartbeatAt: Date | null;
            endedAt: Date | null;
        } | null = {
            id: "claimed-1",
            expiresAt: new Date(t0 + 180_000),
            claimedAt: new Date(t0),
            lastHeartbeatAt: new Date(t0),
            endedAt: null,
        };

        dbMocks.db.voiceSessionLease.findMany.mockImplementation(async (args?: { where?: { endedAt?: null } }) => {
            if (args?.where && "endedAt" in args.where && args.where.endedAt === null) {
                sweepCount += 1;
            }
            return [];
        });
        queryRaw.mockImplementation(async () => {
            if (!lease) {
                return [{ remainingCount: 0, minEndedAt: null, minLastHeartbeatAt: null, minClaimedOnlyAt: null, minRelevantExpiresAt: null }];
            }
            return [{
                remainingCount: 1,
                minEndedAt: lease.endedAt,
                minLastHeartbeatAt: lease.endedAt ? null : lease.lastHeartbeatAt,
                minClaimedOnlyAt: lease.endedAt || lease.lastHeartbeatAt ? null : lease.claimedAt,
                minRelevantExpiresAt: lease.endedAt || !lease.claimedAt ? lease.expiresAt : null,
            }];
        });

        const sweeper = startHostedVoiceLeaseSweeper();
        try {
            await vi.advanceTimersByTimeAsync(0);
            expect(sweepCount).toBe(1);

            // At t0 + 15s (1x voiceHeartbeatIntervalMs), heartbeat grace is still 60s away (grace = 75s):
            // 0 wasted intermediate 15s polls!
            await vi.advanceTimersByTimeAsync(voiceHeartbeatIntervalMs);
            expect(sweepCount).toBe(1);

            // Now a close lands at t0 + 15s with endedAt = t0 + 15s (or earlier) and calls wake().
            // Even though the timer was armed for t0 + 75s, wake() must run promptly and re-arm for endedAt + reconnectWindow.
            lease = {
                ...lease,
                endedAt: new Date(Date.now() - 20_000), // reconnect deadline is now + 10s (earlier than t0 + 75s!)
            };
            sweeper.wake();
            await vi.advanceTimersByTimeAsync(0);
            expect(sweepCount).toBe(2);

            // Wait 9s: still 0 extra polls before the exact reconnect deadline (10s).
            await vi.advanceTimersByTimeAsync(9_000);
            expect(sweepCount).toBe(2);

            // Advance 1s to the exact reconnect deadline (endedAt + voiceReconnectWindowMs): fires immediately!
            lease = null;
            await vi.advanceTimersByTimeAsync(1_000);
            expect(sweepCount).toBe(3);

            // Verify grace deadline constant assumptions match test intent.
            expect(voiceHeartbeatGraceMs).toBe(5 * voiceHeartbeatIntervalMs);
            expect(voiceReconnectWindowMs).toBe(2 * voiceHeartbeatIntervalMs);
        } finally {
            await sweeper.stop();
        }
    });

    it("keeps the earliest committed deadline from a wake during a sweep and replaces it with an earlier one", async () => {
        const { startHostedVoiceLeaseSweeper } = await import("./hostedVoiceLeaseSweeper");
        const startedAt = Date.now();
        const emptyRow = [{ remainingCount: 0, minEndedAt: null, minLastHeartbeatAt: null, minClaimedOnlyAt: null, minRelevantExpiresAt: null }];
        const firstRead = createDeferred<typeof emptyRow>();
        dbMocks.db.voiceSessionLease.findMany.mockResolvedValue([]);
        queryRaw.mockReturnValueOnce(firstRead.promise).mockResolvedValue(emptyRow);

        const sweeper = startHostedVoiceLeaseSweeper();
        try {
            await vi.advanceTimersByTimeAsync(0);
            expect(queryRaw).toHaveBeenCalledTimes(1);

            // The active pass has already taken its snapshot when these commits arrive.
            sweeper.wake(startedAt + 120_000);
            sweeper.wake(startedAt + 90_000);
            firstRead.resolve(emptyRow);
            await vi.advanceTimersByTimeAsync(89_999);
            expect(queryRaw).toHaveBeenCalledTimes(1);
            await vi.advanceTimersByTimeAsync(1);
            expect(queryRaw).toHaveBeenCalledTimes(2);

            sweeper.wake(startedAt + 210_000);
            sweeper.wake(startedAt + 150_000);
            await vi.advanceTimersByTimeAsync(59_999);
            expect(queryRaw).toHaveBeenCalledTimes(2);
            await vi.advanceTimersByTimeAsync(1);
            expect(queryRaw).toHaveBeenCalledTimes(3);
            await vi.advanceTimersByTimeAsync(60_000);
            expect(queryRaw).toHaveBeenCalledTimes(3);
        } finally {
            firstRead.resolve(emptyRow);
            await sweeper.stop();
        }
    });
});
