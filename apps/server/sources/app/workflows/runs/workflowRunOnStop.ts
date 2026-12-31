import { DEPLOYMENT_VERSION_STOP_ACTION_ID_V1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { DeploymentVersionStopInputV1Schema } from '@happier-dev/protocol/deployments/deploymentVersionsV1';
import { WorkflowRunOnStopV1Schema } from '@happier-dev/protocol/workflows/workflowRunStorageV1';
import type { DeploymentAuthentication } from '@/app/deployments/deploymentAdmission';
import { changeDeploymentVersion } from '@/app/deployments/deploymentVersionService';
import { log } from '@/utils/logging/log';

export function readWorkflowRunOnStop(value: unknown) {
    const action = WorkflowRunOnStopV1Schema.safeParse(value);
    if (!action.success || action.data.actionId !== DEPLOYMENT_VERSION_STOP_ACTION_ID_V1) return undefined;
    const input = DeploymentVersionStopInputV1Schema.safeParse(action.data.input);
    if (!input.success || input.data.allocationRevision === undefined) return undefined;
    return { actionId: DEPLOYMENT_VERSION_STOP_ACTION_ID_V1, input: input.data };
}

export async function executeWorkflowRunOnStop(
    accountId: string,
    action: NonNullable<ReturnType<typeof readWorkflowRunOnStop>>,
    authentication: DeploymentAuthentication = { authenticationAuthority: 'account_automation' },
) {
    try {
        const result = await changeDeploymentVersion(accountId, authentication, { kind: 'stop', input: action.input });
        if ('ok' in result && result.ok === false) {
            if (result.error === 'deployment_conflict' || result.error === 'deployment_invalid') {
                return { actionId: action.actionId, status: 'refused' as const, result };
            }
            return { actionId: action.actionId, status: 'unconfirmed' as const, result };
        }
        return { actionId: action.actionId, status: 'confirmed' as const, result };
    } catch (error) {
        log({ module: 'workflows', actionId: action.actionId, errorName: error instanceof Error ? error.name : 'unknown' });
        return { actionId: action.actionId, status: 'unconfirmed' as const };
    }
}
