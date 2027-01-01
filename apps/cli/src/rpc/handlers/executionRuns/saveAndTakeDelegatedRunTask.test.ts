import { expect, it } from 'vitest';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { normalizeActionsSettingsV1 } from '@happier-dev/protocol/actions/actionSettings';
import { INTERNAL_TASK_CREATE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/internalTaskActionIdsV1';
import { InternalTaskCreateOutputSchema } from '@happier-dev/protocol/actions/internalTaskActions';
import { savedWorkRunNameV1 } from '@happier-dev/protocol/todos/todoPlanSaveV1';
import { executeInternalTaskAction, type AccountJsonKvCollectionPort } from '@happier-dev/protocol/todos/todoActionOperationsV1';
import { TodoItemV1StoredSchema } from '@happier-dev/protocol/todos/todoSessionLinkV1';
import { saveAndTakeDelegatedRunTask } from './saveAndTakeDelegatedRunTask';

type StoredRow = { key: string; value: unknown; version: number };

function fixture() {
  const rows = new Map<string, StoredRow>();
  const port: AccountJsonKvCollectionPort = {
    read: async key => rows.get(key) ?? { value: null, version: -1 },
    list: async prefix => [...rows.values()].filter(row => row.key.startsWith(prefix)),
    mutate: async mutations => {
      const errors = mutations.flatMap(mutation => {
        const previous = rows.get(mutation.key) ?? { key: mutation.key, value: null, version: -1 };
        return mutation.version === previous.version ? [] : [previous];
      });
      if (errors.length > 0) return { success: false as const, errors };
      const results = mutations.map(mutation => {
        const row = { key: mutation.key, value: mutation.value, version: mutation.version + 1 };
        rows.set(row.key, row);
        return { key: row.key, version: row.version };
      });
      return { success: true as const, results };
    },
  };
  const scope = { serverId: 'home', accountId: 'owner' };
  const executor = createActionExecutor({
    readActionsSettings: () => normalizeActionsSettingsV1({
      v: 1,
      actions: {},
      approvalWaivedSurfaces: {
        'tasks.internal.create': ['agent'],
        'tasks.internal.read': ['agent'],
        'tasks.internal.transition': ['agent'],
      },
    }),
    sessionList: async () => ({ sessions: [] }),
    sessionSendMessage: async () => ({ status: 'accepted' as const }),
    internalTaskAction: args => executeInternalTaskAction({
      ...args,
      scope,
      port,
      requireCurrent() {},
      createId: () => 'unused',
    }),
  });
  const context = {
    surface: 'agent' as const,
    authority: 'account_automation' as const,
    serverId: scope.serverId,
    runtimeAccountId: scope.accountId,
    bypassApprovals: true as const,
    actionCaller: { kind: 'session' as const, sessionId: 'lead', starterDepth: 0, turnDepth: 0 },
  };
  return { rows, executor, context };
}

it('reuses the released Always Task when a manual Save uses the canonical Run name', async () => {
  const { rows, executor, context } = fixture();
  const { settleSavedTask } = await saveAndTakeDelegatedRunTask({
    resolveExecutor: async () => executor,
    context,
    runId: 'helper-1',
    sessionId: 'lead',
    title: 'Build',
    instructions: 'Build',
  });
  await settleSavedTask();

  const taskRows = () => [...rows.values()].filter(row => row.key.startsWith('todo.') && row.key !== 'todo.index' && row.value !== null);
  expect(taskRows()).toHaveLength(1);
  const taskId = taskRows()[0]!.key.slice('todo.'.length);
  const runName = savedWorkRunNameV1('helper-1');
  const manual = await executor.execute(INTERNAL_TASK_CREATE_ACTION_ID_V1, {
    plan: {
      source: { kind: 'session_work', id: runName },
      sessionId: 'lead',
      tasks: [{ id: runName, title: 'Build' }],
    },
  }, { ...context, actionRequestId: JSON.stringify(['manual-save', INTERNAL_TASK_CREATE_ACTION_ID_V1]) });

  expect(manual.ok).toBe(true);
  const saved = InternalTaskCreateOutputSchema.parse(manual.ok ? manual.result : null);
  expect(saved).toMatchObject({ status: 'plan_applied', tasks: [{ planTaskId: runName, taskId }] });
  expect(taskRows()).toHaveLength(1);
});

it.each([
  { leadSessionTitle: 'Release the update', jobTitle: 'Release the update' },
  { leadSessionTitle: undefined, jobTitle: 'Check the changes' },
])('saves the helper titles and names the job $jobTitle', async ({ leadSessionTitle, jobTitle }) => {
  const { rows, executor, context } = fixture();
  const start = (runId: string, title: string, sessionTitle: string | undefined) => saveAndTakeDelegatedRunTask({
    resolveExecutor: async () => executor, context, runId, sessionId: 'lead', title, leadSessionTitle: sessionTitle,
  });
  const readTasks = () => [...rows.values()].flatMap(({ value }) => {
    const parsed = TodoItemV1StoredSchema.safeParse(value);
    return parsed.success ? [parsed.data] : [];
  });

  await start('helper-1', 'Prepare the update', leadSessionTitle);
  await start('helper-2', 'Check the changes', leadSessionTitle);

  const tasks = readTasks();
  const job = tasks.find(task => task.group);
  expect(job).toMatchObject({ title: jobTitle });
  expect(tasks.filter(task => task.parentId === job!.id).map(task => task.title).sort())
    .toEqual(['Check the changes', 'Prepare the update']);

  await start('helper-3', 'Publish the update', 'Renamed Session');
  expect(readTasks().find(task => task.id === job!.id)?.title).toBe(jobTitle);
});

it('starts every helper of an Agent that starts several at once', async () => {
  const { rows, executor, context } = fixture();
  const start = (runId: string) => saveAndTakeDelegatedRunTask({
    resolveExecutor: async () => executor, context, runId, sessionId: 'lead', title: runId, instructions: runId,
  });
  const releases = await Promise.all(['a', 'b', 'c', 'd'].map(start));

  const held = () => [...rows.values()].flatMap(({ value }) => {
    const parsed = TodoItemV1StoredSchema.safeParse(value);
    return parsed.success && parsed.data.attemptBinding?.runId ? [parsed.data.attemptBinding.runId] : [];
  }).sort();
  expect(held()).toEqual(['a', 'b', 'c', 'd']);

  // The later saves raised the version of the earlier Tasks; a failed start still gives its own Task back.
  await releases[0]!.settleSavedTask();
  expect(held()).toEqual(['b', 'c', 'd']);
});
