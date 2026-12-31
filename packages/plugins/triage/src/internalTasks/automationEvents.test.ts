import { describe, expect, it, vi } from 'vitest';
import type { PluginServices } from '@happier-dev/plugin-sdk';
import type { BackgroundServiceContext, PluginCheckpointedEventSourceDefinitionV1 } from '@happier-dev/plugin-sdk/background-services';
import { PluginEventAutomationSetupResultV1Schema, type HostEvents } from '@happier-dev/plugin-sdk/events';
import { createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import { InternalTaskActionIdSchema } from '@happier-dev/protocol/actions/internalTaskActions';
import { executeInternalTaskAction, type AccountJsonKvCollectionPort } from '@happier-dev/protocol/todos/todoActionOperationsV1';
import { TaskResourceSelectionV1Schema } from '@happier-dev/protocol/todos/taskResourceV1';
import { PLUGIN_MANIFEST, TRIAGE_PLUGIN } from '../manifest.js';
import { createTaskEventSourceAdapter } from './automationEvents.js';

const scope = { serverId: 'home', accountId: 'owner' };
const pluginId = 'happier.triage';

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
  const execute = (id: string, input: unknown) => executeInternalTaskAction({
    actionId: InternalTaskActionIdSchema.parse(id), input, scope, port, requireCurrent() {}, createId: () => nextTaskId,
    resources: {
      accountId: scope.accountId,
      requireCurrent() {},
      request: async ({ method, path }) => {
        if (method !== 'GET') throw new Error('Unexpected resource write');
        const url = new URL(path, 'http://task-fixture.invalid');
        const selected = url.searchParams.get('selection');
        const selection = selected === null ? null : TaskResourceSelectionV1Schema.parse(JSON.parse(selected));
        const render = (taskId: string) => {
          const row = rows.get(`todo.${taskId}`);
          return row === undefined ? [] : [{ ownerAccountId: scope.accountId, taskId, version: row.version,
            content: { t: 'plain', v: row.value }, access: 'owner', encryptionMode: 'plain', encryptedDataKey: null }];
        };
        if (url.pathname !== '/v1/tasks') {
          const [taskId] = url.pathname.split('/').slice(-1);
          return { status: 200, body: render(decodeURIComponent(taskId!))[0] };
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
  return { execute, reads, create, setup, dispose: () => kit.dispose(), actions };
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
    const context = { services: { actions: f.actions }, signal: new AbortController().signal, materialization } as BackgroundServiceContext;
    const adapter = createTaskEventSourceAdapter(host, () => Date.now() + 1);
    const subscription = adapter.subscribeWake!(async () => {});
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
      setIncludeExisting: (includeExisting: boolean) => {
        definition.triggerRevision += 1;
        definition.sourceConfig = { ...setup.sourceConfig, includeExisting };
      },
      notify: (...keys: string[]) => changed?.({ payload: { entityIds: [], accountKvChanges: [{ keys }] } }),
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
  it('reports a Task created after the rule was set up and ignores older Tasks', async () => {
    const f = await observeFixture('task-created');
    try {
      expect(await f.observe()).toEqual([]);
      await f.create('new-task', { title: 'New item' });
      await f.create('taken', { title: 'Outside Take', about: { source: { pluginId: 'happier.github', localId: 'tracker' },
        kindId: 'issue', collisionScope: 'github-connection', entryId: '1' } },
      { kind: 'take', takeKey: 'take-1', attemptBinding: { sessionId: 'work' } });
      await f.notify('todo.index', 'todo.new-task', 'todo.taken');
      expect(await f.observe()).toMatchObject([{ payload: { task: { ownerAccountId: scope.accountId, taskId: 'new-task' } } }]);
      await f.notify('todo.new-task');
      expect(await f.observe()).toEqual([]);
      expect(f.reads).toEqual([null, ['new-task', 'taken'], ['new-task']]);
    } finally { await f.dispose(); }
  });

  it('works existing ready Tasks once after opting in on the saved trigger', async () => {
    const f = await observeFixture('task-labeled', async ({ create, execute }) => {
      vi.setSystemTime(10_000);
      for (const taskId of ['free', 'finished']) await create(taskId, { title: taskId });
      for (const taskId of ['free', 'task', 'finished']) {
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
