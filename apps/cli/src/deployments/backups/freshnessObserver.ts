import { createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import { WorkflowTriggerListResultV1Schema } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';
import { DeploymentEnvironmentGetResultV1Schema } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { DeploymentBackupHistoryResultSchema } from '@happier-dev/protocol/deployments/deploymentBackupHistoryV1';
import { DEPLOYMENT_ENVIRONMENT_GET_ACTION_ID_V1, DEPLOYMENT_BACKUP_HISTORY_ACTION_ID_V1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import type { createCliActionExecutorFromCredentials } from '@/session/actions/createCliActionExecutorFromCredentials';
import type { BackupNoticeHost } from '../deploymentSettlementNotices';
import { publishBackupFreshnessNotices } from './freshness';

/** Called by existing Automation assignment/change/reconnect wakes, never by a timer. */
export function createBackupFreshnessObserver(
    host: BackupNoticeHost & Readonly<{ onBackupTargetsObserved?: (hasBackupTargets: boolean) => void }>,
    executor: Pick<ReturnType<typeof createCliActionExecutorFromCredentials>, 'execute'>,
) {
    return async (automationId: string): Promise<void> => {
        const context = { surface: 'cli' as const, authority: 'account_automation' as const,
            serverId: host.serverId, signal: host.signal };
        const listed = await executor.execute('workflow.trigger.list', { backupFreshness: { automationId } }, context);
        if (!listed.ok) throw createActionExecuteFailureError({ ok: false, errorCode: listed.errorCode, error: listed.errorCode });
        const observation = WorkflowTriggerListResultV1Schema.parse(listed.result);
        const hasBackupTargets = (observation.backupEnvironments ?? []).some(target => target.serverId === host.serverId);
        host.onBackupTargetsObserved?.(hasBackupTargets);
        await publishBackupFreshnessNotices({ ...host, async readEnvironment({ environmentId }) {
            const result = await executor.execute(DEPLOYMENT_ENVIRONMENT_GET_ACTION_ID_V1,
                { serverId: host.serverId, environmentId, includeBackupTarget: true }, context);
            if (!result.ok) throw createActionExecuteFailureError({ ok: false, errorCode: result.errorCode, error: result.errorCode });
            const current = DeploymentEnvironmentGetResultV1Schema.parse(result.result);
            if (!current.ok) throw createActionExecuteFailureError({ ok: false, errorCode: current.error, error: current.error });
            return { environment: current.environment, backupTarget: current.backupTarget };
        }, async readBackupHistory(target) {
            const history = await executor.execute(DEPLOYMENT_BACKUP_HISTORY_ACTION_ID_V1, target, context);
            if (!history.ok) throw createActionExecuteFailureError({ ok: false, errorCode: history.errorCode, error: history.errorCode });
            const result = DeploymentBackupHistoryResultSchema.parse(history.result);
            return 'audience' in result ? undefined : result;
        } }, observation);
    };
}
