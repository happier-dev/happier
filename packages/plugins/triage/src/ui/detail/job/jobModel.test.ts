import { describe, expect, it } from 'vitest';
import { INTERNAL_TASK_SOURCE_V1, internalTaskLocalRefV1 } from '../../../internalTasks/identity.js';
import { projectInternalTaskSessionLinks, type TaskList } from '../../../internalTasks/source.js';
import { triageEntryRowKey } from '../../../projection/listWindow.js';
import { buildTriageJob, buildTriageJobContext, phaseNeighbours, previewTriageJobConnection, readTriageJobFlow, readTriageJobProgressPieces, readTriageTaskPlaceV1 } from './jobModel.js';

import { readPhaseReuse, createPhaseReuseKeep } from './phaseReuse.js';
import { triageJobPhaseMarks, triageJobPhaseTally } from './jobWords.js';

export const scope = { serverId: 'home', accountId: 'owner' };
export const ref = (id: string, owner?: string) => ({ source: INTERNAL_TASK_SOURCE_V1, ...internalTaskLocalRefV1(id, owner) });
export const task = (id: string, fields: Partial<TaskList['todos'][number]> = {}): TaskList['todos'][number] => ({
  id, title: id, done: false, state: 'unstarted', createdAt: 1, updatedAt: 1, version: 1, readiness: { ready: true }, ...fields,
});
export const inventory = (todos: TaskList['todos']): TaskList => ({
  status: 'ok', scope, todos, undoneOrder: [], completedOrder: [],
});

describe('Triage job model', () => {
  it('uses the same saved Tasks in the picture, phase list and Flow through nested phases', () => {
    const list = inventory([
      task('job', { group: true }),
      task('done', { group: true, parentId: 'job', state: 'completed', done: true }),
      task('done-one', { group: true, parentId: 'done' }), task('done-two', { group: true, parentId: 'done' }),
      task('inside', { group: true, parentId: 'done-one' }),
      task('a', { parentId: 'inside', state: 'completed', done: true }),
      task('b', { parentId: 'done-two', state: 'completed', done: true }),
      task('half', { group: true, parentId: 'job', state: 'started' }),
      task('half-one', { group: true, parentId: 'half' }), task('half-two', { group: true, parentId: 'half' }),
      task('c', { parentId: 'half-one', state: 'completed', done: true }), task('d', { parentId: 'half-two' }),
      task('mixed', { group: true, parentId: 'job' }), task('part', { group: true, parentId: 'mixed' }),
      task('e', { parentId: 'part', blockedBy: ['d'] }), task('f', { parentId: 'part' }),
      task('direct', { parentId: 'mixed' }),
      task('empty', { group: true, parentId: 'job' }), task('empty-part', { group: true, parentId: 'empty' }),
    ]);
    const model = buildTriageJob(list, ref('job'))!;
    expect(model.pieces.map(piece => piece.ref.entryId)).toEqual(['a', 'b', 'c', 'd', 'e', 'f', 'direct']);
    expect(readTriageJobProgressPieces(model)).toBe(model.pieces);
    const part = model.phases.find(phase => phase.task?.ref.entryId === 'part');
    expect(part?.parentKey).toBe(triageEntryRowKey(ref('mixed')));
    expect(part?.pieces.map(piece => piece.ref.entryId)).toEqual(['e', 'f']);
    const mixed = model.childPhases.find(phase => phase.key === part?.parentKey)!;
    expect(triageJobPhaseMarks(mixed).map(mark => mark.key))
      .toEqual(model.pieces.slice(-3).map(piece => piece.key));
    const flow = readTriageJobFlow(model);
    expect(flow.rows.flat().find(row => row.id === part?.key)?.members).toEqual(part?.pieces.map(piece => piece.key));
    expect(flow.edges).toContainEqual({ from: triageEntryRowKey(ref('d')), to: triageEntryRowKey(ref('e')) });
    expect(buildTriageJob(list, ref('mixed'))?.childPhases.find(phase => phase.key === part?.key)?.pieces.map(piece => piece.ref.entryId))
      .toEqual(['e', 'f']);
  });

  it('puts Backlog in the Job picture and unfinished count without adding to Can start', () => {
    const model = buildTriageJob(inventory([task('job', { group: true }),
      task('ready', { parentId: 'job' }), task('saved', { parentId: 'job', state: 'backlog' }),
    ]), ref('job'))!;
    expect(model.counts).toMatchObject({ can_start: 1, backlog: 1 });
    expect(triageJobPhaseMarks(model.phases[0]!).map(mark => mark.state)).toEqual(['can_start', 'waiting']);
    expect(triageJobPhaseTally(model.pieces)).toEqual({ done: 0, canceled: 0, settled: 0, total: 2, begun: false });
  });

  it('keeps the existing flat job tally and piece identities after a refresh', () => {
    const list = inventory([task('job', { group: true }),
      task('done', { parentId: 'job', state: 'completed', done: true }), task('open', { parentId: 'job' })]);
    const before = buildTriageJob(list, ref('job'))!;
    const after = buildTriageJob(inventory(list.todos.map(row => ({ ...row }))), ref('job'), { previous: before })!;
    expect(readTriageJobProgressPieces(after)).toBe(after.pieces);
    expect(readTriageJobProgressPieces(after.phases[0]!)).toBe(after.phases[0]!.pieces);
    expect(triageJobPhaseTally(readTriageJobProgressPieces(after))).toMatchObject({ done: 1, total: 2 });
    expect(after.pieces[0]).toBe(before.pieces[0]);
    expect(after.pieces[1]).toBe(before.pieces[1]);
  });

  it('defers a drag hint to the writer when a blocker is unreadable', () => {
    const list = inventory([
      task('job', { group: true }), task('source', { parentId: 'job' }),
      task('target', { parentId: 'job', state: 'started', blockedBy: ['hidden'] }),
    ]);
    const model = buildTriageJob(list, ref('job'))!;
    const source = triageEntryRowKey(ref('source'));
    const target = triageEntryRowKey(ref('target'));
    expect(previewTriageJobConnection(model, source, target)).toBeNull();

    const visible = buildTriageJob(inventory([...list.todos, task('hidden')]), ref('job'))!;
    expect(previewTriageJobConnection(visible, source, target)).toBe('task_blocker_added_after_start');
  });

  it('links a returned Session from the Task and its job only in its own Account and without a Run or claim', () => {
    const assignee = { kind: 'session', sessionId: 'helper' } as const;
    const returned = { parentId: 'job', assignee, lastReturned: { by: { sessionId: 'helper' }, version: 1 } };
    const list = inventory([
      task('job', { group: true }), task('returned', returned),
      task('run', { ...returned, lastReturned: { by: { sessionId: 'helper', runId: 'run' }, version: 1 } }),
      task('taken', { ...returned, claimedAt: 2, attemptBinding: { sessionId: 'active' } }),
      task('foreign', { ...returned, ownerAccountId: 'other' }),
    ]);
    const links = (id: string, owner?: string) => projectInternalTaskSessionLinks({ localRef: ref(id, owner) }, list).links;
    expect(links('returned')).toMatchObject([{ sessionId: 'helper' }]);
    expect(links('run')).toEqual([]);
    expect(links('taken')).toMatchObject([{ sessionId: 'active' }]);
    expect(links('foreign', 'other')).toEqual([]);
    const job = buildTriageJob(list, ref('job'))!;
    const piece = job.pieces.find(item => item.ref.entryId === 'returned');
    expect(piece?.linkedSessionIds).toEqual(['helper']);
    expect(piece?.assignedSessionId).toBeUndefined();
  });

  it('projects 250 cards across six flagged phases and keeps unrelated card identities after a refresh', () => {
    const phases = Array.from({ length: 6 }, (_, index) => task('phase-' + index, {
      group: true, parentId: 'job', ...(index === 1 ? { blockedBy: ['phase-0'] } : {}),
    }));
    const rows = Array.from({ length: 250 }, (_, index) => task('piece-' + index, {
      parentId: 'phase-' + (index % 6), ...(index >= 6 ? { blockedBy: ['piece-' + (index - 6)] } : {}),
    }));
    const list = inventory([task('job', { group: true }), ...phases, ...rows, task('ordinary-child', { parentId: 'piece-0' })]);
    const before = buildTriageJob(list, ref('job'))!;
    expect(before.phases).toHaveLength(6);
    expect(before.phases[1]?.after).toEqual([before.phases[0]?.key]);
    expect(before.pieces).toHaveLength(250);
    expect(before.pieces[0]).toMatchObject({ childCount: 1, heldCount: 41, column: 0 });
    const piece = (job: typeof before, id: number) => job.pieces.find(item => item.ref.entryId === 'piece-' + id)!;
    expect(piece(before, 6)).toMatchObject({ after: [piece(before, 0).key], column: 1 });
    expect(piece(before, 1).after).toEqual([]);
    const refreshed = buildTriageJob(inventory(list.todos.map(row => ({ ...row,
      ...(row.id === 'piece-0' ? { title: 'Revised', version: 2 } : {}),
    }))), ref('job'), { previous: before })!;
    expect(piece(refreshed, 0)).not.toBe(piece(before, 0));
    expect(piece(refreshed, 1)).toBe(piece(before, 1));
    expect(piece(refreshed, 249)).toBe(piece(before, 249));

    const amended = buildTriageJob(inventory(list.todos.map(row => ({ ...row,
      ...(row.id === 'piece-6' ? { blockedBy: [], version: 2 } : {}),
    }))), ref('job'), { previous: refreshed })!;
    expect(piece(amended, 0).heldCount).toBe(0);
    expect(piece(amended, 6).column).toBe(0);
    expect(piece(amended, 1)).toBe(piece(refreshed, 1));
  });

  it('keeps the saved order while the list arrives newest first, with finished pieces in front', () => {
    const list = inventory([
      task('second-b', { parentId: 'second', createdAt: 9 }), task('second-a', { parentId: 'second', createdAt: 8 }),
      task('second', { parentId: 'job', group: true, createdAt: 3 }),
      task('finished', { parentId: 'first', createdAt: 5, done: true, state: 'completed' }),
      task('first-a', { parentId: 'first', createdAt: 4 }), task('first', { parentId: 'job', group: true, createdAt: 2 }),
      task('job', { group: true }),
    ]);
    const job = buildTriageJob({ ...list, undoneOrder: ['job', 'first', 'second', 'first-a', 'second-a', 'second-b'], completedOrder: ['finished'] }, ref('job'))!;
    expect(job.phases.map(phase => [phase.task?.title, phase.pieces.map(piece => piece.title)])).toEqual([
      ['first', ['finished', 'first-a']], ['second', ['second-a', 'second-b']],
    ]);
  });

  it('uses only authorized membership and keeps owner-qualified edges, counting a diamond once', () => {
    const shared = { ownerAccountId: 'other', access: 'view' as const };
    const list = inventory([
      task('job', shared), task('a', { ...shared, parentId: 'job' }), task('a'),
      task('b', { ...shared, parentId: 'job', blockedBy: ['a'] }),
      task('c', { ...shared, parentId: 'job', blockedBy: ['a'] }),
      task('d', { ...shared, parentId: 'job', blockedBy: ['b', 'c', 'missing', ref('outside', 'third')] }),
      task('outside', { ownerAccountId: 'third' }),
      task('hidden-parent-child', shared),
    ]);
    const result = buildTriageJob(list, ref('job', 'other'))!;
    expect(result.complete).toBe(false);
    expect(result.phases).toHaveLength(1);
    expect(result.phases[0]?.task).toBeNull();
    expect(result.pieces[0]).toMatchObject({ ref: ref('a', 'other'), childCount: null, heldCount: 3 });
    expect(result.pieces[3]).toMatchObject({ column: 2, waitsFor: [
      { kind: 'unreadable' }, { kind: 'outside', ref: ref('outside', 'third') },
    ] });
    expect(buildTriageJob(list, ref('a'))).toBeNull();
  });
});

it('offers only real unfinished neighbours in the saved phase order', () => {
  const phase = (id: string, fields: Partial<TaskList['todos'][number]> = {}) => task(id, { group: true, parentId: 'job', ...fields });
  const list = inventory([
    task('job', { group: true }), phase('b'), phase('a'), task('loose-piece', { parentId: 'job' }),
    phase('closed', { done: true, state: 'completed' }), phase('cancelled', { state: 'canceled' }),
  ]);
  const model = buildTriageJob({ ...list, undoneOrder: ['job', 'loose-piece', 'a', 'b'] }, ref('job'))!;
  const [closed, cancelled, first, second, loose] = model.phases;
  expect(model.phases.map(phase => phase.task?.ref.entryId)).toEqual(['closed', 'cancelled', 'a', 'b', undefined]);
  expect(phaseNeighbours(model, first!.key)).toEqual({ before: null, after: second });
  expect(phaseNeighbours(model, second!.key)).toEqual({ before: first, after: null });
  for (const phase of [loose!, closed!, cancelled!]) {
    expect(phaseNeighbours(model, phase.key)).toEqual({ before: null, after: null });
  }
});

it('offers only Parent candidates with a known chain outside the opened subtree', () => {
  const list = inventory([
    task('job', { group: true }), task('phase', { parentId: 'job', group: true }),
    task('child', { parentId: 'phase' }), task('grandchild', { parentId: 'child' }),
    task('sibling', { parentId: 'job' }), task('hidden-link', { parentId: 'unreadable' }),
    task('hidden-link-child', { parentId: 'hidden-link' }),
  ]);
  const context = buildTriageJobContext(list, ref('phase'));
  expect(context.readParentKeys?.()).toEqual(new Set(['job', 'sibling'].map(id => triageEntryRowKey(ref(id)))));
});

it('says which job a Task belongs to, and counts a phase only while all its Tasks can be seen', () => {
  const list = inventory([
    task('job', { group: true, title: 'New checkout' }), task('build', { group: true, parentId: 'job' }), task('empty', { group: true, parentId: 'job' }),
    task('basket', { parentId: 'build' }), task('nested', { parentId: 'build', group: true }),
    task('address', { parentId: 'nested' }), task('pickup', { parentId: 'nested', state: 'canceled' }),
    task('basket-detail', { parentId: 'basket' }), task('alone'),
  ]);
  const place = (id: string, from: TaskList | undefined = list) => readTriageTaskPlaceV1(from, ref(id));
  const progress = triageJobPhaseTally(readTriageJobProgressPieces(buildTriageJob(list, ref('build'))!));
  expect(progress).toMatchObject({ total: 3, done: 0, canceled: 1, settled: 1 });
  expect(place('build')).toEqual({ job: 'New checkout', ref: ref('job'), phase: true, tasks: progress.total });
  expect(place('empty')).toEqual({ job: 'New checkout', ref: ref('job'), phase: true, tasks: 0 });
  expect(place('basket')).toEqual({ job: 'New checkout', ref: ref('job'), phase: false, tasks: null });
  expect(place('job')).toBeNull();
  expect(place('alone')).toBeNull();
  expect(readTriageTaskPlaceV1(undefined, ref('build'))).toBeNull();
  const partly: TaskList = { ...list, unavailableTasks: [{ ownerAccountId: 'owner', id: 'secret' }] as unknown as TaskList['unavailableTasks'] };
  expect(place('build', partly)).toEqual({ job: 'New checkout', ref: ref('job'), phase: true, tasks: null });
});

describe('using a phase again', () => {
  it('uses the readable finished phase only, with local waits and authored tests', () => {
    const list = inventory([
      task('job', { group: true }),
      task('finished', { group: true, parentId: 'job', state: 'completed', done: true }),
      task('first-private-id', { title: 'First task', parentId: 'finished', state: 'completed', done: true,
        howTested: 'Check the response', report: 'Secret result' }),
      task('second-private-id', { title: 'Second task', parentId: 'finished', state: 'completed', done: true,
        blockedBy: ['first-private-id', 'elsewhere', 'not-readable', 'inside-group'] }),
      task('inside-group', { group: true, parentId: 'finished', state: 'completed', done: true }),
      task('deeper', { group: true, parentId: 'inside-group', state: 'completed', done: true }),
      task('nested-task', { parentId: 'deeper', state: 'completed', done: true }),
      task('cancelled', { parentId: 'finished', state: 'canceled' }),
      task('unfinished', { group: true, parentId: 'job' }), task('elsewhere', { parentId: 'unfinished' }),
    ]);
    const model = readPhaseReuse(buildTriageJob(list, ref('finished'))!);
    expect(model?.waitsLeftOut).toBe(1);
    const first = model?.tasks.find(task => task.title === 'First task');
    const nested = model?.tasks.find(task => task.title === 'nested-task');
    expect(first?.howTested).toBe('Check the response');
    expect(nested).toBeDefined();
    expect(model?.tasks.find(task => task.title === 'Second task')?.blockedBy).toEqual([first?.id, nested?.id]);
    expect(readPhaseReuse(buildTriageJob(list, ref('unfinished'))!)).toBeNull();
    expect(readPhaseReuse(buildTriageJob(list, ref('job'))!)).toBeNull();
  });

  it('cannot reuse a finished phase from a partial inventory', () => {
    const list = inventory([
      task('job', { group: true }), task('phase', { group: true, parentId: 'job', state: 'completed', done: true }),
      task('visible', { parentId: 'phase', state: 'completed', done: true }),
    ]);
    const partial: typeof list = { ...list, unavailableTasks: [{
      ownerAccountId: 'owner', taskId: 'unreadable', error: 'task_content_unavailable', reason: 'task_content_invalid',
    }] };
    expect(readPhaseReuse(buildTriageJob(list, ref('phase'))!)?.tasks).toHaveLength(1);
    expect(readPhaseReuse(buildTriageJob(partial, ref('phase'))!)).toBeNull();
  });

  it('shows only named completion actors and published linked issues, and brands the copied agent kind', () => {
    const done = { parentId: 'phase', state: 'completed', done: true } as const;
    const author = { kind: 'person', accountId: 'owner' } as const;
    const about = { source: { pluginId: 'happier.linear', localId: 'linear-issues' }, kindId: 'issue',
      collisionScope: 'linear', entryId: 'opaque-issue' };
    const phase = buildTriageJob(inventory([
      task('job', { group: true }), task('phase', { group: true, parentId: 'job', ...{ state: 'completed' }, done: true }),
      task('mine', { ...done, about, completedBy: author, planWorker: {
        agent: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
      } }),
      task('also-mine', { ...done, about, completedBy: author }),
      task('someone-else', { ...done, completedBy: { kind: 'person', accountId: 'guest' } }),
      task('uncredited', { ...done, assignee: { kind: 'person', accountId: 'guest' }, about: { ...about, entryId: 'unreadable' } }),
    ]), ref('phase'))!;
    const model = readPhaseReuse(phase, undefined, {
      readIssue: ref => ref.entryId === about.entryId ? { designation: 'SHOP-12' } : undefined,
      personName: id => id === 'guest' ? 'Mara' : undefined,
    });
    expect(model?.people).toEqual([{ name: null, count: 2 }, { name: 'Mara', count: 1 }]);
    expect(model?.issues).toEqual([{ source: 'happier.linear', label: 'SHOP-12' }]);
    expect(model?.agentCounts).toEqual([{ agent: 'codex', brandPluginId: 'happier.agent.codex', count: 1 }, { count: 3 }]);
    expect(model?.tasks[0]).toEqual({ id: 'task-1', title: 'mine', agent: { kind: 'backend', backendId: 'codex' } });
  });

  it('coalesces double presses and retries a lost reply using the same private Workflow id', async () => {
    const created = new Set<string>();
    const calls: string[] = [];
    const keep = createPhaseReuseKeep('fixed-id', async id => {
      created.add(id);
      calls.push(id);
      if (calls.length === 1) throw new Error('lost reply');
    });
    const first = keep();
    expect(keep()).toBe(first);
    await expect(first).rejects.toThrow('lost reply');
    await keep();
    expect(calls).toEqual(['fixed-id', 'fixed-id']);
    expect([...created]).toEqual(['fixed-id']);
    await keep();
    expect(calls).toEqual(['fixed-id', 'fixed-id']);
  });
});
