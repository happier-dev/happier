import { describe, expect, it, vi } from 'vitest';

import { buildReviewCommentFixture } from '@/dev/testkit/fixtures/reviewComments';
import { buildReviewTryItReportFixture } from '@/dev/testkit/fixtures/reviewTryIt';
import {
  formatReviewCommentActorDispositionKey,
  REVIEW_FINDING_CHECKS_EXTENSION_V1,
  REVIEW_FINDING_REVIEWER_CHECK_EXTENSION_V1,
  type ReviewFindingCheckV1,
} from '@happier-dev/protocol/reviews/comments/v1';
import type { ReviewHumanStateV1 } from '@happier-dev/protocol/reviews/reviewHumanV1';
import type { ReviewListItemV1 } from '@happier-dev/protocol/reviews/reviewListV1';

vi.mock('@/text', async () => {
  const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
  return createTextModuleMock();
});

import { prepareReviewRoundV1 } from '@happier-dev/protocol/reviews/prepareReviewRoundV1';
import { ReviewStartInputSchema, reviewReviewerIdsForStartV1, reviewReviewerIdForSelectionV1, reviewTryItReviewerIdsForStartV1 } from '@happier-dev/protocol/reviews/reviewStart';
import type { ReviewTryItStepRefV1 } from '@happier-dev/protocol/reviews/reviewTryItV1';
import { createInMemoryReviewRecordPortV1 } from '../../../../../../packages/protocol/src/reviews/reviewArtifactV1.testkit';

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
    expect(projectPeople({ human: others, round: 2, names: null, viewerAccountId: 'owner' })).toMatchObject({ status: 'waiting', detail: 'reviewWalkthrough.detail.glanceWaitingForRequired' });
    expect(projectPeople({ human: others, round: 1, names: null, viewerAccountId: 'owner' })?.status).toBe('done');
    expect(round2?.detail).toBe('reviewWalkthrough.detail.waitingForYou');
  });

  it('names whose required answer is missing, counts several, and only states the fact for an earlier round', () => {
    const sam = { id: 'sam-2', roundOrdinal: 2, principal: { kind: 'account' as const, accountId: 'sam' }, required: true, needsAccess: false, awaitingRequiredResponse: true as const };
    const mika = { ...sam, id: 'mika-2', principal: { kind: 'account' as const, accountId: 'mika' } };
    const design = { ...sam, id: 'design-2', principal: { kind: 'group' as const, teamId: 'acme', groupId: 'design' } };
    const ari = { id: 'ari-2', roundOrdinal: 2, principal: { kind: 'account' as const, accountId: 'ari' }, required: false, needsAccess: false };
    const names = new Map([['account:sam', 'Sam Okafor'], ['account:mika', 'Mika Tanaka'], ['group:acme:design', 'Design, Acme']]);
    const waiting = { ...human, needsYou: { ...human.needsYou, needsYou: false, requestedVerdict: false, waitingForRequiredPerson: true as const } };
    const row = (requests: ReviewHumanStateV1['requests'], known: ReadonlyMap<string, string> | null = names) =>
      projectPeople({ human: { ...waiting, requests }, round: 2, names: known, viewerAccountId: 'owner' });

    const one = row([sam, ari]);
    expect(one).toMatchObject({ status: 'waiting', detail: 'reviewWalkthrough.detail.waitingForPerson(name=Sam Okafor)', detailTone: null });
    // Who still owes an answer reads apart from who may give one.
    expect(one?.participants.map(person => [person.id, person.state])).toEqual([['sam-2', 'reviewWalkthrough.detail.asked'], ['ari-2', null]]);
    expect(row([design])?.detail).toBe('reviewWalkthrough.detail.waitingForPerson(name=Design, Acme)');
    expect(row([sam, mika])?.detail).toBe('reviewWalkthrough.detail.waitingForPeople(count=2)');
    // A group is not a person, so the count is of answers.
    expect(row([sam, design])?.detail).toBe('reviewWalkthrough.detail.waitingForAnswers(count=2)');
    // An unread name is never replaced by an Account id.
    expect(row([sam], null)?.detail).toBe('reviewWalkthrough.detail.glanceWaitingForRequired');

    const self = projectPeople({ human: { ...human, requests: [sam] }, round: 2, names: null, viewerAccountId: 'sam' });
    expect(self).toMatchObject({ detail: 'reviewWalkthrough.detail.waitingForYou', participants: [{ state: null }] });

    const earlier = projectPeople({ human: { ...waiting, verdicts: [], requests: [{ ...sam, roundOrdinal: 1 }] }, round: 1, names, viewerAccountId: 'owner' });
    expect(earlier).toMatchObject({ status: 'waiting', detail: null, participants: [{ state: 'reviewWalkthrough.detail.didNotAnswer' }] });
  });

  it('says that a rule asks for a person, beside whether they can open the Review', () => {
    const asked = { id: 'mika-2', roundOrdinal: 2, principal: { kind: 'account' as const, accountId: 'mika' }, required: true, needsAccess: false, requiredByPolicy: true as const };
    const qualifiers = projectPeople({ human: { ...human, requests: [asked, { ...asked, id: 'sam-2', principal: { kind: 'account', accountId: 'sam' }, needsAccess: true },
      { ...asked, id: 'ari-2', principal: { kind: 'account', accountId: 'ari' }, requiredByPolicy: undefined }] }, round: 2, names: null, viewerAccountId: 'me' })
      ?.participants.map(person => person.qualifier);
    expect(qualifiers?.[0]).toBe('reviewWalkthrough.requiredPeople.byRule');
    expect(qualifiers?.[1]).toContain('reviewWalkthrough.requiredPeople.byRule');
    expect(qualifiers?.[1]).toContain('reviewWalkthrough.detail.needsAccess');
    expect(qualifiers?.[2]).toBeNull();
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

  it('projects each round’s saved file and line counts and preserves older file-only coverage', () => {
    const round = { ordinal: 1, state: 'completed' as const, startedAt: 1, finishedAt: 2, reviewerIds: [], runs: [] };
    const previous = projectRound({ ...round, subjectCoverage: { filesRead: 2, totalFiles: 3, scope: 'partial', independent: false } });
    const current = projectRound({ ...round, ordinal: 2, subjectCoverage: { totalFiles: 2, lineChanges: { additions: 14, deletions: 6 } } });
    expect(previous.size).toEqual({ fileCount: 3 });
    expect(current.size).toEqual({ fileCount: 2, lineChanges: { additions: 14, deletions: 6 } });
  });

  it('counts an observed reviewer step once per finding and leaves historical evidence unknown', () => {
    const reviewerId = reviewReviewerIdForSelectionV1(0, 0);
    const report = buildReviewTryItReportFixture({ checked: ['rename-4'] });
    const direct = { kind: 'tryIt' as const, reviewId: 'review-1', roundOrdinal: 2, reviewerId,
      scenarioId: 'rename', stepId: 'rename-4', targetId: 'desktop', occurrence: 1, attempt: 1 };
    const finding = (id: string, evidence?: ReturnType<typeof buildReviewCommentFixture>['evidence']) =>
      buildReviewCommentFixture({ id, reviewId: 'review-1', roundOrdinal: 2, evidence });
    const round = { ordinal: 2, state: 'completed' as const, startedAt: 1, finishedAt: 2, reviewerIds: [reviewerId], runs: [],
      reviewerDisplayNames: { [reviewerId]: 'Codex' },
      reviewerOutcomes: [{ reviewerId, outcome: 'completed' as const, tryIt: report }] };
    const comments = [finding('tried', [direct, direct]), finding('earlier-round', [{ ...direct, roundOrdinal: 1 }]), finding('unknown')];
    const projected = projectRound(round, undefined, undefined, undefined, { comments, complete: true });

    expect(projected.findingChecks?.counts).toEqual({ tried: 1, reported: 0, read: 0 });
    expect([...projected.findingChecks?.byFindingId ?? []]).toMatchObject([
      ['tried', { kind: 'tried', by: { kind: 'reviewer', reviewerId, displayName: 'Codex' },
        evidence: { kind: 'tryIt', step: { observed: 'All 1,284 transactions. Both filter chips are gone.' } } }],
      ['earlier-round', { kind: 'unknown' }],
      ['unknown', { kind: 'unknown' }],
    ]);
  });

  it('credits a settled retry for its fresh step and treats a checker citing a carried step as read', async () => {
    const reviewRecords = createInMemoryReviewRecordPortV1();
    const reviewId = 'review-1';
    const workflowRunId = 'original-review-workflow';
    const reviewer = { kind: 'session' as const, session: { serverId: 'home', sessionId: 'tester' } };
    const reviewInput = ReviewStartInputSchema.parse({ scope: 'repository', instructions: 'Review the filters.',
      reviewers: [reviewer], steps: [
        { kind: 'review', reviewers: [reviewer], instructions: 'Read the filter changes.' },
        { kind: 'try', reviewers: [reviewer], instructions: 'Try the filters.',
          tryIt: { app: { url: 'http://localhost:5173' }, targets: [{ targetId: 'desktop', kind: 'browser' }] } },
      ] });
    const reviewerIds = reviewReviewerIdsForStartV1(reviewInput);
    const [reviewerId] = reviewTryItReviewerIdsForStartV1(reviewInput);
    expect(reviewerId).toBeDefined();
    const captureComparison = async () => { throw new Error('A repository review needs no comparison.'); };
    const { reviewRound } = await prepareReviewRoundV1({
      reviewInput, reviewStart: { reviewId, subjectKind: 'repository', sourceKind: 'workflow', workflowRunId, reviewerIds },
    }, { reviewRecords, captureComparison, startedAt: 1 });
    const report = buildReviewTryItReportFixture();
    await reviewRecords.settle({ ...reviewRound, outcome: 'completed', finishedAt: 2, runs: [],
      reviewerOutcomes: [{ key: reviewerIds[0]!, outcome: 'completed' }, { key: reviewerId!, outcome: 'completed', tryIt: report }] });

    const retry = await prepareReviewRoundV1({
      reviewInput, reviewRound, previousRoundContext: { tryItScope: 'failed_only', runId: workflowRunId },
    }, { reviewRecords, captureComparison, startedAt: 3, workflowRunId: 'retry-review-workflow' });
    const fresh = buildReviewTryItReportFixture({ story: 'passed', recordingId: 'retry' });
    await reviewRecords.settle({ ...retry.reviewRound, outcome: 'completed', finishedAt: 4, runs: [],
      reviewerOutcomes: [{ key: reviewerId!, outcome: 'completed', tryIt: {
        ...fresh, steps: fresh.steps.filter(step => step.scenarioId === 'rename'),
      } }] });
    const rounds = (await reviewRecords.read(reviewId))?.rounds ?? [];
    expect(rounds).toHaveLength(2);
    const carried = rounds[1]!.reviewerOutcomes?.[0]?.tryIt?.steps.find(step => step.stepId === 'save-1');
    expect(carried?.carriedFrom).toMatchObject({ roundOrdinal: reviewRound.roundOrdinal, stepId: 'save-1' });

    const by = { kind: 'workflow' as const, runId: 'checker' };
    const actorKey = formatReviewCommentActorDispositionKey(by);
    const finding = (stepId: string, scenarioId: string, roundOrdinal: number) => {
      const evidence = { kind: 'tryIt', reviewId, roundOrdinal, reviewerId: reviewerId!,
        scenarioId, stepId, targetId: 'desktop', occurrence: 1, attempt: 1 } satisfies ReviewTryItStepRefV1 & { kind: 'tryIt' };
      return { ...buildReviewCommentFixture({ id: stepId, reviewId, dispositions: { [actorKey]: 'suggest_fix' } }),
        dispositionNotes: { [actorKey]: { at: 5, by, reason: 'Checked the filter.' } },
        extensions: { [REVIEW_FINDING_CHECKS_EXTENSION_V1]: {
          [actorKey]: { at: 5, bodyVersion: 1, roundOrdinal, check: { kind: 'tried', evidence } },
        } },
      };
    };
    const first = projectRound(rounds[0]!, undefined, undefined, undefined,
      { comments: [finding('save-1', 'save', reviewRound.roundOrdinal)], complete: true });
    expect(first.findingChecks?.byFindingId.get('save-1')).toMatchObject({ kind: 'tried', evidence: { kind: 'tryIt' } });

    const checks = projectRound(rounds[1]!, undefined, undefined, undefined, { comments: [
      finding('save-1', 'save', retry.reviewRound.roundOrdinal), finding('rename-4', 'rename', retry.reviewRound.roundOrdinal),
    ], complete: true }).findingChecks;
    expect(checks?.byFindingId.get('rename-4')).toMatchObject({ kind: 'tried', evidence: { kind: 'tryIt' } });
    expect(checks?.byFindingId.get('save-1')).toEqual({ kind: 'read', by, at: 5 });
    expect(checks?.counts).toEqual({ tried: 1, reported: 0, read: 1 });
  });

  it('counts only the opened round’s declared checks and withholds totals for incomplete findings', () => {
    const by = { kind: 'workflow' as const, runId: 'improve', executionRunId: 'checker-round-2' };
    const actorKey = formatReviewCommentActorDispositionKey(by);
    const at = 5;
    const picture = { mediaId: 'picture', mediaKind: 'image', width: 80, height: 50, sizeBytes: 120,
      file: { sessionId: 'session-1', storage: 'session', path: 'media/check.png', sha256: 'a'.repeat(64), mimeType: 'image/png' } } as const;
    const test = { kind: 'test', testResultRef: 'check-1', status: 'failed', summary: 'Renamed the filter',
      expected: 'Six matches', observed: 'All transactions', picture } as const;
    const answer = (id: string, entry?: Pick<ReviewFindingCheckV1, 'roundOrdinal' | 'check'>) => ({
      ...buildReviewCommentFixture({ id, reviewId: 'review-1', roundOrdinal: 1, dispositions: { [actorKey]: 'suggest_fix' } }),
      dispositionNotes: { [actorKey]: { by, at, reason: 'The result changed after renaming.' } },
      ...(entry ? { extensions: { [REVIEW_FINDING_CHECKS_EXTENSION_V1]: { [actorKey]: { at, bodyVersion: 1, ...entry } } } } : {}),
    });
    const reviewerId = reviewReviewerIdForSelectionV1(0, 1);
    const authorReviewerId = reviewReviewerIdForSelectionV1(0, 0);
    const round = { ordinal: 2, state: 'completed' as const, startedAt: 1, finishedAt: 2,
      reviewerIds: [authorReviewerId, reviewerId], runs: [],
      reviewerDisplayNames: { [authorReviewerId]: 'Claude', [reviewerId]: 'Codex' },
      reviewerOutcomes: [{ reviewerId, runId: by.executionRunId, outcome: 'completed' as const }] };
    const reviewer = { kind: 'workflow' as const, runId: 'improve' };
    const authorRunId = 'reviewer-round-2';
    const reported = {
      ...buildReviewCommentFixture({ id: 'reported', reviewId: 'review-1', runId: authorRunId, author: reviewer,
        appearances: [
          { roundOrdinal: 2, runId: by.executionRunId, reviewerId },
          { roundOrdinal: 1, runId: authorRunId, reviewerId },
          { roundOrdinal: 2, runId: authorRunId, reviewerId: authorReviewerId },
        ] }),
      extensions: { [REVIEW_FINDING_REVIEWER_CHECK_EXTENSION_V1]: { bodyVersion: 1, roundOrdinal: 2, evidence: test } },
    };
    const comments = [
      answer('tried', { roundOrdinal: 2, check: { kind: 'tried', evidence: test } }),
      answer('read', { roundOrdinal: 2, check: { kind: 'read' } }),
      reported,
      answer('previous-round', { roundOrdinal: 1, check: { kind: 'read' } }),
      answer('unknown'),
    ];
    const project = (complete: boolean) => projectRound(round, undefined, undefined, undefined, { comments, complete }).findingChecks;

    expect(project(true)?.counts).toEqual({ tried: 0, reported: 2, read: 1 });
    expect([...project(true)?.byFindingId ?? []]).toMatchObject([
      ['tried', { kind: 'tried', by, evidence: { picture, expected: 'Six matches', observed: 'All transactions' } }],
      ['read', { kind: 'read', by }],
      ['reported', { kind: 'tried', by: { kind: 'reviewer', reviewerId: authorReviewerId, displayName: 'Claude' },
        evidence: { testResultRef: 'check-1' } }],
      ['previous-round', { kind: 'unknown' }],
      ['unknown', { kind: 'unknown' }],
    ]);
    expect(project(false)?.counts).toBeUndefined();
    expect(project(false)?.byFindingId.get('tried')?.kind).toBe('tried');

    const withoutOrigin = projectRound(round, undefined, undefined, undefined, {
      comments: [{ ...reported, appearances: reported.appearances?.slice(0, 2) }], complete: true,
    });
    expect(withoutOrigin.findingChecks?.byFindingId.get('reported')).toMatchObject({ kind: 'tried', by: reviewer });
  });

  it('keeps an unbound checker answer out of another round sharing its comparison', () => {
    const reviewerId = reviewReviewerIdForSelectionV1(0, 1);
    const round = { ordinal: 2, comparisonId: 'a'.repeat(64), state: 'completed' as const, startedAt: 1, finishedAt: 2,
      reviewerIds: [reviewerId], runs: [],
      reviewerOutcomes: [{ reviewerId, runId: 'checker-round-2', outcome: 'completed' as const }] };
    const answer = (id: string, executionRunId: string, comparisonId = round.comparisonId) => {
      const by = { kind: 'workflow' as const, runId: 'one-improve-workflow', executionRunId };
      const actorKey = formatReviewCommentActorDispositionKey(by);
      const at = 5;
      return {
        ...buildReviewCommentFixture({ id, reviewId: 'review-1', dispositions: { [actorKey]: 'suggest_fix' } }),
        dispositionNotes: { [actorKey]: { by, at, reason: 'Found the error in the renamed filter.' } },
        extensions: { [REVIEW_FINDING_CHECKS_EXTENSION_V1]: { [actorKey]: {
          at, bodyVersion: 1, check: { kind: 'read' }, comparison: { id: comparisonId },
        } } },
      };
    };
    const checks = projectRound(round, undefined, undefined, undefined, {
      comments: [answer('earlier-round', 'checker-round-1'), answer('this-round', 'checker-round-2'),
        answer('other-comparison', 'checker-round-2', 'b'.repeat(64))],
      complete: true,
    }).findingChecks;

    expect(checks?.counts).toEqual({ tried: 0, reported: 0, read: 1 });
    expect(checks?.byFindingId.get('earlier-round')?.kind).toBe('unknown');
    expect(checks?.byFindingId.get('this-round')?.kind).toBe('read');
    expect(checks?.byFindingId.get('other-comparison')?.kind).toBe('unknown');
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
    expect(round.groups[0]?.title).toBe('reviewWalkthrough.detail.stepReviews(step=1)');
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
      'reviewWalkthrough.detail.stepReviews(step=1)', 'reviewWalkthrough.detail.testers.step(step=2,count=1)']);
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
