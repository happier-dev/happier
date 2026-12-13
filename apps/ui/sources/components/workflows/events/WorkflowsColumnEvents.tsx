import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { HAPPIER_PAGE_METRICS } from '@happier-dev/plugin-ui/presentation';
import { getWorkflowStarterExamplesV1 } from '@happier-dev/protocol/workflows/builtins/examples';

import {
  usePathname,
  useRouter,
} from '@/components/appShell/workspace/destinationRoute';
import { PageFrame } from '@/components/ui/layout/PageFrame';
import { ItemList } from '@/components/ui/lists/ItemList';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { prepareWorkflowSentenceEditorEntry } from '@/components/workflows/authoring/workflowSentenceAuthoring';
import {
  createWorkflowEventRoute,
  isWorkflowEventsPath,
  WORKFLOWS_EVENTS_ROUTE,
} from '@/components/workflows/workflowsRoutes';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { areServerAccountScopesEqual, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { t, tLoose } from '@/text';

import {
  WorkflowEventsFilters,
  WorkflowEventsListening,
  WorkflowEventsRows,
  useWorkflowEventsFeed,
  type WorkflowEventsFeed,
} from './WorkflowEventsList';
import type { WorkflowEventFilter } from './workflowEventFacts';
import { useWorkflowEventsFilter } from './workflowEventsFilter';

export { isWorkflowEventsPath };

function readOpenWorkflowEventKey(pathname: string): string | null {
  if (!pathname.startsWith(`${WORKFLOWS_EVENTS_ROUTE}/`)) return null;
  const segment = pathname.slice(WORKFLOWS_EVENTS_ROUTE.length + 1);
  try {
    return segment.length > 0 ? decodeURIComponent(segment) : null;
  } catch {
    return null;
  }
}

/** The Workflows column's Events view state: one feed, borrowed only while the view is presented, and its filter. */
export function useWorkflowsColumnEvents(active: boolean) {
  const { feed, scope } = useWorkflowEventsFeed(active);
  const { filter, setFilter } = useWorkflowEventsFilter();
  return React.useMemo(
    () => ({ feed, scope, filter, setFilter }),
    [feed, scope, filter],
  );
}
export type WorkflowsColumnEventsState = ReturnType<
  typeof useWorkflowsColumnEvents
>;

/** "Listening since 14:02": its own line under the view switch, above the kind pills. */
export function WorkflowsColumnEventsListening(
  props: Readonly<{ state: WorkflowsColumnEventsState }>,
) {
  const { feed } = props.state;
  return (
    <WorkflowEventsListening
      testID="workflows-column:events:listening"
      status={feed.status}
      listeningSince={feed.listeningSince}
      historyError={feed.historyError}
      onRetry={feed.retry}
    />
  );
}

/** The kind pills under the listening line. */
export function WorkflowsColumnEventsFilters(
  props: Readonly<{ state: WorkflowsColumnEventsState }>,
) {
  const { feed, filter, setFilter } = props.state;
  return (
    <View style={styles.filters}>
      <WorkflowEventsFilters
        testID="workflows-column:events:filter"
        projection={feed.projection}
        keys={feed.keys}
        value={filter}
        onChange={setFilter}
      />
    </View>
  );
}

/** The column's Events rows; a row opens the event in the main pane (or pushes it on a phone). */
export const WorkflowsColumnEventsRows = React.memo(
  function WorkflowsColumnEventsRows(
    props: Readonly<{
      feed: WorkflowEventsFeed;
      scope: ServerAccountScope | null;
      filter: WorkflowEventFilter;
      surface: 'plane' | 'page';
      active: boolean;
    }>,
  ) {
    const router = useRouter();
    const selectedKey = readOpenWorkflowEventKey(usePathname());
    const onSelect = useEventCallback((key: string) => {
      router.push(createWorkflowEventRoute(key) as never);
    });
    const watchFolder = useEventCallback(() => {
      const lifetime = captureActiveServerAccountScopeLifetime();
      if (!lifetime || !areServerAccountScopesEqual(props.scope, lifetime.scope)) return;
      const starter = getWorkflowStarterExamplesV1().find(example => example.key === 'summarize-arrived-file');
      if (!starter?.eventSeed) return;
      const route = prepareWorkflowSentenceEditorEntry({ name: tLoose(starter.titleKey), definition: starter.definition,
        description: tLoose(starter.descriptionKey), eventSeed: starter.eventSeed }, lifetime);
      if (route) router.push(route as never);
    });
    return (
      <WorkflowEventsRows
        testID="workflows-column:events"
        feed={props.feed}
        scope={props.scope}
        filter={props.filter}
        selectedKey={selectedKey}
        onSelect={onSelect}
        hrefForKey={createWorkflowEventRoute}
        surface={props.surface}
        active={props.active}
        emptyAction={props.active && props.scope ? { testID: 'workflows-column:events:watch-folder',
          label: t('workflows.triggers.guided.starter.folderWatch'), onPress: watchFolder } : undefined}
      />
    );
  },
);

/** The Workflows column's Events panel, lazy-loaded when Events is selected. */
export const WorkflowsColumnEventsPanel = React.memo(function WorkflowsColumnEventsPanel(props: Readonly<{
  active: boolean;
  surface: 'plane' | 'page';
  onChrome: (view: 'events', chrome: Readonly<{ search: null; conditionsHead: React.ReactNode }>) => void;
}>) {
  const presented = useLayoutPresentationActive();
  const events = useWorkflowsColumnEvents(presented && props.active);
  const chrome = React.useMemo(() => ({
    search: null,
    conditionsHead: (
      <View style={styles.eventsHead}>
        <WorkflowsColumnEventsListening state={events} />
        <WorkflowsColumnEventsFilters state={events} />
      </View>
    ),
  }), [events]);
  React.useLayoutEffect(() => {
    if (props.active) props.onChrome('events', chrome);
  }, [chrome, props.active, props.onChrome]);
  return <ItemList presentation="grouped" style={styles.list}>
    <WorkflowsColumnEventsRows feed={events.feed} scope={events.scope} filter={events.filter} surface={props.surface}
      active={presented && props.active} />
  </ItemList>;
});

/**
 * The Events view as the destination's body: the listening line and chips, then the rows. One component for the wide
 * page and a phone's main screen, so a width crossing keeps the kind filter and the list's scroll. The wide page draws
 * the head on the page's edge; a phone passes `onHead` and its main-screen header carries the head instead.
 */
export const WorkflowsColumnEventsPage = React.memo(function WorkflowsColumnEventsPage(props: Readonly<{
  active: boolean;
  onHead?: (head: React.ReactNode) => void;
}>) {
  const { active, onHead } = props;
  const presented = useLayoutPresentationActive();
  const events = useWorkflowsColumnEvents(presented && active);
  const inHeader = onHead !== undefined;
  const head = React.useMemo(() => (
    <View style={inHeader ? styles.eventsHead : styles.eventsPageHead}>
      <WorkflowsColumnEventsListening state={events} />
      <WorkflowsColumnEventsFilters state={events} />
    </View>
  ), [events, inHeader]);
  React.useLayoutEffect(() => {
    if (active) onHead?.(head);
  }, [head, active, onHead]);
  return <PageFrame column="wide" content="column" style={styles.pageRuns}>
    {inHeader ? null : head}
    <ItemList presentation="grouped" style={styles.list}>
      <WorkflowsColumnEventsRows feed={events.feed} scope={events.scope} filter={events.filter} surface="page" active={presented && active} />
    </ItemList>
  </PageFrame>;
});

const styles = StyleSheet.create((theme) => ({
  filters: { paddingBottom: theme.space.s4 },
  eventsHead: { gap: theme.space.s4, paddingTop: theme.space.s4 },
  eventsPageHead: { paddingHorizontal: HAPPIER_PAGE_METRICS.sheetInsetPx, paddingTop: theme.space.s12, gap: theme.space.s4 },
  pageRuns: { flex: 1, paddingBottom: 0 },
  list: { backgroundColor: 'transparent' },
}));
