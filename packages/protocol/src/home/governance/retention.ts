import { lazyZodSchema } from '../../lazyZodSchema.js';
import { z } from '../../zodRuntimePolicy.js';

/**
 * Retention dry run (plan `2026-09-26-home-owner-console` §3.6): one sweep of the Home's effective
 * retention policy with deletion forced off, run under the retention sweep lock. The result is
 * request state only — per-domain would-delete counts and why each domain stopped — and is never
 * persisted. A worker sweep holding the lock answers `retention_sweep_in_progress`.
 */
export const HomeRetentionDryRunInputV1Schema = lazyZodSchema(() => z.strictObject({}));
export type HomeRetentionDryRunInputV1 = z.infer<typeof HomeRetentionDryRunInputV1Schema>;

export const HomeRetentionStopReasonV1Schema = lazyZodSchema(() => z.enum([
  'exhausted',
  'time_budget',
  'row_budget',
  'candidate_budget',
  'stalled',
]));
export type HomeRetentionStopReasonV1 = z.infer<typeof HomeRetentionStopReasonV1Schema>;

export const HomeRetentionDryRunDomainResultV1Schema = lazyZodSchema(() => z.strictObject({
  wouldDelete: z.number().check(z.int(), z.minimum(0)),
  candidatesExamined: z.number().check(z.int(), z.minimum(0)),
  stopReason: HomeRetentionStopReasonV1Schema,
}));
export type HomeRetentionDryRunDomainResultV1 = z.infer<typeof HomeRetentionDryRunDomainResultV1Schema>;

export const HomeRetentionDryRunResultV1Schema = lazyZodSchema(() => z.strictObject({
  /** When the sweep ran (ISO time). */
  ranAt: z.string().check(z.minLength(1)),
  /** Keyed by retention domain id (the ids `/v2/retention-policy` lists). */
  byDomain: z.record(z.string().check(z.minLength(1)), HomeRetentionDryRunDomainResultV1Schema),
}));
export type HomeRetentionDryRunResultV1 = z.infer<typeof HomeRetentionDryRunResultV1Schema>;

/** Ordered record types shown by the Home retention console and its Settings catalog.
 * Which group a record belongs to is assigned by the Home.
 */
export const HOME_RETENTION_DOMAINS = Object.freeze([
    { key: 'sessions', titleKey: 'server.retention.sessions', title: "Sessions" },
    { key: 'reviews', titleKey: 'server.retention.reviews', title: "Reviews" },
    { key: 'sessionSidechainMessages', titleKey: 'server.retention.sidechainMessages', title: "Subagent transcripts" },
    { key: 'toolOutputs', titleKey: 'planSurface.ladderToolOutputs', title: "Tool outputs" },
    { key: 'usageEvents', titleKey: 'server.retention.usageEvents', title: "Usage events" },
    { key: 'providerAccountUsageHistory', titleKey: 'server.retention.providerAccountUsageHistory', title: "Provider usage history" },
    { key: 'automationRuns', titleKey: 'server.retention.automationRuns', title: "Automation runs", runsWhenDeletionOff: true },
    { key: 'automationRunEvents', titleKey: 'server.retention.automationRunEvents', title: "Automation run events" },
    { key: 'userFeedItems', titleKey: 'server.retention.feedItems', title: "Feed items" },
    { key: 'homeAdministrationEvents', titleKey: 'server.retention.homeAdministrationEvents', title: "Activity (this Home’s audit)" },
    { key: 'accountChanges', titleKey: 'server.retention.accountChanges', title: "Account changes" },
    { key: 'voiceSessionLeases', titleKey: 'server.retention.voiceSessionLeases', title: "Voice session leases" },
    { key: 'publicShareAccessLogs', titleKey: 'server.retention.publicShareAccessLogs', title: "Public share access logs", runsWhenDeletionOff: true },
    { key: 'terminalAuthRequests', titleKey: 'server.retention.terminalAuthRequests', title: "Terminal auth requests" },
    { key: 'accountAuthRequests', titleKey: 'server.retention.accountAuthRequests', title: "Account auth requests" },
    { key: 'authPairingSessions', titleKey: 'server.retention.authPairingSessions', title: "Auth pairing sessions", runsWhenDeletionOff: true, expiresAutomatically: true },
    { key: 'repeatKeys', titleKey: 'server.retention.repeatKeys', title: "Repeat keys", runsWhenDeletionOff: true, expiresAutomatically: true },
    { key: 'globalLocks', titleKey: 'server.retention.globalLocks', title: "Global locks" },
] as const);
