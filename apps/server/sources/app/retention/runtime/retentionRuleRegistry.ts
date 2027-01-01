import type { ForwardManagedPluginWebhookOperation } from '@/app/api/socket/managedPluginWebhookDispatcher';
import type { LimitTable } from '@/app/plans/accountLimits';
import { retainByAccountTier } from './retentionTierBatches';
import { isSessionRetentionEnforcing } from '@/app/retention/retentionNotice';
import { resolveSessionRetentionNoticeIdentity } from '@/app/retention/sessionRetentionNoticeDelivery';
import { readRetentionDomainDefinitions, type RetentionDomainId } from '@/app/retention/config/retentionDomains';
import type { RetentionPolicy } from '@/app/retention/config/retentionPolicyTypes';
import { resolveEffectiveRetentionDomains } from '@/app/retention/config/retentionPolicyState';

import { runAccountChangeRetentionRule } from '@/app/retention/rules/accountChangeRetentionRule';
import { createAutomationRunEventRetentionRule } from '@/app/retention/rules/automationRunEventRetentionRule';
import { createAutomationRunRetentionRule } from '@/app/retention/rules/automationRunRetentionRule';
import { createDeleteManyRetentionRule } from '@/app/retention/rules/createDeleteManyRetentionRule';
import { createAuthPairingSessionRetentionRule } from '@/app/retention/rules/authPairingSessionRetentionRule';
import { createGlobalLockRetentionRule } from '@/app/retention/rules/globalLockRetentionRule';
import { createHomeAdministrationEventRetentionRule } from '@/app/retention/rules/homeAdministrationEventRetentionRule';
import { createPublicShareAccessLogRetentionRule } from '@/app/retention/rules/publicShareAccessLogRetentionRule';
import { createRepeatKeyRetentionRule } from '@/app/retention/rules/repeatKeyRetentionRule';
import {
    runSessionSidechainMessageRetentionRule,
    type SidechainRetentionCursor,
} from '@/app/retention/rules/sessionSidechainMessageRetentionRule';
import { createSessionToolOutputRetentionRule } from '@/app/retention/rules/sessionToolOutputRetentionRule';
import { runSessionRetentionRule } from '@/app/retention/rules/sessionRetentionRule';
import { createTerminalAuthRequestRetentionRule } from '@/app/retention/rules/terminalAuthRequestRetentionRule';
import { createAccountAuthRequestRetentionRule } from '@/app/retention/rules/accountAuthRequestRetentionRule';
import { createUsageEventRetentionRule } from '@/app/retention/rules/usageEventRetentionRule';
import { createProviderAccountUsageHistoryRetentionRule } from '@/app/retention/rules/providerAccountUsageHistoryRetentionRule';
import { createUserFeedItemRetentionRule } from '@/app/retention/rules/userFeedItemRetentionRule';
import { createVoiceSessionLeaseRetentionRule } from '@/app/retention/rules/voiceSessionLeaseRetentionRule';
import { createIntrinsicExpiryRetentionRules } from '@/app/retention/rules/intrinsicExpiryRetentionRules';
import { createReviewRetentionRule } from '@/app/retention/rules/reviewRetentionRule';
import { createDeletedPetAssetCleanupRule } from '@/app/pets/accountPetLibraryRuntime';

export type RetentionRuleResult = Readonly<{
    id: string;
    deleted: number;
    /** Actual removals when the batch count includes previewed rows or other maintenance. */
    removed?: number;
    /** Candidates left for a later sweep after an unsuccessful removal. */
    deferred?: number;
    /** The pass could not establish whether work remains. */
    scanUnavailable?: true;
    candidatesExamined?: number;
    hasMore?: boolean;
    stopReason?: 'row_budget';
}>;

export type RetentionRule = Readonly<{
    id: string;
    intrinsicExpiry?: true;
    scheduledMaintenance?: true;
    checkpoint?: () => Promise<void>;
    run: (params: {
        policy: RetentionPolicy;
        batchSize: number;
        dryRun: boolean;
        maxDeletesPerRulePerRun: number;
        /** Rows left in the sweep. The batch limit above still bounds ordinary rules. */
        remainingDeletes?: number;
        maxCandidatesPerRulePerRun?: number;
        shouldContinue?: () => boolean;
        now: Date;
    }) => Promise<RetentionRuleResult>;
}>;

/**
 * One rule per retention domain (the domains themselves — ids, keys, always-run — are declared in
 * `config/retentionDomains.ts`). The `satisfies` below makes a new domain without a rule a type error.
 */
const RETENTION_RULE_FACTORIES = Object.freeze({
    sessions: (table?: LimitTable): RetentionRule => retainByAccountTier('sessions', 'sessionRetentionDays', table, policy => {
        const domain = resolveEffectiveRetentionDomains(policy).sessions;
        return domain.mode === 'keep_forever' ? null : domain.inactivityDays;
    }, ({ days, sessionWhere }) => {
        let afterSessionId: string | undefined;
        return async ({ policy, batchSize, dryRun, maxDeletesPerRulePerRun, maxCandidatesPerRulePerRun, scanCursor, shouldContinue, now }) => {
            const { mode } = policy.domains.sessions;
            if (mode === 'keep_forever') return { id: 'sessions', deleted: 0 };
            const cutoff = new Date(now.getTime() - days * 86_400_000);
            const preview = dryRun || !isSessionRetentionEnforcing(policy, now);
            const result = await runSessionRetentionRule({
                cutoff, batchSize: Math.min(batchSize, maxCandidatesPerRulePerRun ?? batchSize),
                mode, dryRun: preview,
                afterSessionId: scanCursor ?? afterSessionId, maxDeletesPerRulePerRun, sessionWhere, shouldContinue, now,
                limitTable: table?.ok ? table : undefined,
                notice: resolveSessionRetentionNoticeIdentity(policy, days),
            });
            if (result.nextSessionId !== null) afterSessionId = result.nextSessionId;
            return { id: 'sessions', ...result, removed: preview ? 0 : result.deleted,
                nextScanCursor: result.nextSessionId ?? undefined };
        };
    }, ({ dryRun, policy, now }) => !dryRun && isSessionRetentionEnforcing(policy, now)),
    sessionSidechainMessages: (table?: LimitTable): RetentionRule => retainByAccountTier('sessionSidechainMessages', 'subagentRetentionDays', table, policy => {
        const domain = resolveEffectiveRetentionDomains(policy).sessionSidechainMessages;
        return domain.mode === 'delete_older_than' ? domain.days : null;
    }, ({ days, key, sessionRetentionDays, sessionWhere }) => {
        let dryRunCursor: SidechainRetentionCursor | null | undefined;
        return async ({ policy, batchSize, dryRun, remainingDeletes, maxCandidatesPerRulePerRun, shouldContinue, now }) => {
            const enforcing = isSessionRetentionEnforcing({ ...policy, dryRun: false }, now);
            const preview = dryRun || (table !== undefined && !enforcing);
            const cloudEnforcing = enforcing && table?.ok === true && table.cloudCatalog;
            const notice = cloudEnforcing && sessionRetentionDays != null
                ? resolveSessionRetentionNoticeIdentity(policy, sessionRetentionDays)
                : null;
            if (cloudEnforcing && !notice) return { id: 'sessionSidechainMessages', deleted: 0, hasMore: false };
            const cutoff = new Date(now.getTime() - days * 86_400_000);
            const result = await runSessionSidechainMessageRetentionRule({
                cutoff,
                batchSize,
                dryRun: preview,
                maxDeletesPerRulePerRun: policy.maxDeletesPerRulePerRun,
                remainingDeletes,
                maxCandidatesPerRulePerRun,
                shouldContinue,
                sessionWhere,
                ...(notice ? { notice: { identity: notice, now } } : {}),
                ...(key === 'legacy' ? {} : { tierKey: key }),
                ...(preview && dryRunCursor !== undefined ? { startCursor: dryRunCursor } : {}),
            });
            if (preview) dryRunCursor = result.nextCursor;
            return { id: 'sessionSidechainMessages', ...result, removed: preview ? 0 : result.deleted };
        };
    }),
    toolOutputs: createSessionToolOutputRetentionRule,
    accountChanges: (): RetentionRule => {
        let dryRunOffset = 0;
        return {
            id: 'accountChanges',
            run: async ({ policy, batchSize, dryRun, maxDeletesPerRulePerRun, maxCandidatesPerRulePerRun, now }) => {
                const domain = resolveEffectiveRetentionDomains(policy).accountChanges;
                if (domain.mode === 'keep_forever') return { id: 'accountChanges', deleted: 0, hasMore: false };
                const cutoff = new Date(now.getTime() - domain.days * 24 * 60 * 60 * 1000);
                const result = await runAccountChangeRetentionRule({
                    cutoff,
                    batchSize: Math.min(batchSize, maxCandidatesPerRulePerRun ?? batchSize),
                    dryRun,
                    dryRunOffset: dryRun ? dryRunOffset : undefined,
                    maxDeletesPerRulePerRun,
                });
                if (dryRun) dryRunOffset += result.candidatesExamined;
                return { id: 'accountChanges', ...result };
            },
        };
    },
    usageEvents: createUsageEventRetentionRule,
    providerAccountUsageHistory: createProviderAccountUsageHistoryRetentionRule,
    voiceSessionLeases: createVoiceSessionLeaseRetentionRule,
    userFeedItems: createUserFeedItemRetentionRule,
    publicShareAccessLogs: createPublicShareAccessLogRetentionRule,
    terminalAuthRequests: createTerminalAuthRequestRetentionRule,
    accountAuthRequests: createAccountAuthRequestRetentionRule,
    authPairingSessions: createAuthPairingSessionRetentionRule,
    repeatKeys: createRepeatKeyRetentionRule,
    globalLocks: createGlobalLockRetentionRule,
    automationRuns: createAutomationRunRetentionRule,
    automationRunEvents: createAutomationRunEventRetentionRule,
    homeAdministrationEvents: createHomeAdministrationEventRetentionRule,
    reviews: createReviewRetentionRule,
} satisfies Record<RetentionDomainId, () => RetentionRule>);

/**
 * The hourly sweep's rules: one per operator retention domain, then the intrinsic
 * expiry passes records carry themselves (webhook leases/credentials/deliveries,
 * Account encryption transitions), which no operator policy switches off.
 */
export function createRetentionRuleRegistry(
    table?: LimitTable,
    forwardManagedPluginWebhook?: ForwardManagedPluginWebhookOperation,
): readonly RetentionRule[] {
    return Object.freeze([
        ...readRetentionDomainDefinitions().map((definition) => RETENTION_RULE_FACTORIES[definition.id](table)),
        createDeleteManyRetentionRule({
            id: 'automationWorkerClaimReceiptExpiry',
            modelName: 'automationWorkerClaimReceipt',
            primaryField: 'id',
            cutoffField: 'expiresAt',
            intrinsicExpiry: true,
        }),
        createDeleteManyRetentionRule({
            id: 'accountLiveActivityTargetExpiry',
            modelName: 'accountLiveActivityTarget',
            primaryField: 'id',
            cutoffField: 'endedAt',
            intrinsicExpiry: true,
        }),
        ...createIntrinsicExpiryRetentionRules(forwardManagedPluginWebhook),
        createDeletedPetAssetCleanupRule(),
    ]);
}
