import type {
    FiniteSessionRetentionMode,
    RetentionDomainPolicies,
    RetentionPolicy,
} from './retentionPolicyTypes';
import type { LimitTable } from '@/app/plans/accountLimits';

export function hasPaidRetentionLimit(table: LimitTable, key: 'sessionRetentionDays' | 'subagentRetentionDays'): boolean {
    return table.ok && [...table.plans.values()].some(({ limits }) => limits[key] !== null);
}

const KEEP_FOREVER_POLICY = Object.freeze({ mode: 'keep_forever' as const });

export function hasFiniteRetentionDomains(policy: RetentionPolicy): boolean {
    return Object.values(policy.domains).some((domain) => domain.mode !== 'keep_forever');
}

export function resolveEffectiveRetentionEnabled(policy: RetentionPolicy): boolean {
    return policy.enabled && hasFiniteRetentionDomains(policy);
}

export function resolveEffectiveRetentionDomains(policy: RetentionPolicy): RetentionDomainPolicies {
    if (resolveEffectiveRetentionEnabled(policy)) {
        return policy.domains;
    }

    return Object.freeze(Object.fromEntries(
        Object.keys(policy.domains).map((id) => [id, KEEP_FOREVER_POLICY]),
    )) as RetentionDomainPolicies;
}

/** Action for a finite tier. A paid limit can apply even when the base tier keeps sessions forever. */
export function resolveFiniteSessionRetentionMode(policy: RetentionPolicy): FiniteSessionRetentionMode {
    const { mode } = policy.domains.sessions;
    return mode === 'keep_forever' ? 'remove_cloud_copy' : mode;
}
