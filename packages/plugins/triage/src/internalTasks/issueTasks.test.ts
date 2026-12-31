import { expect, it } from 'vitest';
import {
  bindTodoClaimV1, changeTodoAskV1, createTodoItemV1, resolveTodoReadinessV1, transitionTodoClaimV1, transitionTodoItemV1,
  type TodoItemV1,
} from '@happier-dev/protocol/todos/todoSessionLinkV1';
import { internalTaskRef, projectDetailTaskLinks, type TaskList } from './source.js';
import { executeInternalTaskAction, type AccountJsonKvCollectionPort } from '@happier-dev/protocol/todos/todoActionOperationsV1';

const scope = { accountId: 'viewer', serverId: 'home' };
const about = { source: { pluginId: 'happier.github', localId: 'github-issues' }, kindId: 'issue',
  collisionScope: 'acme/work', entryId: '42' };
const webUrl = 'https://github.com/acme/work/issues/42';
const attemptBinding = { sessionId: 'worker', runId: 'fix-run' };
const item = (id: string, fields: Partial<Parameters<typeof createTodoItemV1>[0]> = {}) =>
  createTodoItemV1({ id, title: 'Fix the issue', about, ...fields }, 1);
const readiness = (todo: TodoItemV1) => resolveTodoReadinessV1(todo, { hold: () => undefined, blockerState: () => undefined });
const listed = (todo: TodoItemV1) => ({ ...todo, state: todo.state ?? 'unstarted' as const,
  version: 7, readiness: readiness(todo) });
const pass = (...todos: TaskList['todos']): TaskList => ({ status: 'ok', scope, todos,
  undoneOrder: [], completedOrder: [] });
const project = (...todos: TaskList['todos']) => projectDetailTaskLinks(pass(...todos), webUrl, about);

it('uses the qualified about reference and keeps link-only matches distinct from claim and history', () => {
  const claimed = bindTodoClaimV1(item('mine', { parentId: 'job', links: [{ url: webUrl }] }), attemptBinding, 2);
  const completed = transitionTodoItemV1(item('finished'), 'completed', 3);
  const linked = item('link', { about: { ...about, collisionScope: 'acme/other' }, links: [{ url: webUrl }] });
  const result = project(listed(claimed), listed(completed), listed(linked));
  expect(result).toMatchObject({
    tasks: [{ address: internalTaskRef('link', 'viewer', 'viewer') }],
    ownTasks: [
      { address: internalTaskRef('mine', 'viewer', 'viewer'), state: 'started', version: 7, title: claimed.title,
        ownership: 'own', inJob: true, assignee: { kind: 'session', sessionId: 'worker' },
        claim: { attemptBinding, claimedAt: 2 } },
      { address: internalTaskRef('finished', 'viewer', 'viewer'), state: 'completed', inJob: false },
    ],
    fixBlock: null,
  });
  expect(result.choices.map(task => task.address.entryId)).toEqual(['link']);
  expect(result.ownTasks?.[1]?.claim).toBeUndefined();
  expect(project(listed(linked)).ownTasks).toEqual([]);
});

it('carries shared ownership and responsibility and blocks Fix only for eligible loose work', () => {
  const foreign = { ...listed(bindTodoClaimV1(item('shared', { owner: 'responsible' }), attemptBinding, 2)),
    ownerAccountId: 'other', access: 'edit' as const };
  expect(project(foreign)).toMatchObject({
    ownTasks: [{ address: internalTaskRef('shared', 'other', 'viewer'), ownership: 'shared',
      ownerAccountId: 'other', responsibleAccountId: 'responsible', inJob: false, claim: { attemptBinding } }],
    fixBlock: null,
  });
  expect(project({ ...foreign, access: 'view' })).toMatchObject({ ownTasks: [{ ownership: 'shared' }], fixBlock: null });
  const mine = listed(bindTodoClaimV1(item('mine'), attemptBinding, 2));
  expect(project(foreign, mine)).toMatchObject({
    fixBlock: { reason: 'task_claimed', task: { address: internalTaskRef('mine', 'viewer', 'viewer') } },
  });
  expect(project(foreign, mine, listed(item('second')))).toMatchObject({
    fixBlock: { reason: 'task_choices', tasks: [{ address: internalTaskRef('mine', 'viewer', 'viewer') },
      { address: internalTaskRef('second', 'viewer', 'viewer') }] },
  });
});

it('shows a running Task saved here for a colleague and leaves my Fix free', () => {
  const colleague = listed(bindTodoClaimV1(item('colleague', { owner: 'bob' }), attemptBinding, 2));
  const theirs = { address: internalTaskRef('colleague', 'viewer', 'viewer'), state: 'started', taken: true, responsibleAccountId: 'bob' };
  expect(project(colleague)).toMatchObject({ tasks: [theirs], choices: [],
    ownTasks: [{ address: theirs.address, responsibleAccountId: 'bob' }], fixBlock: null });
  expect(project(colleague, listed(bindTodoClaimV1(item('mine'), attemptBinding, 2)))).toMatchObject({ tasks: [theirs],
    fixBlock: { reason: 'task_claimed', task: { address: internalTaskRef('mine', 'viewer', 'viewer') } },
  });
});

it('allows a new Fix after a release or give-back and keeps a returned Task ready for review', () => {
  const taken = bindTodoClaimV1(item('mine'), attemptBinding, 2);
  const released = transitionTodoClaimV1(taken, 'unstarted', { kind: 'release' }, attemptBinding, undefined, 3);
  const returned = transitionTodoClaimV1(taken, 'ready_for_review', { kind: 'result', report: 'Review the fix' },
    attemptBinding, undefined, 3);
  if (!released.ok || !returned.ok) throw new Error('Expected the active attempt to settle');
  expect(project(listed(released.todo))).toMatchObject({ ownTasks: [{ state: 'unstarted' }], fixBlock: null });
  const asked = changeTodoAskV1(item('given-back', { owner: 'viewer' }), { ask: 'other' }, 'viewer', 2);
  if (!asked.ok) throw new Error('Expected the person to receive the Task');
  const givenBack = changeTodoAskV1(asked.todo, 'not_now', 'other', 3);
  if (!givenBack.ok) throw new Error('Expected the Task to be given back');
  expect(project(listed(givenBack.todo))).toMatchObject({
    ownTasks: [{ state: 'unstarted', responsibleAccountId: 'viewer' }], fixBlock: null,
  });
  const outcome = project(listed(returned.todo));
  expect(outcome).toMatchObject({ ownTasks: [{ state: 'ready_for_review' }], fixBlock: { reason: 'task_review_pending' } });
  expect(outcome.ownTasks?.[0]?.claim).toBeUndefined();
});


const address = (taskId: string) => ({ ownerAccountId: scope.accountId, taskId });

function outsideTakeFixture(...todos: TodoItemV1[]) {
  const rows = new Map<string, { key: string; value: unknown; version: number }>(todos.map(todo => [`todo.${todo.id}`, { key: `todo.${todo.id}`, value: todo, version: 7 }]));
  const port: AccountJsonKvCollectionPort = {
    read: async key => rows.get(key) ?? { value: null, version: -1 },
    list: async () => [...rows.values()],
    mutate: async mutations => ({ success: true, results: mutations.map(({ key, value, version }) => {
      expect(rows.get(key)?.version ?? -1).toBe(version);
      rows.set(key, { key, value, version: version + 1 });
      return { key, version: version + 1 };
    }) }),
  };
  const run = (actionId: 'tasks.internal.create' | 'tasks.internal.transition' | 'tasks.internal.list', input: unknown) =>
    executeInternalTaskAction({ actionId, input, scope, port, claimant: attemptBinding, requireCurrent() {},
      createId: () => 'new' });
  const claim = { kind: 'take', takeKey: 'send-1', attemptBinding };
  return {
    version: (id: string) => rows.get(`todo.${id}`)?.version,
    take: (replay?: ReturnType<typeof address>) => run('tasks.internal.create', {
      fields: { title: 'New work', about }, claim: { ...claim, ...(replay === undefined ? {} : { replay }) },
    }),
    takePiece: () => run('tasks.internal.transition', { ...address('piece'), state: 'started', expectedVersion: 7, claim }),
    page: async () => {
      const list = await run('tasks.internal.list', {});
      if (list.status !== 'ok') throw new Error('Expected Task inventory for the issue page');
      return projectDetailTaskLinks(list, webUrl, about);
    },
  };
}

it.each([
  { label: 'a job piece', tasks: [item('job', { about: undefined }), item('piece', { parentId: 'job' })] },
  { label: 'a job identified by a child for a different issue', tasks: [
    item('job'), item('piece', { parentId: 'job', about: { ...about, entryId: '43' } }),
  ] },
  { label: 'a declared empty job', tasks: [item('job', { group: true })] },
])('creates loose work alongside $label', async ({ tasks }) => {
  const fixture = outsideTakeFixture(...tasks);
  await expect(fixture.take()).resolves.toMatchObject({
    status: 'applied', todo: { id: 'new', version: 0, attemptBinding },
  });
  for (const task of tasks) expect(fixture.version(task.id)).toBe(7);
  await expect(fixture.page()).resolves.toMatchObject({
    fixBlock: { reason: 'task_claimed', task: { address: internalTaskRef('new', 'viewer', 'viewer'), version: 0 } },
  });
});

it('offers only loose choices and reuses the one loose Task alongside a job and its piece', async () => {
  const job = item('job');
  const piece = item('piece', { parentId: job.id });
  const first = item('first', { title: 'First loose Task' });
  const second = item('second', { title: 'Second loose Task' });
  const choices = outsideTakeFixture(job, piece, first, second);
  await expect(choices.take()).resolves.toEqual({ status: 'task_choices', choices: [
    { task: address(first.id), title: first.title }, { task: address(second.id), title: second.title },
  ] });
  await expect(choices.page()).resolves.toMatchObject({ fixBlock: { reason: 'task_choices', tasks: [
    { address: internalTaskRef(first.id, 'viewer', 'viewer'), title: first.title },
    { address: internalTaskRef(second.id, 'viewer', 'viewer'), title: second.title },
  ] } });
  for (const task of [job, piece, first, second]) expect(choices.version(task.id)).toBe(7);

  const finished = transitionTodoItemV1(second, 'completed', 3);
  const single = outsideTakeFixture(job, piece, first, finished);
  await expect(single.take()).resolves.toMatchObject({ status: 'applied', todo: { id: first.id, version: 8 } });
  for (const task of [job, piece, finished]) expect(single.version(task.id)).toBe(7);
  await expect(single.page()).resolves.toMatchObject({ fixBlock: { reason: 'task_claimed', task: {
    address: internalTaskRef(first.id, 'viewer', 'viewer'), version: 8,
  } } });
});

it('replays the exact Take receipt for an explicitly chosen job piece', async () => {
  const fixture = outsideTakeFixture(item('job'), item('piece', { parentId: 'job' }), item('loose'));
  await expect(fixture.takePiece()).resolves.toMatchObject({ status: 'applied', todo: { id: 'piece', version: 8 } });
  await expect(fixture.take(address('piece'))).resolves.toMatchObject({
    status: 'applied', claimOwnedByCall: true, todo: { id: 'piece', version: 8 },
  });
  await expect(fixture.page()).resolves.toMatchObject({ fixBlock: null });
  expect(fixture.version('job')).toBe(7);
  expect(fixture.version('loose')).toBe(7);
  expect(fixture.version('piece')).toBe(8);
});
