import type { ActionExecutorContext } from '@happier-dev/protocol/actions';
import { readDeploymentEnvironmentOperandV1 } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import type { WorkflowMaterializedLeafV1 } from '@happier-dev/protocol/workflows/workflowDefinitionV1';

/** Carry the accepted owner to the Action opening that Environment. */
export function readAutomaticDeploymentOwnerForWorkflowAction(
    leaf: WorkflowMaterializedLeafV1 | undefined,
    actionId: string,
    input: unknown,
): ActionExecutorContext['automaticDeploymentOwner'] {
    if (!leaf?.automaticDeploymentOwner || leaf.kind !== 'action'
        || leaf.actionId !== actionId) return undefined;
    const frozen = readDeploymentEnvironmentOperandV1(actionId, leaf.actionInput);
    const execution = readDeploymentEnvironmentOperandV1(actionId, input);
    if (!frozen || !execution || frozen.serverId !== execution.serverId || frozen.environmentId !== execution.environmentId) return undefined;
    return { environmentId: frozen.environmentId, owner: leaf.automaticDeploymentOwner };
}
