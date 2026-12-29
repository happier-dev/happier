import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { ALL_SESSION_LIST_STARTERS_V1 } from '@happier-dev/protocol/sessions/listFilter/sessionListFilterV1';
import type { SessionsLibraryTab } from '@happier-dev/protocol/actions/scopeActionFamily';

import type { SessionListQueryPresentation } from '@/sync/domains/session/listing/sessionListIndexPresentation';

import {
    buildQualifiedAudienceSelectionKey,
    buildQualifiedTagAddressKey,
    type SessionListViewContext,
    type SessionListViewFilters,
} from './search/sessionListViewFilters';

const RUN_SUBJECT_COPY = {
    'sessionsList.queryInitialLoadingTitle': 'sessionsList.runsQuery.loading',
    'sessionsList.queryUpdatingTitle': 'sessionsList.runsQuery.updating',
    'sessionsList.queryRefreshFailedRetainedDescription': 'sessionsList.runsQuery.retained',
    'sessionsList.queryRefreshFailedEmptyDescription': 'sessionsList.runsQuery.loadFailed',
    'sessionsList.queryNoMatchesLoadedTitle': 'sessionsList.runsQuery.noMatchesLoaded',
    'sessionsList.queryNoMatchesLoadedDescription': 'sessionsList.runsQuery.olderMatches',
    'sessionsList.querySearchOlder': 'sessionsList.runsQuery.searchOlder',
    'sessionsList.queryMoreAvailableTitle': 'sessionsList.runsQuery.more',
    'sessionsList.queryMoreAvailableDescription': 'sessionsList.runsQuery.moreDescription',
    'sessionsList.queryNoMatchesTitle': 'sessionsList.runsQuery.noMatches',
    'sessionsList.queryTeamEmptyTitle': 'sessionsList.runsQuery.teamEmpty',
    'sessionsList.queryTeamEmptyDescription': 'sessionsList.runsQuery.teamDescription',
    'sessionsList.queryBrowseAllAccessible': 'sessionsList.runsQuery.browseAll',
    'sessionsList.queryAssignedEmptyTitle': 'sessionsList.runsQuery.assigned',
    'sessionsList.queryFollowingEmptyTitle': 'sessionsList.runsQuery.following',
    'sessionsList.queryInvolvingEmptyTitle': 'sessionsList.runsQuery.involving',
    'sessionsList.queryAttentionEmptyTitle': 'sessionsList.runsQuery.attention',
    'sessionsList.queryReachableEmptyTitle': 'sessionsList.runsQuery.empty',
    'sessionsList.queryReachableEmptyDescription': 'sessionsList.runsQuery.emptyDescription',
    'sessionsList.queryHistoricalSharesWithheldTitle': 'sessionsList.runsQuery.sharesHidden',
    'sessionsList.queryHistoricalSharesWithheldDescription': 'sessionsList.runsQuery.sharesDescription',
    'sessionsList.querySpaceEmptyDescription': 'sessionsList.runsQuery.spaceDescription',
    'sessionsList.searchSessions': 'sessionsList.runsQuery.search',
    'sessionsList.searchSessionsPlaceholder': 'sessionsList.runsQuery.searchPlaceholder',
} as const;

type RunSubjectCopyKey = typeof RUN_SUBJECT_COPY[keyof typeof RUN_SUBJECT_COPY];

/** The query/list owner supplies the subject; search chrome and state lines use its vocabulary. */
export function sessionListSubjectCopyKey<Key extends string>(key: Key, show: SessionListViewFilters['show'] | undefined): Key | RunSubjectCopyKey {
    if (!(show?.length === 1 && show.includes('runs')) || !Object.hasOwn(RUN_SUBJECT_COPY, key)) return key;
    return RUN_SUBJECT_COPY[key as keyof typeof RUN_SUBJECT_COPY];
}

export type SessionListViewEmptyStateAction =
    | 'retry'
    | 'load_more'
    | 'clear_filters'
    | 'browse_all_accessible'
    | 'show_inactive';

export type SessionListViewEmptyStateModel =
    | Readonly<{ mode: 'none' }>
    | Readonly<{
        mode: 'empty';
        titleKey: 'sessionsList.querySpaceEmptyTitle';
        titleParams: Readonly<{ name: string }>;
        descriptionKey: 'sessionsList.querySpaceEmptyDescription' | RunSubjectCopyKey;
        action: null;
    }>
    | Readonly<{
        mode: 'empty' | 'status';
        titleKey:
            | 'sessionsList.queryInitialLoadingTitle'
            | 'sessionsList.queryUpdatingTitle'
            | 'sessionsList.querySomeHomesUnavailableTitle'
            | 'sessionsList.queryIncompleteTitle'
            | 'sessionsList.queryRefreshFailedTitle'
            | 'sessionsList.library.activeLoadFailed'
            | 'sessionsList.library.loadFailed'
            | 'sessionsList.queryMoreAvailableTitle'
            | 'sessionsList.queryNoMatchesLoadedTitle'
            | 'sessionsList.queryNoMatchesTitle'
            | 'settingsFeatures.hiddenInactiveSessionsEmptyStateTitle'
            | 'sessionsList.queryAttentionEmptyTitle'
            | 'sessionsList.queryTeamEmptyTitle'
            | 'sessionsList.queryMyWorkEmptyTitle'
            | 'sessionsList.queryAssignedEmptyTitle'
            | 'sessionsList.queryFollowingEmptyTitle'
            | 'sessionsList.queryInvolvingEmptyTitle'
            | 'sessionsList.queryReachableEmptyTitle'
            | 'sessionsList.queryHistoricalSharesWithheldTitle'
            | RunSubjectCopyKey;
        descriptionKey:
            | 'sessionsList.querySomeHomesUnavailableDescription'
            | 'sessionsList.queryHomesNeedUpdateDescription'
            | 'sessionsList.queryHomesNotSelectedDescription'
            | 'sessionsList.queryRefreshFailedRetainedDescription'
            | 'sessionsList.queryRefreshFailedEmptyDescription'
            | 'sessionsList.queryMoreAvailableDescription'
            | 'sessionsList.queryNoMatchesLoadedDescription'
            | 'sessionsList.queryNoMatchesDescription'
            | 'sessionsList.runsQuery.startersLeftOut'
            | 'sessionsList.queryScopeEmptyDescription'
            | 'sessionsList.queryTeamEmptyDescription'
            | 'sessionsList.queryReachableEmptyDescription'
            | 'sessionsList.queryHistoricalSharesWithheldDescription'
            | RunSubjectCopyKey
            | null;
        action: SessionListViewEmptyStateAction | null;
    }>;

function equalSets(left: ReadonlySet<string>, right: ReadonlySet<string>): boolean {
    if (left.size !== right.size) return false;
    for (const value of left) {
        if (!right.has(value)) return false;
    }
    return true;
}

function readOtherStructuralFacets(filters: SessionListViewFilters) {
    // These facets have their own empty-state recovery or set comparison below.
    const {
        searchQuery: _searchQuery, scope: _scope, attention: _attention, includeInactive: _includeInactive,
        homeServerIds: _homeServerIds, audiences: _audiences, tagIds: _tagIds,
        ...facets
    } = filters;
    return facets;
}

function hasChangedStructuralFacet(filters: SessionListViewFilters, defaults: SessionListViewFilters): boolean {
    return !sameStrictJsonValue(readOtherStructuralFacets(filters), readOtherStructuralFacets(defaults))
        || !equalSets(new Set(filters.homeServerIds), new Set(defaults.homeServerIds))
        || !equalSets(
            new Set(filters.audiences.include.map(buildQualifiedAudienceSelectionKey)),
            new Set(defaults.audiences.include.map(buildQualifiedAudienceSelectionKey)),
        )
        || !equalSets(
            new Set(filters.audiences.exclude.map(buildQualifiedAudienceSelectionKey)),
            new Set(defaults.audiences.exclude.map(buildQualifiedAudienceSelectionKey)),
        )
        || !equalSets(
            new Set(filters.tagIds.include.map(buildQualifiedTagAddressKey)),
            new Set(defaults.tagIds.include.map(buildQualifiedTagAddressKey)),
        )
        || !equalSets(
            new Set(filters.tagIds.exclude.map(buildQualifiedTagAddressKey)),
            new Set(defaults.tagIds.exclude.map(buildQualifiedTagAddressKey)),
        );
}

export function hasSessionListHomeSelectionGap(presentation: SessionListQueryPresentation | undefined): boolean {
    return presentation?.kind === 'partial' && presentation.unavailableHomes.some(home => home.reason === 'not_selected');
}

function resolveSessionListViewEmptyStateForSessions(input: Readonly<{
    presentation: SessionListQueryPresentation;
    visibleSessionCount: number;
    filters: SessionListViewFilters;
    defaults: SessionListViewFilters;
    viewContext: SessionListViewContext;
    includeInactive: boolean;
    hasHiddenInactiveSessions: boolean;
    /** The selected non-default Space: its saved filter is the baseline, so an empty list is that Space being empty. */
    emptySpaceName?: string | null;
    libraryTab?: SessionsLibraryTab;
    sourceScopeFixed?: boolean;
}>): SessionListViewEmptyStateModel {
    const hasRows = input.visibleSessionCount > 0;
    const hasSearch = input.filters.searchQuery.trim().length > 0;

    if (input.presentation.kind === 'initial_loading') {
        return { mode: 'empty', titleKey: 'sessionsList.queryInitialLoadingTitle', descriptionKey: null, action: null };
    }
    if (input.presentation.kind === 'refreshing') {
        return { mode: 'status', titleKey: 'sessionsList.queryUpdatingTitle', descriptionKey: null, action: null };
    }
    if (hasSessionListHomeSelectionGap(input.presentation)) {
        return {
            mode: hasRows ? 'status' : 'empty',
            titleKey: 'sessionsList.queryIncompleteTitle',
            descriptionKey: 'sessionsList.queryHomesNotSelectedDescription',
            action: null,
        };
    }
    const recoverablePartial = input.presentation.kind === 'partial'
        && input.presentation.unavailableHomes.some(home => home.reason === 'offline' || home.reason === 'error');
    if (!hasRows && input.libraryTab && (input.presentation.kind === 'error' || recoverablePartial)) {
        return {
            mode: 'empty',
            titleKey: input.libraryTab === 'active' ? 'sessionsList.library.activeLoadFailed' : 'sessionsList.library.loadFailed',
            descriptionKey: null,
            action: 'retry',
        };
    }
    if (input.presentation.kind === 'partial') {
        const recoverable = recoverablePartial;
        const filtered = hasSearch || hasChangedStructuralFacet(input.filters, input.defaults);
        const unsupported = input.presentation.unavailableHomes.some(home => home.reason === 'unsupported');
        return {
            mode: hasRows ? 'status' : 'empty',
            titleKey: recoverable ? 'sessionsList.querySomeHomesUnavailableTitle'
                : !hasRows && filtered ? 'sessionsList.queryNoMatchesLoadedTitle' : 'sessionsList.queryIncompleteTitle',
            descriptionKey: recoverable ? 'sessionsList.querySomeHomesUnavailableDescription'
                : unsupported ? 'sessionsList.queryHomesNeedUpdateDescription' : null,
            action: recoverable ? 'retry' : !hasRows && filtered ? 'clear_filters' : null,
        };
    }
    if (input.presentation.kind === 'error') {
        return {
            mode: input.presentation.retainedRows ? 'status' : 'empty',
            titleKey: 'sessionsList.queryRefreshFailedTitle',
            descriptionKey: input.presentation.retainedRows
                ? 'sessionsList.queryRefreshFailedRetainedDescription'
                : 'sessionsList.queryRefreshFailedEmptyDescription',
            action: 'retry',
        };
    }
    // Withheld shares make coverage incomplete even when pagination is exhausted.
    // Explain the owner-upgrade recovery without inventing another page to load.
    if (input.presentation.historicalSharesWithheld) {
        return {
            mode: hasRows ? 'status' : 'empty',
            titleKey: 'sessionsList.queryHistoricalSharesWithheldTitle',
            descriptionKey: 'sessionsList.queryHistoricalSharesWithheldDescription',
            action: input.presentation.hasMore === true ? 'load_more' : null,
        };
    }
    if (hasRows) {
        return input.presentation.complete
            ? { mode: 'none' }
            : {
                mode: 'status',
                titleKey: 'sessionsList.queryMoreAvailableTitle',
                descriptionKey: 'sessionsList.queryMoreAvailableDescription',
                action: 'load_more',
            };
    }
    if (!input.presentation.complete) {
        return hasSearch || hasChangedStructuralFacet(input.filters, input.defaults)
            ? {
                mode: 'empty',
                titleKey: 'sessionsList.queryNoMatchesLoadedTitle',
                descriptionKey: 'sessionsList.queryNoMatchesLoadedDescription',
                action: 'load_more',
            }
            : {
                mode: 'empty',
                titleKey: 'sessionsList.queryMoreAvailableTitle',
                descriptionKey: 'sessionsList.queryMoreAvailableDescription',
                action: 'load_more',
            };
    }
    if (hasSearch || hasChangedStructuralFacet(input.filters, input.defaults)) {
        return {
            mode: 'empty',
            titleKey: 'sessionsList.queryNoMatchesTitle',
            // Only runs a person started show by default, so a schedule's run is missing without the list saying why.
            descriptionKey: input.filters.show.length === 1 && input.filters.show[0] === 'runs'
                && !ALL_SESSION_LIST_STARTERS_V1.every(starter => input.filters.startedBy.includes(starter))
                ? 'sessionsList.runsQuery.startersLeftOut' : 'sessionsList.queryNoMatchesDescription',
            action: 'clear_filters',
        };
    }
    if (input.filters.attention === 'needs_my_attention') {
        return {
            mode: 'empty',
            titleKey: 'sessionsList.queryAttentionEmptyTitle',
            descriptionKey: 'sessionsList.queryScopeEmptyDescription',
            action: input.filters.attention === input.defaults.attention && input.filters.scope === input.defaults.scope
                ? null
                : 'clear_filters',
        };
    }
    if (!input.includeInactive && input.hasHiddenInactiveSessions) {
        return {
            mode: 'empty',
            titleKey: 'settingsFeatures.hiddenInactiveSessionsEmptyStateTitle',
            descriptionKey: null,
            action: 'show_inactive',
        };
    }
    // Only a complete Team-wide read is evidence that the Team itself is empty.
    // Under a personal scope the scope branch below owns the answer, so its
    // Browse-all recovery survives inside Team Sessions.
    if (input.viewContext.kind === 'team' && input.filters.scope === 'all_accessible') {
        return {
            mode: 'empty',
            titleKey: 'sessionsList.queryTeamEmptyTitle',
            descriptionKey: 'sessionsList.queryTeamEmptyDescription',
            action: null,
        };
    }
    if (input.emptySpaceName) {
        return {
            mode: 'empty',
            titleKey: 'sessionsList.querySpaceEmptyTitle',
            titleParams: { name: input.emptySpaceName },
            descriptionKey: 'sessionsList.querySpaceEmptyDescription',
            action: null,
        };
    }
    const scopeTitleKey = input.filters.scope === 'my_work'
        ? 'sessionsList.queryMyWorkEmptyTitle' as const
        : input.filters.scope === 'assigned_to_me'
            ? 'sessionsList.queryAssignedEmptyTitle' as const
            : input.filters.scope === 'following'
                ? 'sessionsList.queryFollowingEmptyTitle' as const
                : input.filters.scope === 'involving_me'
                    ? 'sessionsList.queryInvolvingEmptyTitle' as const
                    : null;
    if (scopeTitleKey) {
        const action = input.sourceScopeFixed
            ? (input.filters.scope === input.defaults.scope ? null : 'clear_filters')
            : 'browse_all_accessible';
        return {
            mode: 'empty',
            titleKey: scopeTitleKey,
            descriptionKey: 'sessionsList.queryScopeEmptyDescription',
            action,
        };
    }
    return {
        mode: 'empty',
        titleKey: 'sessionsList.queryReachableEmptyTitle',
        descriptionKey: 'sessionsList.queryReachableEmptyDescription',
        action: null,
    };
}

export function resolveSessionListViewEmptyState(input: Parameters<typeof resolveSessionListViewEmptyStateForSessions>[0]): SessionListViewEmptyStateModel {
    const model = resolveSessionListViewEmptyStateForSessions(input);
    if (model.mode === 'none') return model;
    if ('titleParams' in model) return { ...model, descriptionKey: sessionListSubjectCopyKey(model.descriptionKey, input.filters.show) };
    return {
        ...model,
        titleKey: sessionListSubjectCopyKey(model.titleKey, input.filters.show),
        descriptionKey: model.descriptionKey === null ? null : sessionListSubjectCopyKey(model.descriptionKey, input.filters.show),
    };
}
