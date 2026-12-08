import { beforeEach, describe, expect, it, vi } from "vitest";

import { createDbMocks, installDbModuleMock } from "@/app/api/testkit/dbMocks";

const { inHostedVoiceWrite, completeVoiceSession } = vi.hoisted(() => ({
    inHostedVoiceWrite: vi.fn(),
    completeVoiceSession: vi.fn(),
}));

const dbMocks = createDbMocks({
    voiceSessionLease: ["findMany", "findFirst", "updateMany"],
} as const);
installDbModuleMock({ db: dbMocks.db });

vi.mock("./inHostedVoiceWrite", () => ({ inHostedVoiceWrite }));
vi.mock("@/app/api/routes/voice/voiceSessionComplete", () => ({ completeVoiceSession }));
vi.mock("@/utils/logging/log", () => ({ log: vi.fn(), warn: vi.fn() }));

describe("hostedVoiceLeaseSweeper cost contract", () => {
    beforeEach(() => {
        vi.clearAllMocks();
        dbMocks.reset();
        inHostedVoiceWrite.mockImplementation(async (fn: (tx: unknown) => Promise<unknown>) => fn(dbMocks.db));
        completeVoiceSession.mockResolvedValue({ ok: true });
    });

    it("opens zero Serializable write transactions when no voice leases are stale and bounds candidate queries", async () => {
        const { sweepHostedVoiceLeases, HOSTED_VOICE_LEASE_SWEEP_BATCH_SIZE } = await import("./hostedVoiceLeaseSweeper");
        dbMocks.db.voiceSessionLease.findMany
            .mockResolvedValueOnce([]) // stale candidates
            .mockResolvedValueOnce([]); // ready-to-settle candidates
        dbMocks.db.voiceSessionLease.findFirst.mockResolvedValueOnce(null);

        const hasRemaining = await sweepHostedVoiceLeases(new Date("2026-12-06T12:00:00.000Z"));

        expect(hasRemaining).toBe(false);
        expect(inHostedVoiceWrite).toHaveBeenCalledTimes(0);
        expect(dbMocks.db.voiceSessionLease.findMany).toHaveBeenNthCalledWith(1, expect.objectContaining({
            orderBy: [{ expiresAt: "asc" }, { id: "asc" }],
            take: HOSTED_VOICE_LEASE_SWEEP_BATCH_SIZE,
        }));
        expect(dbMocks.db.voiceSessionLease.findMany).toHaveBeenNthCalledWith(2, expect.objectContaining({
            orderBy: [{ expiresAt: "asc" }, { id: "asc" }],
            take: HOSTED_VOICE_LEASE_SWEEP_BATCH_SIZE,
        }));
    });

    it("opens inHostedVoiceWrite only when stale leases exist and skips remaining probe on a full batch", async () => {
        const { sweepHostedVoiceLeases, HOSTED_VOICE_LEASE_SWEEP_BATCH_SIZE } = await import("./hostedVoiceLeaseSweeper");
        const now = new Date("2026-12-06T12:00:00.000Z");
        const staleBatch = Array.from({ length: HOSTED_VOICE_LEASE_SWEEP_BATCH_SIZE }, (_, index) => ({
            id: `lease-${index}`,
            providerConversationId: `conv-${index}`,
            lastHeartbeatAt: new Date(now.getTime() - 120_000),
            claimedAt: new Date(now.getTime() - 180_000),
            expiresAt: new Date(now.getTime() + 60_000),
        }));
        dbMocks.db.voiceSessionLease.findMany
            .mockResolvedValueOnce(staleBatch)
            .mockResolvedValueOnce([]);
        dbMocks.db.voiceSessionLease.updateMany.mockResolvedValue({ count: 1 });

        const hasRemaining = await sweepHostedVoiceLeases(now);

        expect(hasRemaining).toBe(true);
        expect(inHostedVoiceWrite).toHaveBeenCalledTimes(1);
        expect(dbMocks.db.voiceSessionLease.updateMany).toHaveBeenCalledTimes(HOSTED_VOICE_LEASE_SWEEP_BATCH_SIZE);
        // Full batch already proves more work may remain; no extra remaining findFirst scan needed.
        expect(dbMocks.db.voiceSessionLease.findFirst).not.toHaveBeenCalled();
    });
});
