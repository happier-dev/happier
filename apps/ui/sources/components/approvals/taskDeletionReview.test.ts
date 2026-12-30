import { describe, expect, it } from 'vitest';

import { readTaskDeletionConsequence, readTaskDeletionTitle } from './taskDeletionReview';

const task = (title: string) => ({ taskId: title, title });

describe('what deleting a Task says before it happens', () => {
  it('names what can start first, then where the Tasks inside stay', () => {
    const phase = { group: true, children: 5, released: [task('Write the email'), task('Test checkout')], parent: task('Spring sale') } as const;
    expect(readTaskDeletionTitle(phase)).toBe('Delete this phase?');
    expect(readTaskDeletionConsequence(phase))
      .toBe('2 tasks can start then: Write the email and Test checkout. Its 5 tasks stay in Spring sale.');
  });

  it('counts the names it leaves out and stays silent when nothing follows', () => {
    expect(readTaskDeletionConsequence({ children: 0, released: ['A', 'B', 'C', 'D'].map(task) }))
      .toBe('4 tasks can start then: A, B, and 2 more.');
    expect(readTaskDeletionConsequence({ children: 0, released: [] })).toBeNull();
    expect(readTaskDeletionTitle({ children: 0, released: [] })).toBeNull();
    expect(readTaskDeletionTitle({ group: true, children: 1, released: [] })).toBe('Delete this job?');
  });
});
