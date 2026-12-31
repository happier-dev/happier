import { usePublishPageCreateAction } from '@/components/navigation/mobile/chrome/pageCreateAction';
import * as React from 'react';
import { usePathname, useRouter } from '@/components/appShell/workspace/destinationRoute';
import { useUnistyles } from 'react-native-unistyles';

import { isLaunchProfileV2 } from '@happier-dev/protocol/profiles/read';
import { DEFAULT_SESSION_PRESET_ID, readBuiltInSessionPreset } from '@happier-dev/protocol/profiles/visibilityV1';
import { ArtifactCopyRowMenu } from '@/components/artifacts/owner/ArtifactCopyRowMenu';
import { useAccountSettingsScope } from '@/sync/store/settingsWriters';
import type { PopoverAnchor } from '@/components/ui/popover/_types';
import { getProfileDisplayName } from '@/components/profiles/profileDisplay';
import { usePresetOwnerGroups } from '@/components/profiles/usePresetOwnerGroups';
import { useProfilesListModel } from '@/components/profiles/useProfilesListModel';
import { PresetMark } from '@/components/profiles/PresetMark';
import { IconButton } from '@/components/ui/buttons/IconButton';
import { Icon } from '@/components/ui/icons/Icon';
import { EmptyState } from '@/components/ui/empty/EmptyState';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { Item } from '@/components/ui/lists/Item';
import type { AIBackendProfile } from '@/sync/domains/profiles/profileCompatibility';
import { t } from '@/text';
import { runGuardedNavigation } from '@/utils/navigation/runGuardedNavigation';
import { fireAndForget } from '@/utils/system/fireAndForget';

import {
    DEFAULT_ENVIRONMENT_ROUTE,
    newProfileRoute,
    profileRoute,
    recordProfileCollectionVisit,
    resolveProfileCollectionSelection,
} from './profileCollectionRoutes';
import { useProfilesCollection } from './useProfilesCollection';
import { showSessionPresetCopyTo } from './copySessionPreset';
import { LaunchProfileSaveNotice } from './LaunchProfileSaveNotice';
import type { LaunchProfileSaveRefusal } from '@/components/profiles/edit/useSaveLaunchProfile';
import { View } from 'react-native';
import { profileRailContext, profileRailStatus } from './profileColumnAdapter';
import { CollectionStatusGlyph } from '@/components/ui/lists/collection/CollectionStatusGlyph';
import { CollectionDraftRow, CollectionList, CollectionListGroupLabel, collectionListStyles } from '@/components/ui/lists/collection/CollectionList';
import { HappierCollectionListMark, joinHappierFacts } from '@happier-dev/plugin-ui/presentation';
import { useCollectionDraftTitle } from '@/components/ui/lists/collection/CollectionDraftTitle';
import { CollectionRowSelectionScope } from '@/components/ui/lists/collection/CollectionRowSelectionScope';
import { useCollectionRowSelection } from '@/components/ui/lists/collection/useCollectionRowSelection';
import { ListSelectionMark } from '@/components/ui/selection/SelectionCheckGlyph';
import type { ListMultiSelectionStore } from '@happier-dev/plugin-ui/components';
import { ProfileBulkSelection, ProfileSelectionToggle, useProfileBulkSelection } from './ProfileBulkSelection';
import { SelectionActionBarReserve } from '@/components/ui/selection/SelectionActionBar';

/** The collection offers a search field only once it no longer fits at a glance. */
const SEARCH_THRESHOLD = 8;

export function openProfileCollectionHref(router: ReturnType<typeof useRouter>, href: string, replace: boolean, tag: string) {
    if (replace) {
        const result = runGuardedNavigation(() => router.replace(href as never));
        if (result !== true) fireAndForget(result, { tag });
    } else {
        router.push(href as never);
    }
}

function matchesQuery(profile: AIBackendProfile, query: string): boolean {
    const needle = query.trim().toLowerCase();
    return !needle || getProfileDisplayName(profile).toLowerCase().includes(needle);
}

/**
 * The rail beside a profile's detail: favorites, your profiles, the ones shared with you and the built-in ones, with the draft
 * of a new profile on top while it is open. Selection comes from the route; switching profiles
 * replaces the shown detail (its unsaved-changes guard runs first).
 */
export const ProfileCollectionRail = React.memo(function ProfileCollectionRail() {
    const router = useRouter();
    const pathname = usePathname().replace(/\/+$/, '');
    const selection = resolveProfileCollectionSelection(pathname);
    const addProfile = () => openProfileCollectionHref(router, newProfileRoute(), selection.kind !== 'none', 'ProfileCollectionRail.add');
    usePublishPageCreateAction({ label: t('profiles.addProfile'), testID: 'settings.profiles.rail.add', onPress: addProfile });
    const collection = useProfilesCollection();
    const scope = useAccountSettingsScope();
    const model = useProfilesListModel({
        customProfiles: collection.profiles,
        favoriteProfileIds: collection.favoriteProfileIds,
        profileEnabledById: collection.profileEnabledById,
        includeDisabledProfiles: true,
        machineId: collection.executionTarget?.machine.id ?? null,
        serverId: collection.executionTarget?.serverId ?? scope?.serverId ?? null,
    });
    const owner = usePresetOwnerGroups(model.groups, true);
    const [query, setQuery] = React.useState('');
    const selectionStore = useProfileBulkSelection();

    const selectedProfileId = selection.kind === 'profile' ? selection.profileId : null;
    const detailCanRetryCatalog = selectedProfileId !== null && !readBuiltInSessionPreset(selectedProfileId);
    React.useEffect(() => {
        if (selectedProfileId) recordProfileCollectionVisit(selectedProfileId);
    }, [selectedProfileId]);

    const total = model.groups.favoriteProfiles.length + model.groups.customProfiles.length + model.groups.sharedProfiles.length + model.groups.builtInProfiles.length;
    const searchable = total > SEARCH_THRESHOLD;
    // The no-profile choice sits where the pickers show it: among favorites, or with the built-in ones.
    const defaultEnvironmentFavorite = model.groups.favoriteIds.has('');
    const defaultEnvironmentMatches = !searchable || !query.trim()
        || t('profiles.noProfile').toLowerCase().includes(query.trim().toLowerCase());
    const sections = React.useMemo(() => [
        ...(!owner.owner ? [{
            id: 'favorites', title: t('profiles.groups.favorites'), profiles: model.groups.favoriteProfiles, defaultEnvironment: defaultEnvironmentFavorite,
        }] : []),
        ...(!owner.owner ? [{
            id: 'builtIn', title: t('profiles.builtIn'), profiles: model.groups.builtInProfiles, defaultEnvironment: !defaultEnvironmentFavorite,
        }] : []),
        ...owner.visibleGroups.map(group => ({ id: group.key, title: group.title, profiles: group.items, defaultEnvironment: false })),
    ].map((section) => ({
        ...section,
        profiles: searchable ? section.profiles.filter((profile) => matchesQuery(profile, query)) : section.profiles,
        defaultEnvironment: section.defaultEnvironment && defaultEnvironmentMatches,
    })).filter(section => section.profiles.length > 0 || section.defaultEnvironment),
    [defaultEnvironmentFavorite, defaultEnvironmentMatches, model.groups, owner.owner, owner.visibleGroups, query, searchable]);
    const visibleProfiles = React.useMemo(() => sections.flatMap(section => section.profiles), [sections]);
    React.useEffect(() => {
        selectionStore.updateScope({ scopeKey: selectionStore.getSnapshot().scopeKey,
            visibleOrderedKeys: visibleProfiles.map(profile => profile.id),
            eligibleKeys: collection.deleteEligibleProfileIds });
    }, [collection.deleteEligibleProfileIds, selectionStore, visibleProfiles]);

    return (
        <CollectionRowSelectionScope store={selectionStore}>
        <CollectionList
            testID="settings.profiles.rail"
            title={t('profiles.title')}
            // The machine environment and an open draft are collection choices too.
            // Unknown is not zero: a failed first read leaves the count open.
            count={collection.isInitialLoading || collection.isReadFailed ? undefined : total + 1 + (selection.kind === 'draft' ? 1 : 0)}
            headerAction={(
                <>
                {owner.picker}
                <ProfileSelectionToggle store={selectionStore} />
                <IconButton
                    testID="settings.profiles.rail.add"
                    shortcutCommandId="session.new"
                    iconName="plus"
                    accessibilityLabel={t('profiles.addProfile')}
                    tooltip={t('profiles.addProfile')}
                    variant="plain"
                    onPress={addProfile}
                />
                </>
            )}
            footer={<ProfileBulkSelection store={selectionStore} collection={collection} />}
            search={searchable ? {
                value: query,
                onChangeText: setQuery,
                placeholder: t('profilesPage.searchPlaceholder'),
                testID: 'settings.profiles.rail.search',
            } : null}
        >
            {selection.kind === 'draft' ? <ProfileDraftRow /> : null}
            {/* Editable Preset detail offers its own Retry. Built-in detail opens independently of the catalog. */}
            {collection.isReadFailed ? (
                <SurfaceStateCard
                    testID="settings.profiles.rail.readFailed"
                    size="line"
                    kind="unavailable"
                    title={t('profilesPage.listReadFailedTitle')}
                    action={!detailCanRetryCatalog && collection.retryRead ? {
                        label: t('common.retry'),
                        onPress: collection.retryRead,
                        testID: 'settings.profiles.rail.readFailed.retry',
                    } : undefined}
                />
            ) : null}
            {/* Loading and empty are the rail's one quiet line, so the list never shifts when the answer arrives. */}
            {collection.isInitialLoading || sections.length === 0 ? (
                <EmptyState
                    testID={collection.isInitialLoading ? 'settings.profiles.rail.loading' : 'settings.profiles.rail.empty'}
                    layout="line"
                    lineLoading={collection.isInitialLoading}
                    title={collection.isInitialLoading ? t('common.loading')
                        : searchable && query.trim() ? t('common.noMatches') : t('profilesPage.emptyTitle')}
                />
            ) : sections.map((section, index) => (
                <React.Fragment key={section.id}>
                    <CollectionListGroupLabel
                        title={section.title}
                        count={section.profiles.length + (section.defaultEnvironment ? 1 : 0)}
                        first={index === 0 && selection.kind !== 'draft'}
                    />
                    {section.defaultEnvironment ? (
                        <DefaultEnvironmentRow
                            selected={selection.kind === 'defaultEnvironment'}
                            onPress={() => openProfileCollectionHref(
                                router,
                                DEFAULT_ENVIRONMENT_ROUTE,
                                selection.kind !== 'none',
                                'ProfileCollectionRail.defaultEnvironment',
                            )}
                        />
                    ) : null}
                    {section.profiles.map((profile) => {
                        const enabled = collection.isEnabled(profile);
                        const saved = !profile.isBuiltIn && collection.resolveProfile(profile.id);
                        const copy = scope && saved && isLaunchProfileV2(saved)
                            ? (anchor: PopoverAnchor | undefined, onRefusal: (refusal: LaunchProfileSaveRefusal) => void) =>
                                showSessionPresetCopyTo({
                                    profile: saved, scope, anchor, onRefusal,
                                    onCopied: id => openProfileCollectionHref(router, profileRoute(id), false, 'ProfileCollectionRail.copied'),
                                }) : undefined;
                        const state = profileRailStatus({ enabled, migration: collection.migrationStatusOf(profile.id) });
                        const context = profileRailContext(model.describeProfile(profile), model.strings.anyAgentLabel);
                        return (
                            <ProfileRailRow
                                store={collection.deleteEligibleProfileIds.has(profile.id) ? selectionStore : undefined}
                                profile={profile}
                                onCopy={copy}
                                rowRole="catalogRow"
                                key={`${section.id}:${profile.id}`}
                                testID={`settings.profiles.row.${profile.id}`}
                                title={getProfileDisplayName(profile)}
                                // The Preset a new Session starts with when nothing else is chosen.
                                titleQualifier={profile.id === DEFAULT_SESSION_PRESET_ID ? t('newSession.startAs.default') : undefined}
                                dimmed={!enabled}
                                subtitle={joinHappierFacts(owner.describeOwner(profile, section.id), context) || undefined}
                                rightElement={state ? <CollectionStatusGlyph status={state.status} label={state.label} /> : undefined}
                                icon={(
                                    <HappierCollectionListMark rowRole="catalogRow" dimmed={!enabled}>
                                        <PresetMark presetId={profile.id} size={20} />
                                    </HappierCollectionListMark>
                                )}
                                selected={selectedProfileId === profile.id}
                                density="compact"
                                showChevron={false}
                                pressableStyle={collectionListStyles.row}
                                onPress={() => openProfileCollectionHref(
                                    router,
                                    profileRoute(profile.id),
                                    selection.kind !== 'none',
                                    'ProfileCollectionRail.open',
                                )}
                            />
                        );
                    })}
                </React.Fragment>
            ))}
            <SelectionActionBarReserve store={selectionStore} />
        </CollectionList>
        </CollectionRowSelectionScope>
    );
});

function ProfileRailRow({ store, profile, onCopy, ...props }: React.ComponentProps<typeof Item> & Readonly<{
    store?: ListMultiSelectionStore;
    profile: AIBackendProfile;
    onCopy?: (anchor: PopoverAnchor | undefined, onRefusal: (refusal: LaunchProfileSaveRefusal) => void) => void;
}>) {
    const selection = useCollectionRowSelection(store, profile.id);
    const [refusal, setRefusal] = React.useState<LaunchProfileSaveRefusal>();
    const copy = selection.isSelectionMode ? undefined : onCopy;
    return <><Item {...props}
        {...(copy ? {
            rightElementOutsidePressable: true,
            rightElement: <View style={{ flexDirection: 'row', alignItems: 'center' }}>
                {props.rightElement}
                <ArtifactCopyRowMenu testID={`${props.testID}.menu`} onCopy={anchor => {
                    setRefusal(undefined);
                    copy(anchor, setRefusal);
                }} />
            </View>,
        } : {})}
        selected={selection.isSelectionMode ? selection.isSelected : props.selected}
        {...(selection.isSelectionMode ? { leftElement: <ListSelectionMark selected={selection.isSelected} /> } : {})}
        onPress={event => { if (!selection.selectOnPress(event)) props.onPress?.(event); }}
        {...(store ? { onLongPress: selection.onLongPress, pressableRef: selection.pressableRef,
            onFocus: selection.onFocus, onKeyDown: selection.onKeyDown,
            accessibilityRole: selection.isSelectionMode ? 'checkbox' as const : 'button' as const,
            accessibilityChecked: selection.isSelectionMode ? selection.isSelected : undefined } : {})} />
        {refusal && <LaunchProfileSaveNotice testID={`${props.testID}.copyFailure`} refusal={refusal} />}
    </>;
}

/** The profile being added, at the top of the rail while its editor is open. */
const ProfileDraftRow = React.memo(function ProfileDraftRow() {
    const titles = useCollectionDraftTitle();
    return (
        <CollectionDraftRow
            rowRole="item"
            testID="settings.profiles.rail.draft"
            titles={titles}
            placeholder={t('profilesPage.newProfileTitle')}
            subtitle={t('crews.notSavedYet')}
            mark={(
                <HappierCollectionListMark>
                    <PresetMark size={20} />
                </HappierCollectionListMark>
            )}
        />
    );
});

/** The no-profile choice: new sessions use the machine's environment. */
const DefaultEnvironmentRow = React.memo(function DefaultEnvironmentRow(props: Readonly<{
    selected: boolean;
    onPress: () => void;
}>) {
    const { theme } = useUnistyles();
    return (
        <Item
            rowRole="catalogRow"
            testID="settings.profiles.row.defaultEnvironment"
            title={t('profiles.noProfile')}
            subtitle={t('profiles.noProfileDescription')}
            icon={(
                <HappierCollectionListMark rowRole="catalogRow">
                    <Icon name="house" size={20} color={theme.colors.text.secondary} />
                </HappierCollectionListMark>
            )}
            selected={props.selected}
            density="compact"
            showChevron={false}
            pressableStyle={collectionListStyles.row}
            onPress={props.onPress}
        />
    );
});
