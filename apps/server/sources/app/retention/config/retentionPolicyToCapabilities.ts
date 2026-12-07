import type { ServerRetentionCapabilities } from '@happier-dev/protocol/features/payload/capabilities/serverRetentionCapabilities';

import type { RetentionPolicy } from './retentionPolicyTypes';
import { resolveEffectiveRetentionDomains, resolveEffectiveRetentionEnabled } from './retentionPolicyState';

function toAgePolicyCapability(policy: RetentionPolicy['domains'][Exclude<keyof RetentionPolicy['domains'], 'sessions'>]) {
    if (policy.mode === 'keep_forever') return { mode: 'keep_forever' } as const;
    return {
        mode: 'delete_older_than',
        days: policy.days,
    } as const;
}

export function retentionPolicyToCapabilities(policy: RetentionPolicy): ServerRetentionCapabilities {
    const enabled = resolveEffectiveRetentionEnabled(policy);
    const domains = resolveEffectiveRetentionDomains(policy);
    // The strict v1 shape describes Session row retention. V2 also discloses cloud-copy removal.
    const sessions =
        domains.sessions.mode === 'delete_inactive'
            ? {
                mode: 'delete_inactive' as const,
                inactivityDays: domains.sessions.inactivityDays,
                requires: ['updatedAt', 'lastActiveAt'] as ['updatedAt', 'lastActiveAt'],
            }
            : { mode: 'keep_forever' as const };

    return {
        policyVersion: 1,
        enabled,
        ...(policy.startsAt === undefined ? {} : { startsAt: policy.startsAt }),
        ...(policy.noticeDays === undefined ? {} : { noticeDays: policy.noticeDays }),
        sessions,
        accountChanges: toAgePolicyCapability(domains.accountChanges),
        voiceSessionLeases: toAgePolicyCapability(domains.voiceSessionLeases),
        userFeedItems: toAgePolicyCapability(domains.userFeedItems),
        publicShareAccessLogs: toAgePolicyCapability(domains.publicShareAccessLogs),
        terminalAuthRequests: toAgePolicyCapability(domains.terminalAuthRequests),
        accountAuthRequests: toAgePolicyCapability(domains.accountAuthRequests),
        authPairingSessions: toAgePolicyCapability(domains.authPairingSessions),
        repeatKeys: toAgePolicyCapability(domains.repeatKeys),
        globalLocks: toAgePolicyCapability(domains.globalLocks),
        automationRuns: toAgePolicyCapability(domains.automationRuns),
        automationRunEvents: toAgePolicyCapability(domains.automationRunEvents),
    };
}
