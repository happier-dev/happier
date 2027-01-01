import { createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import { WorkflowTriggerListResultV1Schema } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';
import { DeploymentEnvironmentGetResultV1Schema } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { DeploymentBackupHistoryResultSchema } from '@happier-dev/protocol/deployments/deploymentBackupHistoryV1';
import { DEPLOYMENT_ENVIRONMENT_GET_ACTION_ID_V1, DEPLOYMENT_BACKUP_HISTORY_ACTION_ID_V1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import type { createCliActionExecutorFromCredentials } from '@/session/actions/createCliActionExecutorFromCredentials';
import type { BackupNoticeHost } from '../deploymentSettlementNotices';
import { hasDeploymentArtifactContentV1 } from '@happier-dev/protocol/deployments/deploymentArtifactContentReferenceV1';
import type { DeploymentEnvironmentDetailV1 } from '@happier-dev/deployments/contracts/v1';
import { readDeploymentEnvironmentArtifactV1 } from '@happier-dev/protocol/deployments/deploymentEnvironmentContentV1';
import { createCredentialedAccountArtifactStore } from '@/api/artifacts/accountArtifactStore';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { publishBackupFreshnessNotices } from './freshness';

/** Called by existing Automation assignment/change/reconnect wakes, never by a timer. */
export function createBackupFreshnessObserver(
    host: BackupNoticeHost & Readonly<{
        homeServerIdentityId?: string;
        onBackupTargetsObserved?: (hasBackupTargets: boolean) => void;
    }>,
    executor: Pick<ReturnType<typeof createCliActionExecutorFromCredentials>, 'execute'>,
) {
    // The Action answers with the Environment's header only; its name is in its content.
    const readContent = async (environment: DeploymentEnvironmentDetailV1['environment']) => {
        if (!hasDeploymentArtifactContentV1(environment)) return null;
        const read = await runWithServerHttpBaseUrl(host.serverHttpBaseUrl, () =>
            createCredentialedAccountArtifactStore(host.credentials).read(environment.contentArtifactId, { signal: host.signal }))
            .then(opened => readDeploymentEnvironmentArtifactV1(environment, opened), () => null);
        return read?.ok ? read.content : null;
    };
    return async (automationId: string): Promise<void> => {
        const homeId = host.homeServerIdentityId ?? host.serverId;
        const context = { surface: 'cli' as const, authority: 'account_automation' as const,
            serverId: host.serverId, serverIdentityId: host.homeServerIdentityId, signal: host.signal };
        const listed = await executor.execute('workflow.trigger.list', { backupFreshness: { automationId } }, context);
        if (!listed.ok) throw createActionExecuteFailureError({ ok: false, errorCode: listed.errorCode, error: listed.errorCode });
        const observation = WorkflowTriggerListResultV1Schema.parse(listed.result);
        await publishBackupFreshnessNotices({ ...host, serverId: homeId, async readEnvironment({ environmentId }) {
            const result = await executor.execute(DEPLOYMENT_ENVIRONMENT_GET_ACTION_ID_V1,
                { serverId: homeId, environmentId, includeBackupTarget: true }, context);
            if (!result.ok) throw createActionExecuteFailureError({ ok: false, errorCode: result.errorCode, error: result.errorCode });
            const current = DeploymentEnvironmentGetResultV1Schema.parse(result.result);
            if (!current.ok) throw createActionExecuteFailureError({ ok: false, errorCode: current.error, error: current.error });
            return { environment: current.environment, content: await readContent(current.environment), backupTarget: current.backupTarget };
        }, async readBackupHistory(target) {
            const history = await executor.execute(DEPLOYMENT_BACKUP_HISTORY_ACTION_ID_V1, target, context);
            if (!history.ok) throw createActionExecuteFailureError({ ok: false, errorCode: history.errorCode, error: history.errorCode });
            const result = DeploymentBackupHistoryResultSchema.parse(history.result);
            return 'audience' in result ? undefined : result;
        } }, observation);
    };
}
