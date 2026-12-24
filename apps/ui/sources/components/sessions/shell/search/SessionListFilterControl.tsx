import * as React from 'react';
import { Pressable, View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { Text } from '@/components/ui/text/Text';
import type { SessionListScopeV1 } from '@happier-dev/protocol/sessions/listing/query';
import { getDefaultCollectionSpaceIdV1 } from '@happier-dev/protocol/collections/spaces/collectionSpacesV1';
import type { EntityListFilterResultV1 } from '@happier-dev/protocol/collections/filter/entityListFilterV1';

import { t, usePreferredLanguage } from '@/text';
import { accountSettingsScopeKeySuffix } from '@/sync/domains/settings/scope/accountSettingsScope';
import type { SelectionListFilter } from '@/components/ui/selectionList';

import { qualifySessionListFilterOptionLabel } from './sessionListFilterTagOptions';
import type { SessionListFilterEditorProps } from './SessionListFilterEditor';
import type { SessionListViewFilterController } from './useSessionListViewFilterController';
import { registerSessionListScopeActionOwner } from '@/sync/ops/actions/scopeActionFamily';
import type { SessionListSpaceChrome } from './useSessionListSpaceChrome';
import { CollectionSpaceTitle } from '@/components/ui/lists/collection/CollectionSpaceTitle';
import { useSetCollectionSpacesEnabled } from '@/components/ui/lists/collection/useSetCollectionSpacesEnabled';
import { useSessionListSpaceKeyboardCommands } from '@/keyboard/sessionListSpaces';
import { useCollectionFilterSettingsCommand } from '@/components/settings/session/useCollectionFilterSettingsCommand';
import { collectionSpaceSettingRefs } from '@/components/settings/session/collectionSpaceSettings';
import { SettingAnchor } from '@/components/settings/shell/SettingRow';
import type { SessionListConditionCopy } from './sessionListConditionFields';
import { sessionListStyles } from '../sessionListStyles';
import { buildSessionListFacets } from './sessionListFacets';
import { readWorkKindLabel } from './sessionListFilterEditorModel';

const styles = StyleSheet.create((theme) => ({
    missingHomes: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: theme.space.s8,
        paddingHorizontal: theme.space.s8,
    },
    missingHomesReason: { color: theme.colors.text.secondary, flex: 1 },
    missingHomesEdit: { color: theme.colors.text.link },
}));

export function SessionListMissingHomesNotice(props: Readonly<{ onEdit: () => void }>) {
    return (
        <View style={styles.missingHomes} testID="session-list-space-missing-homes">
            <Text variant="meta" style={styles.missingHomesReason}>{t('sessionsList.spacesMissingHomes')}</Text>
            <Pressable accessibilityRole="button" onPress={props.onEdit} testID="session-list-space-missing-homes-edit">
                <Text variant="meta" style={styles.missingHomesEdit}>{t('sessionsList.spacesEdit')}</Text>
            </Pressable>
        </View>
    );
}

const DEFAULT_SESSION_SPACE_ID = getDefaultCollectionSpaceIdV1('sessionWork');

/** The collapsed control's name for a scope ("My work"). Shared with any surface that edits a Sessions filter. */
export function readSessionListScopeLabel(scope: SessionListScopeV1): string {
    switch (scope) {
        case 'my_work': return t('sessionsList.filtersMyWork');
        case 'assigned_to_me': return t('sessionsList.filtersAssignedToMe');
        case 'following': return t('sessionsList.filtersFollowing');
        case 'involving_me': return t('sessionsList.filtersInvolvingMe');
        case 'all_accessible': return t('sessionsList.filtersAllAccessible');
    }
}

/** Outside-Teams audience options, one per Home, for a global (not Team) view. */
export function buildSessionListFilterAudienceOptions(
    homeOptions: SessionListViewFilterController['homeOptions'],
    viewContext: SessionListViewFilterController['viewContext'],
): SessionListFilterEditorProps['audiences'] {
    if (viewContext.kind !== 'global') return [];
    const outsideTeamsLabel = t('sessionsList.filtersOutsideTeams');
    return homeOptions.map((home) => ({
        serverId: home.serverId,
        kind: 'outside_teams' as const,
        label: qualifySessionListFilterOptionLabel({ label: outsideTeamsLabel, serverId: home.serverId, homeOptions }),
    }));
}

/** The editor's copy: one set for every surface that edits a Sessions filter. */
export function buildSessionListFilterEditorLabels(): SessionListFilterEditorProps['labels'] {
    return {
        search: t('sessionsList.filtersSearch'),
        show: t('sessionsList.conditionKinds'),
        scope: t('sessionsList.filtersScope'),
        sessions: t('sessionsList.filtersShowSessions'),
        runs: t('sessionsList.filtersShowRuns'),
        startedBy: t('sessionsList.filtersStartedBy'),
        startedByYou: t('sessionsList.filtersStartedByYou'),
        startedByOtherAccount: t('sessionsList.library.starter.other_account'),
        startedByTriggers: t('sessionsList.filtersStartedByTriggers'),
        startedByAgents: t('sessionsList.filtersStartedByAgents'),
        runsNeedingYouAlwaysShow: t('sessionsList.filtersRunsNeedingYouAlwaysShow'),
        myWork: t('sessionsList.filtersMyWork'),
        assignedToMe: t('sessionsList.filtersAssignedToMe'),
        following: t('sessionsList.filtersFollowing'),
        involvingMe: t('sessionsList.filtersInvolvingMe'),
        allAccessible: t('sessionsList.filtersAllAccessible'),
        attention: t('sessionsList.filtersAttention'),
        anyAttention: t('sessionsList.filtersAttentionAny'),
        needsMyAttention: t('sessionsList.filtersAttentionNeedsMe'),
        needsMeOnly: t('workStatus.buckets.needs_you'),
        needsMeOnlyDescription: t('sessionsList.filtersNeedsMeOnlyDescription'),
        inactiveSessions: t('sessionsList.filtersInactive'),
        showInactive: t('sessionsList.filtersInactiveShow'),
        hideInactive: t('sessionsList.filtersInactiveHide'),
        homes: t('sessionsList.filtersHomes'),
        sharedWith: t('sessionsList.filtersSharedWith'),
        outsideTeams: t('sessionsList.filtersOutsideTeams'),
        tags: t('sessionsList.filtersTags'),
        status: t('sessionsList.filtersStatus'),
        statusWorking: t('workStatus.buckets.working'),
        statusNeedsYou: t('workStatus.buckets.needs_you'),
        statusFailed: t('sessionsList.filtersStatusFailed'),
        statusIdle: t('workStatus.buckets.idle'),
        statusOffline: t('workStatus.buckets.offline'),
        project: t('sessionsList.filtersProject'),
        projectIs: t('sessionsList.filtersProjectIs'),
        projectIsNot: t('sessionsList.filtersProjectIsNot'),
        source: t('sessionsList.filtersSource'),
        allSources: t('sessionsList.filtersSourceAll'),
        persistedSource: t('sessionsList.filtersSourceHappier'),
        directSource: t('sessionsList.filtersSourceDirect'),
        noOptions: t('sessionsList.filtersNoOptions'),
        onlyCoordinators: t('sessionsList.filtersOnlyCoordinators'),
        onlyCoordinatorsDescription: t('sessionsList.filtersOnlyCoordinatorsDescription'),
        done: t('sessionsList.filtersDone'),
        catalogLoading: t('common.loading'),
        catalogMore: t('common.more'),
        catalogRetry: t('common.retry'),
        catalogError: t('common.error'),
        catalogPartial: t('common.unavailable'),
        catalogEnd: t('session.access.allLoaded'),
        archived: t('sessionsList.filtersArchived'),
        moreTags: (count: number) => t('sessionsList.filtersMoreTags', { count }),
        conditions: buildSessionListConditionLabels(),
    };
}

/** The condition list's words, shared by every surface that edits a Sessions filter. */
export function buildSessionListConditionLabels(): SessionListConditionCopy {
    return {
        operators: {
            is: t('sessionsList.conditionOpIs'),
            is_not: t('sessionsList.conditionOpIsNot'),
            unavailable: t('sessionsList.conditionUnavailable'),
        },
        waitingOnYou: t('sessionsList.conditionWaitingOnYou'),
        onlyCoordinators: t('sessionsList.filtersOnlyCoordinators'),
        inactiveHidden: t('sessionsList.conditionInactiveHidden'),
        inactiveShown: t('sessionsList.conditionInactiveShown'),
        groups: {
            work: t('sessionsList.conditionGroupWork'),
            people: t('sessionsList.conditionGroupPeople'),
            kind: t('sessionsList.conditionGroupKind'),
        },
        fields: {
            scope: t('sessionsList.conditionWhose'),
            projects: t('sessionsList.filtersProject'),
            statuses: t('sessionsList.filtersStatus'),
            // The attention facet's one word, also the title menu's (`sessionListFacets`) and the collapsed control's.
            attention: t('workStatus.buckets.needs_you'),
            tagIds: t('sessionsList.filtersTags'),
            startedBy: t('sessionsList.filtersStartedBy'),
            audiences: t('sessionsList.filtersSharedWith'),
            homeServerIds: t('sessionsList.conditionHome'),
            show: t('sessionsList.conditionKinds'),
            coordinator: t('sessionsList.conditionCoordinators'),
            includeInactive: t('sessionsList.conditionHideInactive'),
            source: t('sessionsList.filtersSource'),
            underSessionId: t('sessionsList.conditionUnder'),
            bot: t('sessionsList.conditionBot'),
            machines: t('sessionsList.conditionMachine'),
            agents: t('sessionsList.conditionAgent'),
            owners: t('sessionsList.conditionOwner'),
            sections: t('sessionsList.conditionSection'),
            branches: t('sessionsList.conditionBranch'),
            updated: t('sessionsList.conditionUpdated'),
        },
    };
}

/** Quiet summary of the two work-kind facets, shared by the Sessions and Runs headers. */
/** The list shows what it shows by default: nothing here narrows it, so there is nothing to reset. */
export function isSessionListWorkFilterDefault(
    controller: Pick<SessionListViewFilterController, 'filters' | 'defaultFilters' | 'fixedShow'>,
): boolean {
    const { filters, defaultFilters } = controller;
    const defaultKinds = controller.fixedShow ? [controller.fixedShow] : defaultFilters.show;
    return filters.show.length === defaultKinds.length
        && filters.show.every((kind) => defaultKinds.includes(kind))
        && filters.startedBy.length === defaultFilters.startedBy.length
        && filters.startedBy.every((starter) => defaultFilters.startedBy.includes(starter));
}

export function readSessionListWorkFilterSummary(
    controller: Pick<SessionListViewFilterController, 'filters' | 'defaultFilters' | 'fixedShow'>,
): string | null {
    const { filters } = controller;
    if (controller.fixedShow !== 'runs' && isSessionListWorkFilterDefault(controller)) return null;
    const labels = buildSessionListFilterEditorLabels();
    const showLabel = filters.show.length === 0 ? t('sessionsList.filtersShowNoneSummary')
        : filters.show.map(kind => readWorkKindLabel(kind, labels)).join(', ');
    if (!filters.show.includes('runs')) return showLabel;
    const starterLabels = [
        ['you', labels.startedByYou],
        ['other_account', labels.startedByOtherAccount],
        ['triggers', labels.startedByTriggers],
        ['agents', labels.startedByAgents],
    ] as const;
    const selectedStarters = starterLabels
        .filter(([starter]) => filters.startedBy.includes(starter))
        .map(([, label]) => label);
    return `${showLabel} · ${selectedStarters.length > 0 ? selectedStarters.join(', ') : t('sessionsList.filtersStartedByNone')}`;
}

/**
 * Facets that narrow the list without a word in the title ("Only coordinators"): each is a chip beneath the
 * title that names it, and pressing it turns just that facet off.
 */
const EMPTY_SESSION_LIST_ACTIVE_FILTER_CHIPS: readonly SelectionListFilter[] = Object.freeze([]);

export function buildSessionListActiveFilterChips(
    controller: Pick<SessionListViewFilterController, 'filters' | 'updateFilters'>,
    icon: React.ReactNode,
): readonly SelectionListFilter[] {
    if (controller.filters.coordinator !== 'coordinator') return EMPTY_SESSION_LIST_ACTIVE_FILTER_CHIPS;
    return [{
        id: 'coordinator',
        testID: 'session-list-filter-chip-coordinator',
        label: t('sessionsList.filtersOnlyCoordinators'),
        valueLabel: t('sessionsList.filtersCoordinatorsChip'),
        icon,
        onClear: () => controller.updateFilters(({ coordinator: _coordinator, ...rest }) => rest),
        clearAccessibilityLabel: t('sessionsList.filtersCoordinatorsChipClear'),
    }];
}

export const SessionListFilterControl = React.memo(function SessionListFilterControl(props: Readonly<{
    controller: SessionListViewFilterController;
    /** Distinct matched work and source coverage from the canonical visible projection. */
    filterResult?: EntityListFilterResultV1;
    keyboardEnabled?: boolean;
    /** The column's one space chrome owner: navigation, the filter menu's open state, the save form. */
    spaceChrome: SessionListSpaceChrome;
}>) {
    const { controller, spaceChrome } = props;
    const language = usePreferredLanguage();
    const spaceNavigation = spaceChrome.navigation;
    const setSpacesEnabled = useSetCollectionSpacesEnabled('sessionWork');
    const titleMode = controller.fixedShow !== 'runs';
    const { setFilterOpen } = spaceChrome;
    const openFilter = React.useCallback(() => setFilterOpen(true), [setFilterOpen]);
    useSessionListSpaceKeyboardCommands({
        enabled: props.keyboardEnabled !== false,
        selectOrdinal: spaceNavigation.selectOrdinal,
        openFilter,
    });
    useCollectionFilterSettingsCommand({
        entityKind: 'sessionWork',
        accountScope: controller.spaceSettingsScope,
        enabled: props.keyboardEnabled !== false && titleMode,
        contextKey: `${controller.retentionScopeKey}:${controller.viewContextKey}:${controller.corpusStorage}`,
        openFilter,
    });
    const actionController = { ...controller, selectSpace: spaceNavigation.selectSpace, coverage: props.filterResult?.coverage ?? 'unavailable' as const };
    // The common filters live in the title menu, one press each (lab `spfield`).
    const facets = React.useMemo(() => buildSessionListFacets(controller), [controller, language]);
    const controllerRef = React.useRef(actionController);
    React.useLayoutEffect(() => { controllerRef.current = actionController; });
    React.useEffect(() => registerSessionListScopeActionOwner(() => controllerRef.current),
        [controller.corpusStorage, controller.viewContextKey, controller.retentionScopeKey]);

    // A Team is named for people, not addressed by them. The immutable id shows
    // only while the Home has not answered with the Team's real name yet.
    const semanticScopeLabel = readSessionListScopeLabel(controller.filters.scope);
    const corpusLabel = controller.corpusPresentation === 'legacy_owner_or_direct'
        ? t('sessionsList.filtersLegacyOwnerDirect')
        : semanticScopeLabel;
    if (!titleMode) {
        // A fixed Run window says what it shows in one quiet line; pressing it opens the same filter menu.
        const summary = readSessionListWorkFilterSummary(controller) ?? t('sessionsList.filtersShowRuns');
        return (
            <Pressable testID="session-list-filter-trigger" accessibilityRole="button" accessibilityLabel={summary}
                accessibilityState={{ expanded: spaceChrome.filterOpen }} onPress={openFilter}>
                <Text numberOfLines={1} style={sessionListStyles.searchChromeStatusText}>{summary}</Text>
            </Pressable>
        );
    }
    // Until the Account's spaces are admitted the title names the corpus it shows (truthfully legacy when it is).
    // A Team list starts with everything in the Team, so the person's own default view isn't its name.
    const spaceLabel = controller.viewContext.kind === 'team' && controller.activeSpace?.id === DEFAULT_SESSION_SPACE_ID
        ? t('common.all') : controller.activeSpace?.name ?? corpusLabel;
    const titleLabel = controller.viewContext.kind === 'team'
        ? `${spaceLabel} · ${controller.viewContext.teamDisplayName?.trim() || controller.viewContext.team.teamId}`
        : spaceLabel;
    return (
        <SettingAnchor setting={collectionSpaceSettingRefs('sessionWork').filters}>
            <CollectionSpaceTitle
                scope={controller.spaceSettingsScope ? accountSettingsScopeKeySuffix(controller.spaceSettingsScope) : 'sessionWork'}
                testIDPrefix="session-list-space"
                entityKind="sessionWork"
                spaceShortcutPrefix="sessionList.space.select"
                filterShortcutId="sessionList.filter.open"
                label={titleLabel}
                spaces={controller.spacesEnabled ? controller.spaces : []}
                selectedSpaceId={controller.selectedSpaceId}
                spacesEnabled={controller.spacesReady ? controller.spacesEnabled : null}
                onSetSpacesEnabled={setSpacesEnabled}
                modified={controller.isSpaceModified}
                onSelectSpace={(spaceId) => { void spaceNavigation.selectSpace(spaceId); }}
                facets={facets}
                onOpenFilter={openFilter}
                onSaveAs={spaceChrome.openSaveAs}
                onSaveChanges={spaceChrome.saveChanges}
                onEdit={spaceChrome.openEdit}
            />
        </SettingAnchor>
    );
});
