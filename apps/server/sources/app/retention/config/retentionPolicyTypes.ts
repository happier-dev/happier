import type { INACTIVE_SESSION_RETENTION_MODES } from '@happier-dev/protocol/retention/serverRetentionPolicyV2';

export type KeepForeverRetentionPolicy = Readonly<{
    mode: 'keep_forever';
}>;

export type DeleteOlderThanRetentionPolicy = Readonly<{
    mode: 'delete_older_than';
    days: number;
}>;

type InactiveSessionRetentionMode = typeof INACTIVE_SESSION_RETENTION_MODES[number];
export type InactiveSessionRetentionPolicy = {
    [Mode in InactiveSessionRetentionMode]: Readonly<{
        mode: Mode;
        inactivityDays: number;
    }>;
}[InactiveSessionRetentionMode];

export type RetentionAgePolicy = KeepForeverRetentionPolicy | DeleteOlderThanRetentionPolicy;
export type SessionRetentionPolicy = KeepForeverRetentionPolicy | InactiveSessionRetentionPolicy;

export type RetentionDomainPolicies = Readonly<{
    sessions: SessionRetentionPolicy;
    sessionSidechainMessages: RetentionAgePolicy;
    toolOutputs: RetentionAgePolicy;
    accountChanges: RetentionAgePolicy;
    usageEvents: RetentionAgePolicy;
    providerAccountUsageHistory: RetentionAgePolicy;
    voiceSessionLeases: RetentionAgePolicy;
    userFeedItems: RetentionAgePolicy;
    publicShareAccessLogs: RetentionAgePolicy;
    terminalAuthRequests: RetentionAgePolicy;
    accountAuthRequests: RetentionAgePolicy;
    authPairingSessions: RetentionAgePolicy;
    repeatKeys: RetentionAgePolicy;
    globalLocks: RetentionAgePolicy;
    automationRuns: RetentionAgePolicy;
    automationRunEvents: RetentionAgePolicy;
    homeAdministrationEvents: RetentionAgePolicy;
    reviews: RetentionAgePolicy;
}>;

export type RetentionPolicy = Readonly<{
    enabled: boolean;
    cloudAdministrationAuditRetention?: true;
    intervalMs: number;
    batchSize: number;
    dryRun: boolean;
    /** The self-hosted default previews age-based retention while scheduled lifecycle expiry still applies. */
    dryRunByDefault?: true;
    startsAt?: number;
    noticeDays?: number;
    maxDeletesPerRulePerRun: number;
    sweepTimeBudgetMs?: number;
    maxCandidatesPerRulePerRun?: number;
    domains: RetentionDomainPolicies;
}>;
