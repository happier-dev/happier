import { getFeatureBuildPolicyDecision } from '@/sync/domains/features/featureBuildPolicy';

/**
 * Whether this build offers Workflows on a cloud computer the Home makes. A build that denies
 * `workflows.hostedEscrow` offers none of them.
 */
export function canArmWorkflowAwayFromOwnComputers(): boolean {
    return getFeatureBuildPolicyDecision('workflows.hostedEscrow') !== 'deny';
}
