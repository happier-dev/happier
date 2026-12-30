import { describe, expect, it } from 'vitest';
import { createActionExecutor, type ActionExecutorDeps } from '@happier-dev/protocol/actions/actionExecutor';
import { TodoItemV1StoredSchema } from '@happier-dev/protocol/todos/todoSessionLinkV1';
import { TriageSourceEntrySnapshotV1Schema } from '@happier-dev/triage-protocol/v1';
import { readInternalTaskDetailDataV1 } from './detailData.js';
import { InternalTaskListOutputSchema } from '@happier-dev/protocol/actions/internalTaskActions';
import { deleteTriageTask, prepareTriageTaskMove } from '../ui/detail/taskGraphActions.js';
import { PLUGIN_MANIFEST } from '../manifest.js';
import { fixture, graphFixture, predecessor, scope } from './taskGraph.test-support.js';

it('rereads an inherited pause, clears it, and deletes with a freshly reviewed graph', async () => {
  const f = await graphFixture();
  try {
    const readPause = async () => {
      const result = await f.detail();
      if (result.kind !== 'present') throw new Error('Expected present task');
      return readInternalTaskDetailDataV1(result.detailData)?.pause;
    };
    const { executor, context } = f;
    expect(await readPause()).toBeUndefined();
    expect(await executor.execute('tasks.internal.edit', { taskId: 'other', fields: { hold: { reason: 'Waiting' } } }, context))
      .toMatchObject({ ok: true, result: { status: 'applied' } });
    expect(await readPause()).toMatchObject({ taskId: 'other', title: 'Existing job', reason: 'Waiting',
      by: { kind: 'person', accountId: scope.accountId } });
    expect(await executor.execute('tasks.internal.edit', { taskId: 'other', fields: { hold: null } }, context))
      .toMatchObject({ ok: true, result: { status: 'applied' } });
    expect(await readPause()).toBeUndefined();
    expect(await deleteTriageTask(f.host, f.ref('old'))).toEqual({ kind: 'deleted', parent: { taskId: 'other', title: 'Renamed job' }, children: 0, group: false, released: [] });
    expect(f.previews).toHaveLength(2);
    expect(f.previews[0]).toMatchObject({ parent: { taskId: 'other', title: 'Existing job' }, children: 0 });
    expect(f.previews[1]).not.toEqual(f.previews[0]);
    expect(f.rows.has('todo.old')).toBe(false);
  } finally { await f.kit.dispose(); }
});

it('previews a parent change before the Task write and reports the applied destination', async () => {
  const f = await graphFixture();
  try {
    const move = await prepareTriageTaskMove(f.host, f.ref('old'), f.ref('other'), f.ref('destination'),
      (key, fallback, values) => (fallback ?? key).replace(/\{(\w+)\}/g, (_token, name) => String(values?.[name] ?? '')),
      ref => ref.entryId === 'other' ? 'Existing job' : 'Destination job');
    expect(f.readStored('old').parentId).toBe('other');
    expect(f.requests).toContain('GET /v1/tasks');
    expect(await f.executor.execute('tasks.internal.edit', { taskId: 'old', fields: { parentId: 'destination' } }, f.context))
      .toMatchObject({ ok: true, result: { status: 'applied' } });
    await move.afterApplied();
    expect(f.notices).toEqual(['Moved to Destination job']);
    expect(f.opened).toEqual(['destination']);
    expect(f.readStored('old').parentId).toBe('destination');
  } finally { await f.kit.dispose(); }
});

describe('personal task label colours through registered source projections', () => {
  it('dispatches the palette write through public Action admission and the existing Todo owner', async () => {
    const f = await fixture();
    try {
      // Substitute only the host transport; the actual Action admission, owner and storage fixture run.
      const deps = { internalTaskAction: async ({ actionId, input }) => f.execute(actionId, input) } satisfies Partial<ActionExecutorDeps>;
      const executor = createActionExecutor(deps as ActionExecutorDeps);
      expect(await executor.execute('tasks.internal.labels.setColor', { scope, name: 'bug', colorToken: 'accent' },
        { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' }, serverId: scope.serverId }))
        .toMatchObject({ ok: true, result: { status: 'applied', labelCatalog: [{ name: 'bug', colorToken: 'accent' }] } });
    } finally { await f.kit.dispose(); }
  });

  it('retains string labels when the new reader admits an optional colour projection', () => {
    const retained = { v: 1, title: 'Retained task', scopeLabel: 'Personal', state: { presentation: 'active' }, facts: [], labels: ['bug'] };
    expect(TriageSourceEntrySnapshotV1Schema.parse(retained)).toEqual(retained);
    const current = { ...retained, labelColors: [{ name: 'bug', colorToken: 'success' }] };
    expect(TriageSourceEntrySnapshotV1Schema.parse(current)).toEqual(current);
  });

  it('keeps legacy string labels readable without imposing a new display constraint', async () => {
    const f = await fixture();
    const labels = ['', '\n', 'x'.repeat(100_000)];
    f.rows.set('todo.old', { value: { ...predecessor, labels }, version: 1 });
    try {
      const scan = await f.scan();
      expect(scan).toMatchObject({ kind: 'complete', observations: [{ snapshot: { labels } }, {}] });
      if (scan.kind !== 'complete' || scan.observations[0]?.kind !== 'present') throw new Error('Expected present task');
      const snapshot = scan.observations[0].snapshot;
      expect(snapshot.labelColors).toEqual(labels.map(name => ({ name, colorToken: 'secondaryText' })));
      expect(f.rows.get('todo.old')?.value).toEqual({ ...predecessor, labels });
    } finally { await f.kit.dispose(); }
  });

  it('keeps a 0.2 item readable and projects neutral labels without a catalog', async () => {
    expect(TodoItemV1StoredSchema.parse(predecessor)).toEqual(predecessor);
    const f = await fixture();
    try {
      expect(await f.detail()).toMatchObject({ kind: 'present', snapshot: {
        labelColors: [{ name: 'bug', colorToken: 'secondaryText' }],
      } });
    } finally { await f.kit.dispose(); }
  });

  it('sets and clears one Account label colour in every list/board/detail projection without item writes or per-row reads', async () => {
    const f = await fixture();
    try {
      const original = structuredClone([...f.rows]);
      expect(await f.execute('tasks.internal.labels.setColor', { scope, name: 'bug', colorToken: 'success' }))
        .toMatchObject({ status: 'applied', labelCatalog: [{ name: 'bug', colorToken: 'success' }] });
      for (const [key, row] of original) expect(f.rows.get(key)).toEqual(row);
      f.reads.length = 0;
      const list = InternalTaskListOutputSchema.parse(await f.execute('tasks.internal.list', {}));
      expect(list).toMatchObject({ status: 'ok', todos: [
        { labelColors: [{ name: 'bug', colorToken: 'success' }] },
        { labelColors: [{ name: 'bug', colorToken: 'success' }, { name: 'docs', colorToken: 'secondaryText' }] },
      ] });
      expect(f.reads.filter(key => key === 'task-label-colours.v1')).toHaveLength(1);
      const scan = await f.scan();
      expect(scan).toMatchObject({ kind: 'complete', observations: [
        { snapshot: { labelColors: [{ name: 'bug', colorToken: 'success' }] } },
        { snapshot: { labelColors: [{ name: 'bug', colorToken: 'success' }, { name: 'docs', colorToken: 'secondaryText' }] } },
      ] });
      expect(await f.detail()).toMatchObject({ kind: 'present', snapshot: { labelColors: [{ name: 'bug', colorToken: 'success' }] } });
      expect(await f.execute('tasks.internal.labels.clearColor', { scope, name: 'bug' }))
        .toMatchObject({ status: 'applied', labelCatalog: [] });
      expect(await f.detail()).toMatchObject({ kind: 'present', snapshot: { labelColors: [{ name: 'bug', colorToken: 'secondaryText' }] } });
      expect(await f.execute('tasks.internal.labels.setColor', { scope: { ...scope, accountId: 'other' }, name: 'bug', colorToken: 'success' }))
        .toMatchObject({ status: 'refused', reason: 'task_scope_mismatch' });
      expect(await f.execute('tasks.internal.labels.setColor', { scope, name: 'bug', colorToken: '#ffffff' }))
        .toMatchObject({ status: 'failed' });
    } finally { await f.kit.dispose(); }
  });
});

describe('Task automation subject picker', () => {
  it('offers the Task label event with the native Task operand and filterable membership', async () => {
    const f = await fixture();
    try {
      const event = PLUGIN_MANIFEST.contributes.events?.find(event => event.id === 'task-labeled');
      expect(event).toMatchObject({ kind: 'event', automation: {
        eligible: true, subjects: [{ kind: 'plugin', subjectKindId: 'task', identityField: 'task' }],
      } });
      const setup = PLUGIN_MANIFEST.contributes.actions.find(action => action.id === 'task-labeled/setup');
      expect(setup?.inputHints?.fields).toEqual(expect.arrayContaining([
        expect.objectContaining({ path: 'serverId', widget: 'select', inputType: { hostType: 'homeId' } }),
      ]));
      await expect(f.kit.invokeAction('task-labeled/setup', { v: 1, serverId: scope.serverId })).resolves.toMatchObject({
        v: 1, sourceContractVersion: 1, sourceConfig: { v: 1, serverId: scope.serverId, observingSince: expect.any(Number) },
      });
    } finally { await f.kit.dispose(); }
  });
  it('lists the authenticated Task inventory through the declared D13 Action', async () => {
    const f = await fixture();
    try {
      f.rows.set('todo.other', { value: { ...predecessor, id: 'other', title: 'Another task' }, version: 1 });
      const task = PLUGIN_MANIFEST.contributes.subjectKinds?.find(kind => kind.id === 'task');
      expect(task?.listAction).toBeDefined();
      const first = await f.kit.invokeAction(task!.listAction, { query: 'TASK', limit: 1 });
      expect(first).toEqual({ items: [{ label: 'Another task', identity: { ownerAccountId: scope.accountId, taskId: 'other' } }], nextCursor: expect.any(String) });
      if (!first || typeof first !== 'object' || !('nextCursor' in first)) throw new Error('Expected a Task page cursor');
      expect(await f.kit.invokeAction(task!.listAction, { query: 'TASK', limit: 1, cursor: first.nextCursor })).toEqual({
        items: [{ label: 'Existing task', identity: { ownerAccountId: scope.accountId, taskId: 'old' } }], nextCursor: null,
      });
    } finally { await f.kit.dispose(); }
  });
});
