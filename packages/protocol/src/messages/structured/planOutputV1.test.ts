import { describe, expect, it } from 'vitest';

import { PlanOutputTasksV1Schema } from './planOutputV1.js';

const task = (id: string, blockedBy?: string[], baseFromTaskId?: string) =>
  ({ id, title: id, ...(blockedBy ? { blockedBy } : {}), ...(baseFromTaskId ? { baseFromTaskId } : {}) });

describe('PlanOutputTasksV1Schema', () => {
  it('keeps the Agent\'s order when a Task waits for one listed later', () => {
    const tasks = [task('ship', ['test', 'build'], 'test'), task('test', ['build']), task('build')];
    expect(PlanOutputTasksV1Schema.parse(tasks)).toEqual(tasks);
  });

  it('retains the ordered parts of a Task', () => {
    const tasks = [{ ...task('build'), parts: ['Add the endpoint', 'Check the response'] }];
    expect(PlanOutputTasksV1Schema.parse(tasks)).toEqual(tasks);
  });

  it.each([
    ['that wait for each other', [task('free'), task('a', ['c']), task('b', ['a']), task('c', ['b'])], [[1, 'blockedBy'], [2, 'blockedBy'], [3, 'blockedBy']]],
    ['that wait for themselves', [task('a', ['a'])], [[0, 'blockedBy']]],
    ['that wait for something outside the plan', [task('a', ['elsewhere'])], [[0, 'blockedBy']]],
    ['that share an id', [task('a'), task('a')], [[1, 'id']]],
    ['whose branch comes from a Task they do not wait for', [task('a'), task('b', [], 'a')], [[1, 'baseFromTaskId']]],
  ])('refuses Tasks %s', (_case, tasks, paths) => {
    expect(PlanOutputTasksV1Schema.safeParse(tasks).error?.issues.map(({ path }) => path)).toEqual(paths);
  });
});
