import type { SessionStateV1 } from '@happier-dev/plugin-sdk/ui';
import { readSessionAcceptedMachineWorkspace, type SessionAcceptedWorkspaceV1 } from '@happier-dev/plugin-sdk/sessions';
import { sameScmHostingRepositoryIdentity } from '@happier-dev/plugin-sdk/scm';
import type { TriageActionV1 } from '../settings/actions.js';
import type { TriageForgeIdentityV1 } from './launchPlacement.js';

/** One workspace decision for handoff admission and its recipient presentation. */
export function evaluateTriageExistingSessionWorkspaceV1(
    workspaceMode: TriageActionV1['workspaceMode'],
    repository: TriageForgeIdentityV1 | undefined,
    accepted: SessionStateV1['acceptedWorkspace'],
): Readonly<{ kind: 'referenceOnly' }>
    | Readonly<{ kind: 'workspace'; workspace: SessionAcceptedWorkspaceV1 }>
    | Readonly<{ kind: 'unsupportedWorkspace'; cause: 'workspace_managed_target_required' }>
    | Readonly<{ kind: 'unavailable'; reason: 'existing_session_workspace_missing' | 'repositoryMismatch' }> {
    if (workspaceMode === 'reference_only') return { kind: 'referenceOnly' };
    const placement = readSessionAcceptedMachineWorkspace(accepted);
    if (placement.kind === 'unavailable') return { kind: 'unavailable', reason: 'existing_session_workspace_missing' };
    if (placement.kind !== 'machine') return { kind: 'unsupportedWorkspace', cause: placement.kind };
    const { workspace } = placement;
    // An unbound entry uses the workspace explicitly chosen by the person.
    if (repository !== undefined && (workspace.repository === undefined
        || !sameScmHostingRepositoryIdentity(repository, workspace.repository))) return { kind: 'unavailable', reason: 'repositoryMismatch' };
    return { kind: 'workspace', workspace };
}
