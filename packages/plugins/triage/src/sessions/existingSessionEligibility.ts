import type { SelectActionInputRequest, SessionStateV1 } from '@happier-dev/plugin-sdk/ui';
import { readSessionAcceptedMachineWorkspace, type SessionAcceptedWorkspaceV1 } from '@happier-dev/plugin-sdk/sessions';
import { sameScmHostingRepositoryIdentity } from '@happier-dev/plugin-sdk/scm';
import type { TriageEntryRefV1 } from '@happier-dev/triage-protocol/v1';
import type { InternalTaskDetailDataV1 } from '../internalTasks/detailData.js';
import { isInternalTaskReferenceV1, isPersonalTaskReferenceV1 } from '../internalTasks/identity.js';
import type { TriageActionV1 } from '../settings/actions.js';
import type { TriageForgeIdentityV1 } from './launchPlacement.js';

type TriageSessionCandidateQueryV1 = NonNullable<
    Extract<SelectActionInputRequest, { sessionCandidateQuery?: unknown }>['sessionCandidateQuery']
>;

/** The Task reader can use the Project field only in its owner's projection. */
export type TriageOwnedTaskProjectV1 = Pick<InternalTaskDetailDataV1, 'startWorkspaceRefId'>;
export function readTriageOwnedTaskProjectV1(
    entryRef: TriageEntryRefV1,
    detail: InternalTaskDetailDataV1 | null,
    viewerAccountId: string | undefined,
): TriageOwnedTaskProjectV1 | undefined {
    if (detail === null || !isInternalTaskReferenceV1(entryRef)) return undefined;
    return (detail.access === 'owner' || isPersonalTaskReferenceV1(entryRef, viewerAccountId)) ? detail : undefined;
}

/** One workspace decision for handoff admission and its recipient presentation. */
export function readTriageExistingSessionWorkspaceQueryV1(
    workspaceMode: TriageActionV1['workspaceMode'],
    repository: TriageForgeIdentityV1 | undefined,
    ownedTaskProject: TriageOwnedTaskProjectV1 | undefined,
): TriageSessionCandidateQueryV1 {
    if (workspaceMode === 'reference_only' || (workspaceMode === 'repository' && repository === undefined
        && ownedTaskProject !== undefined && ownedTaskProject.startWorkspaceRefId === undefined)) return { workspace: 'any' };
    return { workspace: 'accepted', ...(repository === undefined ? {} : { repository }) };
}

export function evaluateTriageExistingSessionWorkspaceV1(
    query: TriageSessionCandidateQueryV1,
    accepted: SessionStateV1['acceptedWorkspace'],
): Readonly<{ kind: 'referenceOnly' }>
    | Readonly<{ kind: 'workspace'; workspace: SessionAcceptedWorkspaceV1 }>
    | Readonly<{ kind: 'unsupportedWorkspace'; cause: 'workspace_managed_target_required' }>
    | Readonly<{ kind: 'unavailable'; reason: 'existing_session_workspace_missing' | 'repositoryMismatch' }> {
    if (query.workspace === 'any') return { kind: 'referenceOnly' };
    const { repository } = query;
    const placement = readSessionAcceptedMachineWorkspace(accepted);
    if (placement.kind === 'unavailable') return { kind: 'unavailable', reason: 'existing_session_workspace_missing' };
    if (placement.kind !== 'machine') return { kind: 'unsupportedWorkspace', cause: placement.kind };
    const { workspace } = placement;
    // An unbound entry uses the workspace explicitly chosen by the person.
    if (repository !== undefined && (workspace.repository === undefined
        || !sameScmHostingRepositoryIdentity(repository, workspace.repository))) return { kind: 'unavailable', reason: 'repositoryMismatch' };
    return { kind: 'workspace', workspace };
}
