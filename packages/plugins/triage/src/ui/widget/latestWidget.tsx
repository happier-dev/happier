import * as React from 'react';
import type { RenderSurface } from '@happier-dev/plugin-sdk/ui';
import {
  Button,
  Collection,
  type CollectionAnatomy,
  EmptyState,
  ErrorState,
  Icon,
  IconButton,
  Item,
  ItemGroup,
  LoadingState,
  PaneHeaderContent,
  Status,
  TaskStatusGlyph,
  defineUiSurface,
  fitWidgetBodyRows,
  useCollectionPreviewGeometry,
  useHappierCollection,
  usePluginHostApi,
  usePluginTranslation,
  usePluginUiEphemeralSharedScope,
  useSurfaceContext,
  usePluginSurfaceActivity,
  useWidgetPresentation,
  widgetFootprintBodyRows,
  WidgetSummary,
  resolveHappierWidgetSummaryHeightPx,
} from '@happier-dev/plugin-ui';

import { TRIAGE_MOUNTED_UI_ACTION_LOCAL_ID_V1, type TriageMountedUiOperationV1, type TriageMountedUiResultV1 } from '../../actions/mountedUiProtocol.js';
import { TRIAGE_SOURCES_TARGET_PLUGIN_ID_V1, triageTaskStatusCategoryV1 } from '@happier-dev/triage-protocol/v1';
import { bindTriageMountedUiActions, presentTriageMountedUiActionFailure } from '../mountedActions.js';
import { useTriageCurrentUiContextPublication } from '../currentContextPublication.js';
import { TRIAGE_ENTRY_DETAIL_DESTINATION_V1, TRIAGE_TASK_DETAIL_DESTINATION_V1 } from '../../composer/openEntryDetails.js';
import { TRIAGE_LIST_DEFAULT_LENS_V1, triageEntryRowKey, triageFacetScopeKeyV1 } from '../../projection/listWindow.js';
import { projectTriageSourceDescriptorsV1, projectTriageSourceWorkflowSubjectV1 } from '../detail/sourceSurface.js';
import { readTriageRowBylinePlaceV1, readTriageRowMarkV1, readTriageTaskDueV1, triageIssueWorkMenuV1, useTriageListAnatomyV1 } from '../list/rows.js';
import { readTriageTaskBlockerLabelV1 } from '../list/taskColumns.js';
import { openTriageLinkedEntry, TRIAGE_MY_TASKS_ROUTE_LENS_V1 } from '../navigation/openLinkedEntry.js';
import { projectTriageEntryDisplay } from '../window/entryDisplay.js';
import { projectTriageListWindow } from '../window/mountedWindow.js';
import { useTriageListWindow } from '../window/useTriageListWindow.js';
import { useTriageListWindowViewDemand } from '../window/useTriageListWindowViewDemand.js';
import { useTriageListSessionActivityV1 } from '../list/useListSessionActivity.js';
import { useTriageListSessionActivitySourcesV1 } from '../list/useListSessionActivitySources.js';
import { readTriageIssueWorkLabelV1, planTriageListItemsV1, triageReviewGroupAxis, type TriageListItemV1 } from '../list/sections.js';
import { planTriageTaskViewInventoryV1 } from '../list/viewInventory.js';
import { readTriageHostOutageV1, readTriageListFailureNotice, resolveTriageListShellState } from '../shell/windowState.js';
import { readTriageListEmptyScene, readTriageListEmptyState, readTriageListEmptyStateKeys } from '../shell/emptyState.js';
import { TRIAGE_DISPLAY_NAME } from '../../displayName.js';
import { isHostCancellation } from '../../hostCancellation.js';
import { TRIAGE_SPLIT_LIST_RATIO_PREFERENCE_V1 } from '../shell/layout.js';
import { useTriagePaneMinimumWidthsV1 } from '../shell/usePaneMinimumWidths.js';
import { stageTriageTaskDraft } from '../taskDraftHandoff.js';
import { readTriageLatestWidgetView, TRIAGE_LATEST_WIDGET_DEFAULT_VIEW } from './latestWidgetView.js';

/** My tasks retains its glance size. */
const TRIAGE_TASKS_WIDGET_ROWS = 5;

/** The widget has no lens of its own to narrow with. */
const NOT_NARROWED = Object.freeze({ facets: false, search: false, narrowed: false });

const latestItemKey = (item: TriageListItemV1) => item.key;
const LatestRowOpenContext = React.createContext<(key: string) => void>(() => {});

function useLatestRowActions(item: TriageListItemV1) {
  const text = usePluginTranslation();
  const open = React.useContext(LatestRowOpenContext);
  return {
    secondaryActions: [{ id: 'open', label: text('plugins.triage.surface.peek.open', 'Open') }],
    secondaryActionAccessibilityLabel: text('plugins.triage.surface.row.moreActions', 'More actions for {title}', { title: item.row.title }),
    onSecondaryAction: () => open(item.key),
  };
}

function LatestEntries({ items, readSourceDescriptor, table, showWhere, groups, groupGapPx }: Readonly<{
  items: readonly TriageListItemV1[];
  readSourceDescriptor: ReturnType<typeof projectTriageSourceDescriptorsV1>;
  table: boolean;
  showWhere: boolean;
  groups: Parameters<typeof useHappierCollection<TriageListItemV1>>[0]['groups'];
  groupGapPx: number;
}>) {
  const hostApi = usePluginHostApi();
  const text = usePluginTranslation();
  const shared = useTriageListAnatomyV1({ readSourceDescriptor });
  const anatomy = React.useMemo<CollectionAnatomy<TriageListItemV1>>(() => ({
    ...shared, wrapItem: undefined, peek: undefined, byline: undefined, listFact: undefined,
    where: table && showWhere ? shared.where : undefined,
    reason: table ? shared.reason : undefined,
    signal: table ? shared.signal : undefined,
    agent: table ? shared.agent : undefined,
    ...(table ? {} : { titleMeta: shared.reason, titleMetaAlign: 'row' as const }),
  }), [shared, showWhere, table]);
  const open = React.useCallback((key: string | null) => {
    const item = items.find(item => item.key === key);
    if (item === undefined) return;
    void openTriageLinkedEntry(hostApi, item.row.entryRef).then(result => {
      if (result.kind === 'refused' && result.reason === 'unavailable') return presentTriageMountedUiActionFailure(hostApi, result.error, text);
    });
  }, [hostApi, items, text]);
  const model = useHappierCollection({ items, keyOf: latestItemKey, groups, openKey: null, onOpenChange: open });
  const minimumWidths = useTriagePaneMinimumWidthsV1();
  return (
    <LatestRowOpenContext.Provider value={open}>
      <Collection model={model} anatomy={anatomy} {...minimumWidths}
        preferredListRatio={TRIAGE_SPLIT_LIST_RATIO_PREFERENCE_V1}
        presentation={table ? 'table' : 'list'} titleKind="section" detail="none" scroll="page" groupGapPx={groupGapPx}
        accessibilityLabel={TRIAGE_DISPLAY_NAME} useRowActions={useLatestRowActions}
        testID="triage-latest-widget.rows" />
    </LatestRowOpenContext.Provider>
  );
}

/**
 * **New for you**, the Home widget (`shell-extensibility` §2.1, §3.5).
 *
 * It reads the same mounted window the page and the Composer picker share: one store, one
 * single-flight, one pacing interval. The window is retained by the host while nothing shows it,
 * so coming back to Home draws the last rows at once and revalidates them — stale first, then
 * fresh — with no timer anywhere. Mounting is the only demand it makes; Home builds it only while
 * it is focused and on screen.
 */
export function TriageLatestWidget({ tasksOnly = false, launchInput }: Readonly<{ tasksOnly?: boolean; launchInput?: unknown }>): React.ReactElement {
  const text = usePluginTranslation();
  const hostApi = usePluginHostApi();
  const surfaceContext = useSurfaceContext();
  const readSourceDescriptor = React.useMemo(() => projectTriageSourceDescriptorsV1(surfaceContext.targetedContributions, text),
    [surfaceContext.targetedContributions, text]);
  const sharedScope = usePluginUiEphemeralSharedScope();
  const window = useTriageListWindow();
  const activity = usePluginSurfaceActivity();
  const mountId = React.useId();
  useTriageListWindowViewDemand(activity.active, window.refresh, window.readiness, window.readOwner);
  const snapshot = window.snapshot;
  const refresh = React.useCallback(() => window.refresh('manual'), [window.refresh]);
  const runMountedOperation = React.useCallback(async (operation: TriageMountedUiOperationV1, signal: AbortSignal): Promise<TriageMountedUiResultV1> => {
    if (signal.aborted || operation.kind !== 'refresh') return { status: 'unavailable' };
    await refresh();
    return { status: 'applied' };
  }, [refresh]);
  React.useLayoutEffect(() => sharedScope === null || !activity.active ? undefined : bindTriageMountedUiActions(
    sharedScope, mountId, runMountedOperation,
  ), [activity.active, mountId, runMountedOperation, sharedScope]);
  const currentUiContext = React.useMemo(() => ({ detail: {
    view: tasksOnly ? 'tasks-widget' : 'latest-widget',
    mountedAction: { action: { pluginId: TRIAGE_SOURCES_TARGET_PLUGIN_ID_V1, localId: TRIAGE_MOUNTED_UI_ACTION_LOCAL_ID_V1 }, mountId },
  } }), [mountId, tasksOnly]);
  useTriageCurrentUiContextPublication(hostApi, currentUiContext);

  // The page's one rule (`ui/shell/windowState.ts`): an old list that read cleanly stays quiet; only a failed or
  // unreachable read says the rows are the last known ones.
  const shellState = resolveTriageListShellState(snapshot, { tasks: tasksOnly, readSourceDescriptor });
  // While the host's band speaks for its Machine's outage, that is the widget's one notice (the page's rule).
  const hostOutage = readTriageHostOutageV1(surfaceContext);
  // While a source is still being read, a warning without a named failure is not settled: the rows are new, not the last known.
  const readWarning = shellState.kind === 'window' && shellState.showReadWarning && !(shellState.readingSources && shellState.failure === null);
  const degraded = shellState.kind === 'window' && !hostOutage.speaks
    && (readWarning || tasksOnly && snapshot.window?.coverage === 'partial');
  // Tasks retains its Item layout and its existing degraded row budget.
  const presentation = useWidgetPresentation();
  const footprint = presentation?.footprint;
  const roomRows = footprint ? Math.min(TRIAGE_TASKS_WIDGET_ROWS, widgetFootprintBodyRows(footprint)) : TRIAGE_TASKS_WIDGET_ROWS;
  const shownRows = Math.max(1, roomRows - (footprint && degraded ? 1 : 0));
  const grouping = readTriageLatestWidgetView(launchInput);
  const table = presentation?.size === 'full' || presentation?.size === 'large';
  // Tasks use work facts to rank urgency, the default groups use them to place rows, and tables show an Agent column.
  const usesSessionActivity = tasksOnly || table || grouping === TRIAGE_LATEST_WIDGET_DEFAULT_VIEW;
  const activityWindow = usesSessionActivity ? snapshot.window ?? null : null;
  const entryRefs = React.useMemo(() => activityWindow?.rows.map(row => row.entryRef) ?? [], [activityWindow]);
  const sourceInstanceIds = useTriageListSessionActivitySourcesV1(activityWindow);
  const sessionActivity = useTriageListSessionActivityV1({ entryRefs, sourceInstanceIds,
    acquisition: snapshot.passes, sourceAcquisitions: snapshot.sourcePasses, active: activity.active && usesSessionActivity,
    taskProjection: snapshot.taskProjection, refreshList: refresh });
  const committedItems = React.useRef<Readonly<{
    owner: typeof window.readOwner;
    items: readonly TriageListItemV1[];
  }> | null>(null);
  const view = React.useMemo(
    () => {
      if (snapshot.window === undefined) return undefined;
      const projected = projectTriageListWindow(TRIAGE_LIST_DEFAULT_LENS_V1, hostApi, sharedScope)?.rows;
      if (projected === undefined) return undefined;
      const previous = committedItems.current;
      const taskEntriesByKey = new Map(snapshot.taskProjection?.entries.map(entry => [triageEntryRowKey(entry.entryRef), entry] as const));
      const items = planTriageListItemsV1({ rows: projected, pins: [], locale: surfaceContext.locale,
        workflowSubjectOf: entry => projectTriageSourceWorkflowSubjectV1(readSourceDescriptor(entry.source), entry.kindId),
        agentStatesOf: key => sessionActivity.agentStates.get(key) ?? [],
        ...(tasksOnly ? { tasks: { urgency: { nowMs: Date.now(), locale: surfaceContext.locale, text }, audience: 'mine' as const, hasSessions: () => false,
          outsideWorkOf: key => taskEntriesByKey.get(key),
          jobTasksOf: key => taskEntriesByKey.get(key)?.jobTasks,
          jobRowOf: key => {
            const job = taskEntriesByKey.get(key)?.job;
            return job === undefined ? null : window.readOwner?.getRow(triageEntryRowKey(job)) ?? null;
          },
          isTask: planTriageTaskViewInventoryV1(source => readSourceDescriptor(source)?.kinds)
            .includesKind } } : {}) },
      previous !== null && previous.owner === window.readOwner ? previous.items : undefined);
      // The section owner ranks needs-you, overdue, today, then started; Done and Canceled stay
      // on the page behind their collapsed bands (lab `tasks-widget`).
      const shown = tasksOnly ? items.filter(item => item.group !== 'completed' && item.group !== 'canceled').slice(0, shownRows) : items;
      const byKey = tasksOnly ? new Map(projected.map(row => [triageEntryRowKey(row.entryRef), row] as const)) : null;
      return { items: shown, taskRows: byKey === null ? [] : shown.flatMap(item => {
        const row = byKey.get(item.key);
        return row === undefined ? [] : [{ row, item }];
      }),
        inProgress: items.filter((item) => item.group === 'started').length,
        needsYou: items.filter((item) => item.group === 'needsYou').length };
    },
    [hostApi, sharedScope, shownRows, snapshot.window, snapshot.taskProjection, readSourceDescriptor, surfaceContext.locale, tasksOnly, sessionActivity.agentStates, text, window.readOwner],
  );
  React.useLayoutEffect(() => {
    committedItems.current = !tasksOnly && view ? { owner: window.readOwner, items: view.items } : null;
  }, [tasksOnly, view, window.readOwner]);
  const rows = view?.items;
  const needsYouCount = view?.needsYou ?? 0;
  const geometry = useCollectionPreviewGeometry(true);
  const tableGeometry = useCollectionPreviewGeometry(false);
  const allowance = presentation?.bodyAllowance ?? Infinity;
  const widthPx = presentation?.geometry?.width;
  const preview = React.useMemo(() => {
    if (!rows || tasksOnly) return null;
    const byRepository = grouping !== TRIAGE_LATEST_WIDGET_DEFAULT_VIEW;
    const flat = presentation?.size === 'full';
    // Repository groups come from the source-admitted scope. Rows with no scope keep their Where cell.
    const groupOf = (item: TriageListItemV1) => byRepository
      ? triageFacetScopeKeyV1(item.row.entryRef.source, item.row.entryRef.collisionScope) : item.group;
    const buckets = new Map<string, TriageListItemV1[]>();
    for (const row of rows) {
      const key = groupOf(row);
      const bucket = buckets.get(key);
      if (bucket) bucket.push(row); else buckets.set(key, [row]);
    }
    const axis = byRepository ? Array.from(buckets, ([key, bucket]) => ({ key, title: bucket[0]!.row.scopeDisplayName ?? bucket[0]!.row.scopeLabel }))
      .sort((a, b) => a.title.localeCompare(b.title, surfaceContext.locale))
      : triageReviewGroupAxis(text).filter(group => buckets.has(group.key)).map((group, index) => index ? group : { ...group, title: '' });
    const ordered = axis.flatMap(group => buckets.get(group.key) ?? []);
    // The summary ("4 need you") leads the card in the default view when something needs the person.
    const summaryHeight = !byRepository && needsYouCount > 0
      ? resolveHappierWidgetSummaryHeightPx({ unit: true, sentence: false, widthPx, textScale: surfaceContext.textScale }) : 0;
    const leadingHeight = summaryHeight + (table ? geometry.tableHeader : 0) + (degraded ? geometry.metaLine : 0);
    const rowHeight = table ? Math.max(geometry.tableRow, tableGeometry.listRow) : geometry.listRow;
    const grouped = !flat && (!byRepository || axis.length > 1 && axis.every(group => group.title !== ''));
    const firstRows = grouped ? axis.map(group => buckets.get(group.key)![0]!) : [];
    const remaining = grouped ? axis.flatMap(group => buckets.get(group.key)!.slice(1)) : ordered;
    const shape = firstRows.concat(remaining);
    const fit = fitWidgetBodyRows({ count: shape.length, allowance, leadingHeight,
      rowHeight: index => rowHeight + (grouped && index < axis.length && axis[index]!.title ? geometry.groupHeader : 0) });
    const selected = new Set(shape.slice(0, fit.count));
    const items = grouped ? ordered.filter(item => selected.has(item)) : ordered.slice(0, fit.count);
    const shownGroups = new Set(items.map(groupOf));
    const shownAxis = grouped ? axis.filter(group => shownGroups.has(group.key)) : [];
    const showWhere = flat || !byRepository || shownAxis.length <= 1;
    const headings = shownAxis.filter(group => group.title !== '').length;
    return { items, groups: shownAxis.length ? { axis: shownAxis, groupOf } : undefined,
      groupGapPx: headings && Number.isFinite(allowance) ? fit.remaining / headings : 0, showWhere, overflow: ordered.length - items.length };
  }, [allowance, degraded, geometry, grouping, needsYouCount, presentation?.size, rows, surfaceContext.locale, surfaceContext.textScale, table, tableGeometry.listRow, tasksOnly, text, widthPx]);
  const openPage = React.useCallback(() => {
    void hostApi.openSurface(tasksOnly ? TRIAGE_TASK_DETAIL_DESTINATION_V1 : TRIAGE_ENTRY_DETAIL_DESTINATION_V1,
      undefined, { subPath: tasksOnly ? 'tasks,mine' : '' }).catch(error => { if (!isHostCancellation(error, undefined)) return presentTriageMountedUiActionFailure(hostApi, error, text); });
  }, [hostApi, tasksOnly, text]);
  const createTask = React.useCallback(() => {
    const handoff = stageTriageTaskDraft(sharedScope, {});
    if (handoff === null) return;
    void hostApi.openSurface(TRIAGE_TASK_DETAIL_DESTINATION_V1, handoff.input, { subPath: 'tasks,mine' })
      .catch(error => { handoff.discard(); if (!isHostCancellation(error, undefined)) return presentTriageMountedUiActionFailure(hostApi, error, text); });
  }, [hostApi, sharedScope, text]);
  // My tasks lends its frame header what the lab draws there: how many are in progress, and the plus that
  // starts a new task (lab `tasks-widget`). The host puts it in the frame's header; elsewhere it draws nothing.
  const newTaskLabel = text('plugins.triage.tasks.new', 'New task');
  const headerActions = React.useMemo(() => (tasksOnly
    ? <IconButton icon={<Icon name="add" size="small" />} accessibilityLabel={newTaskLabel} onPress={createTask}
      testID="triage-tasks-widget.new" />
    : null), [createTask, newTaskLabel, tasksOnly]);
  const inProgress = view?.inProgress ?? 0;
  const needsYou = view?.needsYou ?? 0;
  // The figure says how many need the person; the footer then says only what the glance leaves out.
  const summarized = !tasksOnly && needsYou > 0 && grouping === TRIAGE_LATEST_WIDGET_DEFAULT_VIEW;
  const openAttention = preview && preview.overflow > 0 ? text('plugins.triage.widget.more', '{count} more', { count: preview.overflow })
    : tasksOnly || needsYou === 0 || summarized ? undefined
    : needsYou === 1 ? text('plugins.triage.sessionLinks.needsYouCount', '{count} needs you', { count: needsYou })
      : text('plugins.triage.widget.needYou', '{count} need you', { count: needsYou });
  const header = <PaneHeaderContent
    caption={tasksOnly ? text('plugins.triage.tasks.title', 'Tasks') : TRIAGE_DISPLAY_NAME}
    line={tasksOnly && inProgress > 0 ? [text('plugins.triage.tasks.widget.inProgress', '{count} in progress', { count: inProgress })] : []}
    {...(headerActions === null ? {} : { actions: headerActions })}
    {...(openAttention === undefined ? {} : { openAttention })}
    onOpen={openPage} />;
  // A glance says a degraded read in one quiet line above its rows, where the host's own notice stands, never a card:
  // a widget has one notice place (owner 2026-11-11). The page beside it owns
  // the source notice and its repair (one cause, said once, at the owner that can fix it). The line names the source
  // that failed when there is one; its words stay quiet and only the dot carries the warning (owner tone ruling
  // 2026-10-31). Unfinished coverage is said only on My tasks, whose "most pressing first" it would falsify; the
  // newest entries read so far are still the newest.
  const degradedLine = shellState.kind !== 'window' || hostOutage.speaks ? null : readWarning
    ? <Status testID="triage-latest-widget.degraded" tone="warning" presentation="inline" label={shellState.failure === null
      ? text('plugins.triage.surface.lastKnown', 'Showing the last known list')
      : readTriageListFailureNotice(shellState.failure, text).title} />
    : tasksOnly && snapshot.window?.coverage === 'partial'
      ? <Status testID="triage-latest-widget.degraded" tone="muted" presentation="inline"
        label={text('plugins.triage.surface.empty.incomplete.title', 'This list is not complete yet')} /> : null;

  // A cold outage claims the host's recovery and occupies the whole widget body.
  const offlineNothingCached = <ErrorState testID="triage-latest-widget.offline" kind="unavailable"
    titleKey="plugins.triage.widget.error" title="The latest entries could not be read" />;

  if (hostOutage.settled && shellState.kind === 'unavailable' && rows?.length === 0) return <>{header}{offlineNothingCached}</>;

  // While the host is still connecting to its Machine an empty answer is not one yet: neither a failure nor a first step.
  const connecting = hostOutage.speaks && !hostOutage.settled && !tasksOnly && !rows?.length;
  // A window that holds no row while a source is still being read has not answered yet.
  if (rows === undefined || connecting || shellState.kind === 'initial') {
    if (snapshot.error !== undefined && !connecting) {
      return (
        <>{header}<ErrorState
          testID="triage-latest-widget.error"
          titleKey="plugins.triage.widget.error"
          title="The latest entries could not be read"
          {...(snapshot.error.detail === undefined ? {} : { details: snapshot.error.detail })}
          {...(snapshot.error.retryable === false ? {} : {
            action: (
              <Button
                variant="secondary"
                titleKey="plugins.triage.widget.retry"
                title="Try again"
                onPress={() => { void refresh(); }}
              />
            ),
          })}
        /></>
      );
    }
    // Under the host's outage nothing will load until its Machine answers: loading rows would promise rows that
    // cannot come, so the card is the one offline line.
    if (hostOutage.settled) return <>{header}{offlineNothingCached}</>;
    return (
      <>{header}<LoadingState
        testID="triage-latest-widget.loading"
        titleKey="plugins.triage.widget.loading"
        title="Loading the latest entries"
        rows={3}
      /></>
    );
  }

  if (rows.length === 0) {
    // Nothing open: say so once (the frame already says "My tasks") and offer the one next step, a new task, through
    // the same draft handoff a message's Create task uses. Happier tasks need no source or Machine.
    // The frame sizes and centres every state here (a card's scene step, or one line in a compact footprint), so
    // these states pass no size. A degraded read keeps its scene off: the scene is for an answer that settled.
    if (tasksOnly) return <>{header}<EmptyState testID="triage-latest-widget.empty"
      {...(degradedLine === null ? { scene: readTriageListEmptyScene('taskStart') } : {})}
      title={text('plugins.triage.tasks.empty.title', 'No tasks here')}
      description={text('plugins.triage.tasks.widget.empty.description', 'Your open tasks show here, most pressing first.')}
      action={<Button title={text('plugins.triage.tasks.new', 'New task')} onPress={createTask} />} />{degradedLine}</>;
    // First run under the host's outage (a fresh Account with no Machine): the host's line is the first step, so the
    // card is that one line, not a second first step beneath it (owner 2026-11-11).
    if (shellState.kind === 'configureSources' && hostOutage.speaks) return <>{header}{offlineNothingCached}</>;
    // First run: what this card will hold, and the one way to fill it, which opens the page's own source tiles.
    if (shellState.kind === 'configureSources') return (<>{header}
      <EmptyState
        testID="triage-latest-widget.noSources"
        scene="reviewApproved"
        title={text('plugins.triage.widget.noSources', 'No sources connected yet')}
        description={text('plugins.triage.widget.noSources.description', 'New pull requests, issues and alerts show here.')}
        action={<Button title={text('plugins.triage.surface.firstRun.connect.title', 'Connect a source')} onPress={openPage} />}
      /></>
    );
    // What an empty list may claim is the page's one decision (`ui/shell/emptyState.ts`): "nothing new" only when
    // every source answered; a failed or unfinished read says so instead, in the same words the page uses.
    const empty = readTriageListEmptyState(shellState, 0, { narrowing: NOT_NARROWED, text });
    // The host's outage band already says why nothing could be read: the frame keeps its room under that one notice.
    if (empty !== null && empty.kind !== 'healthy' && hostOutage.speaks) return <>{header}{offlineNothingCached}</>;
    if (empty !== null && empty.kind !== 'healthy') {
      const keys = readTriageListEmptyStateKeys(empty.kind);
      return (<>{header}
        <EmptyState
          testID="triage-latest-widget.empty"
          title={keys.title === '' ? empty.title : text(keys.title, empty.title)}
          description={keys.description === '' ? empty.description : text(keys.description, empty.description)}
        /></>
      );
    }
    return (<>{header}
      <EmptyState
        testID="triage-latest-widget.empty"
        scene={readTriageListEmptyScene('healthy')}
        title={text('plugins.triage.widget.empty', 'Nothing new right now')}
        description={text('plugins.triage.widget.empty.description', 'Pull requests, issues and alerts show here as they arrive.')}
      /></>
    );
  }

  return (
    <>
    {header}
    {summarized && preview ? <WidgetSummary testID="triage-latest-widget.summary" figure={String(needsYou)}
      unit={needsYou === 1 ? text('plugins.triage.widget.summary.needsYou', 'needs you') : text('plugins.triage.widget.summary.needYou', 'need you')} /> : null}
    {degradedLine}
    {!tasksOnly && preview ? <LatestEntries items={preview.items} readSourceDescriptor={readSourceDescriptor} table={table} showWhere={preview.showWhere}
        groups={preview.groups} groupGapPx={preview.groupGapPx} />
    : <ItemGroup testID="triage-latest-widget.rows">
      {view?.taskRows.map(({ row, item }) => {
        const display = projectTriageEntryDisplay(row, text);
        // The page's row mark and detail tone (one owner): the entry's kind glyph, loud only when it
        // needs the reader.
        const workflowSubject = readSourceDescriptor(row.entryRef.source)
          ?.kinds.find((kind) => kind.id === row.entryRef.kindId)?.workflowSubject ?? null;
        const mark = readTriageRowMarkV1(display, workflowSubject);
        // My tasks (lab `tasks-widget`): the status category leads, line two is where and the key, and the one
        // loud fact is Overdue, then Due today, then Blocked (the page's precedence); why-it's-here reasons stay on
        // PRs & Issues.
        const snapshot = row.content?.outcome.snapshot;
        const { statusGroup } = item;
        const category = statusGroup === 'started' || statusGroup === 'unstarted' || statusGroup === 'backlog'
          ? statusGroup : snapshot === undefined ? null : triageTaskStatusCategoryV1(snapshot.state);
        const open = (entryRef: TriageListItemV1['row']['entryRef']) => {
          void openTriageLinkedEntry(hostApi, entryRef, undefined, TRIAGE_MY_TASKS_ROUTE_LENS_V1).then(result => {
            if (result.kind === 'refused' && result.reason === 'unavailable') return presentTriageMountedUiActionFailure(hostApi, result.error, text);
          });
        };
        const workMenu = triageIssueWorkMenuV1(item, text, open);
        const outcome = readTriageIssueWorkLabelV1(item.issueWork?.outcome, text);
        const blocker = readTriageTaskBlockerLabelV1(text, snapshot?.taskReadiness, null,
          { taskId: row.entryRef.entryId, working: category === 'started' });
        const due = readTriageTaskDueV1(snapshot?.dueDate, category, surfaceContext.locale, Date.now(), text);
        const loud = due !== null && due.tone !== null ? { detail: due.label, detailTone: due.tone }
          : blocker === null ? null : { detail: blocker };
        return (
          <Item
            key={display.key}
            testID={`triage-latest-widget.row.${display.key}`}
            title={display.title}
            titleNumberOfLines={1}
            subtitle={[readTriageRowBylinePlaceV1(display), outcome].filter(Boolean).join(' · ')}
            subtitleNumberOfLines={1}
            icon={category === null ? <Icon name={mark.name} size="small" tone={mark.tone} /> : <TaskStatusGlyph category={category} />}
            {...(loud === null ? {} : { ...loud, detailNumberOfLines: 1 })}
            density="compact"
            onPress={() => open(row.entryRef)}
            {...(workMenu.actions.length === 0 ? { secondaryActions: undefined } : { secondaryActions: workMenu.actions,
              secondaryActionAccessibilityLabel: text('plugins.triage.surface.row.moreActions', 'More actions for {title}', { title: display.title }),
              onSecondaryAction: workMenu.select })}
          />
        );
      })}
    </ItemGroup>}
    </>
  );
}

export const renderSurface: RenderSurface = defineUiSurface(context => <TriageLatestWidget launchInput={context.launchInput} />);
