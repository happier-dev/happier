import { describe, expect, it } from 'vitest';
import { internalTaskRef, type TaskList } from '../../../internalTasks/source.js';
import { buildTriageJob } from './jobModel.js';
import { phaseCameBackModel } from './phaseCameBackModel.js';

type Task = TaskList['todos'][number];
const scope = { accountId: 'owner', serverId: 'home' };
const task = (id: string, fields: Partial<Task> = {}): Task => ({
  id, title: id, done: false, state: 'unstarted', createdAt: 1, updatedAt: 9, version: 1, ...fields,
});
const done = (id: string, fields: Partial<Task> = {}) => task(id, { parentId: 'Build', state: 'completed', done: true, ...fields });

function phase(members: Task[], phaseFields: Partial<Task> = {}, nextFields: Partial<Task> = {}, reader = 'owner') {
  const grant: Partial<Task> = reader === 'owner' ? {} : { ownerAccountId: 'owner', access: 'view' };
  const todos = [task('Job', { group: true }), task('Build', { group: true, parentId: 'Job', ...phaseFields }),
    task('Try', { group: true, parentId: 'Job', createdAt: 2, ...nextFields }), ...members].map(row => ({ ...row, ...grant }));
  const list: TaskList = { status: 'ok', scope: { ...scope, accountId: reader }, todos, undoneOrder: ['Job', 'Build', 'Try'], completedOrder: [] };
  const model = buildTriageJob(list, internalTaskRef('Build', 'owner', reader))!;
  const around = buildTriageJob(list, internalTaskRef('Job', 'owner', reader))!;
  return phaseCameBackModel(model, around);
}

describe('phaseCameBackModel', () => {
  it('uses the phase’s own opening and the Task’s exact returned edition', () => {
    const edition = { artifactId: 'preview', bodyVersion: 4 };
    const back = phase([done('Checkout', { report: 'The cart opens. More detail.', results: [edition], completedAt: 7 })],
      { state: 'completed', report: 'The checkout works. Buyers can pay! A third sentence.' });
    expect(back?.say).toBe('The checkout works. Buyers can pay!');
    expect(back?.returned).toMatchObject([{ task: { title: 'Checkout' }, say: 'The cart opens. More detail.', editions: [edition] }]);
    expect(back?.completion).toEqual({ done: 1, canceled: 0, lastAt: 7 });
  });

  it('keeps finished Tasks without pictures and omits the phase report when only a child spoke', () => {
    const back = phase([done('Cart', { report: 'The cart opens. More detail.' }), done('Tax')]);
    expect(back?.say).toBeUndefined();
    expect(back?.returned).toMatchObject([{ task: { title: 'Cart' }, say: 'The cart opens. More detail.', editions: [] }, { task: { title: 'Tax' }, editions: [] }]);
    expect(back?.completion).toEqual({ done: 2, canceled: 0 });
  });

  it('tells what came back in the order of the work, not newest first', () => {
    const back = phase([done('Prices', { completedAt: 30 }), done('Thanks', { completedAt: 20 }),
      task('Payment', { group: true, parentId: 'Build', state: 'completed', completedAt: 15 }),
      done('Card', { parentId: 'Payment', completedAt: 14 }), done('Bank', { parentId: 'Payment', completedAt: 12 }),
      done('Basket', { completedAt: 10 })], { state: 'completed' });
    expect(back?.returned.map(({ task: { title } }) => title)).toEqual(['Basket', 'Bank', 'Card', 'Payment', 'Thanks', 'Prices']);
    expect(back?.finished.map(({ title, names }) => [title, ...names])).toEqual([['Payment', 'Bank', 'Card'], ['Basket'], ['Thanks'], ['Prices']]);
  });

  it('includes a finished group with its own words and counts the Tasks beneath it once', () => {
    const back = phase([
      task('Payment', { group: true, parentId: 'Build', state: 'completed', report: 'Payment works. Try it now.' }),
      done('Card', { parentId: 'Payment', completedAt: 11 }),
    ], { state: 'completed' });
    expect(back?.finished).toMatchObject([{ title: 'Payment', say: 'Payment works.', count: 1 }]);
    expect(back?.completion).toEqual({ done: 1, canceled: 0, lastAt: 11 });
  });

  it('names what a silent group did, and keeps a Task beside the groups apart', () => {
    const back = phase([
      task('Payment', { group: true, parentId: 'Build', state: 'started' }),
      done('Card', { parentId: 'Payment' }), done('Later', { parentId: 'Payment' }), done('Bank', { parentId: 'Payment' }),
      done('Looks', { report: 'It works with the keyboard. More.' }),
    ]);
    expect(back?.finished.map(({ title, say, names, count }) => ({ title, say, names: names.length, count })))
      .toEqual(expect.arrayContaining([{ title: 'Payment', say: undefined, names: 2, count: 3 }, { title: 'Looks', say: 'It works with the keyboard.', names: 0, count: undefined }]));
    expect(back?.finished).toHaveLength(2);
  });

  it('finishes an all-canceled phase without presenting old work as a return', () => {
    const back = phase([task('Abandoned', { parentId: 'Build', state: 'canceled', report: 'An old return.',
      results: [{ artifactId: 'old', bodyVersion: 1 }] })]);
    expect(back?.returned).toEqual([]);
    expect(back?.completion).toEqual({ done: 0, canceled: 1 });
  });

  it('keeps a mixed phase truthful about canceled work and missing dates', () => {
    const back = phase([done('Cart', { completedAt: 7 }), done('Payment'), task('Abandoned', { parentId: 'Build', state: 'canceled' })]);
    expect(back?.completion).toEqual({ done: 2, canceled: 1 });
  });

  it('uses readiness and lifecycle to distinguish the next phase that can start from one underway', () => {
    expect(phase([done('Cart'), task('Verify', { parentId: 'Try', readiness: { ready: true } })])?.next).toEqual({ title: 'Try', kind: 'can_start' });
    expect(phase([done('Cart')], {}, { state: 'started' })?.next).toEqual({ title: 'Try', kind: 'started' });
    expect(phase([done('Cart'), task('Verify', { parentId: 'Try', readiness: { ready: false, reason: 'blocker_unreadable' } })])?.next).toBeUndefined();
  });

  it('shows only a confirmed phase’s visible finishes to a limited reader and never extrapolates', () => {
    expect(phase([done('Shared Task')], {}, {}, 'reader')).toBeNull();
    const back = phase([
      task('Shared group', { group: true, parentId: 'Build', state: 'completed' }),
      done('Shared Task', { parentId: 'Shared group', completedAt: 8 }),
    ], { state: 'completed' }, { state: 'started' }, 'reader');
    expect(back?.returned.map(({ task }) => task.title)).toContain('Shared Task');
    expect(back?.finished).toEqual([{ key: expect.any(String), title: 'Shared group', names: ['Shared Task'] }]);
    expect(back?.completion).toBeUndefined();
    expect(back?.next).toBeUndefined();
  });
});
