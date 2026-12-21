import { beforeEach, describe, expect, it, vi } from "vitest";

import { createDbMocks, installDbModuleMock } from "@/app/api/testkit/dbMocks";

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
const executeRaw = vi.fn();
const queryRaw = vi.fn();
const db = { ...dbMocks.db, $executeRaw: executeRaw, $queryRaw: queryRaw };
installDbModuleMock({ db });

vi.mock("./inHostedVoiceWrite", () => ({ inHostedVoiceWrite }));
vi.mock("@/app/api/routes/voice/voiceSessionComplete", () => ({ completeVoiceSession }));
vi.mock("@/utils/logging/log", () => ({ log: vi.fn(), warn: vi.fn() }));

describe("hostedVoiceLeaseSweeper cost contract", () => {
    beforeEach(() => {
        vi.clearAllMocks();
        dbMocks.reset();
        inHostedVoiceWrite.mockImplementation(async (fn: (tx: unknown) => Promise<unknown>) => fn(db));
        completeVoiceSession.mockResolvedValue({ ok: true });
    });

    it("opens zero Serializable write transactions when no voice leases are stale and bounds candidate queries", async () => {
        const { sweepHostedVoiceLeases, HOSTED_VOICE_LEASE_SWEEP_BATCH_SIZE } = await import("./hostedVoiceLeaseSweeper");
        dbMocks.db.voiceSessionLease.findMany
            .mockResolvedValueOnce([]) // stale candidates
            .mockResolvedValueOnce([]); // ready-to-settle candidates
        queryRaw.mockResolvedValueOnce([{
            remainingCount: 0,
            minEndedAt: null,
            minLastHeartbeatAt: null,
            minClaimedOnlyAt: null,
            minRelevantExpiresAt: null,
        }]);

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

    it("expires a full batch of stale claims in one write and skips the remaining probe", async () => {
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
        expect(executeRaw.mock.calls.length + dbMocks.db.voiceSessionLease.updateMany.mock.calls.length).toBe(1);
        // Full batch already proves more work may remain; no extra remaining aggregate scan needed.
        expect(queryRaw).not.toHaveBeenCalled();
        expect(dbMocks.db.voiceSessionLease.findFirst).not.toHaveBeenCalled();
    });
});
