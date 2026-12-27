import type { FeaturesResponse} from '@happier-dev/protocol/features/payload/featuresResponseSchema';
import type { ServerRetentionPolicyV2 } from '@happier-dev/protocol/retention/serverRetentionPolicyV2';

export type LegacyServerRetentionPolicy = NonNullable<FeaturesResponse['capabilities']['server']['retention']>;

export type ServerRetentionDomainView = Readonly<{
    id: string;
    policy: ServerRetentionPolicyV2['domains'][number]['policy'];
}>;

export type ServerRetentionPolicyView = Readonly<{
    enabled: boolean;
    completeness: 'complete' | 'legacy_partial';
    domains: readonly ServerRetentionDomainView[];
}>;

export type ServerRetentionPolicy = LegacyServerRetentionPolicy | ServerRetentionPolicyView;

export function normalizeServerRetentionPolicyV2(policy: ServerRetentionPolicyV2): ServerRetentionPolicyView {
    return {
        enabled: policy.enabled,
        completeness: 'complete',
        domains: policy.domains,
    };
}

export function normalizeLegacyServerRetentionPolicy(policy: LegacyServerRetentionPolicy): ServerRetentionPolicyView {
    const domains = Object.entries(policy)
        .filter(([id]) => id !== 'policyVersion' && id !== 'enabled')
        .flatMap<ServerRetentionDomainView>(([id, domainPolicy]) => {
            if (!domainPolicy || typeof domainPolicy !== 'object' || !('mode' in domainPolicy)) return [];
            if (domainPolicy.mode === 'keep_forever') return [{ id, policy: { mode: 'keep_forever' as const } }];
            if (domainPolicy.mode === 'delete_older_than') {
                return [{ id, policy: { mode: 'delete_older_than' as const, days: domainPolicy.days } }];
            }
            if (domainPolicy.mode === 'delete_inactive' || domainPolicy.mode === 'remove_cloud_copy') {
                return [{ id, policy: { mode: domainPolicy.mode, inactivityDays: domainPolicy.inactivityDays } }];
            }
            return [];
        });
    return {
        enabled: policy.enabled,
        completeness: 'legacy_partial',
        domains,
    };
}

export function normalizeServerRetentionPolicy(policy: ServerRetentionPolicy): ServerRetentionPolicyView {
    return 'domains' in policy ? policy : normalizeLegacyServerRetentionPolicy(policy);
}

/**
 * The policies really in force. A complete answer already lists only those: some domains keep their
 * own period while automatic deletion is off. An older Home's domains count only while it is on.
 */
export function readRetentionDomainsInForce(view: ServerRetentionPolicyView): readonly ServerRetentionDomainView[] {
    return view.enabled || view.completeness === 'complete' ? view.domains : [];
}

export function readServerRetentionPolicy(features: FeaturesResponse): ServerRetentionPolicyView | null {
    const retention = features.capabilities.server.retention;
    return retention ? normalizeLegacyServerRetentionPolicy(retention) : null;
}

export function hasFiniteRetentionPolicy(policy: ServerRetentionPolicy | null | undefined): boolean {
    if (!policy) return false;
    const view = normalizeServerRetentionPolicy(policy);
    return view.enabled && view.domains.some(({ policy: domainPolicy }) => domainPolicy.mode !== 'keep_forever');
}
