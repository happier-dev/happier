import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { HAPPIER_COLLECTION_LIST_METRICS, joinHappierFacts } from '@happier-dev/plugin-ui/presentation';

import { ToolbarButton } from '@/components/ui/buttons/ToolbarButton';
import { EmptyState, type EmptyStatePrimaryAction } from '@/components/ui/empty/EmptyState';
import { WorkflowEventMark } from './WorkflowEventMark';
import { WorkflowPendingFolderEvents } from './WorkflowPendingFolderEvents';
import {
  CollectionNavigationRow,
  CollectionListGroupLabel,
  CollectionSkeletonRows,
  collectionListStyles,
} from '@/components/ui/lists/collection/CollectionList';
import { SegmentedTabBar } from '@/components/ui/navigation/SegmentedTabBar';
import { InlineStatus } from '@/components/ui/status/InlineStatus';
import { SurfaceFreshnessLine } from '@/components/ui/surfaces/SurfaceFreshnessLine';
import { NearViewportWindow } from '@/components/widgets/NearViewportWindow';
import { useSessionListRuntimeDeadlineNowMs } from '@/hooks/session/sessionListRuntimeClock';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { areServerAccountScopesEqual, serverAccountScopeKeySuffix, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { useSessionContentDemand } from '@/sync/domains/session/useSessionContentDemand';
import { useWorkflowActivityFeed } from '@/sync/domains/workflows/useWorkflowActivityFeed';
import type { WorkflowActivityProjection } from '@/sync/engine/workflows/workflowActivityProjection';
import { buildSessionListDateGroups, startOfNextLocalDayMs } from '@/sync/domains/session/listing/sessionListDateGroups';
import { useActiveServerAccountScopeLifetime } from '@/sync/store/hooks';
import { formatAsOfTime } from '@/utils/time/formatAsOfTime';
import {
  formatRelativeTimeShort,
  readRelativeTimeShortRefreshAtMs,
} from '@/utils/time/formatShortRelativeTime';
import { t } from '@/text';

import {
  matchesWorkflowEventFilter,
  buildWorkflowEventFilterTabs,
  readWorkflowEventSessionId,
  readWorkflowEventWorkflowRunId,
  type WorkflowEventFilter,
} from './workflowEventFacts';
import {
  useWorkflowEventFact,
  useWorkflowEventPresentation,
} from './useWorkflowEventPresentation';
import { useWorkflowEventSourceTitles } from './useWorkflowEventSourceTitles';

export type WorkflowEventsFeed = ReturnType<typeof useWorkflowActivityFeed>;

/**
 * The one Events feed for the mounted Account (D11): the Workflows column's Events view, the main pane's event
 * detail and the editor's Live events companion all borrow the same source and projection while presented.
 */
export function useWorkflowEventsFeed(
  active: boolean,
): Readonly<{ feed: WorkflowEventsFeed; scope: ServerAccountScope | null }> {
  const lifetime = useActiveServerAccountScopeLifetime();
  const feed = useWorkflowActivityFeed({ lifetime, active });
  return { feed, scope: lifetime?.scope ?? null };
}

/**
 * What a feed without a row to show is: `unreachable` (the listening line presents the failure and its Retry), still
 * `loading`, or read and `empty`. The list and the main pane beside it both say this answer.
 */
export function readWorkflowEventsVacancy(feed: WorkflowEventsFeed): 'unreachable' | 'loading' | 'empty' {
  // With no retained page, the listening line presents the failure and its Retry.
  if (feed.keys.length === 0 && (feed.status === 'failed' || feed.status === 'offline'
    || (feed.retained === null && feed.historyError !== null))) return 'unreachable';
  // Listening with the retained page not read yet is still loading: "nothing yet" is said only once the
  // feed has its first page (DESIGN-ACCEPT-1 D9: a remounted feed read as empty while its page was in flight).
  if (feed.status === 'connecting'
    || (feed.status === 'live' && feed.retained === null)
    || (feed.listeningSince === null && feed.status !== 'failed' && feed.status !== 'offline')) return 'loading';
  return 'empty';
}

/** Whether the feed is listening, and since when: the truth behind an empty list (glance tier). */
export const WorkflowEventsListening = React.memo(
  function WorkflowEventsListening(
    props: Readonly<{
      status: WorkflowEventsFeed['status'];
      listeningSince: number | null;
      historyError: unknown;
      onRetry: () => void;
      testID: string;
    }>,
  ) {
    if (props.status === 'failed') {
      return (
        <SurfaceFreshnessLine
          testID={`${props.testID}:failed`}
          tone="warning"
          reason={t('workflows.events.failed')}
          action={{ label: t('workflows.retry'), onPress: props.onRetry }}
        />
      );
    }
    if (props.historyError !== null) {
      return (
        <SurfaceFreshnessLine
          testID={`${props.testID}:history-failed`}
          tone="warning"
          reason={t('workflows.events.historyFailed')}
          action={{ label: t('workflows.retry'), onPress: props.onRetry }}
        />
      );
    }
    const label =
      props.status === 'offline'
        ? t('workflows.events.paused')
        : props.status === 'live' && props.listeningSince !== null
          ? t('workflows.events.listeningSince', {
              time: formatAsOfTime(props.listeningSince),
            })
          : t('workflows.events.connecting');
    const tone =
      props.status === 'offline'
        ? 'warning'
        : props.status === 'live'
          ? 'success'
          : 'muted';
    return (
      <View testID={`${props.testID}:${props.status}`} style={styles.listening}>
        <InlineStatus
          tone={tone}
          label={label}
          pulsing={props.status === 'connecting'}
        />
      </View>
    );
  },
);

/** Which kinds show, as whole pills; the ones that do not fit move behind More, never cut at the edge. */
export const WorkflowEventsFilters = React.memo(function WorkflowEventsFilters(
  props: Readonly<{
    projection: WorkflowActivityProjection;
    keys: readonly string[];
    value: WorkflowEventFilter;
    onChange: (filter: WorkflowEventFilter) => void;
    testID: string;
  }>,
) {
  const { keys, projection } = props;
  const counts = React.useMemo(() => {
    const next: Record<WorkflowEventFilter, number> = {
      all: keys.length,
      session: 0,
      machine: 0,
      run: 0,
    };
    for (const key of keys) {
      const kind = projection.getRow(key)?.kind;
      if (kind === 'session' || kind === 'machine' || kind === 'run') next[kind] += 1;
    }
    return next;
  }, [keys, projection]);
  const tabs = React.useMemo(() => buildWorkflowEventFilterTabs(counts), [counts]);
  return (
    <View style={styles.filters}>
      <SegmentedTabBar<WorkflowEventFilter>
        testIDPrefix={props.testID}
        accessibilityLabel={t('workflows.events.filtersAccessibility')}
        presentation="pills"
        compact
        segmentSizing="content"
        tabs={tabs}
        activeTabId={props.value}
        onSelectTab={props.onChange}
        overflow={{
          preserveCounts: true,
          label: t('workflows.events.more'),
          testID: `${props.testID}:more`,
        }}
      />
    </View>
  );
});

/**
 * The feed's rows (scan tier): the shipped column row anatomy — the fact's mark, what happened, what it is about,
 * and how long ago, or the amber mark while it needs you. Each row reads its own fact; only rows near the
 * viewport are built.
 */
export function WorkflowEventsRows(props: React.ComponentProps<typeof ScopedWorkflowEventsRows>) {
  // A newly active Account starts with its own mounted row membership.
  return <ScopedWorkflowEventsRows key={props.scope ? serverAccountScopeKeySuffix(props.scope) : ''} {...props} />;
}

const ScopedWorkflowEventsRows = React.memo(function ScopedWorkflowEventsRows(
  props: Readonly<{
    feed: WorkflowEventsFeed;
    scope: ServerAccountScope | null;
    filter: WorkflowEventFilter;
    selectedKey: string | null;
    onSelect: (key: string) => void;
    hrefForKey?: (key: string) => string | null;
    surface: 'plane' | 'page';
    active: boolean;
    testID: string;
    emptyAction?: EmptyStatePrimaryAction;
    /** The companion expands a row in place; the column opens it in the main pane. */
    renderExpanded?: (key: string) => React.ReactNode;
  }>,
) {
  const { feed, filter } = props;
  const events = React.useMemo(() => feed.keys.flatMap(key => {
    const fact = feed.projection.getRow(key);
    return fact !== undefined && (filter === 'all' || matchesWorkflowEventFilter(fact, filter))
      ? [{ key, occurredAt: fact.occurredAt }]
      : [];
  }), [feed.keys, feed.projection, filter]);
  const eventRunIds = React.useMemo(() => {
    const byKey = new Map<string, string>();
    for (const { key } of events) {
      const runId = readWorkflowEventWorkflowRunId(feed.projection.getRow(key));
      if (runId !== null) byKey.set(key, runId);
    }
    return byKey;
  }, [events, feed.projection]);
  const runIds = React.useMemo(() => [...new Set(eventRunIds.values())], [eventRunIds]);
  const sourceTitles = useWorkflowEventSourceTitles(runIds, feed.retained?.runs, props.scope, props.active);
  const nowMs = useSessionListRuntimeDeadlineNowMs(startOfNextLocalDayMs, props.active && events.length > 0);
  const groups = React.useMemo(() => buildSessionListDateGroups({
    items: events, readMeaningfulActivityAt: event => event.occurredAt, nowMs,
  }), [events, nowMs]);
  const lifetime = useActiveServerAccountScopeLifetime();
  const serverId = props.scope?.serverId;
  const [visibleSessionCountsRef] = React.useState<{ current: Map<string, number> }>(() => ({ current: new Map() }));
  const [visibleSessionIds, setVisibleSessionIds] = React.useState<readonly string[]>(() => []);
  const retainSession = React.useCallback((sessionId: string) => {
    const counts = visibleSessionCountsRef.current;
    const prev = counts.get(sessionId) ?? 0;
    counts.set(sessionId, prev + 1);
    if (prev === 0) {
      setVisibleSessionIds([...counts.keys()].sort());
    }
    return () => {
      const current = counts.get(sessionId);
      if (current === undefined) return;
      if (current <= 1) {
        counts.delete(sessionId);
        setVisibleSessionIds([...counts.keys()].sort());
      } else {
        counts.set(sessionId, current - 1);
      }
    };
  }, []);
  const sessionAddresses = React.useMemo(() => serverId && visibleSessionIds.length > 0
    ? visibleSessionIds.map(sessionId => ({ serverId, sessionId }))
    : [], [serverId, visibleSessionIds]);
  useSessionContentDemand(sessionAddresses, {
    tag: 'workflow-events-session-display',
    hydrate: 'unsettled',
    contentDemand: 'list-display',
    active: props.active && areServerAccountScopesEqual(props.scope, lifetime?.scope),
  });
  const rowHeight = HAPPIER_COLLECTION_LIST_METRICS.rowMinHeight;
  const onSelect = useEventCallback(props.onSelect);
  const { active, hrefForKey, renderExpanded, scope, selectedKey, surface, testID } = props;
  // Keep the windows as siblings so a change of day leaves existing rows mounted.
  const windows = React.useMemo(() => {
    let top = 0;
    return groups.flatMap(({ dateKey, title, items }, index) => {
      const { groupLabelFirstPaddingTop, groupLabelHeight, groupLabelPaddingTop } = HAPPIER_COLLECTION_LIST_METRICS;
      top += groupLabelHeight + (index === 0 ? groupLabelFirstPaddingTop : groupLabelPaddingTop);
      const heading = <CollectionListGroupLabel key={`day:${dateKey}`} title={title} first={index === 0} />;
      const rows = items.map(({ key }) => {
        const estimatedTop = top;
        top += rowHeight;
        return (
          <WorkflowEventWindow
            key={key}
            eventKey={key}
            href={hrefForKey?.(key) ?? null}
            estimatedTop={estimatedTop}
            rowHeight={rowHeight}
            projection={feed.projection}
            retainSession={retainSession}
            scope={scope}
            sourceTitle={sourceTitles.get(eventRunIds.get(key) ?? '') ?? null}
            surface={surface}
            selected={key === selectedKey}
            onSelect={onSelect}
            active={active}
            testID={testID}
            renderExpanded={key === selectedKey ? renderExpanded : undefined}
          />
        );
      });
      return [heading, ...rows];
    });
  }, [active, eventRunIds, feed.projection, groups, hrefForKey, onSelect, renderExpanded, retainSession, rowHeight, scope, selectedKey, sourceTitles, surface, testID]);
  const onLoadMore = useEventCallback(() => {
    void feed.loadMore();
  });
  const continuation = feed.hasMore ? (
    <View style={styles.loadMore}>
      <ToolbarButton
        testID={`${props.testID}:load-more`}
        label={t(feed.loadMoreError !== null ? 'workflows.retry' : 'workflows.events.loadMore')}
        busy={feed.loadingMore}
        disabled={feed.loadingMore}
        onPress={onLoadMore}
      />
    </View>
  ) : null;
  const vacancy = events.length === 0 ? readWorkflowEventsVacancy(feed) : null;
  const empty = vacancy === 'loading' ? <CollectionSkeletonRows count={5} /> : vacancy === 'empty' ? (
    <View style={collectionListStyles.stateLine}>
      <EmptyState
        testID={`${props.testID}:empty`}
        layout="line"
        title={feed.keys.length === 0 ? t('workflows.events.empty') : t('workflows.events.emptyFiltered')}
        primaryAction={feed.keys.length === 0 ? props.emptyAction : undefined}
      />
    </View>
  ) : null;
  const pending = active && lifetime && areServerAccountScopesEqual(scope, lifetime.scope)
    && filter === 'all';
  return (
    <>
      {pending ? <WorkflowPendingFolderEvents lifetime={lifetime} empty={empty} /> : empty}
      {windows}
      {vacancy !== 'unreachable' && vacancy !== 'loading' ? continuation : null}
    </>
  );
});

const WorkflowEventWindow = React.memo(function WorkflowEventWindow(
  props: Readonly<{
    eventKey: string;
    href?: string | null;
    estimatedTop: number;
    rowHeight: number;
    projection: WorkflowActivityProjection;
    retainSession: (sessionId: string) => () => void;
    scope: ServerAccountScope | null;
    sourceTitle: string | null;
    surface: 'plane' | 'page';
    selected: boolean;
    onSelect: (key: string) => void;
    active: boolean;
    testID: string;
    renderExpanded?: (key: string) => React.ReactNode;
  }>,
) {
  const expanded = props.selected && props.renderExpanded !== undefined;
  return (
    <NearViewportWindow
      id={props.eventKey}
      testID={`${props.testID}:window:${props.eventKey}`}
      pinned={props.selected}
      estimatedTop={props.estimatedTop}
      estimatedHeight={props.rowHeight}
    >
      {/* An expanded event is one card: the row and what it discloses share one selection fill, on the rows'
          gutter (lab companion-v-open). The wrapper stays mounted either way so the row never remounts. */}
      <View
        style={expanded ? styles.expandedCard : null}
        testID={expanded ? `${props.testID}:card:${props.eventKey}` : undefined}
      >
        <View style={expanded ? styles.expandedCardContent : null}>
          <WorkflowEventRow
            projection={props.projection}
            retainSession={props.retainSession}
            eventKey={props.eventKey}
            href={props.href}
            scope={props.scope}
            sourceTitle={props.sourceTitle}
            surface={props.surface}
            selected={props.selected}
            selectedFill={!expanded}
            onSelect={props.onSelect}
            active={props.active}
            testID={props.testID}
          />
          {expanded ? props.renderExpanded!(props.eventKey) : null}
        </View>
      </View>
    </NearViewportWindow>
  );
});

const WorkflowEventRow = React.memo(function WorkflowEventRow(
  props: Readonly<{
    projection: WorkflowActivityProjection;
    retainSession: (sessionId: string) => () => void;
    eventKey: string;
    href?: string | null;
    scope: ServerAccountScope | null;
    sourceTitle: string | null;
    surface: 'plane' | 'page';
    selected: boolean;
    /** False while its card draws the selection around it and its detail. */
    selectedFill: boolean;
    onSelect: (key: string) => void;
    active: boolean;
    testID: string;
  }>,
) {
  const fact = useWorkflowEventFact(props.projection, props.eventKey);
  const sessionId = readWorkflowEventSessionId(fact);
  const { retainSession } = props;
  React.useEffect(() => sessionId === null ? undefined : retainSession(sessionId), [retainSession, sessionId]);
  const presentation = useWorkflowEventPresentation(fact, props.scope, undefined, props.active, false, null, props.sourceTitle);
  const occurredAt = fact?.occurredAt ?? null;
  const readNextRefresh = React.useCallback(
    (nowMs: number) =>
      occurredAt === null
        ? null
        : readRelativeTimeShortRefreshAtMs(occurredAt, nowMs),
    [occurredAt],
  );
  const nowMs = useSessionListRuntimeDeadlineNowMs(
    readNextRefresh,
    props.active && occurredAt !== null,
  );
  const { onSelect, eventKey } = props;
  const onPress = React.useCallback(
    () => onSelect(eventKey),
    [onSelect, eventKey],
  );
  if (presentation === null || occurredAt === null) return null;
  return (
    <CollectionNavigationRow
      {...(props.href ? { href: props.href } : {})}
      testID={`${props.testID}:row:${props.eventKey}`}
      surface={props.surface}
      // A long subject would cut its verb off in a column ("NLDW3-5-36-33 · 9eee we…"): the row names the subject and
      // its line leads with what happened ("went offline · 8:08 PM"), so both stay readable at every width.
      title={presentation.rowTitle?.subject ?? presentation.title}
      {...(presentation.rowTitle
        ? { subtitle: joinHappierFacts(presentation.rowTitle.verb, presentation.subtitle) }
        : presentation.subtitle === null ? {} : { subtitle: presentation.subtitle })}
      icon={<WorkflowEventMark presentation={presentation} />}
      detail={formatRelativeTimeShort(occurredAt, nowMs)}
      needsYou={presentation.needsYou}
      {...(presentation.needsYou
        ? {
            status: (
              <InlineStatus
                tone="attention"
                label={t('workflows.destination.sections.needsYou')}
              />
            ),
          }
        : {})}
      selected={props.selected}
      {...(props.selectedFill ? {} : { selectedFill: false })}
      onPress={onPress}
    />
  );
});

const styles = StyleSheet.create((theme) => ({
  // The selected row's chip, grown to hold its detail: the rows' gutter and radius, the selection fill.
  expandedCard: {
    marginHorizontal: HAPPIER_COLLECTION_LIST_METRICS.rowInset,
    borderRadius: HAPPIER_COLLECTION_LIST_METRICS.rowRadius,
    backgroundColor: theme.colors.surface.selected,
  },
  // Inside the card the row and its detail keep their usual geometry, so the title stays on the list's text edge.
  expandedCardContent: {
    marginHorizontal: -HAPPIER_COLLECTION_LIST_METRICS.rowInset,
  },
  listening: {
    flexDirection: 'row',
    alignItems: 'center',
    minWidth: 0,
    flexShrink: 1,
  },
  filters: { minWidth: 0 },
  loadMore: {
    paddingHorizontal: HAPPIER_COLLECTION_LIST_METRICS.contentInset,
    paddingVertical: theme.space.s8,
    alignItems: 'flex-start',
  },
}));
