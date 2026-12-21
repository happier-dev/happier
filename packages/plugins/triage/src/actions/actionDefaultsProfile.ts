import { PluginError } from '@happier-dev/plugin-sdk';
import { SESSION_PRESET_BODY_VERSION } from '@happier-dev/plugin-sdk/protocol';
import {
    isPluginActionApprovalRequestCreated,
    type ActionApprovalRequestCreatedResult,
    type ActionsService,
    type PluginActionInputById,
    type PluginActionResultById,
} from '@happier-dev/plugin-sdk/actions';

type Profile = PluginActionInputById['session_presets.create']['profile'];
type ProfileMutation = PluginActionResultById['session_presets.save'];

function refuseProfileAction(actionId: string, result: Readonly<{ status: string; reason?: string }>): never {
    throw new PluginError({ code: result.reason ?? result.status, details: { actionId, status: result.status } });
}

function requireProfileUpdate(actionId: string, result: ProfileMutation | ActionApprovalRequestCreatedResult) {
    if (isPluginActionApprovalRequestCreated(result)) throw new PluginError({ code: 'approval_required', details: { actionId } });
    if (result.status !== 'updated') refuseProfileAction(actionId, result);
    return result;
}

/** Snapshot launch defaults through the Profile owner, preserving reusable sources. */
export async function saveTriageActionDefaultProfileV1(input: Readonly<{
    presetId: string | null;
    placement: NonNullable<Profile['placement']>;
    checkout: NonNullable<Profile['checkout']>;
    ownedPresetId?: string;
}>, deps: Readonly<{
    actions: Pick<ActionsService, 'execute'>;
    mintId: () => string;
    signal?: AbortSignal;
}>): Promise<Readonly<{ presetId: string }>> {
    const reuse = input.ownedPresetId !== undefined && input.presetId === input.ownedPresetId;
    const presetId = reuse ? input.ownedPresetId! : deps.mintId();
    const selectedId = reuse ? presetId : input.presetId;
    const now = Date.now();
    const name = `Action default (${presetId})`;

    if (selectedId === null) {
        requireProfileUpdate('session_presets.create', await deps.actions.execute('session_presets.create', {
            expectedRevision: 'absent', profile: {
                v: SESSION_PRESET_BODY_VERSION, id: presetId, name, extraEnvironmentVariables: [], defaultPermissionModeByTargetKey: {},
                defaultPersistenceModeByTargetKey: {}, compatibilityByTargetKey: {},
                placement: input.placement, checkout: input.checkout, createdAt: now, updatedAt: now,
            },
        }, { signal: deps.signal }));
        return { presetId };
    }

    const opened = await deps.actions.execute('session_presets.read', { id: selectedId }, { signal: deps.signal });
    if (isPluginActionApprovalRequestCreated(opened)) throw new PluginError({ code: 'approval_required', details: { actionId: 'session_presets.read' } });
    if (opened.status !== 'present') refuseProfileAction('session_presets.read', opened);

    const expectedRevision = 'revision' in opened ? opened.revision : 'absent';
    if (!reuse) {
        requireProfileUpdate('session_presets.duplicate', await deps.actions.execute('session_presets.duplicate', {
            id: selectedId, expectedRevision, newProfileId: presetId, name, now,
            placement: input.placement, checkout: input.checkout,
        }, { signal: deps.signal }));
        return { presetId };
    }

    requireProfileUpdate('session_presets.save', await deps.actions.execute('session_presets.save', {
        id: presetId, expectedRevision,
        profile: { ...opened.profile, placement: input.placement, checkout: input.checkout, updatedAt: now },
    }, { signal: deps.signal }));
    return { presetId };
}
