import { describe, expect, it } from 'vitest';
import { createTaskResourceClientV1, type TaskResourceClientOptionsV1 } from './taskResourceClientV1.js';
import { InternalTaskListInputSchema } from '../actions/internalTaskActions.js';
import { createTodoItemV1 } from './todoSessionLinkV1.js';
import { executeInternalTaskAction } from './todoActionOperationsV1.js';
import { TODO_LABEL_CATALOG_KEY_V1 } from './todoLabelColoursV1.js';
import { encodeBase64 } from '../crypto/base64.js';
import { INTERNAL_TASK_SOURCE_V1, internalTaskLocalRefV1 } from '../tasks/entryRefV1.js';
import { SESSION_DATA_KEY_ENVELOPE_BYTES_V1 } from '../sessions/encryption/sessionDataKeyEnvelopes.js';

describe('Task resource selected reads', () => {
  it.each([true, false])('lists children only when the parent is readable and retains unreadable coverage (readable=%s)', async parentReadable => {
    const parent = { ownerAccountId: 'owner', taskId: 'parent' };
    const todos = new Map<string, ReturnType<typeof createTodoItemV1>>([
      ['child', { ...createTodoItemV1({ id: 'child', title: 'Child' }, 1), parentId: parent.taskId }],
      ['others-child', { ...createTodoItemV1({ id: 'others-child', title: 'Foreign child' }, 1), parentId: parent.taskId }],
      ...Array.from({ length: 998 }, (_, index) => {
        const id = `unrelated-${index}`;
        return [id, createTodoItemV1({ id, title: 'Unrelated' }, 1)] as const;
      }),
    ]);
    const envelope = encodeBase64(new Uint8Array(SESSION_DATA_KEY_ENVELOPE_BYTES_V1));
    if (parentReadable) todos.set(parent.taskId, createTodoItemV1({ id: parent.taskId, title: 'Phase' }, 1));
    const tasks = Array.from(todos.keys(), taskId => ({
      ownerAccountId: taskId === 'others-child' ? 'other' : 'owner', taskId,
      content: { t: 'encrypted', k: 'task', c: taskId }, version: 1, access: 'view',
      encryptionMode: 'e2ee', encryptedDataKey: envelope,
    }));
    const unavailableTasks = ['owner', 'other'].map(ownerAccountId => ({
      ownerAccountId, taskId: 'unreadable', error: 'task_content_unavailable', reason: 'recipient_key_pending',
    }));
    const opened: string[] = [];
    const reads: string[] = [];
    const result = await executeInternalTaskAction({
      actionId: 'tasks.internal.list', input: { parent }, scope: { serverId: 'home', accountId: 'reader' },
      createId: () => 'unused', requireCurrent() {},
      port: {
        read: async key => { reads.push(key); return { value: null, version: 0 }; },
        list: async () => { throw new Error('The resource Action owns this inventory'); },
        mutate: async () => { throw new Error('A read must not write'); },
      },
      resources: {
        accountId: 'reader', requireCurrent() {},
        request: async ({ path }) => new URL(path, 'http://home').searchParams.has('selection')
          ? { status: 200, body: { tasks: tasks.filter(task => task.taskId === parent.taskId), selectionApplied: true } }
          : { status: 200, body: { tasks, unavailableTasks } },
        crypto: {
          randomBytes: () => new Uint8Array(32), openKey: async () => new Uint8Array(32),
          open: async taskId => { opened.push(taskId); return todos.get(taskId); },
          openAccount: async () => { throw new Error('The caller opens shared E2EE Tasks with a resource key'); },
          seal: async () => { throw new Error('A read must not seal'); },
          sealAccount: async () => { throw new Error('A read must not seal'); },
        },
      },
    });
    expect(result).toMatchObject({ status: 'ok',
      todos: parentReadable ? [{ id: 'child', ownerAccountId: 'owner', parentId: parent.taskId }] : [],
      unavailableTasks: [unavailableTasks[0]] });
    expect(opened).toHaveLength(parentReadable ? 1_000 : 999);
    expect(opened).not.toContain('others-child');
    expect(reads).toEqual([TODO_LABEL_CATALOG_KEY_V1]);
  });

  it('reports incomplete shared descendants without identifying hidden or unopened rows', async () => {
    const descendantsOf = { ownerAccountId: 'owner', taskId: 'job' };
    const task = (id: string, fields: Partial<Parameters<typeof createTodoItemV1>[0]> = {}, ownerAccountId = 'owner') => ({
      ownerAccountId, taskId: id, version: 1, access: 'view', encryptionMode: 'plain', encryptedDataKey: null,
      content: { t: 'plain', v: createTodoItemV1({ id, title: id, ...fields }, 1) },
    });
    const tasks = [
      task('job', { group: true }),
      task('phase', { group: true, parentId: 'job' }),
      task('free', { parentId: 'phase', blockedBy: [{
        source: INTERNAL_TASK_SOURCE_V1, ...internalTaskLocalRefV1('foreign-prerequisite', 'other-owner'),
      }] }),
      task('foreign-prerequisite', { state: 'completed' }, 'other-owner'),
      task('known-child-with-hidden-parent', { parentId: 'private-phase' }),
      task('other-owner-child', { parentId: 'phase' }, 'other-owner'),
    ];
    const unavailableTasks = [{ ownerAccountId: 'owner', taskId: 'unopened', error: 'task_content_unavailable', reason: 'recipient_key_pending' }];
    const paths: string[] = [];
    const list = (taskId: string) => executeInternalTaskAction({
      actionId: 'tasks.internal.list', input: { descendantsOf: { ...descendantsOf, taskId }, ready: true },
      scope: { serverId: 'home', accountId: 'reader' }, createId: () => 'unused', requireCurrent() {},
      port: {
        read: async () => ({ value: null, version: 0 }),
        list: async () => { throw new Error('The resource Action owns this inventory'); },
        mutate: async () => { throw new Error('A read must not write'); },
      },
      resources: {
        accountId: 'reader', requireCurrent() {},
        request: async ({ path }) => {
          paths.push(path);
          return { status: 200, body: { tasks, unavailableTasks } };
        },
        crypto: {
          randomBytes: () => new Uint8Array(32),
          openKey: async () => null, open: async () => null, openAccount: async () => null,
          seal: async () => { throw new Error('A read must not seal'); },
          sealAccount: async () => { throw new Error('A read must not seal'); },
        },
      },
    });
    const result = await list('job');
    expect(result).toMatchObject({ status: 'ok', descendantsOf: { ...descendantsOf, complete: false }, todos: [{ id: 'free', ownerAccountId: 'owner' }] });
    expect(result).not.toHaveProperty('unavailableTasks');
    expect(result).not.toHaveProperty('notReadyTasks');
    expect(paths).toEqual(['/v1/tasks']);
    for (const inaccessible of ['private-phase', 'unopened', 'not-there']) {
      expect(await list(inaccessible)).toEqual({ status: 'unavailable' });
    }
  });

  it('uses only Tasks admitted to this reader for job state and shares the progress coverage rule', async () => {
    const job = createTodoItemV1({ id: 'job', title: 'Build', group: true }, 1);
    const child = createTodoItemV1({ id: 'child', title: 'Visible', parentId: job.id, state: 'completed' }, 1);
    const privateTask = createTodoItemV1({ id: 'private', title: 'Private', parentId: job.id, state: 'completed' }, 1);
    const read = async (accountId: string, admitted: typeof job[]) => {
      const inventoryRequests: string[] = [];
      const result = await executeInternalTaskAction({
        actionId: 'tasks.internal.read', input: { ownerAccountId: 'owner', taskId: 'job' },
        scope: { serverId: 'home', accountId }, createId: () => 'unused', requireCurrent() {},
        port: {
          read: async () => ({ value: null, version: 0 }),
          list: async () => { throw new Error('Use the resource inventory'); },
          mutate: async () => { throw new Error('A read must not write'); },
        },
        resources: {
          accountId, requireCurrent() {},
          request: async ({ path }) => {
            if (path === '/v1/tasks') inventoryRequests.push(path);
            const resource = (todo: typeof job) => ({ ownerAccountId: 'owner', taskId: todo.id, version: 1,
              access: accountId === 'owner' ? 'owner' : 'view', encryptionMode: 'plain', encryptedDataKey: null,
              content: { t: 'plain', v: todo } });
            return { status: 200, body: path === '/v1/tasks' ? { tasks: admitted.map(resource) } : resource(job) };
          },
          crypto: {
            randomBytes: () => new Uint8Array(32), openKey: async () => null, open: async () => null, openAccount: async () => null,
            seal: async () => { throw new Error('A read must not seal'); },
            sealAccount: async () => { throw new Error('A read must not seal'); },
          },
        },
      });
      expect(inventoryRequests).toEqual(['/v1/tasks']);
      return result;
    };
    expect(await read('owner', [job, child, privateTask])).toMatchObject({ todo: { state: 'completed' } });
    expect(await read('viewer', [job, child])).toMatchObject({ todo: { state: 'started' } });
    expect(await read('only-job', [job])).toMatchObject({ todo: { state: 'unstarted' } });
  });

  it('selects exact owner-qualified ids before opening bodies in a 1,000-Task Account', async () => {
    const tasks = Array.from({ length: 1_000 }, (_, index) => ({ ownerAccountId: 'owner', taskId: `task-${index}`,
      content: { t: 'encrypted', c: String(index) }, version: 1, access: 'owner', encryptionMode: 'e2ee', encryptedDataKey: null }));
    const opened: string[] = [];
    const paths: string[] = [];
    const selection = { kind: 'ids', tasks: [{ ownerAccountId: 'owner', taskId: 'task-17' }] };
    const crypto: TaskResourceClientOptionsV1['crypto'] = {
      randomBytes: () => new Uint8Array(32), openKey: async () => null,
      seal: async () => { throw new Error('Read must not seal'); }, sealAccount: async () => { throw new Error('Read must not seal'); },
      open: async () => { throw new Error('Account ciphertext uses Account crypto'); },
      openAccount: async ciphertext => { opened.push(ciphertext); return { value: createTodoItemV1({ id: `task-${ciphertext}`, title: 'Selected' }, 1) }; },
    };
    const client = createTaskResourceClientV1({ accountId: 'owner', requireCurrent() {}, crypto,
      request: async request => { paths.push(request.path);
        const applied = new URL(request.path, 'http://home').searchParams.has('selection');
        return { status: 200, body: { tasks: applied ? [tasks[17]] : tasks, ...(applied ? { selectionApplied: true } : {}) } };
      },
    });
    const input = InternalTaskListInputSchema.parse({ selection });
    expect((await client.list(input)).tasks.map(task => task.todo.id)).toEqual(['task-17']);
    expect(paths).toHaveLength(1);
    expect(opened).toEqual(['17']);
    // The supported old-server shape contains no selection acknowledgement.
    // It must fail before any unrelated ciphertext can be opened.
    const oldServer = createTaskResourceClientV1({ accountId: 'owner', requireCurrent() {}, crypto,
      request: async () => ({ status: 200, body: { tasks } }),
    });
    await expect(oldServer.list(input)).rejects.toMatchObject({ code: 'task_selection_unsupported', outcome: 'failed' });
    expect(opened).toEqual(['17']);
    // Omission preserves the incumbent list contract with older servers.
    expect((await oldServer.list()).tasks).toHaveLength(1_000);
    expect(opened).toHaveLength(1_001);
  });

  it.each([true, false])('reads only the blockers of an exact Task to say whether it is blocked (readable=%s)', async readable => {
    const todos = new Map([
      ['task', createTodoItemV1({ id: 'task', title: 'Waits', blockedBy: ['blocker'] }, 1)],
      ['blocker', createTodoItemV1({ id: 'blocker', title: 'Open' }, 1)],
    ]);
    const resource = (taskId: string) => ({ ownerAccountId: 'owner', taskId, content: { t: 'encrypted', c: taskId },
      version: 1, access: 'owner', encryptionMode: 'e2ee', encryptedDataKey: null });
    const opened: string[] = [];
    const result = await executeInternalTaskAction({
      actionId: 'tasks.internal.read', input: { taskId: 'task' }, scope: { serverId: 'home', accountId: 'owner' },
      createId: () => 'unused', requireCurrent() {},
      port: {
        read: async () => ({ value: null, version: 0 }),
        list: async () => { throw new Error('The resource Action owns this inventory'); },
        mutate: async () => { throw new Error('A read must not write'); },
      },
      resources: {
        accountId: 'owner', requireCurrent() {},
        request: async request => new URL(request.path, 'http://home').searchParams.has('selection')
          ? readable ? { status: 200, body: { tasks: [resource('blocker')], selectionApplied: true } } : { status: 503, body: null }
          : { status: 200, body: resource('task') },
        crypto: {
          randomBytes: () => new Uint8Array(32), openKey: async () => null,
          open: async () => { throw new Error('Account ciphertext uses Account crypto'); },
          openAccount: async ciphertext => { opened.push(ciphertext); return { value: todos.get(ciphertext) }; },
          seal: async () => { throw new Error('A read must not seal'); },
          sealAccount: async () => { throw new Error('A read must not seal'); },
        },
      },
    });
    expect(result).toMatchObject({ status: 'applied', todo: { id: 'task',
      readiness: { ready: false, reason: readable ? 'blocker_not_terminal' : 'blocker_unreadable' } } });
    expect(opened).toEqual(readable ? ['task', 'blocker'] : ['task']);
  });
});
