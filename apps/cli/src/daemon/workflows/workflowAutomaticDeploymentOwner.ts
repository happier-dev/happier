import type { ActionExecutorContext } from '@happier-dev/protocol';
import { readDeploymentEnvironmentOperandV1, readDeploymentPromotionSourceEnvironmentOperandV1 } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import type { WorkflowMaterializedLeafV1 } from '@happier-dev/protocol/workflows/workflowDefinitionV1';

type DeploymentOwners = Pick<ActionExecutorContext, 'automaticDeploymentOwner' | 'automaticDeploymentSourceOwner'>;
type ReadOperand = typeof readDeploymentEnvironmentOperandV1;

/** Bind the saved owners only to the same materialized operands. */
export function readAutomaticDeploymentOwnersForWorkflowAction(
    leaf: WorkflowMaterializedLeafV1 | undefined,
    actionId: string,
    input: unknown,
): DeploymentOwners | undefined {
    if (leaf?.kind !== 'action' || leaf.actionId !== actionId) return undefined;
    const ownerFor = (owner: WorkflowMaterializedLeafV1['automaticDeploymentOwner'], read: ReadOperand) => {
        if (!owner) return undefined;
        const frozen = read(actionId, leaf.actionInput);
        const execution = read(actionId, input);
        if (!frozen || !execution || frozen.serverId !== execution.serverId || frozen.environmentId !== execution.environmentId) return undefined;
        return { environmentId: frozen.environmentId, owner };
    };
    const target = ownerFor(leaf.automaticDeploymentOwner, readDeploymentEnvironmentOperandV1);
    const source = ownerFor(leaf.automaticDeploymentSourceOwner, readDeploymentPromotionSourceEnvironmentOperandV1);
    if ((!target && !source) || (leaf.automaticDeploymentOwner && !target) || (leaf.automaticDeploymentSourceOwner && !source)) return undefined;
    return { ...(target ? { automaticDeploymentOwner: target } : {}), ...(source ? { automaticDeploymentSourceOwner: source } : {}) };
}
