import { z } from 'zod/mini';
// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { expect, it, vi } from 'vitest';
import type { PluginUiActionExecutionOptions, PluginUiActionInputFor, PluginUiActionReference, PluginUiActionResultFor, PluginUiHeldAction } from '@happier-dev/plugin-sdk/ui';
import { PluginError, PLUGIN_ACTION_CURRENT_INTENT_REJECTED_CODE } from '@happier-dev/plugin-sdk/errors';
import { Button, defineUiSurface, RelationList, Text, usePluginTranslation } from '@happier-dev/plugin-ui';
import type { TriageTaskRelationInJobV1 } from '../taskFields.js';
import type { PluginUiDataClient } from '@happier-dev/plugin-ui/data';
import { createPluginUiRnwSemanticSurfaceAdapter } from '@happier-dev/plugin-ui/testing';
import { createTriageSourceV1Fixture } from '@happier-dev/triage-protocol/testing/v1';
import { createPluginUiTestkit, createSurfaceContextFixture, type PluginUiTestkit } from '@happier-dev/plugin-sdk/testing';
import { TRIAGE_SOURCES_CONTRIBUTION_PROTOCOL_ID_V1, TRIAGE_SOURCES_CONTRIBUTION_PROTOCOL_VERSION_V1 } from '@happier-dev/triage-protocol/v1';
import { WORKFLOW_DEFINITION_CREATE_ACTION_ID_V1 } from '@happier-dev/plugin-sdk/protocol';
import { TodoReorderInputV1Schema } from '@happier-dev/protocol/actions';
import { InternalTaskEditInputSchema, InternalTaskListOutputSchema, InternalTaskPlanCreateAppliedSchema,
  InternalTaskWorkflowPlanCreateInputSchema } from '@happier-dev/protocol/actions/internalTaskActions';
import { executeInternalTaskAction, type AccountJsonKvCollectionPort } from '@happier-dev/protocol/todos/todoActionOperationsV1';
import { createTodoStateReaderV1 } from '@happier-dev/protocol/todos/todoSessionLinkV1';
import { reobserveTriageEntry } from '../../../actions/reobserveEntry.js';
import { TRIAGE_REOBSERVE_ENTRY_ACTION_LOCAL_ID_V1, TriageReobserveEntryInputV1Schema } from '../../../actions/reobserveEntryProtocol.js';
import { toTriageWireObservation } from '../../../projection/listWindowWire.js';
import { projectTriageWindowRow } from '../../marks/pinnedRows.js';
import { listTriageEntries, type TriageAdmittedSourceV1 } from '../../../actions/listEntries.js';
import { TRIAGE_LIST_ENTRIES_ACTION_LOCAL_ID_V1, TriageListEntriesInputV1Schema } from '../../../actions/listEntriesProtocol.js';
import { CORPUS_SOURCE_INSTANCE_LIFECYCLE } from '../../../corpus/collections/ids.js';
import { toCorpusStoredValue } from '../../../corpus/collections/rowCodec.js';
import { createTestkitCorpusCollections } from '../../../corpus/testkit/corpusCollections.test-support.js';
import { createTriageEphemeralSharedScopeFixture } from '../../window/ephemeralSharedScope.test-support.js';
import { useTriageListWindow } from '../../window/useTriageListWindow.js';
import type { TriageDataActionContext } from '../../../actions/dataContext.js';
import { TRIAGE_TASKS_DELETE_ACTION_LOCAL_ID_V1, TRIAGE_TASKS_EDIT_ACTION_LOCAL_ID_V1, TRIAGE_TASKS_TRANSITION_ACTION_LOCAL_ID_V1, TriageEditTaskActionInputV1Schema, TriageTransitionTaskActionInputV1Schema } from '../../../actions/tasksProtocol.js';
import { INTERNAL_TASK_SOURCE_V1 } from '../../../internalTasks/identity.js';
import { editInternalTask, getInternalTask, INTERNAL_TASK_DRAFT_V1, internalTaskRef, transitionInternalTask, type TaskList } from '../../../internalTasks/source.js';
import { TRIAGE_TASK_DETAIL_DESTINATION_V1 } from '../../../composer/openEntryDetails.js';
import { parseTriageRouteSubPathV1 } from '../../navigation/location.js';
import { TriageTaskStory, TriageTaskTopScope } from '../taskStory.js';
import { createTriageRowBylinePublication, TriageRowBylinePublication } from '../../list/rowBylinePublication.js';
import { triageEntryRowKey } from '../../../projection/listWindow.js';
import { TriageJobNoticeSeat } from './JobNotice.js';
import { useTriageJob, type TriageJobRead } from './useTriageJob.js';
import { useTriageJobEdits } from './useTriageJobEdits.js';
import { readTriageJobYes } from './jobYes.js';
import { useTriageTaskInventory } from './useTriageTaskInventory.js';

/** The story under its page, which decides what the Task opens with. */
function TaskStoryPage(props: Omit<React.ComponentProps<typeof TriageTaskStory>, 'top'>) {
  return <TriageTaskTopScope task={props.task} review={props.review ?? null} own={false} unstarted={false} agentName={undefined}
    agentMark={null} acceptedBy={undefined} mergeFailure={null} narrow={props.narrow === true}>{top => <TriageTaskStory {...props} top={top} />}</TriageTaskTopScope>;
}

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

type Task = TaskList['todos'][number];
type Writes = Array<Record<string, unknown>>;
const sourceInstanceId = '6a741117-c35d-47ee-9060-efb56c6ea275';
const instance = { ...INTERNAL_TASK_DRAFT_V1, v: 1 as const, instance: { source: INTERNAL_TASK_SOURCE_V1, sourceInstanceId } };
const job = task('job', 'Build the product', { group: true });
const build = task('build', 'Build phase', { group: true, parentId: job.id });
const review = task('review', 'Check the build', { parentId: build.id, state: 'ready_for_review' });
const empty = task('empty', 'Empty phase', { group: true, parentId: job.id });

function task(id: string, title: string, fields: Partial<Task> = {}): Task {
  return { id, title, state: 'unstarted', done: false, createdAt: 1, updatedAt: 1, ...fields };
}

/** The Task's own page says yes through its status control; here the same write stands behind one button. */
type OwnAccept = NonNullable<React.ComponentProps<typeof TriageTaskStory>['prepareOwnAccept']>;
function TaskPageYes({ job, prepare, onApplied }: { job: TriageJobRead; prepare: OwnAccept; onApplied: () => Promise<void> }) {
  const text = usePluginTranslation();
  const edits = useTriageJobEdits(job.job, sourceInstanceId, onApplied);
  const piece = job.job?.pieces.find(({ key }) => key === job.key);
  if (job.job === null || piece === undefined) return null;
  const given = readTriageJobYes(text, job.job, piece);
  return <Button title="Yes on its own page" onPress={() => {
    void (async () => {
      const accepted = await prepare.current?.(given, new AbortController().signal);
      if (accepted === null) return;
      const result = await edits.accept(piece);
      if (result.kind === 'applied') accepted?.();
    })();
  }} />;
}

const waitsForAnother: Task['readiness'] = { ready: false, reason: 'blocker_not_terminal' };

/** The issue a connected source gives, as the entries list the message field's picker reads has it. */
const outsideSource = createTriageSourceV1Fixture();
const outsideIssue = { source: outsideSource.configuredInstance.instance.source, ...outsideSource.getResult.localRef };
const outsideTitle = outsideSource.getResult.kind === 'present' ? outsideSource.getResult.snapshot.title : '';
/** `loose` are the person's Tasks about it: the Home then asks which one moves. */
type OutsideIssues = Readonly<{
  loose: readonly Task[];
  scan?: () => typeof outsideSource.scanResult;
  openAfterList?: boolean;
  exactRead?: (entryRef: typeof outsideIssue) => Promise<string>;
}>;
const admittedOutsideSource = [{
  contributor: { pluginId: outsideIssue.source.pluginId, contributionId: outsideIssue.source.localId, immutableGenerationId: 'source-current' },
  protocol: { id: TRIAGE_SOURCES_CONTRIBUTION_PROTOCOL_ID_V1, version: TRIAGE_SOURCES_CONTRIBUTION_PROTOCOL_VERSION_V1 },
  descriptor: outsideSource.descriptor, operations: { listInstances: {}, scan: {}, get: {} }, surfaces: {},
}] as unknown as readonly TriageAdmittedSourceV1[];
async function listOutsideIssues(input: unknown, scan?: OutsideIssues['scan']) {
  const { collections, control } = createTestkitCorpusCollections();
  const source = outsideIssue.source;
  control.sourceInstances.seed(toCorpusStoredValue({ instanceTag: `a${'0'.repeat(42)}`, sourceQualifiedId: `${source.pluginId}/${source.localId}`,
    lifecycle: CORPUS_SOURCE_INSTANCE_LIFECYCLE.active, configuredAtMs: 1, configured: outsideSource.configuredInstance }));
  // The host admission snapshot is the system boundary; the list itself is real.
  return listTriageEntries(TriageListEntriesInputV1Schema.parse(input), { sourceInstances: collections.sourceInstances,
    readSourceSnapshot: async () => ({ contributions: admittedOutsideSource }), executeScan: async () => scan?.() ?? outsideSource.scanResult, nowMs: () => Date.now() });
}
let refreshIssues: () => Promise<void> = async () => {};
function OutsideIssuesRead({ children, openAfterList }: React.PropsWithChildren<{ openAfterList?: boolean }>): React.ReactElement {
  const { refresh, readOwner, snapshot } = useTriageListWindow();
  React.useEffect(() => { refreshIssues = () => refresh('manual'); }, [refresh]);
  const publication = React.useMemo(() => createTriageRowBylinePublication(
    readOwner, snapshot.configuredSources, row => projectTriageWindowRow(row, new Map()),
  ), [readOwner, snapshot.configuredSources]);
  return <TriageRowBylinePublication.Provider value={publication}>{openAfterList && snapshot.window === undefined ? null : children}</TriageRowBylinePublication.Provider>;
}

async function openStory(open: Task, inventory: readonly Task[], viewer = 'owner', address?: ReturnType<typeof internalTaskRef>, firstList?: 'fails' | 'never answers', narrow = false,
  rows: React.ContextType<typeof TriageRowBylinePublication> = null, outside?: OutsideIssues,
  peopleDirectory?: NonNullable<Parameters<typeof createPluginUiRnwSemanticSurfaceAdapter>[0]>['peopleDirectory']) {
  const scope = { serverId: 'home', accountId: viewer };
  let todos = [...inventory];
  // The job page and an open issue list each watch the Account: closing one leaves the other listening.
  const listeners = new Set<Parameters<PluginUiDataClient['watchAccountData']>[1]>();
  const listener: Parameters<PluginUiDataClient['watchAccountData']>[1] = (...change) => { for (const next of [...listeners]) next(...change); };
  let lists = 0;
  let jobMenu: Parameters<NonNullable<React.ComponentProps<typeof TriageTaskStory>['onJobMenu']>>[0] = [];
  const onJobMenu: NonNullable<React.ComponentProps<typeof TriageTaskStory>['onJobMenu']> = items => { jobMenu = items; };
  let refuseEdit: 'task_dependency_cycle' | 'task_version_conflict' | 'task_blocker_added_after_start' | null = null;
  let offline = false;
  let failingLater: Promise<void> | undefined;
  const opens: unknown[] = [];
  const keptWorkflows: unknown[] = [];
  const workflowTabs: unknown[] = [];
  const openedRefs: unknown[] = [];
  const edits: Writes = [];
  const accepts: Writes = [];
  const creates: Writes = [];
  const notifications: string[] = [];
  const presentActionFailure: PluginUiHeldAction['presentActionFailure'] = async failure => ({
    reason: failure.errorCode === 'server_unreachable' ? 'Can’t reach this Home' : null,
    nextStep: null, technicalDetails: [],
  });
  const reorders: Array<ReturnType<typeof TodoReorderInputV1Schema.parse>> = [];
  let undoneOrder = inventory.filter(item => !item.done).map(item => item.id);
  let cancelDelete = false;
  let refuseAccept = false;
  let refuseDelete: 'task_graph_changed' | 'task_content_unavailable' | null = null;
  let refuseDeleteOf: string | undefined;
  let answering: Promise<void> | undefined;
  let answeringTransition: Promise<void> | undefined;
  const workflowSave = Promise.withResolvers<void>();
  let holdWorkflowSave = false;
  const settleDeletion: NonNullable<React.ComponentProps<typeof TriageTaskStory>['settleJobDeletion']> = {
    current: async () => true,
  };
  let sendOnDeparture: (() => void) | undefined;
  const sends: unknown[] = [];
  const expected = { children: 1, released: [], revision: 'phase-preview', group: true,
    parent: { taskId: job.id, title: job.title } } as const;
  const decline = () => new PluginError({ code: 'denied', message: 'The person declined. Nothing changed.',
    diagnostics: [{ severity: 'error', code: PLUGIN_ACTION_CURRENT_INTENT_REJECTED_CODE, message: PLUGIN_ACTION_CURRENT_INTENT_REJECTED_CODE }] });
  const shown = (items: Task[]): Task[] => {
    const ownerOf = (item: Task) => item.ownerAccountId ?? scope.accountId;
    const state = createTodoStateReaderV1(todos.map(todo => ({ ownerAccountId: ownerOf(todo), todo })),
      scope.accountId, new Set(), scope.accountId);
    return items.map(todo => {
      const shown = state.display(ownerOf(todo), todo.id);
      if (shown === undefined || shown.state === todo.state) return todo;
      return { ...todo, state: shown.state, done: shown.state === 'completed' || shown.state === 'canceled',
        ...(shown.completedAt === undefined ? {} : { completedAt: shown.completedAt }) };
    });
  };
  const list = (items: Task[] = todos): TaskList => ({ status: 'ok', scope, todos: shown(items), undoneOrder, completedOrder: [] });
  function sendDeletion(input: unknown) {
    const taskId = (input as { taskId: string }).taskId;
    sends.push(input);
    if (offline) return { status: 'failed', reason: 'server_unreachable' } as const;
    if (refuseDelete !== null && (refuseDeleteOf ?? taskId) === taskId) return { status: 'refused', reason: refuseDelete } as const;
    const parentId = todos.find(todo => todo.id === taskId)?.parentId;
    todos = todos.filter(todo => todo.id !== taskId).map(todo => {
      if (todo.parentId !== taskId) return todo;
      const { parentId: _removed, ...child } = todo;
      // The Home rewrites every Task it moves out.
      const version = (child.version ?? 0) + 1;
      return parentId === undefined ? { ...child, version } : { ...child, version, parentId };
    });
    return { status: 'deleted', scope, taskId } as const;
  }
  async function observe(item: Task) {
    const ref = internalTaskRef(item.id, item.ownerAccountId ?? viewer, viewer);
    const { source: _source, ...localRef } = ref;
    const source = await getInternalTask({
      v: 1, instance, localRef,
    }, {
      accountScope: scope, signal: new AbortController().signal,
      services: { actions: { execute: async (id: string) => id === 'tasks.internal.read'
        ? { status: 'applied', scope, todo: shown([item])[0] } : list(todos.filter(child => child.parentId === item.id)) } },
    } as unknown as TriageDataActionContext);
    if (source.kind !== 'present') throw new Error('Expected the Task source to read the opened Task');
    return { ref, source };
  }
  const { ref, source } = await observe(open);
  const relations = source.snapshot.relations;
  const onApplied = async () => {
    listener({ kind: 'internalTasks' } as Parameters<typeof listener>[0]);
  };
  function Story() {
    const entryRef = address ?? ref;
    const inventory = useTriageTaskInventory(entryRef.entryId);
    const job = useTriageJob({ entryRef, inventory });
    const prepareOwnAccept: OwnAccept = React.useRef(undefined);
    return <TriageJobNoticeSeat foot={null}><TaskPageYes job={job} prepare={prepareOwnAccept} onApplied={onApplied} /><Text testID="job-path" value={job.path.map(({ title }) => title).join(' / ')} /><TaskStoryPage narrow={narrow} entryRef={entryRef} sourceInstanceId={sourceInstanceId} jobRead={job} onJobMenu={onJobMenu} settleJobDeletion={settleDeletion} prepareOwnAccept={prepareOwnAccept}
      task={{ lead: null, controls: null, form: null,
        edit: open.access === 'view' ? null : { label: 'Edit notes', disabled: false, open() {} },
        relations: { blockedBy: { title: 'Blocked by', empty: (relations?.blockedBy ?? []).length === 0, list: (_placement: unknown, needs?: TriageTaskRelationInJobV1) => <><Text value="Task blockers" />
          {relations?.blockedBy?.length || needs === undefined ? null : <Text value={needs.emptyLabel} />}{needs?.create === undefined ? null
          : <RelationList accessibilityLabel="Needs" entries={[]} add={{ label: needs.addLabel, choices: [], create: needs.create, onAdd() {} }} />}</> }, subTasks: (relations?.children?.entries.length ?? 0) === 0 ? null
          : { title: 'Sub-tasks', list: () => <Text value="Task relations" /> } } }}
      notes={<Text value="Source notes" />} renderAgentStep={() => null} onApplied={onApplied} /></TriageJobNoticeSeat>;
  }
  const surface = defineUiSurface(() => outside === undefined
    ? <TriageRowBylinePublication.Provider value={rows}><Story /></TriageRowBylinePublication.Provider>
    : <OutsideIssuesRead openAfterList={outside.openAfterList}><Story /></OutsideIssuesRead>);
  const dataClient = { async watchAccountData(selection, next) {
    expect(selection).toEqual({ kind: 'internalTasks' });
    listeners.add(next);
    return { dispose() { listeners.delete(next); } };
  } } satisfies Pick<PluginUiDataClient, 'watchAccountData'>;
  let fixture!: PluginUiTestkit;
  await act(async () => { fixture = await createPluginUiTestkit({
    identity: { instanceId: 'job-story', mountNonce: 'job-story-composed' },
    authorPlugin: { id: 'happier.triage', version: '0.0.0' },
    surface: context => React.cloneElement(surface({ ...context, activity: { active: true }, hostApi: {
      ...context.hostApi,
      async executeAction<TAction extends PluginUiActionReference>(action: TAction, input?: NoInfer<PluginUiActionInputFor<TAction>>, options?: PluginUiActionExecutionOptions) {
        if (action === TRIAGE_TASKS_DELETE_ACTION_LOCAL_ID_V1 && options?.onHeld && !cancelDelete) {
          let finish!: (value: 'sent' | 'dropped') => void;
          const decision = new Promise<'sent' | 'dropped'>(resolve => { finish = resolve; });
          sendOnDeparture = () => finish('sent');
          options.onHeld({ send: sendOnDeparture, drop: () => finish('dropped'), decision, presentActionFailure,
            notify: message => { notifications.push(message); } });
          const outcome = await decision;
          sendOnDeparture = undefined;
          if (outcome === 'dropped') throw decline();
          // An admitted mutation reaches the Home even if the surface has disposed.
          await answering;
          return sendDeletion(input) as PluginUiActionResultFor<TAction>;
        }
        return context.hostApi.executeAction(action, input, options);
      },
    } }) as React.ReactElement<{ dataClient?: PluginUiDataClient }>,
      { dataClient: dataClient as PluginUiDataClient }),
    surfaceContext: createSurfaceContextFixture({ accountScope: scope }),
    adapter: createPluginUiRnwSemanticSurfaceAdapter({ overlays: true, peopleDirectory, ephemeralSharedScope: createTriageEphemeralSharedScopeFixture() }),
    handlers: { presentActionFailure: ({ failure }) => presentActionFailure(failure), notify: async ({ message }) => { notifications.push(message); }, openSurface: ({ view, subPath }: { view: unknown; subPath?: string }) => { opens.push(view); openedRefs.push(parseTriageRouteSubPathV1(subPath).selection); }, async executeAction({ action, input, signal }) {
      if (action === WORKFLOW_DEFINITION_CREATE_ACTION_ID_V1) {
        keptWorkflows.push(input);
        if (holdWorkflowSave) await workflowSave.promise;
        return {};
      }
      if (action === 'workspace.tabs.open') {
        workflowTabs.push(input);
        return {};
      }
      if (action === TRIAGE_REOBSERVE_ENTRY_ACTION_LOCAL_ID_V1 && outside?.exactRead !== undefined) {
        const request = TriageReobserveEntryInputV1Schema.parse(input);
        const result = await reobserveTriageEntry(request, {
          readSourceSnapshot: async () => ({ contributions: admittedOutsideSource }),
          readConfiguredInstance: async () => outsideSource.configuredInstance,
          executeGet: async (_operation, { localRef }) => {
            const answer = outsideSource.getResult;
            if (answer.kind !== 'present') throw new Error('Expected the source fixture to have issue notes');
            const designation = await outside.exactRead!(request.entryRef);
            return { ...answer, localRef, snapshot: { ...answer.snapshot, designation } };
          },
          nowMs: () => Date.now(), signal,
        });
        if (result.kind !== 'observed') return result;
        const { entryRef, ...observation } = result.observation;
        return { kind: 'observed', entryRef, observation: toTriageWireObservation(observation) };
      }
      if (action === TRIAGE_LIST_ENTRIES_ACTION_LOCAL_ID_V1) return await listOutsideIssues(input, outside?.scan);
      if (action === 'tasks.internal.list') {
        lists += 1;
        if (firstList === 'fails' && lists === 1) return { status: 'failed', reason: 'server_unreachable' };
        if (firstList === 'never answers' && lists === 1) return await new Promise<never>(() => {});
        return list();
      }
      if (action === 'tasks.internal.reorder') {
        const request = TodoReorderInputV1Schema.parse(input);
        if (offline) return { status: 'refused', reason: 'server_unreachable' };
        reorders.push(request);
        if (!('anchorId' in request.position)) throw new Error('Expected a move relative to a phase');
        const next = undoneOrder.filter(id => id !== request.sourceId);
        const anchor = next.indexOf(request.position.anchorId);
        if (anchor < 0) return { status: 'refused', reason: 'task_order_anchor_not_found' };
        next.splice(anchor + (request.position.placement === 'after' ? 1 : 0), 0, request.sourceId);
        undoneOrder = next;
        return { status: 'applied' };
      }
      if (action === 'tasks.internal.delete' || action === 'tasks.internal.read' || action === TRIAGE_TASKS_DELETE_ACTION_LOCAL_ID_V1) {
        if (offline) return { status: 'failed', reason: 'server_unreachable' };
        if (action === 'tasks.internal.delete') return { kind: 'approval_request_created', artifactId: 'review', actionId: action };
        const taskId = (input as { taskId: string }).taskId;
        if (action === 'tasks.internal.read') {
          const todo = todos.find(item => item.id === taskId);
          if (!todo) throw new Error('Expected to read a Task from the inventory');
          const preview = taskId === job.id ? {
            children: todos.filter(child => child.parentId === taskId).length, released: [], revision: 'job-preview', group: true,
          } : taskId === build.id ? expected : {
            children: 0, released: [], revision: 'task-preview', parent: { taskId: job.id, title: job.title },
          };
          return { status: 'applied', scope, todo: shown([todo])[0], preview };
        }
        // The App answers a declined question with a plain refusal and names the decline in its diagnostics.
        if (cancelDelete) throw decline();
        return sendDeletion(input);
      }
      if (action === TRIAGE_TASKS_TRANSITION_ACTION_LOCAL_ID_V1) {
        const request = TriageTransitionTaskActionInputV1Schema.parse(input);
        const { source: _source, ...localRef } = request.entryRef;
        if (offline) return { kind: 'failed', failure: { class: 'transient', code: 'server_unreachable' } };
        return transitionInternalTask({ v: 1, instance, localRef, transitionId: request.transitionId, claim: request.claim, expectedVersion: request.expectedVersion }, { accountScope: scope, signal: new AbortController().signal,
          services: { actions: { execute: async (id: string, input: { taskId: string; state?: Task['state']; claim?: { returnVersion: number }; expectedVersion?: number }) => {
            expect(id).toBe('tasks.internal.transition');
            accepts.push(input);
            await answeringTransition;
            if (refuseAccept) return { status: 'refused', reason: 'task_version_conflict' };
            const entry = todos.find(item => item.id === input.taskId)!;
            const state = input.state ?? 'completed';
            const todo = { ...entry, state, done: state === 'completed' };
            // As the Home answers it: what waited for this Task alone is ready once it is done.
            todos = todos.map(item => item === entry ? todo : item.blockedBy?.[0] === entry.id
              ? { ...item, readiness: todo.done ? { ready: true } : waitsForAnother } : item);
            return { status: 'applied', scope, todo };
          } } } } as unknown as TriageDataActionContext);
      }
      if (offline || failingLater !== undefined) {
        const late = failingLater;
        failingLater = undefined;
        await late;
        const unreachable = { status: 'failed', reason: 'server_unreachable' };
        if (action !== TRIAGE_TASKS_EDIT_ACTION_LOCAL_ID_V1) return unreachable;
        const { entryRef: { source: _source, ...localRef }, fields } = TriageEditTaskActionInputV1Schema.parse(input);
        return editInternalTask({ v: 1, instance, localRef, fields }, { accountScope: scope, signal: new AbortController().signal,
          services: { actions: { execute: async () => unreachable } } } as unknown as TriageDataActionContext);
      }
      if (action === 'tasks.internal.create') {
        const request = input as { fields: { title: string; parentId: { entryId: string } } };
        creates.push(request);
        if (outside !== undefined && outside.loose.length > 1 && !('useTask' in request)) return { status: 'task_choices', scope,
          choices: outside.loose.map(({ id, title }) => ({ task: { ownerAccountId: scope.accountId, taskId: id }, title })) };
        const todo = task('created', request.fields.title, { parentId: request.fields.parentId.entryId });
        todos = [...todos, todo];
        return { status: 'applied', scope, todo };
      }
      expect(action).toBe(TRIAGE_TASKS_EDIT_ACTION_LOCAL_ID_V1);
      const request = TriageEditTaskActionInputV1Schema.parse(input);
      edits.push(request);
      const { source: _source, ...localRef } = request.entryRef;
      return editInternalTask({ v: 1, instance, localRef, expectedVersion: request.expectedVersion, fields: request.fields }, {
        accountScope: scope, signal: new AbortController().signal,
        services: { actions: { execute: async (id: string, input: unknown) => {
          expect(id).toBe('tasks.internal.edit');
          const edit = InternalTaskEditInputSchema.parse(input);
          if ('expectedLeadSessionId' in edit || edit.fields === undefined) throw new Error('Expected a task fields edit');
          const entry = todos.find(item => item.id === edit.taskId)!;
          if (refuseEdit !== null) return { status: 'refused', reason: refuseEdit };
          if (edit.expectedVersion !== undefined && entry.version !== edit.expectedVersion) {
            return { status: 'refused', reason: 'task_version_conflict' };
          }
          const parent = edit.fields.parentId;
          const parentId = parent === undefined ? entry.parentId : typeof parent === 'string' ? parent : parent?.entryId;
          const { parentId: _oldParent, ...rest } = entry;
          const todo = { ...rest, ...(parentId === undefined ? {} : { parentId }), title: edit.fields.title ?? entry.title,
            ...(edit.fields.blockedBy == null ? {} : { blockedBy: edit.fields.blockedBy }),
            updatedAt: entry.updatedAt + 1, version: (entry.version ?? 0) + 1 };
          todos = todos.map(item => item === entry ? todo : item);
          return { status: 'applied', scope, todo };
        } } },
      } as unknown as TriageDataActionContext);
    } },
  }); });
  return { listReads: () => lists, opens, keptWorkflows, workflowTabs, openedRefs, edits, accepts, creates, expected, notifications, reorders, sends, refuseDelete: (reason: NonNullable<typeof refuseDelete> = 'task_graph_changed', of?: string) => { refuseDelete = reason; refuseDeleteOf = of; },
    holdWorkflowSave: () => { holdWorkflowSave = true; return () => act(async () => { workflowSave.resolve(); }); },
    holdTransition: () => {
      const answer = Promise.withResolvers<void>();
      answeringTransition = answer.promise;
      return () => act(async () => { answer.resolve(); });
    },
    holdAnswer: () => { let answer!: () => void; answering = new Promise<void>(resolve => { answer = resolve; }); return () => act(async () => { answer(); }); }, settleDeletion,
    leave: () => act(async () => { await fixture.dispose(); sendOnDeparture?.(); }), getMenu: () => jobMenu,
    // The connection is back: the watch reports it without naming a change.
    reconnectHome: () => act(async () => { listener(); }),
    renameFromAnotherPage: (taskId: string, title: string) => act(async () => {
      todos = todos.map(row => row.id === taskId ? { ...row, title, updatedAt: row.updatedAt + 1 } : row);
      listener({ kind: 'internalTasks' } as Parameters<typeof listener>[0]);
    }),
    recoverHome: () => act(async () => { listener({ kind: 'internalTasks' } as Parameters<typeof listener>[0]); }), declineDelete: () => { cancelDelete = true; }, refuseEdits: (reason: NonNullable<typeof refuseEdit>) => { refuseEdit = reason; }, refuseAccept: (refuse: boolean) => { refuseAccept = refuse; }, goOffline: () => { offline = true; },
    failNextLater: () => { let fail!: () => void; failingLater = new Promise<void>(resolve => { fail = resolve; }); return () => act(async () => { fail(); }); }, comeBack: () => { offline = false; },
    dispose: () => act(async () => { await fixture.dispose(); }) };
}

function section(id: string): HTMLElement {
  const element = document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
  if (element === null) throw new Error(`Missing section ${id}`);
  return element;
}

async function measure(id: string) {
  // jsdom provides no geometry. Pass the viewport width through RNW's real layout callback.
  const onLayout = Reflect.get(section(id), '__reactLayoutHandler');
  await act(async () => { onLayout({ nativeEvent: { layout: { x: 0, y: 0, width: 1100, height: 900 } } }); });
}

async function pressLabel(label: string) {
  const control = [...document.querySelectorAll<HTMLElement>('[role="button"], [role="radio"], button')]
    .find(node => (node.getAttribute('aria-label') ?? node.textContent) === label);
  if (control === undefined) throw new Error(`Missing control ${label}`);
  await act(async () => { control.click(); });
}

it('opens a job’s picture and phases, while an ordinary Task keeps its source story', async () => {
  const ui = await openStory(job, [job, build, review, empty]);
  try {
    await measure('triage-job-picture');
    expect(section('triage-job-picture').querySelector('svg path[d^="M"]')).not.toBeNull();
    expect(section('triage-job-sub-tasks').textContent).toContain(build.title);
    expect(section('triage-job-sub-tasks').textContent).toContain(empty.title);
    await act(async () => { section('triage-job-sub-tasks').querySelector<HTMLElement>(`[aria-label^="${build.title}"]`)!.click(); });
    expect(ui.opens).toEqual([TRIAGE_TASK_DETAIL_DESTINATION_V1]);
  } finally { await ui.dispose(); }
  const ordinary = task('ordinary', 'Ordinary task');
  const leaf = await openStory(ordinary, [ordinary]);
  try {
    expect(section('triage-task-story:notes').textContent).toContain('Source notes');
    expect(document.querySelector('[data-testid="triage-job-picture"]')).toBeNull();
    expect(leaf.listReads()).toBe(1);
  } finally { await leaf.dispose(); }
});

it('reads a phase as the Task Actions do, whatever its Tasks alone would say', async () => {
  const backlog = task('backlog', 'Backlog phase', { group: true, parentId: job.id, state: 'backlog' });
  const closed = task('closed', 'Closed phase', { group: true, parentId: job.id, state: 'completed', done: true });
  const ui = await openStory(job, [job, build, backlog, closed,
    task('canceled', 'Canceled child', { parentId: build.id, state: 'canceled', done: true }),
    task('finished', 'Finished child', { parentId: backlog.id, state: 'completed', done: true }),
    task('left', 'Open child', { parentId: closed.id })]);
  try {
    await measure('triage-job-picture');
    const heading = (phase: Task) => section('triage-job-picture').querySelector(`[aria-label^="${phase.title},"]`)?.getAttribute('aria-label');
    const row = (phase: Task) => section('triage-job-sub-tasks').querySelector(`[aria-label^="${phase.title},"]`)?.getAttribute('aria-label');
    // Nothing was done in the first, and somebody put the second back on purpose.
    for (const phase of [build, backlog]) {
      expect(heading(phase)).toContain('1 of 1');
      expect(heading(phase)).not.toContain('Done');
      expect(row(phase)).not.toContain('Every Task in it is done');
    }
    // A person closed the third while a Task in it is open: closed is what everybody reads.
    expect(heading(closed)).toContain('Done');
    expect(row(closed)).toContain('0 of 1');
  } finally { await ui.dispose(); }
});

it('shows nested part progress in the job picture, phase rows, and Flow', async () => {
  const finished = task('finished', 'Finished phase', { group: true, parentId: job.id, state: 'completed', done: true });
  const underway = task('underway', 'Underway phase', { group: true, parentId: job.id, state: 'started' });
  const part = (id: string, parent: Task) => task(id, id, { group: true, parentId: parent.id });
  const parts = [part('f1', finished), part('f2', finished), part('u1', underway), part('u2', underway), part('e1', empty)];
  const leaf = (parent: Task, done: boolean) => task(`task-${parent.id}`, `Task of ${parent.title}`,
    { parentId: parent.id, state: done ? 'completed' : 'unstarted', done });
  const ui = await openStory(job, [job, finished, underway, empty, ...parts,
    ...parts.slice(0, 4).map((parent, index) => leaf(parent, index < 3))]);
  const label = (id: string, phase: Task) => section(id).querySelector(`[aria-label^="${phase.title},"]`)?.getAttribute('aria-label');
  const tasks = 'triage-job-sub-tasks';
  const picture = 'triage-job-picture';
  try {
    await measure(picture);
    expect.soft(section('triage-job-top').textContent).toContain('3 of 4 done');
    expect.soft(label(picture, finished)).toContain('Done');
    expect.soft(label(picture, underway)).toContain('1 of 2');
    expect.soft(label(picture, empty)).toContain('Empty');
    expect.soft(label(tasks, finished)).toContain('2 of 2, Every Task in it is done');
    expect.soft(label(tasks, underway)).toContain('1 of 2');
    expect.soft(label(tasks, empty)).toContain('Empty, Nothing in it yet');
    await pressLabel('Flow');
    await measure('collection-flow');
    expect.soft(label('collection-flow', finished)).toContain('2 of 2');
    expect.soft(label('collection-flow', underway)).toContain('1 of 2');
    expect.soft(label('collection-flow', empty)).toContain('Empty');
    const graph = () => section('collection-flow');
    const flowNode = (item: Task) => graph().querySelector<HTMLElement>(
      `[data-testid*="-node-"][aria-label^="${item.title},"]`,
    );
    const nestedPhase = parts[3]!;
    const nestedTask = leaf(nestedPhase, false);
    expect(flowNode(nestedPhase)).toBeNull();
    await act(async () => { flowNode(underway)!.click(); });
    expect(flowNode(nestedPhase)).not.toBeNull();
    expect(flowNode(nestedTask)).toBeNull();
    await act(async () => { flowNode(nestedPhase)!.click(); });
    expect(flowNode(nestedTask)).not.toBeNull();
    await act(async () => { flowNode(underway)!.click(); });
    expect(flowNode(nestedTask)).toBeNull();
  } finally { await ui.dispose(); }
});

it('says there are no blockers on the page of a free Backlog Task', async () => {
  const backlog = task('backlog', 'Paint the gate', { parentId: build.id, state: 'backlog' });
  const ui = await openStory(backlog, [job, build, backlog]);
  try {
    expect(document.body.textContent).toContain('It waits for nothing');
  } finally { await ui.dispose(); }
});

it('says Backlog once in a sub-task row and Flow node', async () => {
  const backlog = task('backlog', 'Paint the gate', { parentId: build.id, state: 'backlog' });
  const ui = await openStory(build, [job, build, backlog]);
  const label = (id: string) => section(id).querySelector(`[aria-label^="${backlog.title},"]`)?.getAttribute('aria-label');
  try {
    expect.soft(label('triage-job-sub-tasks')?.split(', ').filter(part => part === 'Backlog')).toEqual(['Backlog']);
    await pressLabel('Flow');
    await measure('collection-flow');
    expect(label('collection-flow')).toBe('Paint the gate, Backlog');
  } finally { await ui.dispose(); }
});

it('keeps a phase open while its only child is ready for review', async () => {
  const ui = await openStory(build, [job, build, review]);
  try {
    expect(section('job-path').textContent).toBe(job.title);
    expect(section('triage-job-sub-tasks').textContent).toMatch(/ready for review/i);
    expect(section('triage-job-top').textContent).toMatch(/0 of 1 done/i);
  } finally { await ui.dispose(); }
});

it('says each Task of a short job once, without a filter or a search', async () => {
  const short = task('short', 'Easter window');
  const paint = task('paint', 'Paint the back wall', { parentId: short.id });
  const signs = task('signs', 'Write the small signs', { parentId: short.id, blockedBy: [paint.id] });
  const ui = await openStory(short, [short, paint, signs]);
  try {
    expect(section('triage-job-top').textContent).toMatch(/0 of 2 done/i);
    expect(section('triage-job-top').textContent).not.toContain(paint.title);
    expect(section('triage-job-sub-tasks').textContent).toContain(paint.title);
    expect(document.querySelector('input[placeholder="Find a Task"]')).toBeNull();
    expect(section('triage-job-sub-tasks').textContent).not.toContain('Mine');
  } finally { await ui.dispose(); }
});

it('keeps the counts and the choice of List, Board and Flow with the Tasks on a phone', async () => {
  const ui = await openStory(build, [job, build, review], 'owner', undefined, undefined, true);
  try {
    expect(section('triage-job-top').textContent).not.toMatch(/done\s*·/);
    await pressLabel('Board');
    expect(section('triage-job-sub-tasks').textContent).toMatch(/Can start.*Working.*Done/s);
    expect(section('triage-job-sub-tasks').textContent).not.toContain('Needs you');
    expect(section('triage-job-sub-tasks').textContent).toContain(review.title);
  } finally { await ui.dispose(); }
});

it('names the colleague who took a Task under Working', async () => {
  const taken = task('taken', 'Paint the shop', { parentId: job.id, state: 'started', owner: 'peer',
    ask: { to: 'peer', by: 'owner', at: 1, answer: 'taken', answeredAt: 2 } });
  const ui = await openStory(job, [job, taken], 'owner', undefined, undefined, false, null, undefined, ({ enabled }) => ({
    status: enabled ? 'ready' : 'idle', retry: () => undefined,
    people: enabled ? [{ accountId: 'peer', name: 'Taylor' }] : [],
  }));
  try {
    await pressLabel('Board');
    const tasks = section('triage-job-sub-tasks');
    expect(tasks.textContent).toContain('Working');
    expect(tasks.textContent).toContain('Taylor works on it');
  } finally { await ui.dispose(); }
});

it('accepts work that came back from its phase, and says on the card what stopped it', async () => {
  const other = task('other', 'Write the help', { parentId: build.id });
  const ui = await openStory(build, [job, build, review, other]);
  const top = () => section('triage-job-top').textContent;
  try {
    expect(top()).toContain(`Ready for review${review.title}It came back.`);
    expect(top()).not.toContain(other.title);
    ui.refuseAccept(true);
    await pressLabel('Accept');
    expect(section('triage-task-review').textContent).toMatch(/changed/i);
    ui.refuseAccept(false);
    ui.goOffline();
    const reads = ui.listReads();
    await pressLabel('Accept');
    expect(section('triage-task-review').textContent).toContain('Can’t reach this Home');
    expect(ui.listReads()).toBe(reads);
    ui.comeBack();
    await pressLabel('Accept');
    expect(document.querySelector('[data-testid="triage-task-review"]')).toBeNull();
    expect(top()).toMatch(/1 of 2 done/);
  } finally { await ui.dispose(); }
});

it('says that a phase is done after its last yes, what can start now, and takes the yes back', async () => {
  const next = task('next', 'Buy a cup and return it', { parentId: empty.id, blockedBy: [review.id], readiness: waitsForAnother });
  const ui = await openStory(build, [job, build, review, empty, next]);
  const notice = () => section('triage-job-notice').textContent;
  try {
    await pressLabel('Accept');
    expect(section('triage-job-top').textContent).toContain('What came back');
    expect(notice()).toContain('Build phase is done');
    expect(notice()).toContain('“Buy a cup and return it” in Empty phase can start now.');
    await pressLabel('Undo');
    expect(ui.accepts.at(-1)).toEqual({ taskId: review.id, state: 'ready_for_review' });
    expect(section('triage-task-review').textContent).toContain(review.title);
    expect(document.querySelector('[data-testid="triage-job-notice"]')).toBeNull();
  } finally { await ui.dispose(); }

  const more = await openStory(build, [job, build, review, task('other', 'Write the help', { parentId: build.id })]);
  try {
    await pressLabel('Accept');
    expect(notice()).toContain('You accepted “Check the build”');
    expect(notice()).not.toContain('is done');
  } finally { await more.dispose(); }

  const after = task('after', 'Send one to yourself', { parentId: build.id, blockedBy: [review.id], readiness: waitsForAnother });
  const same = await openStory(build, [job, build, review, after]);
  try {
    await pressLabel('Accept');
    expect(notice()).toContain('“Send one to yourself” can start now.');
  } finally { await same.dispose(); }

  const backlog = { ...build, state: 'backlog' as const };
  const held = await openStory(backlog, [job, backlog, review]);
  try {
    await pressLabel('Accept');
    expect(notice()).toContain('You accepted “Check the build”');
    expect(notice()).not.toContain('is done');
  } finally { await held.dispose(); }

  // Somebody who sees only part of the job reads no claim about the whole phase.
  const shared = [job, build, review].map(item => ({ ...item, ownerAccountId: 'owner', access: 'edit' as const }));
  const guest = await openStory(shared[1]!, shared, 'guest');
  try {
    await pressLabel('Accept');
    expect(notice()).toContain('You accepted “Check the build”');
  } finally { await guest.dispose(); }
});

it('shares one Undo card between Accept and Delete in either order', async () => {
  const first = task('first-delete', 'Remove the old draft', { parentId: build.id });
  const second = task('second-delete', 'Remove the spare draft', { parentId: build.id });
  const ui = await openStory(build, [job, build, review, first, second]);
  const answer = ui.holdAnswer();
  const notice = () => {
    const cards = document.querySelectorAll('[data-testid="triage-job-notice"]');
    expect(cards).toHaveLength(1);
    expect(cards[0]!.textContent).toContain('Undo');
    return cards[0]!.textContent;
  };
  try {
    await pressLabel(`More for ${first.title}`);
    await pressMenuItem('Delete');
    expect(notice()).toContain(`“${first.title}” is deleted`);
    expect(ui.sends).toHaveLength(0);

    await pressLabel('Accept');
    expect(ui.accepts).toHaveLength(0);
    await answer();
    expect(ui.sends).toEqual([expect.objectContaining({ taskId: first.id })]);
    expect(ui.accepts).toEqual([expect.objectContaining({ taskId: review.id })]);
    expect(notice()).toContain(`You accepted “${review.title}”`);

    await pressLabel(`More for ${second.title}`);
    await pressMenuItem('Delete');
    expect(notice()).toContain(`“${second.title}” is deleted`);
    await pressLabel('Undo');
    expect(document.querySelector('[data-testid="triage-job-notice"]')).toBeNull();
    expect(section('triage-job-sub-tasks').textContent).toContain(second.title);
    expect(section('triage-job-sub-tasks').textContent).not.toContain(first.title);
    expect(ui.sends).toHaveLength(1);
    expect(ui.accepts).toHaveLength(1);
  } finally { await answer(); await ui.dispose(); }
});

it('own-page delete repair keeps the newer Delete undo when an earlier Accept undo is refused', async () => {
  const spare = task('spare', 'Spare task', { parentId: build.id });
  const ui = await openStory(build, [job, build, review, spare]);
  await pressLabel('Accept');
  const answer = ui.holdTransition();
  try {
    ui.refuseAccept(true);
    await pressLabel('Undo');
    await pressLabel('More for Spare task');
    await pressMenuItem('Delete');
    expect(section('triage-job-notice').textContent).toContain('“Spare task” is deleted');
    await answer();
    expect(section('triage-job-notice').textContent).toContain('“Spare task” is deleted');
    expect(ui.notifications).toEqual([expect.stringContaining('“Check the build” stays done')]);
    await pressLabel('Undo');
    expect(ui.sends).toHaveLength(0);
    expect(section('triage-job-sub-tasks').textContent).toContain(spare.title);
  } finally { await answer(); await ui.dispose(); }
});

it('says the same on the Task’s own page after its yes, and says when the way back was refused', async () => {
  const ui = await openStory(review, [job, build, review, empty]);
  const notice = () => section('triage-job-notice').textContent;
  try {
    await pressLabel('Yes on its own page');
    expect(notice()).toContain('Build phase is done');
    ui.refuseAccept(true);
    await pressLabel('Undo');
    expect(ui.accepts.at(-1)).toEqual({ taskId: review.id, state: 'ready_for_review' });
    expect(notice()).toContain('“Check the build” stays done');
  } finally { await ui.dispose(); }
});

it('opens work that came back from its row and from its card on the Board, where every group has its place', async () => {
  const ui = await openStory(job, [job, build, review, empty]);
  try {
    await pressLabel('Board');
    expect(section('triage-job-sub-tasks').textContent).toMatch(/Needs you.*Can start.*Working.*Waiting.*Ready for review.*Done/s);
    await pressLabel(`Look at it, ${review.title}`);
    expect(ui.opens).toEqual([TRIAGE_TASK_DETAIL_DESTINATION_V1]);
  } finally { await ui.dispose(); }
  const list = await openStory(build, [job, build, review]);
  try {
    await pressLabel(`Look at it, ${review.title}`);
    expect(list.opens).toEqual([TRIAGE_TASK_DETAIL_DESTINATION_V1]);
  } finally { await list.dispose(); }
});

it('says under each finished Task when that was, the latest first, and folds a long row of them', async () => {
  const finished = Array.from({ length: 7 }, (_, index) => task(`done-${index + 1}`, `Finished ${index + 1}`,
    { parentId: build.id, state: 'completed', done: true, completedAt: Date.UTC(2026, 2, 11 + index, 12) }));
  const ui = await openStory(build, [job, build, ...finished]);
  const tasks = () => section('triage-job-sub-tasks').textContent;
  try {
    expect(tasks()).toMatch(/Done\s*7.*Finished 7(?:March 17|17 March).*Finished 6.*Finished 5.*Finished 4.*3 more/s);
    expect(tasks()).not.toContain('Finished 3');
    await pressLabel('3 more');
    expect(tasks()).toContain('Finished 1');
    expect(tasks()).not.toContain('more');
  } finally { await ui.dispose(); }
});

it('preserves the published issue number in List, Board and Flow for the Task that names it', async () => {
  const about = { source: { pluginId: 'happier.linear', localId: 'linear-issues' }, kindId: 'issue',
    collisionScope: 'linear', entryId: '09b71e77-fa1d-40c5-b1a4-863aaac19b93' };
  const tracked = task('tracked', 'Repair checkout', { parentId: job.id, about });
  const plain = task('plain', 'Write the help', { parentId: job.id });
  const hidden = task('hidden', 'Check the logs', { parentId: job.id, about: { ...about, entryId: 'hidden-outside-address' } });
  const key = triageEntryRowKey(about);
  const published = { entryRef: about, key, designation: 'SHOP-31', scopeLabel: 'Shop' };
  const listeners = new Set<() => void>();
  let readable = true;
  const ui = await openStory(job, [job, tracked, plain, hidden], 'owner', undefined, undefined, false, {
    configuredSources: [],
    readRow: ref => ref === key && readable ? published : undefined,
    subscribeRow: (ref, listener) => {
      if (ref !== key) return () => {};
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  });
  const expectMarks = (container: HTMLElement) => {
    const row = (item: Task) => {
      const itemRow = container.querySelector(`[aria-label^="${item.title},"]`);
      expect(itemRow, item.title).not.toBeNull();
      return itemRow!;
    };
    expect(row(tracked).getAttribute('aria-label')).toContain('SHOP-31');
    expect(row(plain).getAttribute('aria-label')).not.toContain('SHOP-31');
    expect(row(hidden).getAttribute('aria-label')).not.toContain('SHOP-31');
    // Board separates the card's visual contents from its press target.
    expect(container.textContent).toContain('SHOP-31');
    expect(container.textContent).not.toContain(about.entryId);
    expect(container.textContent).not.toContain('hidden-outside-address');
  };
  try {
    expectMarks(section('triage-job-sub-tasks'));
    await pressLabel('Board');
    expectMarks(section('triage-job-sub-tasks'));
    await pressLabel('Flow');
    await measure('collection-flow');
    expectMarks(section('collection-flow'));
    await act(async () => {
      readable = false;
      listeners.forEach(listener => listener());
    });
    expect(section('collection-flow').textContent).not.toContain('SHOP-31');
  } finally { await ui.dispose(); }
});

it('preserves the published issue number in List, Board and Flow when the list never loaded the issue', async () => {
  const about = { ...outsideIssue, entryId: 'opaque-outside-window' };
  const tracked = task('tracked-away', 'Repair checkout', { parentId: job.id, about });
  const same = task('same-address', 'Recheck checkout', { parentId: job.id, about: { ...about } });
  const disconnected = task('disconnected', 'Check the logs', { parentId: job.id,
    about: { ...about, source: { pluginId: 'happier.linear', localId: 'linear-issues' } } });
  const reads: (typeof outsideIssue)[] = [];
  const answer = Promise.withResolvers<string>();
  const ui = await openStory(job, [job, tracked, same, disconnected], 'owner', undefined, undefined, false, null, {
    loose: [],
    exactRead: async ref => { reads.push(ref); return answer.promise; },
  });
  const list = () => section('triage-job-sub-tasks');
  const expectNumbers = (container: HTMLElement) => {
    expect(container.textContent).toContain('#67');
    for (const piece of [tracked, same, disconnected]) {
      const row = container.querySelector(`[aria-label^="${piece.title},"]`);
      expect(row, piece.title).not.toBeNull();
      expect(row!.getAttribute('aria-label')?.includes('#67'), piece.title).toBe(piece !== disconnected);
    }
    expect(container.textContent).not.toContain(about.entryId);
  };
  try {
    await act(async () => { await refreshIssues(); });
    const expectMarksWhilePending = (container: HTMLElement) => {
      const slots = container.querySelectorAll('[data-testid="triage-job-issue"]');
      expect(slots).toHaveLength(3);
      // Each slot has a mounted source mark and reserves its number line.
      for (const slot of slots) expect(slot.children).toHaveLength(2);
      expect(container.textContent).not.toContain('#67');
    };
    expectMarksWhilePending(list());
    await pressLabel('Board');
    expectMarksWhilePending(list());
    await pressLabel('Flow');
    await measure('collection-flow');
    const flow = section('collection-flow');
    expectMarksWhilePending(flow);
    const issueSlots = [...flow.querySelectorAll('[data-testid="triage-job-issue"]')];
    expect(reads).toEqual([about]);
    await act(async () => { answer.resolve('#67'); });
    expectNumbers(flow);
    expect([...flow.querySelectorAll('[data-testid="triage-job-issue"]')]).toEqual(issueSlots);
    await pressLabel('Board');
    expectNumbers(list());
    await pressLabel('List');
    expectNumbers(list());
    expect(reads).toEqual([about]);
  } finally { await ui.dispose(); }
});

it('does not read the surrounding job issues on a Task page', async () => {
  const leaf = task('ordinary-piece', 'Write the checklist', { parentId: job.id });
  const about = { ...outsideIssue, entryId: 'outside-sibling' };
  const sibling = task('outside-piece', 'Repair checkout', { parentId: job.id, about });
  const reads: (typeof outsideIssue)[] = [];
  const ui = await openStory(leaf, [job, leaf, sibling], 'owner', undefined, undefined, false, null, {
    loose: [],
    exactRead: async ref => { reads.push(ref); return '#67'; },
  });
  try {
    await act(async () => { await refreshIssues(); });
    expect(document.querySelector('[data-testid="triage-job-sub-tasks"]')).toBeNull();
    expect(reads).toEqual([]);
  } finally { await ui.dispose(); }
});

it('uses one exact read when the mounted job loses a published issue', async () => {
  const tracked = task('tracked-before-eviction', 'Repair checkout', { parentId: job.id, about: outsideIssue });
  const scans = outsideSource.scanResult;
  if (scans.kind !== 'complete') throw new Error('Expected the source fixture to finish its scan');
  let inWindow = true;
  const reads: (typeof outsideIssue)[] = [];
  const ui = await openStory(job, [job, tracked], 'owner', undefined, undefined, false, null, {
    loose: [],
    openAfterList: true,
    scan: () => ({ ...scans, observations: scans.observations.flatMap(observation =>
      inWindow && observation.kind === 'present'
        ? [{ ...observation, snapshot: { ...observation.snapshot, designation: '#67' } }] : []) }),
    exactRead: async ref => { reads.push(ref); return '#68'; },
  });
  const tasks = () => section('triage-job-sub-tasks').textContent;
  try {
    await act(async () => { await refreshIssues(); });
    expect(tasks()).toContain('#67');
    expect(reads).toEqual([]);
    inWindow = false;
    await act(async () => { await refreshIssues(); });
    expect(tasks()).toContain('#68');
    expect(reads).toEqual([outsideIssue]);
  } finally { await ui.dispose(); }
});

it('puts finished Tasks aside in Flow until they are asked for', async () => {
  const made = task('made', 'Choose the colours', { parentId: build.id, state: 'completed', done: true });
  const next = task('next', 'Paint the wall', { parentId: build.id, blockedBy: [internalTaskRef(made.id, 'owner', 'owner')] });
  const ui = await openStory(build, [job, build, made, next]);
  const tasks = () => section('triage-job-sub-tasks').textContent;
  try {
    await pressLabel('Flow');
    expect(tasks()).toContain(next.title);
    expect(tasks()).not.toContain(made.title);
    await pressLabel('1 done before this');
    expect(tasks()).toContain(made.title);
  } finally { await ui.dispose(); }
});

it('says on a phone what of a phase can go on now and what comes after that', async () => {
  const paint = task('paint', 'Paint the wall', { parentId: build.id });
  const hang = task('hang', 'Hang the lamps', { parentId: build.id, blockedBy: [internalTaskRef(paint.id, 'owner', 'owner')] });
  const ui = await openStory(build, [job, build, paint, hang], 'owner', undefined, undefined, true);
  try {
    await pressLabel('Flow');
    expect(section('triage-job-sub-tasks').textContent).toMatch(/Now.*Paint the wall.*After that.*Hang the lamps/s);
  } finally { await ui.dispose(); }
});

it('knows an empty phase by the address a shared link carries', async () => {
  const ui = await openStory(empty, [job, build, review, empty], 'owner', internalTaskRef(empty.id, 'owner', 'recipient'));
  try {
    expect(section('job-path').textContent).toContain(job.title);
    expect(section('triage-job-sub-tasks').textContent).toMatch(/nothing in it yet/i);
  } finally { await ui.dispose(); }
});

it('names what waits for a piece opened by such an address', async () => {
  const later = task('later', 'Write the news', { parentId: build.id, blockedBy: [review.id] });
  const ui = await openStory(review, [job, build, review, later], 'owner', internalTaskRef(review.id, 'owner', 'recipient'));
  try {
    expect(document.querySelector('[data-testid^="triage-job-then."]')?.textContent).toContain(later.title);
  } finally { await ui.dispose(); }
});

it('makes another Task wait for the open one from its own page', async () => {
  const later = task('later', 'Write the news', { parentId: build.id });
  const ui = await openStory(review, [job, build, review, later]);
  try {
    expect(section('triage-task-story:then').textContent).toContain('Nothing waits for it.');
    await pressLabel('Add what comes after');
    const choice = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(node => node.textContent?.includes(later.title))!;
    await act(async () => { choice.click(); });
    expect(ui.edits).toEqual([expect.objectContaining({ entryRef: internalTaskRef(later.id, 'owner', 'owner'),
      fields: { blockedBy: [internalTaskRef(review.id, 'owner', 'owner')] } })]);
    expect(section('triage-task-story:then').textContent).toContain(later.title);
  } finally { await ui.dispose(); }
});

async function writeInPicker(button: string, words: string) {
  await pressLabel(button);
  const field = document.querySelector<HTMLInputElement>('input[placeholder="Find a Task, or write a new one"]')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, words);
    field.dispatchEvent(new Event('input', { bubbles: true }));
  });
  const row = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(node => node.textContent === `New Task “${words}”`)!;
  await act(async () => { row.click(); });
}

it('writes a new Task that comes after the open one, in one press', async () => {
  const ui = await openStory(review, [job, build, review]);
  try {
    await writeInPicker('Add what comes after', 'Tell the shop');
    expect(ui.creates).toEqual([{ fields: { title: 'Tell the shop', parentId: internalTaskRef(build.id, 'owner', 'owner'),
      blockedBy: [internalTaskRef(review.id, 'owner', 'owner')] } }]);
  } finally { await ui.dispose(); }
});

it('writes a new Task the open one waits for, and links it again without writing it twice', async () => {
  const open = task('open', 'Print it', { parentId: build.id });
  const ui = await openStory(open, [job, build, review, open]);
  try {
    ui.refuseEdits('task_version_conflict');
    await writeInPicker('Add what it needs', 'Order the paper');
    expect(ui.creates).toEqual([{ fields: { title: 'Order the paper', parentId: internalTaskRef(build.id, 'owner', 'owner') } }]);
    expect(ui.edits).toEqual([expect.objectContaining({ entryRef: internalTaskRef(open.id, 'owner', 'owner'),
      fields: { blockedBy: [internalTaskRef('created', 'owner', 'owner')] } })]);
    await vi.waitFor(async () => { await act(async () => {}); expect(document.body.textContent).toContain('“Order the paper” was added, but “Print it” doesn’t wait for it yet'); });
    expect(ui.creates).toHaveLength(1);
  } finally { await ui.dispose(); }
});

it('opens an empty phase and creates a Task within it', async () => {
  const ui = await openStory(empty, [job, build, review, empty]);
  try {
    expect(section('job-path').textContent).toContain(job.title);
    expect(section('triage-job-sub-tasks').textContent).toMatch(/nothing in it yet/i);
    expect(section('triage-job-top').textContent).not.toMatch(/0 of 0/);
    await pressLabel('Add a Task');
    const input = document.querySelector<HTMLInputElement>('input[placeholder="What has to be done?"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'New Task');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await pressLabel('Add');
    expect(ui.creates).toEqual([{ fields: { title: 'New Task', parentId: internalTaskRef(empty.id, 'owner', 'owner') } }]);
    expect(section('triage-job-sub-tasks').textContent).toContain('New Task');
  } finally { await ui.dispose(); }
});

async function typeTask(words: string) {
  const input = document.querySelector<HTMLInputElement>('input[placeholder="What has to be done?"]')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, words);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  return input;
}
const issueRow = () => [...document.querySelectorAll<HTMLElement>('[data-testid="triage-job-issues"] [role="link"], [data-testid="triage-job-issues"] [role="button"]')]
  .find(node => node.textContent?.includes(outsideTitle));

it('adds an issue from a connected source as a Task of the phase, by the entry list of the message field', async () => {
  const ui = await openStory(empty, [job, build, review, empty], 'owner', undefined, undefined, false, null, { loose: [] });
  try {
    await act(async () => { await refreshIssues(); });
    await pressLabel('Add a Task');
    await typeTask(outsideTitle.slice(0, 8));
    await act(async () => { issueRow()!.click(); });
    expect(document.querySelector<HTMLInputElement>('input[placeholder="What has to be done?"]')!.value).toBe(outsideTitle);
    expect(document.querySelector('[data-testid="triage-job-issues"]')).toBeNull();
    await pressLabel('Add');
    expect(ui.creates).toEqual([expect.objectContaining({ fields: expect.objectContaining({ title: outsideTitle, parentId: internalTaskRef(empty.id, 'owner', 'owner'), about: outsideIssue }) })]);
  } finally { await ui.dispose(); }
});

it('writes an ordinary Task when the person goes on typing past the issues', async () => {
  const ui = await openStory(empty, [job, build, review, empty], 'owner', undefined, undefined, false, null, { loose: [] });
  try {
    await act(async () => { await refreshIssues(); });
    await pressLabel('Add a Task');
    const words = outsideTitle.slice(0, 8).trim();
    await typeTask(words);
    expect(issueRow()).toBeDefined();
    await pressLabel('Add');
    expect(ui.creates).toEqual([{ fields: { title: words, parentId: internalTaskRef(empty.id, 'owner', 'owner') } }]);
  } finally { await ui.dispose(); }
});

it('opens the Task an issue already has in this job', async () => {
  const has = task('has', 'Look into it', { parentId: build.id, about: outsideIssue, readiness: { ready: true } });
  const ui = await openStory(empty, [job, build, review, empty, has], 'owner', undefined, undefined, false, null, { loose: [] });
  try {
    await act(async () => { await refreshIssues(); });
    await pressLabel('Add a Task');
    await typeTask(outsideTitle.slice(0, 8));
    expect(issueRow()!.textContent).toContain('Can start');
    await act(async () => { issueRow()!.click(); });
    expect(ui.openedRefs).toEqual([internalTaskRef(has.id, 'owner', 'owner')]);
    expect(ui.creates).toEqual([]);
  } finally { await ui.dispose(); }
});

it('asks which of several own Tasks about the issue moves here, and Cancel takes the question back first', async () => {
  const loose = [task('first', 'First loose', { about: outsideIssue }), task('second', 'Second loose', { about: outsideIssue })];
  const ui = await openStory(empty, [job, build, review, empty, ...loose], 'owner', undefined, undefined, false, null, { loose });
  try {
    await act(async () => { await refreshIssues(); });
    await pressLabel('Add a Task');
    await typeTask(outsideTitle.slice(0, 8));
    await act(async () => { issueRow()!.click(); });
    await pressLabel('Add');
    const question = 'Several of your tasks are about this';
    expect(document.body.textContent).toContain(question);
    const add = () => document.querySelector<HTMLElement>('[aria-label="Add"]')!;
    expect(add().getAttribute('aria-disabled')).toBe('true');
    await pressLabel('Cancel');
    expect(document.body.textContent).not.toContain(question);
    expect(add().getAttribute('aria-disabled')).not.toBe('true');
    expect(document.querySelector<HTMLInputElement>('input[placeholder="What has to be done?"]')!.value).toBe(outsideTitle);
    await pressLabel('Add');
    const row = [...document.querySelectorAll<HTMLElement>('[role="button"], [role="link"]')].find(node => node.textContent?.includes('Second loose'))!;
    await act(async () => { row.click(); });
    expect(ui.creates.at(-1)).toMatchObject({ fields: { about: outsideIssue }, useTask: { ownerAccountId: 'owner', taskId: 'second' } });
  } finally { await ui.dispose(); }
});

it('describes the visible work without claiming the shared phase is done or showing a total', async () => {
  const shared = { ownerAccountId: 'owner', access: 'view' } as const;
  const sharedJob = { ...job, ...shared };
  const part = task('part', 'Shared part', { ...shared, group: true, parentId: build.id });
  const ui = await openStory(sharedJob, [sharedJob, { ...build, ...shared }, part,
    { ...review, ...shared, parentId: part.id, state: 'completed', done: true }], 'recipient');
  try {
    expect(section('triage-job-top').textContent).toMatch(/you see the tasks that are shared with you/i);
    await measure('triage-job-picture');
    const phases = section('triage-job-sub-tasks');
    expect(phases.textContent).toContain(build.title);
    expect(phases.textContent).not.toMatch(/\bDone\b|\d+ of \d+|\bEmpty\b/);
    const picture = section('triage-job-picture');
    const phase = picture.querySelector(`[aria-label^="${build.title}"]`);
    expect(phase).not.toBeNull();
    expect(phase?.getAttribute('aria-label')).not.toMatch(/\bDone\b|\d+ of \d+|\bEmpty\b/);
  } finally { await ui.dispose(); }
});

it('keeps the phase and the card unchanged when the question is declined', async () => {
  const ui = await openStory(job, [job, build, review, empty]);
  try {
    ui.declineDelete();
    await deletePhase(build.title);
    expect(ui.sends).toEqual([]);
    expect(section('triage-job-sub-tasks').textContent).toContain(build.title);
    expect(document.querySelector('[data-testid="triage-job-notice"]')).toBeNull();
  } finally { await ui.dispose(); }
});

it('shows the child directly in the job and Undo restores the phase without sending', async () => {
  const ui = await openStory(job, [job, build, review, empty]);
  try {
    await deletePhase(build.title);
    expect(ui.sends).toEqual([]);
    expect(section('triage-job-sub-tasks').textContent).not.toContain(build.title);
    expect(section('triage-job-sub-tasks').textContent).toMatch(/No phase.*1 ready for review/s);
    expect(section('triage-job-notice').textContent).toContain('Its Task stands directly in the job.');
    await pressLabel('Undo');
    expect(section('triage-job-sub-tasks').textContent).toContain(build.title);
    expect(ui.sends).toEqual([]);
  } finally { await ui.dispose(); }
});

it.each(['Close', 'replacement', 'departure'])('sends the reviewed deletion exactly once on %s', async cause => {
  const ui = await openStory(job, [job, build, review, empty]);
  try {
    await deletePhase(build.title);
    expect(ui.sends).toEqual([]);
    if (cause === 'Close') await pressLabel('Close');
    if (cause === 'replacement') {
      await pressLabel(`More for ${empty.title}`);
      await pressMenuItem('Rename');
    }
    if (cause !== 'departure') expect(ui.sends).toEqual([{ v: 1, taskId: build.id, expected: ui.expected }]);
    await ui.leave();
    expect(ui.sends).toEqual([{ v: 1, taskId: build.id, expected: ui.expected }]);
  } finally { await ui.dispose(); }
});

it.each([1, 2])('names the Tasks that no longer wait for a held leaf and restores it on Undo (%i)', async count => {
  const leaf = task('leaf', 'Paint a sign', { parentId: job.id });
  const waiters = Array.from({ length: count }, (_, index) =>
    task(`waiter-${index}`, `Waiter ${index}`, { parentId: job.id, blockedBy: [leaf.id] }));
  const ui = await openStory(job, [job, leaf, ...waiters]);
  try {
    await pressLabel(`More for ${leaf.title}`);
    await pressMenuItem('Delete');
    expect(section('triage-job-notice').textContent).toContain(count === 1
      ? 'One Task doesn’t wait for it any more.' : '2 Tasks don’t wait for it any more.');
    expect(section('triage-job-sub-tasks').textContent).not.toContain(leaf.title);
    await pressLabel('Undo');
    expect(section('triage-job-sub-tasks').textContent).toContain(leaf.title);
    expect(ui.sends).toEqual([]);
  } finally { await ui.dispose(); }
});

it('keeps the deletion while its card is hovered, then sends it once when the notice expires', async () => {
  const ui = await openStory(job, [job, build, review, empty]);
  vi.useFakeTimers();
  try {
    await deletePhase(build.title);
    const card = section('triage-job-notice');
    await act(async () => { card.dispatchEvent(new MouseEvent('mouseover', { bubbles: true })); });
    await act(async () => { await vi.advanceTimersByTimeAsync(12_000); });
    expect(ui.sends).toEqual([]);
    await act(async () => { card.dispatchEvent(new MouseEvent('mouseout', { bubbles: true })); });
    await act(async () => { await vi.advanceTimersByTimeAsync(9_000); });
    expect(ui.sends).toHaveLength(1);
    expect(document.querySelector('[data-testid="triage-job-notice"]')).toBeNull();
  } finally { vi.useRealTimers(); await ui.dispose(); }
});

it('offers the job without the deleted phase as a place to move to, and waits for the deletion before it moves', async () => {
  const other = task('other-phase', 'Order the hangers', { parentId: job.id, group: true });
  const ui = await openStory(job, [job, build, review, empty, other]);
  try {
    await deletePhase(empty.title);
    await pressLabel(`More for ${build.title}`);
    expect(ui.sends).toEqual([]);
    await pressMenuItem(`Move after ${other.title}`);
    expect(ui.sends).toHaveLength(1);
    expect(ui.reorders).toHaveLength(1);
    expect(section('triage-job-notice').textContent).toContain(`“${build.title}” moved`);
    expect(section('triage-job-sub-tasks').textContent).not.toContain(empty.title);
  } finally { await ui.dispose(); }
});

it('moves a Task out of the deleted phase although the deletion rewrote it', async () => {
  const other = task('other-phase', 'Order the hangers', { parentId: job.id, group: true });
  const ui = await openStory(job, [job, build, { ...review, version: 3 }, other, ...EXTRA_WORK]);
  try {
    await deletePhase(build.title);
    await findTask(review.title);
    await pressLabel(`More for ${review.title}`);
    await pressMenuItem('Move to another phase');
    const to = [...section('triage-job-move').querySelectorAll<HTMLElement>('[role="button"], button')].find(node => node.textContent?.startsWith(other.title))!;
    await act(async () => { to.click(); });
    expect(ui.sends).toHaveLength(1);
    expect(section('triage-job-notice').textContent).toContain(`“${review.title}” is in ${other.title} now`);
  } finally { await ui.dispose(); }
});

it('doesn’t move a Task that was chosen outside a phase the Home then kept', async () => {
  const other = task('other-phase', 'Order the hangers', { parentId: job.id, group: true });
  const ui = await openStory(job, [job, build, { ...review, version: 3 }, empty, other, ...EXTRA_WORK]);
  try {
    ui.refuseDelete('task_graph_changed', build.id);
    const answer = ui.holdAnswer();
    await deletePhase(build.title);
    await findTask(review.title);
    await pressLabel(`More for ${review.title}`);
    await pressMenuItem('Move to another phase');
    const to = [...section('triage-job-move').querySelectorAll<HTMLElement>('[role="button"], button')].find(node => node.textContent?.startsWith(other.title))!;
    await act(async () => { to.click(); });
    await answer();
    expect(ui.sends).toHaveLength(1);
    expect(section('triage-job-notice').textContent).toContain(`“${review.title}” didn’t move`);
    expect(ui.notifications.join(' ')).toContain(`“${build.title}” is still there`);
    expect(ui.edits).toEqual([]);
  } finally { await ui.dispose(); }
});

it('reports a late move failure and keeps the newer phase deletion undo', async () => {
  const ui = await openStory(job, [job, build, { ...review, version: 3 }, empty, ...EXTRA_WORK]);
  try {
    const fail = ui.failNextLater();
    await findTask(review.title);
    await pressLabel(`More for ${review.title}`);
    await pressMenuItem('Move to another phase');
    const to = [...section('triage-job-move').querySelectorAll<HTMLElement>('[role="button"], button')].find(node => node.textContent?.startsWith(empty.title))!;
    await act(async () => { to.click(); });
    await findTask('');
    await deletePhase(empty.title);
    await fail();
    expect(ui.notifications).toEqual([expect.stringContaining(`“${review.title}” didn’t move`)]);
    expect(section('triage-job-notice').textContent).toContain(`“${empty.title}” is deleted`);
    await pressLabel('Undo');
    expect(ui.sends).toHaveLength(0);
  } finally { await ui.dispose(); }
});

it('takes no further change while a deletion still waits for the one before it', async () => {
  const other = task('other-phase', 'Order the hangers', { parentId: job.id, group: true });
  const ui = await openStory(job, [job, build, { ...review, version: 3 }, empty, other, ...EXTRA_WORK]);
  try {
    const answer = ui.holdAnswer();
    await deletePhase(empty.title);
    await deletePhase(other.title);
    await findTask(review.title);
    await pressLabel(`More for ${review.title}`);
    await pressMenuItem('Move to another phase');
    expect(section('triage-job-notice').textContent).toContain(`“${review.title}” didn’t move`);
    await findTask('');
    await deletePhase(other.title);
    expect(section('triage-job-notice').textContent).toContain(`“${other.title}” is still there`);
    await answer();
    expect(section('triage-job-notice').textContent).toContain(`“${other.title}” is deleted`);
    expect(ui.edits).toEqual([]);
  } finally { await ui.dispose(); }
});

it('still moves a Task out of its phase after the deletion question was declined', async () => {
  const other = task('other-phase', 'Order the hangers', { parentId: job.id, group: true });
  const ui = await openStory(build, [job, build, { ...review, version: 3 }, other]);
  try {
    ui.declineDelete();
    await pressLabel(`More for ${review.title}`);
    await pressMenuItem('Delete');
    await pressLabel(`More for ${review.title}`);
    await pressMenuItem('Move to another phase');
    const to = [...section('triage-job-move').querySelectorAll<HTMLElement>('[role="button"], button')].find(node => node.textContent?.startsWith(other.title))!;
    await act(async () => { to.click(); });
    expect(section('triage-job-notice').textContent).toContain(`“${review.title}” is in ${other.title} now`);
  } finally { await ui.dispose(); }
});

it('keeps the reason of a refused deletion when the change after it succeeds', async () => {
  const other = task('other-phase', 'Order the hangers', { parentId: job.id, group: true });
  const ui = await openStory(job, [job, build, review, empty, other]);
  try {
    ui.refuseDelete('task_content_unavailable');
    await deletePhase(empty.title);
    await pressLabel(`More for ${build.title}`);
    await pressMenuItem(`Move after ${other.title}`);
    expect(section('triage-job-notice').textContent).toContain(`“${build.title}” moved`);
    expect(ui.notifications).toEqual([`“${empty.title}” is still there\nOne of the Tasks involved can’t be read on this device.`]);
    expect(section('triage-job-sub-tasks').textContent).toContain(empty.title);
  } finally { await ui.dispose(); }
});

it('sends the deletion before the page writes something else about the job', async () => {
  const ui = await openStory(job, [job, build, review, empty]);
  try {
    await deletePhase(build.title);
    expect(ui.sends).toEqual([]);
    await act(async () => { await ui.settleDeletion.current(); });
    expect(ui.sends).toHaveLength(1);
    expect(document.querySelector('[data-testid="triage-job-notice"]')).toBeNull();
  } finally { await ui.dispose(); }
});

it.each([true, false])('carries a graph refusal without another send when leaving is %s', async leaving => {
  const ui = await openStory(job, [job, build, review, empty]);
  try {
    ui.refuseDelete();
    await deletePhase(build.title);
    if (leaving) {
      await ui.leave();
      expect(ui.notifications.join(' ')).toContain('is still there');
      expect(ui.notifications.join(' ')).toContain('Something about it changed in the meantime.');
    } else {
      await pressLabel('Close');
      expect(section('triage-job-sub-tasks').textContent).toContain(build.title);
      expect(section('triage-job-notice').textContent).toContain('is still there');
      expect(section('triage-job-notice').textContent).toContain('Something about it changed in the meantime.');
    }
    expect(ui.sends).toHaveLength(1);
  } finally { await ui.dispose(); }
});

it('carries the Home reachability reason after leaving with a held deletion', async () => {
  const ui = await openStory(job, [job, build, review, empty]);
  try {
    await deletePhase(build.title);
    ui.goOffline();
    await ui.leave();
    expect(ui.sends).toHaveLength(1);
    expect(ui.notifications).toEqual([`“${build.title}” is still there\nCan’t reach this Home`]);
  } finally { await ui.dispose(); }
});

/** Enough work that the job offers its search: a phase's card doesn't list its Tasks, so they are found. */
const EXTRA_WORK = Array.from({ length: 7 }, (_, index) => task(`extra-${index}`, `Extra work ${index}`, { parentId: build.id }));

async function findTask(title: string) {
  await typeIn(section('triage-job-sub-tasks').querySelector<HTMLInputElement>('input[placeholder="Find a Task"]')!, title);
}

async function deletePhase(title: string) {
  await pressLabel(`More for ${title}`);
  const item = menuItems().find(node => /Delete the phase/.test(node.textContent ?? ''))!;
  await act(async () => { item.click(); });
}

it('says that a phase is still there when its Home is out of reach, and offers the press again', async () => {
  const ui = await openStory(job, [job, build, review, empty]);
  const notice = () => document.querySelector<HTMLElement>('[data-testid="triage-job-notice"]');
  try {
    ui.goOffline();
    await deletePhase(build.title);
    expect(notice()?.textContent).toContain(`“${build.title}” is still there`);
    expect(notice()?.textContent).toContain('Can’t reach this Home');
    expect(notice()?.textContent).not.toContain('Details');
    expect(notice()?.closest('[role="alert"]')).not.toBeNull();
    ui.comeBack();
    await pressLabel('Try again');
    expect(notice()?.textContent).toContain(`“${build.title}” is deleted`);
    expect(section('triage-job-sub-tasks').textContent).not.toContain(build.title);
  } finally { await ui.dispose(); }
});

it('says that a phase didn’t move when its Home is out of reach, and moves it on the next press', async () => {
  const ui = await openStory(job, [job, build, review, empty]);
  try {
    ui.goOffline();
    await pressLabel(`More for ${empty.title}`);
    await pressMenuItem(`Move before ${build.title}`);
    expect(section('triage-job-notice').textContent).toContain(`“${empty.title}” didn’t move`);
    expect(section('triage-job-notice').textContent).toContain('Can’t reach this Home');
    ui.comeBack();
    await pressLabel('Try again');
    expect(section('triage-job-notice').textContent).toContain(`“${empty.title}” moved`);
  } finally { await ui.dispose(); }
});

it('lets go of an unreachable Home once its Tasks arrive again', async () => {
  const ui = await openStory(job, [job, build, review, empty]);
  try {
    ui.goOffline();
    await deletePhase(build.title);
    expect(section('triage-job-notice').textContent).toContain('Can’t reach this Home');
    await ui.recoverHome();
    expect(document.querySelector('[data-testid="triage-job-notice"]')).toBeNull();
    expect(section('triage-job-sub-tasks').textContent).toContain(build.title);
  } finally { await ui.dispose(); }
});

it('claims nothing about the order when the new phase itself waits', async () => {
  const ui = await openStory(build, [job, build, { ...review, version: 3 }, { ...empty, blockedBy: [build.id] }]);
  try {
    await pressLabel(`More for ${review.title}`);
    await pressMenuItem('Move to another phase');
    const to = [...section('triage-job-move').querySelectorAll<HTMLElement>('[role="button"], button')].find(node => node.textContent?.startsWith(empty.title))!;
    await act(async () => { to.click(); });
    expect(section('triage-job-notice').textContent).toContain(`“${review.title}” is in ${empty.title} now`);
    expect(section('triage-job-notice').textContent).not.toContain('What waits for what');
  } finally { await ui.dispose(); }
});

it.each(['a new name', 'a new Task'])('says that the Home is out of reach and keeps %s', async what => {
  const ui = await openStory(build, [job, build, review]);
  try {
    ui.goOffline();
    if (what === 'a new name') {
      await pressLabel(`More for ${review.title}`);
      const rename = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(node => /Rename/.test(node.textContent ?? ''))!;
      await act(async () => { rename.click(); });
    } else {
      await pressLabel('Add a Task');
    }
    const field = document.querySelector<HTMLInputElement>('input[aria-label="New name"], input[aria-label="What has to be done?"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, 'Try it twice');
      field.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await pressLabel(what === 'a new name' ? 'Rename' : 'Add');
    expect(section('triage-job-sub-tasks').textContent).toContain('Can’t reach this Home');
    expect(section('triage-job-sub-tasks').textContent).not.toMatch(/could not save|couldn’t be saved/i);
    expect(field.isConnected && field.value).toBe('Try it twice');
  } finally { await ui.dispose(); }
});

it('does not refuse an existing dependency on a Task that already started', async () => {
  const outline = task('outline', 'Outline', { parentId: job.id });
  const draft = task('draft', 'Draft', { parentId: job.id, blockedBy: [outline.id], state: 'started' });
  const ui = await openStory(job, [job, outline, draft]);
  const node = (item: Task) => document.querySelector<HTMLElement>(`[data-testid*="-node-"][aria-label^="${item.title},"]`)!;
  const key = (item: Task, value: string) => act(async () => {
    node(item).focus();
    node(item).dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: value }));
  });
  try {
    await pressLabel('Flow');
    await measure('collection-flow');
    await key(outline, 'c');
    await key(outline, 'ArrowRight');
    expect(document.activeElement).toBe(node(draft));
    expect(section('collection-flow').textContent).not.toMatch(/work on it has begun/i);
    await key(draft, 'Escape');
    await key(draft, 'c');
    await key(draft, 'ArrowLeft');
    expect(document.activeElement).toBe(node(outline));
    expect(section('collection-flow').textContent).toMatch(/wait for each other/i);
    await key(outline, 'Escape');
  } finally { await ui.dispose(); }
});

it('draws dependency edges and presents the writer’s reason even when the picture hints at another', async () => {
  const outline = task('outline', 'Outline', { parentId: job.id });
  const other = task('other', 'Other blocker', { parentId: job.id });
  const draft = task('draft', 'Draft', { parentId: job.id, blockedBy: [outline.id, other.id], version: 7 });
  const newBlocker = task('new', 'New blocker', { parentId: job.id });
  const serverBlocker = task('server', 'Server blocker', { parentId: job.id });
  const started = task('started', 'Started task', { parentId: job.id, state: 'started' });
  const ui = await openStory(job, [job, outline, other, draft, newBlocker, serverBlocker, started]);
  const node = (item: Task) => document.querySelector<HTMLElement>(`[data-testid*="-node-"][aria-label^="${item.title},"]`)!;
  const edge = (item: Task) => document.querySelector<SVGPathElement>(`path[aria-label^="Remove this line · ${item.title},"]`);
  const key = (target: Element, value: string) => act(async () => {
    if (target instanceof HTMLElement) target.focus();
    target.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: value }));
  });
  const connect = async (from: Task, to: Task) => { await key(node(from), 'c'); await key(node(to), 'Enter'); };
  const ref = (item: Task) => internalTaskRef(item.id, 'owner', 'owner');
  try {
    await pressLabel('Flow');
    await measure('collection-flow');
    expect(edge(outline)?.getAttribute('d')).toMatch(/^M.*C/);
    await connect(newBlocker, draft);
    expect(ui.edits).toHaveLength(1);
    expect(ui.edits[0]).toMatchObject({ entryRef: ref(draft), expectedVersion: 7, fields: { blockedBy: [ref(outline), ref(other), ref(newBlocker)] } });
    await key(edge(outline)!, 'Delete');
    expect(ui.edits).toHaveLength(2);
    expect(ui.edits[1]).toMatchObject({ entryRef: ref(draft), expectedVersion: 8, fields: { blockedBy: [ref(other), ref(newBlocker)] } });
    expect(edge(outline)).toBeNull();
    expect(edge(other)).not.toBeNull();
    ui.refuseEdits('task_dependency_cycle');
    await connect(draft, other);
    expect(ui.edits[2]).toMatchObject({ entryRef: ref(other), fields: { blockedBy: [ref(draft)] } });
    expect(section('triage-job-notice').textContent).toMatch(/wait for each other/i);
    ui.refuseEdits('task_version_conflict');
    await connect(serverBlocker, started);
    expect(ui.edits[3]).toMatchObject({ entryRef: ref(started), fields: { blockedBy: [ref(serverBlocker)] } });
    expect(section('triage-job-notice').textContent).toMatch(/changed while you were editing/i);
    ui.refuseEdits('task_blocker_added_after_start');
    await connect(serverBlocker, draft);
    expect(ui.edits[4]).toMatchObject({ entryRef: ref(draft), fields: { blockedBy: [ref(other), ref(newBlocker), ref(serverBlocker)] } });
    expect(section('triage-job-notice').textContent).toMatch(/work on it has begun/i);
  } finally { await ui.dispose(); }
});

function menuItems(): HTMLElement[] {
  return [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')];
}

async function pressMenuItem(label: string) {
  const item = menuItems().find(node => node.textContent?.trim() === label);
  if (item === undefined) throw new Error(`Missing menu entry ${label}`);
  await act(async () => { item.click(); });
}

async function typeIn(input: HTMLInputElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

it('replaces a row during Rename and saves a name only on submission', async () => {
  const ui = await openStory(job, [job, build, review, empty]);
  const rows = section('triage-job-sub-tasks');
  async function rename() {
    await pressLabel(`More for ${build.title}`);
    await pressMenuItem('Rename');
    const field = rows.querySelector<HTMLInputElement>('input[aria-label="New name"]')!;
    expect(field.value).toBe(build.title);
    expect(rows.textContent).not.toContain(build.title);
    expect(rows.textContent).toContain(empty.title);
    return field;
  }
  try {
    const field = await rename();
    await typeIn(field, 'Discard this name');
    await act(async () => { field.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'Escape' })); });
    expect(rows.textContent).toContain(build.title);
    await typeIn(await rename(), 'Discard this too');
    await pressLabel('Cancel');
    expect(rows.textContent).toContain(build.title);
    expect(ui.edits).toEqual([]);
    await typeIn(await rename(), 'Ship the build');
    const before = ui.listReads();
    await pressLabel('Rename');
    expect(ui.listReads()).toBeGreaterThan(before);
    expect(ui.edits).toEqual([expect.objectContaining({ entryRef: internalTaskRef(build.id, 'owner', 'owner'), fields: { title: 'Ship the build' } })]);
    expect(section('triage-job-sub-tasks').textContent).toContain('Ship the build');
  } finally { await ui.dispose(); }
});

it('marks the current phase and undoes a move after the Task version changes', async () => {
  const ui = await openStory(build, [job, build, { ...review, version: 3 }, empty]);
  const ref = (item: Task) => internalTaskRef(item.id, 'owner', 'owner');
  try {
    await pressLabel(`More for ${review.title}`);
    await pressMenuItem('Move to another phase');
    const window = section('triage-job-move');
    const choices = [...window.querySelectorAll<HTMLElement>('[role="button"], button')]
      .filter(node => [build.title, empty.title, 'No phase'].some(title => node.textContent?.startsWith(title)));
    expect(choices.map(node => node.textContent)).toEqual([build.title, empty.title, expect.stringMatching(/^No phase/)]);
    expect(choices[0].getAttribute('aria-label')).toBe(`${build.title}, it stands here now`);
    await act(async () => { choices[1].click(); });
    expect(ui.edits[0]).toMatchObject({ entryRef: ref(review), expectedVersion: 3, fields: { parent: ref(empty) } });
    const notice = section('triage-job-notice');
    expect(notice.textContent).toContain(`“${review.title}” is in ${empty.title} now`);
    expect(notice.textContent).toContain('What waits for what stays the same.');
    expect(notice.closest('[role="status"]')).not.toBeNull();
    expect(section('triage-job-sub-tasks').querySelector(`[aria-label^="${review.title},"]`)).toBeNull();
    await pressLabel('Undo');
    expect(ui.edits[1]).toMatchObject({ entryRef: ref(review), fields: { parent: ref(build) } });
    expect(ui.edits[1]?.expectedVersion).toBeUndefined();
    expect(section('triage-job-sub-tasks').textContent).toContain(review.title);
  } finally { await ui.dispose(); }
  const direct = { ...review, parentId: job.id };
  const withoutPhases = await openStory(job, [job, direct]);
  try {
    await pressLabel(`More for ${direct.title}`);
    expect(menuItems().map(item => item.textContent)).not.toContain('Move to another phase');
  } finally { await withoutPhases.dispose(); }
});

it('moves a phase only beside an unfinished neighbour and restores its place with Undo', async () => {
  const done = task('finished', 'Finished phase', { group: true, parentId: job.id, done: true, state: 'completed' });
  const ui = await openStory(job, [job, done, build, review, empty]);
  const phaseOrder = () => section('triage-job-sub-tasks').textContent ?? '';
  try {
    await pressLabel(`More for ${build.title}`);
    expect(menuItems().map(item => item.textContent)).not.toContain(`Move before ${done.title}`);
    await act(async () => {
      menuItems()[0].dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'Escape' }));
    });
    await pressLabel(`More for ${empty.title}`);
    expect(menuItems().map(item => item.textContent)).not.toContain('Add a Task');
    await pressMenuItem(`Move before ${build.title}`);
    expect(phaseOrder().indexOf(empty.title)).toBeLessThan(phaseOrder().indexOf(build.title));
    await pressLabel('Undo');
    expect(phaseOrder().indexOf(build.title)).toBeLessThan(phaseOrder().indexOf(empty.title));
    expect(ui.reorders).toEqual(['before', 'after'].map(placement => ({
      scope: { serverId: 'home', accountId: 'owner' }, sourceId: empty.id, position: { anchorId: build.id, placement },
    })));
  } finally { await ui.dispose(); }
});

it('keeps focus and the cursor when searching a job with phases switches the phase list to Tasks', async () => {
  const pieces = [review, ...Array.from({ length: 7 }, (_, index) => task(`piece-${index}`, `Extra work ${index}`, { parentId: build.id }))];
  const ui = await openStory(job, [job, build, empty, ...pieces]);
  const rows = section('triage-job-sub-tasks');
  const search = () => rows.querySelector<HTMLInputElement>('input[placeholder="Find a Task"]');
  try {
    expect(rows.textContent).toContain(empty.title);
    expect(rows.textContent).not.toContain(review.title);
    const field = search()!;
    await act(async () => { field.focus(); });
    await typeIn(field, 'Check');
    expect(search()).toBe(field);
    expect(document.activeElement).toBe(field);
    expect(field.selectionStart).toBe(5);
    expect(rows.textContent).toContain(review.title);
    expect(rows.textContent).not.toContain(pieces[1].title);
    await typeIn(field, 'No matching task title');
    expect(rows.textContent).toContain('No Task like this');
    await pressLabel('Show all');
    expect(field.value).toBe('');
    expect(rows.textContent).toContain(empty.title);
    await typeIn(field, 'Extra work');
    expect(rows.textContent).toContain(pieces[7].title);
  } finally { await ui.dispose(); }
  const short = await openStory(job, [job, ...pieces.slice(0, 3).map(piece => ({ ...piece, parentId: job.id }))]);
  try {
    expect(section('triage-job-sub-tasks').querySelector('input[placeholder="Find a Task"]')).toBeNull();
  } finally { await short.dispose(); }
});

it('dismisses and reopens the reuse sheet without abandoning a pending Workflow save', async () => {
  const phase: Task = { ...build, state: 'completed', done: true };
  const piece: Task = { ...review, state: 'completed', done: true };
  const ui = await openStory(phase, [job, phase, piece]);
  const answer = ui.holdWorkflowSave();
  const open = () => act(async () => { ui.getMenu().find(item => item.id === 'reuse')!.onPress(); });
  try {
    await open();
    await pressLabel('Keep it');
    await pressLabel('Not now');
    expect(document.querySelector('[data-testid="triage-phase-reuse"]')).toBeNull();
    await open();
    expect(section('triage-phase-reuse').querySelector('[aria-label="Done"]')).toBeNull();
    await pressLabel('Not now');
    await answer();
    await open();
    await pressLabel('Done');
    expect(ui.keptWorkflows).toHaveLength(1);
  } finally { await answer(); await ui.dispose(); }
});

it.each(['owner', 'reader'] as const)('offers phase reuse only with complete membership (viewer: %s)', async viewer => {
  const grant = viewer === 'reader' ? { access: 'view' as const, ownerAccountId: 'owner' } : {};
  const root = { ...job, ...grant };
  const phaseTask = { ...build, ...grant };
  const phasePiece = { ...review, ...grant };
  const nested = task('nested-phase', 'Checks', { group: true, parentId: build.id, state: 'completed', done: true });
  const blocker = task('nested-blocker', 'Write the checks', { parentId: nested.id, state: 'completed', done: true });
  const outside = task('outside-blocker', 'Publish the report', { parentId: job.id });
  const address = internalTaskRef(build.id, 'owner', viewer);
  for (const finished of [false, true]) {
    const phase: Task = finished ? { ...phaseTask, state: 'completed', done: true } : phaseTask;
    const piece: Task = finished ? { ...phasePiece, state: 'completed', done: true,
      blockedBy: [internalTaskRef(nested.id, 'owner', viewer), internalTaskRef(outside.id, 'owner', viewer)] } : phasePiece;
    const inventory = viewer === 'owner' ? [root, phase, piece, nested, blocker, outside] : [root, phase, piece];
    const ui = await openStory(phase, inventory, viewer, address);
    try {
      const reuse = ui.getMenu().find(item => item.id === 'reuse');
      if (!finished || viewer === 'reader') {
        expect(reuse).toBeUndefined();
        continue;
      }
      expect(reuse).toBeDefined();
      await act(async () => { reuse!.onPress(); });
      const window = section('triage-phase-reuse');
      expect(window.textContent).toContain(`${build.title}, for the next time`);
      expect(window.textContent).toContain('2 Tasks, not begun');
      expect(window.textContent).not.toContain('How it is tested');
      expect(ui.creates).toEqual([]);
      await pressLabel('Keep it');
      expect(ui.keptWorkflows).toHaveLength(1);
      const kept = z.object({
        definition: z.object({ blocks: z.array(z.object({
          input: z.object({ plan: z.object({ value: z.object({
            tasks: z.array(z.object({ id: z.string(), title: z.string(), blockedBy: z.optional(z.array(z.string())) })),
          }) }) }),
        })) }),
      }).parse(ui.keptWorkflows[0]);
      const tasks = kept.definition.blocks[0]!.input.plan.value.tasks;
      expect(tasks).toHaveLength(2);
      const prerequisite = tasks.find(task => task.title === blocker.title)!;
      expect(tasks.find(task => task.title === piece.title)?.blockedBy).toEqual([prerequisite.id]);
      expect(ui.workflowTabs).toEqual([]);
      expect(section('triage-phase-reuse')).toBeTruthy();
      await pressLabel('Done');
      await act(async () => { reuse!.onPress(); });
      expect(section('triage-phase-reuse').querySelector('[aria-label="Keep it"]')).toBeNull();
      await pressLabel('Done');
      expect(ui.keptWorkflows).toHaveLength(1);
    } finally { await ui.dispose(); }
  }
});

it('agrees on completed and canceled Tasks in a finished phase', async () => {
  const phase: Task = { ...build, state: 'completed', done: true };
  const finished = [1, 2, 3, 4].map(at => task('finish-' + at, 'Finished ' + at, {
    parentId: phase.id, state: 'completed', done: true, completedAt: at,
  }));
  const canceled = task('canceled', 'Skip the launch', { parentId: phase.id, state: 'canceled', done: true });
  const ui = await openStory(phase, [job, phase, ...finished, canceled]);
  try {
    expect(section('triage-job-top').textContent).toContain('4 done · 1 canceled');
    expect(document.body.textContent).not.toContain('5 of 5 done');
  } finally { await ui.dispose(); }
});

it('keeps phase reuse and the new Job in oldest finish order', async () => {
  const phase: Task = { ...build, state: 'completed', done: true };
  const finished = [3, 1, 4, 2].map(at => task(`finish-${at}`, `Finished ${at}`, {
    parentId: phase.id, state: 'completed', done: true, completedAt: at, ...(at === 1 ? { settledClaim: { attempt: { sessionId: 'stopped-session' } },
      blockedBy: ['outside-one', 'outside-two'] } : at === 2 ? { blockedBy: ['finish-1'] } : {}),
    howTested: `Check ${at}`,
  }));
  const expected = [1, 2, 3, 4].map(at => `Finished ${at}`);
  let keptInput: unknown;
  const done = await openStory(phase, [job, phase, ...finished,
    task('outside-one', 'Outside delivery'), task('outside-two', 'Outside review')]);
  let reuseCopy: string | null = null;
  try {
    await act(async () => { done.getMenu().find(item => item.id === 'reuse')!.onPress(); });
    expect(section('triage-phase-reuse').textContent).toContain('Check 1');
    reuseCopy = section('triage-phase-reuse').textContent;
    await pressLabel('Keep it');
    expect(done.keptWorkflows).toHaveLength(1);
    keptInput = done.keptWorkflows[0];
  } finally { await done.dispose(); }

  const kept = z.object({ definition: z.object({ blocks: z.array(z.object({
    input: z.object({ plan: z.object({ value: z.unknown() }) }),
  })) }) }).parse(keptInput);
  const input = InternalTaskWorkflowPlanCreateInputSchema.parse({ plan: kept.definition.blocks[0]!.input.plan.value });
  expect(input.plan.tasks.map(({ title }) => title)).toEqual(expected);

  const rows = new Map<string, { key: string; value: unknown; version: number }>();
  const port: AccountJsonKvCollectionPort = {
    read: async key => rows.get(key) ?? { value: null, version: -1 },
    list: async () => Array.from(rows.values()),
    mutate: async mutations => {
      const results = mutations.map(row => ({ ...row, version: row.version + 1 }));
      for (const row of results) rows.set(row.key, row);
      return { success: true, results };
    },
  };
  const actionContext = { port, scope: { serverId: 'home', accountId: 'owner' }, requireCurrent() {}, createId: () => 'unused' };
  const applied = InternalTaskPlanCreateAppliedSchema.parse(await executeInternalTaskAction({
    ...actionContext, actionId: 'tasks.internal.create', input,
    workflowPlanOrigin: { runId: 'reused-run', invocationRecordId: 'save-plan', workspaceRefId: 'target-project' },
  }));
  expect(applied.jobTaskId).toBeDefined();
  const list = InternalTaskListOutputSchema.parse(await executeInternalTaskAction({
    ...actionContext, actionId: 'tasks.internal.list', input: {},
  }));
  if (list.status !== 'ok') throw new Error(list.status);
  const created = new Map(list.todos.map(row => [row.id, row]));
  expect(list.undoneOrder.flatMap(id => {
    const row = created.get(id);
    return row !== undefined && row.parentId === applied.jobTaskId
      ? [{ title: row.title, state: row.state, startWorkspaceRefId: row.startWorkspaceRefId }] : [];
  })).toEqual(expected.map(title => ({ title, state: 'unstarted', startWorkspaceRefId: 'target-project' })));
  const root = created.get(applied.jobTaskId!)!;
  const copied = await openStory(root, list.todos);
  try {
    const tasks = section('triage-job-sub-tasks');
    expect(tasks.querySelector('[aria-label^="Finished 1,"]')?.getAttribute('aria-label')).toContain('Can start');
    expect(tasks.querySelector('[aria-label^="Finished 2,"]')?.getAttribute('aria-label')).toContain('Waiting');
    expect(tasks.textContent).toContain('After “Finished 1”');
    expect(reuseCopy).toContain("1 Task waited for something outside this phase. That wait isn't copied.");
  } finally { await copied.dispose(); }
});


it('uses the updated phase after the reader closes a sheet without Keeping it', async () => {
  const phase: Task = { ...build, state: 'completed', done: true };
  const piece: Task = { ...review, state: 'completed', done: true };
  const ui = await openStory(phase, [job, phase, piece]);
  try {
    await act(async () => { ui.getMenu().find(item => item.id === 'reuse')!.onPress(); });
    expect(section('triage-phase-reuse').textContent).toContain('1 Task, not begun');
    await pressLabel('Not now');
    expect(ui.keptWorkflows).toEqual([]);
    await ui.renameFromAnotherPage(piece.id, 'Use the new checklist');
    await act(async () => { ui.getMenu().find(item => item.id === 'reuse')!.onPress(); });
    await pressLabel('Keep it');
    expect(ui.keptWorkflows[0]).toMatchObject({
      definition: { blocks: [{ input: { plan: { value: { tasks: [{ title: 'Use the new checklist' }] } } } }] },
    });
  } finally { await ui.dispose(); }
});

it('offers the job’s real phase and Task actions on their own opened pages', async () => {
  const ui = await openStory(empty, [job, build, review, empty]);
  try {
    expect(ui.getMenu().map(item => item.label)).toEqual(['Rename', `Move before ${build.title}`]);
  } finally { await ui.dispose(); }
  const piece = await openStory(review, [job, build, review, empty]);
  try {
    const move = piece.getMenu().find(item => item.label === 'Move to another phase…');
    expect(move).toBeDefined();
    await act(async () => { move!.onPress(); });
    expect(section('triage-job-move').textContent).toContain(empty.title);
  } finally { await piece.dispose(); }
});

it('recovers the open job when its Home reconnects without a Task change', async () => {
  const ui = await openStory(job, [job, build, review, empty], 'owner', undefined, 'fails');
  try {
    // A plain list of what is inside would look like the whole job.
    expect(document.body.textContent).not.toContain('Task relations');
    expect(document.body.textContent).toContain('The tasks inside couldn’t be loaded');
    expect(document.querySelector('[data-testid="triage-job-picture"]')).toBeNull();
    expect(ui.listReads()).toBe(1);
    await ui.reconnectHome();
    expect(section('triage-job-sub-tasks').textContent).toContain(build.title);
    expect(document.body.textContent).not.toContain('couldn’t be loaded');
    expect(ui.listReads()).toBe(2);
  } finally { await ui.dispose(); }
});

it('leaves an empty Blocked by out of a whole job, and keeps what the job really waits for', async () => {
  const ui = await openStory(job, [job, build, review, empty]);
  try {
    expect(section('triage-job-top')).toBeDefined();
    expect(document.body.textContent).not.toContain('Task blockers');
  } finally { await ui.dispose(); }
  const other = task('other', 'Rent the shop');
  const waits = { ...job, blockedBy: [other.id] };
  const waiting = await openStory(waits, [waits, build, review, empty, other]);
  try { expect(document.body.textContent).toContain('Task blockers'); } finally { await waiting.dispose(); }
});

it('reads an opened phase again when its Home reconnects while the first read never got an answer', async () => {
  const ui = await openStory(build, [job, build, review, empty], 'owner', undefined, 'never answers');
  try {
    expect(document.body.textContent).not.toContain('Task relations');
    await ui.reconnectHome();
    expect(ui.listReads()).toBe(2);
    expect(section('triage-job-top')).toBeDefined();
    expect(section('job-path').textContent).toBe(job.title);
    expect(section('triage-job-sub-tasks').textContent).toContain(review.title);
  } finally { await ui.dispose(); }
});

it('reads a job again on Retry after its Tasks couldn’t be loaded', async () => {
  const ui = await openStory(job, [job, build, review, empty], 'owner', undefined, 'fails');
  try {
    await pressLabel('Retry');
    expect(section('triage-job-sub-tasks').textContent).toContain(build.title);
  } finally { await ui.dispose(); }
});

it('offers the containing phase choices when an opened Task has Sub-tasks of its own', async () => {
  const child = task('review-child', 'Read feedback', { parentId: review.id });
  const ui = await openStory(review, [job, build, review, empty, child]);
  try {
    expect(section('triage-job-sub-tasks').textContent).toContain(child.title);
    const move = ui.getMenu().find(item => item.label === 'Move to another phase…');
    expect(move).toBeDefined();
    await act(async () => { move!.onPress(); });
    const window = section('triage-job-move');
    expect(window.textContent).toContain(empty.title);
    expect(window.textContent).toContain('No phase');
  } finally { await ui.dispose(); }
});

it('says yes on a phase to the edition its card shows, and shows what came back', async () => {
  const returned = { ...review, version: 7, report: 'Both emails are written.', lastReturned: { by: { sessionId: 'worker' }, version: 6 } };
  const ui = await openStory(build, [job, build, returned]);
  try {
    expect(section('triage-task-review').textContent).toContain('Both emails are written.');
    await pressLabel('Accept');
    expect(ui.accepts).toEqual([{ taskId: review.id, expectedVersion: 7, claim: { kind: 'accept', returnVersion: 6 } }]);
  } finally { await ui.dispose(); }
});

it('asks nobody on a phase to accept what only its merge finishes', async () => {
  const attempt = { sessionId: 'worker' };
  const waits = { ...review, version: 7, lastReturned: { by: attempt, version: 6 }, handoff: {
    kind: 'mark_completed_on_merge' as const, taskId: review.id, attempt, returnVersion: 6, prRef: { url: 'https://example.test/pull/61' } } };
  const ui = await openStory(build, [job, build, waits]);
  try {
    expect(section('triage-task-review').textContent).toContain('It’s done once the pull request is merged.');
    expect(section('triage-task-review').textContent).not.toContain('Accept');
    await pressLabel('Look at it');
    expect(ui.opens).toEqual([TRIAGE_TASK_DETAIL_DESTINATION_V1]);
  } finally { await ui.dispose(); }
});

it('claims nothing done, and offers no Undo, for a yes whose pull request still waits for its merge', async () => {
  const attempt = { sessionId: 'worker' };
  const asks = { ...review, version: 7, lastReturned: { by: attempt, version: 6 }, handoff: { requireAccept: true as const,
    kind: 'mark_completed_on_merge' as const, taskId: review.id, attempt, returnVersion: 6, prRef: { url: 'https://example.test/pull/61' } } };
  const ui = await openStory(build, [job, build, asks]);
  try {
    await pressLabel('Accept');
    const said = section('triage-job-notice').textContent;
    expect(said).toContain(`You accepted “${review.title}”It’s done once the pull request is merged.`);
    expect(said).not.toContain('Undo');
  } finally { await ui.dispose(); }
});
