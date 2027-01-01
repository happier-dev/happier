import type { DatabaseWorktreeTargetV1 } from '@happier-dev/protocol/databases/databaseTargetIdentityV1';
import { isLocalServiceStateRunningV1 } from '@happier-dev/protocol/local/services/launcher/v1';
import { isManagedWorkspaceRefV2, type WorkspaceRefV1 } from '@happier-dev/protocol/workspaces/workspaceRefV1';
import { projectWorkspaceRefV1, workspaceAddressFromRefV1 } from '@happier-dev/protocol/workspaces/workspaceRefResolutionV1';
import type { LazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import { readLauncherSnapshot } from '@/sync/ops/actions/readLocalServiceStartApproval';

export async function readRunningServiceDatabaseFinding(
    account: LazyActionAccountContext,
    ref: WorkspaceRefV1,
    installationId: string,
    signal?: AbortSignal,
): Promise<Array<{ managedServiceId: string; members: DatabaseWorktreeTargetV1[] }> | undefined> {
    if (isManagedWorkspaceRefV2(ref) || ref.serverId !== account.serverIdentityId) return [];
    const workspace = workspaceAddressFromRefV1(ref);
    const reply = await readLauncherSnapshot(account, {
        machineId: workspace.machineId, projection: 'database_finding_sources',
        workspaceRoot: workspace.rootPath, workspaceRef: { id: workspace.workspaceId, serverId: workspace.serverId },
    }, signal);
    if (!reply) return undefined;
    const projectKey = projectWorkspaceRefV1(ref).projectKey;
    return reply.snapshot.targets.flatMap(target => {
        if (target.sourceClass?.kind !== 'managed_service' || !isLocalServiceStateRunningV1(target.serviceState)
            || target.startedByAccountId !== account.accountId || target.workspace?.workspaceId !== workspace.workspaceId
            || target.workspace.machineId !== workspace.machineId) return [];
        const members = (target.databaseFindingMembers ?? []).map((variable): DatabaseWorktreeTargetV1 => ({
            kind: 'worktree', accountId: account.accountId, installationId, projectKey, workspace,
            source: { kind: 'service', serviceId: target.id, variable },
        }));
        return [{ managedServiceId: target.sourceClass.managedServiceId, members }];
    });
}
