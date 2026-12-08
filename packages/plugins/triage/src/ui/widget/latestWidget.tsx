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
  useHappierCollection,
  usePluginHostApi,
  usePluginTranslation,
  usePluginUiEphemeralSharedScope,
  useSurfaceContext,
  usePluginSurfaceActivity,
  useWidgetPresentation,
  widgetFootprintBodyRows,
} from '@happier-dev/plugin-ui';

import { TRIAGE_MOUNTED_UI_ACTION_LOCAL_ID_V1, type TriageMountedUiOperationV1, type TriageMountedUiResultV1 } from '../../actions/mountedUiProtocol.js';
import { TRIAGE_SOURCES_TARGET_PLUGIN_ID_V1, triageTaskStatusCategoryV1 } from '@happier-dev/triage-protocol/v1';
import { bindTriageMountedUiActions, presentTriageMountedUiActionFailure } from '../mountedActions.js';
import { useTriageCurrentUiContextPublication } from '../currentContextPublication.js';
import { TRIAGE_ENTRY_DETAIL_DESTINATION_V1, TRIAGE_TASK_DETAIL_DESTINATION_V1 } from '../../composer/openEntryDetails.js';
import { TRIAGE_LIST_DEFAULT_LENS_V1, triageEntryRowKey } from '../../projection/listWindow.js';
import { projectTriageSourceDescriptorsV1 } from '../detail/sourceSurface.js';
import { readTriageRowBylinePlaceV1, readTriageRowMarkV1, readTriageTaskDueV1, useTriageListAnatomyV1 } from '../list/rows.js';
import { openTriageLinkedEntry } from '../navigation/openLinkedEntry.js';
import { projectTriageEntryDisplay } from '../window/entryDisplay.js';
import { projectTriageListWindow } from '../window/mountedWindow.js';
import { useTriageListWindow } from '../window/useTriageListWindow.js';
import { useTriageListWindowViewDemand } from '../window/useTriageListWindowViewDemand.js';
import { useTriageListSessionActivityV1 } from '../list/useListSessionActivity.js';
import { useTriageListSessionActivitySourcesV1 } from '../list/useListSessionActivitySources.js';
import { planTriageListItemsV1, type TriageListItemV1 } from '../list/sections.js';
import { planTriageTaskViewInventoryV1 } from '../list/viewInventory.js';
import { TRIAGE_ROUTE_DEFAULT_LENS_V1 } from '../navigation/location.js';
import { readTriageHostOutageV1, readTriageListFailureNotice, resolveTriageListShellState } from '../shell/windowState.js';
import { readTriageListEmptyScene, readTriageListEmptyState, readTriageListEmptyStateKeys } from '../shell/emptyState.js';
import { TRIAGE_DISPLAY_NAME } from '../../displayName.js';
import { isHostCancellation } from '../../hostCancellation.js';
import { TRIAGE_SPLIT_LIST_RATIO_PREFERENCE_V1 } from '../shell/layout.js';
import { useTriagePaneMinimumWidthsV1 } from '../shell/usePaneMinimumWidths.js';
import { stageTriageTaskDraft } from '../taskDraftHandoff.js';

/**
 * How many of the newest entries the Home widget shows. Home is a glance, not the list: the page
 * holds everything else, one press away through each row and the section's Open.
 */
export const TRIAGE_LATEST_WIDGET_ROWS_V1 = 5;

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

function LatestEntries({ items, readSourceDescriptor, wide }: Readonly<{
  items: readonly TriageListItemV1[];
  readSourceDescriptor: ReturnType<typeof projectTriageSourceDescriptorsV1>;
  wide: boolean;
}>) {
  const hostApi = usePluginHostApi();
  const text = usePluginTranslation();
  const shared = useTriageListAnatomyV1({ readSourceDescriptor });
  // This glance opens the page directly and has no detail peek, page drag surface, Signal or Agent columns.
  const anatomy = React.useMemo<CollectionAnatomy<TriageListItemV1>>(() => ({
    ...shared, wrapItem: undefined, peek: undefined, signal: undefined, agent: undefined,
  }), [shared]);
  const open = React.useCallback((key: string | null) => {
    const item = items.find(item => item.key === key);
    if (item === undefined) return;
    void openTriageLinkedEntry(hostApi, item.row.entryRef).then(result => {
      if (result.kind === 'refused' && result.reason === 'unavailable') return presentTriageMountedUiActionFailure(hostApi, result.error, text);
    });
  }, [hostApi, items, text]);
  const model = useHappierCollection({ items, keyOf: latestItemKey, openKey: null, onOpenChange: open });
  const minimumWidths = useTriagePaneMinimumWidthsV1();
  return (
    <LatestRowOpenContext.Provider value={open}>
      <Collection model={model} anatomy={anatomy} {...minimumWidths}
        preferredListRatio={TRIAGE_SPLIT_LIST_RATIO_PREFERENCE_V1}
        presentation={wide ? 'table' : 'list'} titleKind="section" detail="none" scroll="page"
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
export function TriageLatestWidget({ tasksOnly = false }: Readonly<{ tasksOnly?: boolean }>): React.ReactElement {
  const text = usePluginTranslation();
  const hostApi = usePluginHostApi();
  const surfaceContext = useSurfaceContext();
  const readSourceDescriptor = React.useMemo(() => projectTriageSourceDescriptorsV1(surfaceContext.targetedContributions),
    [surfaceContext.targetedContributions]);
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
  const degraded = shellState.kind === 'window' && !hostOutage.speaks
    && (shellState.showReadWarning || tasksOnly && snapshot.window?.coverage === 'partial');
  // A glance shows only the whole rows its frame has room for (two per grid row), never a row cut at the card foot;
  // its one degraded line takes a row's room, so the line naming the failed source is never the part cut off.
  const footprint = useWidgetPresentation()?.footprint;
  const roomRows = footprint ? Math.min(TRIAGE_LATEST_WIDGET_ROWS_V1, widgetFootprintBodyRows(footprint)) : TRIAGE_LATEST_WIDGET_ROWS_V1;
  const shownRows = Math.max(1, roomRows - (footprint && degraded ? 1 : 0));
  const entryRefs = React.useMemo(() => tasksOnly ? snapshot.window?.rows.map(row => row.entryRef) ?? [] : [],
    [snapshot.window, tasksOnly]);
  const sourceInstanceIds = useTriageListSessionActivitySourcesV1(tasksOnly ? snapshot.window ?? null : null);
  const sessionActivity = useTriageListSessionActivityV1({ entryRefs, sourceInstanceIds,
    acquisition: snapshot.passes, active: tasksOnly && activity.active,
    taskProjection: snapshot.taskProjection, refreshList: refresh });
  const view = React.useMemo(
    () => {
      if (snapshot.window === undefined) return undefined;
      const projected = projectTriageListWindow(TRIAGE_LIST_DEFAULT_LENS_V1, hostApi, sharedScope)?.rows;
      if (projected === undefined) return undefined;
      const items = planTriageListItemsV1({ rows: projected, pins: [], workflowSubjectOf: () => null,
        agentStatesOf: key => sessionActivity.agentStates.get(key) ?? [],
        ...(tasksOnly ? { tasks: { urgency: { nowMs: Date.now(), locale: surfaceContext.locale, text }, audience: 'mine' as const, hasSessions: () => false,
          isTask: planTriageTaskViewInventoryV1(source => readSourceDescriptor(source)?.kinds)
            .includesKind } } : {}) });
      // The section owner ranks needs-you, overdue, today, then started; Done and Canceled stay
      // on the page behind their collapsed bands (lab `tasks-widget`).
      const shown = items.filter((item) => !tasksOnly || item.group !== 'completed' && item.group !== 'canceled').slice(0, shownRows);
      const byKey = tasksOnly ? new Map(projected.map(row => [triageEntryRowKey(row.entryRef), row] as const)) : null;
      return { items: shown, taskRows: byKey === null ? [] : shown.flatMap(item => byKey.get(item.key) ?? []),
        inProgress: items.filter((item) => item.group === 'started').length,
        needsYou: items.filter((item) => item.group === 'needsYou').length };
    },
    [hostApi, sharedScope, shownRows, snapshot.window, readSourceDescriptor, surfaceContext.locale, tasksOnly, sessionActivity.agentStates, text],
  );
  const rows = view?.items;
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
  const openAttention = tasksOnly || needsYou === 0 ? undefined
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
  const degradedLine = shellState.kind !== 'window' || hostOutage.speaks ? null : shellState.showReadWarning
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

  if (rows === undefined) {
    if (snapshot.error !== undefined) {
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
    {degradedLine}
    {!tasksOnly ? <LatestEntries items={rows} readSourceDescriptor={readSourceDescriptor} wide={footprint?.width === 'full'} />
    : <ItemGroup testID="triage-latest-widget.rows">
      {view?.taskRows.map((row) => {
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
        const category = snapshot === undefined ? null : triageTaskStatusCategoryV1(snapshot.state);
        const blocked = (snapshot?.relations?.blockedBy?.length ?? 0) > 0;
        const due = readTriageTaskDueV1(snapshot?.dueDate, category, surfaceContext.locale, Date.now(), text);
        const loud = due !== null && due.tone !== null ? { detail: due.label, detailTone: due.tone }
          : blocked ? { detail: text('plugins.triage.tasks.progress.blocked', 'Blocked') } : null;
        return (
          <Item
            key={display.key}
            testID={`triage-latest-widget.row.${display.key}`}
            title={display.title}
            titleNumberOfLines={1}
            subtitle={readTriageRowBylinePlaceV1(display)}
            subtitleNumberOfLines={1}
            icon={category === null ? <Icon name={mark.name} size="small" tone={mark.tone} /> : <TaskStatusGlyph category={category} />}
            {...(loud === null ? {} : { ...loud, detailNumberOfLines: 1 })}
            density="compact"
            onPress={() => { void openTriageLinkedEntry(hostApi, row.entryRef, undefined,
              { ...TRIAGE_ROUTE_DEFAULT_LENS_V1, filters: { ...TRIAGE_ROUTE_DEFAULT_LENS_V1.filters, tasks: 'mine' } }).then(result => {
                if (result.kind === 'refused' && result.reason === 'unavailable') return presentTriageMountedUiActionFailure(hostApi, result.error, text);
              }); }}
          />
        );
      })}
    </ItemGroup>}
    </>
  );
}

export const renderSurface: RenderSurface = defineUiSurface(() => <TriageLatestWidget />);
