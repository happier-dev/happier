import * as React from 'react';
import { DEFAULT_SESSION_PRESET_ID } from '@happier-dev/protocol/profiles/visibilityV1';

import { buildNewSessionProfilesListProps } from '@/components/sessions/new/components/buildNewSessionProfilesListProps';
import { AgentInput } from '@/components/sessions/agentInput';
import { NewSessionStartAsContent } from '@/components/sessions/new/startAs/NewSessionStartAsContent';
import { presetIconName } from '@/components/profiles/PresetMark';
import { START_AS_ICONS } from '@/components/sessions/new/startAs/startAsPickerTypes';
import { t } from '@/text';
import type { AIBackendProfile } from '@/sync/domains/profiles/profileCompatibility';

import type { NewSessionWizardProfilesProps } from './NewSessionWizard';

type Params = Readonly<{
    profilesProps: NewSessionWizardProfilesProps;
    serverId?: string | null;
    machineName?: string | null;
    popoverBoundaryRef: React.RefObject<any> | null;
}>;

type Result = Readonly<{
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
    const profilePopover: React.ComponentProps<typeof AgentInput>['profilePopover'] = {
        scrollEnabled: false,
        ...(crewSelection?.value ? { selectionIcon: crewSelection.selectedCrewMark ?? 'users' as const, selectionAgentRole: t('crews.lead') }
            // The chip itself says the Project's default can't start, before Send refuses it.
            : crewSelection?.project?.unlistedPreset?.unavailable
                && params.profilesProps.selectedProfileId === crewSelection.project.presetId
                ? { selectionIcon: 'warning-circle' as const, selectionUnavailable: true,
                    selectionAccessibilityLabel: `${t('newSession.wizardSection.startAs')}: ${t('newSession.wizardSection.profile')}, ${crewSelection.project.unlistedPreset.label}` }
                : { selectionIcon: roleSelection?.value ? START_AS_ICONS.role
                    : presetIconName(params.profilesProps.selectedProfileId || DEFAULT_SESSION_PRESET_ID) }),
        ...(roleSelection ? { header: { title: t('newSession.wizardSection.startAs'), placement: 'label' as const } } : {}),
        onRequestOpen: params.profilesProps.openStartAs,
        onRequestClose: params.profilesProps.closeStartAs,
        // Who is in a Crew is a pushed step of the list, which a phone needs a sheet for.
        phonePresentation: 'sheet',
        phoneSheetHeightFraction: 0.86,
        maxHeightCap: 560,
        maxWidthCap: 780,
        renderContent: ({ maxHeight, presentation, requestClose, inline }) => (
            <NewSessionStartAsContent
                maxHeight={maxHeight}
                presentation={presentation}
                requestClose={requestClose}
                inline={inline}
                profilesListProps={sharedProfilesListProps}
                crewSelection={crewSelection}
                roleSelection={roleSelection}
                onUseRequest={params.profilesProps.onUseRequest}
                issueReviewers={params.profilesProps.issueReviewers}
                useOwnAccount={params.profilesProps.useOwnAccountForThisStart}
                serverId={params.serverId}
                machineName={params.machineName}
                folder={params.profilesProps.startAsFolder}
                permissionLabel={params.profilesProps.startAsPermissionLabel}
                readStartSetup={params.profilesProps.readStartSetup}
            />
        ),
    };

    return { profilePopover };
}
