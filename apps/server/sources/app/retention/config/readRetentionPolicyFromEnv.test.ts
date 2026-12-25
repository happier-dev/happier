import { HAPPIER_CLOUD_FREE_LIMITS_V1 } from '@happier-dev/protocol/plans/happierCloudPlansCatalog';
import { describe, expect, it } from 'vitest';

import { isSessionRetentionEnforcing } from '../retentionNotice';

import { readRetentionPolicyFromEnv } from './readRetentionPolicyFromEnv';
import { RETENTION_DOMAIN_SERVER_CONFIG } from './retentionServerConfig';
import { retentionPolicyToPublicPolicy } from './retentionPolicyToPublicPolicy';
import { retentionPolicyToCapabilities } from './retentionPolicyToCapabilities';
import { resolveEffectiveRetentionDomains } from './retentionPolicyState';

describe('retention/readRetentionPolicyFromEnv', () => {
    it('applies Cloud audit retention without enabling other domains or changing self-hosted defaults', () => {
        const cloud = readRetentionPolicyFromEnv({ HAPPIER_CANONICAL_SERVER_URL: 'https://api.happier.dev' });
        expect(cloud.enabled).toBe(false);
        expect(cloud.dryRun).toBe(false);
        expect(resolveEffectiveRetentionDomains(cloud).homeAdministrationEvents)
            .toEqual({ mode: 'delete_older_than', days: 365 });
        expect(resolveEffectiveRetentionDomains(cloud).reviews).toEqual({ mode: 'keep_forever' });
        const cloudWithOlderSetting = readRetentionPolicyFromEnv({
            HAPPIER_CANONICAL_SERVER_URL: 'https://api.happier.dev',
            HAPPIER_SERVER_RETENTION__HOME_ADMINISTRATION_EVENTS__MODE: 'keep_forever',
            HAPPIER_SERVER_RETENTION__HOME_ADMINISTRATION_EVENTS__DAYS: '900',
        });
        expect(resolveEffectiveRetentionDomains(cloudWithOlderSetting).homeAdministrationEvents)
            .toEqual({ mode: 'delete_older_than', days: 365 });

        const selfHosted = readRetentionPolicyFromEnv({ HAPPIER_CANONICAL_SERVER_URL: 'https://example.test' });
        expect(selfHosted.dryRun).toBe(true);
        expect(resolveEffectiveRetentionDomains(selfHosted).homeAdministrationEvents).toEqual({ mode: 'keep_forever' });
    });

    it('defaults the Cloud catalog to enforcement once the announced start arrives, with operator overrides', () => {
        const env = { HAPPIER_PLANS__CONFIG: 'cloud' };
        const beforeAnnouncement = readRetentionPolicyFromEnv(env);
        expect(beforeAnnouncement).toMatchObject({ enabled: true, dryRun: false });
        expect(isSessionRetentionEnforcing(beforeAnnouncement, new Date())).toBe(false);

        const startsAt = '2027-01-15T00:00:00Z';
        const now = new Date(startsAt);
        const scheduledEnv = { ...env, HAPPIER_SERVER_RETENTION__STARTS_AT: startsAt };
        expect(isSessionRetentionEnforcing(readRetentionPolicyFromEnv(scheduledEnv), now)).toBe(true);
        expect(isSessionRetentionEnforcing(readRetentionPolicyFromEnv({
            ...scheduledEnv, HAPPIER_SERVER_RETENTION__ENABLED: 'false',
        }), now)).toBe(false);
        expect(isSessionRetentionEnforcing(readRetentionPolicyFromEnv({
            ...scheduledEnv, HAPPIER_SERVER_RETENTION__DRY_RUN: 'true',
        }), now)).toBe(false);
    });

    it('removes only the cloud copy on the Cloud catalog when no session mode is set, and keeps the operator\'s own mode', () => {
        const env = { HAPPIER_PLANS__CONFIG: 'cloud' };
        const inactivityDays = HAPPIER_CLOUD_FREE_LIMITS_V1.sessionRetentionDays;
        expect(readRetentionPolicyFromEnv(env).domains.sessions).toEqual({ mode: 'remove_cloud_copy', inactivityDays });
        expect(readRetentionPolicyFromEnv({ ...env, HAPPIER_SERVER_RETENTION__SESSIONS__MODE: 'delete_inactive' }).domains.sessions)
            .toEqual({ mode: 'delete_inactive', inactivityDays });
        expect(readRetentionPolicyFromEnv({ ...env, HAPPIER_SERVER_RETENTION__SESSIONS__MODE: 'keep_forever' }).domains.sessions)
            .toEqual({ mode: 'keep_forever' });
    });

    it('defaults to previewing session retention without a scheduled start', () => {
        expect(readRetentionPolicyFromEnv({})).toMatchObject({
            dryRun: true,
            noticeDays: 30,
            domains: { sessions: { mode: 'keep_forever' } },
        });
        expect(readRetentionPolicyFromEnv({}).startsAt).toBeUndefined();
        expect(readRetentionPolicyFromEnv({ HAPPIER_SERVER_RETENTION__DRY_RUN: 'true' }).dryRun).toBe(true);
    });

    it('accepts cloud-copy removal as a distinct finite session policy', () => {
        const env = {
            HAPPIER_SERVER_RETENTION__ENABLED: 'true',
            HAPPIER_SERVER_RETENTION__SESSIONS__MODE: 'remove_cloud_copy',
        };
        expect(() => readRetentionPolicyFromEnv(env)).toThrow('HAPPIER_SERVER_RETENTION__SESSIONS__INACTIVITY_DAYS');
        const policy = readRetentionPolicyFromEnv({ ...env, HAPPIER_SERVER_RETENTION__SESSIONS__INACTIVITY_DAYS: '30' });
        expect(policy.domains.sessions).toEqual({ mode: 'remove_cloud_copy', inactivityDays: 30 });
        expect(retentionPolicyToCapabilities(policy).sessions).toEqual({ mode: 'remove_cloud_copy', inactivityDays: 30 });
    });


    it('exposes operator tool-output retention through the existing public policy', () => {
        const policy = readRetentionPolicyFromEnv({
            HAPPIER_SERVER_RETENTION__ENABLED: 'true',
            HAPPIER_SERVER_RETENTION__TOOL_OUTPUTS__MODE: 'delete_older_than',
            HAPPIER_SERVER_RETENTION__TOOL_OUTPUTS__DAYS: '30',
        });
        expect(retentionPolicyToPublicPolicy(policy).domains).toContainEqual({
            id: 'toolOutputs', policy: { mode: 'delete_older_than', days: 30 },
        });
    });
    it('keeps Reviews by default and exposes the chosen duration through the generic public policy', () => {
        expect(readRetentionPolicyFromEnv({}).domains).toHaveProperty('reviews', { mode: 'keep_forever' });
        const policy = readRetentionPolicyFromEnv({
            HAPPIER_SERVER_RETENTION__ENABLED: 'true',
            HAPPIER_SERVER_RETENTION__REVIEWS__MODE: 'delete_older_than',
            HAPPIER_SERVER_RETENTION__REVIEWS__DAYS: '42',
        });
        expect(retentionPolicyToPublicPolicy(policy).domains).toContainEqual({
            id: 'reviews', policy: { mode: 'delete_older_than', days: 42 },
        });
        expect(retentionPolicyToPublicPolicy({ ...policy, enabled: false }).domains).toContainEqual({
            id: 'reviews', policy: { mode: 'keep_forever' },
        });
        expect(retentionPolicyToCapabilities(policy)).not.toHaveProperty('reviews');
        expect(RETENTION_DOMAIN_SERVER_CONFIG.find((entry) => entry.key === 'HAPPIER_SERVER_RETENTION__REVIEWS__MODE'))
            .toMatchObject({ default: 'keep_forever', editable: 'home', apply: 'live', group: 'reviews' });
        expect(RETENTION_DOMAIN_SERVER_CONFIG.find((entry) => entry.key === 'HAPPIER_SERVER_RETENTION__REVIEWS__DAYS'))
            .not.toHaveProperty('default');
    });

    it('keeps provider history by default and requires an explicit mode and duration for deletion', () => {
        expect(readRetentionPolicyFromEnv({}).domains).toMatchObject({
            providerAccountUsageHistory: { mode: 'keep_forever' },
        });
        expect(readRetentionPolicyFromEnv({
            HAPPIER_SERVER_RETENTION__PROVIDER_ACCOUNT_USAGE_HISTORY__DAYS: '180',
        }).domains).toMatchObject({ providerAccountUsageHistory: { mode: 'keep_forever' } });
        expect(() => readRetentionPolicyFromEnv({
            HAPPIER_SERVER_RETENTION__PROVIDER_ACCOUNT_USAGE_HISTORY__MODE: 'delete_older_than',
        })).toThrow('HAPPIER_SERVER_RETENTION__PROVIDER_ACCOUNT_USAGE_HISTORY__DAYS');
        expect(RETENTION_DOMAIN_SERVER_CONFIG.find((entry) => entry.key === 'HAPPIER_SERVER_RETENTION__PROVIDER_ACCOUNT_USAGE_HISTORY__MODE'))
            .toMatchObject({ default: 'keep_forever', editable: 'home', apply: 'live' });
        expect(RETENTION_DOMAIN_SERVER_CONFIG.find((entry) => entry.key === 'HAPPIER_SERVER_RETENTION__PROVIDER_ACCOUNT_USAGE_HISTORY__DAYS'))
            .not.toHaveProperty('default');
    });

    it('defaults public share access logs to 90 days, running even when automatic deletion is off', () => {
        // Owner ruling 2026-11-15 (Growth decisions final).
        expect(readRetentionPolicyFromEnv({}).domains.publicShareAccessLogs).toEqual({ mode: 'delete_older_than', days: 90 });
        expect(RETENTION_DOMAIN_SERVER_CONFIG.find((entry) => entry.key === 'HAPPIER_SERVER_RETENTION__PUBLIC_SHARE_ACCESS_LOGS__MODE'))
            .toMatchObject({ default: 'delete_older_than', description: expect.stringContaining('Runs even when automatic deletion is off.') });
        expect(RETENTION_DOMAIN_SERVER_CONFIG.find((entry) => entry.key === 'HAPPIER_SERVER_RETENTION__PUBLIC_SHARE_ACCESS_LOGS__DAYS'))
            .toMatchObject({ default: 90 });
    });

    it('falls back to defaults when env is undefined', () => {
        const policy = readRetentionPolicyFromEnv(undefined as unknown as NodeJS.ProcessEnv);

        expect(policy).toMatchObject({
            enabled: false,
            intervalMs: 60 * 60 * 1000,
            batchSize: 500,
            dryRun: true,
            maxDeletesPerRulePerRun: 100_000,
            sweepTimeBudgetMs: 10_000,
            maxCandidatesPerRulePerRun: 10_000,
            domains: {
                sessions: { mode: 'keep_forever' },
                sessionSidechainMessages: { mode: 'keep_forever' },
                accountChanges: { mode: 'keep_forever' },
                voiceSessionLeases: { mode: 'keep_forever' },
                userFeedItems: { mode: 'keep_forever' },
                usageEvents: { mode: 'keep_forever' },
            },
        });
    });

    it('keeps automatic deletion disabled by default', () => {
        const policy = readRetentionPolicyFromEnv({});

        expect(policy).toMatchObject({
            enabled: false,
            intervalMs: 60 * 60 * 1000,
            batchSize: 500,
            dryRun: true,
            maxDeletesPerRulePerRun: 100_000,
            sweepTimeBudgetMs: 10_000,
            maxCandidatesPerRulePerRun: 10_000,
            domains: {
                sessions: { mode: 'keep_forever' },
                sessionSidechainMessages: { mode: 'keep_forever' },
                accountChanges: { mode: 'keep_forever' },
                voiceSessionLeases: { mode: 'keep_forever' },
                userFeedItems: { mode: 'keep_forever' },
                usageEvents: { mode: 'keep_forever' },
            },
        });
    });

    it('parses finite retention policies from env', () => {
        const policy = readRetentionPolicyFromEnv({
            HAPPIER_SERVER_RETENTION__ENABLED: 'true',
            HAPPIER_SERVER_RETENTION__INTERVAL_MS: '30000',
            HAPPIER_SERVER_RETENTION__BATCH_SIZE: '25',
            HAPPIER_SERVER_RETENTION__DRY_RUN: '1',
            HAPPIER_SERVER_RETENTION__MAX_DELETES_PER_RULE_PER_RUN: '250',
            HAPPIER_SERVER_RETENTION__SWEEP_TIME_BUDGET_MS: '5000',
            HAPPIER_SERVER_RETENTION__MAX_CANDIDATES_PER_RULE_PER_RUN: '750',
            HAPPIER_SERVER_RETENTION__SESSIONS__MODE: 'delete_inactive',
            HAPPIER_SERVER_RETENTION__SESSIONS__INACTIVITY_DAYS: '30',
            HAPPIER_SERVER_RETENTION__SESSION_SIDECHAIN_MESSAGES__MODE: 'delete_older_than',
            HAPPIER_SERVER_RETENTION__SESSION_SIDECHAIN_MESSAGES__DAYS: '7',
            HAPPIER_SERVER_RETENTION__ACCOUNT_CHANGES__MODE: 'delete_older_than',
            HAPPIER_SERVER_RETENTION__ACCOUNT_CHANGES__DAYS: '14',
            HAPPIER_SERVER_RETENTION__VOICE_SESSION_LEASES__MODE: 'delete_older_than',
            HAPPIER_SERVER_RETENTION__VOICE_SESSION_LEASES__DAYS: '7',
            HAPPIER_SERVER_RETENTION__USAGE_EVENTS__MODE: 'delete_older_than',
            HAPPIER_SERVER_RETENTION__USAGE_EVENTS__DAYS: '180',
        });

        expect(policy).toMatchObject({
            enabled: true,
            intervalMs: 30000,
            batchSize: 25,
            dryRun: true,
            maxDeletesPerRulePerRun: 250,
            sweepTimeBudgetMs: 5_000,
            maxCandidatesPerRulePerRun: 750,
            domains: {
                sessions: { mode: 'delete_inactive', inactivityDays: 30 },
                sessionSidechainMessages: { mode: 'delete_older_than', days: 7 },
                accountChanges: { mode: 'delete_older_than', days: 14 },
                voiceSessionLeases: { mode: 'delete_older_than', days: 7 },
                usageEvents: { mode: 'delete_older_than', days: 180 },
            },
        });
    });

    it('throws when a finite retention mode is missing its day value', () => {
        expect(() => readRetentionPolicyFromEnv({
            HAPPIER_SERVER_RETENTION__SESSIONS__MODE: 'delete_inactive',
        })).toThrow(/SESSIONS__INACTIVITY_DAYS/i);

        expect(() => readRetentionPolicyFromEnv({
            HAPPIER_SERVER_RETENTION__SESSION_SIDECHAIN_MESSAGES__MODE: 'delete_older_than',
        })).toThrow(/SESSION_SIDECHAIN_MESSAGES__DAYS/i);

        expect(() => readRetentionPolicyFromEnv({
            HAPPIER_SERVER_RETENTION__REVIEWS__MODE: 'delete_older_than',
        })).toThrow(/REVIEWS__DAYS/i);
    });

    it('rejects non-integer numeric values for positive integer settings', () => {
        expect(() => readRetentionPolicyFromEnv({
            HAPPIER_SERVER_RETENTION__INTERVAL_MS: '1.5',
        })).toThrow(/INTERVAL_MS must be a positive integer/i);

        expect(() => readRetentionPolicyFromEnv({
            HAPPIER_SERVER_RETENTION__BATCH_SIZE: '1e3',
        })).toThrow(/BATCH_SIZE must be a positive integer/i);
    });
});
