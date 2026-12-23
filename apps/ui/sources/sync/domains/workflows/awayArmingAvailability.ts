import { getFeatureBuildPolicyDecision } from '@/sync/domains/features/featureBuildPolicy';

/**
 * A Workflow armed for a new Restricted cloud computer, or for another Team member's computer, starts there
 * but does not continue yet. Released builds deny `workflows.hostedEscrow` for that reason, so every such arm
 * follows that switch.
 */
export function canArmWorkflowAwayFromOwnComputers(): boolean {
    return getFeatureBuildPolicyDecision('workflows.hostedEscrow') !== 'deny';
}
