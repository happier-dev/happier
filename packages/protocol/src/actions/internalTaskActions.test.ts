import { expect, it } from 'vitest';
import { ActionIdSchema } from './actionIds.js';
import { InternalTaskEditInputSchema, InternalTaskListOutputAnswerSchema, InternalTaskListOutputSchema } from './internalTaskActions.js';
import { createActionExecutor, type ActionExecutorDeps } from './actionExecutor.js';
import { getActionSpec } from './actionSpecs.js';

it('dispatches internal tasks without intercepting unrelated Agent Actions', async () => {
  // Only the client/daemon transport boundaries are substituted; admission and dispatch are real.
  const deps = {
    internalTaskAction: async () => ({ status: 'ok' as const,
      scope: { serverId: 'home', accountId: 'viewer' }, todos: [], undoneOrder: [], completedOrder: [] }),
    machineAgentInstallRead: async () => ({ ok: true as const, events: [], steps: [], progress: [],
      nextCursor: 0, done: false, outcome: null }),
  } satisfies Partial<ActionExecutorDeps>;
  const executor = createActionExecutor(deps as ActionExecutorDeps);
  const context = { surface: 'agent', authority: 'account_automation', serverId: 'home' } as const;
  expect(await executor.execute('tasks.internal.list', {}, context)).toMatchObject({ ok: true,
    result: { status: 'ok', scope: { serverId: 'home', accountId: 'viewer' }, todos: [] } });
  expect(await executor.execute('machines.agents.install.status', { machineId: 'machine', jobId: 'install-job' }, context))
    .toEqual({ ok: true, result: { ok: true, events: [], steps: [], progress: [], nextCursor: 0, done: false, outcome: null } });
});

it('executes an ordinary Task child when the host placement route declines it', async () => {
  const taskList = { status: 'ok' as const, scope: { serverId: 'home', accountId: 'viewer' },
    todos: [], undoneOrder: [], completedOrder: [] };
  const taskChild = { ok: true, result: taskList };
  let observed: unknown;
  const executor = createActionExecutor({
    executeOrdinaryChildAction: async () => null,
    internalTaskAction: async () => taskList,
    uiCommandPaletteAction: async ({ context }) => {
      observed = await context.executeOrdinaryChildAction!('tasks.internal.list', {});
      return { ok: true, result: { commands: [] } };
    },
  });
  await executor.execute('ui.command_palette.list', {}, { surface: 'agent', authority: 'account_automation', serverId: 'home' });
  expect(observed).toEqual(taskChild);
});

it('publishes the canonical personal-task Actions and removes the replaced todo Action identities', () => {
  for (const id of ['tasks.internal.list', 'tasks.internal.create', 'tasks.internal.edit', 'tasks.internal.transition', 'tasks.internal.reorder', 'tasks.internal.session.link']) {
    expect(ActionIdSchema.safeParse(id).success, id).toBe(true);
  }
  expect(ActionIdSchema.safeParse('todos.reorder').success).toBe(false);
  expect(ActionIdSchema.safeParse('todos.session.link').success).toBe(false);
});

it('admits the shared-task read and access operations through the public Action vocabulary', () => {
  for (const id of ['tasks.internal.read', 'tasks.internal.share', 'tasks.internal.unshare', 'tasks.internal.grants', 'tasks.internal.prepare']) {
    expect(ActionIdSchema.safeParse(id).success, id).toBe(true);
  }
});

it('keeps the authenticated viewer separate from the addressed task owner', () => {
  const input = { scope: { serverId: 'home', accountId: 'viewer' }, ownerAccountId: 'owner', taskId: 'same-id', fields: { title: 'Edited' } };
  expect(InternalTaskEditInputSchema.safeParse(input)).toMatchObject({ success: true, data: input });
  const task = { id: 'same-id', title: 'Shared', state: 'unstarted', done: false, createdAt: 1, updatedAt: 1 };
  const output = { status: 'ok', scope: input.scope, undoneOrder: [], completedOrder: [], todos: [
    { ...task, ownerAccountId: 'viewer', access: 'owner' },
    { ...task, ownerAccountId: 'owner', access: 'edit' },
  ] };
  expect(InternalTaskListOutputSchema.safeParse(output)).toMatchObject({ success: true, data: output });
});

it('keeps the Task of an exact read a required text field beside the saved-plan look-up', () => {
  expect(getActionSpec('tasks.internal.read').inputHints?.fields.find(field => field.path === 'taskId'))
    .toMatchObject({ widget: 'text', required: true });
});

it('drops private fields when reading a public Task list response', () => {
  const output = {
    status: 'ok', scope: { serverId: 'home', accountId: 'viewer' }, undoneOrder: [], completedOrder: [],
    todos: [{ id: 'task', title: 'Saved work', state: 'backlog', done: false, createdAt: 1, updatedAt: 1 }],
  };
  expect(InternalTaskListOutputSchema.safeParse(output).success).toBe(true);
  const answer = { ...output, todos: [{ ...output.todos[0], workSaveEndedAttempt: true }] };
  expect(InternalTaskListOutputAnswerSchema.parse(answer)).toEqual(output);
  expect(InternalTaskListOutputSchema.safeParse(answer).success).toBe(false);
});
