import { describe, expect, it } from 'vitest';

import { InternalTaskReadOutputSchema, type InternalTaskActionId } from '../actions/internalTaskActions.js';
import { executeInternalTaskAction } from './todoActionOperationsV1.js';
import type { TaskResourceClientOptionsV1 } from './taskResourceClientV1.js';
import { TaskResourceDeleteRequestV1Schema } from './taskResourceV1.js';
import { createTodoItemV1, TodoItemV1StoredSchema, type TodoItemV1 } from './todoSessionLinkV1.js';

const scope = { serverId: 'home', accountId: 'owner' };
const resource = (id: string, fields: Partial<TodoItemV1> = {}) => ({
  taskId: id, ownerAccountId: scope.accountId, version: 1, access: 'owner' as const,
  encryptionMode: 'plain' as const, encryptedDataKey: null,
  content: { t: 'plain' as const, v: {
    ...createTodoItemV1({ id, title: id }, 1), ...fields,
  } },
});

function taskActions(request: TaskResourceClientOptionsV1['request']) {
  return (actionId: InternalTaskActionId, input: unknown, accountId = scope.accountId, claimant?: { sessionId: string }) =>
    executeInternalTaskAction({
      actionId, input, claimant, scope: { ...scope, accountId }, requireCurrent() {}, createId: () => 'unused',
      port: { read: async () => ({ value: null, version: -1 }), async list() { throw new Error('Unexpected KV inventory'); },
        async mutate() { throw new Error('Unexpected KV mutation'); } },
      resources: {
        accountId, requireCurrent() {},
        request,
        crypto: {
          randomBytes() { throw new Error('Unexpected encrypted Task'); },
          async sealAccount() { throw new Error('Unexpected encrypted Task'); },
          async openKey() { throw new Error('Unexpected encrypted Task'); },
          async open() { throw new Error('Unexpected encrypted Task'); },
          async seal() { throw new Error('Unexpected encrypted Task'); },
          async openAccount() { throw new Error('Unexpected encrypted Task'); },
        },
      },
    });
}

describe('Task graph preview and confirmed deletion', () => {
  it('uses the exact read to preview and sends only the reviewed versions to the atomic writer', async () => {
    const parent = resource('parent', { title: 'Original job' });
    const destination = resource('elsewhere', { title: 'Destination job' });
    const phase = resource('phase', { group: true, parentId: parent.taskId });
    const child = resource('child', { parentId: 'phase' });
    const leaf = resource('leaf', { parentId: 'child' });
    const requests: { path: string; method: string; body?: unknown }[] = [];
    const run = taskActions(async request => {
      requests.push(request);
      if (request.method === 'DELETE') return { status: 200, body: { deleted: true } };
      return { status: 200, body: request.path === '/v1/tasks' ? { tasks: [parent, destination, phase, child, leaf] } : phase };
    });
    const read = async (preview: unknown) => InternalTaskReadOutputSchema.parse(
      await run('tasks.internal.read', { taskId: phase.taskId, preview }),
    );
    expect(await run('tasks.internal.read', { ownerAccountId: scope.accountId, taskId: phase.taskId,
      preview: { kind: 'delete' } }, 'editor')).toEqual({ status: 'refused', reason: 'task_not_found' });
    expect(requests).toEqual([]);
    expect(await read({ kind: 'move', parentId: destination.taskId })).toMatchObject({ status: 'applied',
      preview: { children: 2, group: true, parent: { taskId: destination.taskId, title: 'Destination job' } } });
    const reviewed = await read({ kind: 'delete' });
    expect(reviewed).toMatchObject({ status: 'applied', preview: { children: 1, released: [], group: true,
      parent: { taskId: parent.taskId, title: 'Original job' } } });
    if (reviewed.status !== 'applied' || !('preview' in reviewed) || !reviewed.preview) throw new Error('Missing deletion preview');
    const confirm = (expected: NonNullable<typeof reviewed.preview>) => run('tasks.internal.delete', { taskId: phase.taskId, expected });
    requests.length = 0;
    expect(await confirm({ ...reviewed.preview, children: 0 })).toEqual({ status: 'refused', reason: 'task_graph_changed' });
    expect(requests.map(({ method, path }) => [method, path])).toEqual([['GET', '/v1/tasks']]);
    parent.content.v.title = 'Renamed job';
    parent.version++;
    requests.length = 0;
    expect(await confirm(reviewed.preview)).toEqual({ status: 'refused', reason: 'task_graph_changed' });
    expect(requests.map(({ method, path }) => [method, path])).toEqual([['GET', '/v1/tasks']]);
    const renamed = await read({ kind: 'delete' });
    if (renamed.status !== 'applied' || !('preview' in renamed) || !renamed.preview) throw new Error('Missing renamed parent preview');
    child.version++;
    requests.length = 0;
    expect(await confirm(renamed.preview)).toEqual({ status: 'refused', reason: 'task_graph_changed' });
    expect(requests.map(({ method, path }) => [method, path])).toEqual([['GET', '/v1/tasks']]);
    const refreshed = await read({ kind: 'delete' });
    if (refreshed.status !== 'applied' || !('preview' in refreshed) || !refreshed.preview) throw new Error('Missing refreshed deletion preview');
    requests.length = 0;
    expect(await confirm(refreshed.preview)).toMatchObject({ status: 'deleted', taskId: phase.taskId });
    const reparented = { ...child.content.v, parentId: parent.taskId };
    expect(requests).toEqual([
      { method: 'GET', path: '/v1/tasks' },
      { method: 'DELETE', path: '/v1/tasks/owner/phase/delete', body: { expectedVersion: 1, changes: [
        { taskId: child.taskId, expectedVersion: child.version, content: { t: 'plain', v: reparented } },
      ] } },
    ]);
  });

  it.each([
    { prerequisite: 'finished Task', group: false, finished: true },
    { prerequisite: 'finished phase', group: true, finished: true },
    { prerequisite: 'unfinished Task', group: false, finished: false },
    { prerequisite: 'unfinished phase', group: true, finished: false },
  ])('keeps an active claim through deletion with a private $prerequisite', async ({ group, finished }) => {
    const phase = resource('phase', { group: true });
    const child = resource('child', { parentId: 'phase' });
    const prerequisite = resource('prerequisite', group ? { group: true, done: !finished } : { done: finished });
    const prerequisiteChild = resource('prerequisiteChild', { parentId: prerequisite.taskId, done: finished });
    const rows = new Map([phase, child, resource('queued', { parentId: 'child' }), prerequisite,
      ...(group ? [prerequisiteChild] : [])].map(row => [row.taskId, row]));
    const editor = 'editor';
    const visible = (accountId: string, taskId: string) => accountId === scope.accountId || taskId === child.taskId;
    const runFor = (accountId: string) => {
      const run = taskActions(async request => {
        if (request.method === 'DELETE') {
          if (accountId !== scope.accountId) throw new Error('Only the owner can delete the phase');
          for (const change of TaskResourceDeleteRequestV1Schema.parse(request.body).changes) {
            const row = rows.get(change.taskId)!;
            if (change.content.t !== 'plain') throw new Error('Expected Plain Task');
            row.content.v = TodoItemV1StoredSchema.parse(change.content.v);
            row.version++;
          }
          rows.delete(phase.taskId);
          return { status: 200, body: { deleted: true } };
        }
        const access = accountId === scope.accountId ? 'owner' : 'edit';
        if (request.path === '/v1/tasks' || request.path.startsWith('/v1/tasks?')) {
          const query = new URL(request.path, 'https://tasks.example').searchParams.get('selection');
          const selection: { tasks?: { taskId: string }[] } = query ? JSON.parse(query) : {};
          const tasks = [...rows.values()].filter(row => visible(accountId, row.taskId)
            && (!selection.tasks || selection.tasks.some(address => address.taskId === row.taskId)));
          return { status: 200, body: { tasks: tasks.map(row => ({ ...row, access })), selectionApplied: true } };
        }
        const row = rows.get(request.path.split('/').at(-1)!);
        if (!row || !visible(accountId, row.taskId)) return { status: 404, body: { error: 'task_not_found' } };
        if (request.method === 'PUT') {
          const { expectedVersion, content } = request.body as { expectedVersion: number; content: typeof row.content };
          if (row.version !== expectedVersion) return { status: 409, body: { error: 'task_version_conflict' } };
          row.content = content;
          row.version++;
        }
        return { status: 200, body: { ...row, access } };
      });
      return (actionId: InternalTaskActionId, input: unknown, claimant?: { sessionId: string }) =>
        run(actionId, input, accountId, claimant);
    };
    const run = runFor(scope.accountId);
    const runAsEditor = runFor(editor);
    const worker = { sessionId: 'worker' };
    const transition = (state: string, kind: string, actor = runAsEditor) => actor('tasks.internal.transition', {
      ownerAccountId: scope.accountId, taskId: child.taskId, expectedVersion: child.version, state, claim: { kind },
    }, worker);
    expect(await transition('started', 'take')).toMatchObject({ status: 'applied', todo: { attemptBinding: worker } });
    // A concurrent edit adds the phase prerequisite after the child has been taken.
    phase.content.v.blockedBy = ['prerequisite'];
    phase.version++;
    const reviewed = InternalTaskReadOutputSchema.parse(await run('tasks.internal.read', { taskId: 'phase', preview: { kind: 'delete' } }));
    if (reviewed.status !== 'applied' || !('preview' in reviewed) || !reviewed.preview) throw new Error('Missing deletion preview');
    expect(reviewed.preview.released).toEqual([]);
    expect(await run('tasks.internal.delete', { taskId: 'phase', expected: reviewed.preview })).toMatchObject({ status: 'deleted' });
    expect(await run('tasks.internal.read', { taskId: 'child' })).toMatchObject({
      status: 'applied', todo: { state: 'started', attemptBinding: worker },
    });
    expect(await transition('unstarted', 'release')).toMatchObject({ status: 'applied' });
    expect(rows.get('queued')?.content.v.blockedBy).toBeUndefined();
    const readiness = await runAsEditor('tasks.internal.read', { ownerAccountId: scope.accountId, taskId: child.taskId });
    if (finished) {
      expect(readiness).toMatchObject({ status: 'applied', todo: { readiness: { ready: true } } });
      expect(await transition('started', 'take')).toMatchObject({ status: 'applied', todo: { attemptBinding: worker } });
      return;
    }
    expect(readiness).toMatchObject({ status: 'applied', todo: { readiness: { ready: false, reason: 'blocker_unreadable' } } });
    expect(await transition('started', 'take')).toEqual({ status: 'refused', reason: 'task_not_ready' });
    expect(await transition('started', 'take', run)).toEqual({ status: 'refused', reason: 'task_not_ready' });
    const completion = group ? prerequisiteChild : prerequisite;
    completion.content.v.done = true;
    completion.version++;
    expect(await transition('started', 'take', run)).toMatchObject({ status: 'applied', todo: { attemptBinding: worker } });
  });

  it('reports a submitted row conflict without a confirmation preview', async () => {
    const target = resource('target');
    const child = resource('child', { parentId: target.taskId });
    const run = taskActions(async request => {
      if (request.method === 'DELETE') return { status: 409, body: { error: 'task_version_conflict' } };
      return { status: 200, body: { tasks: [target, child], selectionApplied: true } };
    });
    expect(await run('tasks.internal.delete', { taskId: target.taskId })).toEqual({
      status: 'refused', reason: 'task_graph_changed',
    });
  });

  it.each([
    { description: 'ordinary Task with an unrelated unreadable row', group: false, child: false, accepted: true, hiddenWait: false },
    { description: 'ordinary Task with an opaque waiter', group: false, child: false, accepted: true, hiddenWait: true },
    { description: 'group without readable children', group: true, child: false, accepted: false },
    { description: 'ordinary Task with a readable child', group: false, child: true, accepted: false },
    { description: 'ordinary Task with a readable waiter', group: false, child: false, waiter: true, accepted: false },
  ])('handles deletion of $description when another Task cannot be opened', async ({ group, child, waiter, accepted, hiddenWait }) => {
    const target = resource('target', group ? { group: true } : {});
    const readableChild = resource('child', { parentId: target.taskId });
    const readableWaiter = resource('waiter', { blockedBy: [target.taskId] });
    const hidden = resource('hidden', hiddenWait ? { blockedBy: [target.taskId] } : {});
    const unavailable = { ownerAccountId: scope.accountId, taskId: hidden.taskId,
      error: 'task_content_unavailable', reason: 'task_content_invalid' };
    let targetExists = true;
    const writes: unknown[] = [];
    const inventory = () => [...(targetExists ? [target] : []), ...(child ? [readableChild] : []),
      ...(waiter ? [readableWaiter] : [])];
    const run = taskActions(async request => {
      if (request.method === 'DELETE') {
        writes.push(request.body);
        targetExists = false;
        return { status: 200, body: { deleted: true } };
      }
      if (request.path === '/v1/tasks' || request.path.startsWith('/v1/tasks?')) {
        return { status: 200, body: { tasks: inventory(), unavailableTasks: [unavailable], selectionApplied: true } };
      }
      return { status: 200, body: request.path.endsWith('/hidden') ? hidden : target };
    });
    const reviewed = InternalTaskReadOutputSchema.parse(await run('tasks.internal.read', {
      taskId: target.taskId, preview: { kind: 'delete' },
    }));
    expect(reviewed).toMatchObject({ status: 'applied', preview: { incomplete: true, children: Number(child) } });
    if (reviewed.status !== 'applied' || !('preview' in reviewed) || !reviewed.preview) throw new Error('Missing deletion preview');
    expect(reviewed.preview).not.toHaveProperty('parent');
    if (!group) expect(reviewed.preview).not.toHaveProperty('group');
    const result = await run('tasks.internal.delete', { taskId: target.taskId, expected: reviewed.preview });
    if (!accepted) {
      expect(result).toEqual({ status: 'refused', reason: 'task_content_unavailable' });
      expect(writes).toEqual([]);
      return;
    }
    expect(result).toMatchObject({ status: 'deleted', taskId: target.taskId });
    expect(writes).toEqual([{ expectedVersion: target.version, changes: [] }]);
    const reopened = await run('tasks.internal.read', { taskId: hidden.taskId });
    const readiness = hiddenWait ? { ready: false, reason: 'blocker_unreadable' } : { ready: true };
    expect(reopened).toMatchObject({ status: 'applied', todo: { readiness } });
  });
});
