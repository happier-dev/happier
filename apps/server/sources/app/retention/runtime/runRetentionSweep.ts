import type { ForwardManagedPluginWebhookOperation } from '@/app/api/socket/managedPluginWebhookDispatcher';
import { readRetentionDomainDefinitions } from '@/app/retention/config/retentionDomains';
import type { RetentionPolicy } from '@/app/retention/config/retentionPolicyTypes';

import { resolveSweepLimitTable } from './retentionTierBatches';
import { createRetentionRuleRegistry } from './retentionRuleRegistry';
import { logRetentionScanCheckpointFailed } from './retentionRunLogging';

type RetentionRuleStopReason = 'exhausted' | 'time_budget' | 'row_budget' | 'candidate_budget' | 'stalled';

type RetentionRuleSweepDetail = {
    deleted: number;
    removed: number;
    moreRemain: boolean | null;
    deferred?: number;
    expiredRowsDeleted?: number;
    candidatesExamined: number;
    batches: number;
    stopReason: RetentionRuleStopReason;
};

export type RetentionSweepResult = Readonly<{
    deleted: number;
    byRule: Readonly<Record<string, number>>;
    details: Readonly<Record<string, Readonly<RetentionRuleSweepDetail>>>;
}>;

export async function runRetentionSweep(params: {
    policy: RetentionPolicy;
    env?: NodeJS.ProcessEnv;
    now?: Date;
    scheduled?: true;
    readClockMs?: () => number;
    /** Present where this process serves the computers' connections. */
    forwardManagedPluginWebhook?: ForwardManagedPluginWebhookOperation;
}): Promise<RetentionSweepResult> {
    const now = params.now ?? new Date();
    const readClockMs = params.readClockMs ?? Date.now;
    const registry = createRetentionRuleRegistry(resolveSweepLimitTable(params.env), params.forwardManagedPluginWebhook)
        .filter(rule => params.scheduled || !rule.scheduledMaintenance);
    const standingWindowRuleIds = new Set<string>(readRetentionDomainDefinitions()
        .filter(definition => definition.runsWhenGlobalPolicyIsDisabled).map(definition => definition.id));
    const byRule: Record<string, number> = {};
    const details: Record<string, RetentionRuleSweepDetail> = {};
    let deleted = 0;

    const deadline = readClockMs() + (params.policy.sweepTimeBudgetMs ?? 10_000);
    const maxCandidates = params.policy.maxCandidatesPerRulePerRun ?? 10_000;
    const active = new Set(registry.map((rule) => rule.id));

    for (const rule of registry) {
        details[rule.id] = {
            deleted: 0,
            removed: 0,
            moreRemain: null,
            candidatesExamined: 0,
            batches: 0,
            stopReason: 'exhausted',
        };
        byRule[rule.id] = 0;
    }

    while (active.size > 0 && readClockMs() < deadline) {
        let roundMadeProgress = false;
        for (const rule of registry) {
            if (!active.has(rule.id)) continue;
            const detail = details[rule.id]!;
            const remainingDeletes = params.policy.maxDeletesPerRulePerRun - detail.deleted;
            const remainingCandidates = maxCandidates - detail.candidatesExamined;
            if (remainingDeletes <= 0) {
                detail.stopReason = 'row_budget';
                active.delete(rule.id);
                continue;
            }
            if (remainingCandidates <= 0) {
                detail.stopReason = 'candidate_budget';
                active.delete(rule.id);
                continue;
            }
            if (readClockMs() >= deadline) break;

            const batchLimit = Math.max(1, Math.min(params.policy.batchSize, remainingDeletes));
            // Only an explicit preview holds back what a Home deletes on its own: expired rows, and
            // records of domains that keep their window while automatic deletion is off.
            const enforceExpiry = params.scheduled && rule.intrinsicExpiry && (!params.policy.dryRun || params.policy.dryRunByDefault);
            const enforceStandingWindow = params.scheduled && params.policy.dryRunByDefault && standingWindowRuleIds.has(rule.id);
            const dryRun = !rule.scheduledMaintenance && !enforceExpiry && !enforceStandingWindow && params.policy.dryRun;
            const result = await rule.run({
                policy: params.policy,
                batchSize: rule.scheduledMaintenance ? Math.min(batchLimit, remainingCandidates) : batchLimit,
                dryRun,
                maxDeletesPerRulePerRun: batchLimit,
                remainingDeletes,
                maxCandidatesPerRulePerRun: Math.min(params.policy.batchSize, remainingCandidates),
                shouldContinue: () => readClockMs() < deadline,
                now,
            });
            const candidatesExamined = result.candidatesExamined ?? result.deleted;
            detail.deleted += result.deleted;
            detail.removed += result.removed ?? (dryRun ? 0 : result.deleted);
            if (result.deferred) detail.deferred = (detail.deferred ?? 0) + result.deferred;
            if (enforceExpiry) detail.expiredRowsDeleted = detail.deleted;
            detail.candidatesExamined += candidatesExamined;
            detail.batches += 1;
            byRule[result.id] = detail.deleted;
            deleted += result.deleted;
            roundMadeProgress ||= result.deleted > 0 || candidatesExamined > 0;

            const hasMore = result.hasMore ?? result.deleted >= batchLimit;
            detail.moreRemain = detail.deferred
                ? true
                : result.scanUnavailable ? null : hasMore || result.stopReason === 'row_budget';
            if (result.stopReason === 'row_budget') {
                detail.stopReason = result.stopReason;
                active.delete(rule.id);
            } else if (!hasMore) {
                detail.stopReason = 'exhausted';
                active.delete(rule.id);
            } else if (detail.deleted >= params.policy.maxDeletesPerRulePerRun) {
                detail.stopReason = 'row_budget';
                active.delete(rule.id);
            } else if (detail.candidatesExamined >= maxCandidates) {
                detail.stopReason = 'candidate_budget';
                active.delete(rule.id);
            }
        }
        if (!roundMadeProgress && readClockMs() < deadline) {
            for (const id of active) details[id]!.stopReason = 'stalled';
            active.clear();
        }
    }

    if (active.size > 0) {
        for (const id of active) details[id]!.stopReason = 'time_budget';
    }

    // Publish only the progress actually examined, once under the sweep's existing lock.
    for (const rule of registry) {
        try {
            await rule.checkpoint?.();
        } catch (error) {
            logRetentionScanCheckpointFailed({ ruleId: rule.id, error });
        }
    }
    return { deleted, byRule, details };
}
