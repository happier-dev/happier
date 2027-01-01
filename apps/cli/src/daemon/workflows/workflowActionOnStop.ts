import {
  DEPLOYMENT_VERSION_KEEP_ACTION_ID_V1,
  DEPLOYMENT_VERSION_START_ACTION_ID_V1,
  DEPLOYMENT_VERSION_STOP_ACTION_ID_V1,
} from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import {
  DeploymentVersionStartInputV1Schema,
  DeploymentVersionWriteResultV1Schema,
  deploymentVersionStartAllocationRevisionV1,
} from '@happier-dev/protocol/deployments/deploymentVersionsV1';
import type { WorkflowRunOnStopV1 } from '@happier-dev/protocol/workflows/workflowRunStorageV1';

export function workflowActionOnStop(actionId: string, input: unknown): WorkflowRunOnStopV1 | undefined {
  if (actionId !== DEPLOYMENT_VERSION_START_ACTION_ID_V1) return undefined;
  const start = DeploymentVersionStartInputV1Schema.safeParse(input);
  if (!start.success || (start.data.endsAtMs === undefined && start.data.firstRoundDuration === undefined)) return undefined;
  const { serverId, environmentId, key, expectedRevision } = start.data;
  return { actionId: DEPLOYMENT_VERSION_STOP_ACTION_ID_V1, input: {
    serverId, environmentId, key, expectedRevision, allocationRevision: deploymentVersionStartAllocationRevisionV1(expectedRevision),
  } };
}

export function workflowActionClearsOnStop(actionId: string, result: unknown): boolean {
  return actionId === DEPLOYMENT_VERSION_KEEP_ACTION_ID_V1 && DeploymentVersionWriteResultV1Schema.safeParse(result).success;
}
