import * as React from 'react';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { projectLaunchProfileAuthoringPreferencesV1, type LaunchProfileEditorSetupV1 } from '@happier-dev/protocol/profiles/v2/schema';
import type { SessionServerStartSpawnDraftV1 } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewInputV2';
import { useSaveLaunchProfile, type LaunchProfileSaveRefusal } from '@/components/profiles/edit/useSaveLaunchProfile';
import { createEmptyCustomProfile } from '@/sync/domains/profiles/profileMutations';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';

export type SavedParticipantPreset = Readonly<{
    draft: SessionServerStartSpawnDraftV1;
    /** Absent when the setup holds a choice a Preset can't keep (the asker's own account, a tool list). */
    preset?: Readonly<{ presetId: string; presetName: string }>;
}>;

function isWholeInPreset(draft: SessionServerStartSpawnDraftV1): boolean {
    return !draft.teamCredentialBindings?.length && !draft.allowedTools && !draft.unlistedTools
        && (!draft.agentModeId || draft.configuration?.mode.value === draft.agentModeId)
        && Object.keys(draft.connectedServices?.bindingsByServiceId ?? {}).length === 0;
}

export function useSaveParticipantPreset(accountLifetime: ServerAccountScopeLifetime, onRefusal: (refusal: LaunchProfileSaveRefusal) => void) {
    const save = useSaveLaunchProfile({ scope: accountLifetime.scope, onRefusal });
    return React.useCallback(async (name: string, draft: SessionServerStartSpawnDraftV1, directoryEdited: boolean): Promise<SavedParticipantPreset | null> => {
        if (!accountLifetime.isCurrent()) return null;
        const key = buildBackendTargetKeyV2(draft.agentTarget);
        const authoredSetup: LaunchProfileEditorSetupV1 = {
            preferredAgentTargetKey: key,
            preferredModelSelection: draft.modelSelection,
            defaultPermissionModeByTargetKey: draft.permissionMode ? { [key]: draft.permissionMode } : {},
            approvalProfileId: draft.approvalProfileId,
            capabilitySelection: draft.capabilitySelection,
            configuration: draft.configuration,
        };
        const projected = projectLaunchProfileAuthoringPreferencesV1({
            executionTarget: { kind: 'machine', target: draft.executionTarget },
            directoryIntent: draft.directory,
            checkoutCreationDraft: draft.checkoutCreationDraft,
            editor: { authoredSetup, authoredPlacement: directoryEdited || draft.directory.kind === 'managed', authoredCheckout: Boolean(draft.checkoutCreationDraft) },
        });
        if (projected.status === 'unsupported') {
            onRefusal({ status: 'unavailable', reason: projected.reason });
            return null;
        }
        const result = await save({
            ...createEmptyCustomProfile(), ...projected.editor?.setup, name,
            ...(draft.roleId ? { startsAs: { kind: 'role', roleId: draft.roleId } } : {}),
        });
        if (!result || !accountLifetime.isCurrent()) return null;
        return { draft: { ...draft, profileId: result.profile.id }, ...(isWholeInPreset(draft)
            ? { preset: { presetId: result.profile.id, presetName: result.profile.name } } : {}) };
    }, [accountLifetime, onRefusal, save]);
}
