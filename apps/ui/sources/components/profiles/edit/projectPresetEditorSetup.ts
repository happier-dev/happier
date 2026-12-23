import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { projectLaunchProfileAuthoringPreferencesV1, type LaunchProfileEditorSetupV1 } from '@happier-dev/protocol/profiles/v2/schema';
import { areSessionCapabilitySelectionsEquivalentV1 } from '@happier-dev/protocol/reach/sessionCapabilitySelectionV1';
import type { NewSessionDraft } from '@/sync/domains/state/persistence';

/** Only reusable authoring fields from the source draft enter the Settings form. */
export function projectPresetEditorSetup(draft: Readonly<Partial<Pick<NewSessionDraft,
    'agentTarget' | 'modelSelection' | 'permissionMode' | 'permissionModeExplicit' | 'approvalProfileId'
    | 'capabilitySelection' | 'executionTarget' | 'directoryKind' | 'selectedPath' | 'checkoutCreationDraft' | 'placementExplicit'
    | 'managedMachineSelection' | 'managedMachineAcquisition'>>>, baseline?: LaunchProfileEditorSetupV1) {
    const targetKey = draft.agentTarget ? buildBackendTargetKeyV2(draft.agentTarget) : baseline?.preferredAgentTargetKey;
    const authoredSetup: LaunchProfileEditorSetupV1 = {
        ...(draft.agentTarget && targetKey ? { preferredAgentTargetKey: targetKey } : {}),
        ...(draft.modelSelection !== undefined ? { preferredModelSelection: draft.modelSelection } : {}),
        ...(draft.permissionModeExplicit && draft.permissionMode !== undefined && targetKey ? { defaultPermissionModeByTargetKey: {
            ...baseline?.defaultPermissionModeByTargetKey, [targetKey]: draft.permissionMode,
        } } : {}),
        ...(draft.approvalProfileId !== undefined ? { approvalProfileId: draft.approvalProfileId } : {}),
        // The composer always holds a tools selection; an empty one is no choice of its own.
        ...(draft.capabilitySelection && !areSessionCapabilitySelectionsEquivalentV1(draft.capabilitySelection, {})
            ? { capabilitySelection: draft.capabilitySelection } : {}),
    };
    return projectLaunchProfileAuthoringPreferencesV1({
        executionTarget: draft.executionTarget,
        directoryIntent: draft.directoryKind === 'managed' ? { kind: 'managed' }
            : draft.selectedPath ? { kind: 'path', path: draft.selectedPath } : undefined,
        checkoutCreationDraft: draft.checkoutCreationDraft,
        managedCreationSelection: draft.managedMachineSelection?.selection ?? draft.managedMachineAcquisition?.selection,
        editor: { baseline, authoredSetup, authoredPlacement: draft.placementExplicit, authoredCheckout: Boolean(draft.checkoutCreationDraft) },
    });
}
