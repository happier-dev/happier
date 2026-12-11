import {
  createDeploymentConnectWorkflowV1,
  type DeploymentConnectWorkflowInputV1,
} from '@happier-dev/protocol/workflows/builtins/deploymentConnectV1';
import { projectNativeJsonValueForTransport } from '@happier-dev/protocol/json/strictJsonValue';
import type { WorkflowRunStartRequestV1 } from '@happier-dev/protocol/workflows/actionsV1';

export type { DeploymentConnectWorkflowInputV1 };

/** One canonical Connect workflow authoring owner for UI and agents; admission stays with each child Action. */
export function buildDeploymentConnectWorkflowDefinition(input: DeploymentConnectWorkflowInputV1) {
  const bindingsSet = 'set' in input.bindings ? input.bindings.set : undefined;
  if (!bindingsSet || bindingsSet.length === 0) {
    throw new TypeError('Cross-Machine Connect requires at least one consumer binding.');
  }
  const reviewed: DeploymentConnectWorkflowInputV1 = {
    ...input,
    ...(input.dataDeploy
      ? { dataDeploy: { ...input.dataDeploy, requestKey: input.dataDeploy.requestKey ?? `${input.requestId}:data-deploy` } }
      : {}),
    ...(input.consumerDeploy
      ? { consumerDeploy: { ...input.consumerDeploy, requestKey: input.consumerDeploy.requestKey ?? `${input.requestId}:consumer-deploy` } }
      : {}),
  };
  return {
    definition: createDeploymentConnectWorkflowV1(reviewed),
    inputs: {
      connect: projectNativeJsonValueForTransport(reviewed),
    } satisfies NonNullable<WorkflowRunStartRequestV1['inputs']>,
  };
}
