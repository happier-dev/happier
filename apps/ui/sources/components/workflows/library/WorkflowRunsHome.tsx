import { formatWithCachedDateTimeFormatter } from '@/utils/datetime/cachedIntlFormatters';
import * as React from 'react';
import { View, type ScrollView } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import {
  HostCollection as Collection,
  useHappierCollection,
  type CollectionAnatomy,
  type CollectionField,
} from '@happier-dev/plugin-ui';
import { HAPPIER_PAGE_METRICS } from '@happier-dev/plugin-ui/presentation';

import {
  useIsFocused,
  useLocalSearchParams,
  useRouter,
} from '@/components/appShell/workspace/destinationRoute';
import { useDestinationInstanceKey } from '@/components/appShell/workspace/destinationInstanceContext';
import type { CurrentUiContextHostCommand, CurrentUiContextMountedEnrichment, CurrentUiContextRevealTarget } from '@/components/appShell/currentUiContext/currentUiContextModel';
import { formatElapsedDuration } from '@/components/machines/durationWords';
import type { MainScreenHeader } from '@/components/navigation/shell/MainScreenHeader';
import { CompactSearchField } from '@/components/ui/forms/CompactSearchField';
import { EmptyState } from '@/components/ui/empty/EmptyState';
import { PageHeader } from '@/components/ui/layout/PageHeader';
import { CoreCollectionScope } from '@/components/ui/lists/collection/CoreCollectionScope';
import { ItemList } from '@/components/ui/lists/ItemList';
import { PageContentColumn } from '@/components/ui/lists/PageContentColumn';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { StatusWord } from '@/components/ui/status/StatusPill';
import { Text } from '@/components/ui/text/Text';
import { usePageSurfaceStateSize } from '@/components/ui/surfaces/surfaceStateSize';
import { WorkflowRunsReadFailure } from './WorkflowRunsReadFailure';
import { WORK_STATUS_PILL_VARIANT } from '@/components/work/status/resolveWorkStatusTone';
import { WorkStatusGlyph } from '@/components/work/status/WorkStatusGlyph';
import { t, usePreferredLanguage } from '@/text';
import { WorkflowListExtensionDemand, WORKFLOW_RUNS_COLLECTION_ID } from './WorkflowListExtensionDemand';
import { WorkflowRunsViewGroupBy, WorkflowRunsViewMenu } from './WorkflowsViewMenu';
import { resolveWorkflowRunRowDetails, workflowRunRowDetailChoices } from './workflowLibraryCells';
import { useWorkflowRunComputerStart } from '../presentation/useWorkflowRunComputerStart';
import { CollectionColumnsMenuButton, collectionColumnsMenuColumns, useCollectionColumnsFit } from '@/components/ui/lists/collection/CollectionColumnsMenu';

import {
  useWorkflowRunCollection,
  useWorkflowRunCollectionHeader,
  type WorkflowRunCollection,
  type WorkflowRunCollectionRow,
} from './useWorkflowRunCollection';
import { WorkflowRunsNowForCollection } from './WorkflowRunsNowSections';
import { WorkflowCollectionSelection } from './WorkflowCollectionSelection';
import { SelectionActionBarReserve } from '@/components/ui/selection/SelectionActionBar';
import { useSessionListScrollRetention } from '@/components/sessions/shell/scroll/useSessionListScrollRetention';
import { serverAccountScopedResourceKey } from '@/sync/domains/scope/serverAccountScope';

/** How long a finished run took; a run still going has no "took" yet. */
export function readWorkflowRunTook(
  row: WorkflowRunCollectionRow,
): string | null {
  const summary = row.run.summary;
  if (summary?.finishedAt == null) return null;
  const ms = Date.parse(summary.finishedAt) - Date.parse(summary.createdAt);
  return Number.isFinite(ms) && ms >= 0 ? formatElapsedDuration(ms) : null;
}

/** The one word a Run's result reads as (a quiet outcome, else its status, else its filtered result): null when it has none. */
const readRunResultLabel = (row: WorkflowRunCollectionRow): string | null => row.quietOutcome ?? row.status?.word ?? row.result;

/** The Result cell owns the run's state: glyph and word, coloured only for needs you and failed (review 10). */
export const WorkflowRunResult = React.memo(function WorkflowRunResult(
  props: Readonly<{ row: WorkflowRunCollectionRow; serverId: string | null | undefined; testID?: string }>,
) {
  const { status } = props.row;
  const computerStart = useWorkflowRunComputerStart(props.serverId, props.row.run.summary, status !== null);
  const label = computerStart ?? readRunResultLabel(props.row);
  if (label === null) return null;
  const variant = WORK_STATUS_PILL_VARIANT[status?.tone ?? 'neutral'];
  return (
    <View style={styles.resultLine}>
      {status?.glyph ? <WorkStatusGlyph status={status} testIDSuffix={`run-result-${props.row.key}`} /> : null}
      <Text testID={props.testID} variant="meta" numberOfLines={1} style={[styles.resultWord, variant === 'neutral' && styles.result]}>
        {variant === 'neutral' ? label : <StatusWord variant={variant} label={label} />}
      </Text>
    </View>
  );
});

const readKey = (row: WorkflowRunCollectionRow) => row.key;

/** What a phone's Runs lend to the main-screen head: the title, the search, the View and the strip beneath them. */
export type WorkflowRunsPhoneChrome = Readonly<{
  titleControl: React.ReactNode;
  search: React.ComponentProps<typeof MainScreenHeader>['search'];
  viewMenu: React.ReactNode;
  strip: React.ReactNode;
  conditionRow: React.ReactNode;
  overlays: React.ReactNode;
}>;

/**
 * The Runs page for every viewport class (scene 8 Runs, D2): every run as one table grouped by Date, Project or
 * Workflow, with the run spaces, search and filters of the one `workflowRun` owner the sidebar reads too. No sections,
 * pins or cards: runs are history. One component and one list for each: beside the shell column it owns its title
 * (`titled`), under the Workflows page's own head it only adds the toolbar, and a phone passes `onChrome` so its
 * main-screen head carries the title, search and View. A width crossing changes the head and the Collection's own
 * table or list presentation, so the list keeps its scroll, selection and mounted rows.
 */
export const WorkflowRunsHome = React.memo(function WorkflowRunsHome(props: Readonly<{
  active?: boolean;
  titled?: boolean;
  onChrome?: (chrome: WorkflowRunsPhoneChrome) => void;
}>): React.ReactElement {
  const { active = true, titled = true, onChrome } = props;
  const focused = useIsFocused();
  const presented = useLayoutPresentationActive();
  const model = useWorkflowRunCollection(presented && active, focused && active);
  // A link to one Workflow's Runs narrows the list once; from then on the filter is the person's to change.
  const { workflow } = useLocalSearchParams<{ workflow?: string }>();
  const router = useRouter();
  const { selectNavigation } = model;
  const filterReady = model.binding.bound;
  const narrowedTo = React.useRef<string | undefined>(undefined);
  React.useEffect(() => {
    if (!workflow) narrowedTo.current = undefined;
    if (!workflow || narrowedTo.current === workflow || !filterReady || !active || !presented) return;
    narrowedTo.current = workflow;
    selectNavigation({ facet: 'workflows', key: workflow });
    router.setParams({ workflow: undefined });
  }, [active, filterReady, presented, router, selectNavigation, workflow]);
  const phone = onChrome !== undefined;
  const header = useWorkflowRunCollectionHeader(
    model,
    phone ? 'workflows-column-runs-space' : titled ? 'workflow-runs-space' : 'workflows-page-runs-space',
    phone ? undefined : 'section',
  );
  return (
    <>
      {/* A fixed slot ahead of the list: lending the chrome never moves the Collection among its siblings. */}
      {onChrome ? <WorkflowRunsPhoneChromeLender active={active} model={model} header={header} onChrome={onChrome} /> : null}
      <WorkflowRunsPage model={model} revealActive={focused && presented && active} head={phone ? undefined : (columnsMenu, now) => <>
        {titled ? (
          <PageHeader
            testID="workflow-runs:header"
            title={t('workflows.tabs.runs')}
            description={t('workflows.destination.history.description')}
          />
        ) : null}
        {now}
        {/* Scene 8's one toolbar: the run space and its search lead, the filters end the line. */}
        <View testID="workflow-runs:scope-line" style={styles.controlLine}>
          {header.titleControl}
          <CompactSearchField
            testID="workflow-runs:search"
            accessibilityLabel={t('workflows.destination.display.searchRuns')}
            placeholder={t('workflows.destination.display.searchRuns')}
            value={model.binding.searchQuery}
            onChangeText={model.setSearchQuery}
            style={styles.search}
          />
          <View style={styles.grow} />
          {header.filterButton}
          {columnsMenu}
        </View>
        <View style={styles.spaceStrip}>{header.strip}</View>
        {header.conditionRow ? (
          <View style={styles.spaceStrip}>{header.conditionRow}</View>
        ) : null}
        {header.overlays}
      </>} />
    </>
  );
});

/** A phone's Runs lend their head pieces to its main-screen header; this draws nothing itself. */
const WorkflowRunsPhoneChromeLender = React.memo(function WorkflowRunsPhoneChromeLender(props: Readonly<{
  active: boolean;
  model: WorkflowRunCollection;
  header: ReturnType<typeof useWorkflowRunCollectionHeader>;
  onChrome: (chrome: WorkflowRunsPhoneChrome) => void;
}>): null {
  const { active, model, onChrome } = props;
  const { titleControl, filterButton, openFilters, strip, conditionRow, overlays } = props.header;
  const searchQuery = model.binding.searchQuery;
  const setSearchQuery = model.setSearchQuery;
  const search = React.useMemo(
    () => ({
      value: searchQuery,
      onChangeText: setSearchQuery,
      placeholder: t('workflows.destination.display.searchRuns'),
      testID: 'workflows-runs-search',
      trailing: filterButton,
    }),
    [searchQuery, setSearchQuery, filterButton],
  );
  const { display, extensions } = model;
  const viewMenu = React.useMemo(
    () => (
      <WorkflowRunsViewMenu groupBy={display.groupBy} onGroupBy={display.setGroupBy} trigger="icon"
        rows={{ lines: display.lines, onLines: display.setLines,
          details: workflowRunRowDetailChoices(display.details, extensions.details), onDetail: display.setDetail }}
        onFilters={openFilters} testID="workflows-phone:runs-view" />
    ),
    [display.details, display.groupBy, display.lines, display.setDetail, display.setGroupBy, display.setLines, extensions.details, openFilters],
  );
  const chrome = React.useMemo<WorkflowRunsPhoneChrome>(
    () => ({ titleControl, search, viewMenu, strip, conditionRow, overlays }),
    [conditionRow, overlays, search, strip, titleControl, viewMenu],
  );
  React.useLayoutEffect(() => {
    if (active) onChrome(chrome);
  }, [active, chrome, onChrome]);
  return null;
});

/**
 * The Runs page list: the one Run collection as a page list, under the page's own head (the wide page's header and
 * toolbar) or a phone's main-screen head, which owns the title, search and View. A phone's Runs are a page, so they
 * take the page list's rows and group labels, as the Workflows index does (UI refinements 21:44Z, item 4).
 */
export function WorkflowRunsPage(props: Readonly<{
  model: WorkflowRunCollection;
  revealActive: boolean;
  /**
   * The wide page's head; it places the table's View menu (Group by, then Columns) in its toolbar and the page's "Now"
   * under its header. Without a head (a phone, whose main-screen head owns the title, search and View) "Now" leads.
   */
  head?: (columnsMenu: React.ReactNode, now: React.ReactNode) => React.ReactNode;
}>): React.ReactElement {
  const { model } = props;
  const tabId = useDestinationInstanceKey();
  const scroller = React.useRef<ScrollView>(null);
  const scope = model.runs.accountLifetime?.scope;
  const scrollRetention = useSessionListScrollRetention({
    retentionKey: scope ? serverAccountScopedResourceKey(scope, 'workflow-runs', tabId ?? '', model.binding.selectedSpaceId ?? '') : 'workflow-runs:unavailable',
    surfaceActive: props.revealActive && scope !== undefined,
    restoreOnContentSizeChange: true,
    scrollToOffset: ({ offset, animated }) => scroller.current?.scrollTo({ y: offset, animated }),
  });
  const failureSize = usePageSurfaceStateSize();
  // The page's "Now" (lab `queue:A:live`): who needs the person, then the fleet's slots, over the table's own rows.
  const nowSections = <WorkflowRunsNowForCollection model={model} />;
  const { lines } = model.display;
  const runDetails = React.useMemo(() => resolveWorkflowRunRowDetails(model.display.details), [model.display.details]);
  const { readPluginDetail } = model;
  const router = useRouter();
  const language = usePreferredLanguage();
  const rowsRef = React.useRef(model.rows);
  rowsRef.current = model.rows;
  const open = React.useCallback(
    (key: string | null) => {
      const row = rowsRef.current.find(candidate => candidate.key === key);
      if (row) router.push(row.route as never);
    },
    [router],
  );
  const collection = useHappierCollection<WorkflowRunCollectionRow>({
    selection: 'multiple',
    items: model.rows,
    keyOf: readKey,
    groups: model.groups,
    filter: model.filter,
    window: model.window,
    openKey: null,
    onOpenChange: open,
  });
  const { requestFocus } = collection.actions;
  const { sections } = collection;
  const commandHandlers = React.useRef({ requestFocus, open });
  type CommandPair = readonly [CurrentUiContextRevealTarget, CurrentUiContextHostCommand];
  const presentedCommands = React.useRef(new Map<string, CommandPair>());
  const context = React.useMemo(() => {
    const commandsByKey = new Map<string, CommandPair>();
    const commands: CurrentUiContextMountedEnrichment['commands'] = props.revealActive
      ? sections.flatMap(section => section.items.flatMap(row => {
        const key = row.key;
        const pair: CommandPair = presentedCommands.current.get(key) ?? [
          { kind: 'hostReveal', reveal: () => commandHandlers.current.requestFocus(key) },
          {
            kind: 'hostLocal',
            invoke: () => {
              commandHandlers.current.open(key);
              return { ok: true };
            },
          },
        ];
        commandsByKey.set(key, pair);
        const description = row.status?.word ?? row.result ?? undefined;
        return pair.map(command => ({ title: row.title, description, command }));
      }))
      : undefined;
    return { commandsByKey, commands };
  }, [props.revealActive, sections]);
  React.useLayoutEffect(() => {
    commandHandlers.current = { requestFocus, open };
    presentedCommands.current = context.commandsByKey;
  }, [requestFocus, open, context]);
  const anatomy =
    React.useMemo((): CollectionAnatomy<WorkflowRunCollectionRow> => {
      const formatTime = (at: number) => formatWithCachedDateTimeFormatter(at, undefined, { timeStyle: 'short' });
      const fields: CollectionField<WorkflowRunCollectionRow>[] = [
        {
          key: 'startedBy',
          title: t('workflows.destination.display.startedBy'),
          minWidth: 120,
          maxWidth: 200,
          priority: 3,
          render: (row) => row.startedBy,
        },
        {
          key: 'started',
          title: t('workflows.destination.columns.started'),
          minWidth: 72,
          priority: 4,
          render: (row) =>
            row.createdAt === undefined ? null : formatTime(row.createdAt),
        },
        {
          key: 'took',
          title: t('workflows.destination.columns.took'),
          minWidth: 64,
          priority: 2,
          align: 'end',
          render: readWorkflowRunTook,
        },
        ...model.extensions.columns,
        {
          key: 'result',
          title: t('workflows.destination.display.result'),
          minWidth: 140,
          maxWidth: 220,
          priority: 5,
          render: (row) => (
            <WorkflowRunResult
              row={row}
              serverId={model.runs.serverId}
              testID={`workflow-runs:row:${row.key}:result`}
            />
          ),
        },
      ];
      return {
        glyph: () => null,
        loadingGlyph: false,
        title: (row) => row.title,
        titleSuffix: (row) => row.setUpBy,
        // A list row (a phone, a narrow page) reads the Run Lines and Row details (B1 list review 2): Lines 2 adds the
        // subject; Lines 3 adds who started it and how long it took on their own line. The table names them Columns.
        byline: (row) => lines === 1 ? row.setUpBy
          : [row.setUpBy, row.subject, readPluginDetail(row, 'context')].filter(Boolean).join(' · ') || null,
        listDetail: lines === 3 ? (row) => [
          runDetails.startedBy ? row.startedBy : null,
          runDetails.took ? readWorkflowRunTook(row) : null,
        ].filter(Boolean).join(' · ') || null : undefined,
        // The list row has no State column, so its result leads line 2 for every Run that has one: a failure the person
        // has seen turns quiet, never silent (RN-1). The Result cell colours only needs you and failed.
        bylineLead: (row) => readRunResultLabel(row) === null ? null : <WorkflowRunResult row={row} serverId={model.runs.serverId} />,
        listFact: (row) =>
          row.createdAt === undefined ? null : formatTime(row.createdAt),
        fields,
        accessibilityLabel: (row) => {
          const label = readRunResultLabel(row);
          return [row.title, row.setUpBy, label].filter(Boolean).join(', ');
        },
        testID: (row) => `workflow-runs:row:${row.key}`,
        columnTitles: { title: t('workflows.destination.columns.run') },
      };
    }, [language, lines, model.extensions.columns, readPluginDetail, runDetails]);

  const failed = model.runs.status === 'failed' && model.rows.length === 0;
  const empty = failed ? (
    <WorkflowRunsReadFailure testID="workflow-runs:failed" runs={model.runs} size={failureSize} />
  ) : model.noMatchTitle !== null ? (
    <EmptyState
      testID="workflow-runs:noMatch"
      layout="inline"
      iconName="magnifying-glass"
      title={model.noMatchTitle}
    />
  ) : model.runs.status === 'loaded' ? (
    <EmptyState
      testID="workflow-runs:empty"
      layout="line"
      title={t('workflows.destination.runsEmpty')}
    />
  ) : null;

  // The table chooses its Columns through the one Collection Columns owner, so a contributed default-hidden column can
  // be turned on (B1 list review 2); the View menu leads with Group by.
  const columnsFit = useCollectionColumnsFit();
  const columns = React.useMemo(() => ({ collectionId: WORKFLOW_RUNS_COLLECTION_ID }), []);
  const menuColumns = React.useMemo(() => collectionColumnsMenuColumns(
    { id: 'title', title: t('workflows.destination.columns.run') }, anatomy.fields ?? [],
  ), [anatomy.fields]);
  const columnsMenu = props.head ? <CollectionColumnsMenuButton
    testID="workflow-runs:view"
    trigger="labelled"
    collectionId={WORKFLOW_RUNS_COLLECTION_ID}
    columns={menuColumns}
    fittedIds={columnsFit.fit?.fittedIds ?? null}
    emptyIds={columnsFit.fit?.emptyIds}
    label={t('workflows.destination.columns.view')}
    beforeColumns={<><WorkflowListExtensionDemand /><WorkflowRunsViewGroupBy groupBy={model.display.groupBy} onGroupBy={model.display.setGroupBy} testID="workflow-runs:view" /></>}
  /> : null;
  const retainedSelectionKeys = React.useMemo(
    () => model.runs.rows.map(row => row.id),
    [model.runs.rows],
  );
  const collectionSelection = React.useMemo(
    () => ({ multiple: { store: collection.selectionStore!, retainedSelectionKeys } }),
    [collection.selectionStore, retainedSelectionKeys],
  );
  return (
    <View style={styles.frame}>
    <ItemList ref={scroller} pageColumn="wide" onScroll={scrollRetention.handleScroll} onLayout={scrollRetention.handleLayout}
      onContentSizeChange={scrollRetention.handleContentSizeChange} onScrollBeginDrag={scrollRetention.handleScrollInteractionStart}>
      <CoreCollectionScope renderPageScroller={passThroughPageScroller}>
        <PageContentColumn>
          {props.head ? props.head(columnsMenu, nowSections) : nowSections}
          <Collection<WorkflowRunCollectionRow>
            testID="workflow-runs:collection"
            model={collection}
            selection={collectionSelection}
            anatomy={anatomy}
            accessibilityLabel={t('workflows.tabs.runs')}
            presentation="table"
            detail="none"
            scroll="page-virtualized"
            columns={columns}
            onColumnsFit={columnsFit.onColumnsFit}
            minListWidth={RUNS_MIN_WIDTH_PX}
            minDetailWidth={RUNS_MIN_WIDTH_PX}
            preferredListRatio={1}
            empty={empty}
          />
          {model.runs.status === 'failed' && model.rows.length > 0 ? (
            <WorkflowRunsReadFailure testID="workflow-runs:failed" runs={model.runs} size="line" />
          ) : null}
          <SelectionActionBarReserve store={collection.selectionStore!} />
        </PageContentColumn>
      </CoreCollectionScope>
    </ItemList>
    {/* The page's frame, not its scroll content: the bar floats over the page bottom while the runs scroll. */}
    <WorkflowCollectionSelection kind="workflowRun" store={collection.selectionStore!}
      spaceId={model.binding.selectedSpaceId}
      rows={model.runs.rows} lifetime={model.runs.accountLifetime} commands={context.commands} />
    </View>
  );
}

/** The Runs table's one stable Collection id: its Columns choice is kept under it. */

/** The narrowest readable run row at normal text size (the library page's own floor). */
const RUNS_MIN_WIDTH_PX = 320;

const passThroughPageScroller = (children: React.ReactNode) => children;

const styles = StyleSheet.create((theme) => ({
  frame: { flex: 1, minHeight: 0 },
  resultLine: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.space.s4,
  },
  resultWord: {
    flexShrink: 1,
  },
  result: {
    color: theme.colors.text.secondary,
  },
  controlLine: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: theme.space.s8,
    paddingTop: HAPPIER_PAGE_METRICS.sectionHeaderGapPx,
    paddingHorizontal: HAPPIER_PAGE_METRICS.sheetInsetPx,
  },
  spaceStrip: {
    paddingHorizontal: HAPPIER_PAGE_METRICS.sheetInsetPx,
    paddingTop: theme.space.s8,
  },
  grow: {
    flexGrow: 1,
  },
  search: {
    flexGrow: 1,
    flexShrink: 1,
    flexBasis: 160,
    maxWidth: 280,
  },
}));
