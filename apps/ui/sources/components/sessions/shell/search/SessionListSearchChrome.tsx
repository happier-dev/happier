import * as React from 'react';
import type { SessionRowLayout } from '@happier-dev/protocol/account/settings/accountSettings';
import { Platform, View } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';
import { HappierPressable } from '@happier-dev/plugin-ui/presentation';

import { Icon } from '@/components/ui/icons/Icon';
import { SelectionListFilterChip, type SelectionListFilter } from '@/components/ui/selectionList';
import { Text } from '@/components/ui/text/Text';
import { t } from '@/text';
import { focusRingStyle } from '@/components/ui/interactions/interactionFeedback';

import { SessionListViewOptionsButton, stopPressEventPropagation } from '../sessionListChrome';
import { sessionListStyles } from '../sessionListStyles';
import { CollectionList } from '@/components/ui/lists/collection/CollectionList';
import { CollectionSpaceSwipeTitle, CollectionSpaceSwipeZone, useCollectionSpaceSwipeTrack } from '@/components/ui/lists/collection/CollectionSpaceSwipeZone';
import { useIsTablet } from '@/utils/platform/responsive';
import { usePhoneTabNavRow } from '@/components/navigation/shell/phoneTabNavRow';
import { SessionListMainScreenHead } from './SessionListMainScreenHead';
import { useTabBarNewSessionPress } from '@/components/ui/navigation/TabBarNewSessionButton';
import { sessionListSubjectCopyKey } from '../sessionListViewEmptyStateModel';
import type { SessionListViewFilters } from './sessionListViewFilters';

export type SessionListSearchChromeProps = Readonly<{
    rowLayout: SessionRowLayout;
    filterControl?: React.ReactNode;
    /** The spaces strip under the title (lab `clspaces`); its presence makes the conditions the tokens below. */
    spacesStrip?: React.ReactNode;
    spaceNotice?: React.ReactNode;
    /** Conditions on top of the space, as removable tokens (lab `clfilter:filter`). */
    filterTokens?: React.ReactNode;
    /** Floating surfaces the space chrome hangs from this header (the save form). */
    overlays?: React.ReactNode;
    /** The header's bottom edge, where the save form hangs. */
    anchorRef?: React.RefObject<View | null>;
    /**
     * The funnel that ends Find's field: the list's one filter menu (`menu`), which opens beneath itself. Opening it
     * from elsewhere (`onOpen`: ⌥F, View options, the title menu) opens the field it ends; what is on is said by the
     * token line.
     */
    filterButton?: Readonly<{ open: boolean; onOpen(): void; menu: React.ReactNode }>;
    /** Phone paging between spaces on the title and strip (lab `clspaces:swipe`). */
    spaceSwipe?: Readonly<{ canPrevious: boolean; canNext: boolean; previousLabel: string | null; nextLabel: string | null; onCommit(direction: -1 | 1): void }>;
    filterSummary?: Readonly<{ label: string; onReset(): void }>;
    /** Facets that are on without showing in the title; each chip turns its own facet off. */
    filterChips?: ReadonlyArray<SelectionListFilter>;
    /** A fixed Run window has a quiet summary, not a second Sessions scope title. */
    presentation?: 'sessions' | 'runs';
    subject?: SessionListViewFilters['show'];
    searchQuery: string;
    /** Exact Home whose transcript provider supplies contextual matches. */
    searchScopeLabel?: string;
    organizationServerId?: string | null;
    searchTrailingAccessory?: React.ReactNode;
    searchStatus?: Readonly<{
        message: string;
        onRetry?: () => void;
    }>;
    onSearchQueryChange: (query: string) => void;
    /**
     * Opens the universal Search surface with the contextual query preserved. The
     * session list never renders universal results itself.
     */
    onSearchEverything?: (query: string) => void;
}>;

/**
 * The session list's head, and the rows under it (`children`).
 *
 * On a phone tab the list is a main screen and draws the one main-screen head above its rows (owner 11-11). Everywhere
 * else it is a navigation column and stands on the one column header every sidebar column shares (`CollectionList`,
 * owner 2026-12-10): the scope title, search behind its magnifier (in the title row once open), one View options
 * popover and New, the spaces band under the title, and what narrows the list. On the web that header scrolls with the
 * rows, its title row pinned at the top. The query lives in its single owner; the field is never part of row data, so
 * typing, provider publication and filtering never remount it.
 */
export const SessionListSearchChrome = React.memo(function SessionListSearchChrome(
    props: SessionListSearchChromeProps & Readonly<{ children?: React.ReactNode; organizeBar?: React.ReactNode }>,
) {
    const phoneMainScreen = usePhoneTabNavRow() !== null && props.presentation !== 'runs';
    // While a touch list organizes, its Organize bar stands in for the phone's head, or under a column's title row.
    // One child of the list's row-laid frame, so the head stands over the rows and never beside them.
    if (phoneMainScreen) {
        return <View style={sessionListStyles.mainScreenStack}>
            {props.organizeBar ?? <SessionListMainScreenHead {...props} />}
            {props.children}
        </View>;
    }
    return <SessionListColumnHead {...props} />;
});

/** The session list as a column: the shared column header over its rows. */
const SessionListColumnHead = React.memo(function SessionListColumnHead(
    props: SessionListSearchChromeProps & Readonly<{ children?: React.ReactNode; organizeBar?: React.ReactNode }>,
) {
    const {
        onSearchEverything,
        searchQuery,
        searchScopeLabel,
        searchStatus,
        searchTrailingAccessory,
    } = props;
    const styles = sessionListStyles;
    const { theme } = useUnistyles();
    const isTablet = useIsTablet();
    const trimmedQuery = searchQuery.trim();
    const iconColor = theme.colors.text.secondary;
    const runs = props.presentation === 'runs';
    const spaceChrome = !runs && props.spacesStrip !== undefined;

    const handleSearchEverything = React.useCallback((event?: unknown) => {
        stopPressEventPropagation(event);
        onSearchEverything?.(trimmedQuery);
    }, [onSearchEverything, trimmedQuery]);
    const handleRetrySearch = React.useCallback((event?: unknown) => {
        stopPressEventPropagation(event);
        searchStatus?.onRetry?.();
    }, [searchStatus]);

    const resetControl = props.filterSummary ? <HappierPressable
        testID="session-list-filter-summary-reset"
        accessibilityRole="button"
        accessibilityLabel={t('common.reset')}
        onPress={props.filterSummary.onReset}
        style={(state) => [
            styles.searchChromeStatusRetry,
            focusRingStyle({ focused: state.focused, color: theme.colors.border.focus }),
        ]}
    ><Text style={styles.searchChromeStatusActionText}>{t('common.reset')}</Text></HappierPressable> : null;

    const spaceSwipeCommit = props.spaceSwipe?.onCommit;
    const handleSpaceSwipe = React.useCallback((direction: -1 | 1) => spaceSwipeCommit?.(direction), [spaceSwipeCommit]);
    const spaceSwipeTrack = useCollectionSpaceSwipeTrack();
    const openNewSession = useTabBarNewSessionPress();
    const newSessionCreate = React.useMemo(() => ({ testID: 'session-list-new-session', label: t('newSession.title'), onPress: openNewSession }),
        [openNewSession]);
    const searchPlaceholder = t(sessionListSubjectCopyKey('sessionsList.searchSessionsPlaceholder', props.subject));
    const filterMenu = props.filterButton?.menu;
    const filterOpen = props.filterButton?.open === true;
    // The funnel ends the field it narrows (as every column's search): the filters open from what they narrow, and
    // View options' Filter… opens the same editor.
    const searchTrailing = React.useMemo(() => searchTrailingAccessory === undefined && filterMenu == null ? undefined : (
        <>
            {searchTrailingAccessory !== undefined ? (
                <View
                    testID="session-list-search-trailing-accessory"
                    pointerEvents="none"
                    accessibilityElementsHidden={true}
                    importantForAccessibility="no-hide-descendants"
                    style={styles.headerSearchTrailingAccessory}
                >
                    {searchTrailingAccessory}
                </View>
            ) : null}
            {filterMenu ?? null}
        </>
    ), [filterMenu, searchTrailingAccessory, styles.headerSearchTrailingAccessory]);
    const onSearchQueryChange = props.onSearchQueryChange;
    const search = React.useMemo(() => ({
        value: searchQuery,
        onChangeText: onSearchQueryChange,
        placeholder: searchPlaceholder,
        testID: 'session-list-search-input',
        // Behind its magnifier wherever the list is a column, not only in the shell's (a tablet's sidebar too).
        collapsible: true,
        // The filter menu opened from View options stands on the field its funnel ends.
        held: filterOpen,
        ...(searchTrailing === undefined ? {} : { trailing: searchTrailing }),
    }), [filterOpen, onSearchQueryChange, searchPlaceholder, searchQuery, searchTrailing]);

    const fallbackAnchor = React.useRef<View>(null);
    // The space's floating forms hang from the title, as on every other column; they portal, so they take no band.
    const titleControl = (
        <View ref={props.anchorRef ?? fallbackAnchor} collapsable={false} testID="session-list-head-anchor" style={styles.headAnchor}>
            {spaceChrome ? (
                <CollectionSpaceSwipeTitle track={spaceSwipeTrack}
                    previousLabel={props.spaceSwipe?.previousLabel ?? null} nextLabel={props.spaceSwipe?.nextLabel ?? null}>
                    {props.filterControl}
                </CollectionSpaceSwipeTitle>
            ) : props.filterControl}
            {props.overlays}
        </View>
    );
    // Only a visible strip takes the column's band; on a phone-width column it pages between spaces.
    const strip = spaceChrome && props.spacesStrip != null ? (
        <CollectionSpaceSwipeZone
            testID="session-list-space-swipe-zone"
            track={spaceSwipeTrack}
            enabled={props.spaceSwipe !== undefined && !isTablet}
            canPrevious={props.spaceSwipe?.canPrevious ?? false}
            canNext={props.spaceSwipe?.canNext ?? false}
            onCommit={handleSpaceSwipe}
        >
            <View testID="session-list-spaces-band">{props.spacesStrip}</View>
        </CollectionSpaceSwipeZone>
    ) : null;
    // Only a notice takes a line under the band.
    const stripLines = props.spaceNotice ?? null;
    const searching = trimmedQuery.length > 0;
    const summaryShown = props.filterSummary !== undefined && !runs && !spaceChrome;
    const chipsShown = props.filterChips !== undefined && props.filterChips.length > 0 && !runs && !spaceChrome;
    const tokensShown = (spaceChrome || runs) && props.filterTokens != null;
    const conditionsShown = props.organizeBar != null || summaryShown || chipsShown || tokensShown
        || (searching && (Boolean(searchScopeLabel) || searchStatus !== undefined || onSearchEverything !== undefined));
    const conditions = !conditionsShown ? null : (
        <>
            {props.organizeBar ?? null}
            {props.filterSummary && !runs && !spaceChrome ? (
                <View testID="session-list-filter-summary" style={styles.searchChromeStatusRow}>
                    <Text style={styles.searchChromeStatusText}>{props.filterSummary.label}</Text>
                    {resetControl}
                </View>
            ) : null}
            {props.filterChips && props.filterChips.length > 0 && !runs && !spaceChrome ? (
                <View testID="session-list-filter-chips" style={styles.searchChromeChipRow}>
                    {props.filterChips.map((filter) => <SelectionListFilterChip key={filter.id} filter={filter} />)}
                </View>
            ) : null}
            {spaceChrome || runs ? props.filterTokens : null}
            {searching ? <View style={styles.searchChromeColumnRows}>
                {searchScopeLabel ? (
                    <View testID="session-list-search-scope" accessibilityLiveRegion="polite" style={styles.searchChromeScopeRow}>
                        <Icon name="hard-drives" size={14} color={iconColor} />
                        <Text style={styles.searchChromeScopeText}>{searchScopeLabel}</Text>
                    </View>
                ) : null}
                {searchStatus ? (
                    <View
                        testID="session-list-search-status"
                        accessibilityLiveRegion="polite"
                        role={Platform.OS === 'web' ? 'status' : undefined}
                        style={styles.searchChromeStatusRow}
                    >
                        <Text style={styles.searchChromeStatusText}>{searchStatus.message}</Text>
                        {searchStatus.onRetry ? (
                            <HappierPressable
                                testID="session-list-search-retry"
                                accessibilityRole="button"
                                accessibilityLabel={t('common.retry')}
                                onPress={handleRetrySearch}
                                style={styles.searchChromeStatusRetry}
                            >
                                <Text style={styles.searchChromeStatusRetryText}>{t('common.retry')}</Text>
                            </HappierPressable>
                        ) : null}
                    </View>
                ) : null}
                {onSearchEverything ? (
                    <HappierPressable
                        testID="session-list-search-everything"
                        accessibilityRole="button"
                        accessibilityLabel={t('sessionsList.searchEverythingFor', { query: trimmedQuery })}
                        onPress={handleSearchEverything}
                        hitReach={{ top: 4, bottom: 4 }}
                        style={styles.searchChromeEscalationRow}
                    >
                        <Icon name="magnifying-glass" size={14} color={iconColor} />
                        <Text style={styles.searchChromeEscalationText}>
                            {t('sessionsList.searchEverythingFor', { query: trimmedQuery })}
                        </Text>
                    </HappierPressable>
                ) : null}
            </View> : null}
        </>
    );
    const viewOptions = runs ? resetControl : (
        <SessionListViewOptionsButton
            rowLayout={props.rowLayout}
            onOpenFilter={props.filterButton?.onOpen}
            placement="bottom"
            serverId={props.organizationServerId}
        />
    );
    return (
        <CollectionList
            testID="session-list-search-chrome"
            titleControl={titleControl}
            search={search}
            viewOptions={viewOptions}
            create={runs ? null : newSessionCreate}
            strip={strip}
            stripLines={stripLines}
            conditions={conditions}
            scrollContent={props.children ?? null}
        />
    );
});
