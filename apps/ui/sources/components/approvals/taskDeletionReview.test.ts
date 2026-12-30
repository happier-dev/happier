import { describe, expect, it } from 'vitest';

import { readTaskDeletionConsequence, readTaskDeletionTitle } from './taskDeletionReview';

const task = (title: string) => ({ taskId: title, title });

describe('what deleting a Task says before it happens', () => {
  it('names the deleted phase and says where its Tasks stay before saying what can start', () => {
    const phase = { group: true, children: 2, released: [task('Tell the support team'), task('Switch the traffic over')], parent: task('Spring sale') } as const;
    expect(readTaskDeletionTitle(phase, 'Launch')).toBe('Delete Launch?');
    expect(readTaskDeletionTitle(phase, null)).toBe('Delete this phase?');
    expect(readTaskDeletionConsequence(phase))
      .toBe('Its 2 Tasks stay in Spring sale, directly under the job. 2 Tasks can start then: Tell the support team and Switch the traffic over.');
    expect(readTaskDeletionConsequence({ ...phase, children: 1, released: [] })).toBe('Its Task stays in Spring sale, directly under the job. What waits for what stays the same.');
    expect(readTaskDeletionConsequence({ ...phase, children: 0, released: [] })).toBe('There is nothing in it.');
  });

  it('names a job or ordinary Task and keeps the consequences specific', () => {
    const job = { group: true, children: 5, released: [] } as const;
    const ordinary = { children: 0, released: [] };
    expect(readTaskDeletionTitle(job, 'New checkout')).toBe('Delete New checkout?');
    expect(readTaskDeletionConsequence(job)).toBe('Its 5 Tasks stay in your list. What waits for what stays the same.');
    expect(readTaskDeletionTitle(ordinary, 'Order new hangers')).toBe('Delete "Order new hangers"?');
    expect(readTaskDeletionConsequence(ordinary)).toBe("This can't be undone.");
    expect(readTaskDeletionConsequence({ children: 0, released: ['A', 'B', 'C', 'D'].map(task) }))
      .toBe('4 Tasks can start then: A, B, and 2 more.');
  });
});
