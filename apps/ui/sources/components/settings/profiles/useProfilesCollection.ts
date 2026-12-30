import { useAiLaunchProfiles } from '@/sync/store/useAiLaunchProfiles';
import { useProfileCatalogSelection } from '@/sync/store/useProfileCatalog';
import { readArtifactAccessCapabilities } from '@/sync/domains/artifacts/artifactAccessCapabilities';
import { canDeleteArtifactV1 } from '@happier-dev/protocol/artifacts/artifactAccessV1';
import { refreshProfileCatalog } from '@/sync/engine/settings/profileCatalogEngine';
import type { ProfileCatalogSnapshot } from '@/sync/store/settings/profileCatalogSnapshot';
import { useProviderSettings } from '@/providers/hooks/useProviderSettings';
import * as React from 'react';
import type { AiLaunchProfile } from '@happier-dev/protocol/profiles/read';
import { isBuiltInAiLaunchProfileV1 } from '@happier-dev/protocol/profiles/read';
import { PROFILE_ACTION_OUTPUT_SCHEMAS_V1 } from '@happier-dev/protocol/profiles/profileActionsV1';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { areServerAccountScopesEqual } from '@/sync/domains/scope/serverAccountScope';
import type { Settings } from '@/sync/domains/settings/settings';

import { resolveProfileMigrationStatus } from '@/components/profiles/migration/status';
import { SecretRequirementModal, type SecretRequirementModalResult } from '@/components/secrets/requirements';
import { useUsableSavedSecrets } from '@/components/secrets/useSavedSecretCatalog';
import { Modal } from '@/modal';
import { MACHINE_ADMINISTRATION_SELECTION_KEYS_V1 } from '@/sync/domains/machines/administration/selectionPreferences';
import { machineAdministrationTargetsEqual } from '@/sync/domains/machines/administration/targetSelection';
import { useMachineAdministrationTargetSelection } from '@/sync/domains/machines/administration/useTargetSelection';
import type { AIBackendProfile } from '@/sync/domains/profiles/profileCompatibility';
import { toggleFavoriteProfileId } from '@/sync/domains/profiles/profileGrouping';
import { projectAiLaunchProfileForLegacyUi } from '@/sync/domains/profiles/aiLaunchProfileCollection';
import { getRequiredSecretEnvVarNames } from '@/sync/domains/profiles/profileSecrets';
import {
    getBuiltInProfile,
    isProfileEnabled,
    readProfileEnabledById,
} from '@/sync/domains/profiles/profileUtils';
import {
    useActiveServerAccountScope,
    useCurrentSecretBindingsByProfileIdMutable,
    useSetting,
    useStorage,
} from '@/sync/domains/state/storage';
import { readReviewedProfileRemovalInput, requireUpdatedProfileOperation, useAccountSettingsScope, useDeleteAiLaunchProfile, useProfileActionExecute, useProfileFavoriteIdsMutable } from '@/sync/store/settingsWriters';
import { t } from '@/text';
import { getSecretSatisfaction } from '@/utils/secrets/secretSatisfaction';
import { getStorage } from '@/sync/domains/state/storageStore';
import { isActionApprovalDeclinedErrorCode } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { UiActionOperation } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';

export type ProfileMigrationStatus = ReturnType<typeof resolveProfileMigrationStatus>;

export type ProfilesCollection = {
    isInitialLoading: boolean;
    /** The saved profiles never loaded (no retained rows): unknown, not an empty collection. */
    isReadFailed: boolean;
    retryRead: (() => Promise<void>) | null;
    launchProfiles: ReturnType<typeof useAiLaunchProfiles>;
    profiles: ReturnType<typeof projectAiLaunchProfileForLegacyUi>[];
    deleteEligibleProfileIds: ReadonlySet<string>;
    favoriteProfileIds: Settings['favoriteProfiles'];
    setFavoriteProfileIds: ReturnType<typeof useProfileFavoriteIdsMutable>[1];
    profileEnabledById: ReturnType<typeof readProfileEnabledById>;
    providerSettings: ReturnType<typeof useProviderSettings>;
    secretBindingsByProfileId: ReturnType<typeof useCurrentSecretBindingsByProfileIdMutable>[0];
    administrationTargetSelection: ReturnType<typeof useMachineAdministrationTargetSelection>;
    executionTarget: ReturnType<ReturnType<typeof useMachineAdministrationTargetSelection>['resolveExecutionTarget']>;
    resolveProfile: (profileId: string) => AiLaunchProfile | null;
    isEnabled: (profile: AIBackendProfile) => boolean;
    setEnabled: (profile: AIBackendProfile, enabled: boolean) => Promise<void>;
    isFavorite: (profileId: string) => boolean;
    toggleFavorite: (profileId: string) => void;
    migrationStatusOf: (profileId: string) => ProfileMigrationStatus | null;
    describeStatus: (profile: AIBackendProfile) => string | null;
    requestDelete: (profile: Readonly<{ id: string; name: string }>, operation?: Pick<UiActionOperation, 'confirmed'>) => Promise<boolean>;
    chooseDefaultSecret: (profile: AIBackendProfile) => void;
    isSecretOverrideReady: (profile: AIBackendProfile) => boolean;
};

/**
 * Settings › Profiles state shared by the collection's list, rail and detail: the saved profiles,
 * favorites, which profiles are offered, the machine the page manages, and the operations on a
 * profile. Entity edits use the canonical Profile operation; ordinary preferences retain their owner.
 */
const readInitialLoading = (snapshot: ProfileCatalogSnapshot | null) => !snapshot
    || (snapshot.catalog.status === 'loading' && snapshot.data === null);
const readFailed = (snapshot: ProfileCatalogSnapshot | null) => snapshot?.catalog.status === 'unavailable' && snapshot.data === null;
const readArtifacts = (snapshot: ProfileCatalogSnapshot | null) => snapshot?.artifactsById;

export function useSavedPresetOffline(scope: ServerAccountScope | null): boolean {
    const activeScope = useActiveServerAccountScope(scope?.serverId ?? null, scope !== null);
    const offline = useStorage(state => state.endpointStatus === 'offline');
    return offline && areServerAccountScopesEqual(scope, activeScope);
}

export function useProfilesCollection(): ProfilesCollection {
    const launchProfiles = useAiLaunchProfiles();
    const scope = useAccountSettingsScope();
    const isInitialLoading = useProfileCatalogSelection(scope, readInitialLoading);
    const isReadFailed = useProfileCatalogSelection(scope, readFailed);
    const retryRead = React.useMemo(() => scope ? () => refreshProfileCatalog(scope) : null, [scope]);
    const execute = useProfileActionExecute();
    const profiles = React.useMemo(() => launchProfiles.map(projectAiLaunchProfileForLegacyUi), [launchProfiles]);
    const artifacts = useProfileCatalogSelection(scope, readArtifacts);
    const deleteEligibleProfileIds = React.useMemo(() => new Set(launchProfiles
        .filter(profile => {
            if (isBuiltInAiLaunchProfileV1(profile)) return false;
            const artifact = profile.artifactId ? artifacts?.get(profile.artifactId) : undefined;
            if (!readReviewedProfileRemovalInput(profile.id, profile, artifact)) return false;
            return artifact?.owner?.kind === 'team' ? canDeleteArtifactV1(artifact) : readArtifactAccessCapabilities(artifact).canManage;
        })
        .map(profile => profile.id)), [artifacts, launchProfiles]);
    const [favoriteProfileIds, setFavoriteProfileIds] = useProfileFavoriteIdsMutable();
    const profileEnabledByIdRaw = useSetting('profileEnabledById');
    const profileEnabledById = React.useMemo(
        () => readProfileEnabledById(profileEnabledByIdRaw),
        [profileEnabledByIdRaw],
    );
    const providerSettings = useProviderSettings(scope);
    const secrets = useUsableSavedSecrets();
    const [secretBindingsByProfileId, setSecretBindingsByProfileId] = useCurrentSecretBindingsByProfileIdMutable();
    const deleteAiLaunchProfile = useDeleteAiLaunchProfile();

    const administrationTargetSelection = useMachineAdministrationTargetSelection(
        MACHINE_ADMINISTRATION_SELECTION_KEYS_V1.agents,
    );
    // Only the exact selected machine is used to read a profile's machine-scoped details; a stale or
    // unavailable selection reads nothing rather than substituting another machine.
    const executionTarget = React.useMemo(() => {
        const selectedTarget = administrationTargetSelection.selectedTarget;
        const resolvedTarget = administrationTargetSelection.resolveExecutionTarget();
        return selectedTarget !== null
            && resolvedTarget !== null
            && machineAdministrationTargetsEqual(selectedTarget, resolvedTarget.target)
            ? resolvedTarget
            : null;
    }, [administrationTargetSelection]);

    /** The saved profile, or the built-in one, with this id. */
    const resolveProfile = React.useCallback((profileId: string): AiLaunchProfile | null => (
        launchProfiles.find((entry) => entry.id === profileId) ?? getBuiltInProfile(profileId)
    ), [launchProfiles]);

    const isEnabled = React.useCallback(
        (profile: AIBackendProfile) => isProfileEnabled(profile, profileEnabledById),
        [profileEnabledById],
    );
    const setEnabled = React.useCallback(async (profile: AIBackendProfile, enabled: boolean) => {
        const source = launchProfiles.find(entry => entry.id === profile.id);
        if (isBuiltInAiLaunchProfileV1(source ?? profile) && source?.profileRecordRevision === undefined) {
            const settingsVersion = getStorage().getState().settingsVersion;
            if (settingsVersion === null) throw new Error('Account settings version is unavailable');
            requireUpdatedProfileOperation(PROFILE_ACTION_OUTPUT_SCHEMAS_V1['launch_profiles.enabled.set'].parse(
                await execute({ actionId: 'launch_profiles.enabled.set', input: { subject: { kind: 'builtin', id: profile.id },
                    enabled, expectedSettingsVersion: settingsVersion } })));
            return;
        }
        requireUpdatedProfileOperation(PROFILE_ACTION_OUTPUT_SCHEMAS_V1['launch_profiles.enabled.set'].parse(
            await execute({ actionId: 'launch_profiles.enabled.set', input: { id: profile.id, enabled,
                expectedRevision: source?.profileRecordRevision ?? 'absent' } })));
    }, [launchProfiles, execute]);

    const isFavorite = React.useCallback(
        (profileId: string) => favoriteProfileIds.includes(profileId),
        [favoriteProfileIds],
    );
    const toggleFavorite = React.useCallback((profileId: string) => {
        void setFavoriteProfileIds(toggleFavoriteProfileId(favoriteProfileIds, profileId)).catch(error =>
            Modal.alert(t('common.error'), error instanceof Error ? error.message : t('common.error')));
    }, [favoriteProfileIds, setFavoriteProfileIds]);

    const migrationStatusOf = React.useCallback((profileId: string): ProfileMigrationStatus | null => {
        const actual = launchProfiles.find((entry) => entry.id === profileId);
        return actual ? resolveProfileMigrationStatus({ profile: actual, providerSettings }) : null;
    }, [launchProfiles, providerSettings]);

    /** What a row adds to its line: offered or not, and a pending provider migration. */
    const describeStatus = React.useCallback((profile: AIBackendProfile): string | null => {
        const migrationStatus = migrationStatusOf(profile.id);
        const parts = [
            ...(isProfileEnabled(profile, profileEnabledById) ? [] : [t('common.disabled')]),
            ...(migrationStatus === 'review' ? [t('settingsProviders.migration.reviewActionDescription')] : []),
            ...(migrationStatus === 'conflict' ? [t('settingsProviders.migration.conflictReviewActionDescription')] : []),
            ...(migrationStatus === 'retained' ? [t('settingsProviders.migration.retainedDescription')] : []),
        ];
        return parts.length > 0 ? parts.join(' · ') : null;
    }, [migrationStatusOf, profileEnabledById]);

    /** The admitted Profile Action owns the user's confirmation policy. */
    const requestDelete = React.useCallback(async (profile: Readonly<{ id: string; name: string }>, operation?: Pick<UiActionOperation, 'confirmed'>): Promise<boolean> => {
        const reviewed = launchProfiles.find(entry => entry.id === profile.id);
        try {
            const result = await deleteAiLaunchProfile(profile.id, reviewed, operation);
            if (result.status === 'updated' && result.authoringMemoryCleanup) {
                Modal.alert(t('common.error'), result.authoringMemoryCleanup.reason);
            }
        } catch (error) {
            if (error !== null && typeof error === 'object' && 'code' in error && isActionApprovalDeclinedErrorCode(error.code)) return false;
            Modal.alert(`${profile.name} · ${t('common.error')}`, error instanceof Error ? error.message : t('common.error'));
            return false;
        }
        return true;
    }, [deleteAiLaunchProfile, launchProfiles]);

    const openSecretModal = React.useCallback((profile: AIBackendProfile, envVarName?: string) => {
        const requiredSecretNames = getRequiredSecretEnvVarNames(profile);
        const requiredSecretName = (envVarName ?? requiredSecretNames[0] ?? '').trim().toUpperCase();
        if (!requiredSecretName) return;

        const handleResolve = async (result: SecretRequirementModalResult) => {
            if (result.action !== 'selectSaved') return;
            try { await setSecretBindingsByProfileId({
                ...secretBindingsByProfileId,
                [profile.id]: {
                    ...(secretBindingsByProfileId[profile.id] ?? {}),
                    [requiredSecretName]: result.secretId,
                },
            }); } catch (error) {
                Modal.alert(t('common.error'), error instanceof Error ? error.message : t('common.error'));
            }
        };

        Modal.show({
            component: SecretRequirementModal,
            props: {
                profile,
                secretEnvVarName: requiredSecretName,
                secretEnvVarNames: requiredSecretNames,
                machineId: null,
                defaultSecretId: secretBindingsByProfileId[profile.id]?.[requiredSecretName] ?? null,
                defaultSecretIdByEnvVarName: secretBindingsByProfileId[profile.id] ?? null,
                allowManage: true,
                allowSessionOnly: false,
                onResolve: handleResolve,
            },
            onRequestClose: () => handleResolve({ action: 'cancel' } as SecretRequirementModalResult),
            closeOnBackdrop: true,
        });
    }, [secretBindingsByProfileId, setSecretBindingsByProfileId]);

    /** Choose the saved secret a profile uses by default; with several required, ask which one first. */
    const chooseDefaultSecret = React.useCallback((profile: AIBackendProfile) => {
        const required = getRequiredSecretEnvVarNames(profile);
        if (required.length <= 1) {
            openSecretModal(profile, required[0]);
            return;
        }
        Modal.alert(
            t('secrets.defineDefaultForProfileTitle'),
            required.join('\n'),
            [
                { text: t('common.cancel'), style: 'cancel' },
                ...required.map((env) => ({
                    text: env,
                    onPress: () => openSecretModal(profile, env),
                })),
            ],
        );
    }, [openSecretModal]);

    const isSecretOverrideReady = React.useCallback((profile: AIBackendProfile) => {
        const satisfaction = getSecretSatisfaction({
            profile,
            secrets,
            defaultBindings: secretBindingsByProfileId[profile.id] ?? null,
            // This predicate only recognizes Account-managed saved secrets. Machine-env
            // readiness remains the exact target-scoped preflight rendered by the badge.
            machineEnvReadyByName: null,
        });
        return satisfaction.isSatisfied && satisfaction.items.some((i) => i.required && i.satisfiedBy !== 'machineEnv');
    }, [secretBindingsByProfileId, secrets]);

    return {
        isInitialLoading,
        isReadFailed,
        retryRead,
        launchProfiles,
        profiles,
        deleteEligibleProfileIds,
        favoriteProfileIds,
        setFavoriteProfileIds,
        profileEnabledById,
        providerSettings,
        secretBindingsByProfileId,
        administrationTargetSelection,
        executionTarget,
        resolveProfile,
        isEnabled,
        setEnabled,
        isFavorite,
        toggleFavorite,
        migrationStatusOf,
        describeStatus,
        requestDelete,
        chooseDefaultSecret,
        isSecretOverrideReady,
    };
}
