import { makeTodoGiveBackTakeKeyV1 } from '@happier-dev/protocol/todos/todoSessionLinkV1';
import { describe, expect, it, vi } from 'vitest';
import type { PluginServices } from '@happier-dev/plugin-sdk';
import type { BackgroundServiceContext, PluginCheckpointedEventSourceDefinitionV1 } from '@happier-dev/plugin-sdk/background-services';
import { PluginEventAutomationSetupResultV1Schema, type HostEvents } from '@happier-dev/plugin-sdk/events';
import { createInMemoryAccountCollection } from '@happier-dev/plugin-sdk/collections';
import { createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import { InternalTaskActionIdSchema } from '@happier-dev/protocol/actions/internalTaskActions';
import { executeInternalTaskAction, type AccountJsonKvCollectionPort } from '@happier-dev/protocol/todos/todoActionOperationsV1';
import { TaskResourceSelectionV1Schema, TaskResourceContentV1Schema } from '@happier-dev/protocol/todos/taskResourceV1';
import { REVIEW_TRIAGE_SOURCE_V1, reviewTriageLocalRefV1, type TriageEntryRefV1 } from '@happier-dev/triage-protocol/v1';
import { PLUGIN_MANIFEST, TRIAGE_PLUGIN } from '../manifest.js';
import { createTaskEventSourceAdapter } from './automationEvents.js';
import { TASK_EVENT_CHECKPOINTS } from './eventCheckpoints.js';

const scope = { serverId: 'home', accountId: 'owner' };
const pluginId = 'happier.triage';
const issue = { source: { pluginId: 'happier.github', localId: 'tracker' },
  kindId: 'issue', collisionScope: 'github-connection', entryId: '1' };

async function fixture(eventId: string) {
  const rows = new Map<string, { value: unknown; version: number }>();
  const writes = async (mutations: Parameters<AccountJsonKvCollectionPort['mutate']>[0]) => ({
    success: true as const,
    results: mutations.map(row => {
      const version = row.version + 1;
      rows.set(row.key, { value: row.value, version });
      return { key: row.key, version };
    }),
  });
  const port = {
    read: async (key: string) => rows.get(key) ?? { value: null, version: -1 },
    list: async () => { throw new Error('Expected the authorized Task resource reader'); },
    mutate: writes,
  };
  let nextTaskId = 'blocker';
  const reads: (string[] | null)[] = [];
  let observing = false;
  const closed = new Set<string>();
  const unavailable = new Set<string>();
  const sourceReads: (readonly TriageEntryRefV1[])[] = [];
  const execute = (id: string, input: unknown, claimant?: { sessionId: string }) => executeInternalTaskAction({
    actionId: InternalTaskActionIdSchema.parse(id), input, scope, port, claimant, requireCurrent() {}, createId: () => nextTaskId,
    readOutsideBlockers: async refs => {
      sourceReads.push(refs);
      return refs.map(ref => unavailable.has(ref.entryId) ? undefined : closed.has(ref.entryId) ? 'closed' : 'open');
    },
    resources: {
      accountId: scope.accountId,
      requireCurrent() {},
      request: async ({ method, path, body }) => {
        const url = new URL(path, 'http://task-fixture.invalid');
        const selected = url.searchParams.get('selection');
        const selection = selected === null ? null : TaskResourceSelectionV1Schema.parse(JSON.parse(selected));
        const render = (taskId: string) => {
          const row = rows.get(`todo.${taskId}`);
          return row === undefined ? [] : [{ ownerAccountId: scope.accountId, taskId, version: row.version,
            content: { t: 'plain', v: row.value }, access: 'owner', encryptionMode: 'plain', encryptedDataKey: null }];
        };
        if (url.pathname !== '/v1/tasks') {
          const taskId = decodeURIComponent(url.pathname.split('/').at(-1)!);
          if (method === 'PUT') {
            if (body === null || typeof body !== 'object' || !('content' in body) || !('expectedVersion' in body)) {
              throw new Error('Expected Task resource update');
            }
            const content = TaskResourceContentV1Schema.parse(body.content);
            const current = rows.get(`todo.${taskId}`);
            if (content.t !== 'plain' || current === undefined || current.version !== body.expectedVersion) {
              throw new Error('Expected current plain Task');
            }
            await writes([{ key: `todo.${taskId}`, value: content.v, version: current.version }]);
          } else if (method !== 'GET') throw new Error('Unexpected resource request');
          return { status: 200, body: render(taskId)[0] };
        }
        const ids = selection?.tasks.filter(task => task.ownerAccountId === scope.accountId).map(task => task.taskId)
          ?? [...rows.keys()].filter(key => key !== 'todo.index').map(key => key.slice('todo.'.length));
        if (observing) reads.push(selection === null ? null : ids);
        return { status: 200, body: { tasks: ids.flatMap(render), ...(selection === null ? {} : { selectionApplied: true }) } };
      },
      crypto: {
        randomBytes: () => new Uint8Array(32), openKey: async () => null, open: async () => null,
        openAccount: async () => { throw new Error('Plain Task fixture does not open ciphertext'); },
        seal: async () => '', sealAccount: async () => '',
      },
    },
  });
  const create = async (taskId: string, fields: object, claim?: object) => {
    nextTaskId = taskId;
    const initialReads = reads.length;
    await expect(execute('tasks.internal.create', { fields, ...(claim ? { claim } : {}) })).resolves.toMatchObject({ status: 'applied' });
    if (claim !== undefined) reads.length = initialReads;
  };
  await create('blocker', { title: 'Blocker' });
  await create('task', { title: 'Blocked item', blockedBy: ['blocker'] });
  const actions = { execute: async (id: string, input: unknown) => {
    observing = true;
    try { return await execute(id, input); }
    finally { observing = false; }
  } } as unknown as PluginServices['actions'];
  const kit = await createPluginTestkit({ manifest: PLUGIN_MANIFEST, module: TRIAGE_PLUGIN, services: { actions } });
  const setup = async () => PluginEventAutomationSetupResultV1Schema.parse(
    await kit.invokeAction(`${eventId}/setup`, { v: 1, serverId: scope.serverId }));
  return { execute, reads, sourceReads, closed, unavailable, create, setup, rows, dispose: () => kit.dispose(), actions };
}

async function observeFixture(eventId: string, beforeSetup?: (f: Awaited<ReturnType<typeof fixture>>) => Promise<void>) {
  const f = await fixture(eventId);
  try {
    await beforeSetup?.(f);
    const setup = await f.setup();
    f.reads.length = 0;
    const materialization = { pluginId, machineId: 'machine', materializationId: 'installation' };
    const definition: PluginCheckpointedEventSourceDefinitionV1 = {
      automationId: 'workflow', triggerId: 'trigger', triggerRevision: 1, sourceSelectorId: 'selector',
      eventRef: { pluginId, localId: eventId }, sourceInstanceId: setup.sourceInstanceId,
      sourceContractVersion: setup.sourceContractVersion, sourceConfig: setup.sourceConfig,
      observationTransport: { kind: 'checkpointedPull', watcherMaterializationRef: materialization },
      filter: null, maximumObservationAgeMs: null,
    };
    let changed: ((event: { payload: unknown }) => Promise<void>) | undefined;
    let reconnected: typeof changed;
    const host = {
      subscribe(target: { eventId: string }, listener: typeof changed) {
        if (target.eventId === '@happier/account/entities-invalidated') changed = listener;
        if (target.eventId === '@happier/automation/event-sources-invalidated') reconnected = listener;
        return { dispose() {} };
      },
    } as HostEvents;
    const { collection } = createInMemoryAccountCollection({ definition: TASK_EVENT_CHECKPOINTS, pluginId });
    const context = { services: { actions: f.actions, storage: { account: { collection: () => collection } } }, signal: new AbortController().signal, materialization } as BackgroundServiceContext;
    let adapter = createTaskEventSourceAdapter(host, () => Date.now() + 1);
    let subscription = adapter.subscribeWake!(async () => {});
    const observe = async () => {
      const source = adapter.decode(definition);
      if (!source) throw new Error('Task source setup did not decode');
      const input = { context, definition, definitions: [definition], source, isCurrent: async () => true };
      const result = await adapter.observe(input);
      if (result.checkpoint !== undefined) await adapter.save({ ...input, checkpoint: result.checkpoint });
      return result.observations;
    };
    return {
      ...f, observe,
      stop: () => subscription.dispose(),
      restart: () => {
        adapter = createTaskEventSourceAdapter(host, () => Date.now() + 1);
        subscription = adapter.subscribeWake!(async () => {});
      },
      setIncludeExisting: (includeExisting: boolean) => {
        definition.triggerRevision += 1;
        definition.sourceConfig = { ...setup.sourceConfig, includeExisting };
      },
      notify: (...keys: string[]) => changed?.({ payload: { entityIds: [], accountKvChanges: [{ keys }] } }),
      reviewChanged: (...reviewIds: string[]) => changed?.({ payload: { entityIds: [], reviewIds } }),
      full: () => changed?.({ payload: { entityIds: [], accountKvChanges: [{ full: true }] } }),
      reconnect: () => reconnected?.({ payload: { reason: 'reconnect' } }),
      dispose: async () => { subscription.dispose(); await f.dispose(); },
    };
  } catch (error) {
    await f.dispose();
    throw error;
  }
}

describe('Task event source', () => {
  it.each(['task-started', 'task-returned', 'task-changes-requested', 'task-completed'])('publishes the writer’s %s once despite edits and reconnect', async (eventId) => {
    const f = await observeFixture(eventId);
    try {
      expect(await f.observe()).toEqual([]);
      vi.setSystemTime(Date.now() + 1_000);
      const worker = { sessionId: 'work' };
      const about = { source: { pluginId: 'happier.github', localId: 'tracker' },
        kindId: 'issue', collisionScope: 'github-connection', entryId: '1' };
      await f.create('working', { title: 'Fix the issue', about },
        { kind: 'take', takeKey: 'take-2', attemptBinding: worker });
      if (eventId !== 'task-started') {
        const read = await f.execute('tasks.internal.read', { taskId: 'working' });
        if (read.status !== 'applied' || !('todo' in read)) throw new Error(JSON.stringify(read));
        const returned = await f.execute('tasks.internal.transition', { taskId: 'working', expectedVersion: read.todo.version,
          state: eventId === 'task-completed' ? 'completed' : 'ready_for_review', claim: { kind: 'result', report: 'Fixed' } }, worker);
        expect(returned).toMatchObject({ status: 'applied' });
        if (eventId === 'task-changes-requested') {
          if (returned.status !== 'applied' || !('todo' in returned)) throw new Error(JSON.stringify(returned));
          await expect(f.execute('tasks.internal.transition', { taskId: 'working', expectedVersion: returned.todo.version, state: 'started',
            claim: { kind: 'take', replaceAttempt: worker, attemptBinding: { sessionId: 'next-attempt' }, requestChanges: true } }))
            .resolves.toMatchObject({ status: 'applied' });
        }
      }
      await f.notify('todo.working');
      expect(await f.observe()).toMatchObject([{ payload: { task: { ownerAccountId: scope.accountId, taskId: 'working' }, about } }]);
      await f.execute('tasks.internal.edit', { taskId: 'working', fields: { title: 'Revised title' } });
      await f.reconnect();
      expect(await f.observe()).toEqual([]);
    } finally { await f.dispose(); vi.useRealTimers(); }
  });

  it.each(['handled before shutdown', 'returned while offline'])('restarts with no retained Runs: %s', async mode => {
    const f = await observeFixture('task-returned');
    try {
      expect(await f.observe()).toEqual([]);
      vi.setSystemTime(Date.now() + 1_000);
      const worker = { sessionId: 'worker' };
      await f.create('working', { title: 'Review the fix', about: issue },
        { kind: 'take', takeKey: 'take-2', attemptBinding: worker });
      const read = await f.execute('tasks.internal.read', { taskId: 'working' });
      if (read.status !== 'applied' || !('todo' in read)) throw new Error(JSON.stringify(read));
      if (mode === 'returned while offline') f.stop();
      await expect(f.execute('tasks.internal.transition', { taskId: 'working', expectedVersion: read.todo.version,
        state: 'ready_for_review', claim: { kind: 'result', report: 'Fixed' } }, worker)).resolves.toMatchObject({ status: 'applied' });
      if (mode === 'handled before shutdown') {
        await f.notify('todo.working');
        expect(await f.observe()).toHaveLength(1);
        f.stop();
      }
      // A fresh adapter has no retained Runs or in-memory admission state.
      f.restart();
      expect(await f.observe()).toHaveLength(mode === 'returned while offline' ? 1 : 0);
      await f.notify('todo.working');
      expect(await f.observe()).toEqual([]);
      f.stop();
      f.restart();
      expect(await f.observe()).toEqual([]);
    } finally { await f.dispose(); vi.useRealTimers(); }
  });

  it('observes a return from a stored receipt even when the Task has no event history', async () => {
    const f = await observeFixture('task-returned');
    try {
      expect(await f.observe()).toEqual([]);
      vi.setSystemTime(Date.now() + 1_000);
      const worker = { sessionId: 'legacy-worker' };
      await f.create('legacy', { title: 'Older record', about: issue }, { kind: 'take', takeKey: 'legacy-take', attemptBinding: worker });
      const read = await f.execute('tasks.internal.read', { taskId: 'legacy' });
      if (read.status !== 'applied' || !('todo' in read)) throw new Error(JSON.stringify(read));
      await expect(f.execute('tasks.internal.transition', { taskId: 'legacy', expectedVersion: read.todo.version,
        state: 'ready_for_review', claim: { kind: 'result', report: 'Finished' } }, worker)).resolves.toMatchObject({ status: 'applied' });
      const row = f.rows.get('todo.legacy');
      if (!row || row.value === null || typeof row.value !== 'object') throw new Error('Missing fixture Task');
      const legacy = Object.fromEntries(Object.entries(row.value).filter(([name]) => name !== 'lifecycle'));
      f.rows.set('todo.legacy', { ...row, value: legacy });
      await f.notify('todo.legacy');
      expect(await f.observe()).toMatchObject([{ payload: { task: { ownerAccountId: scope.accountId, taskId: 'legacy' } } }]);
    } finally { await f.dispose(); vi.useRealTimers(); }
  });

  it('keeps handing a returned Task to another agent distinct from asking for changes', async () => {
    const f = await observeFixture('task-changes-requested');
    try {
      expect(await f.observe()).toEqual([]);
      vi.setSystemTime(Date.now() + 1_000);
      const worker = { sessionId: 'original' };
      await f.create('handed-over', { title: 'Review', about: issue }, { kind: 'take', takeKey: 'original-take', attemptBinding: worker });
      const read = await f.execute('tasks.internal.read', { taskId: 'handed-over' });
      if (read.status !== 'applied' || !('todo' in read)) throw new Error(JSON.stringify(read));
      const returned = await f.execute('tasks.internal.transition', { taskId: 'handed-over', expectedVersion: read.todo.version,
        state: 'ready_for_review', claim: { kind: 'result', report: 'Ready' } }, worker);
      if (returned.status !== 'applied' || !('todo' in returned)) throw new Error(JSON.stringify(returned));
      await expect(f.execute('tasks.internal.transition', { taskId: 'handed-over', expectedVersion: returned.todo.version, state: 'started',
        claim: { kind: 'take', replaceAttempt: worker, attemptBinding: { sessionId: 'other-agent' } } }))
        .resolves.toMatchObject({ status: 'applied' });
      await f.notify('todo.handed-over');
      expect(await f.observe()).toEqual([]);
    } finally { await f.dispose(); vi.useRealTimers(); }
  });

  it('publishes the latest completion when a Task reopens and completes again before the observer wakes', async () => {
    const f = await observeFixture('task-completed');
    try {
      expect(await f.observe()).toEqual([]);
      vi.setSystemTime(Date.now() + 1_000);
      for (const state of ['completed', 'unstarted', 'completed'] as const) {
        await expect(f.execute('tasks.internal.transition', { taskId: 'blocker', state })).resolves.toMatchObject({ status: 'applied' });
      }
      await f.notify('todo.blocker');
      const observed = await f.observe();
      expect(observed.map(event => event.payload)).toEqual([
        { task: { ownerAccountId: scope.accountId, taskId: 'blocker' } },
      ]);
      await f.reconnect();
      expect(await f.observe()).toEqual([]);
    } finally { await f.dispose(); vi.useRealTimers(); }
  });

  it('reports a Task created after the rule was set up and ignores older Tasks', async () => {
    const f = await observeFixture('task-created');
    try {
      expect(await f.observe()).toEqual([]);
      vi.setSystemTime(Date.now() + 1_000);
      await f.create('new-task', { title: 'New item' });
      await f.create('taken', { title: 'Outside Take', about: { source: { pluginId: 'happier.github', localId: 'tracker' },
        kindId: 'issue', collisionScope: 'github-connection', entryId: '1' } },
      { kind: 'take', takeKey: 'take-1', attemptBinding: { sessionId: 'work' } });
      await f.notify('todo.index', 'todo.new-task', 'todo.taken');
      expect(await f.observe()).toMatchObject([{ payload: { task: { ownerAccountId: scope.accountId, taskId: 'new-task' } } }]);
      await f.notify('todo.new-task');
      expect(await f.observe()).toEqual([]);
      expect(f.reads).toEqual([null, ['new-task', 'taken'], ['new-task']]);
    } finally { await f.dispose(); vi.useRealTimers(); }
  });

  it('works existing ready Tasks once after opting in on the saved trigger', async () => {
    const f = await observeFixture('task-labeled', async ({ create, execute }) => {
      vi.setSystemTime(10_000);
      for (const taskId of ['free', 'finished', 'backlog']) await create(taskId, { title: taskId });
      await execute('tasks.internal.transition', { taskId: 'backlog', state: 'backlog' });
      for (const taskId of ['free', 'task', 'finished', 'backlog']) {
        await expect(execute('tasks.internal.edit', { taskId, fields: { labels: ['agent-ok'] } }))
          .resolves.toMatchObject({ status: 'applied' });
      }
      await expect(execute('tasks.internal.transition', { taskId: 'finished', state: 'completed' }))
        .resolves.toMatchObject({ status: 'applied' });
      vi.setSystemTime(20_000);
    });
    try {
      expect(await f.observe()).toEqual([]);
      f.setIncludeExisting(true);
      expect((await f.observe()).map(event => event.payload)).toEqual([
        { task: { ownerAccountId: scope.accountId, taskId: 'free' }, labels: ['agent-ok'] },
      ]);
      await f.reconnect();
      expect(await f.observe()).toEqual([]);

      await expect(f.execute('tasks.internal.transition', { taskId: 'blocker', state: 'completed' }))
        .resolves.toMatchObject({ status: 'applied' });
      await f.notify('todo.blocker');
      expect((await f.observe()).map(event => event.payload)).toEqual([
        { task: { ownerAccountId: scope.accountId, taskId: 'task' }, labels: ['agent-ok'] },
      ]);
      await f.notify('todo.task');
      expect(await f.observe()).toEqual([]);

      f.setIncludeExisting(false);
      expect(await f.observe()).toEqual([]);
    } finally { vi.useRealTimers(); await f.dispose(); }
  });

  it('reports a label set in Backlog once after the Task moves to To do', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const f = await observeFixture('task-labeled');
    try {
      vi.setSystemTime(Date.now() + 1_000);
      await f.create('backlog', { title: 'Saved for later' });
      await f.execute('tasks.internal.transition', { taskId: 'backlog', state: 'backlog' });
      expect(await f.observe()).toEqual([]);
      await expect(f.execute('tasks.internal.edit', { taskId: 'backlog', fields: { labels: ['agent-ok'] } }))
        .resolves.toMatchObject({ status: 'applied', todo: { state: 'backlog' } });
      await f.notify('todo.backlog');
      expect(await f.observe()).toEqual([]);
      await f.reconnect();
      expect(await f.observe()).toEqual([]);

      await expect(f.execute('tasks.internal.transition', { taskId: 'backlog', state: 'unstarted' }))
        .resolves.toMatchObject({ status: 'applied', todo: { state: 'unstarted' } });
      await f.notify('todo.backlog');
      expect((await f.observe()).map(event => event.payload)).toEqual([
        { task: { ownerAccountId: scope.accountId, taskId: 'backlog' }, labels: ['agent-ok'] },
      ]);
      await f.reconnect();
      expect(await f.observe()).toEqual([]);
    } finally { await f.dispose(); vi.useRealTimers(); }
  });

  it('reports a direct label edit once and reads only the invalidated Task', async () => {
    const f = await observeFixture('task-labeled');
    try {
      expect(await f.observe()).toEqual([]);
      await expect(f.execute('tasks.internal.edit', { taskId: 'task', fields: { labels: ['agent-ok'] } }))
        .resolves.toMatchObject({ status: 'applied' });
      await f.notify('settings', 'todo.index', 'todo.task');
      expect(await f.observe()).toMatchObject([{ payload: { task: { ownerAccountId: scope.accountId, taskId: 'task' }, labels: ['agent-ok'] } }]);
      await f.execute('tasks.internal.edit', { taskId: 'task', fields: { labels: ['agent-ok'], notes: 'Edited' } });
      await f.notify('todo.task');
      expect(await f.observe()).toEqual([]);
      await f.notify('settings');
      expect(await f.observe()).toEqual([]);
      expect(f.reads.filter(selection => selection === null)).toHaveLength(1);
      expect(f.reads.every(selection => selection === null || selection.length === 1)).toBe(true);
    } finally { await f.dispose(); }
  });

  it.each(['reconnect', 'full'] as const)('reports a new Ready Task once after %s', async hint => {
    const f = await observeFixture('task-ready');
    try {
      vi.setSystemTime(Date.now() + 1_000);
      await f.create('baseline-task', { title: 'Initial inventory' });
      expect(await f.observe()).toEqual([]);
      await f.create('new-task', { title: 'New item' });
      await f[hint]();
      expect(await f.observe()).toMatchObject([{ payload: { task: { ownerAccountId: scope.accountId, taskId: 'new-task' } } }]);
      await f[hint]();
      expect(await f.observe()).toEqual([]);
      expect(f.reads).toEqual([null, null, null]);
    } finally { vi.useRealTimers(); await f.dispose(); }
  });

  it('skips an ended Work attempt when its saved Task could be taken again', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const f = await observeFixture('task-ready');
    try {
      expect(await f.observe()).toEqual([]);
      vi.setSystemTime(Date.now() + 1_000);
      const tasks = [{ id: 'open', title: 'Build' },
        { id: 'stopped', title: 'Test', endedAttempt: { sessionId: 'stopped-worker', runId: 'run' } }];
      const saved = await f.execute('tasks.internal.create', { plan: {
        source: { kind: 'session_work', id: 'work' }, sessionId: 'lead', tasks,
      } });
      if (saved.status !== 'plan_applied') throw new Error(JSON.stringify(saved));
      const [open, stopped] = saved.tasks.map(task => task.taskId);
      await f.notify(`todo.${open}`, `todo.${stopped}`);
      expect((await f.observe()).map(event => event.payload.task.taskId)).toEqual([open]);
    } finally { vi.useRealTimers(); await f.dispose(); }
  });

  it.each(['automatic', 'manual', 'moved to Ready'] as const)('handles a plan step given back to Backlog when start is %s', async mode => {
    const f = await observeFixture('task-ready', f => f.create('plan-step', { title: 'Build' }));
    try {
      expect(await f.observe()).toEqual([]);
      const address = { taskId: 'plan-step', ownerAccountId: scope.accountId };
      const attemptBinding = { sessionId: 'lead' };
      const takeKey = makeTodoGiveBackTakeKeyV1('start-press');
      const read = await f.execute('tasks.internal.read', address);
      if (read.status !== 'applied') throw new Error(JSON.stringify(read));
      const taken = await f.execute('tasks.internal.transition', { ...address, expectedVersion: read.todo.version,
        state: 'started', claim: { kind: 'take', takeKey, attemptBinding } });
      if (taken.status !== 'applied' || !('beforeTake' in taken) || !taken.beforeTake) throw new Error(JSON.stringify(taken));
      await f.notify('todo.plan-step');
      expect(await f.observe()).toEqual([]);
      await expect(f.execute('tasks.internal.transition', { ...address, expectedVersion: taken.todo.version,
        state: 'unstarted', claim: { kind: 'release', attemptBinding, beforeTake: { ...taken.beforeTake, state: 'backlog' } },
      })).resolves.toMatchObject({ status: 'applied', todo: { state: 'backlog' } });

      await f.notify('todo.plan-step');
      const afterGiveBack = await f.observe();
      if (mode === 'automatic') {
        expect(afterGiveBack).toEqual([]);
        return;
      }
      if (mode === 'moved to Ready') {
        await expect(f.execute('tasks.internal.transition', { ...address, state: 'unstarted' }))
          .resolves.toMatchObject({ status: 'applied', todo: { state: 'unstarted' } });
        await f.notify('todo.plan-step');
        expect(await f.observe()).toMatchObject([{ payload: { task: address } }]);
        await f.notify('todo.plan-step');
        expect(await f.observe()).toEqual([]);
        return;
      }

      const manual = await f.execute('tasks.internal.read', { ...address, start: {} });
      if (manual.status !== 'applied' || !('start' in manual)) throw new Error(JSON.stringify(manual));
      await expect(f.execute('tasks.internal.transition', { ...address, expectedVersion: manual.todo.version, start: {},
        state: 'started', claim: { kind: 'take', attemptBinding: { sessionId: 'manual-worker' } },
      })).resolves.toMatchObject({ status: 'applied', todo: { state: 'started', attemptBinding: { sessionId: 'manual-worker' } } });
    } finally { await f.dispose(); }
  });

  it('rechecks descendants after a grandparent hold, a move, and Allow', async () => {
    const f = await observeFixture('task-ready', async fixture => {
      await fixture.create('job', { title: 'Job' });
      await fixture.create('phase', { title: 'Phase', parentId: 'job' });
      await fixture.create('work', { title: 'Work', parentId: 'phase' });
      await fixture.create('other', { title: 'Other job' });
    });
    try {
      expect(await f.observe()).toEqual([]);
      const edit = async (taskId: string, fields: object) => {
        await expect(f.execute('tasks.internal.edit', { taskId, fields })).resolves.toMatchObject({ status: 'applied' });
        await f.notify(`todo.${taskId}`);
      };
      const work = { payload: { task: { ownerAccountId: scope.accountId, taskId: 'work' } } };
      await edit('job', { hold: {} });
      expect(await f.observe()).toEqual([]);
      await expect(f.execute('tasks.internal.read', { taskId: 'work' })).resolves.toMatchObject({
        todo: { readiness: { ready: false, reason: 'on_hold', taskId: 'job' } },
      });
      await edit('phase', { parentId: 'other' });
      expect((await f.observe()).filter(event => event.payload.task.taskId === 'work')).toMatchObject([work]);
      await edit('phase', { parentId: 'job' });
      expect(await f.observe()).toEqual([]);
      await edit('job', { hold: null });
      expect((await f.observe()).filter(event => event.payload.task.taskId === 'work')).toMatchObject([work]);
      await f.notify('todo.job');
      expect(await f.observe()).toEqual([]);
      expect(f.reads.filter(selection => selection === null)).toHaveLength(1);
    } finally { await f.dispose(); }
  });

  it('rechecks just the Tasks waiting on a changed source entry and reads it once', async () => {
    const blocker = { source: REVIEW_TRIAGE_SOURCE_V1, ...reviewTriageLocalRefV1('outside') };
    const f = await observeFixture('task-ready', async fixture => {
      await fixture.create('first', { title: 'First', blockedBy: [blocker] });
      await fixture.create('second', { title: 'Second', blockedBy: [blocker] });
    });
    try {
      expect(await f.observe()).toEqual([]);
      expect(f.sourceReads).toEqual([[blocker]]);
      f.closed.add('outside');
      await f.reviewChanged('unrelated');
      expect(await f.observe()).toEqual([]);
      await f.reviewChanged('outside');
      expect((await f.observe()).map(event => event.payload.task.taskId)).toEqual(['first', 'second']);
      expect(f.reads).toEqual([null, ['first', 'second']]);
      expect(f.sourceReads).toEqual([[blocker], [blocker]]);
      f.unavailable.add('outside');
      await f.reviewChanged('outside');
      expect(await f.observe()).toEqual([]);
      f.unavailable.clear();
      await f.reviewChanged('outside');
      expect(await f.observe()).toEqual([]);
      f.closed.clear();
      await f.reviewChanged('outside');
      expect(await f.observe()).toEqual([]);
      f.closed.add('outside');
      await f.reviewChanged('outside');
      expect((await f.observe()).map(event => event.payload.task.taskId)).toEqual(['first', 'second']);

    } finally { await f.dispose(); }
  });

  it('emits Ready for planned work only once its default start can be admitted', async () => {
    const f = await observeFixture('task-ready');
    try {
      const plan = await f.execute('tasks.internal.create', { plan: {
        source: { kind: 'plan_run', id: 'plan' }, sessionId: 'lead', tasks: [
          { id: 'prepare', title: 'Prepare' },
          { id: 'build', title: 'Build', blockedBy: ['prepare'], baseFromTaskId: 'prepare' },
          { id: 'verify', title: 'Verify', blockedBy: ['prepare'] },
        ],
      } });
      if (plan.status !== 'plan_applied') throw new Error(JSON.stringify(plan));
      const [prepare, build, verify] = plan.tasks.map(task => task.taskId);
      if (!prepare || !build || !verify) throw new Error('Expected three saved Tasks');
      await f.observe();
      await expect(f.execute('tasks.internal.transition', { taskId: prepare, state: 'completed' }))
        .resolves.toMatchObject({ status: 'applied' });
      await f.notify(`todo.${prepare}`);
      expect((await f.observe()).map(event => event.payload.task.taskId)).toEqual([verify]);
      await expect(f.execute('tasks.internal.read', { taskId: build, start: {} }))
        .resolves.toMatchObject({ status: 'refused', reason: 'task_base_unavailable' });
      const worker = { sessionId: 'prepare-worker' };
      const reopened = await f.execute('tasks.internal.transition', { taskId: prepare, state: 'unstarted' });
      if (reopened.status !== 'applied' || !('todo' in reopened)) throw new Error(JSON.stringify(reopened));
      const started = await f.execute('tasks.internal.transition', { taskId: prepare, expectedVersion: reopened.todo.version,
        state: 'started', claim: { kind: 'take' } }, worker);
      if (started.status !== 'applied' || !('todo' in started)) throw new Error(JSON.stringify(started));
      await expect(f.execute('tasks.internal.transition', { taskId: prepare, expectedVersion: started.todo.version, state: 'ready_for_review',
        claim: { kind: 'result', report: 'Prepared', branch: 'prepared' } }, worker))
        .resolves.toMatchObject({ status: 'applied' });
      await f.notify(`todo.${prepare}`);
      expect((await f.observe()).map(event => event.payload.task.taskId)).toEqual([build]);
      await expect(f.execute('tasks.internal.read', { taskId: build, start: {} }))
        .resolves.toMatchObject({ status: 'applied', start: { base: { source: 'predecessor', ref: 'prepared' } } });
    } finally { await f.dispose(); }
  });

  it('reports a Task becoming Ready after its blocker completes without rereading the inventory', async () => {
    const f = await observeFixture('task-ready');
    try {
      expect(await f.observe()).toEqual([]);
      await expect(f.execute('tasks.internal.transition', { taskId: 'blocker', state: 'completed' }))
        .resolves.toMatchObject({ status: 'applied' });
      await f.notify('todo.blocker', 'todo.index');
      expect(await f.observe()).toMatchObject([{ payload: { task: { ownerAccountId: scope.accountId, taskId: 'task' } } }]);
      await f.notify('todo.blocker');
      expect(await f.observe()).toEqual([]);
      expect(f.reads).toEqual([null, ['blocker', 'task'], ['blocker', 'task']]);
    } finally { await f.dispose(); }
  });

  it('observes a phase becoming finished through a nested child and wakes the next phase’s Tasks once', async () => {
    const f = await observeFixture('task-ready');
    try {
        await f.create('decide', { title: 'Decide', group: true });
        await f.create('branch', { title: 'Branch', group: true, parentId: 'decide' });
        await f.create('decision', { title: 'Decision', parentId: 'branch', state: 'ready_for_review' });
        await f.create('build', { title: 'Build', group: true, blockedBy: ['decide'] });
        await f.create('work', { title: 'Work', parentId: 'build' });
      f.reads.length = 0;
      expect(await f.observe()).toEqual([]);
      await expect(f.execute('tasks.internal.transition', { taskId: 'decision', state: 'completed' }))
        .resolves.toMatchObject({ status: 'applied' });
      await f.notify('todo.decision');
      expect(await f.observe()).toMatchObject([{ payload: { task: { ownerAccountId: scope.accountId, taskId: 'work' } } }]);
      const [affected, ancestors, membership] = f.reads.slice(1);
      expect(affected).toEqual(['decision', 'build', 'work']);
      expect(ancestors?.toSorted()).toEqual(['branch', 'decide']);
      expect(membership).toBeNull();
      expect(f.reads).toHaveLength(4);
      await f.notify('todo.decision');
      expect(await f.observe()).toEqual([]);
    } finally { await f.dispose(); }
  });
});
