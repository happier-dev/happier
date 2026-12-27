import { resolveEffectiveRetentionDomains } from "@/app/retention/config/retentionPolicyState";
import { pruneExpiredVoiceSessionLeases, VOICE_SESSION_LEASE_PRUNE_BATCH_SIZE } from "@/app/voice/pruneExpiredVoiceSessionLeases";
import type { RetentionRule } from "@/app/retention/runtime/retentionRuleRegistry";

export function createVoiceSessionLeaseRetentionRule(): RetentionRule {
    let dryRunOffset = 0;
    return {
        id: "voiceSessionLeases",
        run: async ({ policy, batchSize, dryRun, maxDeletesPerRulePerRun, maxCandidatesPerRulePerRun, now }) => {
            const domainPolicy = resolveEffectiveRetentionDomains(policy).voiceSessionLeases;
            if (domainPolicy.mode === "keep_forever") {
                return { id: "voiceSessionLeases", deleted: 0 };
            }

            const cutoff = new Date(now.getTime() - domainPolicy.days * 24 * 60 * 60 * 1000);
            const limit = Math.max(1, Math.min(batchSize, maxDeletesPerRulePerRun,
                maxCandidatesPerRulePerRun ?? batchSize, VOICE_SESSION_LEASE_PRUNE_BATCH_SIZE));
            const deleted = await pruneExpiredVoiceSessionLeases({
                cutoff,
                now,
                limit,
                dryRun,
                dryRunOffset,
            });
            if (dryRun) dryRunOffset += deleted;
            return { id: "voiceSessionLeases", deleted, candidatesExamined: deleted, hasMore: deleted === limit };
        },
    };
}
