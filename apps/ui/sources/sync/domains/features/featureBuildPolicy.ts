import { evaluateFeatureBuildPolicy, type FeatureBuildPolicy, type FeatureBuildPolicyEvaluation } from '@happier-dev/protocol/features/buildPolicy';
import { resolveEmbeddedFeaturePolicyEnv, resolveFeatureBuildPolicyFromEnvOrEmbedded } from '@happier-dev/protocol/features/embeddedFeaturePolicy';
import type { FeatureId } from '@happier-dev/protocol/features/catalog';
import type { OrganizationPolicyLoadResult } from '@happier-dev/protocol/organizationPolicy/organizationPolicyV1';
import { readOrganizationPolicy } from '@/sync/domains/organizationPolicy/organizationPolicy';

let cachedPolicyEnvRaw: string | undefined;
let cachedAllowRaw: string | undefined;
let cachedDenyEnvRaw: string | undefined;
let cachedOrganizationPolicy: OrganizationPolicyLoadResult | null = null;
let cachedBuildPolicy: FeatureBuildPolicy | null = null;
let cachedDecisionByFeatureId: Map<FeatureId, FeatureBuildPolicyEvaluation> | null = null;

function resolveBuildPolicyFromEnv(): FeatureBuildPolicy {
    const policyEnvRaw = process.env.EXPO_PUBLIC_HAPPIER_FEATURE_POLICY_ENV;
    const allowRaw = process.env.EXPO_PUBLIC_HAPPIER_BUILD_FEATURES_ALLOW;
    const denyEnvRaw = process.env.EXPO_PUBLIC_HAPPIER_BUILD_FEATURES_DENY;
    const organizationPolicy = readOrganizationPolicy();

    if (
        cachedBuildPolicy !== null
        && cachedPolicyEnvRaw === policyEnvRaw
        && cachedAllowRaw === allowRaw
        && cachedDenyEnvRaw === denyEnvRaw
        && cachedOrganizationPolicy === organizationPolicy
    ) {
        return cachedBuildPolicy;
    }

    const embeddedEnv = resolveEmbeddedFeaturePolicyEnv(policyEnvRaw) ?? undefined;
    const policyDenials = organizationPolicy.status === 'loaded' ? organizationPolicy.policy.features?.deny : undefined;
    const denyRaw = policyDenials && policyDenials.length > 0
        ? (denyEnvRaw ? `${denyEnvRaw},${policyDenials.join(',')}` : policyDenials.join(','))
        : denyEnvRaw;

    const next = resolveFeatureBuildPolicyFromEnvOrEmbedded({
        embeddedEnv,
        // UI bundles must only read build-time injected public env vars.
        allowRaw,
        denyRaw,
    });
    cachedPolicyEnvRaw = policyEnvRaw;
    cachedAllowRaw = allowRaw;
    cachedDenyEnvRaw = denyEnvRaw;
    cachedOrganizationPolicy = organizationPolicy;
    cachedBuildPolicy = next;
    cachedDecisionByFeatureId = new Map<FeatureId, FeatureBuildPolicyEvaluation>();
    return next;
}

export function getFeatureBuildPolicyDecision(featureId: FeatureId): FeatureBuildPolicyEvaluation {
    const buildPolicy = resolveBuildPolicyFromEnv();
    const cached = cachedDecisionByFeatureId!.get(featureId);
    if (cached !== undefined) return cached;
    const decision = evaluateFeatureBuildPolicy(buildPolicy, featureId);
    cachedDecisionByFeatureId!.set(featureId, decision);
    return decision;
}
