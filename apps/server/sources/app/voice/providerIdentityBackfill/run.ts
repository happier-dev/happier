import {
    backfillVoiceProviderConversationIdentityBatch,
    countVoiceProviderConversationIdentityBackfillRemaining,
    type VoiceProviderConversationIdentityBackfillBatchResult,
} from "@/app/api/routes/voice/voiceProviderConversationIdentityBackfill";
import { delay } from "@/utils/runtime/delay";
import { DEFAULT_VOICE_PROVIDER_IDENTITY_BACKFILL_BATCH_SIZE } from "./config";

export async function runVoiceProviderIdentityBackfill(params: Readonly<{
    batchSize?: number;
    signal?: AbortSignal;
    timeBudgetMs?: number;
    batchDelayMs?: number;
    nowMs?: () => number;
    wait?: (ms: number, signal?: AbortSignal) => Promise<void>;
    onBatchCompleted?: (batch: VoiceProviderConversationIdentityBackfillBatchResult) => void | Promise<void>;
}> = {}) {
    const nowMs = params.nowMs ?? Date.now;
    const startedAt = nowMs();
    const timeBudgetExpired = () => params.timeBudgetMs !== undefined && nowMs() - startedAt >= params.timeBudgetMs;
    let batches = 0;
    let conversationsProcessed = 0;
    let leasesProcessed = 0;
    const result = (stopReason: "zero" | "aborted" | "time_budget", remaining?: { conversations: number; leases: number }) => ({
        stopReason, batches, conversationsProcessed, leasesProcessed,
        remainingConversations: remaining?.conversations,
        remainingLeases: remaining?.leases,
    });
    while (!params.signal?.aborted) {
        if (batches > 0 && timeBudgetExpired()) {
            return result("time_budget", await countVoiceProviderConversationIdentityBackfillRemaining());
        }
        const batch = await backfillVoiceProviderConversationIdentityBatch({
            batchSize: params.batchSize ?? DEFAULT_VOICE_PROVIDER_IDENTITY_BACKFILL_BATCH_SIZE,
        });
        batches += 1;
        conversationsProcessed += batch.conversationsUpdated;
        leasesProcessed += batch.leasesUpdated;
        await params.onBatchCompleted?.(batch);
        if (!batch.hasMore) return result("zero", { conversations: 0, leases: 0 });
        try {
            if (params.batchDelayMs && !timeBudgetExpired()) {
                await (params.wait ?? delay)(params.batchDelayMs, params.signal);
            } else {
                await new Promise<void>(resolve => setImmediate(resolve));
            }
        } catch (error) {
            if (!params.signal?.aborted) throw error;
        }
    }
    return result("aborted");
}

export type VoiceProviderIdentityBackfillRunResult = Awaited<ReturnType<typeof runVoiceProviderIdentityBackfill>>;

export async function verifyVoiceProviderIdentityBackfillZero(params: Readonly<{
    stabilityMs: number;
    signal?: AbortSignal;
    wait?: (ms: number, signal?: AbortSignal) => Promise<void>;
}>) {
    const first = await countVoiceProviderConversationIdentityBackfillRemaining();
    if (first.conversations !== 0 || first.leases !== 0) return { stableZero: false, first, second: first };
    await (params.wait ?? delay)(params.stabilityMs, params.signal);
    const second = await countVoiceProviderConversationIdentityBackfillRemaining();
    return { stableZero: second.conversations === 0 && second.leases === 0, first, second };
}
