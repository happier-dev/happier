import { describe, expect, it } from 'vitest';
import {
  WorkflowAddressedListReadingV1Schema,
  compareWorkflowListReadingsV1,
  type WorkflowAddressedListReadingV1,
} from './workflowReadingV1.js';

const row = (id: string, answered: boolean | null = false) => ({ id, answered, fields: { subject: id } });
const reading = (
  attempt: number,
  rows: WorkflowAddressedListReadingV1['reading']['rows'],
  complete = true,
): WorkflowAddressedListReadingV1 => WorkflowAddressedListReadingV1Schema.parse({
  reading: { kind: 'list', subject: 'support-queue', complete, rows },
  source: {
    kind: 'discussion',
    discussion: { serverId: 'home', discussionId: 'discussion' },
    invocation: { runId: 'workflow-run', invocationRecordId: 'read-inbox', invocationAttempt: String(attempt) },
  },
});

describe('addressed Workflow list readings', () => {
  it('compares complete lists by row identity regardless of their order or an answer changing', () => {
    const before = reading(1, [row('retained'), row('finished'), row('removed')]);
    const after = reading(2, [row('finished', true), row('fresh-unanswered'), row('retained'),
      row('fresh-answered', true), row('fresh-unknown', null)]);
    expect(compareWorkflowListReadingsV1(before, after)).toEqual({
      kind: 'compared',
      newRows: [row('fresh-unanswered'), row('fresh-answered', true), row('fresh-unknown', null)],
      goneRows: [row('removed')],
      newUnansweredRows: [row('fresh-unanswered')],
    });
  });
  it('establishes absence only from a complete reading', () => {
    const before = reading(1, [row('omitted'), row('visible')]);
    const after = reading(2, [row('visible'), row('fresh')], false);
    expect(compareWorkflowListReadingsV1(before, after)).toEqual({
      kind: 'compared', newRows: [row('fresh')], goneRows: [], newUnansweredRows: [row('fresh')],
    });
    expect(compareWorkflowListReadingsV1(after, before)).toEqual({
      kind: 'compared', newRows: [], goneRows: [row('fresh')], newUnansweredRows: [],
    });
  });
  it('keeps different lists apart and rejects ambiguous row identities', () => {
    const before = reading(1, [row('retained')]);
    const after = reading(2, []);
    expect(compareWorkflowListReadingsV1(before, { ...after, reading: { ...after.reading, subject: 'another-queue' } }))
      .toEqual({ kind: 'incomparable', reason: 'subject_changed' });
    expect(compareWorkflowListReadingsV1(before, {
      ...after, source: { ...after.source, discussion: { ...after.source.discussion, serverId: 'other-home' } },
    })).toEqual({ kind: 'incomparable', reason: 'subject_changed' });
    expect(WorkflowAddressedListReadingV1Schema.safeParse({
      ...before, reading: { ...before.reading, rows: [row('duplicate'), row('duplicate', true)] },
    }).success).toBe(false);
  });
});
