import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { HomeReachabilityGate, useFailureExplainedByUnreachableHome } from '@/components/navigation/connectionStatus/HomeReachabilityGate';
import { markLaunchDestinationBodyMounted } from '@/boot/launchCurtain';
import { usePhoneTabNavRow } from '@/components/navigation/shell/phoneTabNavRow';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { resolveHomeDisplayLabel } from '@/components/settings/server/homeDisplayName';
import { EmptyState } from '@/components/ui/empty/EmptyState';
import { getServerProfileById } from '@/sync/domains/server/serverProfiles';
import { t, type TranslationKey } from '@/text';

import type { SessionListQueryPresentation } from '@/sync/domains/session/listing/sessionListIndexPresentation';
import type { SessionListViewContext, SessionListViewFilters } from './search/sessionListViewFilters';
import {
    hasSessionListHomeSelectionGap,
    resolveSessionListViewEmptyState,
    sessionListSubjectCopyKey,
    type SessionListViewEmptyStateAction,
} from './sessionListViewEmptyStateModel';
import { SessionListSidebarSkeletonRows, SessionListSkeletonRows } from './SessionListSkeletonRows';

const NO_HOMES: readonly string[] = Object.freeze([]);

const stylesheet = StyleSheet.create(() => ({
    line: {
        width: '100%',
    },
}));

type SessionListViewEmptyStateProps = Readonly<{
    source?: Readonly<{ id: string; label: string; title?: string; retryable?: boolean }>;
    rowHeight?: number;
    presentation: SessionListQueryPresentation;
    visibleSessionCount: number;
    selectedHomeServerIds?: readonly string[];
    filters: SessionListViewFilters;
    defaults: SessionListViewFilters;
    viewContext: SessionListViewContext;
    includeInactive: boolean;
    hasHiddenInactiveSessions: boolean;
    emptySpaceName?: string | null;
    onRetry: () => void;
    onLoadMore: () => void;
    onClearFilters: () => void;
    onBrowseAllAccessible: () => void;
    onShowInactive: () => void;
}>;

function resolveAction(
    action: SessionListViewEmptyStateAction | null,
    props: SessionListViewEmptyStateProps,
): Readonly<{ titleKey: TranslationKey; onPress: () => void }> | null {
    if (action === 'retry') return props.source?.retryable === false ? null : { titleKey: 'common.retry', onPress: props.onRetry };
    if (action === 'load_more') return { titleKey: props.source ? 'common.loadMore'
        : sessionListSubjectCopyKey('sessionsList.querySearchOlder', props.filters.show), onPress: props.onLoadMore };
    if (action === 'clear_filters') return { titleKey: 'sessionsList.filtersClear', onPress: props.onClearFilters };
    if (action === 'browse_all_accessible') {
        return { titleKey: sessionListSubjectCopyKey('sessionsList.queryBrowseAllAccessible', props.filters.show), onPress: props.onBrowseAllAccessible };
    }
    if (action === 'show_inactive') return { titleKey: 'sessionsList.filterClearOne', onPress: props.onShowInactive };
    return null;
}

/**
 * The session list's query state, said in the list's own voice: skeleton rows while the first page
 * loads, otherwise one quiet line on the rows' edge ("Nothing in My work · Show all sessions",
 * "Couldn't refresh · Retry") through the one empty-state owner. A rail never gets a page-size state
 * with a glyph and a full-width button. Partial coverage keeps its repair guidance visible;
 * other longer descriptions stay the line's accessible hint.
 */
export const SessionListViewEmptyState = React.memo((props: SessionListViewEmptyStateProps) => {
    const styles = stylesheet;
    const model = resolveSessionListViewEmptyState({ ...props, sourceScopeFixed: props.source !== undefined });
    const phoneTabShell = usePhoneTabNavRow() !== null;
    const presented = useLayoutPresentationActive();
    const failed = props.presentation.kind === 'partial' || props.presentation.kind === 'error';
    const homeSelectionGap = hasSessionListHomeSelectionGap(props.presentation);
    const canShowHomeRecovery = !props.source && !homeSelectionGap && props.presentation.kind !== 'initial_loading'
        && (failed || props.visibleSessionCount === 0);
    const homeUnreachable = useFailureExplainedByUnreachableHome(
        canShowHomeRecovery ? props.selectedHomeServerIds ?? NO_HOMES : NO_HOMES,
    );
    if (props.presentation.kind === 'initial_loading') {
        // A Home that does not answer ends the wait with "Can't reach {Home}. Retry".
        return <HomeReachabilityGate variant="line" relevantServerIds={props.selectedHomeServerIds}
            onUnavailable={phoneTabShell && presented ? markLaunchDestinationBodyMounted : undefined}>
            {props.rowHeight === undefined ? <SessionListSidebarSkeletonRows /> : <SessionListSkeletonRows rowHeight={props.rowHeight} />}
        </HomeReachabilityGate>;
    }
    // An empty cached result can still read as ready when its only Home stops answering.
    // Kept rows already have the list's reachability line.
    const reachabilityLine = homeUnreachable && props.visibleSessionCount === 0
        ? <HomeReachabilityGate variant="line" relevantServerIds={props.selectedHomeServerIds}>{null}</HomeReachabilityGate>
        : null;
    if (model.mode === 'none') return reachabilityLine;
    // The local query can still reveal cached rows while the Home is unreachable.
    const hasLocalRecovery = model.action === 'clear_filters' || model.action === 'show_inactive' || model.action === 'browse_all_accessible';
    if (homeUnreachable && !hasLocalRecovery) return reachabilityLine;

    const action = resolveAction(model.action, props);
    const label = action ? t(action.titleKey) : null;
    const title = props.source?.title ?? ('titleParams' in model ? t(model.titleKey, model.titleParams) : t(model.titleKey));
    const affectedHomes = !props.source && props.presentation.kind === 'partial'
        ? props.presentation.unavailableHomes
            .filter(home => homeSelectionGap ? home.reason === 'not_selected'
                : model.action === 'retry' && (home.reason === 'offline' || home.reason === 'error'))
            .map(({ serverId }) => resolveHomeDisplayLabel(getServerProfileById(serverId), serverId))
        : [];
    const lineTitle = [...(props.source ? [props.source.label] : affectedHomes), title].join(' · ');
    const description = model.descriptionKey ? t(model.descriptionKey) : undefined;
    const showDescription = props.presentation.kind === 'partial';

    const queryLine = (
        <View
            accessibilityLiveRegion="polite"
            accessibilityHint={showDescription ? undefined : description}
            style={styles.line}
            testID={props.source?.id ?? (model.mode === 'status' ? 'session-list-query-status' : 'session-list-query-empty-state')}
        >
            <EmptyState
                layout="line"
                titleTestID="session-list-query-empty-title"
                title={lineTitle}
                subtitle={showDescription ? description : undefined}
                primaryAction={action && label ? {
                    label,
                    onPress: action.onPress,
                    testID: `session-list-query-action:${model.action}`,
                } : undefined}
            />
        </View>
    );
    return <>{reachabilityLine}{queryLine}</>;
});

SessionListViewEmptyState.displayName = 'SessionListViewEmptyState';
