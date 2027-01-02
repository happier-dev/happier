import { describe, expect, it } from 'vitest';

import { PlanOutputTasksV1Schema } from './planOutputV1.js';
import { SessionPlanOfferInputV1Schema, SessionPlanOfferV1Schema } from './sessionPlanOfferV1.js';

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

describe('shared Workflow on a plan offer', () => {
  it('carries the same unsaved definition from Action input to the transcript', () => {
    const tasks = Array.from({ length: 8 }, (_, index) => task(`piece-${index + 1}`));
    const sharedWorkflow = {
      version: 1, inputs: [], defaults: {},
      blocks: [{
        kind: 'loop', id: 'pieces',
        repetition: { kind: 'items', items: { kind: 'literal', value: tasks }, execution: 'sequential', failurePolicy: 'fail_stop' },
        body: [{
          kind: 'step', id: 'second-look', name: 'Second look',
          document: { text: 'Check the piece again', references: [], attachments: [] },
          input: [], result: { kind: 'text' },
          onlyWhen: { kind: 'any', conditions: ['piece-2', 'piece-7'].map(value => ({
            kind: 'compare', operator: 'eq', left: { kind: 'item', field: 'value', path: ['id'] },
            right: { kind: 'literal', value },
          })) },
        }],
      }],
    };
    const plan = { summary: 'Repair the eight pieces', sections: [], tasks, sharedWorkflow };
    const admitted = SessionPlanOfferInputV1Schema.parse({ mode: 'wait', plan });
    const offer = SessionPlanOfferV1Schema.parse({ ...admitted, offerId: 'offer', held: true, status: 'waiting' });
    expect(offer.plan.sharedWorkflow).toEqual(sharedWorkflow);
  });
});
