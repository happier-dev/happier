import * as React from 'react';
import { View } from 'react-native';
import { isLaunchProfileV2 } from '@happier-dev/protocol/profiles/read';
import { ArtifactCopyRowMenu } from '@/components/artifacts/owner/ArtifactCopyRowMenu';
import type { LaunchProfileSaveRefusal } from '@/components/profiles/edit/useSaveLaunchProfile';
import { useAccountSettingsScope } from '@/sync/store/settingsWriters';
import { LaunchProfileSaveNotice } from './LaunchProfileSaveNotice';
import { showSessionPresetCopyTo } from './copySessionPreset';
import { useListMultiSelectionStoreSnapshot } from '@happier-dev/plugin-ui/components';
import { Redirect, useRouter } from '@/components/appShell/workspace/destinationRoute';

import { ProfilesList } from '@/components/profiles/ProfilesList';
import { useProfilesListModel } from '@/components/profiles/useProfilesListModel';
import { SettingsPageHeader } from '@/components/settings/shell/SettingsPageHeader';
import { MachineAdministrationTargetSelector } from '@/components/settings/machines/MachineAdministrationTargetSelector';
import { ItemList } from '@/components/ui/lists/ItemList';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { CollectionLandingState } from '@/components/ui/lists/collection/CollectionLandingState';
import { t } from '@/text';

import { openProfileCollectionHref } from './ProfileCollectionList';
import { DEFAULT_ENVIRONMENT_ROUTE, newProfileRoute, profileRoute, readLastVisitedProfileId } from './profileCollectionRoutes';
import { useProfilesCollection, type ProfilesCollection } from './useProfilesCollection';
import { profileRailStatus } from './profileColumnAdapter';
import { resolveHappierCollectionInitialKey, useHappierCollectionIndexView } from '@happier-dev/plugin-ui/presentation';
import { CollectionRowSelectionScope } from '@/components/ui/lists/collection/CollectionRowSelectionScope';
import { ProfileBulkSelection, profileSelectionToggle, useProfileBulkSelection } from './ProfileBulkSelection';
import { SELECTION_ACTION_BAR_RESERVE_PX } from '@/components/ui/selection/SelectionActionBar';

/**
 * `/settings/profiles`. Beside the rail a profile is always selected, so the index lands on one. Where no rail shows, the index is the
 * profile list and each profile pushes its detail.
 */
export const ProfileSettingsIndex = React.memo(function ProfileSettingsIndex() {
    const view = useHappierCollectionIndexView();
    const collection = useProfilesCollection();
    if (view === 'pending') return null;
    if (collection.isInitialLoading && view === 'land') return (
        <CollectionLandingState testID="settings.profiles.collection.loading" kind="loading" title={t('common.loading')} />
    );
    if (collection.isInitialLoading) return (
        <ItemList style={{ paddingTop: 0 }}>
            <SettingsPageHeader description={t('settingsProfilesPage.pageDescription')} />
            <SurfaceStateCard testID="settings.profiles.collection.loading" kind="loading" title={t('common.loading')} />
        </ItemList>
    );
    // Saved profiles that never loaded are unknown, not an empty "Your profiles" section; the rail names
    // the same failure beside a landed profile.
    if (collection.isReadFailed && view !== 'land') return (
        <ItemList style={{ paddingTop: 0 }}>
            <SettingsPageHeader description={t('settingsProfilesPage.pageDescription')} />
            <SurfaceStateCard
                testID="settings.profiles.collection.readFailed"
                kind="unavailable"
                title={t('profilesPage.listReadFailedTitle')}
                reason={t('profilesPage.readFailedDescription')}
                action={collection.retryRead ? { label: t('common.retry'), onPress: collection.retryRead } : undefined}
            />
        </ItemList>
    );
    if (view === 'land') return <ProfileCollectionLanding collection={collection} />;
    return <ProfileCollectionPage collection={collection} />;
});

const ProfileCollectionLanding = React.memo(function ProfileCollectionLanding(props: Readonly<{ collection: ProfilesCollection }>) {
    const { collection } = props;
    const model = useProfilesListModel({
        customProfiles: collection.profiles,
        favoriteProfileIds: collection.favoriteProfileIds,
        profileEnabledById: collection.profileEnabledById,
        includeDisabledProfiles: true,
        machineId: collection.executionTarget?.machine.id ?? null,
        serverId: collection.executionTarget?.serverId ?? null,
    });
    const landingId = resolveHappierCollectionInitialKey({
        keys: [
            ...model.groups.favoriteProfiles,
            ...model.groups.customProfiles,
            ...model.groups.sharedProfiles,
            ...model.groups.builtInProfiles,
        ].map((profile) => profile.id),
        lastVisited: readLastVisitedProfileId(),
    });
    // With no profile to show, the no-profile choice (always present) is the selection.
    return <Redirect href={(landingId ? profileRoute(landingId) : DEFAULT_ENVIRONMENT_ROUTE) as never} />;
});

const ProfileCollectionPage = React.memo(function ProfileCollectionPage(props: Readonly<{ collection: ProfilesCollection }>) {
    const router = useRouter();
    const selectionStore = useProfileBulkSelection();
    const selection = useListMultiSelectionStoreSnapshot(selectionStore);
    const { collection } = props;
    const scope = useAccountSettingsScope();
    const [copyRefusal, setCopyRefusal] = React.useState<LaunchProfileSaveRefusal>();
    const open = (href: string, tag: string) => openProfileCollectionHref(router, href, false, tag);
    return (
        <CollectionRowSelectionScope store={selectionStore}>
        <View style={{ flex: 1, minHeight: 0 }}>
        <ProfilesList
            selection={{ multiple: { store: selectionStore, eligibleKeys: collection.deleteEligibleProfileIds } }}
            footer={selection.count > 0 ? <View style={{ height: SELECTION_ACTION_BAR_RESERVE_PX }} /> : null}
            presentation="page"
            groupByOwner
            groupDescriptions={{
                favorites: t('settingsProfilesPage.favoritesDescription'),
                custom: t('settingsProfilesPage.customDescription'),
                builtIn: t('settingsProfilesPage.builtInDescription'),
            }}
            customProfiles={collection.profiles}
            favoriteProfileIds={collection.favoriteProfileIds}
            onFavoriteProfileIdsChange={collection.setFavoriteProfileIds}
            profileEnabledById={collection.profileEnabledById}
            includeDisabledProfiles
            selectedProfileId={null}
            onPressProfile={(profile) => open(profileRoute(profile.id), 'ProfileCollectionPage.open')}
            machineId={collection.executionTarget?.machine.id ?? null}
            serverId={collection.executionTarget?.serverId ?? scope?.serverId ?? null}
            header={(<>
                <SettingsPageHeader
                    description={t('settingsProfilesPage.pageDescription')}
                    actions={(
                        <>
                        <MachineAdministrationTargetSelector
                            presentation="chip"
                            selection={collection.administrationTargetSelection}
                            testIDPrefix="settings.profiles.administration.target"
                        />
                        {profileSelectionToggle(selectionStore, selection)}
                        </>
                    )}
                />
                {copyRefusal ? <LaunchProfileSaveNotice testID="settings.profiles.copyFailure" refusal={copyRefusal} /> : null}
            </>)}
            renderPageRowMenu={profile => {
                const saved = !profile.isBuiltIn && collection.resolveProfile(profile.id);
                if (!scope || !saved || !isLaunchProfileV2(saved)) return null;
                return <ArtifactCopyRowMenu testID={`profiles-list-row:${profile.id}.menu`}
                    onCopy={anchor => {
                        setCopyRefusal(undefined);
                        showSessionPresetCopyTo({ profile: saved, scope, anchor, onRefusal: setCopyRefusal,
                            onCopied: id => open(profileRoute(id), 'ProfileCollectionPage.copied') });
                    }} />;
            }}
            includeDefaultEnvironmentRow
            onPressDefaultEnvironment={() => open(DEFAULT_ENVIRONMENT_ROUTE, 'ProfileCollectionPage.defaultEnvironment')}
            includeAddProfileRow
            onAddProfilePress={() => open(newProfileRoute(), 'ProfileCollectionPage.add')}
            onEditProfile={(profile) => open(profileRoute(profile.id), 'ProfileCollectionPage.edit')}
            onDuplicateProfile={(profile) => open(newProfileRoute(profile.id), 'ProfileCollectionPage.duplicate')}
            onDeleteProfile={(profile) => { void collection.requestDelete(profile); }}
            getProfileStatus={(profile) => profileRailStatus({
                enabled: collection.isEnabled(profile),
                migration: collection.migrationStatusOf(profile.id),
            })}
            onSecretBadgePress={collection.chooseDefaultSecret}
            getSecretOverrideReady={collection.isSecretOverrideReady}
        />
        <ProfileBulkSelection store={selectionStore} collection={collection} />
        </View>
        </CollectionRowSelectionScope>
    );
});
