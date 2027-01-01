import { DEPLOYMENT_VERSION_STOP_ACTION_ID_V1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { DeploymentVersionStopInputV1Schema } from '@happier-dev/protocol/deployments/deploymentVersionsV1';
import { WorkflowRunOnStopV1Schema } from '@happier-dev/protocol/workflows/workflowRunStorageV1';
import type { DeploymentAuthentication } from '@/app/deployments/deploymentAdmission';
import { DeploymentVersionConflictError, withdrawWorkflowDeploymentAllocationInTx } from '@/app/deployments/deploymentVersionService';
import { inTxSavepoint, isRetryableTransactionError, TransactionReplayRequiredError, type Tx } from '@/storage/inTx';
import { getDbProviderFromEnv } from '@/storage/prisma';
import { log } from '@/utils/logging/log';

export function readWorkflowRunOnStop(value: unknown) {
    const action = WorkflowRunOnStopV1Schema.safeParse(value);
    if (!action.success || action.data.actionId !== DEPLOYMENT_VERSION_STOP_ACTION_ID_V1) return undefined;
    const input = DeploymentVersionStopInputV1Schema.safeParse(action.data.input);
    if (!input.success || input.data.allocationRevision === undefined) return undefined;
    return { actionId: DEPLOYMENT_VERSION_STOP_ACTION_ID_V1, input: input.data };
}

export async function executeWorkflowRunOnStopInTx(
    tx: Tx,
    accountId: string,
    action: NonNullable<ReturnType<typeof readWorkflowRunOnStop>>,
    authentication: DeploymentAuthentication = { authenticationAuthority: 'account_automation' },
) {
    let publish: ((parent: Tx) => Promise<void>) | undefined;
    const run = async () => {
        try {
            const result = await inTxSavepoint(tx, child => withdrawWorkflowDeploymentAllocationInTx(
                child, accountId, authentication, action.input, update => { publish = update; }));
            if ('ok' in result && result.ok === false) {
                if (result.error === 'deployment_conflict' || result.error === 'deployment_invalid') {
                    return { actionId: action.actionId, status: 'refused' as const, result };
                }
                return { actionId: action.actionId, status: 'unconfirmed' as const, result };
            }
            return { actionId: action.actionId, status: 'confirmed' as const, result };
        } catch (error) {
            if (error instanceof DeploymentVersionConflictError) {
                throw new TransactionReplayRequiredError('deployment-version-revision-changed');
            }
            if (error instanceof TransactionReplayRequiredError
                || isRetryableTransactionError({ provider: getDbProviderFromEnv(process.env, 'postgres'), err: error })) throw error;
            log({ module: 'workflows', actionId: action.actionId, errorName: error instanceof Error ? error.name : 'unknown' });
            return { actionId: action.actionId, status: 'unconfirmed' as const };
        }
    };
    const result = await run();
    // Queue the Deployment change alongside the Run at the parent's terminal publication phase.
    if (result.status === 'confirmed') await publish?.(tx);
    return result;
}
