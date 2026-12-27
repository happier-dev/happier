import * as React from 'react';
import { SessionListQueryHomeIdentityRefusal } from '../SessionListQueryHomeIdentityRefusal';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { collectionConditionValueLabels } from '@happier-dev/plugin-ui/components';
import type { EntityListFilterResultV1 } from '@happier-dev/protocol/collections/filter/entityListFilterV1';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import {
    SelectionList,
    type SelectionListPagination,
    type SelectionListStep,
} from '@/components/ui/selectionList';
import { useTeamGroups } from '@/hooks/teams/useTeamGroups';
import { useTeamGroupDisplayNames } from '@/hooks/teams/useTeamGroupDisplayNames';
import { useTeamsDirectory } from '@/hooks/teams/useTeamsDirectory';
import type { TeamAddress } from '@/sync/domains/teams/teamAddress';
import { getTeamGroupsSnapshot } from '@/sync/store/teams/teamsSnapshots';
import { teamGroupsQueryKeyV1 } from '@happier-dev/protocol/teams';

import {
    buildSessionListFilterEditorModel,
    readSessionListAudienceTeamStepAddress,
    SESSION_LIST_FILTER_ARCHIVED_DESTINATION_OPTION_ID,
    resolveSessionListFilterEditorSelectionChange,
    reduceSessionListFilterEditorSelection,
    resolveSessionListFilterScopeAvailability,
    type SessionListFilterAudienceOption,
    type SessionListFilterEditorLabels,
    type SessionListFilterHomeOption,
    type SessionListFilterTagOption,
} from './sessionListFilterEditorModel';
import {
    buildQualifiedAudienceSelectionKey,
    type SessionListFilterDeletedSelections,
    type SessionListViewContext,
    type SessionListViewFilters,
} from './sessionListViewFilters';
import type {
    CollectionConditionEdit,
    CollectionConditionValueCountRequest,
    CollectionConditionValueCounts,
    CollectionFilter,
    HappierCollectionConditionValuePicker,
} from '@happier-dev/plugin-ui/components';
import {
    ScopedFilterMenu,
    ScopedFilterTokens,
    type CollectionFilterBuilder,
} from '@/components/ui/lists/collection/useCollectionConditionHeader';
import {
    SESSION_LIST_CONDITION_GROUPS,
    SESSION_LIST_LOCKED_CONDITION_FIELDS,
    applySessionListConditionEdit,
    buildSessionListConditionBindings,
    buildSessionListConditionModel,
    resolveSessionListBaseConditionFields,
    restoreSessionListConditionToBase,
    type SessionListConditionCopy,
} from './sessionListConditionFields';
import { createSessionListViewFilterDefaults } from './sessionListViewFilters';
import { useProjectPickerOptions } from '@/components/projects/useProjectPickerOptions';

import { useSessionListFilterLocalOptions } from './useSessionListFilterLocalOptions';
import { t } from '@/text';
import { useSessionListFilterMachineOptions } from './useSessionListFilterMachineOptions';

/*
 * Audience identity belongs to the filter state owner. This component consumes its
 * qualified JSON key rather than maintaining a parallel Team-only syntax.
 */
function teamAudienceIdentity(serverId: string, teamId: string): string {
    return buildQualifiedAudienceSelectionKey({ serverId, kind: 'team', teamId });
}

export type SessionListFilterEditorCopy = SessionListFilterEditorLabels & Readonly<{
    /** The phone sheet's way back when the list's count is not known. */
    done: string;
    runsNeedingYouAlwaysShow: string;
    needsMeOnly: string;
    needsMeOnlyDescription: string;
    moreTags: (count: number) => string;
    /** The Session fields' own words in the shared filter menu. */
    conditions: SessionListConditionCopy;
    /** The Archived destination's label; shown only when the host passes `onOpenArchived`. */
    archived?: string;
    catalogLoading?: string;
    catalogMore?: string;
    catalogRetry?: string;
    catalogError?: string;
    catalogPartial?: string;
    catalogEnd?: string;
}>;

export type SessionListFilterEditorProps = Readonly<{
    conditionValueCounts?: CollectionConditionValueCounts;
    onConditionValueCountRequest?: (request: CollectionConditionValueCountRequest | null) => void;
    /** What the list now shows: the phone sheet's way back says it ("Show 14 sessions") when it is complete. */
    result?: EntityListFilterResultV1;
    filters: SessionListViewFilters;
    includeInactive: boolean;
    inactiveVisibilityAvailable?: boolean;
    queryEnabled: boolean;
    identityConflictHomeIds?: readonly string[];
    followingAvailable: boolean;
    sourceAvailable: boolean;
    homes: readonly SessionListFilterHomeOption[];
    audiences: readonly SessionListFilterAudienceOption[];
    tags: readonly SessionListFilterTagOption[];
    organizationProjectionsByServerId?: Parameters<typeof useSessionListFilterLocalOptions>[4];
    /** Enables the canonical Teams directory and lazy per-Team Group producer. */
    teamAudienceContext?: SessionListViewContext;
    labels: SessionListFilterEditorCopy;
    fixedHomeServerIds?: ReadonlySet<string>;
    fixedAudienceKeys?: ReadonlySet<string>;
    /** Fixed destination semantics, for the Workflows Runs sidebar. */
    fixedShow?: SessionListViewFilters['show'][number];
    kinds?: SessionListViewFilters['show'];
    updateFilters(filters: SessionListViewFilters): void;
    removeAuthoritativelyDeletedSelections(deleted: SessionListFilterDeletedSelections): void;
    setIncludeInactive(includeInactive: boolean): void;
    /** Source is a persisted device preference, so it is written through its own owner. */
    setSource(source: SessionListViewFilters['source']): void;
    resetFilters(): void;
    /** Opens the archived list from Whose. Omitted on the archived corpus itself. */
    onOpenArchived?: () => void;
    /**
     * What the list starts from (its saved space, or the context default): a condition is a token while its
     * part of the filter differs from this, and removing it restores this. Defaults to a fresh filter.
     */
    baseFilters?: SessionListViewFilters;
    baseIncludeInactive?: boolean;
    /** The menu ends with "Save current filters as a view…" (the Sessions column only). */
    onSaveAsSpace?: () => void;
    /** Where the filter is evaluated: a daemon rule (Follow, matching) offers only the fields the daemon can answer. */
    evaluator?: 'list' | 'daemonRule';
    doneLabel?: string;
    disableTransitions?: boolean;
}>;

/** Session fields whose values keep the editor model's own list (see renderValuePicker). */
const SESSION_LIST_PICKER_SECTIONS: Readonly<Record<string, string>> = { scope: 'show', audiences: 'audiences' };
const LIBRARY_FIELDS = new Set(['projects', 'agents', 'machines', 'startedBy', 'updated', 'sections']);
const LIBRARY_LOCKED_FIELDS: ReadonlySet<string> = new Set();

/** One Sessions filter: the shared filter's source, and how many conditions it says beyond its base. */
export type SessionListConditionToken = Readonly<{
    rowId: string;
    fieldId: string;
    field: string;
    values: readonly string[];
}>;
export type SessionListFilter = Readonly<{
    build: CollectionFilterBuilder;
    activeCount: number;
    tokens: readonly SessionListConditionToken[];
    describeConditions: (filters: SessionListViewFilters) => readonly SessionListConditionToken[];
}>;

/**
 * The Sessions binding of the one filter menu (`CollectionFilter`): the Session registry's conditions with Whose
 * locked, Work/People/Kind as the menu's sections, Whose and Shared with drawn by the list's own pickers, and every
 * edit routed to the facet's writer. Team audiences are read only while the menu, a value list or a Team condition
 * asks for them.
 */
export function useSessionListFilter(props: SessionListFilterEditorProps, menuOpen: boolean): SessionListFilter {
    const presented = useLayoutPresentationActive();
    const audienceServerIds = React.useMemo(
        () => props.homes.map((home) => home.serverId),
        [props.homes],
    );
    const teamAudienceEnabled = props.queryEnabled && props.teamAudienceContext !== undefined;
    // The value list presented now (the menu's, or a token's): it demands its own choices, nothing else.
    const [openedFieldId, setOpenedFieldId] = React.useState<string | null>(null);
    const teamAudienceSelected = [...props.filters.audiences.include, ...props.filters.audiences.exclude]
        .some((audience) => audience.kind !== 'outside_teams');
    // Closed and with no Team condition on, the filter asks the Teams directory for nothing.
    const teamAudienceDemanded = presented && teamAudienceEnabled && (menuOpen || openedFieldId !== null || teamAudienceSelected);
    const directory = useTeamsDirectory({
        enabled: teamAudienceDemanded,
        serverIds: audienceServerIds,
        scope: 'member',
        archived: 'active',
    });
    const audienceContextKey = props.teamAudienceContext?.kind === 'team'
        ? `team:${props.teamAudienceContext.team.serverId}:${props.teamAudienceContext.team.teamId}`
        : props.teamAudienceContext?.kind ?? 'none';
    const [drilledTeamState, setDrilledTeamState] = React.useState<Readonly<{
        contextKey: string;
        address: TeamAddress;
    }> | null>(null);
    const drilledTeam = drilledTeamState?.contextKey === audienceContextKey
        ? drilledTeamState.address
        : null;
    const selectedGroupTeam = React.useMemo<TeamAddress | null>(() => {
        const selected = [...props.filters.audiences.include, ...props.filters.audiences.exclude].find((audience) => (
            audience.kind === 'group' && audienceServerIds.includes(audience.serverId)
        ));
        return selected?.kind === 'group'
            ? { serverId: selected.serverId, teamId: selected.teamId }
            : null;
    }, [audienceServerIds, props.filters.audiences]);
    const activeTeam = React.useMemo<TeamAddress | null>(() => {
        const context = props.teamAudienceContext;
        if (!context) return null;
        if (context.kind === 'team') return context.team;
        if (drilledTeam && audienceServerIds.includes(drilledTeam.serverId)) return drilledTeam;
        // A retained Group filter still needs its canonical Group catalog checked
        // even before the editor drills into that Team. This reuses the editor's
        // one incumbent Group observer and does not create another filter-lifetime
        // subscription or catalog.
        return selectedGroupTeam;
    }, [audienceServerIds, drilledTeam, props.teamAudienceContext, selectedGroupTeam]);
    const activeTeamScope = activeTeam
        ? directory.scopes.find((scope) => scope.serverId === activeTeam.serverId) ?? null
        : null;
    const groups = useTeamGroups({
        scope: activeTeamScope,
        address: activeTeam,
        archived: 'active',
        enabled: teamAudienceDemanded && activeTeam !== null,
    });
    const openedGroupDisplayNames = useTeamGroupDisplayNames({
        scope: activeTeamScope,
        groups: groups.rows,
    });
    const directoryComplete = teamAudienceDemanded
        && directory.kind !== 'loading'
        && !directory.partial
        && !directory.hasMore;
    const activeGroupsComplete = teamAudienceDemanded
        && activeTeam !== null
        && groups.status === 'ready'
        && groups.isCurrent
        && !groups.hasMore;

    const audiences = React.useMemo<readonly SessionListFilterAudienceOption[]>(() => {
        const context = props.teamAudienceContext;
        if (!context) return props.audiences;

        const homeLabels = new Map(props.homes.map((home) => [home.serverId, home.label]));
        const qualifyTeamLabel = (name: string, serverId: string) => props.homes.length <= 1
            ? name
            : `${name} · ${homeLabels.get(serverId) ?? serverId}`;
        const options: SessionListFilterAudienceOption[] = [...props.audiences];
        const rows = context.kind === 'team'
            ? directory.rows.filter((row) => (
                row.address.serverId === context.team.serverId
                && row.address.teamId === context.team.teamId
            ))
            : directory.rows;
        for (const row of rows) {
            options.push({
                serverId: row.address.serverId,
                kind: 'team',
                teamId: row.address.teamId,
                label: qualifyTeamLabel(row.team.name, row.address.serverId),
            });
        }
        const representedTeams = new Set(options.flatMap((option) => option.kind === 'team'
            ? [teamAudienceIdentity(option.serverId, option.teamId)]
            : []));
        if (context.kind === 'global' && !directoryComplete) {
            // These rows reify retained filter IDs only. They never claim to be
            // directory results and disappear once the current directory can
            // authoritatively prove that the Team no longer exists.
            for (const selected of [...props.filters.audiences.include, ...props.filters.audiences.exclude]) {
                if (selected.kind === 'outside_teams' || !audienceServerIds.includes(selected.serverId)) continue;
                const key = teamAudienceIdentity(selected.serverId, selected.teamId);
                if (representedTeams.has(key)) continue;
                representedTeams.add(key);
                options.push({
                    serverId: selected.serverId,
                    kind: 'team',
                    teamId: selected.teamId,
                    label: qualifyTeamLabel(selected.teamId, selected.serverId),
                });
            }
        }
        if (context.kind === 'team' && rows.length === 0) {
            options.push({
                serverId: context.team.serverId,
                kind: 'team',
                teamId: context.team.teamId,
                label: context.team.teamId,
            });
        }
        if (activeTeam) {
            for (const group of groups.rows) {
                options.push({
                    serverId: activeTeam.serverId,
                    kind: 'group',
                    teamId: activeTeam.teamId,
                    groupId: group.id,
                    label: openedGroupDisplayNames.get(group.id) ?? t('common.unavailable'),
                });
            }
            if (!activeGroupsComplete) {
                const representedGroups = new Set(groups.rows.map((group) => group.id));
                for (const selected of [...props.filters.audiences.include, ...props.filters.audiences.exclude]) {
                    if (selected.kind !== 'group'
                        || selected.serverId !== activeTeam.serverId
                        || selected.teamId !== activeTeam.teamId
                        || representedGroups.has(selected.groupId)) continue;
                    representedGroups.add(selected.groupId);
                    options.push({
                        serverId: activeTeam.serverId,
                        kind: 'group',
                        teamId: activeTeam.teamId,
                        groupId: selected.groupId,
                        label: selected.groupId,
                    });
                }
            }
        }
        return options;
    }, [
        activeGroupsComplete,
        activeTeam,
        audienceServerIds,
        directory.rows,
        directoryComplete,
        groups.rows,
        openedGroupDisplayNames,
        props.audiences,
        props.filters.audiences,
        props.homes,
        props.teamAudienceContext,
    ]);

    // A complete current owner answer is the only evidence that can remove a
    // retained ID. Partial, stale, offline and still-paginating reads keep the
    // selection intact, matching the filter-state lifetime contract.
    React.useEffect(() => {
        const context = props.teamAudienceContext;
        if (!context) return;
        const currentTeams = directoryComplete
            ? new Set(directory.rows.map((row) => teamAudienceIdentity(row.address.serverId, row.address.teamId)))
            : null;
        const currentGroups = activeGroupsComplete && activeTeam
            ? new Set(groups.rows.map((group) => group.id))
            : null;
        const deletedAudiences = [...props.filters.audiences.include, ...props.filters.audiences.exclude].filter((audience) => {
            if (audience.kind === 'outside_teams') return false;
            if (currentTeams && context.kind === 'global'
                && !currentTeams.has(teamAudienceIdentity(audience.serverId, audience.teamId))) return true;
            if (audience.kind === 'group') {
                const address = { serverId: audience.serverId, teamId: audience.teamId };
                const scope = directory.scopes.find((candidate) => candidate.serverId === audience.serverId) ?? null;
                const snapshot = getTeamGroupsSnapshot(
                    scope,
                    address,
                    teamGroupsQueryKeyV1({ v: 1, teamId: audience.teamId, archived: 'active' }),
                );
                if (
                    snapshot?.status === 'ready'
                    && !snapshot.stale
                    && snapshot.nextCursor === null
                    && snapshot.data !== null
                    && !snapshot.data.some((group) => group.id === audience.groupId)
                ) return true;
            }
            return audience.kind === 'group' && currentGroups !== null && activeTeam !== null
                && audience.serverId === activeTeam.serverId
                && audience.teamId === activeTeam.teamId
                && !currentGroups.has(audience.groupId);
        });
        if (deletedAudiences.length > 0) {
            props.removeAuthoritativelyDeletedSelections({ deletedAudiences });
        }
    }, [
        activeGroupsComplete,
        activeTeam,
        directory.rows,
        directory.scopes,
        directoryComplete,
        groups.rows,
        props.filters,
        props.removeAuthoritativelyDeletedSelections,
        props.teamAudienceContext,
    ]);
    const pickerDemanded = presented && (menuOpen || openedFieldId !== null);
    const hasSelectedProjects = props.filters.projects !== undefined;
    const projects = useProjectPickerOptions(presented && (menuOpen || openedFieldId === 'projects' || hasSelectedProjects));
    const model = React.useMemo(() => pickerDemanded ? buildSessionListFilterEditorModel({
        filters: props.filters,
        includeInactive: props.includeInactive,
        inactiveVisibilityAvailable: props.inactiveVisibilityAvailable,
        attentionAvailable: props.queryEnabled,
        labels: props.labels,
        scopesAvailable: resolveSessionListFilterScopeAvailability(props),
        homes: props.homes,
        audiences,
        audiencePresentation: props.teamAudienceContext?.kind === 'global' ? 'team_drilldown' : 'flat',
        tags: props.tags,
        projects,
        sourceAvailable: props.sourceAvailable,
        fixedHomeServerIds: props.fixedHomeServerIds,
        fixedAudienceKeys: props.fixedAudienceKeys,
        fixedShow: props.fixedShow,
        kinds: props.kinds,
        archivedLabel: props.onOpenArchived ? props.labels.archived : undefined,
    }) : null, [
        audiences,
        pickerDemanded,
        props.filters,
        props.fixedAudienceKeys,
        props.fixedHomeServerIds,
        props.fixedShow,
        props.followingAvailable,
        props.homes,
        props.includeInactive,
        props.inactiveVisibilityAvailable,
        props.labels,
        props.queryEnabled,
        props.kinds,
        props.sourceAvailable,
        props.tags,
        props.teamAudienceContext,
        props.onOpenArchived,
        projects,
    ]);
    const handleActiveStepChange = React.useCallback((step: SelectionListStep) => {
        if (props.teamAudienceContext?.kind !== 'global') return;
        const address = readSessionListAudienceTeamStepAddress(step.id);
        setDrilledTeamState(address ? {
            contextKey: audienceContextKey,
            address: { serverId: address.serverId, teamId: address.teamId },
        } : null);
    }, [audienceContextKey, props.teamAudienceContext]);
    const syncedAudienceStep = React.useMemo(() => {
        if (!model || props.teamAudienceContext?.kind !== 'global' || !drilledTeam) return null;
        for (const section of model.rootStep.sections) {
            if (section.kind !== 'static') continue;
            for (const option of section.options) {
                const address = option.openStep
                    ? readSessionListAudienceTeamStepAddress(option.openStep.id)
                    : null;
                if (address?.serverId === drilledTeam.serverId && address.teamId === drilledTeam.teamId) {
                    return option.openStep ?? null;
                }
            }
        }
        return null;
    }, [drilledTeam, model, props.teamAudienceContext]);
    const handleSelect = React.useCallback((optionId: string) => {
        if (optionId === SESSION_LIST_FILTER_ARCHIVED_DESTINATION_OPTION_ID) {
            props.onOpenArchived?.();
            return;
        }
        if (props.inactiveVisibilityAvailable === false && optionId.startsWith('inactive:')) return;
        if (!props.queryEnabled && optionId.startsWith('attention:')) return;
        if (props.fixedShow && optionId.startsWith('show:')) return;
        const next = resolveSessionListFilterEditorSelectionChange(
            props.filters,
            props.includeInactive,
            optionId,
            { fixedAudienceKeys: props.fixedAudienceKeys },
        );
        // Source has a persisted owner; every other facet is this surface's retained
        // view state. One option id only ever moves one facet, so the write goes to
        // exactly one writer.
        if (next.filters.source !== props.filters.source) {
            props.setSource(next.filters.source);
        } else if (next.filters !== props.filters) {
            props.updateFilters(next.filters);
        }
        if (next.includeInactive !== props.includeInactive) {
            props.setIncludeInactive(next.includeInactive);
        }
    }, [props]);
    const pagination = React.useMemo<SelectionListPagination | undefined>(() => {
        if (!teamAudienceEnabled) return undefined;
        const loadingLabel = props.labels.catalogLoading ?? props.labels.noOptions;
        const moreLabel = props.labels.catalogMore ?? props.labels.noOptions;
        const retryLabel = props.labels.catalogRetry ?? props.labels.noOptions;
        const endReachedLabel = props.labels.catalogEnd ?? props.labels.noOptions;
        const showGroups = activeTeam !== null && activeTeamScope !== null && (
            props.teamAudienceContext?.kind === 'team' || drilledTeam !== null
        );
        if (showGroups) {
            const retryable = groups.error?.retryable === true;
            return {
                hasMore: groups.hasMore,
                loadingMore: groups.status === 'loading'
                    || groups.status === 'loading_more'
                    || (groups.status === 'ready' && !groups.isCurrent && groups.error === null),
                requestKey: JSON.stringify([
                    activeTeam.serverId,
                    activeTeam.teamId,
                    groups.rows.map((row) => row.id),
                    groups.hasMore,
                ]),
                error: groups.status === 'error'
                    ? (props.labels.catalogError ?? props.labels.noOptions)
                    : null,
                onEndReached: () => { void groups.loadMore(); },
                ...(retryable ? { onRetry: () => { void groups.reload(); } } : {}),
                loadingLabel,
                moreLabel,
                retryLabel,
                endReachedLabel: groups.rows.length === 0 ? props.labels.noOptions : endReachedLabel,
            };
        }
        const unavailable = directory.unavailableHomes.filter((home) => home.reason !== 'loading');
        const retryable = directory.stale || unavailable.some((home) => home.retryable);
        return {
            hasMore: directory.hasMore,
            loadingMore: directory.unavailableHomes.some((home) => home.reason === 'loading')
                || (directory.kind === 'loading' && unavailable.length === 0),
            requestKey: JSON.stringify([
                directory.rows.map((row) => [row.address.serverId, row.address.teamId]),
                directory.hasMore,
            ]),
            error: unavailable.length > 0 || directory.stale
                ? (directory.rows.length > 0
                    ? props.labels.catalogPartial ?? props.labels.catalogError ?? props.labels.noOptions
                    : props.labels.catalogError ?? props.labels.noOptions)
                : null,
            onEndReached: directory.loadMore,
            ...(retryable ? { onRetry: directory.refresh } : {}),
            loadingLabel,
            moreLabel,
            retryLabel,
            endReachedLabel: directory.rows.length === 0 ? props.labels.noOptions : endReachedLabel,
        };
    }, [
        activeTeam,
        activeTeamScope,
        directory,
        drilledTeam,
        groups,
        props.labels,
        props.teamAudienceContext,
        teamAudienceEnabled,
    ]);

    const baseFilters = React.useMemo(() => props.baseFilters
        ?? createSessionListViewFilterDefaults({ homeServerIds: props.homes.map((home) => home.serverId) }),
    [props.baseFilters, props.homes]);
    const baseIncludeInactive = props.baseIncludeInactive ?? true;
    const library = props.teamAudienceContext?.kind === 'sessionsLibrary';
    const sections = props.filters.sections;
    const hasSelectedSections = (sections?.include.length ?? 0) + (sections?.exclude.length ?? 0) > 0;
    // The menu exposes Folder when it has choices. Selected folders also need their labels after it closes.
    const prepareSectionOptions = hasSelectedSections || menuOpen;
    const localOptions = useSessionListFilterLocalOptions(
        props.homes, openedFieldId, prepareSectionOptions, library, props.organizationProjectionsByServerId,
    );
    const handleValuePickerChange = React.useCallback((request: CollectionConditionValueCountRequest | null) => {
        setOpenedFieldId(request?.fieldId ?? null);
        props.onConditionValueCountRequest?.(request);
    }, [props.onConditionValueCountRequest]);
    const conditionLabels = props.labels.conditions;
    const machines = useSessionListFilterMachineOptions(props.filters.machines);
    const choices = React.useMemo(() => buildSessionListConditionBindings({
        editorLabels: props.labels,
        copy: library ? { ...conditionLabels, fields: { ...conditionLabels.fields, sections: t('sessionsList.library.folder') } } : conditionLabels,
        scopesAvailable: resolveSessionListFilterScopeAvailability(props),
        homes: props.homes,
        tags: props.tags,
        projects,
        ...localOptions,
        audiences,
        machines,
        fixedShow: props.fixedShow,
        kinds: props.kinds,
        attentionAvailable: props.queryEnabled,
        inactiveVisibilityAvailable: props.inactiveVisibilityAvailable !== false,
        sourceAvailable: props.sourceAvailable,
        ...(props.evaluator ? { evaluator: props.evaluator } : {}),
    }), [audiences, conditionLabels, library, localOptions, machines, projects, props]);
    const fixedShow = props.fixedShow;
    const addableFieldIds = library ? LIBRARY_FIELDS : choices.addableFieldIds;
    const heldModel = React.useMemo(
        () => buildSessionListConditionModel(props.filters, props.includeInactive, choices.bindings, props.conditionValueCounts),
        [choices.bindings, props.filters, props.includeInactive, props.conditionValueCounts],
    );
    // A fixed destination is the page's, not a condition; inactive Sessions shown narrows nothing.
    const conditionModel = React.useMemo(() => {
        const rows = heldModel.rows.filter((row) => (!library || LIBRARY_FIELDS.has(row.fieldId))
            && !(row.fieldId === 'show' && fixedShow !== undefined)
            && !(row.fieldId === 'includeInactive' && props.includeInactive));
        return rows.length === heldModel.rows.length ? heldModel : { ...heldModel, rows };
    }, [fixedShow, heldModel, library, props.includeInactive]);
    const resolveHiddenFieldIds = React.useCallback((filters: SessionListViewFilters, includeInactive: boolean) => {
        const hidden = new Set(resolveSessionListBaseConditionFields({
            filters, base: baseFilters, includeInactive, baseIncludeInactive,
        }));
        // Whose is where the list starts: a token only once it differs from its base's.
        if (filters.scope === baseFilters.scope) hidden.add('scope');
        // A surface without inactive visibility (archived, a stored selector) has no such condition to show.
        if (props.inactiveVisibilityAvailable === false) hidden.add('includeInactive');
        return hidden;
    }, [baseFilters, baseIncludeInactive, props.inactiveVisibilityAvailable]);
    const hiddenFieldIds = React.useMemo(() => resolveHiddenFieldIds(props.filters, props.includeInactive),
        [resolveHiddenFieldIds, props.filters, props.includeInactive]);
    const handleEdit = React.useCallback((edit: CollectionConditionEdit) => {
        // Removing a condition returns its field to where the list starts (its space, or nothing).
        const removed = edit.type === 'remove' ? conditionModel.rows.find((row) => row.id === edit.rowId) : undefined;
        if (removed) {
            restoreSessionListConditionToBase(removed.fieldId, {
                filters: props.filters,
                base: baseFilters,
                baseIncludeInactive,
                updateFilters: props.updateFilters,
                setSource: props.setSource,
                setIncludeInactive: props.setIncludeInactive,
            });
            return;
        }
        // A condition added over a field the filter holds at its no-narrowing value replaces that value.
        const added = edit.type === 'add' ? edit.condition : undefined;
        const held = added && heldModel.rows.find((row) => row.fieldId === added.fieldId && row.operator === added.operator);
        applySessionListConditionEdit(added && held ? { type: 'change', rowId: held.id, condition: added } : edit, {
            filters: props.filters,
            includeInactive: props.includeInactive,
            updateFilters: props.updateFilters,
            setSource: props.setSource,
            setIncludeInactive: props.setIncludeInactive,
            resetFilters: props.resetFilters,
        });
    }, [baseFilters, baseIncludeInactive, conditionModel.rows, heldModel.rows, props.filters, props.includeInactive, props.resetFilters,
        props.setIncludeInactive, props.setSource, props.updateFilters]);
    // Two Session fields keep their own value lists: Whose carries the Archived way out, and Shared with walks
    // Teams into Groups page by page. Each lists one section of the SAME editor model (same option ids), so
    // search, pagination and the Team drill-down behave as before. Status is the shared menu's grouped field.
    const renderValuePicker = React.useCallback<HappierCollectionConditionValuePicker>(({ field, operator, onChange, close, maxHeight }) => {
        const sectionId = SESSION_LIST_PICKER_SECTIONS[field.id];
        if (!sectionId || !model) return null;
        const section = model.rootStep.sections.find((candidate) => candidate.id === sectionId)
            // While the Teams directory is still answering there are no audience rows yet; the list
            // opens empty and its pagination footer says it is loading.
            ?? (sectionId === 'audiences' && teamAudienceEnabled
                ? { kind: 'static' as const, id: 'audiences', title: props.labels.sharedWith, options: [] }
                : null);
        if (!section) return null;
        const audiencesPicker = sectionId === 'audiences';
        return (
            <SelectionList
                key={field.id}
                rootStep={{ ...model.rootStep, inputPlaceholder: field.label, sections: [{ ...section, title: undefined }] }}
                selection={audiencesPicker ? { kind: 'multiple', selectedIds: new Set(
                    (operator === 'is_not' ? props.filters.audiences.exclude : props.filters.audiences.include)
                        .map(audience => `audience:${buildQualifiedAudienceSelectionKey(audience)}`),
                ) } : model.selection}
                syncActiveStep={audiencesPicker && props.teamAudienceContext?.kind === 'global' ? syncedAudienceStep : undefined}
                onActiveStepChange={handleActiveStepChange}
                listAccessibilityLabel={field.label}
                onSelect={(optionId) => {
                    if (audiencesPicker) {
                        const next = reduceSessionListFilterEditorSelection(props.filters, optionId, {
                            fixedAudienceKeys: props.fixedAudienceKeys,
                            operator: operator === 'is_not' ? 'is_not' : 'is',
                        });
                        onChange([...(operator === 'is_not' ? next.audiences.exclude : next.audiences.include)]);
                    } else handleSelect(optionId);
                    // One Whose is the whole answer; audiences stay open for more.
                    if (sectionId === 'show') close();
                }}
                pagination={audiencesPicker ? pagination : undefined}
                onRequestClose={close}
                autoFocusInputOnWeb
                autoFocusInputOnNative={false}
                maxHeight={maxHeight}
                heightBehavior="content"
                showsVerticalScrollIndicator
                disableTransitions={props.disableTransitions}
                testID="session-list-filter-editor"
            />
        );
    }, [handleActiveStepChange, handleSelect, model, pagination, props.disableTransitions,
        props.labels.sharedWith, props.teamAudienceContext, props.filters, props.fixedAudienceKeys, syncedAudienceStep, teamAudienceEnabled]);

    const activeCount = conditionModel.rows.filter((row) => !hiddenFieldIds.has(row.fieldId)).length;
    const conditionGroups = conditionLabels.groups;
    const fieldGroups = React.useMemo(() => library ? [
        { id: 'work', title: conditionGroups.work, fieldIds: [...LIBRARY_FIELDS] },
    ] : [
        { id: 'work', title: conditionGroups.work, fieldIds: SESSION_LIST_CONDITION_GROUPS.work },
        { id: 'people', title: conditionGroups.people, fieldIds: SESSION_LIST_CONDITION_GROUPS.people },
        { id: 'kind', title: conditionGroups.kind, fieldIds: SESSION_LIST_CONDITION_GROUPS.kind },
    ], [conditionGroups, library]);
    const { onSaveAsSpace, result } = props;
    const doneLabel = props.doneLabel ?? (result?.coverage === 'complete'
        ? t('sessionsList.filterShowCount', { count: result.matchedCount }) : props.labels.done);
    const build = React.useCallback((labels: CollectionFilter['labels']): CollectionFilter => ({
        model: conditionModel,
        labels: onSaveAsSpace === undefined ? labels : { ...labels, saveAsView: t('sessionsList.spacesSaveAs').replace(/…$/u, '') },
        onChange: handleEdit,
        hiddenFieldIds,
        lockedFieldIds: library ? LIBRARY_LOCKED_FIELDS : SESSION_LIST_LOCKED_CONDITION_FIELDS,
        addableFieldIds,
        fieldGroups,
        formatValue: choices.formatValue,
        summarizeValues: (field, values) => field.id === 'show' && values.length === 0
            ? [t('sessionsList.filtersShowNoneSummary')] : null,
        renderValuePicker,
        onValuePickerChange: handleValuePickerChange,
        ...(onSaveAsSpace === undefined ? {} : {
            views: { items: [], radioGroups: [], selectItem: () => false, onSave: onSaveAsSpace, modified: activeCount > 0 },
        }),
        doneLabel,
        testID: 'session-list-filter-conditions',
    }), [activeCount, addableFieldIds, choices.formatValue, conditionModel, doneLabel, fieldGroups, handleEdit,
        handleValuePickerChange, hiddenFieldIds, library, onSaveAsSpace, renderValuePicker]);
    const describeRows = React.useCallback((rows: typeof heldModel.rows, hiddenFields: ReadonlySet<string>) => rows.flatMap(row => {
        if (hiddenFields.has(row.fieldId)) return [];
        const field = row.operator === 'is_not'
            ? `${row.field.label} ${conditionLabels.operators.is_not}` : row.field.label;
        return [{ rowId: row.id, fieldId: row.fieldId, field,
            values: collectionConditionValueLabels(row.field, row.values, choices.formatValue) }];
    }), [choices.formatValue, conditionLabels]);
    const tokens = React.useMemo(() => describeRows(heldModel.rows, hiddenFieldIds), [describeRows, heldModel.rows, hiddenFieldIds]);
    const describeConditions = React.useCallback((filters: SessionListViewFilters) => {
        const includeInactive = filters.includeInactive ?? baseIncludeInactive;
        const model = buildSessionListConditionModel(filters, includeInactive, choices.bindings);
        return describeRows(model.rows, resolveHiddenFieldIds(filters, includeInactive));
    }, [baseIncludeInactive, choices.bindings, describeRows, resolveHiddenFieldIds]);
    return React.useMemo(() => ({ build, activeCount, tokens, describeConditions }), [activeCount, build, tokens, describeConditions]);
}

const styles = StyleSheet.create((theme) => ({
    root: {
        alignItems: 'flex-start',
        gap: theme.space.s4,
        flexShrink: 1,
    },
}));

/**
 * A Sessions filter with no search field to end (a board's, a stored rule's): the counted filter button opens the
 * shared filter menu, and what is on reads as the shared token line under it.
 */
export const SessionListFilterEditor = React.memo(function SessionListFilterEditor(
    props: SessionListFilterEditorProps & Readonly<{ testIDPrefix?: string }>,
) {
    const [open, setOpen] = React.useState(false);
    const filter = useSessionListFilter(props, open);
    const prefix = props.testIDPrefix ?? 'session-list';
    return (
        <View testID={`${prefix}-filter`} style={styles.root}>
            <ScopedFilterMenu build={filter.build} trigger="well" activeCount={filter.activeCount}
                open={open} onOpenChange={setOpen} testID={`${prefix}-filter-open`} />
            {props.identityConflictHomeIds?.map(serverId => <SessionListQueryHomeIdentityRefusal key={serverId}
                serverId={serverId} testID={`${prefix}-filter-home-identity:${serverId}`} />)}
            {filter.activeCount > 0 ? <ScopedFilterTokens build={filter.build} testIDPrefix={`${prefix}-filter`} /> : null}
        </View>
    );
});
