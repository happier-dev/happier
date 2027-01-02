import { describe, expect, it } from 'vitest';
import { createPluginTestkit, createPluginUiTestkit, createSurfaceContextFixture } from '@happier-dev/plugin-sdk/testing';
import { buildAgentTargetKeyV2, type AgentExecutionTargetV1 } from '@happier-dev/plugin-sdk/agents';
import { TRIAGE_DEFAULT_FIX_ACTION_ID_V1 } from '@happier-dev/plugin-sdk/protocol';
import { projectNativeJsonValueForTransport } from '@happier-dev/protocol/json/strictJsonValue';
import { PluginError, type PluginServices } from '@happier-dev/plugin-sdk';
import { MAX_TRIAGE_TEXT_UTF8_BYTES_V1, REVIEW_TRIAGE_SOURCE_V1, TriageConfiguredSourceInstanceV1Schema, TriageGetResultV1Schema, TriageScanResultV1Schema, TriageTaskWriteResultV1Schema, TriageReadConfiguredSourceInstancesResultV1Schema } from '@happier-dev/triage-protocol/v1';
import { PLUGIN_MANIFEST, TRIAGE_PLUGIN, TRIAGE_SOURCES_CONTRIBUTION_POINT_REF_V1 } from '../manifest.js';
import { TriageSourceDescriptorV1Schema } from '@happier-dev/triage-protocol/v1';
import { createTestkitCorpusCollections } from '../corpus/testkit/corpusCollections.test-support.js';
import { TriageListEntriesResultV1Schema } from '../actions/listEntriesProtocol.js';
import { executeInternalTaskAction, executeInternalTaskReorder, type AccountJsonKvCollectionPort } from '@happier-dev/protocol/todos/todoActionOperationsV1';
import { applyTodoSessionLinkV1, bindTodoClaimV1, TodoItemV1StoredSchema, TodoSessionLinkInputV1Schema, resolveTodoSessionLinkInputV1 } from '@happier-dev/protocol/todos/todoSessionLinkV1';
import { InternalTaskListInputSchema, InternalTaskListOutputSchema, InternalTaskReadInputSchema, InternalTaskReadOutputSchema } from '@happier-dev/protocol/actions/internalTaskActions';
import { INTERNAL_TASK_DESCRIPTOR_V1 } from './contribution.js';
import { readInternalTaskDetailDataV1 } from './detailData.js';
import { buildTriageTaskHandoverFactsV1, readTriageReturnedTaskReviewOnPress } from './handover.js';
import { TRIAGE_READ_ENTRY_DETAIL_ACTION_LOCAL_ID_V1, TriageReadEntryDetailInputV1Schema } from '../actions/entryDetailProtocol.js';
import { TRIAGE_RESOLVE_RESOURCE_ACTION_LOCAL_ID_V1 } from '../actions/resolveResourceProtocol.js';
import { createTriageReadEntryDetailActionHandler } from '../actions/readEntryDetail.js';
import { createContext, ENTRY_REF, INSTANCE_A, SOURCE, seedTwoConnections } from '../actions/readEntryDetail.test-support.js';
import { setAdmittedReview } from '../corpus/marks/setPinned.js';
import { testkitLocator } from '../corpus/testkit/observations.test-support.js';
import { fixture, graphFixture } from './taskGraph.test-support.js';
import { qualifySourceObservation } from '../corpus/fold/qualify.js';
import { runTriageScanPass } from '../projection/scanPass.js';
import { foldTriageListWindow, TRIAGE_LIST_DEFAULT_LENS_V1, TRIAGE_LIST_NO_FILTERS_V1, triageEntryRowKey } from '../projection/listWindow.js';
import { planTriageFilterFacetsV1 } from '../ui/filters/plan.js';
import { readTriageFilterConditionModelV1 } from '../ui/filters/rail.js';
import { projectTriageBulkSelectedEntriesV1 } from '../ui/list/bulkSelectionEntries.js';
import { projectTriageSourceWorkflowSubjectV1 } from '../ui/detail/sourceSurface.js';
import { TriageStartEntrySessionInputV1Schema } from '../actions/entrySessionProtocol.js';
import { createTriageBulkEntrySessionsController } from '../sessions/bulkEntrySessionsController.js';
import { testkitTriageActionId } from '../sessions/testkit/entrySessionTestkit.test-support.js';
import { TRIAGE_DEFAULT_ACTIONS_V1 } from '../settings/actions.js';
import { planTriageListItemsV1 } from '../ui/list/sections.js';
import { planTriageTaskViewInventoryV1 } from '../ui/list/viewInventory.js';
import { TriageSavedViewsCatalogValueV1Schema } from '../actions/savedViewsProtocol.js';
import { TriageCreateTaskActionResultV1Schema } from '../actions/tasksProtocol.js';
import { ReviewCommentV1Schema } from '@happier-dev/protocol/reviews/comments/v1';
import { internalTaskLocalRefV1 } from '@happier-dev/protocol/tasks/entryRefV1';
import { projectSessionAccessCapabilitiesV1 } from '@happier-dev/protocol/sessions/access/sessionEffectiveAccessV1';
import { TaskResourceMutateRequestV1Schema } from '@happier-dev/protocol/todos/taskResourceV1';

const scope = { serverId: 'home', accountId: 'account' };
// Rechecked against ../0.2 HEAD 2bf968563bf2015455c0cd54bcc74e91f67891b9:
// sync/domains/todos/todoOps.ts addTodo/updateTodoLinkedSessions and
// taskSessionLink.ts linkTaskToSession write this unqualified map; no corpus PR
// relationship writer exists in that predecessor. The host normalizes only state.
const predecessor = { id: 'old-task', title: 'Keep my existing task', done: false,
  createdAt: 17, updatedAt: 18, linkedSessions: { 'session-old': { title: 'Existing work', linkedAt: 19 } } };
const source = { pluginId: 'happier.triage', localId: 'internal' };
const instance = { v: 1, instance: { source, sourceInstanceId: '6a741117-c35d-47ee-9060-efb56c6ea275' },
  binding: { purpose: 'tasks', source: 'accountData' }, localInstanceKey: 'personal',
  configuration: { v: 1, token: 'happier-tasks-v1' } };
const localRef = { kindId: 'task', collisionScope: 'personal', entryId: predecessor.id };

async function withSource(run: (kit: Awaited<ReturnType<typeof createPluginTestkit>>, calls: { id: string; input: unknown }[]) => Promise<void>,
  list: unknown = { status: 'ok', scope, todos: [{ ...predecessor, state: 'unstarted' }], undoneOrder: [predecessor.id], completedOrder: [] },
  hostAction?: (id: string, input: unknown) => unknown) {
  const calls: { id: string; input: unknown }[] = [];
  // The plugin-to-host Action transport is a genuine process boundary. Host
  // Account-mode, CAS and predecessor preservation are exercised at its owner.
  const actions = { execute: async (id: string, input: unknown) => {
    calls.push({ id, input });
    if (hostAction) return hostAction(id, input);
    if (id === 'tasks.internal.list') {
      const current = InternalTaskListOutputSchema.parse(list);
      const { parent } = InternalTaskListInputSchema.parse(input);
      if (parent === undefined || current.status !== 'ok') return current;
      return { ...current, undoneOrder: [], completedOrder: [],
        todos: current.todos.filter(task => task.parentId === parent.taskId
          && (task.ownerAccountId ?? current.scope.accountId) === parent.ownerAccountId),
        ...(current.unavailableTasks === undefined ? {} : {
          unavailableTasks: current.unavailableTasks.filter(task => task.ownerAccountId === parent.ownerAccountId),
        }),
      };
    }
    if (id === 'tasks.internal.read') {
      const current = InternalTaskListOutputSchema.parse(list);
      if (current.status !== 'ok') return current;
      const address = InternalTaskReadInputSchema.parse(input);
      const todo = current.todos.find(task => task.id === address.taskId
        && (task.ownerAccountId ?? current.scope.accountId) === (address.ownerAccountId ?? current.scope.accountId));
      return todo === undefined ? { status: 'refused', reason: 'task_not_found' } : { status: 'applied', scope: current.scope, todo };
    }
    if (id === 'tasks.internal.edit') return { status: 'uncertain', reason: 'lost_response' };
    if (id === 'tasks.internal.session.link') return { status: 'linked' };
    throw new Error(`Unexpected host Action ${id}`);
  } } as unknown as PluginServices['actions'];
  const kit = await createPluginTestkit({ manifest: PLUGIN_MANIFEST, module: TRIAGE_PLUGIN, services: { actions } });
  try { await run(kit, calls); } finally { await kit.dispose(); }
}

describe('registered internal Happier task source', () => {
  it('starts three listed Tasks in their saved Project and asks only for the unplaced Task', async () => {
    const startWorkspaceRefId = 'fair';
    const todos = ['first', 'second', 'third', 'unplaced'].map(id => ({
      ...predecessor, id, title: id, done: false, state: 'unstarted',
      ...(id === 'unplaced' ? {} : { startWorkspaceRefId }),
    }));
    const { kit, execute } = await fixture(undefined, new Map(todos.map(todo => [
      `todo.${todo.id}`, { value: todo, version: 1 },
    ])));
    try {
      const configured = TriageConfiguredSourceInstanceV1Schema.parse(instance);
      const sourceInstanceId = configured.instance.sourceInstanceId;
      const pass = await runTriageScanPass({
        lanes: [{ sourceInstanceId, source, declaredKindIds: ['task'], configured,
          scan: async input => TriageScanResultV1Schema.parse(await kit.invokeAction('internal/tasks/scan-v1', input)) }],
        pageLimit: 10, observationBudget: 10, nowMs: () => 100,
      });
      const { rows } = foldTriageListWindow({
        ...pass, configuredSourcesStatus: 'complete', activeSourceInstanceIds: [sourceInstanceId],
        lens: TRIAGE_LIST_DEFAULT_LENS_V1, assembledAtMs: 100,
      });
      expect(rows).toHaveLength(4);
      const { entries } = projectTriageBulkSelectedEntriesV1({ rows, keys: rows.map(row => triageEntryRowKey(row.entryRef)) });
      const executionTarget = { serverId: scope.serverId, machineId: 'computer' };
      const agentTarget: AgentExecutionTargetV1 = { kind: 'agent', identity: { pluginId: 'happier.example.agent', localId: 'example' } };
      const asked: unknown[] = [];
      const calls: string[] = [];
      const started = new Map<string, unknown>();
      const targetKey = buildAgentTargetKeyV2(agentTarget);
      const ui = await createPluginUiTestkit({
        identity: { instanceId: 'listed-task-start', mountNonce: 'listed-task-start-mount' },
        authorPlugin: { id: 'happier.triage', version: '0.0.0' },
        surface: {},
        surfaceContext: createSurfaceContextFixture({
          accountScope: scope,
          targetedContributions: {
            target: { pluginId: 'happier.triage', occurrenceId: 'triage-generation',
              sourceCustody: { kind: 'development', registeredRootId: 'triage-root' } }, points: [],
          },
        }),
        adapter: { async mount() {
          return { async snapshot() { return { revision: 1, nodes: [] }; },
            async update() {}, async invoke() {}, async dispose() {} };
        } },
        handlers: {
          async executeAction({ action, input }) {
            const id = testkitTriageActionId(action);
            calls.push(id);
            switch (id) {
              case 'projects.list':
                return { truncated: false, items: [{ ...executionTarget, projectKey: { id: startWorkspaceRefId },
                  rootPath: '/projects/fair', reachable: true, worktrees: [] }] };
              case 'sessions.spawn.profiles.list':
                return { items: [{
                  id: 'my-profile', name: 'My profile', placement: { fixed: executionTarget, directory: '/projects/market' },
                }] };
              case 'agents.backends.list':
                return { defaultTargetKey: targetKey, items: [{ targetKey, enabled: true, agentTarget }] };
              case 'tasks.internal.list':
                return projectNativeJsonValueForTransport(await execute(id, input));
              case 'sessions/start-entry-v1': {
                const start = TriageStartEntrySessionInputV1Schema.parse(input);
                if (start.destination.kind !== 'new') throw new Error('Expected to start a new Session');
                started.set(start.entryRef.entryId, start.destination.materialization);
                return { v: 1, type: 'linked', sessionId: `session-${start.entryRef.entryId}`,
                  disposition: 'created', delivery: 'accepted', finalOpen: 'suppressed' };
              }
              default:
                throw new Error(`Unexpected host Action ${id}`);
            }
          },
          async selectActionInput({ request }) {
            if (!('hostAction' in request) || request.hostAction?.projection !== 'serverStartDraft') {
              throw new Error('Expected the New Session form');
            }
            asked.push(request.draft);
            return { kind: 'serverStartDraft', draft: {
              executionTarget, agentTarget, directory: { kind: 'path', path: '/projects/market' },
            } };
          },
        },
      });
      const fix = TRIAGE_DEFAULT_ACTIONS_V1.find(action => action.actionId === TRIAGE_DEFAULT_FIX_ACTION_ID_V1)!;
      const bulk = createTriageBulkEntrySessionsController(ui.context.hostApi);
      try {
        bulk.getSnapshot().run({ action: { ...fix, profileId: 'my-profile' }, destination: 'oneSessionPerEntry',
          entries: entries.map(entry => ({ ...entry,
            workflowSubject: projectTriageSourceWorkflowSubjectV1(INTERNAL_TASK_DESCRIPTOR_V1, entry.entryRef.kindId),
          })),
        });
        const result = await bulk.waitForSettled();
        expect(result.phase.kind, JSON.stringify({ phase: result.phase, calls, asked, entries: entries.map(entry => ({ version: entry.taskVersion, project: entry.startWorkspaceRefId })) })).toBe('settled');
        expect(asked).toMatchObject([{ subjectLabel: 'unplaced' }]);
        expect(Object.fromEntries(started)).toMatchObject({
          first: { directory: '/projects/fair' },
          second: { directory: '/projects/fair' },
          third: { directory: '/projects/fair' },
          unplaced: { directory: '/projects/market' },
        });
      } finally { bulk.dispose(); await ui.dispose(); }
    } finally { await kit.dispose(); }
  });
  it('preserves host read refusal Code and Request ID through each registered source read', async () => {
    const error = new PluginError({ code: 'task_storage_unavailable', retryable: true, details: { requestId: 'task-read-17' } });
    await withSource(async kit => {
      for (const [action, input] of [
        ['internal/tasks/scan-v1', { v: 1, instance, page: { kind: 'initial', limit: 20 } }],
        ['internal/tasks/get-v1', { v: 1, instance, localRef }],
        ['internal/tasks/read-session-links-v1', { v: 1, instance, localRef }],
      ] as const) await expect(kit.invokeAction(action, input)).rejects.toMatchObject({
        code: error.code, data: { details: { requestId: 'task-read-17' } },
      });
    }, undefined, () => { throw error; });
  });
  it.each([
    ['internal/tasks/get-v1', 'unresolved'],
    ['internal/tasks/read-session-links-v1', 'failed'],
  ] as const)('forwards the Task read failure through %s', async (action, kind) => {
    await withSource(async kit => {
      await expect(kit.invokeAction(action, { v: 1, instance, localRef })).resolves.toMatchObject({
        kind,
        failure: { class: 'transient', code: 'task_storage_unavailable' },
      });
    }, undefined, () => InternalTaskReadOutputSchema.parse({ status: 'failed', reason: 'task_storage_unavailable' }));
  });
  it('reports authoritative missing Task access as absent, preserving other refusals', async () => {
    for (const [reason, outcome] of [
      ['task_not_found', { kind: 'absent', localRef }],
      ['task_access_denied', { kind: 'unresolved', failure: { class: 'permission', code: 'task_access_denied' } }],
      ['server_unreachable', { kind: 'unresolved', failure: { class: 'transient', code: 'server_unreachable' } }],
    ] as const) {
      await withSource(async (kit, calls) => {
        const result = TriageGetResultV1Schema.parse(await kit.invokeAction('internal/tasks/get-v1', { v: 1, instance, localRef }));
        expect(result).toMatchObject(outcome);
        expect(calls.map(call => call.id)).toEqual(['tasks.internal.read']);
      }, undefined, () => ({ status: 'refused', reason }));
    }
  });
  it('keeps exact Task content readable when inverse child enrichment is unavailable', async () => {
    await withSource(async kit => {
      const result = TriageGetResultV1Schema.parse(await kit.invokeAction('internal/tasks/get-v1', { v: 1, instance, localRef }));
      expect(result).toMatchObject({ kind: 'present', snapshot: { title: predecessor.title } });
      if (result.kind === 'present') expect(result.snapshot.relations).not.toHaveProperty('children');
    }, undefined, id => {
      if (id === 'tasks.internal.read') return { status: 'applied', scope, todo: { ...predecessor, state: 'unstarted' } };
      throw new PluginError({ code: 'task_list_unavailable', details: { requestId: 'children-17' } });
    });
  });
  it.each([
    { state: 'ready_for_review', runLink: { sessionId: 'work-session', runId: 'work-run' } },
    { state: 'unstarted' },
  ] as const)('projects the canonical $state Task and its recorded Run into exact detail', async (detailData) => {
    await withSource(async (kit, calls) => {
      const result = TriageGetResultV1Schema.parse(await kit.invokeAction('internal/tasks/get-v1', { v: 1, instance, localRef }));
      expect(result).toMatchObject({ kind: 'present', localRef });
      expect(result.kind === 'present' && result.detailData).toEqual({ ...detailData, sessionLinks: { kind: 'complete',
        links: [{ localRef, sessionId: 'session-old', linkedAtMs: 19, displayPath: predecessor.title }] } });
      expect(calls).toEqual([
        { id: 'tasks.internal.read', input: { taskId: predecessor.id } },
        { id: 'tasks.internal.list', input: { parent: { ownerAccountId: scope.accountId, taskId: predecessor.id } } },
      ]);
    }, { status: 'ok', scope, todos: [{ ...predecessor, ...detailData }], undoneOrder: [predecessor.id], completedOrder: [] });
  });
  it.each([
    [{ kind: 'session', sessionId: 'work-session' }, { sessionId: 'work-session' }],
    [{ kind: 'bot', botId: 'work-bot' }, {}],
    [{ kind: 'person', accountId: 'friend-account' }, undefined],
  ] as const)('says when a Task is assigned to an Agent rather than a person (%j)', async (assignee, assignedAgent) => {
    await withSource(async kit => {
      const result = TriageGetResultV1Schema.parse(await kit.invokeAction('internal/tasks/get-v1', { v: 1, instance, localRef }));
      expect(result.kind === 'present' && readInternalTaskDetailDataV1(result.detailData)?.assignedAgent).toEqual(assignedAgent);
    }, { status: 'ok', scope, todos: [{ ...predecessor, state: 'started', assignee }], undoneOrder: [predecessor.id], completedOrder: [] });
  });
  const sortedTasks = [
    { ...predecessor, id: 'delta', state: 'started', createdAt: 20, updatedAt: 30, dueAt: 30 },
    { ...predecessor, id: 'bravo', state: 'backlog', createdAt: 30, updatedAt: 10, dueAt: 10 },
    { ...predecessor, id: 'alpha', state: 'completed', done: true, createdAt: 10, updatedAt: 20 },
    { ...predecessor, id: 'echo', state: 'unstarted', ownerAccountId: 'other', createdAt: 50, updatedAt: 50, dueAt: 20 },
    { ...predecessor, id: 'charlie', state: 'canceled', done: true, createdAt: 40, updatedAt: 40, dueAt: 20 },
  ];
  const sortedList = { status: 'ok', scope, todos: sortedTasks,
    undoneOrder: ['delta', 'bravo'], completedOrder: ['charlie', 'alpha'] };
  it.each([
    ['updated', 'asc', ['bravo', 'alpha', 'delta', 'charlie', 'echo']],
    ['updated', 'desc', ['echo', 'charlie', 'delta', 'alpha', 'bravo']],
    ['created', 'asc', ['alpha', 'delta', 'bravo', 'charlie', 'echo']],
    ['created', 'desc', ['echo', 'charlie', 'bravo', 'delta', 'alpha']],
    ['status', 'asc', ['bravo', 'charlie', 'alpha', 'delta', 'echo']],
    ['status', 'desc', ['echo', 'delta', 'alpha', 'charlie', 'bravo']],
    ['due', 'asc', ['bravo', 'charlie', 'echo', 'delta', 'alpha']],
    ['due', 'desc', ['delta', 'charlie', 'echo', 'bravo', 'alpha']],
  ] as const)('orders internal Tasks by %s %s before cutting each page', async (field, direction, expected) => {
    await withSource(async (kit, calls) => {
      const sort = { field, direction };
      const first = TriageScanResultV1Schema.parse(await kit.invokeAction('internal/tasks/scan-v1', {
        v: 1, instance, sort, page: { kind: 'initial', limit: 3 },
      }));
      if (first.kind !== 'page') throw new Error('Expected the first task page');
      const second = TriageScanResultV1Schema.parse(await kit.invokeAction('internal/tasks/scan-v1', {
        v: 1, instance, sort, page: { kind: 'continuation', continuation: first.continuation },
      }));
      if (second.kind !== 'complete') throw new Error('Expected the final task page');
      expect(first.observations.map(value => value.localRef.entryId)).toEqual(expected.slice(0, 3));
      expect(second.observations.map(value => value.localRef.entryId)).toEqual(expected.slice(3));
      // One host inventory read per source scan; field sorting adds no per-task reads.
      expect(calls).toEqual([{ id: 'tasks.internal.list', input: {} }, { id: 'tasks.internal.list', input: {} }]);
    }, sortedList);
  });
  it('counts and filters the job by its projected state after the first page', async () => {
    const { kit, rows, execute } = await fixture();
    try {
      const job = { ...predecessor, id: 'later-job', title: 'Later job', group: true, createdAt: 30 };
      const child = { ...predecessor, id: 'work', parentId: job.id, state: 'started', createdAt: 31 };
      rows.set('todo.later-job', { value: job, version: 1 });
      rows.set('todo.work', { value: child, version: 1 });
      rows.set('todo.other', { value: { ...predecessor, id: 'other', createdAt: 20, blockedBy: [job.id] }, version: 1 });
      const sort = { field: 'created', direction: 'asc' };
      const scan = (page: unknown) => kit.invokeAction('internal/tasks/scan-v1', { v: 1, instance, sort, page })
        .then(value => TriageScanResultV1Schema.parse(value));
      const first = await scan({ kind: 'initial', limit: 2 });
      if (first.kind !== 'page') throw new Error('Expected the first page');
      expect(first.observations.map(row => row.localRef.entryId)).not.toContain(job.id);
      const later = await scan({ kind: 'continuation', continuation: first.continuation });
      if (later.kind !== 'complete') throw new Error('Expected the last page');
      expect(later.observations.find(row => row.localRef.entryId === job.id)).toMatchObject({
        snapshot: { state: { stage: 'started', nativeLabel: 'In progress' }, relations: { children: { total: 1, completed: 0 } } },
      });
      const observations = [...first.observations, ...later.observations].map(observation => {
        const qualified = qualifySourceObservation({ source, declaredKindIds: ['task'],
          sourceInstanceId: instance.instance.sourceInstanceId, observedAtMs: 100, observation });
        if (qualified.status !== 'qualified') throw new Error('Expected a qualified Task');
        return qualified.observation;
      });
      const window = foldTriageListWindow({
        observations, lanes: [{ ...instance.instance, health: { kind: 'walkFinished' }, exhausted: true }],
        configuredSourcesStatus: 'complete', activeSourceInstanceIds: [instance.instance.sourceInstanceId],
        lens: TRIAGE_LIST_DEFAULT_LENS_V1, assembledAtMs: 100,
      });
      const items = planTriageListItemsV1({
        rows: window.rows, pins: [], workflowSubjectOf: () => null,
        tasks: { audience: 'everyone', isTask: () => true, hasSessions: () => false },
      });
      const inGroup = (group: 'started' | 'unstarted') => items.filter(item => item.statusGroup === group)
        .map(item => item.row.entryRef.entryId).sort();
      const inAction = async (state: 'started' | 'unstarted') => {
        const result = await execute('tasks.internal.list', { state });
        if (result.status !== 'ok') throw new Error('Expected filtered Tasks');
        return result.todos.map(todo => todo.id).sort();
      };
      expect(inGroup('started')).toEqual([job.id, child.id]);
      expect(inGroup('unstarted')).toHaveLength(2);
      expect(await inAction('started')).toEqual(inGroup('started'));
      expect(await inAction('unstarted')).toEqual(inGroup('unstarted'));
      expect(first.observations.find(row => row.localRef.entryId === 'other')).toMatchObject({
        snapshot: { taskReadiness: { ready: false, reason: 'blocker_not_terminal' } },
      });
      expect(await execute('tasks.internal.transition', { taskId: child.id, state: 'completed' }))
        .toMatchObject({ status: 'applied' });
      const done = await scan({ kind: 'initial', limit: 10 });
      expect(done.kind).toBe('complete');
      if (done.kind !== 'complete') throw new Error('Expected the complete list');
      expect(done.observations.find(row => row.localRef.entryId === job.id)).toMatchObject({
        snapshot: { state: { nativeLabel: 'Done' } },
      });
      expect(done.observations.find(row => row.localRef.entryId === 'other')).toMatchObject({
        snapshot: { taskReadiness: { ready: true } },
      });
      expect(await execute('tasks.internal.transition', { taskId: child.id, state: 'unstarted' }))
        .toMatchObject({ status: 'applied' });
      const reopened = await scan({ kind: 'initial', limit: 10 });
      if (reopened.kind !== 'complete') throw new Error('Expected the complete list');
      expect(reopened.observations.find(row => row.localRef.entryId === 'other')).toMatchObject({
        snapshot: { taskReadiness: { ready: false, reason: 'blocker_not_terminal' } },
      });
    } finally { await kit.dispose(); }
  });

  it('binds internal Task continuations to the exact requested sort', async () => {
    await withSource(async (kit) => {
      const first = TriageScanResultV1Schema.parse(await kit.invokeAction('internal/tasks/scan-v1', {
        v: 1, instance, sort: { field: 'created', direction: 'asc' }, page: { kind: 'initial', limit: 2 },
      }));
      if (first.kind !== 'page') throw new Error('Expected a task continuation');
      for (const sort of [undefined, { field: 'created', direction: 'desc' }, { field: 'updated', direction: 'asc' }]) {
        expect(await kit.invokeAction('internal/tasks/scan-v1', {
          v: 1, instance, ...(sort === undefined ? {} : { sort }),
          page: { kind: 'continuation', continuation: first.continuation },
        })).toEqual({ kind: 'failed', failure: { class: 'unsupportedContract', code: 'invalidTaskAddress' } });
      }
    }, sortedList);
  });
  it('preserves personal manual order followed by shared Tasks when no field sort is requested', async () => {
    await withSource(async (kit) => {
      const page = TriageScanResultV1Schema.parse(await kit.invokeAction('internal/tasks/scan-v1', {
        v: 1, instance, page: { kind: 'initial', limit: 10 },
      }));
      if (page.kind !== 'complete') throw new Error('Expected all Tasks');
      expect(page.observations.map(value => value.localRef.entryId)).toEqual(['delta', 'bravo', 'charlie', 'alpha', 'echo']);
    }, sortedList);
  });

  it('names the draft fields a reused Task kept in the source write result', async () => {
    await withSource(async kit => {
      const result = await kit.invokeAction('internal/tasks/create-v1', { v: 1, instance, kindId: 'task', fields: { title: 'Follow up' } });
      expect(TriageTaskWriteResultV1Schema.parse(result)).toMatchObject({
        kind: 'applied', observation: { localRef }, unappliedFields: ['howTested', 'assigneeIds', 'dueDate', 'labelIds'],
      });
    }, undefined, () => ({
      status: 'applied', scope, todo: { ...predecessor, state: 'unstarted' },
      unappliedFields: ['howTested', 'owner', 'dueAt', 'labels'],
    }));
  });

  it.each(['notStarted', 'denied', 'cancelled', 'responseLost'] as const)('preserves the internal host write outcome for create, edit and transition: %s', async outcome => {
    await withSource(async (kit, calls) => {
      const code = outcome === 'denied' || outcome === 'cancelled' ? outcome : 'unavailable';
      const expected = outcome === 'responseLost'
        ? { kind: 'uncertain', failure: { class: 'unknown', code } }
        : { kind: 'refused', reason: code, details: {}, retryable: false };
      expect(await kit.invokeAction('internal/tasks/create-v1', { v: 1, instance, kindId: 'task', fields: { title: 'Create' } })).toEqual(expected);
      expect(await kit.invokeAction('internal/tasks/edit-v1', { v: 1, instance, localRef, fields: { title: 'Edit' } })).toEqual(expected);
      expect(await kit.invokeAction('internal/tasks/transition-v1', { v: 1, instance, localRef, transitionId: 'started' })).toEqual(expected);
      expect(calls.map(call => call.id)).toEqual(['tasks.internal.create', 'tasks.internal.edit', 'tasks.internal.transition']);
    }, undefined, () => {
      const error = new PluginError({
        code: outcome === 'denied' || outcome === 'cancelled' ? outcome : 'unavailable',
        retryable: false,
        ...(outcome === 'responseLost' ? { effectAttempted: true } : {}),
      });
      // Host transport boundary: mirror registration/actionHandlerInvocation.ts's exception and serialized data.
      throw outcome === 'notStarted' ? Object.assign(error, { actionHandlerInvocation: 'notStarted',
        data: { ...error.data, actionHandlerInvocation: 'notStarted' } }) : error;
    });
  });
  it('assigns a Responsible person from the Action without reading or changing the Task grants', async () => {
    const recipient = 'peer';
    await withSource(async (kit, calls) => {
      const result = await kit.invokeAction('internal/tasks/edit-v1', { v: 1, instance, localRef,
        expectedVersion: 1, fields: { assigneeIds: [recipient] } });
      expect(result).toMatchObject({ kind: 'applied' });
      expect(calls.map(call => call.id)).toEqual(['tasks.internal.edit']);
    }, undefined, (id, input) => {
      expect(id).toBe('tasks.internal.edit');
      expect(input).toMatchObject({ taskId: localRef.entryId, expectedVersion: 1, fields: { owner: recipient } });
      return { status: 'applied', scope, todo: { ...predecessor, state: 'unstarted', owner: recipient, version: 2 } };
    });
  });
  it('finds tasks shared by different owners through the existing Scope condition without per-row reads', async () => {
    const todos = [
      { ...predecessor, id: 'mine', state: 'unstarted', ownerDisplayName: 'Mara' },
      { ...predecessor, id: 'mine-explicit', state: 'unstarted', ownerAccountId: scope.accountId, access: 'owner' },
      { ...predecessor, id: 'shared-view', state: 'unstarted', ownerAccountId: 'other', ownerDisplayName: 'Mara', access: 'view', sharedByName: true },
      { ...predecessor, id: 'shared-edit', state: 'unstarted', ownerAccountId: 'third', access: 'edit' },
    ];
    await withSource(async (kit, calls) => {
      const scan = TriageScanResultV1Schema.parse(await kit.invokeAction('internal/tasks/scan-v1', {
        v: 1, instance, page: { kind: 'initial', limit: 20 },
      }));
      if (scan.kind !== 'complete') throw new Error('Expected all tasks');
      // Only the Task somebody shared by name is the reader's own work; one a Team can read is not.
      expect(scan.observations.filter(item => item.viewer.involvement.includes('shared')).map(item => item.snapshot.title)).toHaveLength(1);
      const observations = scan.observations.map(observation => {
        const result = qualifySourceObservation({ source, declaredKindIds: ['task'],
          sourceInstanceId: instance.instance.sourceInstanceId, observedAtMs: 100, observation });
        if (result.status !== 'qualified') throw new Error('Expected qualified task');
        return result.observation;
      });
      const fold = (filters = TRIAGE_LIST_NO_FILTERS_V1) => foldTriageListWindow({
        observations, lanes: [{ ...instance.instance, health: { kind: 'walkFinished' }, exhausted: true }],
        configuredSourcesStatus: 'complete', activeSourceInstanceIds: [instance.instance.sourceInstanceId],
        lens: { ...TRIAGE_LIST_DEFAULT_LENS_V1, filters }, assembledAtMs: 100,
      });
      const window = fold();
      const facets = planTriageFilterFacetsV1({ configuredSources: [{ ...instance.instance, configurationRowId: instance.instance.sourceInstanceId, available: true }],
        facetCensus: window.facetCensus, filters: TRIAGE_LIST_NO_FILTERS_V1,
        inventory: planTriageTaskViewInventoryV1(() => INTERNAL_TASK_DESCRIPTOR_V1.kinds) });
      const scopes = facets.find(facet => facet.facet === 'scopes')!;
      expect(scopes.options.map(option => option.label)).toEqual(['Owned by you', 'Shared with you']);
      const shared = scopes.options.find(option => option.label === 'Shared with you')!;
      expect(readTriageFilterConditionModelV1(facets).availableFields.find(field => field.id === 'scopes')?.valueOptions)
        .toContainEqual({ value: shared.key, label: 'Shared with you' });
      if (shared.selection.facet !== 'scopes') throw new Error('Expected Scope selection');
      const filters = { ...TRIAGE_LIST_NO_FILTERS_V1, tasks: 'mine' as const, scopes: [shared.selection.value] };
      const inventory = planTriageTaskViewInventoryV1(() => INTERNAL_TASK_DESCRIPTOR_V1.kinds);
      const displayedTaskIds = (selection: typeof TRIAGE_LIST_NO_FILTERS_V1) => {
        const lens = { ...TRIAGE_LIST_DEFAULT_LENS_V1, filters: selection };
        return planTriageListItemsV1({
          rows: fold(selection).rows,
          pins: [],
          lens,
          workflowSubjectOf: () => null,
          tasks: { audience: 'mine', isTask: inventory.includesKind, hasSessions: () => false },
        }).map(item => item.row.entryRef.entryId).sort();
      };
      expect(displayedTaskIds({ ...filters, scopes: [] })).not.toContain('shared-edit');
      expect(displayedTaskIds(filters)).toEqual(['shared-edit', 'shared-view']);
      const filtered = fold(filters);
      expect(filtered.rows.map(row => row.entryRef.entryId).sort()).toEqual(['shared-edit', 'shared-view']);
      expect(filtered.facetCensus.scopes).toEqual(window.facetCensus.scopes);
      const mine = scopes.options.find(option => option.label === 'Owned by you')!;
      if (mine.selection.facet !== 'scopes') throw new Error('Expected Scope selection');
      expect(fold({ ...filters, scopes: [mine.selection.value] }).rows.map(row => row.entryRef.entryId).sort())
        .toEqual(['mine', 'mine-explicit']);
      // The existing strict persisted reader accepts this ordinary string-valued Scope lens.
      const saved = { v: 1, views: [{ viewId: 'shared-tasks', label: 'Shared tasks', query: '', filters,
        order: 'newest', smartPolicy: TRIAGE_LIST_DEFAULT_LENS_V1.smartPolicy }] };
      expect(TriageSavedViewsCatalogValueV1Schema.parse(saved)).toEqual(saved);
      expect(calls).toEqual([{ id: 'tasks.internal.list', input: {} }]);
    }, { status: 'ok', scope, todos, undoneOrder: ['mine', 'mine-explicit'], completedOrder: [] });
  });
  it('requests only owner-qualified children after one exact read at 1,000 Tasks', async () => {
    const parent = { ...predecessor, state: 'unstarted' };
    const children = [
      { ...parent, id: 'child-open', parentId: parent.id },
      { ...parent, id: 'child-done', parentId: parent.id, state: 'completed', done: true },
    ];
    const list = { status: 'ok', scope, todos: [parent, ...children,
      { ...children[0], id: 'foreign-child', ownerAccountId: 'other' },
      ...Array.from({ length: 996 }, (_, index) => ({ ...parent, id: `unrelated-${index}` }))],
      undoneOrder: [parent.id, children[0]!.id], completedOrder: [children[1]!.id] };
    await withSource(async (kit, calls) => {
      const scan = TriageScanResultV1Schema.parse(await kit.invokeAction('internal/tasks/scan-v1', {
        v: 1, instance, page: { kind: 'initial', limit: 20 },
      }));
      if (scan.kind !== 'page' || scan.observations[0]?.kind !== 'present') throw new Error('Expected the parent on the first page');
      const before = calls.length;
      const detail = TriageGetResultV1Schema.parse(await kit.invokeAction('internal/tasks/get-v1', { v: 1, instance, localRef }));
      expect(detail).toMatchObject({ kind: 'present', snapshot: { relations: { children: {
        total: 2, completed: 1, complete: true,
        entries: children.map(child => ({ source, ...localRef, entryId: child.id })),
      } } } });
      if (detail.kind !== 'present') throw new Error('Expected detail');
      expect(detail.snapshot.relations?.children).toEqual(scan.observations[0].snapshot.relations?.children);
      expect(calls.slice(before)).toEqual([
        { id: 'tasks.internal.read', input: { taskId: predecessor.id } },
        { id: 'tasks.internal.list', input: { parent: { ownerAccountId: scope.accountId, taskId: predecessor.id } } },
      ]);
    }, list);
  });
  it.each([true, false])('withholds the full progress count for a shared phase (key pending=%s)', async keyPending => {
    const sharedRef = internalTaskLocalRefV1(predecessor.id, 'other');
    const parent = { ...predecessor, state: 'unstarted', ownerAccountId: 'other', group: true };
    const child = { ...parent, id: 'child', parentId: parent.id, group: undefined };
    const children = { total: 1, entries: [{ source, ...sharedRef, entryId: child.id }] };
    await withSource(async kit => {
      const scan = TriageScanResultV1Schema.parse(await kit.invokeAction('internal/tasks/scan-v1', {
        v: 1, instance, page: { kind: 'initial', limit: 20 },
      }));
      if (scan.kind !== 'complete') throw new Error('Expected the end of the partially readable scan');
      const scannedParent = scan.observations.find(row => row.localRef.entryId === parent.id);
      const detail = TriageGetResultV1Schema.parse(await kit.invokeAction('internal/tasks/get-v1', { v: 1, instance, localRef: sharedRef }));
      if (scannedParent?.kind !== 'present' || detail.kind !== 'present') throw new Error('Expected the readable shared phase');
      expect(scannedParent.snapshot.relations?.children).toEqual(children);
      expect(detail.snapshot.relations?.children).toEqual(children);
    }, { status: 'ok', scope, todos: [parent, child], undoneOrder: [], completedOrder: [],
      ...(keyPending ? { unavailableTasks: [{ ownerAccountId: 'other', taskId: 'key-pending',
        error: 'task_content_unavailable', reason: 'recipient_key_pending' }] } : {}) });
  });

  it('keeps an unassigned personal task unclaimed on list and detail even when its creator is known', async () => {
    await withSource(async (kit, calls) => {
      const scan = TriageScanResultV1Schema.parse(await kit.invokeAction('internal/tasks/scan-v1', {
        v: 1, instance, page: { kind: 'initial', limit: 20 },
      }));
      expect(scan).toMatchObject({ observations: [{ snapshot: { assigneeLabel: null }, viewer: { involvement: ['author'] } }] });
      const detail = TriageGetResultV1Schema.parse(await kit.invokeAction('internal/tasks/get-v1', { v: 1, instance, localRef }));
      expect(detail).toMatchObject({ kind: 'present', snapshot: { assigneeLabel: null }, taskFields: { assigneeIds: [] } });
      expect(calls.map(call => call.id)).toEqual(['tasks.internal.list', 'tasks.internal.read', 'tasks.internal.list']);
    }, { status: 'ok', scope, todos: [{ ...predecessor, state: 'unstarted', createdBy: scope.accountId,
      ownerDisplayName: 'Mara' }], undoneOrder: [predecessor.id], completedOrder: [] });
  });
  it('preserves the owner-qualified core Task delete result and refusal on the Triage Action', async () => {
    const address = { taskId: 'shared-task', ownerAccountId: 'other', scope };
    await withSource(async kit => {
      expect(await kit.invokeAction('tasks/delete-v1', { v: 1, ...address }, { surface: 'agent' }))
        .toEqual({ status: 'refused', reason: 'task_access_denied' });
      for (const surface of ['cli', 'ui'] as const) {
        expect(await kit.invokeAction('tasks/delete-v1', { v: 1, taskId: predecessor.id }, { surface }))
          .toEqual({ status: 'deleted', scope, taskId: predecessor.id });
      }
    }, undefined, (id, input) => {
      expect(id).toBe('tasks.internal.delete');
      if ((input as { taskId: string }).taskId === address.taskId) {
        expect(input).toEqual(address);
        return { status: 'refused', reason: 'task_access_denied' };
      }
      expect(input).toEqual({ taskId: predecessor.id });
      return { status: 'deleted', scope, taskId: predecessor.id };
    });
  });
  it('sends the caller’s Take binding and revision to the Task owner and keeps its claim refusal', async () => {
    const claim = { kind: 'take', attemptBinding: { sessionId: 'work-session', runId: 'work-run' } };
    await withSource(async kit => {
      expect(await kit.invokeAction('internal/tasks/transition-v1', { v: 1, instance, localRef,
        transitionId: 'started', expectedVersion: 2, claim }))
        .toMatchObject({ kind: 'refused', reason: 'task_not_ready' });
    }, undefined, (id, input) => {
      expect(id).toBe('tasks.internal.transition');
      expect(input).toEqual({ taskId: predecessor.id, state: 'started', expectedVersion: 2, claim });
      throw new PluginError({ code: 'task_not_ready', retryable: false });
    });
  });
  it('creates an unstarted Task from the App when no state is chosen', async () => {
    const { kit, rows } = await fixture();
    await expect(kit.invokeAction('internal/tasks/create-v1', { v: 1, instance, kindId: 'task',
      fields: { title: 'New Task from the App' } })).resolves.toMatchObject({ kind: 'applied' });
    expect(rows.get('todo.new')?.value).toMatchObject({ title: 'New Task from the App', state: 'unstarted' });
  });
  it('answers a taken Task in its published result when the call names its own take', async () => {
    const { kit, rows } = await fixture();
    const result = await kit.invokeAction('internal/tasks/transition-v1', { v: 1, instance,
      localRef: { kindId: 'task', collisionScope: 'personal', entryId: 'old' }, transitionId: 'started', expectedVersion: 1,
      claim: { kind: 'take', attemptBinding: { sessionId: 'work-session' }, takeKey: 'press-1' } });
    expect(rows.get('todo.old')?.value).toMatchObject({ attemptBinding: { sessionId: 'work-session' } });
    expect(TriageTaskWriteResultV1Schema.parse(result)).toMatchObject({ kind: 'applied' });
  });
  it('opens an exact owner-qualified task plus its relations, keeping denied and missing reads unresolved', async () => {
    const sharedRef = { ...localRef, collisionScope: 'account:other' };
    const shared = { ...predecessor, state: 'unstarted', ownerAccountId: 'other', access: 'view', title: 'Exact shared task' };
    await withSource(async (kit, calls) => {
      const read = TriageGetResultV1Schema.parse(await kit.invokeAction('internal/tasks/get-v1', { v: 1, instance, localRef: sharedRef }));
      expect(read).toMatchObject({ kind: 'present', localRef: sharedRef, snapshot: { title: 'Exact shared task',
        taskCapabilities: { editFields: [], transitions: [] } } });
      if (read.kind !== 'present') throw new Error('Expected readable task despite relation failure');
      expect(read.snapshot.relations).not.toHaveProperty('children');
      expect(calls).toEqual([{ id: 'tasks.internal.read', input: { taskId: predecessor.id, ownerAccountId: 'other' } },
        { id: 'tasks.internal.list', input: { parent: { ownerAccountId: 'other', taskId: predecessor.id } } }]);
      expect(await kit.invokeAction('internal/tasks/read-session-links-v1', { v: 1, instance, localRef: sharedRef }))
        .toEqual({ kind: 'complete', links: [] });
      expect(calls.slice(2)).toEqual([{ id: 'tasks.internal.read', input: { taskId: predecessor.id, ownerAccountId: 'other' } }]);
    }, undefined, id => id === 'tasks.internal.list' ? { status: 'failed', reason: 'task_storage_unavailable' }
      : { status: 'applied', scope, todo: shared });
    for (const reason of ['not_found', 'permission_denied']) await withSource(async (kit, calls) => {
      expect(await kit.invokeAction('internal/tasks/get-v1', { v: 1, instance, localRef: sharedRef }))
        .toMatchObject({ kind: 'unresolved', localRef: sharedRef });
      expect(calls).toEqual([
        { id: 'tasks.internal.read', input: { taskId: predecessor.id, ownerAccountId: 'other' } },
        { id: 'tasks.internal.list', input: { parent: { ownerAccountId: 'other', taskId: predecessor.id } } },
      ]);
    }, undefined, () => ({ status: 'refused', reason }));
  });
  it('keeps duplicate task ids distinct through scan pages, relations and requester Session links', async () => {
    const shared = { ...predecessor, state: 'unstarted', ownerAccountId: 'other', access: 'edit', title: 'Shared task',
      blockedBy: [{ source, ...localRef, entryId: 'same-owner-blocker' },
        { source, ...localRef, collisionScope: 'account:third', entryId: 'cross-owner-blocker' }],
      linkedSessions: { private: { title: 'Owner work', linkedAt: 1 }, own: { title: 'My work', linkedAt: 2,
        session: { ...scope, sessionId: 'my-session' } } } };
    const list = { status: 'ok', scope, todos: [{ ...predecessor, state: 'unstarted' }, shared,
      { ...shared, id: 'child', createdAt: 18, parentId: predecessor.id, linkedSessions: {} }], undoneOrder: [predecessor.id], completedOrder: [] };
    await withSource(async kit => {
      const first = TriageScanResultV1Schema.parse(await kit.invokeAction('internal/tasks/scan-v1', { v: 1, instance, page: { kind: 'initial', limit: 1 } }));
      expect(first).toMatchObject({ kind: 'page', observations: [{ localRef, snapshot: { title: predecessor.title,
        relations: { children: { total: 0 } } } }] });
      if (first.kind !== 'page') throw new Error('Expected shared tasks on the next page');
      const next = TriageScanResultV1Schema.parse(await kit.invokeAction('internal/tasks/scan-v1', { v: 1, instance,
        page: { kind: 'continuation', continuation: first.continuation } }));
      expect(next).toMatchObject({ kind: 'page', observations: [{ localRef: { ...localRef, collisionScope: 'account:other' },
        snapshot: { title: 'Shared task', relations: {
          blockedBy: [{ source, ...localRef, collisionScope: 'account:other', entryId: 'same-owner-blocker' },
            { source, ...localRef, collisionScope: 'account:third', entryId: 'cross-owner-blocker' }],
          children: { total: 1, entries: [{ entryId: 'child', collisionScope: 'account:other' }] } } },
        viewer: { involvement: [] } }] });
      expect(await kit.invokeAction('internal/tasks/get-v1', { v: 1, instance,
        localRef: { ...localRef, collisionScope: 'account:other' } })).toMatchObject({ kind: 'present', snapshot: { relations: {
          children: { total: 1, entries: [{ source, ...localRef, collisionScope: 'account:other', entryId: 'child' }] },
        } }, taskFields: { assigneeIds: [] } });
      const links = await kit.invokeAction('internal/tasks/read-session-links-v1', { v: 1, instance,
        localRef: { ...localRef, collisionScope: 'account:other' } });
      expect(links).toEqual({ kind: 'complete', links: [{ localRef: { ...localRef, collisionScope: 'account:other' },
        sessionId: 'my-session', linkedAtMs: 2, displayPath: 'Shared task' }] });
    }, list);
  });
  it('keeps the guest’s own Session on the shared Task page after handover', async () => {
    const ownerAccountId = 'other';
    const address = { taskId: predecessor.id, ownerAccountId };
    const sharedRef = internalTaskLocalRefV1(predecessor.id, ownerAccountId);
    const guestAttempt = { sessionId: 'guest-work' };
    const ownerAttempt = { sessionId: 'owner-work' };
    let row = { ...address, version: 1, access: 'edit', encryptionMode: 'plain', encryptedDataKey: null,
      content: { t: 'plain', v: predecessor } };
    const run = (accountId: string, actionId: string, input: unknown) =>
      executeInternalTaskAction({
        scope: { ...scope, accountId }, actionId: actionId as Parameters<typeof executeInternalTaskAction>[0]['actionId'],
        input, requireCurrent() {}, createId: () => 'unused',
        port: {
          read: async () => ({ value: null, version: 0 }),
          list: async () => [],
          mutate: async () => { throw new Error('Shared Task writes use the resource'); },
        },
        resources: {
          accountId, requireCurrent() {},
          async request({ method, path, body }) {
            if (path.startsWith('/v2/sessions/')) {
              if (path !== '/v2/sessions/guest-work?accessProjectionVersion=1') return { status: 404, body: {} };
              const level = accountId === scope.accountId ? 'owner' : 'view';
              return { status: 200, body: { session: { id: guestAttempt.sessionId, effectiveAccess: {
                v: 1, level, sources: level === 'owner' ? [{ kind: 'owner' }] : [{ kind: 'direct', shareId: 'share' }],
                capabilities: projectSessionAccessCapabilitiesV1({ owner: level === 'owner', grants: [{ accessLevel: 'view', canApprovePermissions: false }] }),
              } } } };
            }
            if (method === 'PUT') {
              const write = TaskResourceMutateRequestV1Schema.parse(body);
              if (write.expectedVersion !== row.version) return { status: 409, body: { error: 'task_version_conflict' } };
              if (write.content.t !== 'plain') throw new Error('Expected plaintext Task');
              row = { ...row, version: row.version + 1,
                content: { t: 'plain', v: write.content.v as typeof predecessor } };
            }
            return { status: 200, body: path.includes('?selection=') ? { tasks: [row], selectionApplied: true } : row };
          },
          crypto: { randomBytes: () => new Uint8Array(32), openKey: async () => null, open: async () => null,
            openAccount: async () => ({ value: null }), seal: async () => '', sealAccount: async () => '' },
        },
      });
    const transition = (accountId: string, expectedVersion: number, claim: unknown) =>
      run(accountId, 'tasks.internal.transition', { ...address, expectedVersion, state: 'started', claim });
    expect(await transition(scope.accountId, 1, { kind: 'take', attemptBinding: guestAttempt }))
      .toMatchObject({ status: 'applied', todo: { attemptBinding: guestAttempt, version: 2 } });
    expect(await transition(ownerAccountId, 2, { kind: 'take', attemptBinding: ownerAttempt, replaceAttempt: guestAttempt }))
      .toMatchObject({ status: 'applied', todo: { attemptBinding: ownerAttempt, version: 3 } });

    const reopen = async (viewer: string, ref = sharedRef) => {
      let result: ReturnType<typeof TriageGetResultV1Schema.parse> | undefined;
      await withSource(async kit => {
        result = TriageGetResultV1Schema.parse(await kit.invokeAction('internal/tasks/get-v1', { v: 1, instance, localRef: ref }));
      }, undefined, (id, input) => run(viewer, id, input));
      if (result?.kind !== 'present') throw new Error('Expected the handed-over Task to reopen');
      return readInternalTaskDetailDataV1(result.detailData);
    };
    const reopened = await reopen(scope.accountId);
    expect(reopened).toMatchObject({ assignedAgent: { sessionId: ownerAttempt.sessionId }, sessionLinks: {
      kind: 'complete', links: expect.arrayContaining([expect.objectContaining({ sessionId: guestAttempt.sessionId })]),
    } });
    expect(reopened?.sessionLinks).not.toMatchObject({
      links: expect.arrayContaining([expect.objectContaining({ sessionId: 'session-old' })]),
    });
    for (const [viewer, ref] of [[ownerAccountId, localRef], ['another-editor', sharedRef]] as const) {
      expect((await reopen(viewer, ref))?.sessionLinks).not.toMatchObject({
        links: expect.arrayContaining([expect.objectContaining({ sessionId: guestAttempt.sessionId })]),
      });
    }

  });
  it('preserves same-Home qualified shared Session links for the recipient on detail and inverse reads', async () => {
    const sharedRef = { ...localRef, collisionScope: 'account:other' };
    const shared = { ...predecessor, state: 'unstarted', ownerAccountId: 'other', access: 'view', linkedSessions: {
      legacy: { title: 'Unqualified owner work', linkedAt: 1 },
      qualified: { title: 'Shared work', linkedAt: 2,
        session: { serverId: scope.serverId, accountId: 'other', sessionId: 'shared-session' } },
      elsewhere: { title: 'Different Home', linkedAt: 3,
        session: { serverId: 'other-home', accountId: 'other', sessionId: 'shared-session' } },
    } };
    await withSource(async (kit, calls) => {
      const expected = { kind: 'complete', links: [{ localRef: sharedRef,
        sessionId: 'shared-session', linkedAtMs: 2, displayPath: predecessor.title }] };
      expect(await kit.invokeAction('internal/tasks/read-session-links-v1', { v: 1, instance, localRef: sharedRef }))
        .toEqual(expected);
      expect(await kit.invokeAction('internal/tasks/read-session-links-v1', { v: 1, instance, sessionIds: ['shared-session'] }))
        .toEqual({ kind: 'sessionSet', slices: [{ sessionId: 'shared-session', result: expected }] });
      expect(calls).toEqual([
        { id: 'tasks.internal.read', input: { taskId: predecessor.id, ownerAccountId: 'other' } },
        { id: 'tasks.internal.list', input: {} },
      ]);
    }, { status: 'ok', scope, todos: [shared], undoneOrder: [], completedOrder: [] });
  });
  it('includes active Take bindings in the selected Session set without duplicating manual links', async () => {
    const attemptBinding = { sessionId: 'work-session', runId: 'work-run' };
    const claimed = { id: 'claimed', title: 'Claimed work', done: false, state: 'started', createdAt: 1, updatedAt: 20,
      attemptBinding, claimedAt: 20, runLink: attemptBinding, assignee: { kind: 'session', sessionId: attemptBinding.sessionId } };
    const manual = { ...claimed, id: 'linked', linkedSessions: { [attemptBinding.sessionId]: { title: 'Work', linkedAt: 10 } } };
    const released = { id: 'released', title: 'Released work', done: false, state: 'unstarted', createdAt: 1, updatedAt: 21,
      runLink: attemptBinding };
    await withSource(async (kit, calls) => {
      expect(await kit.invokeAction('internal/tasks/read-session-links-v1', { v: 1, instance,
        sessionIds: ['unrelated-session', attemptBinding.sessionId] })).toEqual({ kind: 'sessionSet', slices: [
        { sessionId: 'unrelated-session', result: { kind: 'complete', links: [] } },
        { sessionId: attemptBinding.sessionId, result: { kind: 'complete', links: [
          { localRef: { ...localRef, entryId: claimed.id }, sessionId: attemptBinding.sessionId, linkedAtMs: 20, displayPath: claimed.title },
          { localRef: { ...localRef, entryId: manual.id }, sessionId: attemptBinding.sessionId, linkedAtMs: 10, displayPath: manual.title },
        ] } },
      ] });
      expect(calls).toEqual([{ id: 'tasks.internal.list', input: {} }]);
    }, { status: 'ok', scope, todos: [claimed, manual, released], undoneOrder: ['claimed', 'linked', 'released'], completedOrder: [] });
  });
  it('reports a partial scan when an admitted task is waiting for recipient keys', async () => {
    await withSource(async kit => {
      let sourceReads = 0;
      const pass = await runTriageScanPass({
        lanes: [{ sourceInstanceId: instance.instance.sourceInstanceId, source, declaredKindIds: ['task'],
          configured: TriageConfiguredSourceInstanceV1Schema.parse(instance), scan: async input => {
            sourceReads += 1;
            return TriageScanResultV1Schema.parse(await kit.invokeAction('internal/tasks/scan-v1', input));
          } }],
        pageLimit: 1, observationBudget: 1, nowMs: () => 100,
      });
      expect(pass.observations.map(item => item.entryRef.entryId)).toEqual([predecessor.id]);
      expect(pass.lanes).toMatchObject([{ health: { kind: 'partial', reason: 'taskContentUnavailable' } }]);
      expect(sourceReads).toBe(1);
      expect(await kit.invokeAction('internal/tasks/read-session-links-v1', { v: 1, instance, sessionIds: ['session-old'] }))
        .toEqual({ kind: 'sessionSet', slices: [{ sessionId: 'session-old', result: {
          kind: 'partial', links: [{ localRef, sessionId: 'session-old', linkedAtMs: 19, displayPath: predecessor.title }],
          unavailableRefs: [{ ...localRef, collisionScope: 'account:other' }],
        } }] });
      expect(await kit.invokeAction('internal/tasks/read-session-links-v1', { v: 1, instance,
        localRef: { ...localRef, collisionScope: 'account:other' } })).toMatchObject({ kind: 'failed' });
    }, { status: 'ok', scope, todos: [{ ...predecessor, state: 'unstarted' }], undoneOrder: [predecessor.id], completedOrder: [],
      unavailableTasks: [{ ownerAccountId: 'other', taskId: predecessor.id, error: 'task_content_unavailable', reason: 'recipient_key_pending' }] });
    await withSource(async kit => {
      const scan = TriageScanResultV1Schema.parse(await kit.invokeAction('internal/tasks/scan-v1', { v: 1, instance, page: { kind: 'initial', limit: 10 } }));
      if (scan.kind !== 'complete' || scan.observations[0]?.kind !== 'present') throw new Error('Expected the readable shared parent');
      expect(scan.observations[0].snapshot.relations).not.toHaveProperty('children');
      const detail = TriageGetResultV1Schema.parse(await kit.invokeAction('internal/tasks/get-v1', { v: 1, instance,
        localRef: { ...localRef, collisionScope: 'account:other' } }));
      if (detail.kind !== 'present') throw new Error('Expected readable parent despite unavailable child');
      expect(detail.snapshot.relations).not.toHaveProperty('children');
      expect(await kit.invokeAction('internal/tasks/read-session-links-v1', { v: 1, instance,
        localRef: { ...localRef, collisionScope: 'account:other' } })).toEqual({ kind: 'complete', links: [] });
    }, { status: 'ok', scope, todos: [{ ...predecessor, state: 'unstarted', ownerAccountId: 'other' }], undoneOrder: [], completedOrder: [],
      unavailableTasks: [{ ownerAccountId: 'other', taskId: 'unreadable-child', error: 'task_content_unavailable', reason: 'recipient_key_pending' }] });
    await withSource(async kit => {
      expect(await kit.invokeAction('internal/tasks/read-session-links-v1', { v: 1, instance, sessionIds: ['session-old'] }))
        .toEqual({ kind: 'sessionSet', slices: [{ sessionId: 'session-old',
          result: { kind: 'partial', links: [], unavailableRefs: [localRef] } }] });
    }, { status: 'ok', scope, todos: [], undoneOrder: [], completedOrder: [],
      unavailableTasks: [{ ownerAccountId: scope.accountId, taskId: predecessor.id, error: 'task_content_unavailable', reason: 'recipient_key_pending' }] });
  });

  it('routes shared edits and links to their owner, rejects foreign parents and retains cross-owner blockers', async () => {
    const sharedRef = { ...localRef, collisionScope: 'account:other' };
    await withSource(async (kit, calls) => {
      const address = { v: 1, instance, localRef: sharedRef };
      expect(await kit.invokeAction('internal/tasks/edit-v1', { ...address, fields: { parent: { source, ...localRef } } }))
        .toEqual({ kind: 'refused', reason: 'unsupportedField' });
      expect(calls.filter(call => call.id === 'tasks.internal.edit')).toHaveLength(1);
      await kit.invokeAction('internal/tasks/edit-v1', { ...address,
        fields: { blockedBy: [{ source, ...localRef }, { source, ...sharedRef, entryId: 'peer' }] } });
      expect(calls.filter(call => call.id === 'tasks.internal.edit')[1]?.input).toMatchObject({ ownerAccountId: 'other',
        fields: { blockedBy: [{ source, ...localRef }, { source, ...sharedRef, entryId: 'peer' }] } });
      expect(await kit.invokeAction('internal/tasks/link-session-v1', { ...address, sessionId: 'my-session', linked: true })).toEqual({ status: 'linked' });
      expect(calls.find(call => call.id === 'tasks.internal.session.link')?.input).toMatchObject({ ownerAccountId: 'other',
        session: { sessionId: 'my-session' } });
      expect(calls.some(call => call.id === 'tasks.internal.list')).toBe(false);
    }, undefined, (id, input) => id === 'tasks.internal.edit'
      ? executeInternalTaskAction({ actionId: id, input, scope, requireCurrent: () => {}, createId: () => 'new', port: {
        read: async () => { throw new Error('Invalid parent cannot read task content'); },
        list: async () => { throw new Error('Writes cannot read an inventory'); },
        mutate: async () => { throw new Error('Invalid parent cannot write'); },
      } }) : { status: 'linked' });
  });
  it('keeps shared write results and same-owner parents qualified without changing the requester scope', async () => {
    const sharedRef = { ...localRef, collisionScope: 'account:other' };
    const shared = { ...predecessor, state: 'started', ownerAccountId: 'other', access: 'edit', parentId: 'parent' };
    const list = { status: 'ok', scope, todos: [{ ...predecessor, state: 'unstarted' }, shared], undoneOrder: [predecessor.id], completedOrder: [] };
    await withSource(async (kit, calls) => {
      const address = { v: 1, instance, localRef: sharedRef };
      expect(await kit.invokeAction('internal/tasks/edit-v1', { ...address, fields: { parent: { source, ...sharedRef, entryId: 'parent' } } }))
        .toMatchObject({ kind: 'applied', observation: { localRef: sharedRef, snapshot: { relations: { parent: { source, ...sharedRef, entryId: 'parent' } } } } });
      expect(calls.find(call => call.id === 'tasks.internal.edit')?.input).toMatchObject({ ownerAccountId: 'other',
        fields: { parentId: { source, ...sharedRef, entryId: 'parent' } } });
      expect(await kit.invokeAction('internal/tasks/transition-v1', { ...address, transitionId: 'started' }))
        .toMatchObject({ kind: 'applied', observation: { localRef: sharedRef } });
      expect(calls.find(call => call.id === 'tasks.internal.transition')?.input).toMatchObject({ ownerAccountId: 'other', state: 'started' });
    }, list, () => ({ status: 'applied', scope, todo: shared }));
  });
  it('keeps explicit native assignment and never displays an unnamed Account as its raw id', async () => {
    await withSource(async kit => {
      const scan = TriageScanResultV1Schema.parse(await kit.invokeAction('internal/tasks/scan-v1', {
        v: 1, instance, page: { kind: 'initial', limit: 20 },
      }));
      expect(scan).toMatchObject({ kind: 'complete', observations: [{ snapshot: { assigneeLabel: 'Mara', assigneeAccountId: scope.accountId } }] });
    }, { status: 'ok', scope, todos: [{ ...predecessor, state: 'unstarted', owner: scope.accountId, ownerDisplayName: 'Mara' }], undoneOrder: [predecessor.id], completedOrder: [] });
    await withSource(async kit => {
      const scan = TriageScanResultV1Schema.parse(await kit.invokeAction('internal/tasks/scan-v1', {
        v: 1, instance, page: { kind: 'initial', limit: 20 },
      }));
      if (scan.kind !== 'complete' || scan.observations[0]?.kind !== 'present') throw new Error('Expected personal task');
      expect(scan.observations[0].snapshot.assigneeLabel).toBeNull();
      expect(scan.observations[0].snapshot).not.toHaveProperty('assigneeAccountId');
    });
    const friends = { ...predecessor, state: 'unstarted', assignee: { kind: 'person', accountId: 'friend-account' } };
    const port: AccountJsonKvCollectionPort = {
      read: async key => key === `todo.${friends.id}` ? { value: friends, version: 3 } : { value: null, version: -1 },
      list: async () => [],
      mutate: async () => { throw new Error('An exact read cannot change the legacy row'); },
    };
    await withSource(async kit => {
      const detail = TriageGetResultV1Schema.parse(await kit.invokeAction('internal/tasks/get-v1', { v: 1, instance, localRef }));
      if (detail.kind !== 'present') throw new Error('Expected the friend task');
      expect(detail).toMatchObject({ taskFields: { assigneeIds: ['friend-account'] } });
      expect(detail.snapshot).not.toHaveProperty('assigneeLabel');
    }, undefined, (id, input) => {
      if (id !== 'tasks.internal.read' && id !== 'tasks.internal.list') throw new Error(`Unexpected Action ${id}`);
      return executeInternalTaskAction({ actionId: id, input, scope, port, requireCurrent() {}, createId: () => 'unused' });
    });
  });
  it('reads the URL-only handover’s PR head and receipt time beside the unchanged result for a later attempt', async () => {
    const previousWorker = { sessionId: 'previous-worker', runId: 'previous-run' };
    const pullRequestUrl = 'https://github.com/acme/reviews/pull/42';
    const pullRequestHeadSha = 'a'.repeat(40);
    const nextWorker = { sessionId: 'next-worker', runId: 'next-run' };
    const rows = new Map<string, { value: unknown; version: number }>([
      ['todo.old', { value: { ...predecessor, id: 'old', state: 'started', attemptBinding: previousWorker }, version: 4 }],
    ]);
    const owner = await fixture(undefined, rows);
    const shared = await graphFixture({ childOnly: true, access: 'view' });
    const { collections } = await seedTwoConnections();
    const admittedReview = { reviewId: 'earlier-review', roundOrdinal: 1 };
    await setAdmittedReview({ collections, entryRef: ENTRY_REF, admittedReview,
      displayAtMark: { title: 'The fix', scopeLabel: 'The repository' }, nowMs: 2_000 });
    const detailAction = createTriageReadEntryDetailActionHandler();
    let reviewedHead = pullRequestHeadSha;
    const ui = await createPluginUiTestkit({
      identity: { instanceId: 'returned-task', mountNonce: 'returned-task-mount' },
      authorPlugin: { id: 'happier.triage', version: '0.0.0' },
      surface: {},
      surfaceContext: createSurfaceContextFixture({ accountScope: scope }),
      adapter: { async mount() {
        return { async snapshot() { return { revision: 1, nodes: [] }; },
          async update() {}, async invoke() {}, async dispose() {} };
      } },
      handlers: { async executeAction({ action, input }) {
        switch (testkitTriageActionId(action)) {
          case TRIAGE_RESOLVE_RESOURCE_ACTION_LOCAL_ID_V1:
            expect(input).toMatchObject({ resource: { kind: 'pullRequest', url: pullRequestUrl } });
            return { kind: 'resolved', entryRef: ENTRY_REF, sourceInstance: { source: SOURCE, sourceInstanceId: INSTANCE_A },
              locator: testkitLocator({ webUrl: pullRequestUrl }) };
          case TRIAGE_READ_ENTRY_DETAIL_ACTION_LOCAL_ID_V1:
            return await detailAction(TriageReadEntryDetailInputV1Schema.parse(input), createContext({
              collections, readReview: async () => ({ reviewContent: { rounds: [{ ordinal: 1, reviewedHead }] } }),
            }));
          case 'reviews.comments.list':
            expect(input).toMatchObject(admittedReview);
            return { cursor: null, items: [] };
          default:
            throw new Error('Unexpected handover Action');
        }
      } },
    });
    try {
      const row = rows.get('todo.old')!;
      const write = await executeInternalTaskAction({ actionId: 'tasks.internal.transition', scope, claimant: previousWorker,
        input: { taskId: 'old', expectedVersion: row.version, state: 'ready_for_review',
          claim: { kind: 'result', report: 'Earlier report', finish: { prRef: { url: pullRequestUrl } } } },
        linkedEvidence: {
          readPullRequest: async () => ({ url: pullRequestUrl, headSha: pullRequestHeadSha, headBranch: 'feature', state: 'open' }),
          compareCommit: async () => undefined,
          readDeployment: async () => null,
        },
        port: {
          read: async key => rows.get(key) ?? { value: null, version: -1 },
          list: async () => [],
          mutate: async mutations => ({ success: true, results: mutations.map(({ key, value, version }) => {
            rows.set(key, { value, version: version + 1 });
            return { key, version: version + 1 };
          }) }),
        }, requireCurrent() {}, createId: () => 'unused',
      });
      expect(write).toMatchObject({ status: 'applied' });
      const stored = rows.get('todo.old')!;
      const result = TodoItemV1StoredSchema.parse(stored.value);
      const returnedAtMs = result.settledClaim!.returnReceipt!.todo.updatedAt;
      const next = { value: bindTodoClaimV1(result, nextWorker, returnedAtMs + 1), version: stored.version + 1 };
      rows.set('todo.old', next);
      shared.rows.set('todo.old', next);

      const oldResult = { by: previousWorker, version: 5, runLink: previousWorker, report: 'Earlier report', branch: 'feature',
        pullRequestUrl, pullRequestHeadSha };
      const readDetails = [
        await owner.detail(),
        TriageGetResultV1Schema.parse(await shared.kit.invokeAction('internal/tasks/get-v1', { v: 1, instance, localRef: internalTaskLocalRefV1('old', scope.accountId) })),
      ];
      for (const detail of readDetails) {
        if (detail.kind !== 'present') throw new Error('Expected the admitted Task detail');
        expect(detail.detailData).toHaveProperty('earlierResult', oldResult);
        const data = readInternalTaskDetailDataV1(detail.detailData);
        expect(data).toMatchObject({
          earlierResult: oldResult, returnedAtMs, claim: { attemptBinding: nextWorker, claimedAt: returnedAtMs + 1 },
        });
        const signal = new AbortController().signal;
        const readHandover = () => readTriageReturnedTaskReviewOnPress(ui.context.hostApi, data?.earlierResult, signal);
        reviewedHead = pullRequestHeadSha;
        await expect(readHandover()).resolves.toEqual({ round: admittedReview, items: [] });
        reviewedHead = 'b'.repeat(40);
        await expect(readHandover()).resolves.toBeUndefined();
      }
    } finally {
      await Promise.all([owner.kit.dispose(), shared.kit.dispose(), ui.dispose()]);
    }
  });
  it('keeps the Responsible person in Mine while showing an earlier return beside the live worker', async () => {
    const current = { sessionId: 'live-worker', runId: 'live-run' };
    const earlier = { sessionId: 'previous-worker', runId: 'previous-run' };
    const notes = '  Keep the exact request.\nSecond paragraph.  ';
    const results = [{ artifactId: 'earlier-artifact', bodyVersion: 3 }];
    const todo = { ...predecessor, title: 'Original request', notes, state: 'started', version: 7,
      owner: scope.accountId, assignee: { kind: 'session', sessionId: current.sessionId }, attemptBinding: current,
      runLink: earlier, report: 'Earlier report', branch: 'worker/earlier',
      lastReturned: { by: earlier, version: 5 }, results };
    await withSource(async kit => {
      const detail = TriageGetResultV1Schema.parse(await kit.invokeAction('internal/tasks/get-v1', { v: 1, instance, localRef }));
      if (detail.kind !== 'present') throw new Error('Expected the handed-over Task');
      expect(detail).toMatchObject({
        taskFields: { title: todo.title, body: notes, assigneeIds: [scope.accountId] },
        viewer: { involvement: ['assignee'] },
      });
      const data = readInternalTaskDetailDataV1(detail.detailData);
      expect(data).toMatchObject({
        claim: { attemptBinding: current },
        earlierResult: { by: earlier, version: 5, runLink: earlier, report: 'Earlier report', branch: 'worker/earlier', results },
      });
      if (!detail.taskFields) throw new Error('Expected the original request');
      expect(buildTriageTaskHandoverFactsV1(detail.taskFields, data?.earlierResult, [])).toEqual({
        request: { title: todo.title, body: notes },
        earlierResult: { by: earlier, version: 5, report: 'Earlier report', branch: 'worker/earlier', links: [] },
      });
      expect(buildTriageTaskHandoverFactsV1(detail.taskFields, undefined, [])).toEqual({
        request: { title: todo.title, body: notes },
      });
    }, { status: 'ok', scope, todos: [todo], undoneOrder: [todo.id], completedOrder: [] });
  });
  it('keeps a claimant assigned while projecting Ready for review as unfinished work', async () => {
    const todo = { ...predecessor, state: 'ready_for_review', assignee: { kind: 'session', sessionId: 'work-session' } };
    await withSource(async kit => {
      const detail = TriageGetResultV1Schema.parse(await kit.invokeAction('internal/tasks/get-v1', { v: 1, instance, localRef }));
      expect(detail).toMatchObject({ kind: 'present', snapshot: { state: {
        presentation: 'active', stage: 'started', nativeLabel: 'Ready for review',
      } } });
      if (detail.kind !== 'present') throw new Error('Expected the assigned task');
      expect(detail.snapshot).not.toHaveProperty('assigneeLabel');
    }, { status: 'ok', scope, todos: [todo], undoneOrder: [todo.id], completedOrder: [] });
  });
  it('keeps the responsible person visible when a Session takes the Task', async () => {
    const todo = { ...predecessor, state: 'started', owner: scope.accountId,
      assignee: { kind: 'session', sessionId: 'work-session' } };
    await withSource(async kit => {
      const scan = TriageScanResultV1Schema.parse(await kit.invokeAction('internal/tasks/scan-v1', {
        v: 1, instance, page: { kind: 'initial', limit: 20 },
      }));
      expect(scan).toMatchObject({ kind: 'complete', observations: [{ viewer: { involvement: ['assignee'] } }] });
      const detail = TriageGetResultV1Schema.parse(await kit.invokeAction('internal/tasks/get-v1', { v: 1, instance, localRef }));
      expect(detail).toMatchObject({ kind: 'present', taskFields: { assigneeIds: [scope.accountId] },
        detailData: { assignedAgent: { sessionId: 'work-session' } } });
    }, { status: 'ok', scope, todos: [todo], undoneOrder: [todo.id], completedOrder: [] });
  });
  it('surfaces a known task CAS conflict once without automatically replaying the edit', async () => {
    let stored = { ...predecessor };
    let version = 1;
    let writes = 0;
    const port: AccountJsonKvCollectionPort = {
      read: async () => ({ value: stored, version }),
      list: async () => [],
      mutate: async mutations => {
        writes += 1;
        if (writes === 1) {
          stored = { ...stored, title: 'Concurrent title' };
          version += 1;
          return { success: false, errors: [{ key: 'todo.old-task', value: stored, version }] };
        }
        return { success: true, results: mutations.map(row => ({ key: row.key, version: version + 1 })) };
      },
    };

    const result = await executeInternalTaskAction({
      actionId: 'tasks.internal.edit', input: { scope, taskId: predecessor.id, fields: { title: 'My edit' } },
      scope, port, requireCurrent: () => {}, createId: () => 'unused',
    });

    expect(result).toMatchObject({ status: 'refused' });
    expect(writes).toBe(1);
    expect(stored.title).toBe('Concurrent title');
  });

  it('indexes child relationships once for a scan page over a large personal inventory', async () => {
    let parentReads = 0;
    const todos = Array.from({ length: 1000 }, (_, index) => ({
      id: `task-${index}`, title: `Task ${index}`, state: index % 2 === 0 ? 'unstarted' : 'completed',
      done: index % 2 !== 0, createdAt: 17, updatedAt: 18,
      get parentId() {
        parentReads++;
        return index === 0 ? undefined : `task-${Math.floor((index - 1) / 2)}`;
      },
    }));
    await withSource(async (kit, calls) => {
      const scan = TriageScanResultV1Schema.parse(await kit.invokeAction('internal/tasks/scan-v1', {
        v: 1, instance, page: { kind: 'initial', limit: 100 },
      }));
      expect(scan.kind).toBe('page');
      if (scan.kind !== 'page') throw new Error('Expected a continuation over the large inventory');
      expect(scan.observations).toHaveLength(100);
      for (const index of [0, 99]) expect(scan.observations[index]).toMatchObject({
        kind: 'present', snapshot: { relations: { children: {
          total: 2, completed: 1, complete: true,
          entries: [index * 2 + 1, index * 2 + 2].map(child => ({ source, kindId: 'task', collisionScope: 'personal', entryId: `task-${child}` })),
        } } },
      });
      // One inventory pass plus each visible row's own parent projection.
      // A per-row scan costs 100,000 visits on this fixture.
      expect(parentReads).toBeLessThanOrEqual(todos.length + scan.observations.length * 2);
      expect(calls.filter(call => call.id === 'tasks.internal.list')).toHaveLength(1);
    }, { status: 'ok', scope, todos, undoneOrder: todos.map(task => task.id), completedOrder: [] });
  });

  it('reads active and recently completed personal tasks from the same Account list without inferring unknown completion dates', async () => {
    const todos = [
      { ...predecessor, id: 'active', state: 'unstarted' },
      { ...predecessor, id: 'recent', state: 'completed', done: true, completedAt: 100 },
      { ...predecessor, id: 'old', state: 'completed', done: true, completedAt: 99 },
      { ...predecessor, id: 'unknown', state: 'completed', done: true },
    ];
    await withSource(async kit => {
      const scan = TriageScanResultV1Schema.parse(await kit.invokeAction('internal/tasks/scan-v1', {
        v: 1, instance, completed: { kindIds: ['task'], sinceMs: 100 }, page: { kind: 'initial', limit: 20 },
      }));
      expect(scan.kind === 'complete' && scan.observations.map(row => row.localRef.entryId)).toEqual(['active', 'recent']);
    }, { status: 'ok', scope, todos, undoneOrder: ['active'], completedOrder: ['recent', 'old', 'unknown'] });
  });
  it.each([
    ['its job stands in the list', {}, 'internalTasksFoldedSuffix'],
    ['its job finished before the shown time', { state: 'completed', done: true, completedAt: 1 }, 'pageLimit'],
    ['its job is not the reader\u2019s own', { createdBy: 'someone-else' }, 'pageLimit'],
  ] as const)('says that only Tasks inside a listed job are left when %s', async (_name, jobFacts, reason) => {
    const mine = { ...predecessor, state: 'unstarted', createdBy: scope.accountId };
    const todos = [{ ...mine, id: 'single' }, { ...mine, id: 'job', group: true, ...jobFacts },
      { ...mine, id: 'piece-1', parentId: 'job' }, { ...mine, id: 'piece-2', parentId: 'job' }, { ...mine, id: 'piece-3', parentId: 'job' }];
    await withSource(async kit => {
      const scan = TriageScanResultV1Schema.parse(await kit.invokeAction('internal/tasks/scan-v1', {
        v: 1, instance, completed: { kindIds: ['task'], sinceMs: 100 }, page: { kind: 'initial', limit: 2 },
      }));
      expect(scan).toMatchObject({ kind: 'page', evidence: { kind: 'partial', reason } });
    }, { status: 'ok', scope, todos, undoneOrder: [], completedOrder: [] });
  });
  it('projects personal due/completion facts and the declared one-step completion through registered scan admission', async () => {
    await withSource(async kit => {
      const scan = TriageScanResultV1Schema.parse(await kit.invokeAction('internal/tasks/scan-v1', {
        v: 1, instance, page: { kind: 'initial', limit: 20 },
      }));
      expect(scan).toMatchObject({ kind: 'complete', observations: [{ snapshot: { dueDate: new Date(30).toISOString(), completedAtMs: 25 } }] });
      const declaration = PLUGIN_MANIFEST.contributes?.targetedPluginContributions?.find(entry => entry.id === 'internal');
      expect(declaration?.descriptor).toMatchObject({ kinds: expect.arrayContaining([
        expect.objectContaining({ id: 'task', taskCapabilities: expect.objectContaining({ completingTransitionId: 'completed' }) }),
      ]) });
    }, { status: 'ok', scope, todos: [{ ...predecessor, done: true, state: 'completed', dueAt: 30, completedAt: 25 }],
      undoneOrder: [], completedOrder: [predecessor.id] });
  });
  it('returns complete editable values only on an exact read of the existing task', async () => {
    const encoder = new TextEncoder();
    const cjk = '界'.repeat(Math.floor(MAX_TRIAGE_TEXT_UTF8_BYTES_V1 / encoder.encode('界').byteLength));
    const atBound = cjk + 'x'.repeat(MAX_TRIAGE_TEXT_UTF8_BYTES_V1 - encoder.encode(cjk).byteLength);
    const notes = 'Task notes\n\nPreserve whitespace.  \n';
    // BOUNDS-DESIGN admits the old 1000-CJK fixture; only the first byte over its allocation truncates.
    for (const title of ['界'.repeat(1000), atBound, `${atBound}x`]) await withSource(async kit => {
      const exact = TriageGetResultV1Schema.parse(await kit.invokeAction('internal/tasks/get-v1', { v: 1, instance, localRef }));
      const truncated = encoder.encode(title).byteLength > MAX_TRIAGE_TEXT_UTF8_BYTES_V1;
      expect(exact).toMatchObject({ kind: 'present', snapshot: { title: truncated ? atBound : title },
        taskFields: { title, body: notes, assigneeIds: [], labelIds: [], dueDate: null, parent: null, blockedBy: [] } });
      if (exact.kind !== 'present') throw new Error('Expected task at the display allocation boundary');
      if (truncated) expect(exact.snapshot.projectionTruncated).toBe(true);
      else expect(exact.snapshot).not.toHaveProperty('projectionTruncated');
      expect(TriageGetResultV1Schema.safeParse(exact).success).toBe(true);
      const scan = await kit.invokeAction('internal/tasks/scan-v1', { v: 1, instance, page: { kind: 'initial', limit: 20 } });
      expect(JSON.stringify(scan)).not.toContain(notes);
      expect(TriageScanResultV1Schema.safeParse(scan).success).toBe(true);
    }, { status: 'ok', scope, todos: [{ ...predecessor, title, notes, state: 'unstarted' }], undoneOrder: [predecessor.id], completedOrder: [] });
  });
  it.each([undefined, 'started'] as const)('defaults to Happier with no configured sources and creates, edits, completes and reopens the same Account task (initial status: %s)', async initialStatusId => {
    const originReview = { reviewId: 'review-selected', findingIds: ['finding-1', 'finding-2'] };
    let inventoryReads = 0, inventoryBodiesOpened = 0;
    const writeCosts: { operation: string; inventoryReads: number; inventoryBodiesOpened: number }[] = [];
    const measureWrite = async <T>(operation: string, run: () => Promise<T>): Promise<T> => {
      const before = { inventoryReads, inventoryBodiesOpened };
      const result = await run();
      writeCosts.push({ operation, inventoryReads: inventoryReads - before.inventoryReads,
        inventoryBodiesOpened: inventoryBodiesOpened - before.inventoryBodiesOpened });
      return result;
    };
    const rows = new Map<string, { value: unknown; version: number }>([
      ['todo.old-task', { value: predecessor, version: 1 }],
      ['todo.index', { value: { undoneOrder: ['old-task'], completedOrder: [] }, version: 1 }],
    ]);
    // Only persistence is substituted; the real host domain owns CAS inputs,
    // field updates, completion/index semantics and qualified linking.
    const port: AccountJsonKvCollectionPort = {
      read: async key => structuredClone(rows.get(key) ?? { value: null, version: -1 }),
      list: async prefix => {
        inventoryReads++;
        const selected = [...rows].filter(([key]) => key.startsWith(prefix));
        inventoryBodiesOpened += selected.filter(([key]) => key !== 'todo.index').length;
        return selected.map(([key, row]) => ({ key, ...structuredClone(row) }));
      },
      mutate: async mutations => {
        const errors = mutations.filter(mutation => mutation.version !== (rows.get(mutation.key)?.version ?? -1))
          .map(mutation => ({ key: mutation.key, ...structuredClone(rows.get(mutation.key) ?? { value: null, version: -1 }) }));
        if (errors.length) return { success: false, errors };
        const results = mutations.map(mutation => {
          const version = mutation.version + 1;
          rows.set(mutation.key, { value: structuredClone(mutation.value), version });
          return { key: mutation.key, version };
        });
        return { success: true, results };
      },
    };
    const actions = { execute: async (id: string, input: unknown) => {
      if (id === 'reviews.comments.list') {
        expect(input).toMatchObject({ reviewId: originReview.reviewId, commentIds: originReview.findingIds });
        return { cursor: null, items: originReview.findingIds.map(findingId => ReviewCommentV1Schema.parse({
          v: 1, id: findingId, reviewId: originReview.reviewId, accountId: scope.accountId,
          anchor: { kind: 'file', filePath: 'src/a.ts' },
          snapshot: { kind: 'too_large', filePath: 'src/a.ts', sizeBytes: 10, capBytes: 1, capturedAt: 1 },
          body: 'Private finding text', bodyVersion: 1, edits: [], author: { kind: 'user', userId: 'reviewer' },
          state: 'open', flags: {}, dispositions: {}, threadId: findingId,
          transitions: [], createdAt: 1, updatedAt: 1, serverRevision: 1,
        })) };
      }
      if (id === 'tasks.internal.reorder') return executeInternalTaskReorder({ input, scope, port, requireCurrent: () => {} });
      if (id === 'tasks.internal.list' || id === 'tasks.internal.read' || id === 'tasks.internal.create' || id === 'tasks.internal.edit' || id === 'tasks.internal.transition') {
        return executeInternalTaskAction({ actionId: id, input, scope, port, requireCurrent: () => {}, createId: () => 'new-task' });
      }
      if (id !== 'tasks.internal.session.link') throw new Error(`Unexpected host Action ${id}`);
      const intent = resolveTodoSessionLinkInputV1(TodoSessionLinkInputV1Schema.parse(input), scope);
      const key = `todo.${intent.taskId}`;
      await applyTodoSessionLinkV1(intent, { read: () => port.read(key), compareAndSet: async (value, version) => {
        const result = await port.mutate([{ key, value, version }]);
        return result.success ? { success: true, version: result.results[0]!.version }
          : { success: false, ...(await port.read(key)) };
      } }, { requireCurrent: () => {} });
      return { status: intent.linked === false ? 'unlinked' : 'linked' };
    } } as unknown as PluginServices['actions'];
    const corpus = createTestkitCorpusCollections();
    // Account persistence and host Actions are genuine boundaries; admission,
    // opaque operation handles, aggregate dispatch and the todo CAS owner stay real.
    const storage = { account: { collection: (definition: { id: string }) => {
      if (definition.id === 'source-instances') return corpus.collections.sourceInstances;
      if (definition.id === 'session-links') return corpus.collections.sessionLinks;
      if (definition.id === 'user-marks') return corpus.collections.userMarks;
      throw new Error(`Unexpected Collection ${definition.id}`);
    } } } as unknown as PluginServices['storage'];
    const open = () => createPluginTestkit({ manifest: PLUGIN_MANIFEST, module: TRIAGE_PLUGIN,
      services: { actions, storage }, resolveCurrentPluginMaterializationRef: () => null });
    let kit = await open();
    const invocation = () => ({ surface: 'agent' as const, accountScope: scope, services: {
      targetedContributions: { observeForSelf: () => ({ readCurrent: async () => {
        const snapshot = kit.readTargetedContributionFixture(TRIAGE_SOURCES_CONTRIBUTION_POINT_REF_V1);
        return { ...snapshot, contributions: snapshot.contributions.map(entry => ({ ...entry,
          descriptor: TriageSourceDescriptorV1Schema.parse(PLUGIN_MANIFEST.contributes.targetedPluginContributions
            .find(candidate => candidate.id === entry.contributor.contributionId)?.descriptor), surfaces: {},
        })) };
      }, dispose: () => {} }) } as unknown as PluginServices['targetedContributions'],
    } });
    try {
      const catalog = TriageReadConfiguredSourceInstancesResultV1Schema.parse(await kit.invokeAction('sources/read-configured-v1', { v: 1 }, invocation()));
      expect(catalog.kind).toBe('read');
      if (catalog.kind !== 'read') throw new Error('Expected the built-in task catalog');
      expect(catalog.instances).toHaveLength(2);
      expect(catalog.instances).toContainEqual(expect.objectContaining({
        configured: expect.objectContaining({ instance: expect.objectContaining({ source: REVIEW_TRIAGE_SOURCE_V1 }) }),
      }));
      const task = catalog.instances.find(({ configured }) => configured.instance.source.pluginId === source.pluginId
        && configured.instance.source.localId === source.localId);
      if (task === undefined) throw new Error('Expected the built-in task source');
      const instance = task.configured;
      expect(instance).toMatchObject({ instance: { source }, binding: { source: 'accountData' },
        locator: { displayLabel: 'Happier tasks' } });
      expect(await kit.invokeAction('sources/read-configured-v1', { v: 1, exact: instance }, invocation()))
        .toMatchObject({ kind: 'read', instances: [{ lifecycle: 'active', configured: instance }] });
      expect((await corpus.collections.sourceInstances.query({ index: 'by-lifecycle', order: 'asc' })).rows).toEqual([]);
      const predecessorLinks = await kit.invokeAction('sessions/read-source-links-v1', { v: 1, sessionId: 'session-old' }, invocation());
      expect(predecessorLinks).toMatchObject({ kind: 'complete', links: [{ entryRef: { source, ...localRef },
        sessionId: 'session-old', linkedAtMs: 19 }] });
      expect(rows.get('todo.old-task')).toEqual({ value: predecessor, version: 1 });
      expect((await corpus.collections.sessionLinks.query({ index: 'by-session', prefix: ['session-old'], order: 'asc' })).rows).toEqual([]);
      const discussion = { serverId: 'discussion-home', discussionId: 'thread' };
      const replacementDiscussion = { serverId: 'other-home', discussionId: 'thread' };
      const externalBlockers = [
        { source: { pluginId: 'acme.tracker', localId: 'issues' }, kindId: 'issue', collisionScope: 'project-1', entryId: 'old-task' },
        { source: { pluginId: 'acme.other-tracker', localId: 'issues' }, kindId: 'issue', collisionScope: 'project-1', entryId: 'old-task' },
        { source: { pluginId: 'acme.tracker', localId: 'issues' }, kindId: 'issue', collisionScope: 'project-2', entryId: 'old-task' },
      ];
      expect(await kit.invokeAction('tasks/create-v1', { v: 1, source,
        sourceInstanceId: instance.instance.sourceInstanceId, kindId: 'task', initialStatusId: 'unknown-status',
        fields: { title: 'Must not create' },
      }, invocation())).toEqual({ kind: 'refused', reason: 'unsupportedTransition' });
      expect(await kit.invokeAction('tasks/create-v1', { v: 1, source,
        sourceInstanceId: instance.instance.sourceInstanceId, kindId: 'task', placeId: 'other-project',
        fields: { title: 'Must not create' },
      }, invocation())).toEqual({ kind: 'refused', reason: 'unsupportedField' });
      expect(rows.has('todo.new-task')).toBe(false);
      const capabilities = INTERNAL_TASK_DESCRIPTOR_V1.kinds[0]!.taskCapabilities!;
      const defaults = capabilities.initialStatuses!.filter(status => status.isDefault === true);
      expect(defaults).toEqual([expect.objectContaining({ id: 'unstarted' })]);
      expect(capabilities.transitions?.some(status => 'isDefault' in status)).toBe(false);
      const createResult = TriageCreateTaskActionResultV1Schema.parse(await measureWrite('create', () => kit.invokeAction('tasks/create-v1', {
        v: 1, source, sourceInstanceId: instance.instance.sourceInstanceId, kindId: 'task',
        ...(initialStatusId === undefined ? {} : { initialStatusId }),
        originReview,
        fields: { title: 'New work', body: 'Keep the whole\nmultiline note', parent: { source, ...localRef }, labelIds: ['personal'], blockedBy: externalBlockers, discussion },
      }, invocation())));
      expect(createResult).toMatchObject({ kind: 'createdAndLinkAttempted', reviewLink: 'linked' });
      if (createResult.kind !== 'createdAndLinkAttempted') throw new Error('Expected the Review link to be attempted');
      const created = createResult.creation;
      expect(created).toMatchObject({ kind: 'applied', observation: { localRef: { entryId: 'new-task' },
        snapshot: { state: initialStatusId === undefined ? defaults[0]!.state : { presentation: 'active', stage: 'started' } } } });
      expect(rows.get('todo.new-task')?.value).toMatchObject({ state: initialStatusId ?? defaults[0]!.id, done: false });
      expect(created).toMatchObject({ observation: { snapshot: { relations: { blockedBy: externalBlockers } } } });
      const address = { v: 1, instance, localRef: { ...localRef, entryId: 'new-task' } };
      const aggregateAddress = { v: 1, sourceInstanceId: instance.instance.sourceInstanceId, entryRef: { source, ...address.localRef } };
      const before = TriageGetResultV1Schema.parse(await kit.invokeAction('internal/tasks/get-v1', address));
      if (before.kind !== 'present') throw new Error('Expected the created task');
      expect(before.taskFields?.discussion).toEqual(discussion);
      const version = rows.get('todo.new-task')!.version;
      expect(before.snapshot).toHaveProperty('version', version);
      const newBlockers = [{ source, ...localRef }, ...externalBlockers];
      // Begun work goes on: it takes no new condition, and its other fields stay editable.
      const begun = initialStatusId === 'started';
      if (begun) {
        expect(await kit.invokeAction('tasks/edit-v1', { ...aggregateAddress, expectedVersion: version, fields: { blockedBy: newBlockers } }, invocation()))
          .toMatchObject({ kind: 'refused', reason: 'task_blocker_added_after_start' });
      }
      const blockersAfterEdit = begun ? externalBlockers : newBlockers;
      const edited = TriageTaskWriteResultV1Schema.parse(await measureWrite('edit', () => kit.invokeAction('tasks/edit-v1', { ...aggregateAddress,
        expectedVersion: version, fields: { title: 'Edited once', discussion: replacementDiscussion,
          ...(begun ? {} : { blockedBy: newBlockers }) } }, invocation())));
      expect(edited).toMatchObject({ kind: 'applied', observation: { snapshot: { version: version + 1 } } });
      for (const [action, fields] of [['tasks/edit-v1', { fields: { title: 'Stale edit' } }],
        ['tasks/transition-v1', { transitionId: 'completed' }]] as const) {
        expect(await kit.invokeAction(action, { ...aggregateAddress, expectedVersion: version, ...fields }, invocation()))
          .toMatchObject({ kind: 'refused', reason: 'task_version_conflict' });
      }
      expect(rows.get('todo.new-task')).toMatchObject({ value: { title: 'Edited once', done: false }, version: version + 1 });
      expect(await actions.execute('tasks.internal.reorder', { scope, sourceId: 'new-task',
        position: { anchorId: 'old-task', placement: 'before' } })).toEqual({ status: 'applied' });
      expect(rows.get('todo.index')?.value).toEqual({ undoneOrder: ['new-task', 'old-task'], completedOrder: [] });
      await kit.dispose();
      kit = await open();
      const reopened = TriageGetResultV1Schema.parse(await kit.invokeAction('internal/tasks/get-v1', address));
      expect(reopened).toMatchObject({ kind: 'present', taskFields: { discussion: replacementDiscussion } });
      const readOrigin = (taskRef: typeof localRef) => kit.invokeAction('tasks/read-origin-review-v1', {
        v: 1, entryRef: { source, ...taskRef },
      }, invocation());
      expect(await readOrigin(address.localRef)).toEqual({ v: 1, originReview });
      expect(await readOrigin(internalTaskLocalRefV1(address.localRef.entryId, scope.accountId))).toEqual({ v: 1, originReview });
      expect(await readOrigin(internalTaskLocalRefV1(address.localRef.entryId, 'another-account'))).toEqual({ v: 1, originReview: null });
      expect(await actions.execute('tasks.internal.list', {})).toMatchObject({ undoneOrder: ['new-task', 'old-task'] });
      const oldest = TriageListEntriesResultV1Schema.parse(await kit.invokeAction('tasks/list-v1', {
        v: 1, sources: { kind: 'allConfigured' }, limit: 10, order: 'oldest',
      }, invocation()));
      // Source order persists; the Triage lens still owns its explicit sort.
      expect(oldest.window.rows.map(row => row.entryRef.entryId)).toEqual(['old-task', 'new-task']);
      expect(await kit.invokeAction('internal/tasks/transition-v1', { ...address, transitionId: 'completed',
        fieldValues: [{ fieldId: 'resolution', value: 'done' }] }))
        .toEqual({ kind: 'refused', reason: 'unsupportedField' });
      expect(rows.get('todo.new-task')?.value).toMatchObject({ done: false });
      expect(TriageTaskWriteResultV1Schema.parse(await measureWrite('transition', () => kit.invokeAction('tasks/transition-v1', { ...aggregateAddress,
        transitionId: 'completed', fieldValues: [] }, invocation())))).toMatchObject({ kind: 'applied', observation: { snapshot: { state: { presentation: 'resolved' } } } });
      expect(await measureWrite('link', () => kit.invokeAction('internal/tasks/link-session-v1', { ...address, sessionId: 'work-session', linked: true }))).toEqual({ status: 'linked' });
      await kit.dispose();
      kit = await open();
      const listed = TriageListEntriesResultV1Schema.parse(await kit.invokeAction('tasks/list-v1', {
        v: 1, sources: { kind: 'allConfigured' }, limit: 10, order: 'newest',
      }, invocation()));
      expect(listed.window.rows.map(row => row.entryRef.entryId).sort()).toEqual(['new-task', 'old-task']);
      expect(await kit.invokeAction('entries/read-detail-v1', aggregateAddress, invocation())).toMatchObject({
        kind: 'read', instance, linkedSessions: [{ sessionId: 'work-session' }],
      });
      expect(TriageGetResultV1Schema.parse(await kit.invokeAction('internal/tasks/get-v1', address))).toMatchObject({ kind: 'present',
        snapshot: { title: 'Edited once', relations: { parent: { entryId: 'old-task' }, blockedBy: blockersAfterEdit } },
        taskFields: { blockedBy: blockersAfterEdit } });
      expect(await kit.invokeAction('internal/tasks/read-session-links-v1', { v: 1, instance, sessionIds: ['work-session'] }))
        .toMatchObject({ kind: 'sessionSet', slices: [{ sessionId: 'work-session', result: { kind: 'complete', links: [{ localRef: address.localRef }] } }] });
      expect(await measureWrite('unlink', () => kit.invokeAction('internal/tasks/link-session-v1', { ...address, sessionId: 'work-session', linked: false }))).toEqual({ status: 'unlinked' });
      expect(rows.get('todo.old-task')?.value).toEqual(predecessor);
      expect(rows.get('todo.new-task')?.value).toMatchObject({ id: 'new-task', title: 'Edited once', done: true,
        notes: 'Keep the whole\nmultiline note', parentId: 'old-task', blockedBy: [...(begun ? [] : ['old-task']), ...externalBlockers],
        labels: ['personal'], linkedSessions: {}, createdBy: scope.accountId });
      expect(rows.get('todo.index')?.value).toEqual({ undoneOrder: ['old-task'], completedOrder: ['new-task'] });
      expect([...rows.keys()].sort()).toEqual(['todo.index', 'todo.new-task', 'todo.old-task']);
      expect(writeCosts).toEqual(['create', 'edit', 'transition', 'link', 'unlink'].map(operation => ({
        // Only a new condition reads the inventory, once: a circle can't be refused without it.
        operation, ...(operation === 'edit' && !begun ? { inventoryReads: 1, inventoryBodiesOpened: 2 } : { inventoryReads: 0, inventoryBodiesOpened: 0 }),
      })));
    } finally { await kit.dispose(); }
  });
  it('discovers a credentialless source and reads predecessor tasks through the admitted host owner', async () => {
    await withSource(async (kit, calls) => {
      expect(await kit.invokeAction('internal/tasks/list-instances-v1', { v: 1 })).toMatchObject({ kind: 'complete',
        candidates: [{ binding: instance.binding, localInstanceKey: 'personal' }] });
      const page = TriageScanResultV1Schema.parse(await kit.invokeAction('internal/tasks/scan-v1', { v: 1, instance, page: { kind: 'initial', limit: 10 } }));
      expect(page).toMatchObject({ kind: 'complete', evidence: { kind: 'walkFinished' }, observations: [{ kind: 'present', localRef,
        snapshot: { title: predecessor.title, state: { presentation: 'active', stage: 'unstarted' } } }] });
      const exact = TriageGetResultV1Schema.parse(await kit.invokeAction('internal/tasks/get-v1', { v: 1, instance, localRef }));
      expect(exact).toMatchObject({ kind: 'present', localRef });
      expect(calls.map(call => call.id)).toEqual(['tasks.internal.list', 'tasks.internal.read', 'tasks.internal.list']);
    });
  });

  it('preserves missing/unknown reads and write uncertainty without replay or task copies', async () => {
    await withSource(async (kit, calls) => {
      const result = TriageTaskWriteResultV1Schema.parse(await kit.invokeAction('internal/tasks/edit-v1', { v: 1, instance, localRef,
        fields: { title: 'One committed edit', blockedBy: [{ source, kindId: 'task', collisionScope: 'personal', entryId: 'dependency' }] } }));
      expect(result.kind).toBe('uncertain');
      expect(calls.filter(call => call.id === 'tasks.internal.edit')).toHaveLength(1);
      expect(calls.find(call => call.id === 'tasks.internal.edit')?.input).toMatchObject({ taskId: predecessor.id,
        fields: { title: 'One committed edit', blockedBy: [{ source, kindId: 'task', collisionScope: 'personal', entryId: 'dependency' }] } });
    });
    await withSource(async kit => {
      expect(TriageScanResultV1Schema.parse(await kit.invokeAction('internal/tasks/scan-v1', { v: 1, instance, page: { kind: 'initial', limit: 10 } }))).toMatchObject({ kind: 'failed' });
      expect(TriageGetResultV1Schema.parse(await kit.invokeAction('internal/tasks/get-v1', { v: 1, instance, localRef }))).toMatchObject({ kind: 'unresolved' });
    }, { status: 'unavailable' });
  });

  it('reads legacy Session links once and routes linking through the todo owner only', async () => {
    await withSource(async (kit, calls) => {
      expect(await kit.invokeAction('internal/tasks/read-session-links-v1', { v: 1, instance, sessionIds: ['session-old'] }))
        .toEqual({ kind: 'sessionSet', slices: [{ sessionId: 'session-old', result: { kind: 'complete',
          links: [{ localRef, sessionId: 'session-old', linkedAtMs: 19, displayPath: predecessor.title }],
        } }] });
      expect(await kit.invokeAction('internal/tasks/link-session-v1', { v: 1, instance, localRef, sessionId: 'session-new', linked: true })).toEqual({ status: 'linked' });
      expect(calls.filter(call => call.id === 'tasks.internal.session.link')).toEqual([{ id: 'tasks.internal.session.link', input: {
        taskId: predecessor.id, session: { sessionId: 'session-new' }, linked: true,
      } }]);
    });
  });
});
