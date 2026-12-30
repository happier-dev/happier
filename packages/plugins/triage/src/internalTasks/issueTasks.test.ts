import { expect, it } from 'vitest';
import {
  bindTodoClaimV1, changeTodoAskV1, createTodoItemV1, resolveTodoReadinessV1, transitionTodoClaimV1, transitionTodoItemV1,
  type TodoItemV1,
} from '@happier-dev/protocol/todos/todoSessionLinkV1';
import { internalTaskRef, projectDetailTaskLinks, type TaskList } from './source.js';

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

it('carries shared ownership and responsibility and offers the same choices as outside Take', () => {
  const foreign = { ...listed(bindTodoClaimV1(item('shared', { owner: 'responsible', parentId: 'other-job' }), attemptBinding, 2)),
    ownerAccountId: 'other', access: 'edit' as const };
  expect(project(foreign)).toMatchObject({
    ownTasks: [{ address: internalTaskRef('shared', 'other', 'viewer'), ownership: 'shared',
      ownerAccountId: 'other', responsibleAccountId: 'responsible', inJob: true, claim: { attemptBinding } }],
    fixBlock: { reason: 'task_claimed' },
  });
  expect(project({ ...foreign, access: 'view' })).toMatchObject({ ownTasks: [{ ownership: 'shared' }], fixBlock: null });
  expect(project(foreign, listed(item('mine', { parentId: 'job' })))).toMatchObject({
    fixBlock: { reason: 'task_choices', tasks: [{ address: internalTaskRef('shared', 'other', 'viewer') },
      { address: internalTaskRef('mine', 'viewer', 'viewer') }] },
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
