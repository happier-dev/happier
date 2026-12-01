import type { ServerRetentionDomainPolicyV2 } from '@happier-dev/protocol';

export type KeepForeverRetentionPolicy = Readonly<{
    mode: 'keep_forever';
}>;

export type DeleteOlderThanRetentionPolicy = Readonly<{
    mode: 'delete_older_than';
    days: number;
}>;

export type RetentionAgePolicy = KeepForeverRetentionPolicy | DeleteOlderThanRetentionPolicy;
export type SessionRetentionPolicy = Readonly<Exclude<ServerRetentionDomainPolicyV2, { mode: 'delete_older_than' }>>;
export type FiniteSessionRetentionMode = Exclude<SessionRetentionPolicy['mode'], 'keep_forever'>;

export type RetentionDomainPolicies = Readonly<{
    sessions: SessionRetentionPolicy;
    sessionMessages: RetentionAgePolicy;
    sessionSidechainMessages: RetentionAgePolicy;
    accountChanges: RetentionAgePolicy;
    voiceSessionLeases: RetentionAgePolicy;
    userFeedItems: RetentionAgePolicy;
    sessionShareAccessLogs: RetentionAgePolicy;
    publicShareAccessLogs: RetentionAgePolicy;
    terminalAuthRequests: RetentionAgePolicy;
    accountAuthRequests: RetentionAgePolicy;
    authPairingSessions: RetentionAgePolicy;
    repeatKeys: RetentionAgePolicy;
    globalLocks: RetentionAgePolicy;
    automationRuns: RetentionAgePolicy;
    automationRunEvents: RetentionAgePolicy;
}>;

export type RetentionPolicy = Readonly<{
    enabled: boolean;
    intervalMs: number;
    batchSize: number;
    dryRun: boolean;
    startsAt?: number;
    noticeDays?: number;
    maxDeletesPerRulePerRun: number;
    sweepTimeBudgetMs?: number;
    maxCandidatesPerRulePerRun?: number;
    domains: RetentionDomainPolicies;
}>;
