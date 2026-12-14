import { afterEach, describe, expect, it, vi } from "vitest";
import { VoiceProviderConversationIdentityCollisionError } from "@/app/api/routes/voice/voiceProviderConversationIdentity";

const { warn, log, runVoiceProviderIdentityBackfillMock } = vi.hoisted(() => ({
    warn: vi.fn(), log: vi.fn(), runVoiceProviderIdentityBackfillMock: vi.fn(),
}));
vi.mock("@/utils/logging/log", () => ({ warn, log }));

vi.mock("./run", () => ({
    runVoiceProviderIdentityBackfill: (...args: unknown[]) => runVoiceProviderIdentityBackfillMock(...args),
}));

import { startVoiceProviderIdentityBackfillWorker } from "./worker";

afterEach(() => {
    runVoiceProviderIdentityBackfillMock.mockReset();
    warn.mockClear();
    log.mockClear();
    vi.useRealTimers();
});

describe("Voice provider identity upgrade reporting", () => {
    it("reports a bounded collision cause without raw provider data", async () => {
        runVoiceProviderIdentityBackfillMock.mockRejectedValueOnce(new VoiceProviderConversationIdentityCollisionError());
        await startVoiceProviderIdentityBackfillWorker().done;
        expect(warn.mock.calls.map(([fields]) => fields)).toEqual([
            { module: "voice-provider-identity-backfill", reason: "collision" },
        ]);
    });

    it("stays quiet on a startup with nothing to backfill", async () => {
        runVoiceProviderIdentityBackfillMock.mockResolvedValueOnce({ conversationsProcessed: 0, leasesProcessed: 0 });
        await startVoiceProviderIdentityBackfillWorker().done;
        expect(warn).not.toHaveBeenCalled();
        expect(log).not.toHaveBeenCalled();
    });
});

describe("startVoiceProviderIdentityBackfillWorker", () => {
    it("parks with zero timers and zero further polls once stopReason reaches zero", async () => {
        vi.useFakeTimers();
        runVoiceProviderIdentityBackfillMock
            .mockResolvedValueOnce({
                stopReason: "zero",
                batches: 1,
                conversationsProcessed: 25,
                leasesProcessed: 0,
                remainingConversations: 0,
                remainingLeases: 0,
            });

        const worker = startVoiceProviderIdentityBackfillWorker();
        await worker.done;
        expect(vi.getTimerCount()).toBe(0);

        // Advancing 10 more minutes must trigger 0 additional polls.
        await vi.advanceTimersByTimeAsync(10 * 60_000);
        expect(runVoiceProviderIdentityBackfillMock).toHaveBeenCalledTimes(1);
        expect(vi.getTimerCount()).toBe(0);

        await worker.stop();
    });
});
