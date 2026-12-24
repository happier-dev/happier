import { WORKFLOW_ACTION_INVOCATION_DIRECTORY_V1, type WorkflowProjectTargetV1, type WorkflowTriggerProjectV1 } from '@happier-dev/protocol/workflows/workflowWorkspaceV1';

import { runManagedMachineCreation } from '@/components/settings/machines/managed/managedMachineCreation';
import type { ActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { getServerProfileById } from '@/sync/domains/server/serverProfiles';
import { createManagedMachineSelectionDraft, managedMachinePresetOrigin } from '@/sync/domains/state/newSessionManagedMachineDraft';
import { WorkflowActionError } from '@/sync/domains/workflows/workflowActionError';
import { createMachinePresetCollectionClient } from '@/sync/ops/machines/machinePresetCollectionClient';

function refuse(code: string): never {
    throw new WorkflowActionError({ message: code, rawCode: code });
}

/**
 * A Run started by hand on a Preset the Home creates from goes to a computer the Home gives it, like a scheduled one: the
 * Preset's own free computer, or a new one. Asking again for the same Run finds the same computer. A Preset with a
 * controller keeps its placement: that computer takes the Run and makes the cloud computer itself, so without one there
 * is nowhere to start.
 */
export async function resolveWorkflowRunPresetMachine(project: WorkflowTriggerProjectV1, runId: string,
    lifetime: ActiveServerAccountScopeLifetime): Promise<WorkflowProjectTargetV1> {
    const placement = project.sessionPlacement;
    const { scope } = lifetime;
    const asPlaced = () => project.machineId === undefined ? refuse('target_unavailable') : project;
    if (placement?.kind !== 'preset' || placement.homeId !== getServerProfileById(scope.serverId)?.serverIdentityId) return asPlaced();
    const read = await createMachinePresetCollectionClient(scope, placement.homeId)
        .read('machines.presets.get', { homeId: placement.homeId, id: placement.presetId });
    if (read.kind !== 'succeeded') refuse(read.kind === 'failed' ? read.code : 'approval_required');
    if (read.value.kind !== 'found') refuse(read.value.code);
    const { preset } = read.value;
    const origin = managedMachinePresetOrigin(preset);
    if (!origin.homeCreates) return asPlaced();

    const retired = new AbortController();
    const retirement = lifetime.onRetire(() => retired.abort());
    try {
        const draft = createManagedMachineSelectionDraft({ deferredAuthorPreset: true,
            selection: { kind: 'preset', homeId: preset.homeId, id: preset.id, revision: preset.revision },
            presetContentOverride: { content: preset.recipientProjection.content }, presetOrigin: { ...origin, name: preset.name } });
        const made = await runManagedMachineCreation({ draft, reuse: true, scope, signal: retired.signal, isCurrent: lifetime.isCurrent,
            acquisition: { requestId: runId, selection: draft.selection },
            onAcquisitionChange: () => {}, onProgress: () => {}, onApprovalPending: () => refuse('approval_required') });
        if (made.kind !== 'enrolled') refuse(made.kind === 'failed' ? made.code : 'target_unavailable');
        const machineId = made.machine.enrolledMachineId;
        const projectFiles = placement.projectFiles ?? preset.projectFiles;
        return { machineId, directory: WORKFLOW_ACTION_INVOCATION_DIRECTORY_V1,
            ...(projectFiles ? { sessionPlacement: { kind: 'machine' as const, target: { serverId: scope.serverId, machineId }, projectFiles,
                ...(placement.projectFilesSource ? { projectFilesSource: placement.projectFilesSource } : {}) } } : {}) };
    } finally { retirement.dispose(); }
}
