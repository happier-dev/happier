import * as React from 'react';
import type { RenderSurface } from '@happier-dev/plugin-sdk/ui';
import {
  Collection,
  CollectionToolbar,
  EmptyState,
  ErrorState,
  LoadingState,
  Select,
  Status,
  defineUiSurface,
  useHappierCollection,
  usePluginTranslation,
  usePluginUiEphemeralSharedScope,
  useSurfaceContext,
} from '@happier-dev/plugin-ui';

import { triageEntryRowKey } from '../../projection/listWindow.js';
import { subscribeTriageTaskWriteRows } from '../detail/taskWrite.js';
import { useSessionTasks } from '../../sessions/useSessionTasks.js';
import { projectTriageSourceDescriptorsV1, projectTriageSourceWorkflowSubjectV1 } from '../detail/sourceSurface.js';
import { useTriageListAnatomyV1 } from '../list/rows.js';
import { planTriageListItemsV1, type TriageListItemV1 } from '../list/sections.js';
import { useTriageListSessionActivityV1 } from '../list/useListSessionActivity.js';
import { triageTaskStatusGroups } from '../list/taskGroupMembership.js';
import { readTriageListEmptyState, readTriageListEmptyStateKeys } from '../shell/emptyState.js';
import { TRIAGE_BOARD_CARD_MIN_WIDTH_V1, TRIAGE_SPLIT_LIST_RATIO_PREFERENCE_V1 } from '../shell/layout.js';
import { useTriagePaneMinimumWidthsV1 } from '../shell/usePaneMinimumWidths.js';
import {
  readTriageHostMachineReadinessV1,
  readTriageListFailureNotice,
  readTriageListReadFailureNotice,
  resolveTriageListShellState,
} from '../shell/windowState.js';

const taskKey = (item: TriageListItemV1) => item.key;
const taskGroup = (item: TriageListItemV1) => item.statusGroup;
const EMPTY_ITEMS: readonly TriageListItemV1[] = [];
const isSessionTask = () => true;
const hasSession = () => true;
const assigneeOf = (item: TriageListItemV1) => item.task?.assigneeLabel;

function SessionTasksWidget(): React.ReactElement {
  const text = usePluginTranslation();
  const surfaceContext = useSurfaceContext();
  const { locale, targetedContributions } = surfaceContext;
  const sharedScope = usePluginUiEphemeralSharedScope();
  const viewerAccountId = surfaceContext.accountScope?.accountId;
  const { tasks, window, openTask, active } = useSessionTasks();
  const [view, setView] = React.useState<'list' | 'board'>('list');
  const [status, setStatus] = React.useState('');
  const [worker, setWorker] = React.useState('');
  const readSourceDescriptor = React.useMemo(() =>
    projectTriageSourceDescriptorsV1(targetedContributions, text), [targetedContributions, text]);
  const state = React.useMemo(() => resolveTriageListShellState(window.snapshot, { tasks: true, readSourceDescriptor }),
    [window.snapshot, readSourceDescriptor]);
  const outage = readTriageHostMachineReadinessV1(surfaceContext);
  const readWarning = state.kind === 'window' && state.showReadWarning
    && !(state.readingSources && state.failure === null);
  const stale = readWarning || outage.settled;
  const entryRefs = React.useMemo(() => tasks.map(task => task.entryRef), [tasks]);
  const { agentStates, readStoppedTaskWorker } = useTriageListSessionActivityV1({
    entryRefs, active, acquisition: window.snapshot.passes, sourceAcquisitions: window.snapshot.sourcePasses,
    taskProjection: window.snapshot.taskProjection,
  });
  const taskKeys = React.useMemo(() => new Set(entryRefs.map(triageEntryRowKey)), [entryRefs]);
  const [writes, setWrites] = React.useState<ReturnType<typeof subscribeTriageTaskWriteRows>>();
  const [writeRevision, changedTask] = React.useReducer((revision: number) => revision + 1, 0);
  const notifyTaskWrite = React.useEffectEvent((key: string) => { if (taskKeys.has(key)) changedTask(); });
  React.useLayoutEffect(() => {
    const subscription = subscribeTriageTaskWriteRows(sharedScope, viewerAccountId, notifyTaskWrite);
    setWrites(subscription);
    return subscription.unsubscribe;
  }, [sharedScope, viewerAccountId]);
  const items = React.useMemo(() => tasks.length === 0 ? EMPTY_ITEMS : planTriageListItemsV1({
    rows: writes === undefined ? tasks : tasks.map(row => writes.project(row, false)),
    projectDisplayedRow: writes === undefined ? undefined : row => writes.project(row, true),
    pins: [],
    locale,
    display: { text, stale },
    agentStatesOf: key => agentStates.get(key) ?? [],
    readStoppedTaskWorker,
    workflowSubjectOf: ref => projectTriageSourceWorkflowSubjectV1(readSourceDescriptor(ref.source), ref.kindId),
    tasks: {
      audience: 'everyone',
      isTask: isSessionTask,
      hasSessions: hasSession,
      capabilitiesOf: ref => readSourceDescriptor(ref.source)?.kinds.find(kind => kind.id === ref.kindId)?.taskCapabilities,
    },
  }), [tasks, locale, text, stale, readSourceDescriptor, agentStates, readStoppedTaskWorker, writes, writeRevision]);

  const workers = React.useMemo(() => [...new Set(items.flatMap(item => {
    const assignee = assigneeOf(item);
    return assignee ? [assignee] : [];
  }))].sort((a, b) => a.localeCompare(b, locale)), [items, locale]);
  // A Session often has two or three Tasks: a filter that can't tell them apart isn't offered.
  const offersStatus = status !== '' || items.some(item => taskGroup(item) !== taskGroup(items[0]!));
  const offersWorker = worker !== '' || items.some(item => assigneeOf(item) !== assigneeOf(items[0]!));
  const shown = React.useMemo(() => items.filter(item =>
    (!status || taskGroup(item) === status)
    && (!worker || (worker === 'unassigned' ? !assigneeOf(item) : `assignee:${assigneeOf(item)}` === worker))),
  [items, status, worker]);
  const statusBoard = active && view === 'board';
  const axis = React.useMemo(() => [
    ...triageTaskStatusGroups(statusBoard ? shown : null, text, undefined, statusBoard),
    { key: 'everythingElse', title: text('plugins.triage.tasks.unclassified', 'Other states') },
  ], [shown, text, statusBoard]);
  const groups = React.useMemo(() => ({ axis, groupOf: taskGroup, retainEmpty: view === 'board' }), [axis, view]);
  const open = React.useCallback((key: string | null) => {
    const row = tasks.find(candidate => triageEntryRowKey(candidate.entryRef) === key);
    if (row !== undefined) openTask(row);
  }, [tasks, openTask]);
  const refresh = React.useCallback(() => window.refresh('manual'), [window.refresh]);
  const anatomy = useTriageListAnatomyV1({
    tasks: true, taskAudience: 'everyone', taskItems: items, taskGroupOf: taskGroup,
    widgetTaskPresentation: statusBoard ? 'board' : 'list',
    readSourceDescriptor, onTaskApplied: refresh,
  });
  const minimumWidths = useTriagePaneMinimumWidthsV1();
  const model = useHappierCollection({ items: shown, keyOf: taskKey, groups, openKey: null, onOpenChange: open });

  const waitingForRead = state.kind === 'initial'
    || (state.kind === 'window' && state.readingSources && state.failure === null && items.length === 0);
  if (waitingForRead && !outage.settled) {
    return <LoadingState titleKey="plugins.triage.widget.loading" title="Loading the latest entries" rows={3} />;
  }
  if (state.kind === 'unavailable' || waitingForRead) {
    return <ErrorState kind="unavailable" titleKey="plugins.triage.widget.error" title="The latest entries could not be read" />;
  }
  if (state.kind === 'readFailed' || state.kind === 'sourcesUnreachable') {
    const notice = readTriageListReadFailureNotice(state, text);
    return <ErrorState title={notice.title} details={state.detail} />;
  }

  const empty = readTriageListEmptyState(state, shown.length, {
    narrowing: { facets: Boolean(status || worker), search: false, narrowed: Boolean(status || worker), tasks: true },
    text, locale,
  });
  const emptyKeys = empty === null ? null : readTriageListEmptyStateKeys(empty.kind);
  return <>
    <CollectionToolbar
      views={{
        label: text('plugins.triage.surface.view.label', 'View'), value: view,
        options: [
          { value: 'list', label: text('plugins.triage.surface.view.list', 'List'), testID: 'triage-session-tasks.list' },
          { value: 'board', label: text('plugins.triage.surface.view.board', 'Board'), testID: 'triage-session-tasks.board' },
        ],
        onChange: value => { if (value === 'list' || value === 'board') setView(value); },
      }}
      scope={offersStatus || offersWorker ? <>
          {offersStatus ? <Select presentation="menu" label={text('plugins.triage.tasks.column.status', 'Status')} value={status}
            options={[
              { value: '', label: text('plugins.triage.surface.filters.state.all', 'All statuses') },
              ...axis.map(group => ({ value: group.key, label: group.title })),
            ]} onChange={value => { if (typeof value === 'string') setStatus(value); }} /> : null}
          {offersWorker ? <Select presentation="menu" label={text('plugins.triage.tasks.fields.assigneeIds', 'Assignees')} value={worker}
            options={[
              { value: '', label: text('plugins.triage.tasks.everyone', 'Everyone') },
              { value: 'unassigned', label: text('plugins.triage.tasks.unassigned', 'Unassigned') },
              ...workers.map(label => ({ value: `assignee:${label}`, label })),
            ]} onChange={value => { if (typeof value === 'string') setWorker(value); }} /> : null}
      </> : undefined}
    />
    {empty && emptyKeys ? <EmptyState
      layout={empty.kind === 'sourceFailure' ? 'line' : undefined}
      title={emptyKeys.title === '' ? empty.title : text(emptyKeys.title, empty.title)}
      description={empty.kind === 'noTasks' ? undefined
        : emptyKeys.description === '' ? empty.description : text(emptyKeys.description, empty.description)} />
      : shown.length === 0 ? <EmptyState title={text('plugins.triage.tasks.empty.title', 'No tasks here')} />
      : <>
        {readWarning && state.kind === 'window' && !state.sourceMachineUnavailable ? <Status tone="warning" presentation="inline"
          label={state.failure === null ? text('plugins.triage.surface.lastKnown', 'Showing the last known list')
            : readTriageListFailureNotice(state.failure, text).title} /> : null}
        <Collection model={model} anatomy={anatomy} presentation={view} boardLayout="columns" detail="none"
          {...minimumWidths} preferredListRatio={TRIAGE_SPLIT_LIST_RATIO_PREFERENCE_V1} minCardWidth={TRIAGE_BOARD_CARD_MIN_WIDTH_V1}
          accessibilityLabel={text('plugins.triage.tasks.title', 'Tasks')} testID="triage-session-tasks.rows" />
      </>}
  </>;
}

export const renderSurface: RenderSurface = defineUiSurface(() => <SessionTasksWidget />);
