import * as React from 'react';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { projectLaunchProfileAuthoringPreferencesV1, type LaunchProfileEditorSetupV1 } from '@happier-dev/protocol/profiles/v2/schema';
import type { SessionServerStartSpawnDraftV1 } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewInputV2';
import { useSaveLaunchProfile, type LaunchProfileSaveRefusal } from '@/components/profiles/edit/useSaveLaunchProfile';
import { createEmptyCustomProfile } from '@/sync/domains/profiles/profileMutations';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';

export function useSaveParticipantPreset(accountLifetime: ServerAccountScopeLifetime, onRefusal: (refusal: LaunchProfileSaveRefusal) => void) {
    const save = useSaveLaunchProfile({ scope: accountLifetime.scope, onRefusal });
    return React.useCallback(async (name: string, draft: SessionServerStartSpawnDraftV1, directoryEdited: boolean) => {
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
        return { ...draft, profileId: result.profile.id };
    }, [accountLifetime, onRefusal, save]);
}
