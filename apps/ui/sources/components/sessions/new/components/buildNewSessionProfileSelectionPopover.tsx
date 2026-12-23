import * as React from 'react';
import { DEFAULT_SESSION_PRESET_ID } from '@happier-dev/protocol/profiles/visibilityV1';

import { buildNewSessionProfilesListProps } from '@/components/sessions/new/components/buildNewSessionProfilesListProps';
import { AgentInput } from '@/components/sessions/agentInput';
import { NewSessionStartAsContent } from '@/components/sessions/new/startAs/NewSessionStartAsContent';
import { START_AS_ICONS } from '@/components/sessions/new/startAs/startAsPickerTypes';
import { t } from '@/text';
import { resolvePluginUiIconName } from '@/components/plugins/surfaces/iconToken/resolvePluginUiIconToken';
import type { AIBackendProfile } from '@/sync/domains/profiles/profileCompatibility';

import type { NewSessionWizardProfilesProps } from './NewSessionWizard';

type Params = Readonly<{
    useProfiles: boolean;
    profilesProps: NewSessionWizardProfilesProps;
    serverId?: string | null;
    machineName?: string | null;
    popoverBoundaryRef: React.RefObject<any> | null;
}>;

type Result = Readonly<{
    sharedProfilesListProps: ReturnType<typeof buildNewSessionProfilesListProps>;
    profilePopover: React.ComponentProps<typeof AgentInput>['profilePopover'];
}>;

export function buildNewSessionProfileSelectionPopover(params: Params): Result {
    const handleProfileSecretBadgePress = (profile: AIBackendProfile) => {
        const satisfaction = params.profilesProps.getSecretSatisfactionForProfile(profile);
        const isMissingForSelectedProfile =
            profile.id === params.profilesProps.selectedProfileId && !satisfaction.isSatisfied;
        params.profilesProps.openSecretRequirementModal(profile, { revertOnCancel: isMissingForSelectedProfile });
    };

    const sharedProfilesListProps = buildNewSessionProfilesListProps({
        profiles: params.profilesProps.profiles,
        favoriteProfileIds: params.profilesProps.favoriteProfileIds,
        setFavoriteProfileIds: params.profilesProps.setFavoriteProfileIds,
        selectedProfileId: params.profilesProps.selectedProfileId,
        selectedMachineId: params.profilesProps.selectedMachineId,
        onPressDefaultEnvironment: params.profilesProps.onPressDefaultEnvironment,
        onPressProfile: params.profilesProps.onPressProfile,
        getProfileDisabled: params.profilesProps.getProfileDisabled,
        getProfileSubtitleExtra: params.profilesProps.getProfileSubtitleExtra,
        handleAddProfile: params.profilesProps.handleAddProfile,
        openProfileEdit: params.profilesProps.openProfileEdit,
        handleDuplicateProfile: params.profilesProps.handleDuplicateProfile,
        handleDeleteProfile: params.profilesProps.handleDeleteProfile,
        onViewEnvironmentVariables: () => {},
        onSecretBadgePress: handleProfileSecretBadgePress,
        profilesGroupTitles: params.profilesProps.profilesGroupTitles,
        getSecretOverrideReady: params.profilesProps.getSecretOverrideReady,
        getSecretMachineEnvOverride: params.profilesProps.getSecretMachineEnvOverride,
        popoverBoundaryRef: params.popoverBoundaryRef,
    });

    const roleSelection = params.profilesProps.roleSelection;
    const crewSelection = params.profilesProps.crewSelection;
    const profilePopover: React.ComponentProps<typeof AgentInput>['profilePopover'] = params.useProfiles || roleSelection
        ? {
            scrollEnabled: false,
            ...(crewSelection?.value ? { selectionIcon: crewSelection.selectedCrew?.icon
                ? resolvePluginUiIconName(crewSelection.selectedCrew.icon) : 'users' as const }
                // The chip itself says the Project's default can't start, before Send refuses it.
                : crewSelection?.project?.unlistedPreset?.unavailable
                    && params.profilesProps.selectedProfileId === crewSelection.project.presetId
                    ? { selectionIcon: 'warning-circle' as const, selectionUnavailable: true,
                        selectionAccessibilityLabel: `${t('newSession.wizardSection.startAs')}: ${t('newSession.wizardSection.profile')}, ${crewSelection.project.unlistedPreset.label}` }
                    : { selectionIcon: roleSelection?.value ? START_AS_ICONS.role
                        : !params.profilesProps.selectedProfileId || params.profilesProps.selectedProfileId === DEFAULT_SESSION_PRESET_ID
                            ? START_AS_ICONS.defaultPreset : START_AS_ICONS.preset }),
            ...(roleSelection ? { header: { title: t('newSession.wizardSection.startAs'), placement: 'label' as const } } : {}),
            onRequestOpen: params.profilesProps.openStartAs,
            onRequestClose: params.profilesProps.closeStartAs,
            maxHeightCap: 560,
            maxWidthCap: 780,
            renderContent: ({ maxHeight, presentation, requestClose }) => (
                <NewSessionStartAsContent
                    maxHeight={maxHeight}
                    presentation={presentation}
                    requestClose={requestClose}
                    profilesListProps={sharedProfilesListProps}
                    crewSelection={crewSelection}
                    roleSelection={roleSelection}
                    useOwnAccount={params.profilesProps.useOwnAccountForThisStart}
                    serverId={params.serverId}
                    machineName={params.machineName}
                />
            ),
        }
        : undefined;

    return {
        sharedProfilesListProps,
        profilePopover,
    };
}
