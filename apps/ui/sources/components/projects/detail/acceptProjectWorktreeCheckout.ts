import { readActionErrorCodeV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { isManagedWorkspaceRefV2 } from '@happier-dev/protocol/workspaces/workspaceRefV1';
import { materializeWorkspaceRefForMachineRoot } from '@happier-dev/protocol/workspaces/workspaceRefMaterializationV1';
import { workspaceAddressFromRefV2 } from '@happier-dev/protocol/workspaces/workspaceRefResolutionV1';
import type { RepoWorktreeIdentityRow } from '@/components/workspaces/scm/worktrees/repoWorktreeIdentity';
import { randomUUID } from '@/platform/randomUUID';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { storage } from '@/sync/domains/state/storage';
import type { WorkspaceRefV1 } from '@/sync/domains/workspaces/workspaceRefModel';
import { resolveProjectCheckoutWorkspaceRef } from '@/sync/domains/workspaces/workspaceRefs';
import { getSyncSingleton } from '@/sync/runtime/getSyncSingleton';
import { t } from '@/text';
import { alertActionFailure } from '@/utils/errors/alertActionFailure';

/** Register the SCM-reported selection before navigation. An unavailable Home still allows local browsing. */
export async function acceptProjectWorktreeCheckout(project: WorkspaceRefV1, worktree: RepoWorktreeIdentityRow): Promise<boolean> {
    if (isManagedWorkspaceRefV2(project)
        || resolveProjectCheckoutWorkspaceRef(storage.getState().projectAccountRows?.workspaceRefs ?? [], project, worktree.path)) return true;

    const lifetime = captureActiveServerAccountScopeLifetime();
    if (!lifetime || !areServerProfileIdentifiersEquivalent(lifetime.scope.serverId, project.serverId)) return true;
    try {
        const owner = await getSyncSingleton().projectAccountRowsOwnerFor(lifetime.scope);
        if (!lifetime.isCurrent()) return false;
        if (!owner) return true;
        await owner.mutateSnapshot(snapshot => ({
            ...snapshot,
            workspaceRefs: materializeWorkspaceRefForMachineRoot(snapshot.workspaceRefs, {
                serverId: project.serverId,
                machineId: project.machineId,
                rootPath: worktree.path,
                parentWorkspace: workspaceAddressFromRefV2(project),
                nowMs: Date.now(),
                createId: randomUUID,
            }).workspaceRefs,
        }));
    } catch (error) {
        if (lifetime.isCurrent()) alertActionFailure({ reason: t('common.saveError'), code: readActionErrorCodeV1(error) });
    }
    return lifetime.isCurrent();
}
