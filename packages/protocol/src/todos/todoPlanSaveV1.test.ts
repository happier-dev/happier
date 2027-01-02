import { describe, expect, it } from 'vitest';
import { InternalTaskCreateOutputSchema, InternalTaskListOutputSchema, InternalTaskReadOutputSchema } from '../actions/internalTaskActions.js';
import type { TaskResourceClientOptionsV1 } from './taskResourceClientV1.js';
import { TaskPlanBatchRequestV1Schema, TaskResourceContentV1Schema } from './taskResourceV1.js';
import { executeInternalTaskAction, type AccountJsonKvCollectionPort, type AccountJsonKvMutation } from './todoActionOperationsV1.js';
import { planTodoRemovalV1 } from './todoRemovalV1.js';
import { savedWorkRunNameV1, savedWorkWorkflowPartNameV1 } from './todoPlanSaveV1.js';
import { createTodoItemV1, hasTodoEarlierWorkV1, matchTodoFormerWorkerSessionsV1, updateTodoItemV1, type TodoItemV1 } from './todoSessionLinkV1.js';

type PlanTask = { id: string; title: string; details?: string; howTested?: string; parts?: string[]; blockedBy?: string[]; baseFromTaskId?: string; work?: unknown; endedAttempt?: unknown; representedBy?: unknown };
const workSource = { kind: 'session_work', id: 'oldest-part' };
const working = { sessionId: 'worker', runId: 'working-run' };
const returned = { sessionId: 'finished-worker', runId: 'returned-run' };
const returnedWork = { state: 'returned', attempt: returned, report: 'Found the cause', branch: 'worker/fix',
  results: [{ artifactId: 'kept-result', bodyVersion: 1 }] };
const underway = (prefix: string): PlanTask[] => [
  { id: `${prefix}-open`, title: 'Verify the fix' },
  { id: `${prefix}-working`, title: 'Write the fix', blockedBy: [`${prefix}-open`], work: { state: 'working', attempt: working } },
  { id: `${prefix}-returned`, title: 'Find the cause', blockedBy: [`${prefix}-open`], work: returnedWork },
];
const scope = { serverId: 'home', accountId: 'owner' };
const source = { kind: 'plan_run', id: 'run' };
const plan = (prefix: string, change: Partial<PlanTask> = {}): PlanTask[] => [
  { id: `${prefix}-build`, title: 'Build', details: 'Write the change' },
  { id: `${prefix}-review`, title: 'Review', blockedBy: [`${prefix}-build`], baseFromTaskId: `${prefix}-build`, ...change },
  { id: `${prefix}-verify`, title: 'Verify', blockedBy: [`${prefix}-build`, `${prefix}-review`] },
];

/**
 * An Account's rows as its Home serves them: a deleted row reads like one that never was, and a refused
 * write preflight returns all mismatched rows (apps/server kvGet, kvBulkGet and kvMutate).
 */
function planHome(options: { ownKey?: Set<string>; rollbackConflict?: boolean } = {}) {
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
      const conflicts = mutations.filter(row => row.version !== (rows.get(row.key)?.version ?? -1));
      if (conflicts.length) return { success: false, errors: (options.rollbackConflict ? conflicts.slice(0, 1) : conflicts)
        .map(({ key }) => rows.get(key) ?? { key, value: null, version: -1 }) };
      for (const row of mutations) rows.set(row.key, { ...row, value: structuredClone(row.value), version: row.version + 1 });
      if (home.dropReply) { home.dropReply = false; throw new Error('connection lost'); }
      return { success: true, results: mutations.map(row => ({ key: row.key, version: row.version + 1 })) };
    },
  };
  const resources: TaskResourceClientOptionsV1 | undefined = options.ownKey && {
    accountId: scope.accountId, requireCurrent() {},
    request: async ({ method, path, body }) => {
      if (method === 'POST' && path === '/v1/tasks/batch') {
        const batch = TaskPlanBatchRequestV1Schema.parse(body);
        const plain = (content: ReturnType<typeof TaskResourceContentV1Schema.parse>) => {
          if (content.t !== 'plain') throw new Error('Expected plain storage');
          return content.v;
        };
        const indexContent = TaskResourceContentV1Schema.parse(JSON.parse(Buffer.from(batch.index.value, 'base64').toString()));
        const result = await port.mutate([
          ...batch.writes.map(row => ({ key: `todo.${row.taskId}`, version: row.expectedVersion, value: plain(row.content) })),
          ...batch.removals.map(row => ({ key: `todo.${row.taskId}`, version: row.expectedVersion, value: null })),
          { key: 'todo.index', version: batch.index.expectedVersion, value: plain(indexContent) },
        ]);
        return result.success
          ? { status: 200, body: result }
          : { status: 409, body: { error: 'task_version_conflict', key: result.errors[0]?.key } };
      }
      home.lookUps++;
      const encoded = new URL(path, 'http://home').searchParams.get('selection');
      const selection = encoded ? JSON.parse(encoded) as { tasks?: { taskId: string }[] } : undefined;
      const tasks = selection?.tasks ?? [...rows.keys()].filter(key => key !== 'todo.index').map(key => ({ taskId: key.slice(5) }));
      return { status: 200, body: { selectionApplied: true, tasks: tasks.flatMap(({ taskId }) => {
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
  const run = (actionId: Parameters<typeof executeInternalTaskAction>[0]['actionId'], input: unknown,
    claimant = { sessionId: 'worker' } as { sessionId: string; runId?: string }) => executeInternalTaskAction({
    actionId, input, scope, port, resources, requireCurrent() {}, createId: () => 'unused', claimant,
    ...(actionId === 'tasks.internal.read' || actionId === 'tasks.internal.create'
      ? { acceptanceAuthor: { kind: 'person' as const, accountId: scope.accountId } } : {}),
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

describe('Saving a plan from an admitted Workflow step', () => {
  const input = { plan: { kind: 'workflow', title: 'Verify the deploy', tasks: [
    { id: 'build', title: 'Build', howTested: 'Check the logs' },
    { id: 'verify', title: 'Verify', blockedBy: ['build'] },
  ] } };
  const destination = { machineId: 'target-machine', workspaceRefId: 'target-project', directory: '/target/folder' };
  const run = (home: ReturnType<typeof planHome>, runId?: string, value: unknown = input) => executeInternalTaskAction({
    actionId: 'tasks.internal.create', input: value, scope, port: home.port, requireCurrent() {}, createId: () => 'unused',
    ...(runId === undefined ? {} : { workflowPlanOrigin: { runId, invocationRecordId: 'save-step', workspaceRefId: destination.workspaceRefId } }),
  });

  it('keeps one unbegun graph per start in the admitted destination without a lead', async () => {
    const home = planHome();
    const first = InternalTaskCreateOutputSchema.parse(await run(home, 'first-run'));
    if (first.status !== 'plan_applied') throw new Error(JSON.stringify(first));
    expect(await run(home, 'first-run')).toEqual(first);
    const second = InternalTaskCreateOutputSchema.parse(await run(home, 'second-run'));
    expect(second).toMatchObject({ status: 'plan_applied' });
    if (second.status !== 'plan_applied') throw new Error(JSON.stringify(second));
    expect(second.jobTaskId).not.toBe(first.jobTaskId);
    expect(home.todo(first.jobTaskId!).planOrigin).toMatchObject({ workflow: { runId: 'first-run', invocationRecordId: 'save-step', workspaceRefId: destination.workspaceRefId } });
    expect(home.todo(first.jobTaskId!).planOrigin).not.toHaveProperty('sessionId');
    expect(home.todo(first.jobTaskId!).planOrigin).not.toHaveProperty('workflow.destination');
    const [build, verify] = first.tasks;
    expect(home.todo(build!.taskId)).toMatchObject({ title: 'Build', howTested: 'Check the logs', state: 'unstarted', startWorkspaceRefId: 'target-project' });
    expect(home.todo(verify!.taskId)).toMatchObject({ blockedBy: [build!.taskId], state: 'unstarted' });
    expect(home.todo(verify!.taskId)).toMatchObject({ createdBy: scope.accountId, owner: scope.accountId, linkedSessions: {} });
    expect(home.todo(first.jobTaskId!)).toMatchObject({ createdBy: scope.accountId, owner: scope.accountId, linkedSessions: {} });
  });

  it('refuses a Workflow plan without admitted placement or with authored placement', async () => {
    const home = planHome();
    expect(await run(home)).toMatchObject({ status: 'refused', reason: 'invalid_input' });
    expect(await run(home, 'first-run', { plan: { ...input.plan, destination } })).toMatchObject({ status: 'refused', reason: 'invalid_input' });
    expect(home.writes).toHaveLength(0);
  });
});

describe('Saving a plan about an outside issue', () => {
  const about = { source: { pluginId: 'happier.linear', localId: 'issues' },
    kindId: 'issue', collisionScope: 'workspace', entryId: 'issue-repair' };
  const seed = (home: ReturnType<typeof planHome>, id: string) => {
    const key = `todo.${id}`;
    home.rows.set(key, { key, version: 3, value: createTodoItemV1({ id, title: id, about }, 0) });
  };
  const first = { id: 'fix', title: 'Fix', about };
  const second = { id: 'verify', title: 'Verify', about };
  const review = async (home: ReturnType<typeof planHome>, tasks: PlanTask[]) => {
    const reply = await home.check(tasks, { compare: true });
    if (reply.status !== 'refused' || reply.reason !== 'task_plan_changed' || !reply.comparison) throw new Error(JSON.stringify(reply));
    return { review: reply.comparison.review, remove: [] };
  };

  it('uses one loose row once in plan order and adds another step about the same issue on revision', async () => {
    const home = planHome({ ownKey: new Set() });
    seed(home, 'loose');
    const original = await home.saved([first, second]);
    expect(original.tasks[0]?.taskId).toBe('loose');
    expect(original.tasks[1]?.taskId).not.toBe('loose');
    const revised = [first, second, { id: 'ship', title: 'Ship', about }];
    const result = await home.saved(revised, { revision: await review(home, revised) });
    expect(result.tasks.slice(0, 2)).toEqual(original.tasks);
    expect(new Set(result.tasks.map(part => part.taskId)).size).toBe(3);
  });

  it('saves the chosen Bot when adopting an existing unstarted Task', async () => {
    const home = planHome({ ownKey: new Set() });
    seed(home, 'loose');
    const chosen = { ...first, botId: 'market-bot' };
    const saved = await home.saved([chosen, { id: 'check', title: 'Check' }]);

    expect(saved.tasks[0]?.taskId).toBe('loose');
    expect(home.todo('loose')).toMatchObject({ assignee: { kind: 'bot', botId: 'market-bot' }, state: 'unstarted' });
  });

  it('appends step parts to a newly adopted issue Task without replacing its notes', async () => {
    const home = planHome({ ownKey: new Set() });
    seed(home, 'loose');
    const row = home.rows.get('todo.loose')!;
    home.rows.set(row.key, { ...row, value: { ...home.todo('loose'), notes: 'Keep my notes' } });
    const check = { id: 'check', title: 'Check' };
    const tasks = [{ ...first, parts: ['Trace requests', 'Audit failures'] }, check];
    const expected = 'Keep my notes\n\n- Trace requests\n- Audit failures';

    const saved = await home.saved(tasks);
    expect(saved.tasks[0]?.taskId).toBe('loose');
    expect(home.todo('loose').notes).toBe(expected);
    expect(await home.saved(tasks)).toEqual(saved);

    const revised = [{ ...tasks[0]!, title: 'Fix and document' }, check];
    const after = await home.saved(revised, { revision: await review(home, revised) });
    expect(after.tasks[0]?.taskId).toBe('loose');
    expect(home.todo('loose').notes).toBe(expected);
  });

  it('repair B keeps one list when a copy takes in the same Task after its job was deleted', async () => {
    const home = planHome({ ownKey: new Set() });
    seed(home, 'loose');
    const row = home.rows.get('todo.loose')!;
    home.rows.set(row.key, { ...row, value: { ...home.todo('loose'), notes: 'Keep my notes' } });
    const tasks = [{ ...first, parts: ['Trace requests', 'Audit failures'] }, { id: 'check', title: 'Check' }];
    const original = await home.saved(tasks);
    const jobId = original.jobTaskId!;
    expect(original.tasks[0]?.taskId).toBe('loose');

    const inventory = [jobId, ...original.tasks.map(({ taskId }) => taskId)].map(id => ({
      todo: home.todo(id), version: home.rows.get(`todo.${id}`)!.version,
    }));
    const { changes } = await planTodoRemovalV1(scope.accountId, inventory, inventory[0]!, []);
    expect(await home.port.mutate([
      ...changes.map(({ todo, version }) => ({ key: `todo.${todo.id}`, version, value: todo })),
      { key: `todo.${jobId}`, version: inventory[0]!.version, value: null },
    ])).toMatchObject({ success: true });
    expect(home.todo('loose')).not.toHaveProperty('parentId');

    const copy = await home.saved(tasks, { copy: true });
    expect(copy.jobTaskId).not.toBe(jobId);
    expect(copy.tasks[0]?.taskId).toBe('loose');
    expect(home.todo('loose').notes).toBe('Keep my notes\n\n- Trace requests\n- Audit failures');
  });

  it('repair C keeps the words a person edited after moving a Task out of its job across plan revisions', async () => {
    const home = planHome({ ownKey: new Set() });
    const check = { id: 'check', title: 'Check' };
    const original = await home.saved([{ ...first, parts: ['Trace requests'] }, check]);
    const taskId = original.tasks[0]!.taskId;
    expect(home.todo(taskId).parentId).toBe(original.jobTaskId);

    const row = home.rows.get(`todo.${taskId}`)!;
    const words = { title: 'My title', notes: 'My notes', howTested: 'My test' };
    const edited = updateTodoItemV1(home.todo(taskId), { parentId: null, ...words }, 100);
    expect(await home.port.mutate([{ ...row, value: edited }])).toMatchObject({ success: true });

    for (const part of ['Audit failures', 'Review the results']) {
      const proposed = [{ ...first, parts: [part] }, check];
      const result = await home.saved(proposed, { revision: await review(home, proposed) });
      expect(result.tasks[0]?.taskId).toBe(taskId);
      expect(home.todo(taskId)).toMatchObject(words);
    }
  });

  it('keeps the Agent a Task already has when a plan takes it in, and offers the plan\'s to the others', async () => {
    const home = planHome({ ownKey: new Set() });
    const own = { kind: 'backend', backendId: 'claude' } as const, offered = { kind: 'backend', backendId: 'codex' } as const;
    seed(home, 'loose');
    const row = home.rows.get('todo.loose')!;
    home.rows.set('todo.loose', { ...row, value: { ...home.todo('loose'), planWorker: { agent: own } } });
    const result = await home.saved([{ ...first, agent: offered }, { id: 'check', title: 'Check', agent: offered }]);
    expect(result.tasks.map(({ agent }) => agent)).toEqual([own, offered]);
    expect(home.todo('loose').planWorker).toEqual({ agent: own });
  });

  it('revises the authored fields and dependencies of an issue-matched Task in place', async () => {
    const home = planHome({ ownKey: new Set() });
    const check = { id: 'check', title: 'Check' };
    const original = await home.saved([first, check]);
    const revised = [{ ...first, title: 'Repair', details: 'New context', howTested: 'Run the suite', blockedBy: ['check'] }, check];
    const result = await home.saved(revised, { revision: await review(home, revised) });
    expect(result.tasks).toEqual(original.tasks);
    expect(home.todo(result.tasks[0]!.taskId)).toMatchObject({ title: 'Repair', notes: 'New context',
      howTested: 'Run the suite', blockedBy: [result.tasks[1]!.taskId] });
  });

  it.each(['edited by the person', 'under way'])('keeps an issue Task %s when a revision replaces its step', async condition => {
    const home = planHome({ ownKey: new Set() });
    const check = { id: 'check', title: 'Check' };
    const fix = { ...first, title: 'Fix X', details: 'Fix notes', howTested: 'Fix test' };
    const original = await home.saved([
      condition === 'under way' ? { ...fix, work: { state: 'working', attempt: working } } : fix,
      check,
    ]);
    const taskId = original.tasks[0]!.taskId;
    if (condition === 'edited by the person') {
      const row = home.rows.get(`todo.${taskId}`)!;
      const edited = updateTodoItemV1(home.todo(taskId), { notes: 'My notes', howTested: 'My test' }, 100);
      expect(await home.port.mutate([{ ...row, value: edited }])).toMatchObject({ success: true });
    } else {
      expect(home.todo(taskId)).toMatchObject({ state: 'started', attemptBinding: working });
    }
    const before = structuredClone(home.todo(taskId));
    const revised = [{ ...second, title: 'Verify X' }, check];
    const result = await home.saved(revised, { revision: await review(home, revised) });
    const replacement = result.tasks[0]!.taskId;
    expect(replacement).not.toBe(taskId);
    expect(home.todo(replacement)).toMatchObject({ title: 'Verify X', about });
    expect(home.todo(taskId)).toEqual(before);
  });

  it('keeps an issue Task under way across two revisions when a later step names its issue', async () => {
    const home = planHome({ ownKey: new Set() });
    const check = { id: 'check', title: 'Check' };
    const fix = { ...first, details: 'Fix notes', howTested: 'Fix test', work: { state: 'working' as const, attempt: working } };
    const original = await home.saved([fix, check]);
    const taskId = original.tasks[0]!.taskId;
    const before = structuredClone(home.todo(taskId));
    expect(before).toMatchObject({ state: 'started', attemptBinding: working });

    const kept = await home.saved([check], { revision: await review(home, [check]) });
    expect(kept.tasks).toEqual(original.tasks.slice(1));
    expect(home.todo(taskId)).toEqual(before);

    const revised = [second, check];
    expect(await home.check(revised, { compare: true })).toMatchObject({
      status: 'refused', reason: 'task_plan_changed', comparison: { added: ['verify'] },
    });
    const result = await home.saved(revised, { revision: await review(home, revised) });
    expect(result.tasks[0]!.taskId).not.toBe(taskId);
    expect(result.tasks[1]).toEqual(original.tasks[1]);
    expect(home.todo(result.tasks[0]!.taskId)).toMatchObject({ title: 'Verify', about });
    expect(home.todo(taskId)).toEqual(before);
  });

  it('adds a new plan blocker to an unchanged adopted step with its own blockers', async () => {
    const home = planHome({ ownKey: new Set() });
    const check = { id: 'check', title: 'Check' };
    home.rows.set('todo.personal-gate', { key: 'todo.personal-gate', version: 0,
      value: createTodoItemV1({ id: 'personal-gate', title: 'Personal gate' }, 0) });
    home.rows.set('todo.loose', { key: 'todo.loose', version: 0,
      value: createTodoItemV1({ id: 'loose', title: 'My title', notes: 'My notes', about, blockedBy: ['personal-gate'] }, 0) });
    const original = await home.saved([first, check]);
    expect(original.tasks[0]?.taskId).toBe('loose');
    const revised = [{ ...first, blockedBy: ['check'] }, check];
    expect(await home.check(revised, { compare: true })).toMatchObject({
      status: 'refused', reason: 'task_plan_changed', comparison: { dependenciesChanged: ['loose'] },
    });
    const result = await home.saved(revised, { revision: await review(home, revised) });
    expect(result.tasks).toEqual(original.tasks);
    expect(home.todo('loose')).toMatchObject({ title: 'My title', notes: 'My notes', blockedBy: ['personal-gate', original.tasks[1]!.taskId] });
  });

  it('returns a choice for the person, and an Agent saves without taking either loose row', async () => {
    const home = planHome({ ownKey: new Set() });
    seed(home, 'loose-one');
    seed(home, 'loose-two');
    const tasks = [first, { id: 'verify', title: 'Verify' }];
    const task = { ownerAccountId: scope.accountId, taskId: 'loose-two' };
    expect(await home.save(tasks)).toMatchObject({ status: 'task_choices', planTaskId: 'fix',
      choices: expect.arrayContaining([{ task, title: 'loose-two' }]) });
    expect(home.writes).toHaveLength(0);
    const chosen = await home.saved(tasks, { useTasks: { fix: task } });
    expect(chosen.tasks[0]?.taskId).toBe('loose-two');
    expect(home.todo('loose-one').parentId).toBeUndefined();
    const agent = planHome({ ownKey: new Set() });
    seed(agent, 'loose-one');
    seed(agent, 'loose-two');
    const result = await executeInternalTaskAction({ actionId: 'tasks.internal.create',
      input: { plan: { source, sessionId: 'lead', tasks } }, scope, port: agent.port,
      requireCurrent() {}, createId: () => 'unused', acceptanceAuthor: { kind: 'session', sessionId: 'lead' } });
    expect(result).toMatchObject({ status: 'plan_applied' });
    expect(agent.todo('loose-one').parentId).toBeUndefined();
    expect(agent.todo('loose-two').parentId).toBeUndefined();
  });

  it('moves loose work into the job and replays its saved identity without writing', async () => {
    const home = planHome({ ownKey: new Set() });
    const about = { source: { pluginId: 'happier.linear', localId: 'issues' },
      kindId: 'issue', collisionScope: 'workspace', entryId: 'issue-1' };
    const loose = createTodoItemV1({ id: 'existing', title: 'What I called it', notes: 'Keep my notes', about }, 0);
    home.rows.set('todo.existing', { key: 'todo.existing', value: loose, version: 3 });
    home.rows.set('todo.index', { key: 'todo.index', value: { undoneOrder: ['existing'], completedOrder: [] }, version: 0 });
    const tasks = [{ id: 'issue', title: 'Investigate', about }, { id: 'verify', title: 'Verify', blockedBy: ['issue'] }];
    const saved = await home.saved(tasks);
    expect(saved.tasks[0]).toEqual({ planTaskId: 'issue', taskId: 'existing' });
    expect(home.todo('existing')).toMatchObject({ title: loose.title, notes: loose.notes, about, parentId: saved.jobTaskId });
    expect(home.todo(saved.tasks[1]!.taskId).blockedBy).toEqual(['existing']);
    expect(home.writes).toHaveLength(1);
    expect(await home.saved(tasks)).toEqual(saved);
    expect(home.writes).toHaveLength(1);
    expect(await home.check([{ id: 'verify', title: 'Verify' }], { compare: true })).toMatchObject({
      status: 'refused', reason: 'task_plan_changed', comparison: { removable: [] },
    });
  });

  it('uses the target job Part first and otherwise moves loose work when revising a plan', async () => {
    const home = planHome({ ownKey: new Set() });
    const tasks = [{ id: 'initial', title: 'Initial' }, { id: 'verify', title: 'Verify' }];
    const first = await home.saved(tasks);
    const issue = { source: { pluginId: 'happier.linear', localId: 'issues' },
      kindId: 'issue', collisionScope: 'workspace', entryId: 'one' };
    const other = { ...issue, entryId: 'two' };
    const inJob = await home.run('tasks.internal.create', { fields: { title: 'Keep my title', about: issue, parentId: first.jobTaskId } });
    if (inJob.status !== 'applied') throw new Error(JSON.stringify(inJob));
    const { id } = inJob.todo;
    const existing = home.rows.get(`todo.${id}`);
    for (const [taskId, about] of [['still-loose', issue], ['move-me', other]] as const) {
      const key = `todo.${taskId}`;
      home.rows.set(key, { key, version: 3, value: createTodoItemV1({ id: taskId, title: taskId, about }, 0) });
    }
    const revised = [...tasks, { id: 'one', title: 'Proposed title', about: issue }, { id: 'two', title: 'Move it', about: other, blockedBy: ['one'] }];
    const preview = await home.check(revised, { compare: true });
    if (preview.status !== 'refused' || preview.reason !== 'task_plan_changed' || !preview.comparison) throw new Error(JSON.stringify(preview));
    const result = await home.saved(revised, { revision: { review: preview.comparison.review, remove: [] } });
    expect(result.tasks.slice(2)).toEqual([{ planTaskId: 'one', taskId: id }, { planTaskId: 'two', taskId: 'move-me' }]);
    expect(home.rows.get(`todo.${id}`)).toEqual(existing);
    expect(home.todo('still-loose').parentId).toBeUndefined();
    expect(home.todo('move-me')).toMatchObject({ parentId: first.jobTaskId, blockedBy: [id] });
    expect(await home.check(tasks, { compare: true })).toMatchObject({
      status: 'refused', reason: 'task_plan_changed', comparison: { removable: [] },
    });
  });

  it('uses the explicitly joined Task when the plan also names its issue', async () => {
    const home = planHome({ ownKey: new Set() });
    const about = { source: { pluginId: 'happier.linear', localId: 'issues' },
      kindId: 'issue', collisionScope: 'workspace', entryId: 'issue-1' };
    const loose = createTodoItemV1({ id: 'existing', title: 'What I called it', about }, 0);
    home.rows.set('todo.existing', { key: 'todo.existing', value: loose, version: 3 });
    const other = createTodoItemV1({ id: 'another-loose', title: 'Another loose Task', about }, 0);
    home.rows.set('todo.another-loose', { key: 'todo.another-loose', value: other, version: 3 });
    const tasks = [{ id: 'issue', title: 'Investigate', about }, { id: 'verify', title: 'Verify', about, blockedBy: ['issue'] }];
    const options = { joins: loose.id };
    const saved = await home.saved(tasks, options);
    expect(saved.tasks[0]).toEqual({ planTaskId: 'issue', taskId: loose.id });
    expect(home.todo(loose.id)).toMatchObject({ title: loose.title, about, parentId: saved.jobTaskId });
    expect(home.todo(saved.tasks[1]!.taskId).blockedBy).toEqual([loose.id]);
    expect(saved.tasks[1]!.taskId).not.toBe(other.id);
    expect(home.todo(other.id)).toEqual(other);
    expect(home.writes[0]?.map(({ key }) => key).sort())
      .toEqual([saved.jobTaskId, loose.id, saved.tasks[1]!.taskId, 'index'].map(id => `todo.${id}`).sort());
    expect(await home.saved(tasks, options)).toEqual(saved);
    expect(home.writes).toHaveLength(1);
  });
});

describe('Saving work underway', () => {
  it.each(['person', 'session', 'workflowRun', 'named'] as const)('sets the job Responsible from the save by %s', async who => {
    const home = planHome();
    const result = await executeInternalTaskAction({
      actionId: 'tasks.internal.create', input: { plan: { source, sessionId: 'lead', tasks: plan(who),
        ...(who === 'named' ? { owner: 'another' } : {}) } },
      scope, port: home.port, requireCurrent() {}, createId: () => 'unused',
      ...(who === 'session' ? { acceptanceAuthor: { kind: 'session' as const, sessionId: working.sessionId } } : {}),
      ...(who === 'workflowRun' || who === 'named'
        ? { acceptanceAuthor: { kind: 'workflowRun' as const, runId: 'run' } } : {}),
    });
    if (result.status !== 'plan_applied' || !result.jobTaskId) throw new Error(JSON.stringify(result));
    const root = home.todo(result.jobTaskId);
    expect(root.owner).toBe(who === 'person' ? scope.accountId : who === 'named' ? 'another' : undefined);
    expect(root).not.toHaveProperty('ask');
    for (const { taskId } of result.tasks) expect(home.todo(taskId)).not.toHaveProperty('owner');
  });

  it('commits the three real states together and offers only the open part to Ready Automation', async () => {
    const home = planHome();
    const { jobTaskId, tasks } = await home.saved(underway('a'), { source: workSource });
    const [open, inProgress, finished] = tasks.map(({ taskId }) => taskId);
    expect(home.writes).toHaveLength(1);
    expect(home.writes[0]?.map(({ key }) => key)).toEqual([jobTaskId, open, inProgress, finished, 'index'].map(id => `todo.${id}`));
    expect(home.todo(inProgress!)).toMatchObject({ state: 'started', attemptBinding: working,
      assignee: { kind: 'session', sessionId: working.sessionId }, claimedAt: expect.any(Number), blockedBy: [open] });
    expect(home.todo(finished!)).toMatchObject({ state: 'ready_for_review', settledClaim: { attempt: returned },
      assignee: { kind: 'session', sessionId: returned.sessionId }, runLink: returned, report: returnedWork.report,
      branch: returnedWork.branch, results: returnedWork.results, blockedBy: [open] });
    expect(home.todo(finished!).settledClaim).toEqual({ attempt: returned });
    for (const field of ['attemptBinding', 'claimedAt', 'takeReceipt', 'handoff']) expect(home.todo(finished!)).not.toHaveProperty(field);
    expect(await home.run('tasks.internal.list', { ready: true })).toMatchObject({ status: 'ok', todos: [{ id: open }],
      notReadyTasks: expect.arrayContaining([{ taskId: jobTaskId, ownerAccountId: scope.accountId, reason: 'task_group' }]) });
  });

  it('keeps a failed worker attempt without offering it to Ready Automation', async () => {
    const home = planHome();
    const attempt = { sessionId: 'stopped-worker', runId: 'stopped-run' };
    const fields = { source: workSource };
    const offer = [...underway('a'), { id: 'stopped', title: 'Run the tests', endedAttempt: attempt }];
    home.dropReply = true;
    expect(await home.save(offer, fields)).toMatchObject({ status: 'uncertain' });
    const recovered = await home.check(offer, fields);
    if (recovered.status !== 'plan_applied') throw new Error(JSON.stringify(recovered));
    const [open, , , stopped] = recovered.tasks.map(task => task.taskId);
    const stoppedTask = home.todo(stopped!)!;
    expect(stoppedTask).toMatchObject({ state: 'unstarted', parentId: recovered.jobTaskId });
    expect(hasTodoEarlierWorkV1(stoppedTask)).toBe(true);
    expect(matchTodoFormerWorkerSessionsV1(stoppedTask, ['unrelated', attempt.sessionId])).toEqual([attempt.sessionId]);
    expect(JSON.stringify(stoppedTask)).not.toContain(attempt.sessionId);
    expect(stoppedTask).not.toHaveProperty('attemptBinding');
    expect(stoppedTask).not.toHaveProperty('settledClaim');
    expect(await home.run('tasks.internal.list', { ready: true })).toMatchObject({ status: 'ok', todos: [{ id: open }] });
    const inventory = await home.run('tasks.internal.list', { includeAutomationReadiness: true });
    expect(inventory).toMatchObject({
      status: 'ok', todos: expect.arrayContaining([expect.objectContaining({ id: stopped, state: 'backlog', hadEarlierWorker: true,
        readiness: { ready: true } })]),
      manualStartOnlyTasks: [{ ownerAccountId: scope.accountId, taskId: stopped }],
    });
    expect(JSON.stringify(inventory)).not.toContain(attempt.sessionId);
    expect(JSON.stringify(inventory)).not.toContain('formerWorkers');
    expect(JSON.stringify(inventory)).not.toContain('workSaveEndedAttempt');
    const taken = await home.run('tasks.internal.transition', { taskId: stopped, expectedVersion: 0, state: 'started', claim: { kind: 'take' } });
    expect(taken, JSON.stringify(taken)).toMatchObject({ status: 'applied', todo: { state: 'started', attemptBinding: { sessionId: 'worker' } } });
  });

  it.each(['send to To do', 'finish and reopen'] as const)('offers a saved ended Task to Ready Automation after a person chooses to %s', async choice => {
    const home = planHome();
    const [task] = (await home.saved([{
      id: 'stopped', title: 'Run the tests', endedAttempt: { sessionId: 'stopped-worker' },
    }], { source: workSource })).tasks;
    const { taskId } = task!;
    expect(await home.run('tasks.internal.read', { taskId })).toMatchObject({
      status: 'applied', todo: { state: 'backlog', hadEarlierWorker: true },
    });
    if (choice === 'finish and reopen') {
      expect(await home.run('tasks.internal.transition', { taskId, expectedVersion: 0, state: 'completed' })).toMatchObject({
        status: 'applied', todo: { state: 'completed' },
      });
    }
    const expectedVersion = choice === 'finish and reopen' ? 1 : 0;
    expect(await home.run('tasks.internal.transition', { taskId, expectedVersion, state: 'unstarted' })).toMatchObject({
      status: 'applied', todo: { state: 'unstarted', hadEarlierWorker: true },
    });
    expect(await home.run('tasks.internal.list', { ready: true })).toMatchObject({
      status: 'ok', todos: [{ id: taskId, state: 'unstarted' }],
    });
  });

  it('grows a standalone Work Task after its helper has left Work', async () => {
    const home = planHome();
    const [first] = (await home.saved([{ id: 'first', title: 'Build' }], { source: workSource })).tasks;
    const second = await home.saved([{ id: 'second', title: 'Check' }], { source: { ...workSource, id: 'second' } });
    expect(second.jobTaskId).toBeDefined();
    expect(home.todo(first!.taskId)).toMatchObject({ parentId: second.jobTaskId });
  });

  it('still offers an ordinary Task again after its worker releases it', async () => {
    const home = planHome();
    const [task] = (await home.saved([{ id: 'existing', title: 'Build' }])).tasks;
    const taskId = task!.taskId;
    const taken = await home.run('tasks.internal.transition', { taskId, expectedVersion: 0, state: 'started',
      claim: { kind: 'take' } });
    expect(taken, JSON.stringify(taken)).toMatchObject({ status: 'applied' });
    const released = await home.run('tasks.internal.transition', { taskId, expectedVersion: 1, state: 'unstarted',
      claim: { kind: 'release' } });
    expect(released, JSON.stringify(released)).toMatchObject({ status: 'applied' });
    expect(await home.run('tasks.internal.list', { ready: true })).toMatchObject({ status: 'ok', todos: [{ id: taskId }] });
  });

  it('reuses one released Always-saved Run Task when manual Save follows', async () => {
    const home = planHome();
    const runName = savedWorkRunNameV1('helper-1');
    const source = { kind: 'session_work' as const, id: runName };
    const first = await home.saved([{ id: runName, title: 'Build', work: {
      state: 'working', attempt: { sessionId: 'lead', runId: 'helper-1' },
    } }], { source, sessionId: 'lead' });
    const taskId = first.tasks[0]!.taskId;
    expect(await home.run('tasks.internal.transition', { taskId, expectedVersion: 0, state: 'unstarted', claim: { kind: 'release' } }))
      .toMatchObject({ status: 'applied' });
    const second = await home.saved([{ id: runName, title: 'Build' }], { source, sessionId: 'lead' });
    expect(second.tasks).toEqual([{ planTaskId: runName, taskId }]);
    expect(await home.run('tasks.internal.list', {})).toMatchObject({ status: 'ok', todos: [{ id: taskId }] });
  });

  it('keeps an Always-saved helper Task taken while manual Save adds the next helper once', async () => {
    const home = planHome();
    const firstName = savedWorkRunNameV1('helper-1');
    const secondName = savedWorkRunNameV1('helper-2');
    const source = { kind: 'session_work' as const, id: firstName };
    const first = await home.saved([{ id: firstName, title: 'Build', work: {
      state: 'working', attempt: { sessionId: 'lead', runId: 'helper-1' },
    } }], { source, sessionId: 'lead' });
    const firstTaskId = first.tasks[0]!.taskId;
    const manual = await home.saved([
      { id: firstName, title: 'Build', work: { state: 'working', attempt: { sessionId: 'lead', runId: 'helper-1' } } },
      { id: secondName, title: 'Check', work: { state: 'working', attempt: { sessionId: 'lead', runId: 'helper-2' } } },
    ], { source, sessionId: 'lead' });
    expect(manual.jobTaskId).toBeDefined();
    expect(manual.tasks.find(({ planTaskId }) => planTaskId === firstName)?.taskId).toBe(firstTaskId);
    const listed = await home.run('tasks.internal.list', {});
    if (listed.status !== 'ok') throw new Error('Expected the saved Tasks');
    expect(listed.todos.flatMap(todo => todo.savedLeadSessionId === undefined ? [] : [todo.id])).toEqual([manual.jobTaskId]);
    expect(home.todo(firstTaskId)).toMatchObject({ state: 'started' });
    const secondTask = manual.tasks.find(({ planTaskId }) => planTaskId === secondName)?.taskId;
    expect(secondTask).toBeDefined();
    expect(secondTask).not.toBe(firstTaskId);
    expect(home.todo(secondTask!)).toMatchObject({ state: 'started' });
  });

  it('compares a new version without changing the dependencies of finished work', async () => {
    const home = planHome();
    const [build, review, verify] = plan('a');
    const result = await home.saved([build!, review!, verify!]);
    const [buildId, reviewId] = result.tasks.map(({ taskId }) => taskId);
    for (const taskId of [buildId, reviewId]) {
      expect(await home.run('tasks.internal.transition', { taskId, state: 'completed' })).toMatchObject({ status: 'applied' });
    }
    const next = [build!, { ...review!, blockedBy: [], baseFromTaskId: undefined }, verify!, { id: 'release', title: 'Release' }];
    expect(await home.check(next, { compare: true })).toMatchObject({
      status: 'refused', reason: 'task_plan_changed',
      comparison: { added: ['release'], dependenciesChanged: [], underWay: [buildId, reviewId] },
    });
  });

  it('saves a failed helper once even when the offer and title change', async () => {
    const home = planHome();
    const old = { id: 'run:failed', title: 'Retry the build' };
    const next = { id: 'session:new', title: 'Inspect the deploy' };
    const first = await home.saved([old], { source: workSource });
    expect(await home.check([old])).toMatchObject({ status: 'refused', reason: 'task_plan_not_saved' });
    expect(await home.check([old], { source: workSource })).toEqual(first);
    const fields = { source: { ...workSource, id: next.id } };
    expect(await home.check([next, old], fields)).toMatchObject({ status: 'refused', reason: 'task_plan_not_saved' });
    const partial = await home.saved([next, { ...old, title: 'New attempt' }], fields);
    expect(partial.alreadySaved).toEqual([old.id]);
    expect(partial.jobTaskId).toEqual(expect.any(String));
    expect(home.todo(first.tasks[0]!.taskId).parentId).toBe(partial.jobTaskId);
    expect(partial.tasks[1]).toEqual(first.tasks[0]);
    expect(home.todo(first.tasks[0]!.taskId).title).toBe(old.title);
    expect(home.writes[1]?.map(row => row.key)).toEqual([
      `todo.${partial.jobTaskId}`, `todo.${partial.tasks[0]!.taskId}`, `todo.${first.tasks[0]!.taskId}`, 'todo.index',
    ]);
    expect(await home.saved([next, old], fields)).toEqual({ ...partial, alreadySaved: [next.id, old.id] });
    expect(home.writes).toHaveLength(2);
  });

  it('retries overlapping saves from two devices with only their new helpers', async () => {
    const home = planHome();
    const common = { id: 'run:common', title: 'Build' };
    const other = { id: 'run:other', title: 'Lint' };
    const own = { id: 'run:own', title: 'Test' };
    let winner: Awaited<ReturnType<typeof home.saved>> | undefined;
    home.beforeWrite = async () => { winner = await home.saved([other, common], { source: workSource }); };
    const saved = await home.saved([common, own], { source: { ...workSource, id: common.id } });
    expect(saved).toMatchObject({ alreadySaved: [common.id] });
    expect(saved.jobTaskId).toBe(winner?.jobTaskId);
    expect(saved.tasks[0]).toEqual(winner?.tasks[1]);
    expect(home.todo(saved.tasks[1]!.taskId).parentId).toBe(winner?.jobTaskId);
    expect(home.rows.size).toBe(5);
  });

  it.each([false, true])('leaves two deleted helpers deleted and saves the new one (rollback conflict: %s)', async rollbackConflict => {
    const home = planHome({ rollbackConflict });
    const old = [{ id: 'run:old-a', title: 'First task' }, { id: 'run:old-b', title: 'Second task' }];
    const fields = { source: workSource };
    const first = await home.saved(old, fields);
    for (const { taskId } of first.tasks) home.remove(taskId);
    const next = { id: 'run:new', title: 'The new task' };
    const saved = await home.saved(rollbackConflict ? [next, ...old] : [...old, next], fields);
    expect(saved).toMatchObject({ alreadySaved: old.map(task => task.id), tasks: [{ planTaskId: next.id }] });
    expect(saved.jobTaskId).toBe(first.jobTaskId);
    expect(home.todo(saved.tasks[0]!.taskId).parentId).toBe(first.jobTaskId);
    expect(home.writes).toHaveLength(rollbackConflict ? 4 : 3);
    expect(home.writes.at(-1)?.map(row => row.key)).toEqual([
      `todo.${first.jobTaskId}`, `todo.${saved.tasks[0]!.taskId}`, 'todo.index',
    ]);
    for (const { taskId } of first.tasks) expect(home.todo(taskId)).toBeNull();

    // The Home names one key only in a race; its ordinary answer names them all.
    if (rollbackConflict) return;
    expect(await home.save(old, fields)).toMatchObject({ status: 'refused', reason: 'task_plan_deleted' });
    const copy = await home.saved(old, { ...fields, copy: true });
    expect(copy.tasks.map(task => task.taskId)).not.toEqual(first.tasks.map(task => task.taskId));
    expect(await home.saved(old, { ...fields, copy: true })).toEqual(copy);
    expect(await home.save(old, fields)).toMatchObject({ status: 'refused', reason: 'task_plan_deleted' });
  });

  it('keeps an open part blocked until its Save-recorded result is completed', async () => {
    const home = planHome();
    const saved = await home.saved([
      { id: 'returned', title: 'Find the cause', work: returnedWork },
      { id: 'open', title: 'Verify the fix', blockedBy: ['returned'] },
    ], { source: workSource });
    const [blocker, waiting] = saved.tasks.map(task => task.taskId);
    expect(await home.run('tasks.internal.list', { ready: true })).toMatchObject({
      status: 'ok', todos: [], notReadyTasks: expect.arrayContaining([
        { taskId: waiting, ownerAccountId: scope.accountId, reason: 'blocker_not_terminal' },
      ]),
    });
    expect(await home.run('tasks.internal.transition', { taskId: blocker, expectedVersion: 0, state: 'completed' }))
      .toMatchObject({ status: 'applied', todo: { state: 'completed' } });
    expect(await home.run('tasks.internal.list', { ready: true }))
      .toMatchObject({ status: 'ok', todos: [{ id: waiting }] });
  });

  it('refreshes the first lead claim and preserves the same worker’s second claim on another Save', async () => {
    const home = planHome();
    const runId = 'lead-workflow';
    const fields = { source: workSource };
    const part = { id: savedWorkWorkflowPartNameV1(runId, { blockId: 'draft', scope: [] }), title: 'Write draft' };
    const first = await home.saved([{ ...part, work: { state: 'working', attempt: { sessionId: 'lead', runId } } }], fields);
    const taskId = first.tasks[0]!.taskId;
    expect(home.todo(taskId)).toMatchObject({ state: 'started', attemptBinding: { sessionId: 'lead', runId } });

    await home.saved([{ ...part, work: { state: 'working', attempt: working } }], fields);
    expect(home.todo(taskId)).toMatchObject({ state: 'started', attemptBinding: working });
    expect(hasTodoEarlierWorkV1(home.todo(taskId))).toBe(false);

    await expect(home.run('tasks.internal.transition', { taskId, expectedVersion: 1, state: 'ready_for_review',
      claim: { kind: 'result', report: 'First result' } }, working))
      .resolves.toMatchObject({ status: 'applied', todo: { state: 'ready_for_review', report: 'First result' } });
    await expect(home.run('tasks.internal.transition', { taskId, expectedVersion: 2, state: 'started',
      claim: { kind: 'take', replaceAttempt: working, requestChanges: true, returnVersion: 2 } }, working))
      .resolves.toMatchObject({ status: 'applied', todo: { state: 'started' } });
    const secondClaim = home.rows.get(`todo.${taskId}`);
    expect(home.todo(taskId)).toMatchObject({ state: 'started', attemptBinding: working });
    expect(hasTodoEarlierWorkV1(home.todo(taskId))).toBe(true);

    const refreshed = await home.saved([{ ...part, work: { state: 'returned', attempt: working, report: 'First result' } }], fields);
    expect(refreshed.tasks).toEqual(first.tasks);
    expect(home.rows.get(`todo.${taskId}`)).toEqual(secondClaim);
  });

  it('finds the same saved work after a lost reply and after the working helper returns', async () => {
    const home = planHome();
    const fields = { source: workSource };
    home.dropReply = true;
    expect(await home.save(underway('a'), fields)).toMatchObject({ status: 'uncertain' });
    const offer = underway('a');
    const found = await home.check(offer, fields);
    if (found.status !== 'plan_applied') throw new Error(JSON.stringify(found));
    expect(found.tasks.map(task => task.planTaskId)).toEqual(offer.map(task => task.id));
    // The job keeps the chat it came from, so that chat can still hand it over.
    expect(home.todo(found.jobTaskId!)).toMatchObject({ planOrigin: { sessionId: 'lead', source: { kind: 'session_work', id: found.jobTaskId } } });
    expect(await home.save(offer, fields)).toEqual({ ...found, alreadySaved: offer.map(task => task.id) });
    expect(home.writes).toHaveLength(1);
    const taskId = found.tasks[1]!.taskId;
    expect(await home.run('tasks.internal.transition', { taskId, expectedVersion: 0, state: 'ready_for_review',
      claim: { kind: 'result', report: 'Fixed' } }, working)).toMatchObject({ status: 'applied', todo: {
      state: 'ready_for_review', lastReturned: { by: working, version: 1 }, report: 'Fixed', runLink: working,
    } });
    const savedResultId = found.tasks[2]!.taskId;
    const listed = InternalTaskListOutputSchema.parse(await home.run('tasks.internal.list', {}));
    if (listed.status !== 'ok') throw new Error('Expected the saved plan in the Task list');
    expect(listed.todos.find(todo => todo.id === taskId)?.lastReturned).toEqual({ by: working, version: 1 });
    expect(listed.todos.find(todo => todo.id === savedResultId)?.lastReturned).toEqual({
      by: returned, version: 0, addedAtSave: true,
    });
    for (const [id, lastReturned] of [
      [taskId, { by: working, version: 1 }],
      [savedResultId, { by: returned, version: 0, addedAtSave: true }],
    ] as const) {
      const read = InternalTaskReadOutputSchema.parse(await home.run('tasks.internal.read', { taskId: id }));
      if (read.status !== 'applied') throw new Error('Expected an exact Task read');
      expect(read.todo.lastReturned).toEqual(lastReturned);
    }
    const next = underway('a');
    next[1]!.work = { state: 'returned', attempt: working, report: 'Fixed' };
    expect(await home.check(next, fields)).toEqual(found);
    expect(await home.save(next, fields)).toEqual({ ...found, alreadySaved: next.map(task => task.id) });
    expect(home.todo(taskId)).not.toHaveProperty('attemptBinding');
    expect(home.writes).toHaveLength(2);
  });

  it('reopens work underway after a 0.2 title edit, done toggles and reorder', async () => {
    const home = planHome();
    const { jobTaskId, tasks } = await home.saved(underway('a'), { source: workSource });
    const [open, inProgress, finished] = tasks.map(({ taskId }) => taskId);
    // 0.2 spreads the latest stored Task, edits only title or done/timestamps, and reorders the index separately.
    const legacyRow = (id: string, fields: Partial<TodoItemV1>) => ({
      ...home.rows.get(`todo.${id}`)!,
      value: JSON.parse(JSON.stringify({ ...home.todo(id), ...fields })),
    });
    const read = async (taskId: string) => InternalTaskReadOutputSchema.parse(await home.run('tasks.internal.read', { taskId }));
    const write = async (...mutations: AccountJsonKvMutation[]) => expect((await home.port.mutate(mutations)).success).toBe(true);
    const order = (undoneOrder: (string | undefined)[], completedOrder: string[] = []) => ({
      ...home.rows.get('todo.index')!, value: { undoneOrder, completedOrder },
    });
    await write(legacyRow(finished!, { title: 'Edited by the old App', updatedAt: 2 }));
    await write(legacyRow(inProgress!, { done: true, updatedAt: 3, completedAt: 3 }),
      order([jobTaskId, open, finished], [inProgress!]));
    expect(await read(inProgress!)).toMatchObject({ status: 'applied', todo: { state: 'completed', parentId: jobTaskId, attemptBinding: working } });
    await write(legacyRow(inProgress!, { done: false, updatedAt: 4, completedAt: undefined }),
      order([jobTaskId, open, finished, inProgress]));
    await write(order([open, jobTaskId, finished, inProgress]));
    expect(await read(inProgress!)).toMatchObject({ status: 'applied', todo: { state: 'started', parentId: jobTaskId, attemptBinding: working } });
    expect(await read(finished!)).toMatchObject({ status: 'applied', todo: { title: 'Edited by the old App',
      state: 'ready_for_review', parentId: jobTaskId, report: returnedWork.report, lastReturned: { by: returned, version: 0 } } });
    expect(home.todo(finished!).settledClaim).toEqual({ attempt: returned });
    expect(await read(jobTaskId!)).toMatchObject({ status: 'applied', todo: { group: true } });
  });

  it('joins a taken Task once across two devices and keeps the original offer and Task intact', async () => {
    const home = planHome();
    const first = [{ id: 'solo', title: 'Original work' }];
    const original = await home.saved(first);
    const joins = original.tasks[0]!.taskId;
    await home.run('tasks.internal.transition', { taskId: joins, expectedVersion: 0, state: 'started', claim: { kind: 'take' } });
    await home.run('tasks.internal.edit', { taskId: joins, fields: { title: 'Edited title', notes: 'Keep my notes' } });
    const row = home.rows.get(`todo.${joins}`)!;
    const before = { ...home.todo(joins), future: { label: 'Keep this too' } };
    row.value = before;
    const fields = { joins, source: workSource, sessionId: 'new-lead' };
    let other;
    home.beforeWrite = async () => { other = await home.saved([{ id: 'other', title: 'Second part' }], fields); };
    const joined = await home.saved([{ id: 'mine', title: 'Second part' }], fields);
    const { jobTaskId, tasks } = joined;
    expect(jobTaskId).toBeDefined();
    expect(other).toEqual({ ...joined, tasks: [{ planTaskId: 'other', taskId: tasks[0]!.taskId }] });
    expect(home.rows.get(`todo.${joins}`)).toEqual({ ...row, version: row.version + 1, value: { ...before, parentId: jobTaskId } });
    expect(home.todo(jobTaskId!)).toMatchObject({ group: true, planOrigin: { sessionId: 'lead', source } });
    expect(home.todo(tasks[0]!.taskId)).toMatchObject({ parentId: jobTaskId });
    expect(home.rows.get('todo.index')?.value).toMatchObject({ undoneOrder: [jobTaskId, joins, tasks[0]!.taskId], completedOrder: [] });
    expect(home.rows.size).toBe(4);
    expect(await home.check(first)).toEqual(original);
    const count = home.writes.length;
    expect(await home.save(first)).toEqual(original);
    expect(await home.check([{ id: 'check', title: 'Second part' }], fields)).toEqual({
      ...joined, tasks: [{ planTaskId: 'check', taskId: tasks[0]!.taskId }],
    });
    expect(home.writes).toHaveLength(count);
  });

  it('does not rejoin the surviving parts of a deleted job', async () => {
    const home = planHome();
    const original = await home.saved([{ id: 'solo', title: 'Original work' }]);
    const joins = original.tasks[0]!.taskId;
    const offer = [{ id: 'more', title: 'Second part' }];
    const fields = { joins, source: workSource };
    const { jobTaskId, tasks } = await home.saved(offer, fields);
    const partId = tasks[0]!.taskId;
    const ids = [jobTaskId!, joins, partId];
    const inventory = ids.map(id => ({ todo: home.todo(id), version: home.rows.get(`todo.${id}`)!.version }));
    const { changes } = await planTodoRemovalV1(scope.accountId, inventory, inventory[0]!, []);
    expect(await home.port.mutate([
      ...changes.map(({ todo, version }) => ({ key: `todo.${todo.id}`, version, value: todo })),
      { key: `todo.${jobTaskId}`, version: inventory[0]!.version, value: null },
    ])).toMatchObject({ success: true });
    expect(home.todo(joins)).not.toHaveProperty('parentId');
    expect(home.todo(partId)).not.toHaveProperty('parentId');
    const before = structuredClone(home.rows);
    const count = home.writes.length;
    const deleted = { status: 'refused', reason: 'task_plan_deleted' };
    expect(await home.check(offer, fields)).toEqual(deleted);
    expect(await home.save(offer, fields)).toEqual(deleted);
    expect(home.writes).toHaveLength(count);
    expect(home.rows).toEqual(before);
  });

  it.each([
    ['deleted', null, 'task_join_deleted'],
    ['already part of a job', { parentId: 'existing-job' }, 'task_join_already_parented'],
    ['already a job', { group: true }, 'task_join_group'],
  ] as const)('refuses to join a Task that is %s', async (_label, fields, reason) => {
    const home = planHome();
    home.rows.set('todo.solo', { key: 'todo.solo', version: 0,
      value: createTodoItemV1({ id: 'solo', title: 'First part', ...fields }, 1) });
    if (fields === null) home.remove('solo');
    const offer = [{ id: 'new', title: 'Second part' }];
    const options = { joins: 'solo' };
    expect(await home.check(offer, options)).toEqual({ status: 'refused', reason });
    expect(await home.save(offer, options)).toEqual({ status: 'refused', reason });
    expect(home.writes).toHaveLength(0);
  });
});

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
    expect(home.rows.get('todo.index')?.value).toMatchObject({ undoneOrder: [jobTaskId, build, review, verify], completedOrder: [] });
  });

  it('starts a branch successor while an ordinary successor still waits for review', async () => {
    const home = planHome();
    const { tasks } = await home.saved(plan('branch'));
    const [build, review, verify] = tasks.map(task => task.taskId);
    const transition = (taskId: string, expectedVersion: number, state: string, claim: unknown) =>
      home.run('tasks.internal.transition', { taskId, expectedVersion, state, claim });
    await expect(transition(build!, 0, 'started', { kind: 'take' })).resolves.toMatchObject({ status: 'applied' });
    await expect(transition(build!, 1, 'ready_for_review', { kind: 'result', branch: 'worker/returned' }))
      .resolves.toMatchObject({ status: 'applied' });

    const read = async (taskId: string) => InternalTaskReadOutputSchema.parse(await home.run('tasks.internal.read', { taskId }));
    await expect(read(review!)).resolves.toMatchObject({ todo: { readiness: { ready: true } } });
    await expect(home.run('tasks.internal.read', { taskId: review, start: { expectedVersion: 0 } })).resolves.toMatchObject({
      status: 'applied', start: { base: { source: 'predecessor', ref: 'worker/returned',
        predecessor: { ownerAccountId: scope.accountId, taskId: build } } },
    });
    await expect(read(verify!)).resolves.toMatchObject({ todo: { readiness: { ready: false, reason: 'blocker_not_terminal' } } });
    await expect(transition(review!, 0, 'started', { kind: 'take' })).resolves.toMatchObject({ status: 'refused', reason: 'task_not_ready' });
    await expect(transition(verify!, 0, 'started', { kind: 'take' })).resolves.toMatchObject({ status: 'refused', reason: 'task_not_ready' });
  });

  it.each(['removed dependency', 'deleted predecessor'] as const)(
    'starts without the old branch after a %s',
    async scenario => {
      const home = planHome();
      const { jobTaskId, tasks } = await home.saved(plan('branch'));
      const [build, review] = tasks.map(task => task.taskId);
      if (scenario === 'removed dependency') {
        expect(await home.run('tasks.internal.edit', { taskId: review, fields: { blockedBy: [] } }))
          .toMatchObject({ status: 'applied' });
      } else {
        const inventory = [build!, review!, tasks[2]!.taskId, jobTaskId!].map(id => ({
          todo: home.todo(id), version: home.rows.get(`todo.${id}`)!.version,
        }));
        const { changes } = await planTodoRemovalV1(scope.accountId, inventory, inventory[0]!, []);
        expect(await home.port.mutate([
          ...changes.map(({ todo, version }) => ({ key: `todo.${todo.id}`, version, value: todo })),
          { key: `todo.${build}`, version: inventory[0]!.version, value: null },
        ])).toMatchObject({ success: true });
      }
      expect(home.todo(review!)).toMatchObject({ planWorker: { baseFromTaskId: build } });
      const result = InternalTaskReadOutputSchema.parse(await home.run('tasks.internal.read', { taskId: review, start: {} }));
      expect(result).toMatchObject({ status: 'applied', start: { task: { taskId: review } } });
      if (result.status === 'applied') expect(result.start).not.toHaveProperty('base');
    },
  );

  it('keeps the offered Agent on the saved Task and reopens it without changing plan identity', async () => {
    const home = planHome();
    const agent = { kind: 'backend', backendId: 'codex' } as const;
    const authored = plan('choice');
    const draft = authored.map(task => task.id === 'choice-review' ? { ...task, agent } : task);
    const { tasks } = await home.saved(draft);
    const build = tasks.find(task => task.planTaskId === 'choice-build');
    const review = tasks.find(task => task.planTaskId === 'choice-review');
    expect(review && home.todo(review.taskId)).toMatchObject({
      blockedBy: [build?.taskId], planWorker: { baseFromTaskId: build?.taskId, agent },
    });
    expect((await home.saved(authored)).tasks).toEqual(tasks);
    expect(review?.agent).toEqual(agent);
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

  it('writes step parts once in Task descriptions across saves, copies and revisions', async () => {
    const home = planHome({ ownKey: new Set() });
    const [build, review, verify] = plan('a');
    const authored = [
      { ...build!, parts: ['Update the schema', 'Check the writer'] },
      { ...review!, parts: ['Read the draft'] },
      { ...verify!, details: 'Keep these notes' },
    ];
    const expected = ['Write the change\n\n- Update the schema\n- Check the writer', '- Read the draft', 'Keep these notes'];
    const notes = (saved: Awaited<ReturnType<typeof home.saved>>) => saved.tasks.map(({ taskId }) => home.todo(taskId).notes);

    const original = await home.saved(authored);
    expect(notes(original)).toEqual(expected);
    expect(await home.saved(authored)).toEqual(original);
    expect(notes(original)).toEqual(expected);

    const copy = await home.saved(authored, { copy: true });
    expect(copy.jobTaskId).not.toBe(original.jobTaskId);
    expect(notes(copy)).toEqual(expected);
    expect(await home.saved(authored, { copy: true })).toEqual(copy);

    const changed = [{ ...authored[0]!, parts: ['Check the reader'] }, authored[1]!, authored[2]!];
    const nextNotes = ['Write the change\n\n- Check the reader', ...expected.slice(1)];
    const preview = await home.check(changed, { compare: true });
    if (preview.status !== 'refused' || preview.reason !== 'task_plan_changed' || !preview.comparison) throw new Error(JSON.stringify(preview));
    const revision = { review: preview.comparison.review, remove: preview.comparison.removable };
    const revised = await home.saved(changed, { revision });
    expect(revised.jobTaskId).toBe(original.jobTaskId);
    expect(notes(revised)).toEqual(nextNotes);
    expect(await home.saved(changed, { revision })).toEqual(revised);
    expect(notes(revised)).toEqual(nextNotes);

    const revisedCopy = await home.saved(changed, { copy: true });
    expect(revisedCopy.jobTaskId).not.toBe(copy.jobTaskId);
    expect(notes(revisedCopy)).toEqual(nextNotes);
    expect(notes(copy)).toEqual(expected);
  });

  it('saves and copies Task checks, then keeps a hand-edited check out of plan removals', async () => {
    const home = planHome();
    const [build, review, verify] = plan('a');
    const authored = [
      { ...build!, howTested: 'Open the new order.' },
      { ...review!, howTested: 'Check the review queue.' },
      verify!,
    ];
    const { tasks } = await home.saved(authored);
    const [buildId, reviewId] = tasks.map(({ taskId }) => taskId);
    expect(home.todo(buildId!)).toMatchObject({ notes: 'Write the change', howTested: 'Open the new order.' });
    const copy = await home.saved(authored, { copy: true });
    expect(home.todo(copy.tasks[0]!.taskId)).toMatchObject({ howTested: 'Open the new order.' });
    expect(await home.run('tasks.internal.edit', {
      taskId: buildId, expectedVersion: 0, fields: { howTested: 'Check the refunded order.' },
    })).toMatchObject({ status: 'applied' });
    expect(await home.check([{ ...build!, howTested: 'Verify the receipt.' }, review!, verify!], { compare: true }))
      .toMatchObject({ status: 'refused', reason: 'task_plan_changed', comparison: {
        added: [build!.id, review!.id], removable: [reviewId], unchanged: expect.arrayContaining([buildId]),
      } });
    expect(home.todo(buildId!).howTested).toBe('Check the refunded order.');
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
    expect(home.rows.get('todo.index')?.value).toMatchObject({ undoneOrder: ['mine', jobTaskId, ...tasks.map(task => task.taskId)],
      completedOrder: [], later: { kept: true } });
  });

  it('keeps newer saved-plan fields on the private index when a revision removes a part', async () => {
    const home = planHome({ ownKey: new Set() });
    const first = await home.saved(plan('a'));
    const rootId = first.jobTaskId!;
    const removedId = first.tasks[2]!.taskId;
    const indexRow = home.rows.get('todo.index')!;
    const index = indexRow.value as { savedPlans: Record<string, { parts: { id: string }[] }> };
    const saved = index.savedPlans[rootId]!;
    const futurePlan = { label: 'private plan metadata' };
    const futureIndex = { label: 'private index metadata' };
    indexRow.value = { ...index, futureIndex, savedPlans: { ...index.savedPlans, [rootId]: {
      ...saved, futurePlan, parts: saved.parts.map(part => ({ ...part, futurePart: { task: part.id } })),
    } } };

    const revised = plan('b').slice(0, 2);
    const preview = await home.check(revised, { compare: true });
    if (preview.status !== 'refused' || preview.reason !== 'task_plan_changed' || !preview.comparison) {
      throw new Error(JSON.stringify(preview));
    }
    expect(preview.comparison.removable).toContain(removedId);
    expect(await home.save(revised, { revision: { review: preview.comparison.review, remove: [removedId] } }))
      .toMatchObject({ status: 'plan_applied', jobTaskId: rootId });
    expect(home.todo(removedId)).toBeNull();

    const persisted = home.rows.get('todo.index')!.value as typeof index;
    expect(persisted).toMatchObject({ futureIndex });
    expect.soft(persisted.savedPlans[rootId]).toMatchObject({ futurePlan });
    expect.soft(persisted.savedPlans[rootId]?.parts).toMatchObject(first.tasks.slice(0, 2).map(({ taskId }) => ({
      id: taskId, futurePart: { task: taskId },
    })));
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
