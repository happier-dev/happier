import { DaemonContributionRegistryProjectionDescribeResponseSchema } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { parseWorkflowDefinitionRefV1 } from '@happier-dev/protocol/workflows/workflowDefinitionRefV1';
import { projectWorkflowPluginSourceV1, type WorkflowPluginSourceV1 } from '@happier-dev/protocol/workflows/workflowPluginSourceContractV1';

import { createPluginLocalizedTextResolver } from '@/sync/domains/plugins/ui/i18n';
import { machineRpcWithServerScope } from '@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc';

/** One plugin Workflow as the named Machine offers it. That Machine decides whether this person may read it. */
export async function readMachineWorkflowPluginSource(params: Readonly<{
    machineId: string;
    serverId: string;
    accountId: string;
    workflow: string;
    signal?: AbortSignal;
}>): Promise<WorkflowPluginSourceV1 | null> {
    const { machineId, serverId, accountId, signal } = params;
    const target = parseWorkflowDefinitionRefV1(params.workflow);
    if (target?.kind !== 'plugin') return null;
    const response = await machineRpcWithServerScope({
        machineId, serverId, accountId, signal,
        method: RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE,
        payload: { machineId, selection: 'workflowSource', workflowSource: target.contribution },
    });
    const projection = DaemonContributionRegistryProjectionDescribeResponseSchema.parse(response).projection;
    const selected = projection.familiesById.workflows?.entriesById[buildQualifiedPluginContributionKey(target.contribution)];
    return selected?.pluginId ? projectWorkflowPluginSourceV1({
        pluginId: selected.pluginId, pluginVersion: selected.pluginVersion, definition: selected.definition,
    }, createPluginLocalizedTextResolver({ projection: null })) : null;
}
