import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, expect, it, vi } from 'vitest';
import { REVIEW_FINDING_REVIEWER_CHECK_EXTENSION_V1, type ReviewCommentV1 } from '@happier-dev/protocol/reviews/comments/v1';
import { reviewFindingFoundAgainEvidenceV1, reviewFindingFoundAgainReasonV1 } from '@happier-dev/protocol/reviews/comments/findingIdentity';
import type { ReviewHumanStateV1 } from '@happier-dev/protocol/reviews/reviewHumanV1';
import { standardCleanup } from '@/dev/testkit';
import { chooseReviewRound } from '@/dev/testkit/harness/chooseReviewRound';
import { buildReviewCommentFixture, storePlainReviewCommentFixture } from '@/dev/testkit/fixtures/reviewComments';
import { buildReviewTryItReportFixture, buildReviewTryItRetriedFixture } from '@/dev/testkit/fixtures/reviewTryIt';
import { createPlainArtifactHttpFixture } from '@/dev/testkit/harness/artifactStoreBoundary';
import type { DecryptedArtifact } from '@/sync/domains/artifacts/artifactTypes';
import { createSessionFilesViewFixture, installSessionFilesViewBoundaries, prepareSessionFilesViewTestkit } from '@/components/sessions/files/views/sessionFilesViewTestkit';
import { t } from '@/text';

installSessionFilesViewBoundaries({ platformOS: 'web' });
await prepareSessionFilesViewTestkit();
const { ReviewDetailHost } = await import('./ReviewDetailHost');
const { ReviewDetailView } = await import('./ReviewDetailView');
let fixture: Awaited<ReturnType<typeof createSessionFilesViewFixture>> | undefined;
afterEach(async () => { standardCleanup(); await fixture?.dispose(); fixture = undefined; });

const WORKFLOW = 'review-workflow-run';
const SUMMARY = 'Two things need attention.';
const REVIEWER = 'step-1-reviewer-1';
const CHECKER = 'step-2-reviewer-1';

function finding(reviewId: string, id: string, identity: string, options: Readonly<{ round?: number; severity?: 'blocker' | 'high'; decision?: 'accept' | 'reject';
  checked?: 'suggest_fix' | 'suggest_ignore'; checkedBy?: string; laterCheck?: 'suggest_fix' | 'suggest_ignore'; foundBy?: readonly string[]; alsoIn?: number }>): ReviewCommentV1 {
  // Improve repeats its double-check inside one Workflow run; each round's check is a run of its own.
  const answers = [...(options.checked ? [{ runId: options.checkedBy ?? WORKFLOW, checker: options.checkedBy ? 'fix-checker' : 'checker', says: options.checked }] : []),
    ...(options.laterCheck ? [{ runId: WORKFLOW, checker: 'later-checker', says: options.laterCheck }] : [])]
    .map(answer => ({ ...answer, actor: `workflow:${answer.runId}:executionRun:${answer.checker}` }));
  return {
    ...buildReviewCommentFixture({ id, threadId: id, reviewId, accountId: 'alice', state: 'open', roundOrdinal: options.round ?? 1, findingIdentity: identity.repeat(64),
      ...(options.foundBy ? { appearances: [options.round ?? 1, ...(options.alsoIn ? [options.alsoIn] : [])].flatMap(roundOrdinal =>
        options.foundBy!.map(reviewerId => ({ roundOrdinal, reviewerId, runId: `run-${reviewerId}` }))) } : {}),
      ...(options.decision ? { reviewTriageStatus: options.decision } : {}),
      ...(answers.length ? { dispositions: Object.fromEntries(answers.map(({ actor, says }) => [actor, says])) } : {}),
      finding: { id, title: `Finding ${id}`, summary: 'What is wrong', severity: options.severity ?? 'high', category: 'correctness' } }),
    ...(answers.length ? { dispositionNotes: Object.fromEntries(answers.map(({ actor, runId, checker }) => [actor,
      { by: { kind: 'workflow' as const, runId, executionRunId: checker }, at: 3, reason: 'Read the code.' }])) } : {}),
  };
}

const checkedBy = (runId: string) => [[REVIEWER, `run-${REVIEWER}`], [CHECKER, runId]].map(([reviewerId, reviewerRunId]) =>
  ({ reviewerId, outcome: 'completed', runId: reviewerRunId, startedAt: 1, finishedAt: 2 }));

async function open(input: Readonly<{ reviewId: string; comments: readonly ReviewCommentV1[]; needsDecision: number; requested?: boolean;
  /** Requests by round: the open Review's own read holds the current round's alone. */
  requests?: Readonly<Record<number, ReviewHumanStateV1['requests']>>; waiting?: true;
  round?: Readonly<Record<string, unknown>>; rounds?: readonly Readonly<Record<string, unknown>>[]; cursor?: string; blockingCount?: number }>) {
  const { reviewId } = input;
  const asked = input.requested === true;
  const lastRound = input.rounds?.length ?? 1;
  const current: ReviewHumanStateV1 = { reviewId, roundOrdinal: lastRound, requests: input.requests?.[lastRound] ?? [], verdicts: [],
    needsYou: { reviewId, roundOrdinal: lastRound, reason: 'review_needs_you', needsYou: asked || input.needsDecision > 0, requestedVerdict: asked,
      pendingDecisions: input.needsDecision > 0, canSubmitVerdict: asked,
      ...(input.waiting ? { waitingForRequiredPerson: true as const } : {}) } };
  fixture = await createSessionFilesViewFixture({ serverUrl: `https://${reviewId}.test`, request: async (url, init) => {
    const path = new URL(String(url)).pathname;
    if (path === '/v1/session-access/principals/resolve') return Response.json({ v: 1, principals: [{ kind: 'account', accountId: 'sam', name: 'Sam Okafor', firstName: null, lastName: null, username: null, avatarUrl: null }] });
    const ordinal = path === '/v1/reviews/get' ? (JSON.parse(String(init?.body ?? '{}')) as { roundOrdinal?: number }).roundOrdinal : undefined;
    const human = ordinal === undefined ? current : { ...current, roundOrdinal: ordinal, requests: input.requests?.[ordinal] ?? [],
      needsYou: { reviewId, roundOrdinal: ordinal, reason: 'review_needs_you', needsYou: false, requestedVerdict: false, pendingDecisions: false, canSubmitVerdict: false } };
    if (path === '/v1/reviews/get') return Response.json({ review: { reviewId, projectSourceId: null, workflowId: null, subjectKind: 'pull_request', sourceKind: 'direct',
      state: 'completed', currentRoundOrdinal: lastRound, startedAt: 1, finishedAt: 2, createdAt: 1, updatedAt: 2,
      counts: { total: input.comments.length, needsDecision: input.needsDecision, ...(input.blockingCount === undefined ? {} : { blockingCount: input.blockingCount }) } }, human });
    if (path === '/v1/reviews/comments') return Response.json({ items: input.comments.map(storePlainReviewCommentFixture), cursor: input.cursor ?? null });
    return Response.json({}, { status: 404 });
  } });
  const artifact: DecryptedArtifact = { id: reviewId, sourceServerId: fixture.scope.serverId, title: 'Postcodes keep their zero', isDecrypted: true,
    header: { kind: 'review.v1', v: 1, reviewId, title: 'Postcodes keep their zero' },
    body: JSON.stringify({ v: 1, rounds: (input.rounds ?? [input.round]).map((round, index) => ({ ordinal: index + 1, state: 'completed', startedAt: 1, finishedAt: 2, reviewerIds: [REVIEWER, CHECKER],
      reviewerOutcomes: checkedBy('checker'),
      runs: [{ kind: 'workflow', runId: WORKFLOW }], summary: SUMMARY, reviewedHead: 'a41c9e2'.padEnd(40, '0'), ...round })) }),
    ownerAccountId: 'alice', access: 'owner', storageMode: 'plain', headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 };
  fixture.artifacts.replaceStoredRow(createPlainArtifactHttpFixture(artifact, 'alice'));
  const screen = await fixture.render(<ReviewDetailHost artifact={artifact} bodyState="ready" onRetry={() => {}} />);
  const view = () => screen.findByType(ReviewDetailView).props;
  await vi.waitFor(() => expect(view().detailPending).toBe(false));
  return { screen, view };
}

it('says the undecided blockers first and lets Submit review lead while the verdict is asked for (lab 10-4)', async () => {
  const reviewId = 'head-blockers';
  const { screen, view } = await open({ reviewId, needsDecision: 3, requested: true, comments: [
    finding(reviewId, 'one', '1', { severity: 'blocker', checked: 'suggest_fix' }),
    finding(reviewId, 'two', '2', { severity: 'blocker', checked: 'suggest_fix' }),
    finding(reviewId, 'three', '3', { checked: 'suggest_ignore' }),
  ] });
  try {
    await vi.waitFor(() => expect(view().glance).toMatchObject({ sentence: '2 blockers found', tone: 'attention',
      facts: ['Verified 2 of 3 by the double-check'] }));
    // The round's own summary waits with the reviewers' overviews, where no reviewer wrote the same.
    expect(screen.getTextContent()).not.toContain(SUMMARY);
    await screen.pressByTestIdAsync('review-detail:overview:round.header');
    expect(screen.getTextContent()).toContain(SUMMARY);
    expect(view().primaryAction?.title).toBe(t('reviewWalkthrough.detail.submitReview'));
    expect(view().meta.map((fact: { text: string }) => fact.text.replaceAll('\u00a0', ' '))).toEqual(['Pull request', 'a41c9e2', 'Round 1', '2 steps']);
  } finally { await screen.unmount(); }
});

it('shows the opened round’s size and the file count alone for older coverage', async () => {
  const { screen, view } = await open({ reviewId: 'head-round-size', needsDecision: 0, comments: [], rounds: [
    { subjectCoverage: { filesRead: 2, totalFiles: 2, scope: 'whole', independent: true } },
    { subjectCoverage: { totalFiles: 3, lineChanges: { additions: 14, deletions: 6 } } },
  ] });
  try {
    await vi.waitFor(() => expect(screen.getTextContent()).toContain('3 files, +14 −6'));
    await act(async () => view().onSelectRound(1));
    expect(screen.getTextContent()).toContain('2 files');
    expect(screen.getTextContent()).not.toContain('+14');
  } finally { await screen.unmount(); }
});

it('keeps a zero-step chosen feature in the QA count and headline', async () => {
  const { screen, view } = await open({ reviewId: 'head-missed-feature', needsDecision: 0, comments: [],
    round: { reviewerOutcomes: [{ reviewerId: REVIEWER, outcome: 'completed', tryIt: {
      v: 1, targets: [{ targetId: 'desktop', kind: 'browser' }], recordings: [], steps: [], notCovered: [],
      scenarios: [{ scenarioId: 'receipt.md', title: 'Receipt', reason: 'Shows price' }],
    } }] } });
  try {
    await vi.waitFor(() => expect(view().glance?.sentence).toBe(t('reviewWalkthrough.detail.glanceChecksBlocked', { count: 1 })));
    expect(view().tabs.find((tab: { id: string }) => tab.id === 'qa')?.count).toBe(1);
    await screen.pressByTestIdAsync('review-detail:tab:qa');
    await vi.waitFor(() => expect(screen.findHostByTestId('review-detail:panel:qa')).not.toBeNull());
  } finally { await screen.unmount(); }
});

it('counts one blocked expectation across targets alongside a missed feature', async () => {
  const targets = [{ targetId: 'desktop', kind: 'browser' }, { targetId: 'phone', kind: 'browser' }];
  const { screen, view } = await open({ reviewId: 'head-missed-and-blocked', needsDecision: 0, comments: [],
    round: { reviewerOutcomes: [{ reviewerId: REVIEWER, outcome: 'completed', tryIt: {
      v: 1, targets, recordings: [], notCovered: [],
      scenarios: [{ scenarioId: 'receipt.md', title: 'Receipt', reason: 'Shows price' }, { scenarioId: 'login', title: 'Login' }],
      steps: targets.map(({ targetId }) => ({
        scenarioId: 'login', targetId, stepId: 'sign-in', occurrence: 1, attempt: 1, title: 'Sign in',
        verdict: 'could_not_do', verification: 'self_reported', actions: [], moments: [],
      })),
    } }] } });
  try {
    await vi.waitFor(() => expect(view().glance?.sentence).toBe(t('reviewWalkthrough.detail.glanceChecksBlocked', { count: 2 })));
    expect(view().tabs.find((tab: { id: string }) => tab.id === 'qa')?.count).toBe(2);
  } finally { await screen.unmount(); }
});

const askedSam = (roundOrdinal: number): ReviewHumanStateV1['requests'] => [{ id: `sam-${roundOrdinal}`, roundOrdinal,
  principal: { kind: 'account', accountId: 'sam' }, required: true, needsAccess: false, awaitingRequiredResponse: true }];

it('names who still has to answer beside a round that found nothing, and in the sentence when only people review it', async () => {
  const waitingForSam = t('reviewWalkthrough.detail.waitingForPerson', { name: 'Sam Okafor' });
  const checked = await open({ reviewId: 'head-waiting', needsDecision: 0, comments: [], waiting: true, requests: { 1: askedSam(1) } });
  try {
    await vi.waitFor(() => expect(checked.screen.getTextContent()).toContain(waitingForSam));
    expect(checked.view().glance?.sentence).toBe('Nothing to fix');
  } finally { await checked.screen.unmount(); }
  await fixture?.dispose();
  // Nobody has looked yet, so the page never says there is nothing to fix.
  const people = await open({ reviewId: 'head-only-people', needsDecision: 0, comments: [], waiting: true, requests: { 1: askedSam(1) },
    round: { reviewerIds: [], reviewerOutcomes: [] } });
  try {
    await vi.waitFor(() => expect(people.view().glance).toMatchObject({ sentence: waitingForSam, tone: 'quiet' }));
  } finally { await people.screen.unmount(); }
});

it('reads whom an earlier round asked when it is opened, and only says that they didn’t answer', async () => {
  const { screen, view } = await open({ reviewId: 'head-earlier-people', needsDecision: 0, comments: [], rounds: [{}, {}], requests: { 1: askedSam(1) } });
  try {
    expect(screen.getTextContent()).toContain(t('reviewWalkthrough.detail.peopleNone'));
    await act(async () => view().onSelectRound(1));
    await vi.waitFor(() => expect(screen.getTextContent()).toContain('Sam Okafor'));
    expect(screen.getTextContent()).toContain(t('reviewWalkthrough.detail.didNotAnswer'));
    expect(screen.getTextContent()).not.toContain(t('reviewWalkthrough.detail.peopleNone'));
    expect(screen.getTextContent()).not.toContain('Waiting for');
  } finally { await screen.unmount(); }
});

it('says how each finding is known, and never a reviewer’s own report as really tried', async () => {
  const reviewId = 'head-tried';
  const step = { kind: 'tryIt' as const, reviewId, roundOrdinal: 1, reviewerId: REVIEWER, scenarioId: 'rename', stepId: 'rename-4', targetId: 'desktop', occurrence: 1, attempt: 1 };
  const found = (id: string, identity: string) => ({ ...finding(reviewId, id, identity, { foundBy: [REVIEWER] }), runId: `run-${REVIEWER}`, author: { kind: 'workflow' as const, runId: WORKFLOW } });
  const test = { kind: 'test' as const, testResultRef: 'check-1', status: 'failed' as const, summary: 'Renamed the filter', expected: 'Six matches', observed: 'All transactions' };
  const { screen, view } = await open({ reviewId, needsDecision: 3, comments: [
    { ...found('one', '1'), evidence: [step] },
    { ...found('two', '2'), extensions: { [REVIEW_FINDING_REVIEWER_CHECK_EXTENSION_V1]: { bodyVersion: 1, roundOrdinal: 1, evidence: test } } },
    found('three', '3'),
  ], round: { reviewerDisplayNames: { [REVIEWER]: 'Codex', [CHECKER]: 'Claude' }, reviewerOutcomes: [
    { reviewerId: REVIEWER, outcome: 'completed', runId: `run-${REVIEWER}`, startedAt: 1, finishedAt: 2, tryIt: buildReviewTryItReportFixture({ checked: ['rename-4'] }) },
    { reviewerId: CHECKER, outcome: 'completed', runId: 'checker', startedAt: 1, finishedAt: 2 }] } });
  try {
    await vi.waitFor(() => expect(view().glance?.facts).toContain('1 really tried, Codex says it tried 1 more, 1 only read'));
    const text = screen.getTextContent();
    for (const words of ['Really tried', 'Codex says it tried this', 'Only read']) expect(text.split(words), words).toHaveLength(2);
    await screen.pressByTestIdAsync('review-finding-toggle:two');
    await vi.waitFor(() => expect(screen.getTextContent()).toContain('Codex says it ran a test'));
    for (const words of ['Renamed the filter', 'Six matches', 'All transactions']) expect(screen.getTextContent()).toContain(words);
  } finally { await screen.unmount(); }
});

it('displays the test reported by the selected round’s reviewer when the same finding comes back', async () => {
  const reviewId = 'head-test-again';
  const original = { kind: 'test' as const, testResultRef: 'initial', status: 'failed' as const,
    summary: 'Loaded a fresh checkout', expected: 'Leading zero kept', observed: 'Leading zero lost' };
  const again = { ...original, testResultRef: 'later', status: 'mixed' as const,
    summary: 'Reopened an existing draft', expected: 'Same zip code', observed: 'Zip code truncated on reopen' };
  const firstRun = `run-${REVIEWER}`;
  const laterRun = `run-${CHECKER}`;
  const parent: ReviewCommentV1 = { ...finding(reviewId, 'returning', 'a', { foundBy: [REVIEWER] }), runId: firstRun,
    author: { kind: 'workflow', runId: WORKFLOW }, appearances: [
      { roundOrdinal: 1, reviewerId: REVIEWER, runId: firstRun }, { roundOrdinal: 4, reviewerId: CHECKER, runId: laterRun },
    ],
    extensions: { [REVIEW_FINDING_REVIEWER_CHECK_EXTENSION_V1]: { bodyVersion: 1, roundOrdinal: 1, evidence: original } } };
  const reply = buildReviewCommentFixture({ id: 'later-test', reviewId, accountId: 'alice', threadId: parent.id, parentCommentId: parent.id,
    createdAt: 4, updatedAt: 4, body: reviewFindingFoundAgainReasonV1(4), author: { kind: 'executionRun', runId: laterRun, agentId: 'claude' },
    evidence: [reviewFindingFoundAgainEvidenceV1(4), again] });
  const firstRound = { reviewerDisplayNames: { [REVIEWER]: 'Codex' }, reviewerIds: [REVIEWER],
    reviewerOutcomes: [{ reviewerId: REVIEWER, outcome: 'completed', runId: firstRun, startedAt: 1, finishedAt: 2 }] };
  const laterRound = { reviewerDisplayNames: { [CHECKER]: 'Claude' }, reviewerIds: [CHECKER],
    reviewerOutcomes: [{ reviewerId: CHECKER, outcome: 'completed', runId: laterRun, startedAt: 3, finishedAt: 4 }] };
  const { screen, view } = await open({ reviewId, needsDecision: 1, comments: [parent, reply], rounds: [firstRound, {}, {}, laterRound] });
  try {
    await screen.pressByTestIdAsync('review-finding-toggle:returning');
    await vi.waitFor(() => expect(screen.getTextContent()).toContain('Claude says it ran a test'));
    for (const text of [again.summary, again.expected, again.observed]) expect(screen.getTextContent()).toContain(text);
    expect(screen.getTextContent()).not.toContain(original.observed);

    await act(async () => view().onSelectRound(1));
    if (!screen.getTextContent().includes(original.observed)) await screen.pressByTestIdAsync('review-finding-toggle:returning');
    await vi.waitFor(() => expect(screen.getTextContent()).toContain('Codex says it ran a test'));
    for (const text of [original.summary, original.expected, original.observed]) expect(screen.getTextContent()).toContain(text);
    expect(screen.getTextContent()).not.toContain(again.observed);
  } finally { await screen.unmount(); }
});

it('leaves out a double-check that never answered, and one that only checked a later fix', async () => {
  const reviewId = 'head-unchecked';
  const { screen, view } = await open({ reviewId, needsDecision: 2, comments: [
    finding(reviewId, 'one', '1', {}),
    finding(reviewId, 'two', '2', { checked: 'suggest_ignore', checkedBy: 'fix-run' }),
  ] });
  try {
    await vi.waitFor(() => expect(view().glance?.sentence).toBe('2 findings to decide'));
    expect(view().glance?.facts).toEqual([SUMMARY]);
    expect(view().primaryAction ?? null).toBeNull();
  } finally { await screen.unmount(); }
});

it('says every finding is decided while the verdict is still asked for, and the fixes button leads once it is given', async () => {
  const comments = (reviewId: string) => [
    finding(reviewId, 'one', '1', { severity: 'blocker', decision: 'accept', checked: 'suggest_fix' }),
    finding(reviewId, 'two', '2', { decision: 'accept', checked: 'suggest_fix' }),
    finding(reviewId, 'three', '3', { decision: 'reject', checked: 'suggest_fix' }),
  ];
  const asked = await open({ reviewId: 'head-asked', needsDecision: 0, requested: true, comments: comments('head-asked') });
  try {
    await vi.waitFor(() => expect(asked.view().glance).toMatchObject({ sentence: 'Every finding is decided', tone: 'attention' }));
    expect(asked.view().primaryAction?.title).toBe(t('reviewWalkthrough.detail.submitReview'));
  } finally { await asked.screen.unmount(); }
  await fixture?.dispose();
  const given = await open({ reviewId: 'head-given', needsDecision: 0, comments: comments('head-given') });
  try {
    await vi.waitFor(() => expect(given.view().primaryAction?.title).toBe('Fix 2 findings'));
    expect(given.view().glance?.sentence).toBe('Every finding is decided');
  } finally { await given.screen.unmount(); }
});

it('counts the findings of the opened round alone, and says no number while they are not all read', async () => {
  const comments = (reviewId: string) => [finding(reviewId, 'one', '1', {}), finding(reviewId, 'two', '2', { round: 2, severity: 'blocker' })];
  const read = await open({ reviewId: 'head-rounds', needsDecision: 2, requested: true, rounds: [{}, {}], comments: comments('head-rounds') });
  try {
    await vi.waitFor(() => expect(read.view().glance?.sentence).toBe('1 blocker found'));
    await act(async () => read.view().onSelectRound(1));
    await vi.waitFor(() => expect(read.view().glance?.sentence).toBe('1 finding to decide'));
  } finally { await read.screen.unmount(); }
  await fixture?.dispose();
  const more = await open({ reviewId: 'head-more', needsDecision: 5, requested: true, rounds: [{}, {}], comments: comments('head-more'), cursor: 'more' });
  try {
    await vi.waitFor(() => expect(more.screen.findHostByTestId('review-findings-load-more-comments')).not.toBeNull());
    expect(more.view().glance?.sentence).toBe('This Review has findings to decide');
  } finally { await more.screen.unmount(); }
  await fixture?.dispose();
  // A Review's only round has the Review's own counts.
  const only = await open({ reviewId: 'head-only', needsDecision: 5, blockingCount: 4, comments: comments('head-only').slice(0, 1), cursor: 'more' });
  try {
    await vi.waitFor(() => expect(only.view().glance?.sentence).toBe('4 blockers found'));
  } finally { await only.screen.unmount(); }
});

it("says each round's own double-check when one Workflow run checked a finding again in the next round", async () => {
  const reviewId = 'head-checked-twice';
  const { screen, view } = await open({ reviewId, needsDecision: 1, rounds: [{}, { reviewerOutcomes: checkedBy('later-checker') }], comments: [
    finding(reviewId, 'one', '1', { foundBy: [REVIEWER], alsoIn: 2, checked: 'suggest_fix', laterCheck: 'suggest_ignore' }),
  ] });
  try {
    await vi.waitFor(() => expect(view().glance?.facts).toEqual(['Verified 0 of 1 by the double-check']));
    await act(async () => view().onSelectRound(1));
    await vi.waitFor(() => expect(view().glance?.facts).toEqual(['Verified 1 of 1 by the double-check']));
  } finally { await screen.unmount(); }
});

it("never says the whole Review's findings are decided for an older round that isn't read", async () => {
  const reviewId = 'head-unread-round';
  const { screen, view } = await open({ reviewId, needsDecision: 0, rounds: [{}, {}], cursor: 'more', comments: [
    finding(reviewId, 'two', '2', { round: 2, decision: 'reject' }),
  ] });
  try {
    await act(async () => view().onSelectRound(1));
    await vi.waitFor(() => expect(screen.findHostByTestId('review-findings-load-more-comments')).not.toBeNull());
    expect(view().glance).toMatchObject({ sentence: t('reviewWalkthrough.collection.stateCompleted'), tone: 'quiet' });
  } finally { await screen.unmount(); }
});

it('counts how the App check ended on the facts line, without outcomes no expectation had', async () => {
  const report = buildReviewTryItReportFixture({});
  const { screen, view } = await open({ reviewId: 'head-app-check', needsDecision: 0, comments: [], round: { reviewerIds: [REVIEWER],
    tryItReviewerIds: [REVIEWER], reviewerOutcomes: [{ reviewerId: REVIEWER, outcome: 'completed', startedAt: 1, finishedAt: 2, tryIt: report }] } });
  try {
    await vi.waitFor(() => expect(view().glance?.facts).toHaveLength(1));
    expect(view().glance?.facts[0]).toMatch(/^App check: \d+ failed, \d+ passed$/);
    expect(view().glance?.facts[0]).not.toContain(' 0 ');
  } finally { await screen.unmount(); }
});

it('speaks about the opened round, counts what it tried apart from what it kept, and leads to the other rounds', async () => {
  const reviewId = 'head-round-choice';
  const plain = (value: string) => value.replaceAll('\u00a0', ' ');
  const tried = (tryIt: unknown, reviewedHead: string) => ({ reviewerIds: [REVIEWER], tryItReviewerIds: [REVIEWER], reviewedHead: reviewedHead.padEnd(40, '0'),
    reviewerOutcomes: [{ reviewerId: REVIEWER, outcome: 'completed', startedAt: 1, finishedAt: 2, tryIt }] });
  const { screen, view } = await open({ reviewId, needsDecision: 1, rounds: [
    tried(buildReviewTryItReportFixture({}), '9c1e4b2'), tried(buildReviewTryItRetriedFixture({ reviewId, reviewerId: REVIEWER }), 'a5c09e2'),
  ], comments: [finding(reviewId, 'one', '1', {})] });
  const facts = () => view().meta.map((fact: { text: string }) => plain(fact.text));
  const checked = (needle: string) => view().glance?.facts.map(plain).filter((fact: string) => fact.startsWith(needle));
  try {
    await vi.waitFor(() => expect(checked('App check')).toEqual(['App check: 1 passed this round, 3 passed in round 1']));
    expect(facts()).toEqual(['Pull request', 'a5c09e2', 'Round 2']);
    await vi.waitFor(() => expect(view().roundChoices.map((choice: { line: string }) => plain(choice.line))).toEqual([
      '9c1e4b2 · App check: 1 failed, 3 passed · 1 finding', 'a5c09e2 · App check: 1 passed this round, 3 passed in round 1']));
    expect(screen.findHostByTestId('review-detail:round:1')).toBeNull();
    await chooseReviewRound(screen, 1);
    await vi.waitFor(() => expect(checked('App check')).toEqual(['App check: 1 failed, 3 passed']));
    expect(facts()).toEqual(['Pull request', '9c1e4b2', 'Round 1']);
    expect(screen.findHostByTestId('review-detail:rounds')).not.toBeNull();
  } finally { await screen.unmount(); }
});

it('names a single round as a plain fact, with nothing to choose', async () => {
  const { screen, view } = await open({ reviewId: 'head-one-round', needsDecision: 0, comments: [] });
  try {
    expect(view().meta.map((fact: { key: string }) => fact.key)).toContain('round');
    expect(screen.findHostByTestId('review-detail:rounds')).toBeNull();
  } finally { await screen.unmount(); }
});

it('opens the Walkthrough from its own tab, and has none where the round kept no comparison', async () => {
  const comparisonCapture = { target: { kind: 'machine', machineId: 'review-machine' }, input: { cwd: '/repo', comparisonId: 'c'.repeat(64),
    source: { kind: 'workingTree', area: 'pending' } } };
  const kept = await open({ reviewId: 'head-walkthrough', needsDecision: 0, comments: [], round: { comparisonCapture } });
  const { ReviewChangesHost } = await import('../ReviewChangesHost');
  try {
    expect(kept.view().tabs.map((tab: { id: string }) => tab.id)).toEqual(['findings', 'changes', 'walkthrough', 'runs', 'activity']);
    await kept.screen.pressByTestIdAsync('review-detail:tab:walkthrough');
    await vi.waitFor(() => expect(kept.screen.findByType(ReviewChangesHost).props).toMatchObject({ active: true, view: 'walkthrough' }));
    await kept.screen.pressByTestIdAsync('review-detail:tab:changes');
    await vi.waitFor(() => expect(kept.screen.findByType(ReviewChangesHost).props.view).toBe('files'));
    expect(kept.view().activeTab).toBe('changes');
    // The page's tabs are the one way between the two views.
    expect(kept.screen.findHostByTestId('scm-comparison-view:walkthrough')).toBeNull();
  } finally { await kept.screen.unmount(); }
  await fixture?.dispose();
  const none = await open({ reviewId: 'head-no-walkthrough', needsDecision: 0, comments: [] });
  try {
    expect(none.view().tabs.map((tab: { id: string }) => tab.id)).toEqual(['findings', 'changes', 'runs', 'activity']);
  } finally { await none.screen.unmount(); }
});

const SECOND = 'step-1-reviewer-2';
/** Three reviewers in two steps; the checker's own run answers the findings. */
const COUNTED_ROUND = { reviewerIds: [REVIEWER, SECOND, CHECKER], reviewerOutcomes: [REVIEWER, SECOND, CHECKER].map(reviewerId => ({ reviewerId,
  displayName: 'Codex', outcome: 'completed', runId: reviewerId === CHECKER ? 'checker' : `run-${reviewerId}`, startedAt: 1, finishedAt: 2 })) };
type Groups = readonly Readonly<{ detail?: string | null; participants: readonly Readonly<{ state?: string | null }>[] }>[];
const stepsOf = (groups: Groups) => groups.slice(0, 2).map(group => [group.detail ?? null, ...group.participants.map(item => item.state?.replaceAll('\u00a0', ' '))]);

it("counts each reviewer's own findings, and what the checker found true, from the loaded findings", async () => {
  const reviewId = 'head-counts';
  const { screen, view } = await open({ reviewId, needsDecision: 3, round: COUNTED_ROUND, comments: [
    finding(reviewId, 'one', '1', { foundBy: [REVIEWER], checked: 'suggest_fix' }),
    finding(reviewId, 'two', '2', { foundBy: [REVIEWER], checked: 'suggest_ignore' }),
    finding(reviewId, 'three', '3', { foundBy: [SECOND], checked: 'suggest_fix' }),
  ] });
  try {
    await vi.waitFor(() => expect(stepsOf(view().rounds[0].groups)).toEqual([['3 findings', '2 findings', '1 finding'], [null, 'Verified 2 of 3']]));
  } finally { await screen.unmount(); }
});

it('counts a finding two reviewers reported once for their step, and says no number while a finding names no reviewer', async () => {
  const both = await open({ reviewId: 'head-both', needsDecision: 1, round: COUNTED_ROUND, comments: [
    finding('head-both', 'one', '1', { foundBy: [REVIEWER, SECOND], checked: 'suggest_fix' }),
  ] });
  try {
    await vi.waitFor(() => expect(stepsOf(both.view().rounds[0].groups)).toEqual([['1 finding', '1 finding', '1 finding'], [null, 'Verified 1']]));
  } finally { await both.screen.unmount(); }
  await fixture?.dispose();
  const partial = await open({ reviewId: 'head-partial', needsDecision: 2, round: COUNTED_ROUND, comments: [
    finding('head-partial', 'one', '1', { foundBy: [REVIEWER], checked: 'suggest_fix' }),
    finding('head-partial', 'two', '2', { checked: 'suggest_fix' }),
  ] });
  try {
    await vi.waitFor(() => expect(partial.view().glance?.facts).toEqual(['Verified 2 of 2 by the double-check']));
    expect(stepsOf(partial.view().rounds[0].groups).flat().filter(text => /\d/.test(text ?? ''))).toEqual([]);
  } finally { await partial.screen.unmount(); }
});

it.each(['partial', 'failed'] as const)('says no number for a reviewer that ended %s, nor for its step', async outcome => {
  const reviewId = `head-ended-${outcome}`;
  const reviewerOutcomes = COUNTED_ROUND.reviewerOutcomes.map(item => item.reviewerId === REVIEWER ? { ...item, outcome } : item);
  const { screen, view } = await open({ reviewId, needsDecision: 2, round: { ...COUNTED_ROUND, state: 'partial', reviewerOutcomes }, comments: [
    finding(reviewId, 'one', '1', { foundBy: [REVIEWER], checked: 'suggest_fix' }),
    finding(reviewId, 'two', '2', { foundBy: [SECOND], checked: 'suggest_fix' }),
  ] });
  try {
    await vi.waitFor(() => expect(stepsOf(view().rounds[0].groups)[1]).toEqual([null, 'Verified 2']));
    expect(stepsOf(view().rounds[0].groups)[0]).toEqual([null, expect.not.stringMatching(/\d/), '1 finding']);
  } finally { await screen.unmount(); }
});

it('names each step by what it did, and only counts the reviewers of a later step whose work is not known', async () => {
  const titles = (groups: readonly Readonly<{ title: string }>[]) => groups.slice(0, 2).map(group => group.title);
  const checked = await open({ reviewId: 'head-steps', needsDecision: 1, round: COUNTED_ROUND, comments: [
    finding('head-steps', 'one', '1', { foundBy: [REVIEWER], checked: 'suggest_fix' }),
  ] });
  try {
    await vi.waitFor(() => expect(titles(checked.view().rounds[0].groups)).toEqual(['Step 1 · Engines and bots review', 'Step 2 · Agents double-check findings']));
    expect(checked.view().tabs[0]).toEqual({ id: 'findings', count: 1 });
  } finally { await checked.screen.unmount(); }
  await fixture?.dispose();
  const unanswered = await open({ reviewId: 'head-steps-unknown', needsDecision: 0, round: COUNTED_ROUND, comments: [] });
  try {
    await vi.waitFor(() => expect(unanswered.view().glance?.sentence).toBe('Nothing to fix'));
    expect(titles(unanswered.view().rounds[0].groups)).toEqual(['Step 1 · Engines and bots review', 'Step 2 · 1 reviewer']);
    expect(unanswered.view().tabs[0].count ?? null).toBeNull();
  } finally { await unanswered.screen.unmount(); }
});
