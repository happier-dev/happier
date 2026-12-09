import { afterEach, describe, expect, it, vi } from "vitest";

const backfillBatchMock = vi.fn();
const countRemainingMock = vi.fn();

vi.mock("@/app/api/routes/voice/voiceProviderConversationIdentityBackfill", () => ({
    backfillVoiceProviderConversationIdentityBatch: (...args: unknown[]) => backfillBatchMock(...args),
    countVoiceProviderConversationIdentityBackfillRemaining: (...args: unknown[]) => countRemainingMock(...args),
}));

import { runVoiceProviderIdentityBackfill } from "./run";

describe("runVoiceProviderIdentityBackfill cost contract (W29-D)", () => {
    afterEach(() => {
        backfillBatchMock.mockReset();
        countRemainingMock.mockReset();
    });

    it("skips intermediate full-table remaining counts across 10 full batches and checks once on termination", async () => {
        let remainingConversations = 475;
        let remainingLeases = 0;

        backfillBatchMock.mockImplementation(async ({ batchSize }: { batchSize: number }) => {
            const updated = Math.min(batchSize, remainingConversations);
            remainingConversations -= updated;
            return { conversationsUpdated: updated, leasesUpdated: 0 };
        });
        countRemainingMock.mockImplementation(async () => ({
            conversations: remainingConversations,
            leases: remainingLeases,
        }));

        const result = await runVoiceProviderIdentityBackfill({
            batchSize: 50,
            timeBudgetMs: 60_000,
            batchDelayMs: 0,
        });

        expect(result).toEqual({
            stopReason: "zero",
            batches: 10,
            conversationsProcessed: 475,
            leasesProcessed: 0,
            remainingConversations: 0,
            remainingLeases: 0,
        });
        // Cost contract: 9 full batches + 1 partial terminal batch -> 1 remaining count (not 10).
        expect(countRemainingMock).toHaveBeenCalledTimes(1);
    });

    it("still reports exact remaining counts when stopping on time_budget after full batches", async () => {
        let now = 0;
        let remainingConversations = 200;

        backfillBatchMock.mockImplementation(async ({ batchSize }: { batchSize: number }) => {
            const updated = Math.min(batchSize, remainingConversations);
            remainingConversations -= updated;
            now += 40;
            return { conversationsUpdated: updated, leasesUpdated: 0 };
        });
        countRemainingMock.mockImplementation(async () => ({
            conversations: remainingConversations,
            leases: 0,
        }));

        const result = await runVoiceProviderIdentityBackfill({
            batchSize: 50,
            timeBudgetMs: 100,
            batchDelayMs: 0,
            nowMs: () => now,
        });

        expect(result).toEqual({
            stopReason: "time_budget",
            batches: 3,
            conversationsProcessed: 150,
            leasesProcessed: 0,
            remainingConversations: 50,
            remainingLeases: 0,
        });
        // 3 full batches before time_budget -> 1 remaining count at budget stop (not 3).
        expect(countRemainingMock).toHaveBeenCalledTimes(1);
    });
});
