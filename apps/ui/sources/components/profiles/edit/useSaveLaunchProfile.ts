import * as React from 'react';
import { isActionExecuteFailure, type ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { AiLaunchProfile } from '@happier-dev/protocol/profiles/read';
import type { ProfileLegacyCloneSourceV1, ProfileRecordV1 } from '@happier-dev/protocol/profiles/profileRecordV1';
import type { ProfileSaveResultV1 } from '@happier-dev/protocol/profiles/profileOperations';
import type { ArtifactOwnerV1 } from '@happier-dev/protocol/artifacts/artifactOwnerV1';

import { Modal } from '@/modal';
import { DEFAULT_PROFILES, getBuiltInProfileNameKey } from '@/sync/domains/profiles/profileUtils';
import { useAiLaunchProfiles, useHomeAiLaunchProfiles } from '@/sync/store/useAiLaunchProfiles';
import { useApplyProfileSave, type ProfileActionExecutionOptions } from '@/sync/store/settingsWriters';
import { t } from '@/text';
import { promptUnsavedChangesAlert, type UnsavedChangesDecision } from '@/utils/ui/promptUnsavedChangesAlert';

import { isBuiltInLaunchProfile, resolveLaunchProfileSave } from './launchProfileSave';

function readBuiltInProfileNames(): string[] {
    return DEFAULT_PROFILES
        .map((builtIn) => {
            const key = getBuiltInProfileNameKey(builtIn.id);
            return key ? t(key).trim() : null;
        })
        .filter((name): name is string => Boolean(name));
}

export type SavedLaunchProfile = Readonly<{ profile: AiLaunchProfile; created: boolean }>;
export type LaunchProfileSaveRefusal = Exclude<ProfileSaveResultV1, { status: 'updated' }> | ActionExecuteFailure;

/** The stored version changed after this one was opened. */
export function isLaunchProfileSaveConflict(refusal: LaunchProfileSaveRefusal): boolean {
    return !isActionExecuteFailure(refusal) && refusal.status === 'conflict';
}

export function describeLaunchProfileSaveRefusal(refusal: LaunchProfileSaveRefusal): string {
    if (isActionExecuteFailure(refusal)) return refusal.errorCode;
    if (refusal.status === 'conflict') return 'profile_revision_conflict';
    if ('message' in refusal) return refusal.message;
    return refusal.status === 'invalid' && refusal.reason === 'duplicate-name'
        ? t('profiles.duplicateName')
        : refusal.reason;
}

/**
 * Saves a launch profile through the canonical entity operation and its acknowledged row writer. A refusal
 * is explained to the user and returns `null`, so the editor stays open with its changes.
 */
export function useSaveLaunchProfile(options?: ProfileActionExecutionOptions & Readonly<{
    onRefusal?: (refusal: LaunchProfileSaveRefusal) => void;
}>): (
    profile: AiLaunchProfile,
    secretBindings?: Readonly<ProfileRecordV1['secretBindings']>,
    legacyCloneSource?: ProfileLegacyCloneSourceV1,
    owner?: Extract<ArtifactOwnerV1, { kind: 'team' }>,
) => Promise<SavedLaunchProfile | null> {
    const activeProfiles = useAiLaunchProfiles(options?.scope === undefined);
    const homeProfiles = useHomeAiLaunchProfiles(options?.scope ?? null);
    const profiles = options?.scope ? homeProfiles : activeProfiles;
    const applyProfileSave = useApplyProfileSave(options);
    const onRefusal = options?.onRefusal;
    return React.useCallback(async (profile, secretBindings, legacyCloneSource, owner) => {
        const currentProfile = profiles.find(entry => entry.id === profile.id);
        const exists = currentProfile !== undefined;
        const resolution = resolveLaunchProfileSave({
            profile,
            currentProfile: profile.artifactId && currentProfile?.artifactId === profile.artifactId ? currentProfile : undefined,
            exists,
            now: Date.now,
        });
        if (resolution.status === 'error') {
            Modal.alert(
                t('common.error'),
                t('profiles.nameRequired'),
            );
            return null;
        }
        try {
            if (!resolution.created && profile.profileRecordRevision === undefined && !profile.artifactId) throw new Error('profile_editor_revision_unavailable');
            const result = await applyProfileSave({ profile: resolution.profile, secretBindings, legacyCloneSource, owner,
                expectedRevision: resolution.created || profile.profileRecordRevision === undefined ? 'absent' : profile.profileRecordRevision,
                builtinNames: readBuiltInProfileNames() });
            if (result.status !== 'updated') {
                if (onRefusal) onRefusal(result);
                else Modal.alert(t('common.error'), describeLaunchProfileSaveRefusal(result));
                return null;
            }
            return { profile: { ...resolution.profile, profileRecordRevision: result.revision, ...('location' in result ? {
                artifactId: result.location.artifactId,
                revision: { headerVersion: result.location.headerVersion, bodyVersion: result.location.bodyVersion },
            } : {}) }, created: resolution.created };
        } catch (error) {
            if (isActionExecuteFailure(error)) {
                if (onRefusal) onRefusal(error);
                else Modal.alert(t('common.error'), describeLaunchProfileSaveRefusal(error));
            } else {
                Modal.alert(t('common.error'), error instanceof Error ? error.message : t('common.error'));
            }
            return null;
        }
    }, [applyProfileSave, onRefusal, profiles]);
}

/** Leaving a profile editor with unsaved changes: a built-in profile offers "Save as" and says why. */
export function promptLaunchProfileUnsavedChanges(profile: AiLaunchProfile | null): Promise<UnsavedChangesDecision> {
    const builtIn = profile !== null && isBuiltInLaunchProfile(profile);
    return promptUnsavedChangesAlert(
        (title, message, buttons) => Modal.alert(title, message, buttons),
        {
            title: t('common.discardChanges'),
            message: builtIn
                ? `${t('common.unsavedChangesWarning')}\n\n${t('profiles.builtInSaveAsHint')}`
                : t('common.unsavedChangesWarning'),
            discardText: t('common.discard'),
            saveText: builtIn ? t('common.saveAs') : t('common.save'),
            keepEditingText: t('common.keepEditing'),
        },
    );
}
