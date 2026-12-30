import { describe, expect, it, vi } from 'vitest';

import { buildReviewTryItReportFixture } from '@/dev/testkit/fixtures/reviewTryIt';
import type { ReviewHumanStateV1 } from '@happier-dev/protocol/reviews/reviewHumanV1';
import type { ReviewListItemV1 } from '@happier-dev/protocol/reviews/reviewListV1';

vi.mock('@/text', async () => {
  const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
  return createTextModuleMock();
});

import { reviewReviewerIdForSelectionV1 } from '@happier-dev/protocol/reviews/reviewStart';

import { projectReviewRoundReviewers, reviewRoundFailureReason } from '../reviewRoundReviewers';
import { projectPeople, projectRound } from './ReviewDetailHost';
import { projectReviewGlance } from './reviewGlance';

const human: ReviewHumanStateV1 = {
  reviewId: 'review-1',
  roundOrdinal: 2,
  requests: [
    { id: 'mika-1', roundOrdinal: 1, principal: { kind: 'account', accountId: 'mika' }, required: true, needsAccess: false },
    { id: 'mika-2', roundOrdinal: 2, principal: { kind: 'account', accountId: 'mika' }, required: true, needsAccess: false },
    { id: 'me-2', roundOrdinal: 2, principal: { kind: 'account', accountId: 'me' }, required: false, needsAccess: false },
  ],
  verdicts: [{ accountId: 'mika', roundOrdinal: 1, verdict: 'request_changes', submittedAt: 1, revision: 1 }],
  needsYou: { reviewId: 'review-1', roundOrdinal: 2, reason: 'review_needs_you', needsYou: true,
    requestedVerdict: true, pendingDecisions: false, canSubmitVerdict: true },
};

describe('Review page people', () => {
  it('draws each verdict inside its own round: round 1 keeps it, round 2 asks again and waits for the viewer', () => {
    const round1 = projectPeople({ human, round: 1, names: null, viewerAccountId: 'me' });
    expect(round1?.participants.map(person => [person.id, person.state])).toEqual([
      ['mika-1', 'reviewWalkthrough.detail.verdictChangesRequested'],
    ]);
    expect(round1?.status).toBe('done');
    const round2 = projectPeople({ human, round: 2, names: null, viewerAccountId: 'me' });
    expect(round2?.participants.map(person => [person.id, person.state, person.qualifier ?? null])).toEqual([
      ['mika-2', 'reviewWalkthrough.detail.askedAgain', null],
      // The row's "Waiting for you" says it once; the viewer's own entry does not repeat it.
      ['me-2', null, 'reviewWalkthrough.detail.optional'],
    ]);
    expect(round2?.status).toBe('waiting');
    // A required person who owes an answer keeps the row waiting for everyone else too.
    const others = { ...human, needsYou: { ...human.needsYou, needsYou: false, requestedVerdict: false, waitingForRequiredPerson: true as const } };
    expect(projectPeople({ human: others, round: 2, names: null, viewerAccountId: 'owner' })).toMatchObject({ status: 'waiting', detail: null });
    expect(projectPeople({ human: others, round: 1, names: null, viewerAccountId: 'owner' })?.status).toBe('done');
    expect(round2?.detail).toBe('reviewWalkthrough.detail.waitingForYou');
  });

  it('has no people row for a round nobody was asked to review', () => {
    expect(projectPeople({ human: { ...human, requests: [] }, round: 2, names: null, viewerAccountId: 'me' })).toBeNull();
  });

  it('draws no reviewers row for a round only people review', () => {
    const round = projectRound({ ordinal: 1, state: 'completed', startedAt: 1, finishedAt: 2, reviewerIds: [], runs: [] });
    expect(round.groups).toEqual([]);
    const reviewed = projectRound({ ordinal: 1, state: 'completed', startedAt: 1, finishedAt: 2, reviewerIds: ['s0:r0'], runs: [],
      reviewerOutcomes: [{ reviewerId: 's0:r0', outcome: 'completed' }] });
    expect(reviewed.groups.map(group => group.id)).toEqual(['reviewers']);
  });

  it('groups a round run in steps by the step that ran each reviewer (lab detail-rounds)', () => {
    // The admitted roster's slot ids, as the start owner writes them: two reviewers in step 1, a double-check in step 2.
    const [a, b, c] = [reviewReviewerIdForSelectionV1(0, 0), reviewReviewerIdForSelectionV1(1, 0), reviewReviewerIdForSelectionV1(0, 1)];
    const round = projectRound({ ordinal: 1, state: 'partial', startedAt: 1, finishedAt: 2, reviewerIds: [a!, b!, c!], runs: [],
      reviewerDisplayNames: { [a!]: 'Claude', [b!]: 'Codex', [c!]: 'Claude' },
      reviewerOutcomes: [{ reviewerId: a!, outcome: 'completed' }, { reviewerId: b!, outcome: 'failed' }, { reviewerId: c!, outcome: 'completed' }] });
    expect(round.groups.map(group => [group.id, group.status, group.participants.map(person => person.id)])).toEqual([
      ['step:1', 'failed', [a, b]],
      ['step:2', 'done', [c]],
    ]);
    expect(round.groups[0]?.title).toBe('reviewWalkthrough.detail.stepReviewers(step=1,count=2)');
  });

  it('marks a row as failed only when a reviewer failed; a reviewer that finished in part marks it as partial', () => {
    const [a, b] = [reviewReviewerIdForSelectionV1(0, 0), reviewReviewerIdForSelectionV1(1, 0)];
    const statusOf = (last: 'partial' | 'failed') => projectRound({ ordinal: 1, state: 'partial', startedAt: 1, finishedAt: 2,
      reviewerIds: [a!, b!], runs: [], reviewerDisplayNames: { [a!]: 'Claude', [b!]: 'Codex' },
      reviewerOutcomes: [{ reviewerId: a!, outcome: 'completed' }, { reviewerId: b!, outcome: last }] }).groups[0]?.status;
    expect(statusOf('partial')).toBe('partial');
    expect(statusOf('failed')).toBe('failed');
  });

  it('keeps one reviewers row for a one-step round', () => {
    const ids = [reviewReviewerIdForSelectionV1(0, 0), reviewReviewerIdForSelectionV1(1, 0)];
    const round = projectRound({ ordinal: 1, state: 'completed', startedAt: 1, finishedAt: 2, reviewerIds: ids, runs: [],
      reviewerDisplayNames: { [ids[0]!]: 'Claude', [ids[1]!]: 'Codex' } });
    expect(round.groups.map(group => group.id)).toEqual(['reviewers']);
  });

  it('says a failed round\'s outcome, then its one cause once; a reviewer that ended for it only says it didn\'t finish (J5 N2)', () => {
    // The settled round as the round owner records it: both reviewers ended launch_failed (their recorded reason).
    const round = { ordinal: 1, state: 'failed' as const, startedAt: 1, finishedAt: 2, reviewerIds: ['step-1-reviewer-1', 'step-1-reviewer-2'], runs: [],
      reviewerOutcomes: ['step-1-reviewer-1', 'step-1-reviewer-2'].map(reviewerId => ({ reviewerId, outcome: 'failed' as const,
        reason: { run: 'launch_failed' as const } })) };
    const reviewers = projectReviewRoundReviewers(round, undefined);
    expect(reviewRoundFailureReason(reviewers)).toBe('reviewWalkthrough.detail.reasonLaunchFailed');
    const glance = projectReviewGlance(round, null, { failureReason: reviewRoundFailureReason(reviewers) });
    expect(glance?.sentence).toBe('reviewWalkthrough.detail.glanceFailed');
    expect(glance?.facts).toEqual(['reviewWalkthrough.detail.reasonLaunchFailed']);
    expect(projectRound(round).groups[0]?.participants.map(person => person.state)).toEqual([
      'reviewWalkthrough.collection.stateFailed', 'reviewWalkthrough.collection.stateFailed']);
    // Two different causes: no single cause to state, so each reviewer keeps its own.
    const mixed = [{ ...reviewers[0]!, reason: 'Usage limit reached' }, reviewers[1]!];
    expect(reviewRoundFailureReason(mixed)).toBeNull();
  });

  it('names a reviewer by its name alone under its step\'s row, though the Review tells namesakes apart by step (J5 N5)', () => {
    const [a, b] = [reviewReviewerIdForSelectionV1(0, 0), reviewReviewerIdForSelectionV1(0, 1)];
    const round = projectRound({ ordinal: 1, state: 'completed', startedAt: 1, finishedAt: 2, reviewerIds: [a!, b!], runs: [],
      reviewerDisplayNames: { [a!]: 'OpenCode', [b!]: 'OpenCode' },
      reviewerOutcomes: [{ reviewerId: a!, outcome: 'completed' }, { reviewerId: b!, outcome: 'completed' }] });
    expect(round.groups.map(group => group.participants.map(person => person.label))).toEqual([['OpenCode'], ['OpenCode']]);
  });

  it('never says there is nothing to fix while a check could not be done', () => {
    const round = (story: 'blocked' | 'passed') => ({ ordinal: 1, state: 'completed' as const, startedAt: 1, finishedAt: 2, runs: [], reviewerIds: ['qa'],
      reviewerOutcomes: [{ reviewerId: 'qa', outcome: 'completed' as const, tryIt: buildReviewTryItReportFixture({ story }) }] });
    const nothingFound = { state: 'completed', counts: { total: 0, needsDecision: 0 } } as ReviewListItemV1;
    expect(projectReviewGlance(round('blocked'), nothingFound)?.sentence).toBe('reviewWalkthrough.detail.glanceChecksBlocked(count=1)');
    expect(projectReviewGlance(round('passed'), nothingFound)?.sentence).toBe('reviewWalkthrough.detail.glanceNoFindings');
    // What a person has to decide still leads.
    expect(projectReviewGlance(round('blocked'), { ...nothingFound, counts: { total: 1, needsDecision: 1 } } as ReviewListItemV1)?.sentence)
      .toBe('reviewWalkthrough.detail.glanceToDecide(count=1)');
  });

  it('says testers, not reviewers, for the step and the round that try the app', () => {
    const [reads, tries] = [reviewReviewerIdForSelectionV1(0, 0), reviewReviewerIdForSelectionV1(0, 1)];
    const running = { ordinal: 1, state: 'running' as const, startedAt: 1, finishedAt: null, runs: [] };
    const both = { ...running, reviewerIds: [reads, tries], tryItReviewerIds: [tries] };
    expect(projectRound(both).groups.map(group => group.title)).toEqual([
      'reviewWalkthrough.detail.stepReviewers(step=1,count=1)', 'reviewWalkthrough.detail.testers.step(step=2,count=1)']);
    expect(projectReviewGlance(both, null, { reviewersDone: { done: 1, total: 2 } })?.sentence)
      .toBe('reviewWalkthrough.detail.everyone.runningProgress(done=1,total=2)');

    // A tester that couldn't start reported nothing; the round still knows what it was.
    const failed = { ...running, state: 'failed' as const, finishedAt: 2, reviewerIds: [reads], tryItReviewerIds: [reads],
      reviewerOutcomes: [{ reviewerId: reads, outcome: 'failed' as const }] };
    expect(projectRound(failed).groups[0]).toMatchObject({ title: 'reviewWalkthrough.detail.testers.count(count=1)' });
    expect(projectReviewRoundReviewers(failed, undefined)[0]?.name).toBe('reviewWalkthrough.detail.testers.place(count=1)');
    expect(projectReviewGlance({ ...running, reviewerIds: [reads], tryItReviewerIds: [reads] }, null)?.sentence).toBe('reviewWalkthrough.detail.testers.running');

    // A round from before the field knows a tester by what it reported.
    const { tryItReviewerIds: _named, ...older } = failed;
    expect(projectRound(older).groups[0]?.title).toBe('reviewWalkthrough.detail.reviewersCount(count=1)');
    expect(projectRound({ ...older, state: 'completed', reviewerOutcomes: [{ reviewerId: reads, outcome: 'completed',
      tryIt: buildReviewTryItReportFixture() }] }).groups[0]?.title).toBe('reviewWalkthrough.detail.testers.count(count=1)');
  });

  it('leads a running round\'s verdict with the live mark and how many reviewers are done (J5 N3)', () => {
    const round = { ordinal: 1, state: 'running' as const, startedAt: 1, finishedAt: null, reviewerIds: ['a', 'b'], runs: [] };
    const glance = projectReviewGlance(round, null, { reviewersDone: { done: 1, total: 2 } });
    expect(glance).toMatchObject({ live: true, sentence: 'reviewWalkthrough.detail.glanceRunningProgress(done=1,total=2)' });
    // One reviewer has no progress to count: the plain running sentence.
    expect(projectReviewGlance(round, null, { reviewersDone: { done: 0, total: 1 } })?.sentence).toBe('reviewWalkthrough.detail.glanceRunning');
  });
});
