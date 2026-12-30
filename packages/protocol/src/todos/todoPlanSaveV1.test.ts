import { describe, expect, it } from 'vitest';
import { InternalTaskCreateOutputSchema, InternalTaskReadOutputSchema } from '../actions/internalTaskActions.js';
import type { TaskResourceClientOptionsV1 } from './taskResourceClientV1.js';
import { executeInternalTaskAction, type AccountJsonKvCollectionPort, type AccountJsonKvMutation } from './todoActionOperationsV1.js';
import { createTodoItemV1, type TodoItemV1 } from './todoSessionLinkV1.js';

type PlanTask = { id: string; title: string; details?: string; blockedBy?: string[]; baseFromTaskId?: string };
const scope = { serverId: 'home', accountId: 'owner' };
const source = { kind: 'plan_run', id: 'run' };
const plan = (prefix: string, change: Partial<PlanTask> = {}): PlanTask[] => [
  { id: `${prefix}-build`, title: 'Build', details: 'Write the change' },
  { id: `${prefix}-review`, title: 'Review', blockedBy: [`${prefix}-build`], baseFromTaskId: `${prefix}-build`, ...change },
  { id: `${prefix}-verify`, title: 'Verify', blockedBy: [`${prefix}-build`, `${prefix}-review`] },
];

/**
 * An Account's rows as its Home serves them: a deleted row reads like one that never was, and a refused
 * write names one row of its conflict (apps/server kvGet, kvBulkGet and readUserKvMutationConflict).
 */
function planHome(options: { ownKey?: Set<string> } = {}) {
  const rows = new Map<string, { key: string; value: unknown; version: number }>();
  const writes: (readonly AccountJsonKvMutation[])[] = [];
  const home = { rows, writes, lookUps: 0, dropReply: false, beforeWrite: undefined as undefined | (() => Promise<void> | void) };
  const serve = (key: string) => {
    if (options.ownKey?.has(key)) throw new Error('account_kv_content_unreadable');
    const row = rows.get(key);
    return row && row.value !== null ? row : { value: null, version: -1 };
  };
  const port: AccountJsonKvCollectionPort = {
    read: async key => serve(key),
    readMany: async keys => { home.lookUps++; return new Map(keys.map(key => [key, serve(key)])); },
    list: async () => [...rows.values()].filter(row => row.value !== null),
    mutate: async mutations => {
      const before = home.beforeWrite;
      home.beforeWrite = undefined;
      await before?.();
      writes.push(mutations);
      const conflict = [...mutations].sort((a, b) => a.key < b.key ? -1 : 1)
        .find(row => row.version !== (rows.get(row.key)?.version ?? -1));
      if (conflict) return { success: false, errors: [rows.get(conflict.key) ?? { key: conflict.key, value: null, version: -1 }] };
      for (const row of mutations) rows.set(row.key, { ...row, value: structuredClone(row.value), version: row.version + 1 });
      if (home.dropReply) { home.dropReply = false; throw new Error('connection lost'); }
      return { success: true, results: mutations.map(row => ({ key: row.key, version: row.version + 1 })) };
    },
  };
  const resources: TaskResourceClientOptionsV1 | undefined = options.ownKey && {
    accountId: scope.accountId, requireCurrent() {},
    request: async ({ path }) => {
      home.lookUps++;
      const selection = JSON.parse(new URL(path, 'http://home').searchParams.get('selection')!) as { tasks: { taskId: string }[] };
      return { status: 200, body: { selectionApplied: true, tasks: selection.tasks.flatMap(({ taskId }) => {
        const row = rows.get(`todo.${taskId}`);
        return !row || row.value === null ? [] : [{ ownerAccountId: scope.accountId, taskId, version: row.version, access: 'owner',
          encryptionMode: 'plain', encryptedDataKey: null, content: { t: 'plain', v: row.value } }];
      }) } };
    },
    // Encryption is outside this test: the rows are plain.
    crypto: { randomBytes: length => new Uint8Array(length), openAccount: async () => { throw new Error('plain'); },
      sealAccount: async () => { throw new Error('plain'); }, openKey: async () => null,
      open: async () => { throw new Error('plain'); }, seal: async () => { throw new Error('plain'); } },
  };
  const run = (actionId: Parameters<typeof executeInternalTaskAction>[0]['actionId'], input: unknown) => executeInternalTaskAction({
    actionId, input, scope, port, resources, requireCurrent() {}, createId: () => 'unused', claimant: { sessionId: 'worker' },
  });
  const input = (tasks: PlanTask[], fields: Record<string, unknown> = {}) => ({ plan: { source, sessionId: 'lead', tasks, ...fields } });
  const save = async (tasks: PlanTask[], fields?: Record<string, unknown>) =>
    InternalTaskCreateOutputSchema.parse(await run('tasks.internal.create', input(tasks, fields)));
  const check = async (tasks: PlanTask[], fields?: Record<string, unknown>) =>
    InternalTaskReadOutputSchema.parse(await run('tasks.internal.read', input(tasks, fields)));
  const saved = async (tasks: PlanTask[], fields?: Record<string, unknown>) => {
    const result = await save(tasks, fields);
    if (result.status !== 'plan_applied') throw new Error(JSON.stringify(result));
    return result;
  };
  const remove = (id: string) => {
    const row = rows.get(`todo.${id}`)!;
    rows.set(row.key, { ...row, value: null, version: row.version + 1 });
  };
  const todo = (id: string) => rows.get(`todo.${id}`)!.value as TodoItemV1;
  return Object.assign(home, { port, run, save, check, saved, remove, todo });
}

describe('Saving a proposed plan', () => {
  it('writes the job, its Tasks and their order at once, and finds them again after a lost reply', async () => {
    const home = planHome();
    home.dropReply = true;
    expect(await home.save(plan('first'), { title: 'Move to Postgres' })).toMatchObject({ status: 'uncertain' });
    const found = await home.check(plan('second'));
    expect(found).toMatchObject({ status: 'plan_applied',
      tasks: [{ planTaskId: 'second-build' }, { planTaskId: 'second-review' }, { planTaskId: 'second-verify' }] });
    expect(await home.save(plan('third'))).toEqual({ ...found,
      tasks: plan('third').map(({ id }, index) => ({ ...(found as { tasks: object[] }).tasks[index], planTaskId: id })) });
    expect(home.writes).toHaveLength(1);

    const { jobTaskId, tasks } = await home.saved(plan('fourth'));
    const [build, review, verify] = tasks.map(task => task.taskId);
    expect(new Set([jobTaskId, build, review, verify]).size).toBe(4);
    expect(home.todo(jobTaskId!)).toMatchObject({ title: 'Move to Postgres', group: true, createdBy: 'owner' });
    expect(home.todo(build!)).toMatchObject({ title: 'Build', notes: 'Write the change', parentId: jobTaskId });
    expect(home.todo(review!)).toMatchObject({ parentId: jobTaskId, blockedBy: [build], planWorker: { baseFromTaskId: build } });
    expect(home.todo(verify!)).toMatchObject({ parentId: jobTaskId, blockedBy: [build, review] });
    expect(home.rows.get('todo.index')?.value).toEqual({ undoneOrder: [jobTaskId, build, review, verify], completedOrder: [] });
  });

  it('keeps what people did with the Tasks when the plan is saved again', async () => {
    const home = planHome();
    const { jobTaskId, tasks } = await home.saved(plan('a'));
    const [build, review] = tasks.map(task => task.taskId);
    await home.run('tasks.internal.edit', { taskId: jobTaskId, fields: { title: 'My name' } });
    await home.run('tasks.internal.edit', { taskId: review, fields: { title: 'Review twice' } });
    expect(await home.run('tasks.internal.transition', { taskId: build, expectedVersion: 0, state: 'started', claim: { kind: 'take' } }))
      .toMatchObject({ status: 'applied' });
    const before = structuredClone([...home.rows]);
    expect(await home.saved(plan('b'), { title: 'Another name' })).toMatchObject({ jobTaskId, tasks: [{ taskId: build }, { taskId: review }, {}] });
    expect([...home.rows]).toEqual(before);
    expect(home.todo(build!).attemptBinding).toEqual({ sessionId: 'worker' });
  });

  it.each([
    ['title', { title: 'Review it' }], ['details', { details: 'Look at the queue' }],
    ['order', { blockedBy: [], baseFromTaskId: undefined }], ['branch', { baseFromTaskId: undefined }],
  ])('leads to the saved job when the authored %s changed', async (_name, change) => {
    const home = planHome();
    const { jobTaskId } = await home.saved(plan('a'));
    const refusal = { status: 'refused', reason: 'task_plan_changed', jobTaskId };
    expect(await home.save(plan('a', change))).toEqual(refusal);
    expect(await home.check(plan('a', change))).toEqual(refusal);
    expect(home.writes).toHaveLength(1);
  });

  it('leaves a deleted Task deleted', async () => {
    const home = planHome();
    const { jobTaskId, tasks } = await home.saved(plan('a'));
    home.remove(tasks[1]!.taskId);
    const rest = { status: 'plan_applied', scope, jobTaskId, tasks: [tasks[0], tasks[2]] };
    expect(await home.save(plan('a'))).toEqual(rest);
    expect(await home.check(plan('a'))).toEqual(rest);
    expect(home.writes).toHaveLength(1);
  });

  it('says that the job was deleted and brings nothing back', async () => {
    const home = planHome();
    const { jobTaskId, tasks } = await home.saved(plan('a'));
    const deleted = { status: 'refused', reason: 'task_plan_deleted' };
    home.remove(jobTaskId!);
    expect(await home.check(plan('b'))).toEqual(deleted);
    expect(await home.save(plan('b'))).toEqual(deleted);
    for (const { taskId } of tasks) home.remove(taskId);
    const before = structuredClone([...home.rows]);
    expect(await home.save(plan('b'))).toEqual(deleted);
    expect([...home.rows]).toEqual(before);
    expect(await home.save(plan('b'), { copy: true })).toMatchObject({ status: 'plan_applied' });
  });

  it('makes one copy however often it is asked, and a further one for other work', async () => {
    const home = planHome();
    const original = await home.saved(plan('a'), { title: 'Job' });
    const copy = await home.saved(plan('b'), { title: 'Job', copy: true });
    expect(copy.jobTaskId).not.toBe(original.jobTaskId);
    expect(home.todo(copy.jobTaskId!).title).toBe('Job (2)');
    expect(home.todo(copy.tasks[0]!.taskId).title).toBe('Build');
    expect((await home.saved(plan('c'), { title: 'Job', copy: true })).jobTaskId).toBe(copy.jobTaskId);
    expect(home.writes).toHaveLength(2);
    expect((await home.saved(plan('d', { title: 'Other' }), { copy: true })).jobTaskId).not.toBe(copy.jobTaskId);
  });

  it('saves one proposed Task on its own', async () => {
    const home = planHome();
    const only = [{ id: 'only', title: 'Fix the link' }];
    const result = await home.saved(only, { title: 'Lead title' });
    expect(result).not.toHaveProperty('jobTaskId');
    expect(home.rows.size).toBe(2);
    const { taskId } = result.tasks[0]!;
    expect(home.todo(taskId)).toMatchObject({ title: 'Fix the link' });
    expect(home.todo(taskId)).not.toHaveProperty('group');
    expect(home.todo(taskId)).not.toHaveProperty('parentId');
    expect(await home.check([{ ...only[0]!, id: 'renamed' }])).toMatchObject({ tasks: [{ planTaskId: 'renamed', taskId }] });
    expect(await home.run('tasks.internal.transition', { taskId, expectedVersion: 0, state: 'started', claim: { kind: 'take' } }))
      .toMatchObject({ status: 'applied' });
    const copy = await home.saved(only, { copy: true });
    expect(home.todo(copy.tasks[0]!.taskId).title).toBe('Fix the link (2)');
  });

  it('never offers the job itself to a worker, and keeps an ordinary Task with sub-tasks takeable', async () => {
    const home = planHome();
    const { jobTaskId, tasks } = await home.saved(plan('a'));
    const take = (taskId: string) => home.run('tasks.internal.transition', { taskId, expectedVersion: 0, state: 'started', claim: { kind: 'take' } });
    expect(await home.run('tasks.internal.read', { taskId: jobTaskId })).toMatchObject({ status: 'applied',
      todo: { readiness: { ready: false, reason: 'task_group' } } });
    expect(await home.run('tasks.internal.list', { ready: true })).toMatchObject({ todos: [{ id: tasks[0]!.taskId }] });
    expect(await take(jobTaskId!)).toEqual({ status: 'refused', reason: 'task_not_ready' });
    home.rows.set('todo.parent', { key: 'todo.parent', value: createTodoItemV1({ id: 'parent', title: 'Parent' }, 1), version: 0 });
    home.rows.set('todo.child', { key: 'todo.child', value: createTodoItemV1({ id: 'child', title: 'Child', parentId: 'parent' }, 1), version: 0 });
    expect(await take('parent')).toMatchObject({ status: 'applied', todo: { id: 'parent', state: 'started' } });
  });

  it('answers a check without writing when the plan was never saved', async () => {
    const home = planHome();
    expect(await home.check(plan('a'))).toEqual({ status: 'refused', reason: 'task_plan_not_saved' });
    expect(home.writes).toHaveLength(0);
    expect(home.lookUps).toBe(1);
  });

  it('gives two people who save at the same moment the same job', async () => {
    const home = planHome();
    let winner: unknown;
    home.beforeWrite = async () => { winner = await home.save(plan('a')); };
    expect(await home.save(plan('a'))).toEqual(winner);
    expect([...home.rows.values()].map(row => row.version)).toEqual([0, 0, 0, 0, 0]);
  });

  it('repeats once when only the order moved, then says so', async () => {
    const moveOrder = (home: ReturnType<typeof planHome>) => {
      const version = (home.rows.get('todo.index')?.version ?? -1) + 1;
      home.rows.set('todo.index', { key: 'todo.index', version, value: { undoneOrder: ['other'], completedOrder: [] } });
    };
    const once = planHome();
    once.beforeWrite = () => moveOrder(once);
    const { jobTaskId, tasks } = await once.saved(plan('a'));
    expect(once.rows.get('todo.index')?.value).toMatchObject({ undoneOrder: ['other', jobTaskId, ...tasks.map(task => task.taskId)] });

    const always = planHome();
    const move = () => { moveOrder(always); always.beforeWrite = move; };
    always.beforeWrite = move;
    expect(await always.save(plan('a'))).toEqual({ status: 'refused', reason: 'task_conflict' });
    expect(always.writes).toHaveLength(2);
  });

  it('finds a job that was shared and is stored under its own key', async () => {
    const ownKey = new Set<string>();
    const home = planHome({ ownKey });
    const { jobTaskId, tasks } = await home.saved(plan('a'));
    ownKey.add(`todo.${jobTaskId}`).add(`todo.${tasks[0]!.taskId}`);
    expect(await home.save(plan('b'))).toMatchObject({ status: 'plan_applied', jobTaskId, tasks: [{ taskId: tasks[0]!.taskId }, {}, {}] });
    expect(await home.check(plan('b', { title: 'Changed' }))).toMatchObject({ reason: 'task_plan_changed', jobTaskId });
    expect(home.writes).toHaveLength(1);
  });

  it('keeps what a newer release stored beside the order', async () => {
    const home = planHome();
    home.rows.set('todo.index', { key: 'todo.index', version: 3, value: { undoneOrder: ['mine'], completedOrder: [], later: { kept: true } } });
    const { jobTaskId, tasks } = await home.saved(plan('a'));
    expect(home.rows.get('todo.index')?.value).toEqual({ undoneOrder: ['mine', jobTaskId, ...tasks.map(task => task.taskId)],
      completedOrder: [], later: { kept: true } });
  });

  it('keeps its bookkeeping out of what an Action answers', async () => {
    const home = planHome();
    const { jobTaskId } = await home.saved(plan('a'));
    expect(home.todo(jobTaskId!)).toHaveProperty('planOrigin');
    const read = InternalTaskReadOutputSchema.parse(await home.run('tasks.internal.read', { taskId: jobTaskId }));
    expect(read).toMatchObject({ status: 'applied' });
    expect((read as { todo: object }).todo).not.toHaveProperty('planOrigin');
  });
});
