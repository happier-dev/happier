import { describe, expect, it } from 'vitest';

import { projectInternalTaskExactListEntryV1, readInternalTaskDetailDataV1 } from './detailData.js';

describe('readInternalTaskDetailDataV1', () => {
  it('preserves comment access from the exact Task read', () => {
    expect(readInternalTaskDetailDataV1({ state: 'started', access: 'comment' }))
      .toEqual({ state: 'started', access: 'comment' });
  });

  it('reads a Task’s live claim so its release can be observed', () => {
    expect(readInternalTaskDetailDataV1({ state: 'started', claim: { attemptBinding: { sessionId: 's-1', runId: 'r-1' }, claimedAt: 40 } }))
      .toEqual({ state: 'started', claim: { attemptBinding: { sessionId: 's-1', runId: 'r-1' }, claimedAt: 40 } });
  });

  it('keeps who was asked when a Review goes along with the Task', () => {
    const ask = { to: 'nora', by: 'elliot', at: 40, accessBefore: 'none' };
    expect(readInternalTaskDetailDataV1({ state: 'ready_for_review',
      ask: { ...ask, reviewHandover: { reviewId: 'review-1', roundOrdinal: 2, noteId: 'note-1' } } }))
      .toEqual({ state: 'ready_for_review', ask });
  });

  it('keeps no claim fact from a malformed attempt binding', () => {
    expect(readInternalTaskDetailDataV1({ state: 'started', claim: { attemptBinding: { runId: 'r-1' }, claimedAt: 40 } }))
      .toEqual({ state: 'started' });
  });

  it('keeps the edited lead and the earlier work of a Task when its list row is refreshed alone', () => {
    const entryRef = { source: { id: 'internal-tasks', kind: 'internalTask' }, collisionScope: 'personal', kindId: 'task', entryId: 'job' };
    expect(projectInternalTaskExactListEntryV1({ taskVersion: 3, detailData: {
      state: 'unstarted', savedJobLeadSessionId: 'new-lead', hasEarlierWork: true, sessionLinks: { kind: 'complete', links: [] },
    } }, entryRef as Parameters<typeof projectInternalTaskExactListEntryV1>[1], 'personal')).toMatchObject({ savedJobLeadSessionId: 'new-lead', hasEarlierWork: true });
  });
});
