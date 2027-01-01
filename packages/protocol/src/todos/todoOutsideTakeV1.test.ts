import { describe, expect, it } from 'vitest';
import { executeInternalTaskAction, type AccountJsonKvCollectionPort } from './todoActionOperationsV1.js';
import { InternalTaskCreateOutputSchema } from '../actions/internalTaskActions.js';
import { createTodoItemV1, makeTodoGiveBackTakeKeyV1 } from './todoSessionLinkV1.js';
import type { TaskResourceClientOptionsV1 } from './taskResourceClientV1.js';
import { createActionExecutor } from '../actions/actionExecutor.js';
import { encodeBase64 } from '../crypto/base64.js';
import { ENCRYPTED_DATA_KEY_ENVELOPE_V1_BYTES } from '../crypto/encryptedDataKeyEnvelopeFormatV1.js';

const incidentIssueRef = (entryId: string) => ({
  source: { pluginId: 'happier.sentry', localId: 'sentry-issues' }, kindId: 'error-issue',
  collisionScope: 'sentry-home-and-organization', entryId,
});

describe('taking an outside issue', () => {
  const about = incidentIssueRef('outside-1');
  const start = (port: AccountJsonKvCollectionPort, sessionId: string, takeKey = sessionId, taskId = sessionId) => executeInternalTaskAction({
    actionId: 'tasks.internal.create', scope: { serverId: 'home', accountId: 'account' },
    port, requireCurrent() {}, createId: () => taskId,
    input: { fields: { title: 'Fix the issue', about }, claim: { kind: 'take', attemptBinding: { sessionId }, takeKey } },
  });

  it('rechecks a shared source blocker once and holds only future starts after it reopens', async () => {
    const { port, rows, writes } = planGraphFixture();
    for (const id of ['first', 'second']) {
      rows.set(`todo.${id}`, { key: `todo.${id}`, version: 0,
        value: { ...createTodoItemV1({ id, title: id }, 1), blockedBy: [about] } });
    }
    let status: 'open' | 'closed' | undefined;
    const reads: (readonly (typeof about)[])[] = [];
    const scope = { serverId: 'home', accountId: 'account' };
    const storage = { scope, port, requireCurrent() {}, createId: () => 'unused',
      readOutsideBlockers: async (refs: readonly (typeof about)[]) => {
        reads.push(refs);
        return refs.map(() => status);
      } };
    const recheck = () => executeInternalTaskAction({ ...storage, actionId: 'tasks.internal.list',
      input: { includeAutomationReadiness: true } });
    const take = (taskId: string) => executeInternalTaskAction({ ...storage, actionId: 'tasks.internal.transition',
      input: { taskId, expectedVersion: 0, state: 'started',
        claim: { kind: 'take', takeKey: taskId, attemptBinding: { sessionId: taskId } } } });

    await expect(recheck()).resolves.toMatchObject({ status: 'ok', todos: [
      { readiness: { ready: false, reason: 'blocker_unreadable' } },
      { readiness: { ready: false, reason: 'blocker_unreadable' } },
    ] });
    status = 'closed';
    await expect(recheck()).resolves.toMatchObject({ status: 'ok', todos: [
      { readiness: { ready: true } }, { readiness: { ready: true } },
    ] });
    await expect(take('first')).resolves.toMatchObject({ status: 'applied', todo: { state: 'started' } });
    status = 'open';
    await expect(take('second')).resolves.toMatchObject({ status: 'refused', reason: 'task_not_ready' });
    expect(rows.get('todo.first')?.value).toMatchObject({ state: 'started', attemptBinding: { sessionId: 'first' } });
    expect(writes).toHaveLength(1);
    expect(reads).toEqual([[about], [about], [about], [about]]);
  });

  it('writes blockers on reused Tasks and returns unapplied notes without overwriting', async () => {
    const { port, rows, writes } = planGraphFixture();
    const add = (id: string, fields: Record<string, unknown>) => executeInternalTaskAction({
      actionId: 'tasks.internal.create', scope: { serverId: 'home', accountId: 'account' },
      port, requireCurrent() {}, createId: () => id, input: { fields: { title: id, ...fields } },
    });
    await add('job', { group: true });
    await add('gate', {});
    await add('next', {});
    rows.set('todo.loose', { key: 'todo.loose', version: 0,
      value: createTodoItemV1({ id: 'loose', title: 'Loose', about, notes: 'Original notes', createdBy: 'account' }, 1) });
    const typedNotes = 'Notes submitted at Add';
    await expect(add('unused', { parentId: 'job', about, notes: typedNotes, blockedBy: ['gate'] }))
      .resolves.toMatchObject({ status: 'applied', unappliedNotes: typedNotes, todo: { id: 'loose', parentId: 'job',
        notes: 'Original notes', blockedBy: ['gate'] } });
    const again = () => add('unused', { parentId: 'job', about, blockedBy: ['next'] });
    await expect(again()).resolves.toMatchObject({ status: 'applied', todo: { id: 'loose', blockedBy: ['gate', 'next'] } });
    const before = writes.length;
    await expect(again()).resolves.toMatchObject({ status: 'applied' });
    expect(writes).toHaveLength(before);
    expect(rows.get('todo.loose')?.value).toMatchObject({ notes: 'Original notes' });
  });

  it('fills empty Add fields on loose work and names fields a same-job reuse kept', async () => {
    const { port, rows, writes } = planGraphFixture();
    const add = async (id: string, fields: Record<string, unknown>) => InternalTaskCreateOutputSchema.parse(await executeInternalTaskAction({
      actionId: 'tasks.internal.create', scope: { serverId: 'home', accountId: 'account' },
      port, requireCurrent() {}, createId: () => id, input: { fields: { title: id, ...fields } },
    }));
    await add('job', { group: true });
    rows.set('todo.loose', { key: 'todo.loose', version: 0,
      value: createTodoItemV1({ id: 'loose', title: 'Loose', about, labels: [], createdBy: 'account' }, 1) });
    const fields = { howTested: 'Check the receipt', owner: 'account', dueAt: 100, labels: ['fix'] };
    const input = { parentId: 'job', about };
    expect(await add('unused', { ...input, ...fields })).toMatchObject({
      status: 'applied', todo: { id: 'loose', ...fields },
    });
    const before = writes.length;
    const reply = await add('unused', { ...input, howTested: 'Check the invoice', owner: 'other', dueAt: 200, labels: ['verify'] });
    expect(reply).toMatchObject({ status: 'applied', todo: { id: 'loose', ...fields },
      unappliedFields: ['howTested', 'owner', 'dueAt', 'labels'],
    });
    expect(writes).toHaveLength(before);
    expect(await add('unused', { ...input, ...fields })).not.toHaveProperty('unappliedFields');
    expect(writes).toHaveLength(before);
  });

  it('returns a 20-Task list while the outside tracker is pending, then refreshes once on request', async () => {
    const { port, rows } = planGraphFixture();
    for (let i = 0; i < 20; i++) {
      const id = `task-${i}`;
      const key = `todo.${id}`;
      rows.set(key, { key, version: 0, value: { ...createTodoItemV1({ id, title: id }, i), blockedBy: [about] } });
    }
    const requests: (readonly (typeof about)[])[] = [];
    let release!: () => void;
    const pending = new Promise<void>(resolve => { release = resolve; });
    const list = (input: unknown) => executeInternalTaskAction({
      actionId: 'tasks.internal.list', scope: { serverId: 'home', accountId: 'account' }, input,
      port, requireCurrent() {}, createId: () => 'unused',
      readOutsideBlockers: async refs => { requests.push(refs); await pending; return refs.map(() => 'closed'); },
    });
    const local = list({});
    try {
      // Let the Home's local promises finish while the provider remains held.
      const first = await Promise.race([local, new Promise<null>(resolve => setImmediate(() => resolve(null)))]);
      expect(first).toMatchObject({ status: 'ok', todos: expect.arrayContaining([expect.objectContaining({ id: 'task-19', readiness: { ready: false, reason: 'blocker_unreadable' } })]) });
      if (first?.status !== 'ok') throw new Error('Expected the local inventory');
      expect(first.todos).toHaveLength(20);
      expect(requests).toEqual([]);
    } finally { release(); }
    const fresh = await list({ includeAutomationReadiness: true });
    if (fresh.status !== 'ok') throw new Error('Expected refreshed inventory');
    expect(fresh.todos.filter(todo => todo.readiness?.ready)).toHaveLength(20);
    expect(requests).toEqual([[about]]);
  });

  it('moves loose issue work once, keeps separate jobs, and consults the target before loose work', async () => {
    const { port, rows, writes } = planGraphFixture();
    const create = (id: string, fields: Record<string, unknown>) => executeInternalTaskAction({
      actionId: 'tasks.internal.create', scope: { serverId: 'home', accountId: 'account' },
      port, requireCurrent() {}, createId: () => id, input: { fields: { title: id, ...fields } },
    });
    for (const id of ['first-job', 'second-job']) await create(id, { group: true });
    await create('phase', { group: true, parentId: 'first-job' });
    const seed = (id: string, fields: Partial<Parameters<typeof createTodoItemV1>[0]> = {}) => {
      const key = `todo.${id}`;
      rows.set(key, { key, version: 0, value: createTodoItemV1({ id, title: id, about, createdBy: 'account', ...fields }, 1) });
    };
    seed('loose', { notes: 'Keep my notes' });
    seed('colleague', { owner: 'others' });
    seed('finished', { state: 'completed' });

    expect(await create('unused', { parentId: 'phase', about })).toMatchObject({
      status: 'applied', todo: { id: 'loose', parentId: 'phase', about, notes: 'Keep my notes' },
    });
    expect(await create('independent', { parentId: 'second-job', about })).toMatchObject({
      status: 'applied', todo: { id: 'independent', parentId: 'second-job', about },
    });
    seed('next-loose');
    const before = new Map(rows);
    const writesBefore = writes.length;
    expect(await create('unused', { parentId: 'first-job', about })).toMatchObject({
      status: 'applied', todo: { id: 'loose', parentId: 'phase', about },
    });
    expect(writes).toHaveLength(writesBefore);
    expect(rows).toEqual(before);
    for (const id of ['colleague', 'finished', 'next-loose']) expect(rows.get(`todo.${id}`)?.value).not.toHaveProperty('parentId');
  });

  it('honors an explicit Task choice only while it is a candidate for this Add', async () => {
    const { port, rows, writes } = planGraphFixture();
    const run = (input: unknown, id = 'job') => executeInternalTaskAction({ actionId: 'tasks.internal.create',
      input, scope: { serverId: 'home', accountId: 'account' }, port, requireCurrent() {}, createId: () => id });
    await run({ fields: { title: 'Release', group: true } });
    for (const id of ['one', 'two']) {
      const key = `todo.${id}`;
      rows.set(key, { key, version: 0, value: createTodoItemV1({ id, title: id, about, createdBy: 'account' }, 1) });
    }
    const input = { fields: { title: 'Fix', about, parentId: 'job' } };
    expect(await run(input)).toMatchObject({ status: 'task_choices' });
    const useTask = { ownerAccountId: 'account', taskId: 'two' };
    expect(await run({ ...input, useTask })).toMatchObject({ status: 'applied', todo: { id: 'two', parentId: 'job' } });
    const before = writes.length;
    expect(await run({ ...input, useTask: { ...useTask, taskId: 'one' } })).toMatchObject({ status: 'refused', reason: 'task_conflict' });
    expect(await run({ ...input, useTask })).toMatchObject({ status: 'applied', todo: { id: 'two' } });
    expect(writes).toHaveLength(before);
    expect(rows.get('todo.one')?.value).not.toHaveProperty('parentId');
  });

  it('refuses direct outside Take before reading the Task inventory', async () => {
    const { port, rows } = planGraphFixture();
    const scope = { serverId: 'home', accountId: 'account' };
    const requests: string[] = [];
    const storage = {
      ...port,
      list: async prefix => { requests.push(prefix); return port.list(prefix); },
      read: async key => { requests.push(key); return port.read(key); },
    } satisfies AccountJsonKvCollectionPort;
    const executor = createActionExecutor({
      internalTaskAction: args => executeInternalTaskAction({ ...args, scope, port: storage,
        requireCurrent() {}, createId: () => 'worker' }),
    });
    const input = { fields: { title: 'Fix the issue', about },
      claim: { kind: 'take', takeKey: 'operation', attemptBinding: { sessionId: 'worker' } } };
    expect(await executor.execute('tasks.internal.create', input,
      { surface: 'ui', authority: 'account_automation', serverId: 'home', bypassApprovals: true },
    )).toMatchObject({ ok: false, errorCode: 'plugin_action_caller_required' });
    expect(rows.size).toBe(0);
    expect(requests).toEqual([]);
    expect(await executor.execute('tasks.internal.create', input, {
      surface: 'plugin', authority: 'account_automation', serverId: 'home', bypassApprovals: true,
      actionCaller: { kind: 'plugin', pluginId: 'happier.triage', contributionLocalId: 'sessions/start-entry-v1',
        materialization: { pluginId: 'happier.triage', machineId: 'machine', materializationId: 'triage-install' } },
    })).toMatchObject({ ok: true, result: { status: 'applied', todo: { about } } });
  });

  it('uses the first index revision to arbitrate two scans and returns the winner to the loser', async () => {
    const { port, rows } = planGraphFixture();
    let scans = 0;
    let release!: () => void;
    const scanned = new Promise<void>(resolve => { release = resolve; });
    const concurrentPort = { ...port, list: async () => {
      const snapshot = await port.list('todo.');
      if (++scans === 2) release();
      await scanned;
      return snapshot;
    } };
    const [first, second] = await Promise.all([start(concurrentPort, 'first'), start(concurrentPort, 'second')]);
    const winner = first.status === 'applied' ? 'first' : 'second';
    const loser = winner === 'first' ? second : first;
    expect(first.status === 'applied' || second.status === 'applied').toBe(true);
    expect(loser).toMatchObject({ status: 'task_claimed', task: { ownerAccountId: 'account', taskId: winner },
      holder: { sessionId: winner } });
    expect([...rows.keys()]).toEqual([`todo.${winner}`, 'todo.index']);
  });

  it.each([
    { change: 'was released', next: { state: 'unstarted', attemptBinding: undefined } },
    { change: 'belongs to another press of the same person', next: { takeReceipt: { key: 'another-send', requester: 'account' } } },
    { change: 'belongs to another Session', next: { attemptBinding: { sessionId: 'other' } } },
    { change: 'belongs to a Run of the same Session', next: { attemptBinding: { sessionId: 'worker', runId: 'run' } } },
    { change: 'cannot be read', next: null },
  ])('leaves a lost Take reply uncertain when the saved claim $change', async ({ next }) => {
    const { port, rows, writes } = planGraphFixture();
    let written = false;
    expect(await start({ ...port,
      read: async key => {
        if (written && next === null) throw new Error('read lost');
        return port.read(key);
      },
      mutate: async mutations => {
        await port.mutate(mutations);
        written = true;
        const row = rows.get('todo.worker')!;
        rows.set(row.key, { ...row, version: row.version + 1, value: { ...row.value as object, ...next } });
        throw new Error('lost response');
      },
    }, 'worker')).toMatchObject({ status: 'uncertain' });
    expect(writes).toHaveLength(1);
  });

  it('confirms its own claim after a lost write reply and acknowledges the same claimant on replay', async () => {
    const { port, writes } = planGraphFixture();
    const takeKey = makeTodoGiveBackTakeKeyV1('worker');
    expect(await start({ ...port, mutate: async mutations => {
      await port.mutate(mutations);
      throw new Error('lost response');
    } }, 'worker', takeKey)).toMatchObject({ status: 'applied', claimOwnedByCall: true,
      todo: { id: 'worker', version: 0, about, attemptBinding: { sessionId: 'worker' } } });
    const replay = await start(port, 'worker', takeKey);
    expect(replay).not.toHaveProperty('beforeTake');
    expect(replay).toMatchObject({ status: 'applied', claimOwnedByCall: true,
      todo: { id: 'worker', about, attemptBinding: { sessionId: 'worker' } } });
    const anotherTake = await start(port, 'worker', 'another-send');
    expect(anotherTake).toMatchObject({ status: 'applied',
      todo: { id: 'worker', about, attemptBinding: { sessionId: 'worker' } } });
    expect(anotherTake).not.toHaveProperty('claimOwnedByCall');
    expect(writes).toHaveLength(1);
    expect(await executeInternalTaskAction({ actionId: 'tasks.internal.edit',
      scope: { serverId: 'home', accountId: 'account' }, port, requireCurrent() {}, createId: () => 'unused',
      input: { taskId: 'worker', fields: { title: 'Updated' } },
    })).toMatchObject({ status: 'applied', todo: { about, title: 'Updated' } });
  });

  it.each(['person', 'agent', 'older caller'] as const)('projects a fresh create reply for the %s', async caller => {
    const { port } = planGraphFixture();
    const attemptBinding = { sessionId: 'worker' };
    const takeKey = caller === 'older caller' ? 'press' : makeTodoGiveBackTakeKeyV1('press');
    const result = InternalTaskCreateOutputSchema.parse(await executeInternalTaskAction({
      actionId: 'tasks.internal.create', scope: { serverId: 'home', accountId: 'account' },
      port, requireCurrent() {}, createId: () => 'worker',
      ...(caller === 'agent' ? { claimant: attemptBinding } : {}),
      input: { fields: { title: 'Fix the issue', about }, claim: { kind: 'take', attemptBinding, takeKey } },
    }));
    expect(result).toMatchObject({ status: 'applied', claimOwnedByCall: true, todo: { state: 'started' } });
    if (caller === 'person') expect(result).toHaveProperty('beforeTake', { takeKey, state: 'unstarted' });
    else expect(result).not.toHaveProperty('beforeTake');
  });

  it('keeps a Run bound to its reporting Session through replay, return and reopen', async () => {
    const { port } = planGraphFixture();
    const base = { scope: { serverId: 'home', accountId: 'account' }, port, requireCurrent() {}, createId: () => 'outside-task' };
    const attemptBinding = { sessionId: 'reporting-session', runId: 'first-run' };
    const second = { ...attemptBinding, runId: 'second-run' };
    const take = (attempt: typeof attemptBinding) => executeInternalTaskAction({
      ...base, actionId: 'tasks.internal.create', input: { fields: { title: 'Fix the issue', about },
        claim: { kind: 'take', attemptBinding: attempt, takeKey: attempt.runId } },
    });
    const won = await take(attemptBinding);
    expect(won).toMatchObject({ status: 'applied', claimOwnedByCall: true, todo: { about, attemptBinding } });
    if (won.status !== 'applied') throw new Error('Expected the first Run to take the issue');
    expect(await take(second)).toMatchObject({ status: 'task_claimed', holder: attemptBinding });
    expect(await take(attemptBinding)).toEqual(won);
    const returnTask = (claimant: typeof attemptBinding) => executeInternalTaskAction({
      ...base, actionId: 'tasks.internal.transition', claimant, input: { taskId: won.todo.id, expectedVersion: won.todo.version,
        state: 'ready_for_review', claim: { kind: 'result', report: 'Ready to review' } },
    });
    expect(await returnTask(second)).toMatchObject({ status: 'refused', reason: 'task_claim_lost' });
    expect(await returnTask(attemptBinding)).toMatchObject({ status: 'applied', todo: { runLink: attemptBinding } });
    expect(await executeInternalTaskAction({ ...base, actionId: 'tasks.internal.read', input: { taskId: won.todo.id } }))
      .toMatchObject({ status: 'applied', todo: { about, runLink: attemptBinding, state: 'ready_for_review', report: 'Ready to review' } });
  });

  it.each(['person', 'agent'] as const)('uses ordinary hold, Return and stored-field preservation for a %s', async who => {
    const { port, rows } = planGraphFixture();
    const scope = { serverId: 'home', accountId: 'account' };
    const attemptBinding = { sessionId: 'worker' };
    const base = { scope, port, requireCurrent() {}, createId: () => 'unused',
      ...(who === 'agent' ? { claimant: attemptBinding } : {}) };
    const taskId = 'prior-task';
    const todo = createTodoItemV1({ id: taskId, title: 'The existing Task', about }, 1);
    const hold = { by: { kind: 'person', accountId: scope.accountId }, reason: 'Discuss first', at: 2 };
    const key = `todo.${taskId}`;
    const futureAbout = { ...about, futureOrigin: 'keep' };
    rows.set(key, { key, version: 3, value: { ...todo, about: futureAbout, futureField: { keep: true }, hold } });
    const take = () => executeInternalTaskAction({ ...base, actionId: 'tasks.internal.create',
      input: { fields: { title: 'The tracker title', about }, claim: { kind: 'take', takeKey: 'press', attemptBinding } },
    });
    const normalTake = await executeInternalTaskAction({ ...base, actionId: 'tasks.internal.transition',
      input: { taskId, expectedVersion: 3, state: 'started', claim: { kind: 'take', takeKey: 'normal', attemptBinding } },
    });
    expect(normalTake).toEqual({ status: 'refused', reason: 'on_hold' });
    expect(await take()).toEqual({ ...normalTake, task: { ownerAccountId: scope.accountId, taskId } });
    expect(rows.get(key)?.version).toBe(3);
    expect(await executeInternalTaskAction({ ...base, actionId: 'tasks.internal.edit',
      input: { taskId, expectedVersion: 3, fields: { hold: null } },
    })).toMatchObject({ status: 'applied', clearedHold: hold });

    const won = await take();
    expect(won).toMatchObject({ status: 'applied', claimOwnedByCall: true, todo: { id: taskId, about, attemptBinding } });
    expect(rows.get(key)?.value).toMatchObject({ about: futureAbout, futureField: { keep: true } });
    expect(rows.get(key)?.value).not.toHaveProperty('hold');
    if (won.status !== 'applied') throw new Error('Expected the existing Task to be taken');
    const returned = await executeInternalTaskAction({ ...base, claimant: attemptBinding, actionId: 'tasks.internal.transition',
      input: { taskId, expectedVersion: won.todo.version, state: 'ready_for_review', claim: { kind: 'result', report: 'Review the fix' } },
    });
    const reopened = await executeInternalTaskAction({ ...base, actionId: 'tasks.internal.read', input: { taskId } });
    const published = { report: 'Review the fix',
      lastReturned: { by: attemptBinding, version: won.todo.version! + 1 }, state: 'ready_for_review' };
    expect(returned).toMatchObject({ status: 'applied', todo: published });
    expect(reopened).toMatchObject({ status: 'applied', todo: { ...published, about } });
    expect(rows.get(key)?.value).not.toHaveProperty('takeReceipt');
  });

  it('refreshes the index and the lookup once before reporting a second conflict', async () => {
    const { port } = planGraphFixture();
    const facts: string[] = [];
    expect(await start({ ...port,
      read: async key => { facts.push(key); return port.read(key); },
      list: async prefix => { facts.push(prefix); return port.list(prefix); },
      mutate: async () => ({ success: false, errors: [{ key: 'todo.index', version: 1, value: null }] }),
    }, 'worker')).toEqual({ status: 'refused', reason: 'task_conflict' });
    expect(facts).toEqual(['todo.index', 'todo.', 'todo.index', 'todo.']);
  });

  it.each([
    { saved: 'as Responsible', responsible: { owner: 'bob' } },
    { saved: 'as the person assigned, in the older form', responsible: { assignee: { kind: 'person', accountId: 'bob' } } },
  ] as const)('refuses a second Take when Bob is at work on the Task saved here $saved', async ({ responsible }) => {
    const { port, rows } = planGraphFixture();
    const holder = { sessionId: 'bobs-worker' };
    const bobs = { key: 'todo.bobs', version: 4,
      value: { ...createTodoItemV1({ id: 'bobs', title: 'Fix it later', about }, 1), ...responsible, attemptBinding: holder, claimedAt: 1, state: 'started' as const } };
    rows.set(bobs.key, structuredClone(bobs));

    await expect(start(port, 'worker')).resolves.toEqual({
      status: 'task_claimed', task: { ownerAccountId: 'account', taskId: 'bobs' }, holder,
    });
    expect([...rows.values()]).toEqual([bobs]);
  });

  it('takes the requester’s Task beside unstarted work saved here for Bob', async () => {
    const { port, rows } = planGraphFixture();
    const bobs = { key: 'todo.bobs', version: 4, value: { ...createTodoItemV1({ id: 'bobs', title: 'Fix it later', about }, 1), owner: 'bob' } };
    const mine = { key: 'todo.mine', version: 2, value: { ...createTodoItemV1({ id: 'mine', title: 'Fix it now', about }, 1), owner: 'account' } };
    rows.set(bobs.key, bobs);
    rows.set(mine.key, mine);
    await expect(start(port, 'worker')).resolves.toMatchObject({
      status: 'applied', todo: { id: 'mine', attemptBinding: { sessionId: 'worker' } },
    });
    expect(rows.get(bobs.key)).toEqual(bobs);
  });

  it('takes new work when only a job for the issue matches and preserves its other pieces', async () => {
    const { port, rows } = planGraphFixture();
    rows.set('todo.job', { key: 'todo.job', version: 2, value: createTodoItemV1({ id: 'job', title: 'Release', about }, 1) });
    rows.set('todo.piece', { key: 'todo.piece', version: 3, value: { ...createTodoItemV1({ id: 'piece', title: 'Check it' }, 1), parentId: 'job', owner: 'bob' } });
    await expect(start(port, 'mine')).resolves.toMatchObject({ status: 'applied', todo: { id: 'mine', attemptBinding: { sessionId: 'mine' } } });
    expect(rows.get('todo.job')).toMatchObject({ version: 2 });
    expect(rows.get('todo.piece')).toMatchObject({ version: 3 });
  });

  it.each([
    { state: 'idle', access: 'view' },
    { state: 'idle', access: 'edit' },
    { state: 'paused', access: 'view' },
    { state: 'paused parent', access: 'view' },
    { state: 'paused parent', access: 'edit' },
  ] as const)('handles a colleague’s $state Task with $access access', async ({ state, access }) => {
    const { port, rows } = planGraphFixture();
    const accountId = 'account';
    const hold = { at: 1, by: { kind: 'person', accountId: 'colleague' } };
    const todo = { ...createTodoItemV1({ id: 'colleague-task', title: 'The colleague Task', about }, 1),
      ...(state === 'paused' ? { hold } : state === 'paused parent' ? { parentId: 'job' } : {}) };
    const resource = { ownerAccountId: 'colleague', taskId: todo.id, version: 4, access,
      encryptionMode: 'e2ee', encryptedDataKey: encodeBase64(new Uint8Array(ENCRYPTED_DATA_KEY_ENVELOPE_V1_BYTES)),
      content: { t: 'encrypted', k: 'task', c: JSON.stringify(todo) } };
    const parent = { ...resource, taskId: 'job', content: { ...resource.content, c: JSON.stringify({
      ...createTodoItemV1({ id: 'job', title: 'The colleague job' }, 1), group: true, hold,
    }) } };
    const tasks = state === 'paused parent' ? [resource, parent] : [resource];
    const result = await executeInternalTaskAction({ actionId: 'tasks.internal.create',
      scope: { accountId, serverId: 'home' }, port, requireCurrent() {}, createId: () => 'new-task',
      input: { fields: { title: 'Fix', about }, claim: { kind: 'take', takeKey: 'press', attemptBinding: { sessionId: 'worker' } } },
      resources: { accountId, requireCurrent() {},
        request: async ({ method, path }) => {
          if (method === 'GET' && (path === '/v1/tasks' || path.startsWith('/v1/tasks?'))) {
            return { status: 200, body: { tasks, selectionApplied: true } };
          }
          if (method === 'GET' && path === '/v1/tasks/colleague/job' && state === 'paused parent') return { status: 200, body: parent };
          expect(path).toBe('/v1/tasks/colleague/colleague-task');
          expect(method).toBe('GET');
          return { status: 200, body: resource };
        },
        crypto: { randomBytes: length => new Uint8Array(length), openKey: async () => new Uint8Array(32),
          openAccount: async () => { throw new Error('Shared content uses its own key'); },
          open: async value => JSON.parse(value), seal: async value => JSON.stringify(value), sealAccount: async () => '' } },
    });
    if (state !== 'idle') {
      expect(result).toMatchObject({ status: 'refused', reason: 'on_hold',
        task: { ownerAccountId: 'colleague', taskId: 'colleague-task' } });
      expect(rows.has('todo.new-task')).toBe(false);
      return;
    }
    expect(result).toMatchObject({ status: 'applied', todo: { id: 'new-task', attemptBinding: { sessionId: 'worker' } } });
    expect(rows.get('todo.new-task')?.value).toMatchObject({ about, attemptBinding: { sessionId: 'worker' } });
  });

  it.each(['received', 'lost'])('arbitrates an explicit shared Take and replays its exact address with a %s write reply', async reply => {
    const todo = createTodoItemV1({ id: 'existing', title: 'The existing shared Task', about }, 1);
    const { port, rows } = planGraphFixture();
    let resource = { ownerAccountId: 'owner', taskId: todo.id, version: 4, access: 'edit', encryptionMode: 'e2ee',
      encryptedDataKey: encodeBase64(new Uint8Array(ENCRYPTED_DATA_KEY_ENVELOPE_V1_BYTES)),
      content: { t: 'encrypted', k: 'task', c: JSON.stringify(todo) } };
    let reads = 0;
    let release!: () => void;
    const concurrentReads = new Promise<void>(resolve => { release = resolve; });
    const request: TaskResourceClientOptionsV1['request'] = async ({ method, path, body }) => {
      if (method === 'GET') {
        const snapshot = resource;
        if (++reads === 2) release();
        await concurrentReads;
        return { status: 200, body: path === '/v1/tasks/owner/existing' ? snapshot : { tasks: [snapshot] } };
      }
      expect(path).toBe('/v1/tasks/owner/existing');
      const { content, expectedVersion } = body as { content: typeof resource.content; expectedVersion: number };
      if (expectedVersion !== resource.version) return { status: 409, body: { error: 'task_version_conflict' } };
      resource = { ...resource, version: resource.version + 1, content };
      if (reply === 'lost') throw new Error('write response lost');
      return { status: 200, body: resource };
    };
    const address = { ownerAccountId: 'owner', taskId: todo.id };
    const claim = { kind: 'take', takeKey: 'operation', attemptBinding: { sessionId: 'worker' } };
    const run = (accountId: string, actionId: 'tasks.internal.create' | 'tasks.internal.transition', input: unknown) =>
      executeInternalTaskAction({ actionId, input, scope: { accountId, serverId: 'home' }, port, requireCurrent() {},
        createId: () => 'unused', resources: { accountId, requireCurrent() {}, request,
          crypto: { randomBytes: length => new Uint8Array(length), openKey: async () => new Uint8Array(32),
            openAccount: async () => { throw new Error('Shared content uses its own key'); },
            open: async value => JSON.parse(value), seal: async value => JSON.stringify(value), sealAccount: async () => '' } },
      });
    const take = (accountId: string) => run(accountId, 'tasks.internal.transition', {
      ...address, expectedVersion: 4, state: 'started', claim,
    });
    const requesters = ['requester', 'another-account'];
    const results = await Promise.all(requesters.map(take));
    const winner = results.findIndex(result => result.status === 'applied');
    expect(winner).toBeGreaterThanOrEqual(0);
    expect(results[winner]).toMatchObject({ status: 'applied', todo: { id: todo.id, ownerAccountId: 'owner', title: todo.title } });
    expect(results[1 - winner]).toEqual({ status: 'refused', reason: 'task_claimed' });
    expect(await run(requesters[winner], 'tasks.internal.create', {
      fields: { title: 'Incoming title', about }, claim: { ...claim, replay: address },
    })).toEqual(results[winner]);
    expect(resource.version).toBe(5);
    expect(rows.size).toBe(0);
  });
});

function planGraphFixture() {
  const rows = new Map<string, { key: string; value: unknown; version: number }>();
  const writes: unknown[] = [];
  const port: AccountJsonKvCollectionPort = {
    read: async key => rows.get(key) ?? { value: null, version: -1 },
    list: async () => [...rows.values()],
    mutate: async mutations => {
      writes.push(mutations);
      const errors = mutations.flatMap(mutation => {
        const previous = rows.get(mutation.key) ?? { key: mutation.key, value: null, version: -1 };
        return mutation.version === previous.version ? [] : [previous];
      });
      if (errors.length) return { success: false, errors };
      return { success: true, results: mutations.map(mutation => {
        const row = { ...mutation, version: mutation.version + 1 };
        rows.set(row.key, row);
        return { key: row.key, version: row.version };
      }) };
    },
  };
  return { rows, writes, port };
}
