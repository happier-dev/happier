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
    fixBlock: { reason: 'task_claimed', task: { address: internalTaskRef('mine', 'viewer', 'viewer') } },
  });
  expect(result.choices.map(task => task.address.entryId)).toEqual(['link']);
  expect(result.ownTasks?.[1]?.claim).toBeUndefined();
  expect(project(listed(linked)).ownTasks).toEqual([]);
});

it('carries the same claimed Task for editors and viewers of a shared Task', () => {
  const foreign = { ...listed(bindTodoClaimV1(item('shared', { owner: 'responsible' }), attemptBinding, 2)),
    ownerAccountId: 'other', access: 'edit' as const };
  const shared = { address: internalTaskRef('shared', 'other', 'viewer'), ownership: 'shared',
    ownerAccountId: 'other', responsibleAccountId: 'responsible', inJob: false, claim: { attemptBinding } };
  const fixBlock = { reason: 'task_claimed', task: shared, archivedTakeEligible: false };
  expect(project(foreign)).toMatchObject({ ownTasks: [shared], fixBlock });
  expect(project({ ...foreign, access: 'view' })).toMatchObject({ ownTasks: [shared], fixBlock });
  const mine = listed(bindTodoClaimV1(item('mine'), attemptBinding, 2));
  expect(project(foreign, mine)).toMatchObject({ fixBlock: { reason: 'task_choices',
    tasks: [shared, { address: internalTaskRef('mine', 'viewer', 'viewer') }],
  } });
});

it('shows a running Task saved here for a colleague and uses it for the Fix block', () => {
  const colleague = listed(bindTodoClaimV1(item('colleague', { owner: 'bob' }), attemptBinding, 2));
  const theirs = { address: internalTaskRef('colleague', 'viewer', 'viewer'), state: 'started', taken: true, responsibleAccountId: 'bob' };
  const existing = { address: theirs.address, responsibleAccountId: 'bob' };
  expect(project(colleague)).toMatchObject({ tasks: [theirs], choices: [], ownTasks: [existing],
    fixBlock: { reason: 'task_claimed', task: existing, archivedTakeEligible: false },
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
    adopt: () => run('tasks.internal.create', { fields: { title: 'Imported issue', parentId: 'job', about } }),
    takePiece: () => run('tasks.internal.transition', { ...address('piece'), state: 'started', expectedVersion: 7, claim }),
    page: async () => {
      const list = await run('tasks.internal.list', {});
      if (list.status !== 'ok') throw new Error('Expected Task inventory for the issue page');
      return projectDetailTaskLinks(list, webUrl, about);
    },
  };
}

it('creates an unstarted Task when a tracker issue is added to a job without starting work', async () => {
  const fixture = outsideTakeFixture(item('job', { group: true }));
  await expect(fixture.adopt()).resolves.toMatchObject({
    status: 'applied', todo: { id: 'new', state: 'unstarted', parentId: 'job', about },
  });
});

it('starts loose work beside an unstarted job piece and projects its claim on the issue', async () => {
  const fixture = outsideTakeFixture(item('job'), item('piece', { parentId: 'job' }));
  await expect(fixture.take()).resolves.toMatchObject({
    status: 'applied', todo: { id: 'new', state: 'started', attemptBinding },
  });
  expect(fixture.version('job')).toBe(7);
  expect(fixture.version('piece')).toBe(7);
  await expect(fixture.page()).resolves.toMatchObject({
    fixBlock: { reason: 'task_claimed', task: { address: internalTaskRef('new', 'viewer', 'viewer') } },
  });
});

it.each([
  { label: 'a job identified by a child for a different issue', tasks: [
    item('job'), item('piece', { parentId: 'job', about: { ...about, entryId: '43' } }),
  ] },
  { label: 'a declared empty job', tasks: [item('job', { group: true })] },
])('starts new work beside $label and preserves the existing Tasks', async ({ tasks }) => {
  const fixture = outsideTakeFixture(...tasks);
  await expect(fixture.take()).resolves.toMatchObject({ status: 'applied', todo: { id: 'new', attemptBinding } });
  for (const task of tasks) expect(fixture.version(task.id)).toBe(7);
});

it('offers the loose Tasks when an unstarted job piece and finished work also match', async () => {
  const job = item('job', { about: undefined });
  const piece = item('piece', { parentId: job.id });
  const loose = item('loose', { title: 'Loose Task' });
  const otherLoose = item('other-loose', { title: 'Another loose Task' });
  const finished = transitionTodoItemV1(item('finished'), 'completed', 3);
  const fixture = outsideTakeFixture(job, piece, loose, otherLoose, finished);
  await expect(fixture.take()).resolves.toEqual({ status: 'task_choices', choices: [
    { task: address(loose.id), title: loose.title }, { task: address(otherLoose.id), title: otherLoose.title },
  ] });
  await expect(fixture.page()).resolves.toMatchObject({ fixBlock: { reason: 'task_choices', tasks: [
    { address: internalTaskRef(loose.id, 'viewer', 'viewer'), title: loose.title },
    { address: internalTaskRef(otherLoose.id, 'viewer', 'viewer'), title: otherLoose.title },
  ] } });
  for (const task of [job, piece, loose, otherLoose, finished]) expect(fixture.version(task.id)).toBe(7);
  expect(fixture.version('new')).toBeUndefined();
});

it('replays the exact Take receipt for an explicitly chosen job piece', async () => {
  const fixture = outsideTakeFixture(item('job', { about: undefined }), item('piece', { parentId: 'job' }), item('loose'));
  await expect(fixture.takePiece()).resolves.toMatchObject({ status: 'applied', todo: { id: 'piece', version: 8 } });
  await expect(fixture.take(address('piece'))).resolves.toMatchObject({
    status: 'applied', claimOwnedByCall: true, todo: { id: 'piece', version: 8 },
  });
  await expect(fixture.page()).resolves.toMatchObject({ fixBlock: { reason: 'task_choices', tasks: [
    { address: internalTaskRef('piece', 'viewer', 'viewer'), claim: { attemptBinding } },
    { address: internalTaskRef('loose', 'viewer', 'viewer'), state: 'unstarted' },
  ] } });
  expect(fixture.version('job')).toBe(7);
  expect(fixture.version('loose')).toBe(7);
  expect(fixture.version('piece')).toBe(8);
});
