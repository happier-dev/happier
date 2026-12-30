import { describe, expect, it, vi } from 'vitest';

vi.mock('@/text', async () => {
  const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
  return createTextModuleMock();
});

import { readReviewFindingFixCheckV1, REVIEW_COMMENT_SUGGESTION_REASONS_EXTENSION_V1, ReviewCommentTransitionV1Schema } from '@happier-dev/protocol/reviews/comments/v1';

import { reviewFindingDecidedNote, reviewFindingFacts, reviewHistoryFacts } from './reviewFindingFacts';

describe('Review finding facts', () => {
  it('says how a finding stands in the opened round, and when its lines are untouched', () => {
    expect(reviewFindingFacts({ appearance: 'new', scopeAttribution: undefined, roundOrdinal: 1 })).toEqual([]);
    expect(reviewFindingFacts({ appearance: 'new', scopeAttribution: undefined, roundOrdinal: 2 }))
      .toEqual(['reviewWalkthrough.detail.newInRound(round=2)']);
    expect(reviewFindingFacts({ appearance: 'still_there', scopeAttribution: 'pre_existing', roundOrdinal: 2 }))
      .toEqual(['reviewWalkthrough.detail.stillThere', 'reviewWalkthrough.detail.preExisting']);
    expect(reviewFindingFacts({ appearance: 'looks_addressed', scopeAttribution: 'unknown', roundOrdinal: 3 }))
      .toEqual(['reviewWalkthrough.detail.notFoundInRound(round=3)']);
    // Other words than before are worth reading, so the row says so.
    expect(reviewFindingFacts({ appearance: 'still_there', reworded: true, scopeAttribution: undefined, roundOrdinal: 2 }))
      .toEqual(['reviewWalkthrough.detail.stillThereReworded']);
    // It had been fixed in between, so "Still there" would hide that the fix did not hold.
    expect(reviewFindingFacts({ appearance: 'still_there', reworded: true, reopened: true, scopeAttribution: undefined, roundOrdinal: 2 }))
      .toEqual(['reviewWalkthrough.detail.findingFoundAgain']);
    // Beside a finding on untouched lines, one on touched lines says so; in a list of those alone it needs no word.
    expect(reviewFindingFacts({ appearance: undefined, scopeAttribution: 'in_selected_changes', besidePreExisting: true, roundOrdinal: 1 }))
      .toEqual(['reviewWalkthrough.detail.causedByChanges']);
    expect(reviewFindingFacts({ appearance: undefined, scopeAttribution: 'unknown', besidePreExisting: true, roundOrdinal: 1 })).toEqual([]);
    // Unknown stays unknown: no word is drawn for it.
    expect(reviewFindingFacts({ appearance: 'unknown', scopeAttribution: 'in_selected_changes', roundOrdinal: 2 })).toEqual([]);
  });

  it('keeps advice separate from independent checks of the exact comparison and finding edition', () => {
    const by = { kind: 'workflow' as const, runId: 'fix-check', executionRunId: 'checker' };
    const actor = 'workflow:fix-check:executionRun:checker';
    const resolution = ReviewCommentTransitionV1Schema.parse({
      transitionId: 'resolve', fromState: 'open', toState: 'resolved', transitionedAt: 2, serverRevision: 2,
      transitionedBy: { kind: 'workflow', runId: 'fix-check', executionRunId: 'implementer' },
    });
    const reopen = ReviewCommentTransitionV1Schema.parse({
      transitionId: 'reopen', fromState: 'resolved', toState: 'open', transitionedAt: 4, transitionedBy: by, reason: 'The condition can still be bypassed.',
    });
    const comment = {
      state: 'resolved' as const, bodyVersion: 1, transitions: [resolution],
      dispositions: { [actor]: 'suggest_ignore' as const },
      dispositionNotes: { [actor]: { by, at: 3, reason: 'The condition now holds.' } },
      extensions: { [REVIEW_COMMENT_SUGGESTION_REASONS_EXTENSION_V1]: { [actor]: { at: 3, value: { kind: 'already_fixed' } } } },
    };
    const comparisonId = 'a'.repeat(64);
    expect(readReviewFindingFixCheckV1(comment, { comparisonId }, ['fix-check'])).toBeUndefined();
    const checked = { ...comment, extensions: { [REVIEW_COMMENT_SUGGESTION_REASONS_EXTENSION_V1]: {
      [actor]: { at: 3, value: { kind: 'already_fixed' },
        checkedFinding: { comparison: { id: comparisonId }, expectedServerRevision: 2, bodyVersion: 1 } },
    } } };
    expect(readReviewFindingFixCheckV1({ ...checked, transitions: [{ ...resolution, transitionedBy: by }] }, { comparisonId }, ['fix-check'])).toBeUndefined();
    expect(readReviewFindingFixCheckV1({ ...checked, bodyVersion: 2 }, { comparisonId })).toBeUndefined();
    expect(readReviewFindingFixCheckV1({ ...checked, transitions: [resolution, reopen, { ...resolution, serverRevision: 5 }] }, { comparisonId })).toBeUndefined();
    expect(readReviewFindingFixCheckV1(checked, { comparisonId: 'b'.repeat(64) })).toBeUndefined();
    const fixCheck = readReviewFindingFixCheckV1(checked, { comparisonId });
    expect(fixCheck).toEqual({ kind: 'checked' });
    expect(reviewFindingFacts({ appearance: 'looks_addressed', scopeAttribution: undefined, roundOrdinal: 3, fixCheck })).toEqual([]);
    expect(readReviewFindingFixCheckV1({ ...comment, state: 'open', transitions: [resolution, reopen] }, { comparisonId }, ['fix-check']))
      .toEqual({ kind: 'reopened', reason: reopen.reason });
  });

  it('states the history owner facts for a finding across runs, never a guess', () => {
    expect(reviewHistoryFacts({ priorRunCount: 4, openReviewCount: 2, newSincePrevious: false, inCurrentReview: true, inPreviousReview: true }))
      .toEqual(['reviewWalkthrough.detail.historyEarlierRuns(count=4)', 'reviewWalkthrough.detail.historyOpenElsewhere(count=2)']);
    expect(reviewHistoryFacts({ priorRunCount: 0, openReviewCount: 0, newSincePrevious: true, inCurrentReview: true, inPreviousReview: false }))
      .toEqual(['reviewWalkthrough.detail.historyNewSincePrevious']);
    expect(reviewHistoryFacts({ priorRunCount: 1, openReviewCount: 0, newSincePrevious: null, inCurrentReview: false, inPreviousReview: true }))
      .toEqual(['reviewWalkthrough.detail.historyEarlierRuns(count=1)']);
  });

  it('says who decided a finding and when, from its latest decision transition (lab detail-finding-vB)', () => {
    // Transitions parsed through the comment owner's schema, as the comment read returns them.
    const transition = (status: 'accept' | 'reject' | 'needs_refinement' | undefined, by: unknown, at: number) => ReviewCommentTransitionV1Schema.parse({
      transitionId: `t-${at}`, toState: 'open', transitionedAt: at, transitionedBy: by, ...(status ? { reviewTriageStatus: status } : {}) });
    const me = { kind: 'user', userId: 'me' };
    expect(reviewFindingDecidedNote({ transitions: [] }, 'me')).toBeNull();
    expect(reviewFindingDecidedNote({ transitions: [transition(undefined, me, 1)] }, 'me')).toBeNull();
    expect(reviewFindingDecidedNote({ transitions: [transition('reject', { kind: 'user', userId: 'mika' }, 1), transition('accept', me, 2)] }, 'me'))
      .toContain('reviewWalkthrough.detail.decidedByYou');
    expect(reviewFindingDecidedNote({ transitions: [transition('accept', { kind: 'user', userId: 'mika' }, 2)] }, 'me'))
      .toContain('reviewWalkthrough.detail.decidedAt');
    expect(reviewFindingDecidedNote({ transitions: [transition('accept', { kind: 'agent', agentId: 'codex', sessionId: 's' }, 2)] }, 'me'))
      .toContain('reviewWalkthrough.detail.decidedBy');
    // Asking for refinement is not a decision: the decision owner reads it as undecided, so no "Decided" is said.
    expect(reviewFindingDecidedNote({ transitions: [transition('accept', me, 1), transition('needs_refinement', me, 2)] }, 'me')).toBeNull();
  });
});
