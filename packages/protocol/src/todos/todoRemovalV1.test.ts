import { describe, expect, it } from 'vitest';

import { planTodoRemovalV1, type VersionedTodoV1 } from './todoRemovalV1.js';
import { createTodoItemV1, type TodoItemV1 } from './todoSessionLinkV1.js';

const owner = 'owner';
const row = (id: string, fields: Partial<TodoItemV1> = {}): VersionedTodoV1 => ({
  todo: { ...createTodoItemV1({ id, title: id, labels: [] }, 10), ...fields }, version: 0,
});
const hold = { at: 1, by: { kind: 'person', accountId: owner } } as const;

describe('phase deletion', () => {
  it('reparents work under a paused job and keeps claims, holds and inherited waits', async () => {
    const job = row('job', { group: true, hold });
    const prerequisite = row('decide', { group: true, parentId: 'job' });
    const phase = row('phase', { group: true, parentId: 'job', hold, blockedBy: ['decide'] });
    const work = row('work', { parentId: 'phase', state: 'started', attemptBinding: { sessionId: 'worker' } });
    const queued = row('queued', { parentId: 'phase' });
    const next = row('next', { parentId: 'job', group: true, blockedBy: ['phase', 'work'] });
    const result = await planTodoRemovalV1(owner, [job, prerequisite, phase, work, queued, next], phase, []);
    expect(result.preview).toMatchObject({ children: 2, released: [] });
    expect(result.changes).toEqual([
      { todo: { ...next.todo, blockedBy: ['work', 'queued'] }, version: 0 },
      { todo: { ...queued.todo, parentId: 'job', hold, blockedBy: ['decide'] }, version: 0 },
      { todo: { ...work.todo, parentId: 'job', hold, blockedBy: ['decide'] }, version: 0 },
    ]);
  });

  it('keeps inherited waits on active work and lets descendants inherit them', async () => {
    const blocker = row('blocker');
    const phase = row('phase', { group: true, blockedBy: ['blocker', 'unreadable'] });
    const claim = { sessionId: 'running' };
    const active = row('active', { parentId: 'phase', state: 'started', attemptBinding: claim });
    const middle = row('middle', { parentId: 'active', state: 'started', attemptBinding: { sessionId: 'middle-worker' } });
    const queued = row('queued', { parentId: 'middle' });
    const nested = row('nested', { parentId: 'queued' });
    const result = await planTodoRemovalV1(owner, [blocker, phase, active, middle, queued, nested], phase, []);
    expect(result.preview.released).toEqual([]);
    expect(result.changes).toEqual([
      { todo: { ...active.todo, parentId: undefined, blockedBy: ['blocker', 'unreadable'] }, version: 0 },
    ]);
  });

  it.each([false, true])('names released ordinary tasks using effective readiness (paused: %s)', async paused => {
    const job = row('job', { group: true, ...(paused ? { hold } : {}) });
    const phase = row('phase', { group: true, parentId: 'job' });
    const open = row('open', { parentId: 'job' });
    const free = row('free', { title: 'Review the work', parentId: 'job', blockedBy: ['phase'] });
    const waiting = row('waiting', { parentId: 'job', blockedBy: ['phase', 'open'] });
    const group = row('group', { group: true, parentId: 'job', blockedBy: ['phase'] });
    const inventory = [job, phase, open, free, waiting, group];
    const result = await planTodoRemovalV1(owner, inventory, phase, []);
    expect(result.preview).toMatchObject({ children: 0, released: paused ? [] : [{ taskId: 'free', title: 'Review the work' }] });
    expect(result.changes.find(change => change.todo.id === 'waiting')?.todo.blockedBy).toEqual(['open']);
    expect((await planTodoRemovalV1(owner, [...inventory].reverse(), phase, [])).preview.revision).toBe(result.preview.revision);
    const changed = inventory.map(entry => entry === waiting ? { ...waiting, version: 1 } : entry);
    expect((await planTodoRemovalV1(owner, changed, phase, [])).preview.revision).not.toBe(result.preview.revision);
  });

  it('does not replace a wait with a sub-phase whose nested work waits on the same Task', async () => {
    const phase = row('phase', { group: true });
    const nested = row('nested', { group: true, parentId: 'phase' });
    const parent = row('parent', { parentId: 'nested' });
    const leaf = row('leaf', { parentId: 'parent', blockedBy: ['waiter'] });
    const waiter = row('waiter', { blockedBy: ['phase'] });
    const result = await planTodoRemovalV1(owner, [phase, nested, parent, leaf, waiter], phase, []);
    expect(result.changes.find(change => change.todo.id === 'waiter')?.todo.blockedBy).toEqual([]);
  });

  it('adds peer dependencies only when they cannot make a sibling cycle', async () => {
    const phase = row('phase', { group: true });
    const a = row('a', { parentId: 'phase', blockedBy: ['phase'] });
    const b = row('b', { parentId: 'phase', blockedBy: ['phase'] });
    const result = await planTodoRemovalV1(owner, [phase, b, a], phase, []);
    expect(result.changes.map(entry => [entry.todo.id, entry.todo.blockedBy])).toEqual([['a', ['b']], ['b', []]]);
    expect(result.preview.released).toEqual([{ taskId: 'b', title: 'b' }]);
  });
});
