import type { ActionExecutorContext } from '@happier-dev/protocol';
import { DEPLOYMENT_BACKUP_CONFIGURE_ACTION_ID_V1, DEPLOYMENT_ENVIRONMENT_GET_ACTION_ID_V1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { DeploymentEnvironmentGetResultV1Schema, resolveDeploymentEnvironmentExecutionMachineIdV1, resolveDeploymentEnvironmentExecutionPlacementV1, type DeploymentEnvironmentHomeStopPlacementV1 } from '@happier-dev/protocol/deployments/deploymentActionsV1';

import { DeploymentBackupConfigureInputV1Schema } from '@happier-dev/protocol/deployments/deploymentBackupConfigureV1';
import { createCredentialedAccountArtifactStore } from '@/api/artifacts/accountArtifactStore';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { buildCurrentAccountStoredContentCompatibilityHttpHeaders } from '@/api/clientCompatibility/cliClientCompatibility';
import type { StoredCredentials } from '@/persistence';
import { createCliDeploymentActionDeps } from './createCliDeploymentActionDeps';

const actionFailure = (errorCode: string) => ({ ok: false as const, errorCode, error: errorCode });

type RequesterDeploymentPlacementParams = Readonly<{
  actionId: string;
  input: unknown;
  credentials: StoredCredentials;
  serverApiUrl: string;
  serverId: string;
  context: ActionExecutorContext;
}>;

export const requesterDeploymentHomeStop = Symbol('requesterDeploymentHomeStop');

// The original CLI keeps this placement in process; public invocations cannot supply it.
export type RequesterDeploymentPlacementContext = ActionExecutorContext & Readonly<{
  [requesterDeploymentHomeStop]?: DeploymentEnvironmentHomeStopPlacementV1;
}>;

function requesterDeploymentPlacementOptions(params: RequesterDeploymentPlacementParams):
  Parameters<typeof resolveDeploymentEnvironmentExecutionPlacementV1>[2] {
  return {
    readEnvironmentController: async request => {
      const { deploymentAction } = createCliDeploymentActionDeps({
        serverHttpBaseUrl: params.serverApiUrl,
        // The URL is fixed and Home refuses a step naming another Home; a fresh runner has no saved profile.
        admitAccount: () => null,
        resolveRequestHeaders: () => ({ ...buildCurrentAccountStoredContentCompatibilityHttpHeaders(),
          Authorization: `Bearer ${params.credentials.token}` }),
        dispatchReceipt: async () => actionFailure('deployment_executor_unavailable'),
      });
      const loaded = await deploymentAction!(DEPLOYMENT_ENVIRONMENT_GET_ACTION_ID_V1, request, params.context);
      if ('errorCode' in loaded && 'ok' in loaded && !loaded.ok) return loaded;
      const result = DeploymentEnvironmentGetResultV1Schema.parse(loaded);
      if (!result.ok) return actionFailure(result.error);
      if (params.actionId === DEPLOYMENT_BACKUP_CONFIGURE_ACTION_ID_V1) {
        const input = DeploymentBackupConfigureInputV1Schema.safeParse(params.input);
        if (!input.success) return actionFailure('invalid_parameters');
        const { resolveDeploymentBackupConfigurePlacementV1 } = await import('@happier-dev/deployments');
        return resolveDeploymentBackupConfigurePlacementV1(input.data, result, id => runWithServerHttpBaseUrl(params.serverApiUrl,
          () => createCredentialedAccountArtifactStore(params.credentials).read(id, { signal: params.context.signal })));
      }
      return { ok: true, machineId: result.environment.controllerMachineId };
    },
  };
}

export function resolveRequesterDeploymentMachine(params: RequesterDeploymentPlacementParams) {
  return resolveDeploymentEnvironmentExecutionMachineIdV1(params.actionId, params.input, requesterDeploymentPlacementOptions(params));
}

export function resolveRequesterDeploymentPlacement(params: RequesterDeploymentPlacementParams) {
  return resolveDeploymentEnvironmentExecutionPlacementV1(params.actionId, params.input, requesterDeploymentPlacementOptions(params));
}
