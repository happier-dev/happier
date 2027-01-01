import { describe, expect, it } from 'vitest';

import {
  applyTodoSessionLinkV1, buildTodoSessionLinkKeyV1, TodoItemV1Schema, TodoItemV1StoredSchema,
  TodoSessionLinkInputV1Schema, type TodoItemV1,
  bindTodoClaimV1, createTodoItemV1, digestTodoWorkerSessionIdV1, matchTodoFormerWorkerSessionsV1, updateTodoItemV1, changeTodoAskV1, transitionTodoItemV1, transitionTodoClaimV1, resolveTodoStateV1,
  projectTodoSessionLinkFailureV1,
  handoverTodoSavedLeadV1, readTodoLeadSessionIdV1, resolveTodoSessionLinkInputV1,
  hasTodoEarlierWorkV1, readTodoClaimedSessionIdV1, selectTodoStatusSessionsV1,
} from './todoSessionLinkV1.js';

import { projectTodoLastReturnV1, readTodoReturnAcceptanceV1 } from './todoLinkedTaskV1.js';

describe('stored Todo session linking', () => {
  it('uses the saved Session assignee and Plan origin without treating linked Sessions as leads', () => {
    const stored = { id: 'task', title: 'Saved job', done: false, createdAt: 1, updatedAt: 1,
      linkedSessions: { unrelated: { title: 'Another link', linkedAt: 1 } } };
    const saved = TodoItemV1StoredSchema.parse({ ...stored,
      planOrigin: { sessionId: 'original', source: { kind: 'plan_run', id: 'run' }, digest: 'digest' } });
    const assigned = TodoItemV1StoredSchema.parse({ ...saved, assignee: { kind: 'session', sessionId: 'new-lead' } });
    expect(readTodoLeadSessionIdV1(assigned)).toBe('new-lead');
    expect(readTodoLeadSessionIdV1(saved)).toBe('original');
    expect(readTodoLeadSessionIdV1(TodoItemV1StoredSchema.parse(stored))).toBeNull();
  });

  it('defaults omitted Session qualifiers even when an adapter supplies optional undefined properties', () => {
    const scope = { serverId: 'home', accountId: 'viewer' };
    const input = TodoSessionLinkInputV1Schema.parse({ taskId: 'task', session: {
      sessionId: 'accepted', serverId: undefined, accountId: undefined,
    } });
    expect(resolveTodoSessionLinkInputV1(input, scope)).toEqual({ scope, taskId: 'task', session: { ...scope, sessionId: 'accepted' } });
  });
  it('keeps the task owner separate from the viewer when interpreting predecessor bare Session links', async () => {
    const input = { scope: { serverId: 'home', accountId: 'viewer' }, ownerAccountId: 'owner', taskId: 'task',
      session: { serverId: 'home', accountId: 'viewer', sessionId: 'existing' } };
    expect(TodoSessionLinkInputV1Schema.safeParse(input).success).toBe(true);
    let published: TodoItemV1 | undefined;
    await applyTodoSessionLinkV1(input, {
      read: async () => ({ value: predecessor, version: 1 }),
      compareAndSet: async () => ({ success: true, version: 2 }),
    }, { requireCurrent: () => {}, publish: todo => { published = todo; } });
    expect(published?.linkedSessions).toMatchObject({ existing: predecessor.linkedSessions.existing,
      [buildTodoSessionLinkKeyV1(input.session)]: { session: input.session } });
  });

  it('preserves a next-request task denial instead of reporting an uncertain link write', async () => {
    const input = { scope: { serverId: 'home', accountId: 'viewer' }, taskId: 'task',
      session: { serverId: 'home', accountId: 'viewer', sessionId: 'existing' } };
    try {
      await applyTodoSessionLinkV1(input, {
        read: async () => { throw Object.assign(new Error('task_not_found'), { code: 'task_not_found' }); },
        compareAndSet: async () => { throw new Error('denied read cannot write'); },
      }, { requireCurrent: () => {} });
      throw new Error('Denied read must fail');
    } catch (error) { expect(projectTodoSessionLinkFailureV1(error)).toEqual({ status: 'refused', reason: 'task_not_found' }); }
  });
  // Vector from the clean live 0.2 todoOps.ts producer contract at
  // f16a3759a3944bc4be4bbb7e14a3e6a01397f7b5 (addTodo/toggleTodo/updateTodoLinkedSessions).
  const predecessor = { id: 'task', title: 'Task', done: false, createdAt: 1, updatedAt: 2,
    linkedSessions: { existing: { title: 'Existing', linkedAt: 2 } } };

  it('retains qualified blockers beside personal ids and validates them through the shared identity owner', () => {
    const external = { source: { pluginId: 'acme.tracker', localId: 'issues' },
      kindId: 'issue', collisionScope: 'project-1', entryId: 'blocker' };
    const created = createTodoItemV1({ id: 'new', title: 'New', blockedBy: ['blocker', external] }, 10);
    expect(created.blockedBy).toEqual(['blocker', external]);
    expect(TodoItemV1Schema.parse(JSON.parse(JSON.stringify(created)))).toEqual(created);
    expect(updateTodoItemV1(created, { title: 'Edited' }, 11).blockedBy).toEqual(['blocker', external]);
    expect(transitionTodoItemV1(created, 'completed', 12).blockedBy).toEqual(['blocker', external]);
    const retained = { ...created, retired: true, blockedBy: ['blocker', {
      ...external, retired: true, source: { ...external.source, retired: true },
    }] };
    expect(TodoItemV1StoredSchema.parse(retained)).toEqual(created);
    expect(TodoItemV1Schema.safeParse(retained).success).toBe(false);
    for (const blocker of [
      { ...external, entryId: '' }, { ...external, source: { pluginId: 'acme.tracker' } },
      { ...external, sourceInstanceId: 'not-identity' },
    ]) expect(TodoItemV1Schema.safeParse({ ...created, blockedBy: [blocker] }).success).toBe(false);
    expect(TodoItemV1StoredSchema.safeParse({ ...created, blockedBy: [{ ...external, entryId: '' }] }).success).toBe(false);
    expect(TodoItemV1StoredSchema.parse(predecessor)).toEqual(predecessor);
  });

  it('normalizes person assignment without replacing a live worker, including a stored person assignee', () => {
    const person = { kind: 'person' as const, accountId: 'legacy-responsible' };
    const worker = { sessionId: 'working-session' };
    const created = createTodoItemV1({ id: 'one', title: 'One', assignee: person }, 1);
    expect(created).toMatchObject({ owner: person.accountId });
    expect(created.assignee).toBeUndefined();
    const legacy = { ...created, owner: 'older-owner', assignee: person };
    const taken = transitionTodoClaimV1(legacy, 'started', { kind: 'take' }, worker, { ready: true }, 2, 'server');
    expect(taken).toMatchObject({ ok: true, todo: { owner: person.accountId, assignee: { kind: 'session', ...worker } } });
    if (!taken.ok) throw new Error(taken.reason);
    const edited = updateTodoItemV1(taken.todo, { assignee: { ...person, accountId: 'new-responsible' } }, 3);
    expect(edited).toMatchObject({ owner: 'new-responsible', assignee: { kind: 'session', ...worker }, attemptBinding: worker });
    expect(updateTodoItemV1(legacy, { owner: null }, 4).owner).toBeUndefined();
  });

  it('takes a canceled Task from the Session that worked on it, and from nobody else', () => {
    const worker = { sessionId: 'worker', runId: 'run' };
    const assignee = { kind: 'session' as const, sessionId: worker.sessionId };
    const task = createTodoItemV1({ id: 'one', title: 'One' }, 1);
    const taken = bindTodoClaimV1(task, worker, 2);
    const returned = transitionTodoClaimV1(taken, 'ready_for_review', { kind: 'result', report: 'Done' }, worker, undefined, 3, 'home');
    if (!returned.ok) throw new Error(returned.reason);
    const lead = { ...task, group: true as const, assignee, attemptBinding: worker, settledClaim: { attempt: worker } };
    const assignees = [
      taken, { ...returned.todo, settledClaim: { attempt: worker } }, { ...task, assignee }, { ...taken, assignee: { ...assignee, sessionId: 'next' } }, lead,
    ].map(todo => {
      const canceled = transitionTodoItemV1(todo, 'canceled', 4);
      return [canceled, transitionTodoItemV1(canceled, 'unstarted', 5)].map(item => item.assignee?.kind === 'session' ? item.assignee.sessionId : undefined);
    });
    // Its spending still counts: the job remembers who worked on it.
    for (const todo of [taken, returned.todo]) expect(transitionTodoItemV1(todo, 'canceled', 4).formerWorkers).toEqual([digestTodoWorkerSessionIdV1('worker')]);
    expect(assignees).toEqual([[undefined, undefined], [undefined, undefined], ['worker', 'worker'], ['next', 'next'], ['worker', 'worker']]);
  });

  it('remembers the last Session again when it returns to work on the Task', () => {
    let todo = createTodoItemV1({ id: 'one', title: 'One' }, 1);
    for (const [index, sessionId] of ['first', 'unavailable', 'second', 'first'].entries()) {
      const now = 2 + index * 2;
      const attempt = { sessionId };
      const released = transitionTodoClaimV1(bindTodoClaimV1(todo, attempt, now), 'unstarted',
        { kind: 'release' }, attempt, undefined, now + 1, 'server');
      if (!released.ok) throw new Error(released.reason);
      todo = released.todo;
    }
    expect(todo.formerWorkers).toEqual(['unavailable', 'second', 'first'].map(digestTodoWorkerSessionIdV1));
    expect(matchTodoFormerWorkerSessionsV1(todo, ['first', 'second', 'unrelated'])).toEqual(['second', 'first']);
  });

  it('creates a Task with Responsible and no ask', () => {
    const created = createTodoItemV1({ id: 'task', title: 'Task', owner: 'sam', createdBy: 'someone-else' }, 10);
    expect(created.owner).toBe('sam');
    expect(created.ask).toBeUndefined();
  });

  it('opens an ask from the assigning Account and replaces or clears it only when Responsible changes', () => {
    const created = createTodoItemV1({ id: 'task', title: 'Task', createdBy: 'someone-else' }, 9);
    const assigned = updateTodoItemV1(created, { owner: 'sam' }, 10, 'nora');
    expect(assigned).toHaveProperty('ask', { to: 'sam', by: 'nora', at: 10 });
    const unchanged = updateTodoItemV1(assigned, { owner: 'sam', title: 'Changed' }, 11, 'third');
    expect(unchanged).toHaveProperty('ask', assigned.ask);
    const third = updateTodoItemV1(unchanged, { owner: 'nora' }, 12, 'third');
    expect(third).toHaveProperty('ask', { to: 'nora', by: 'third', at: 12 });
    const self = updateTodoItemV1(third, { assignee: { kind: 'person', accountId: 'sam' } }, 13, 'sam');
    expect(self.ask).toBeUndefined();
    const cleared = updateTodoItemV1(third, { owner: null }, 14, 'sam');
    expect(cleared.owner).toBeUndefined();
    expect(cleared.ask).toBeUndefined();
  });

  it('keeps the recorded recipient when responsibility changes away from an access-backed ask', () => {
    const created = createTodoItemV1({ id: 'task', title: 'Task', owner: 'nora' }, 9);
    const asked = changeTodoAskV1(created, { ask: 'sam', accessBefore: 'view' }, 'nora', 10);
    if (!asked.ok) throw new Error(asked.reason);
    const changedByAnotherEditor = updateTodoItemV1(asked.todo, { owner: 'eve' }, 11, 'editor');
    expect(changedByAnotherEditor).toMatchObject({ owner: 'eve', ask: { to: 'sam', by: 'nora', accessBefore: 'view' } });
    const changedByAsker = updateTodoItemV1(asked.todo, { owner: 'eve' }, 11, 'nora');
    expect(changedByAsker.ask).toEqual({ to: 'eve', by: 'nora', at: 11 });
  });

  it('asks the next person when the person who took the job passes it on', () => {
    const job = createTodoItemV1({ id: 'job', title: 'Job', owner: 'nora' }, 1);
    const asked = changeTodoAskV1(job, { ask: 'sam', accessBefore: 'none' }, 'nora', 2);
    if (!asked.ok) throw new Error(asked.reason);
    const taken = changeTodoAskV1(asked.todo, 'take', 'sam', 3);
    if (!taken.ok) throw new Error(taken.reason);

    expect(updateTodoItemV1(taken.todo, { owner: 'eve' }, 4, 'sam').ask).toEqual({ to: 'eve', by: 'sam', at: 4 });
  });

  it('opens a new question with the same access record when the asker picks someone who said Not now', () => {
    const job = createTodoItemV1({ id: 'job', title: 'Job', owner: 'nora' }, 1);
    const asked = changeTodoAskV1(job, { ask: 'sam', accessBefore: 'view' }, 'nora', 2);
    if (!asked.ok) throw new Error(asked.reason);
    const declined = changeTodoAskV1(asked.todo, 'not_now', 'sam', 3);
    if (!declined.ok) throw new Error(declined.reason);

    expect(updateTodoItemV1(declined.todo, { owner: 'sam' }, 4, 'nora').ask).toEqual({ to: 'sam', by: 'nora', at: 4, accessBefore: 'view' });
    expect(changeTodoAskV1(declined.todo, { ask: 'sam' }, 'nora', 4)).toMatchObject({
      ok: true, todo: { ask: { to: 'sam', by: 'nora', at: 4, accessBefore: 'view' } } });
  });

  it('retains a Review handover reference in the existing Task Ask', () => {
    const saved = TodoItemV1StoredSchema.parse({
      id: 'task', title: 'Review task', done: false, createdAt: 1, updatedAt: 1,
      ask: { to: 'recipient', by: 'owner', at: 2,
        reviewHandover: { reviewId: 'review-1', roundOrdinal: 3, noteId: 'note-1' } },
    });
    expect(saved.ask).toEqual({ to: 'recipient', by: 'owner', at: 2,
      reviewHandover: { reviewId: 'review-1', roundOrdinal: 3, noteId: 'note-1' } });
  });

  it('hands over a running Task without changing Responsible until the recipient takes it', () => {
    const running = createTodoItemV1({ id: 'task', title: 'Task', owner: 'nora', state: 'started' }, 1);
    const opened = changeTodoAskV1(running, { ask: 'sam' }, 'nora', 2);
    expect(opened).toMatchObject({ ok: true, todo: { owner: 'nora', state: 'started', ask: { to: 'sam', by: 'nora', at: 2 } } });
    if (!opened.ok) throw new Error(opened.reason);
    expect(changeTodoAskV1(opened.todo, 'take', 'third', 3)).toEqual({ ok: false, reason: 'task_ask_not_recipient' });
    expect(changeTodoAskV1(opened.todo, 'take_back', 'sam', 3)).toEqual({ ok: false, reason: 'task_ask_not_asker' });
    expect(changeTodoAskV1(opened.todo, 'take', 'sam', 3)).toMatchObject({
      ok: true, todo: { owner: 'sam', state: 'started', ask: { to: 'sam', by: 'nora', at: 2, answer: 'taken', answeredAt: 3 } },
    });
    expect(changeTodoAskV1(opened.todo, 'not_now', 'sam', 3)).toMatchObject({
      ok: true, todo: { owner: 'nora', state: 'started', ask: { to: 'sam', by: 'nora', at: 2, answer: 'not_now', answeredAt: 3 } },
    });
  });

  it('retains the assignment through an agent claim, return, completion and Session link', async () => {
    const task = updateTodoItemV1(createTodoItemV1({ id: 'task', title: 'Task' }, 9), { owner: 'sam' }, 10, 'nora');
    const fact = { to: 'sam', by: 'nora', at: 10 };
    const worker = { sessionId: 'agent' };
    const taken = transitionTodoClaimV1(task, 'started', { kind: 'take' }, worker, { ready: true }, 11, 'home');
    if (!taken.ok) throw new Error(taken.reason);
    const returned = transitionTodoClaimV1(taken.todo, 'ready_for_review', { kind: 'result' }, worker, undefined, 12, 'home');
    if (!returned.ok) throw new Error(returned.reason);
    expect(taken.todo).toHaveProperty('ask', fact);
    expect(returned.todo).toHaveProperty('ask', fact);
    const done = transitionTodoItemV1(returned.todo, 'completed', 13);
    expect(done).toMatchObject({ done: true, ask: fact });
    const scope = { serverId: 'home', accountId: 'nora' };
    let written: unknown;
    await applyTodoSessionLinkV1({ taskId: task.id, scope, session: { ...scope, sessionId: 'other' } }, {
      read: async () => ({ value: done, version: 1 }),
      compareAndSet: async (value) => { written = value; return { success: true, version: 2 }; },
    }, { requireCurrent: () => {} });
    expect(written).toHaveProperty('ask', fact);
  });

  it('retains predecessor records and projects task state into the existing done fields', () => {
    expect(TodoItemV1Schema.parse(predecessor)).toEqual(predecessor);
    expect(resolveTodoStateV1(predecessor)).toBe('unstarted');
    expect(resolveTodoStateV1({ ...predecessor, done: true })).toBe('completed');
    const fields = { id: 'new', title: 'New', notes: 'Details', owner: 'account', dueAt: 20,
      parentId: 'parent', blockedBy: ['blocker'], labels: ['bug'], links: [{ url: 'https://example.com', title: 'Context' }],
      createdBy: 'author' };
    const created = createTodoItemV1(fields, 10);
    expect(created).toMatchObject({ ...fields, state: 'unstarted', done: false, createdAt: 10, updatedAt: 10 });
    expect(TodoItemV1Schema.parse(created)).toEqual(created);
    const canceled = transitionTodoItemV1(created, 'canceled', 12);
    expect(canceled).toMatchObject({ state: 'canceled', done: true, completedAt: 12, updatedAt: 12 });
    expect(resolveTodoStateV1(canceled)).toBe('canceled');
    expect(transitionTodoItemV1(canceled, 'completed', 13).completedAt).toBe(12);
    const reopened = transitionTodoItemV1(canceled, 'started', 14);
    expect(reopened).toMatchObject({ state: 'started', done: false, updatedAt: 14 });
    expect(resolveTodoStateV1(reopened)).toBe('started');
    expect(reopened).not.toHaveProperty('completedAt');
    expect(updateTodoItemV1(created, { notes: null, parentId: null, blockedBy: [], title: 'Edited' }, 15)).toEqual({
      ...created, notes: undefined, parentId: undefined, blockedBy: [], title: 'Edited', updatedAt: 15,
    });
    expect(() => updateTodoItemV1(created, { dueAt: 'tomorrow' } as unknown as Parameters<typeof updateTodoItemV1>[1], 15)).toThrow();
    const unexpected = { ...fields, retired: true };
    expect(() => createTodoItemV1(unexpected, 15)).toThrow();
  });

  it('projects predecessor toggle writes that retain a stale task-state refinement', () => {
    const started = transitionTodoItemV1(predecessor, 'started', 3);
    // Exact updatedTodo spread/overrides from the clean predecessor writer:
    // ../0.2/apps/ui/sources/sync/domains/todos/todoOps.ts:409-414 at the pinned HEAD above.
    const completedByPredecessor = { ...started, done: !started.done, updatedAt: 4,
      completedAt: !started.done ? 4 : undefined };
    expect(TodoItemV1Schema.parse(completedByPredecessor)).toEqual(completedByPredecessor);
    expect(resolveTodoStateV1(completedByPredecessor)).toBe('completed');
    for (const terminal of ['completed', 'canceled'] as const) {
      const current = transitionTodoItemV1(predecessor, terminal, 3);
      const reopenedByPredecessor = { ...current, done: !current.done, updatedAt: 4,
        completedAt: !current.done ? 4 : undefined };
      expect(TodoItemV1Schema.parse(reopenedByPredecessor)).toEqual(reopenedByPredecessor);
      expect(resolveTodoStateV1(reopenedByPredecessor)).toBe('unstarted');
    }
  });

  it('unlinks both matching formats after a CAS conflict without losing fields or other accounts links', async () => {
    const session = { serverId: 'home', accountId: 'account', sessionId: 'existing' };
    const foreign = { ...session, accountId: 'other-account' };
    const key = buildTodoSessionLinkKeyV1(session);
    const otherKey = buildTodoSessionLinkKeyV1(foreign);
    const todo = { ...predecessor, notes: 'Keep notes', state: 'started',
      linkedSessions: { ...predecessor.linkedSessions, [key]: { title: 'Qualified', linkedAt: 3, session },
        [otherKey]: { title: 'Other account', linkedAt: 3, session: foreign } } };
    let published: TodoItemV1 | undefined;
    const written: unknown[] = [];
    await applyTodoSessionLinkV1({ scope: { serverId: 'home', accountId: 'account' }, taskId: 'task', session, linked: false }, {
      read: async () => ({ value: todo, version: 1 }),
      compareAndSet: async (value, version) => {
        written.push(value);
        return version === 1 ? { success: false, value: { ...todo, notes: 'Concurrent notes' }, version: 2 }
          : { success: true, version: 3 };
      },
    }, { requireCurrent: () => {}, publish: value => { published = value; } });
    expect(written).toHaveLength(2);
    expect(published).toMatchObject({ notes: 'Concurrent notes', state: 'started', done: false });
    expect(published?.linkedSessions).toEqual({ [otherKey]: todo.linkedSessions[otherKey] });
  });

  it('confirms an unlink after its committed write loses its reply', async () => {
    const scope = { serverId: 'home', accountId: 'account' };
    const session = { ...scope, sessionId: 'existing' };
    let row: { value: unknown; version: number } = { value: predecessor, version: 1 };
    let writes = 0;
    let published: { todo: TodoItemV1; version: number } | undefined;
    await applyTodoSessionLinkV1({ scope, taskId: 'task', session, linked: false }, {
      read: async () => row,
      compareAndSet: async (value, version) => {
        writes += 1;
        row = { value, version: version + 1 };
        throw new Error('Connection lost after unlink');
      },
    }, { requireCurrent: () => {}, publish: (todo, version) => { published = { todo, version }; } });
    expect(published).toMatchObject({ todo: { linkedSessions: {} }, version: 2 });
    expect(writes).toBe(1);
  });

  it('does not unlink a bare Session key from a different Account scope', async () => {
    let published: TodoItemV1 | undefined;
    await applyTodoSessionLinkV1({ scope: { serverId: 'home', accountId: 'account' }, taskId: 'task',
      session: { serverId: 'home', accountId: 'other-account', sessionId: 'existing' }, linked: false }, {
      read: async () => ({ value: predecessor, version: 1 }),
      compareAndSet: async () => { throw new Error('Unrelated links must not be written'); },
    }, { requireCurrent: () => {}, publish: value => { published = value; } });
    expect(published).toEqual(predecessor);
  });

  it('links retained rows with retired fields and writes only the canonical shape after a CAS retry', async () => {
    const session = { serverId: 'home', accountId: 'account', sessionId: 'new-session' };
    const input = { scope: { serverId: 'home', accountId: 'account' }, taskId: 'task', session };
    const todo = { id: 'task', title: 'Task', done: false, createdAt: 1, updatedAt: 2,
      retired: true, linkedSessions: { previous: { title: 'Previous', linkedAt: 1, retired: true } } };
    const retried = { ...todo, linkedSessions: { ...todo.linkedSessions,
      concurrent: { title: 'Concurrent', linkedAt: 2, retired: true,
        session: { serverId: 'home', accountId: 'account', sessionId: 'concurrent', retired: true } } } };
    const written: unknown[] = [];
    let published: TodoItemV1 | undefined;
    await applyTodoSessionLinkV1(input, {
      read: async () => ({ value: todo, version: 1 }),
      compareAndSet: async (value, version) => {
        written.push(value);
        return version === 1 ? { success: false, value: retried, version: 2 }
          : { success: true, version: 3 };
      },
    }, { requireCurrent: () => {}, publish: value => { published = value; } });
    expect(written).toHaveLength(2);
    expect(published?.done).toBe(false);
    expect(published?.linkedSessions).toMatchObject({
      previous: { title: 'Previous', linkedAt: 1 },
      concurrent: { title: 'Concurrent', linkedAt: 2, session: { serverId: 'home', accountId: 'account', sessionId: 'concurrent' } },
      [buildTodoSessionLinkKeyV1(session)]: { title: 'Task', session },
    });
    expect(TodoItemV1Schema.safeParse(published).success).toBe(true);
    expect(published).not.toHaveProperty('retired');
    expect(published?.linkedSessions?.previous).not.toHaveProperty('retired');
    expect(published?.linkedSessions?.concurrent.session).not.toHaveProperty('retired');
    expect(TodoItemV1Schema.safeParse(todo).success).toBe(false);
    expect(TodoSessionLinkInputV1Schema.safeParse({ ...input, retired: true }).success).toBe(false);
  });

  it('still refuses malformed known stored fields', async () => {
    await expect(applyTodoSessionLinkV1({ scope: { serverId: 'home', accountId: 'account' }, taskId: 'task',
      session: { serverId: 'home', accountId: 'account', sessionId: 'new-session' } }, {
      read: async () => ({ value: { id: 'task', title: 'Task', done: 'false', createdAt: 1, updatedAt: 2, retired: true }, version: 1 }),
      compareAndSet: async () => { throw new Error('Malformed rows must not be written'); },
    }, { requireCurrent: () => {} })).rejects.toMatchObject({ code: 'task_link_failed' });
  });
});

it('records access before an offer and lets its asker take back an answered not-now offer', () => {
  const task = createTodoItemV1({ id: 'access', title: 'Access', owner: 'nora' }, 1);
  const opened = changeTodoAskV1(task, { ask: 'sam', accessBefore: 'view' }, 'nora', 2);
  expect(opened).toMatchObject({ ok: true, todo: { ask: { accessBefore: 'view' } } });
  if (!opened.ok) throw new Error(opened.reason);
  const declined = changeTodoAskV1(opened.todo, 'not_now', 'sam', 3);
  if (!declined.ok) throw new Error(declined.reason);
  const takenBack = changeTodoAskV1(declined.todo, 'take_back', 'nora', 4);
  expect(takenBack).toMatchObject({ ok: true, todo: { owner: 'nora' } });
  if (!takenBack.ok) throw new Error(takenBack.reason);
  expect(takenBack.todo).not.toHaveProperty('ask');
});

describe('taking back an accepted offer on a job', () => {
  const change = (...input: Parameters<typeof changeTodoAskV1>) => {
    const result = changeTodoAskV1(...input);
    if (!result.ok) throw new Error(result.reason);
    return result.todo;
  };
  const noraLeads = () => handoverTodoSavedLeadV1(
    createTodoItemV1({ id: 'job', title: 'Saved job', owner: 'nora', group: true, state: 'started' }, 1),
    { kind: 'session', sessionId: 'nora-chat' }, true, 2,
  );
  const askSam = (task: TodoItemV1, at: number) => change(task, { ask: 'sam', accessBefore: 'view' }, 'nora', at);

  it('lets the asker take it back before the recipient chooses a lead', () => {
    const opened = askSam(noraLeads(), 3);
    const accepted = change(opened, 'take', 'sam', 4);
    expect(changeTodoAskV1(accepted, 'take_back', 'nora', 5)).toEqual(changeTodoAskV1(opened, 'take_back', 'nora', 5));
  });

  it('leaves the selected lead alone when the asker changes responsibility back', () => {
    const accepted = change(askSam(noraLeads(), 3), 'take', 'sam', 4);
    const chosen = handoverTodoSavedLeadV1(accepted, { kind: 'session', sessionId: 'sam-chat' }, false, 5);
    // The handover flow decides whether the lead changed in changePersonTaskOffer, using
    // the giving chat and the expected version. This rule only changes responsibility.
    const takenBack = change(chosen, 'take_back', 'nora', 6);
    expect(takenBack.owner).toBe('nora');
    expect(takenBack.ask).toBeUndefined();
    expect(readTodoLeadSessionIdV1(takenBack)).toBe('sam-chat');
  });

  it('keeps an accepted offer closed to other actors and answers', () => {
    const accepted = change(askSam(noraLeads(), 3), 'take', 'sam', 4);
    const closed = { ok: false, reason: 'task_ask_not_open' };
    expect(changeTodoAskV1(accepted, 'take_back', 'sam', 5)).toEqual(closed);
    expect(changeTodoAskV1(accepted, 'take_back', 'eve', 5)).toEqual(closed);
    expect(changeTodoAskV1(accepted, 'take', 'sam', 5)).toEqual(closed);
    expect(changeTodoAskV1(accepted, 'not_now', 'sam', 5)).toEqual(closed);
    const reassigned = updateTodoItemV1(accepted, { owner: 'eve' }, 5, 'nora');
    expect(changeTodoAskV1(reassigned, 'take_back', 'sam', 6)).toEqual({ ok: false, reason: 'task_ask_not_asker' });
  });
});

describe('giving back a refused Take', () => {
  const priorAttempt = { sessionId: 'original' };
  const handoff = {
    kind: 'leave_in_review' as const, taskId: 'task', attempt: priorAttempt, returnVersion: 4,
    prRef: { url: 'https://github.com/example/repo/pull/1' }, requireAccept: true as const,
  };
  it.each([
    [{}, undefined],
    [{ requireCleanDeployment: true }, 'waiting'],
    [{ deploymentOutcome: 'clean' }, 'clean'],
    [{ requireCleanDeployment: true, deploymentOutcome: 'regression' }, 'regression'],
  ] as const)('reads deployment only from the current recorded handoff (%j)', (deployment, status) => {
    const todo = { ...returned, handoff: { ...handoff, ...deployment },
      lastReturned: projectTodoLastReturnV1(returned.settledClaim) };
    expect(readTodoReturnAcceptanceV1(todo)?.deployment).toBe(status);
  });

  const hold = { at: 2, by: { kind: 'person' as const, accountId: 'responsible' } };
  const returned: TodoItemV1 = {
    ...createTodoItemV1({ id: 'task', title: 'Review the work' }, 1),
    state: 'ready_for_review', settledClaim: { attempt: priorAttempt, expectedVersion: 3 },
    report: 'Review this edition', handoff, hold,
  };

  it.each([
    { sessionId: 'original', assigneeId: 'B' },
    { sessionId: 'replacement', assigneeId: 'C' },
  ])('restores the same review edition after a refusal from $sessionId', ({ sessionId, assigneeId }) => {
    const attemptBinding = { sessionId };
    const assignee = { kind: 'session' as const, sessionId: assigneeId };
    const taken = transitionTodoClaimV1({ ...returned, assignee }, 'started',
      { kind: 'take', replaceAttempt: priorAttempt }, attemptBinding, { ready: false, reason: 'task_review_pending' }, 5, 'home');
    if (!taken.ok) throw new Error(taken.reason);
    const statusOf = (todo: TodoItemV1) => selectTodoStatusSessionsV1(readTodoClaimedSessionIdV1(todo),
      () => Object.keys(todo.linkedSessions ?? {}), hasTodoEarlierWorkV1(todo));
    expect(statusOf(returned)).toEqual([]);
    expect(statusOf(taken.todo)).toEqual([sessionId]);
    const release = { kind: 'release' as const, attemptBinding, beforeTake: { takeKey: 'press', state: 'ready_for_review' as const, assignee } };
    expect(transitionTodoClaimV1(taken.todo, 'unstarted', { ...release, attemptBinding: { sessionId: 'other' } },
      undefined, undefined, 6, 'home')).toEqual({ ok: false, reason: 'task_claim_lost' });
    const released = transitionTodoClaimV1(taken.todo, 'unstarted', release, undefined, undefined, 6, 'home');
    if (!released.ok) throw new Error(released.reason);
    expect(statusOf(released.todo)).toEqual([]);
    expect(released.todo).toMatchObject({ state: 'ready_for_review', assignee, report: returned.report, handoff, hold });
    expect(readTodoReturnAcceptanceV1({ ...released.todo, lastReturned: projectTodoLastReturnV1(released.todo.settledClaim) }))
      .toMatchObject({ returnVersion: 4, asked: true });
    expect(transitionTodoClaimV1(taken.todo, 'unstarted', { kind: 'release' }, undefined, undefined, 6, 'home'))
      .toMatchObject({ ok: true, todo: { state: 'unstarted' } });
  });

  it.each(['unstarted', 'backlog'] as const)('restores a free %s Task and refuses invented review', state => {
    const assignee = { kind: 'person' as const, accountId: 'legacy-person' };
    const owner = 'legacy-owner';
    const free = { ...createTodoItemV1({ id: 'task', title: 'Free work' }, 1), state, assignee, owner };
    const taken = transitionTodoClaimV1(free, 'started', { kind: 'take' }, priorAttempt, { ready: true }, 2, 'home');
    if (!taken.ok) throw new Error(taken.reason);
    const release = { kind: 'release' as const, attemptBinding: priorAttempt };
    const inventedReview = { ...release, beforeTake: { takeKey: 'press', state: 'ready_for_review' as const } };
    expect(transitionTodoClaimV1(taken.todo, 'unstarted', inventedReview, undefined, undefined, 3, 'home'))
      .toEqual({ ok: false, reason: 'invalid_input' });
    const giveBack = { ...release, beforeTake: { takeKey: 'press', state, assignee, owner } };
    expect(transitionTodoClaimV1(taken.todo, 'unstarted', giveBack, undefined, undefined, 3, 'home'))
      .toMatchObject({ ok: true, todo: { state, assignee, owner } });
  });
});
