import * as React from 'react';
import { afterEach, expect, it, onTestFinished, vi } from 'vitest';
import { standardCleanup } from '@/dev/testkit';
import { chooseReviewRound } from '@/dev/testkit/harness/chooseReviewRound';
import { t } from '@/text';
import type { DecryptedArtifact } from '@/sync/domains/artifacts/artifactTypes';
import { REVIEW_COMMENT_SUGGESTION_REASONS_EXTENSION_V1, type ReviewCommentV1 } from '@happier-dev/protocol/reviews/comments/v1';
import type { ActionActorV1 } from '@happier-dev/protocol/actions/actionActorV1';
import {
  createSessionFilesViewFixture,
  installSessionFilesViewBoundaries,
  prepareSessionFilesViewTestkit,
} from '@/components/sessions/files/views/sessionFilesViewTestkit';
import {
  buildReviewCommentFixture,
  storePlainReviewCommentFixture,
} from '@/dev/testkit/fixtures/reviewComments';
import { createPlainArtifactHttpFixture } from '@/dev/testkit/harness/artifactStoreBoundary';

// The Review page's quiet states (U8 R3 B3–B5): what it says with no score, no findings, and a finding it can't show.
installSessionFilesViewBoundaries({ platformOS: 'web' });
await prepareSessionFilesViewTestkit();
const { ReviewDetailHost } = await import('./ReviewDetailHost');
let fixture:
  | Awaited<ReturnType<typeof createSessionFilesViewFixture>>
  | undefined;
afterEach(async () => {
  standardCleanup();
  await fixture?.dispose();
  fixture = undefined;
});

async function renderReview(
  params: Readonly<{
    reviewId: string;
    state: 'completed' | 'partial' | 'failed' | 'cancelled';
    comments: readonly ReviewCommentV1[];
    requestedBy?: ActionActorV1;
    onPrincipalResolve?: (body: unknown) => void;
    /** Another person's Review, as the Home's read names them. */
    owner?: Readonly<{ accountId: string; name: string }>;
    metadataResponse?: () => Response;
    round?: Readonly<Record<string, unknown>>;
    earlierRound?: Readonly<Record<string, unknown>>;
    presentation?: 'embedded';
  }>,
) {
  fixture = await createSessionFilesViewFixture({
    serverUrl: `https://${params.reviewId}.test`,
    request: async (url, init) => {
      if (new URL(String(url)).pathname === '/v1/session-access/principals/resolve') {
        params.onPrincipalResolve?.(typeof init?.body === 'string' ? JSON.parse(init.body) : null);
        return Response.json({ v: 1, principals: [{ kind: 'account',
          accountId: 'd71dfd69-e2d9-4f92-8453-d4fd74f8f2b1', name: 'QA TH B',
          firstName: null, lastName: null, username: 'qa-th-b-1025', avatarUrl: null }] });
      }
      if (new URL(String(url)).pathname === '/v1/reviews/get' && params.metadataResponse)
        return params.metadataResponse();
      if (new URL(String(url)).pathname === '/v1/reviews/comments')
        return Response.json({
          items: params.comments.map(storePlainReviewCommentFixture),
          cursor: null,
        });
      return Response.json({}, { status: 404 });
    },
  });
  const artifact: DecryptedArtifact = {
    id: params.reviewId,
    sourceServerId: fixture.scope.serverId,
    title: 'Code review',
    isDecrypted: true,
    header: {
      kind: 'review.v1',
      v: 1,
      reviewId: params.reviewId,
      title: 'Code review',
      ...(params.requestedBy ? { requestedBy: params.requestedBy } : {}),
    },
    body: JSON.stringify({
      v: 1,
      rounds: [
        ...(params.earlierRound ? [params.earlierRound] : []),
        {
          ordinal: 1,
          state: params.state,
          startedAt: 1,
          finishedAt: 2,
          reviewerIds: ['step-1-reviewer-1'],
          runs: [],
          ...params.round,
        },
      ],
    }),
    ownerAccountId: params.owner?.accountId ?? 'alice',
    ...(params.owner ? { ownerDisplayName: params.owner.name } : {}),
    access: params.owner ? 'view' : 'owner',
    storageMode: 'plain',
    headerVersion: 1,
    bodyVersion: 1,
    seq: 1,
    createdAt: 1,
    updatedAt: 1,
  };
  fixture.artifacts.replaceStoredRow(
    createPlainArtifactHttpFixture(artifact, params.owner?.accountId ?? 'alice'),
  );
  return await fixture.render(
    <ReviewDetailHost
      artifact={artifact} presentation={params.presentation}
      bodyState="ready"
      onRetry={() => {}}
    />,
  );
}

it('names the admitted requester on a Review whose Machine belongs to another person', async () => {
  const principalReads: unknown[] = [];
  const screen = await renderReview({ reviewId: 'shared-machine-requester', state: 'completed', comments: [],
    onPrincipalResolve: body => { principalReads.push(body); },
    requestedBy: { actorKind: 'person', accountId: 'd71dfd69-e2d9-4f92-8453-d4fd74f8f2b1' } });
  try {
    await vi.waitFor(() => expect(screen.getTextContent()).toContain('Requested by QA TH B'));
    expect(screen.getTextContent()).not.toContain('Requested by alice');
    expect(principalReads).toEqual([{ v: 1, subjects: [{ kind: 'account', accountId: 'd71dfd69-e2d9-4f92-8453-d4fd74f8f2b1' }] }]);
  } finally { await screen.unmount(); }
});

it('names the owner who shared a Review after the common Team is gone', async () => {
  const screen = await renderReview({ reviewId: 'shared-after-team', state: 'completed', comments: [],
    owner: { accountId: 'maya', name: 'Maya Kiln' },
    requestedBy: { actorKind: 'person', accountId: 'maya' } });
  try {
    await vi.waitFor(() => expect(screen.getTextContent()).toContain('Requested by Maya Kiln'));
  } finally { await screen.unmount(); }
});

it('omits the requester byline on the viewer\'s own Review instead of "Requested by Your account"', async () => {
  const principalReads: unknown[] = [];
  const screen = await renderReview({ reviewId: 'own-review', state: 'completed', comments: [],
    onPrincipalResolve: body => { principalReads.push(body); },
    requestedBy: { actorKind: 'person', accountId: 'alice' } });
  try {
    await vi.waitFor(() => expect(screen.getTextContent()).toContain('Round 1'));
    expect(screen.getTextContent()).not.toContain('Requested by');
    const { getReviewDetailSnapshot, reviewDetailKey } = await import('@/sync/store/domains/reviews/detail');
    await vi.waitFor(() => expect(getReviewDetailSnapshot(reviewDetailKey({ serverId: fixture!.scope.serverId, accountId: 'alice' }, 'own-review')).status).toBe('error'));
    expect(principalReads).toEqual([]);
  } finally { await screen.unmount(); }
});

it('says a single round once, in the header facts, not again as the round section title (J5 D4)', async () => {
  const screen = await renderReview({ reviewId: 'single-round', state: 'completed', comments: [] });
  try {
    await vi.waitFor(() => expect(screen.findByTestId('review-detail:round')).not.toBeNull());
    expect(screen.getTextContent().split(t('reviewWalkthrough.detail.round', { round: 1 })).length - 1).toBe(1);
  } finally { await screen.unmount(); }
});

it.each([
  { requestedBy: undefined },
  { requestedBy: { actorKind: 'agent', sessionId: 'agent-session' } },
  { requestedBy: { actorKind: 'workflow', runId: 'workflow-run' } },
] satisfies { requestedBy: ActionActorV1 | undefined }[])('omits the requester byline without a known person (%j)', async ({ requestedBy }) => {
  const screen = await renderReview({ reviewId: 'review-without-person', state: 'completed', comments: [],
    ...(requestedBy ? { requestedBy } : {}) });
  try {
    expect(screen.getTextContent()).not.toContain('Requested by');
  } finally { await screen.unmount(); }
});

it('keeps the opened Review visible and retries its typed metadata read failure', async () => {
  const reviewId = 'metadata-failed-review';
  let failed = false;
  const screen = await renderReview({ reviewId, state: 'completed', comments: [], metadataResponse: () => failed
    ? Response.json({ error: 'database_transaction_conflict_exhausted', statusCode: 503 }, { status: 503 })
    : Response.json({
      review: { reviewId, projectSourceId: null, workflowId: null, subjectKind: 'repository', sourceKind: 'direct',
        state: 'completed', currentRoundOrdinal: 1, startedAt: 1, finishedAt: 2, createdAt: 1, updatedAt: 2,
        counts: { total: 0, needsDecision: 0 } },
      human: { reviewId, roundOrdinal: 1, requests: [], verdicts: [], needsYou: { reviewId, roundOrdinal: 1,
        reason: 'review_needs_you', needsYou: false, requestedVerdict: false, pendingDecisions: false, canSubmitVerdict: false } },
    }),
  });
  try {
    const { getReviewDetailSnapshot, reviewDetailKey } = await import('@/sync/store/domains/reviews/detail');
    const key = reviewDetailKey({ serverId: fixture!.scope.serverId, accountId: 'alice' }, reviewId);
    await vi.waitFor(() => expect(getReviewDetailSnapshot(key).status).toBe('ready'));
    failed = true;
    const { publishHomeAccountChange } = await import('@/sync/runtime/orchestration/homeAccountChange');
    const { deriveArtifactStoredKindV1, REVIEW_ARTIFACT_KIND_V1 } = await import('@happier-dev/protocol/artifacts/artifactKindV1');
    publishHomeAccountChange(fixture!.scope.serverId, [reviewId], { changeKinds: ['artifact'],
      artifactKinds: [deriveArtifactStoredKindV1({ kind: REVIEW_ARTIFACT_KIND_V1 })] });
    await vi.waitFor(() => expect(getReviewDetailSnapshot(key).error?.code).toBe('database_transaction_conflict_exhausted'));
    await vi.waitFor(() => expect(screen.findByTestId('review-detail:metadata-failure-action')).not.toBeNull());
    await screen.pressByTestIdAsync('review-detail:metadata-failure-details-toggle');
    expect(screen.getTextContent()).toContain('database_transaction_conflict_exhausted');
    expect(screen.getTextContent()).toContain('Code review');
    failed = false;
    await screen.pressByTestIdAsync('review-detail:metadata-failure-action');
    await vi.waitFor(() => expect(screen.findByTestId('review-detail:metadata-failure')).toBeNull());
    expect(getReviewDetailSnapshot(key).status).toBe('ready');
    expect(screen.getTextContent()).toContain('Code review');
  } finally { await screen.unmount(); }
});

it('shows zero scored coverage for a partial round and one line when it found nothing (UI refinements 1125)', async () => {
  const screen = await renderReview({
    reviewId: 'nothing-to-fix',
    state: 'partial',
    comments: [],
  });
  const { t } = await import('@/text');
  try {
    await vi.waitFor(() =>
      expect(
        screen.findHostByTestId('review-detail:findings-empty'),
      ).not.toBeNull(),
    );
    expect(screen.getTextContent()).toContain(
      t('reviewWalkthrough.detail.findingsEmpty'),
    );
    // A partial round keeps its coverage line even when no reviewer scored.
    expect(screen.findHostByTestId('review-detail:quality')).not.toBeNull();
  } finally {
    await screen.unmount();
  }
});

it.each([['completed', false], ['failed', true]] as const)('inside another page a %s round that found nothing says so only when that page\'s verdict does not (%s)', async (state, said) => {
  const screen = await renderReview({ reviewId: `embedded-nothing-${state}`, state, comments: [], presentation: 'embedded' });
  try {
    await vi.waitFor(() => expect(screen.findHostByTestId('review-detail:embedded')).not.toBeNull());
    await vi.waitFor(() => expect(screen.findHostByTestId('review-findings:loading')).toBeNull());
    // "Nothing to fix" already leads the card this section stands in.
    expect(screen.findHostByTestId('review-detail:findings-empty') !== null).toBe(said);
  } finally { await screen.unmount(); }
});

it('says in one line that a failed round has no findings, under the verdict that it failed', async () => {
  const screen = await renderReview({ reviewId: 'failed-nothing-found', state: 'failed', comments: [] });
  const { t } = await import('@/text');
  try {
    await vi.waitFor(() => expect(screen.getTextContent()).toContain(t('reviewWalkthrough.detail.glanceFailed')));
    // An empty Findings tab says so; it never stands blank under the verdict.
    await vi.waitFor(() => expect(screen.findHostByTestId('review-detail:findings-empty')).not.toBeNull());
    expect(screen.getTextContent()).toContain(t('reviewWalkthrough.detail.findingsNoneSaved'));
    // The reviewers never finished, so the round can't say the code has none.
    expect(screen.getTextContent()).not.toContain(t('reviewWalkthrough.detail.findingsEmpty'));
  } finally {
    await screen.unmount();
  }
});

it('says a stopped round was stopped, not that it found nothing, and keeps New round', async () => {
  const reviewId = 'stopped-with-run';
  const screen = await renderReview({ reviewId, state: 'cancelled', comments: [], metadataResponse: () => Response.json({
    review: { reviewId, projectSourceId: null, workflowId: null, subjectKind: 'repository', sourceKind: 'direct',
      state: 'cancelled', currentRoundOrdinal: 1, startedAt: 1, finishedAt: 2, createdAt: 1, updatedAt: 2, counts: { total: 0, needsDecision: 0 } },
    human: { reviewId, roundOrdinal: 1, requests: [], verdicts: [], needsYou: { reviewId, roundOrdinal: 1,
      reason: 'review_needs_you', needsYou: false, requestedVerdict: false, pendingDecisions: false, canSubmitVerdict: false } } }), round: {
    runs: [{ kind: 'workflow', runId: 'review-workflow-run' }],
    reviewerOutcomes: [{ reviewerId: 'step-1-reviewer-1', outcome: 'cancelled', reason: { run: 'cancelled' } }] } });
  try {
    expect(t('reviewWalkthrough.detail.glanceStopped')).not.toBe('reviewWalkthrough.detail.glanceStopped');
    expect(t('reviewWalkthrough.detail.findingsNoneSaved')).not.toBe('reviewWalkthrough.detail.findingsNoneSaved');
    await vi.waitFor(() => expect(screen.getTextContent()).toContain(t('reviewWalkthrough.detail.glanceStopped')));
    await vi.waitFor(() => expect(screen.getTextContent()).toContain(t('reviewWalkthrough.detail.findingsNoneSaved')));
    expect(screen.getTextContent()).not.toContain(t('reviewWalkthrough.detail.findingsEmpty'));
    const { ReviewDetailView } = await import('./ReviewDetailView');
    await vi.waitFor(() => expect(screen.findByType(ReviewDetailView).props.primaryAction?.title).toBe(t('reviewWalkthrough.detail.newRound')));
    expect(screen.findHostByTestId('review-detail:failed-start-again')).toBeNull();
    // A stopped reviewer didn't finish: the row has the unfinished mark, never the tick.
    expect(screen.findAll(node => node.props.testID === 'review-detail:group:reviewers' && node.props.icon)[0]?.props.icon.props.name).toBe('warning-circle');
  } finally { await screen.unmount(); }
});

it('keeps the text of a cause nobody has words for in Technical details', async () => {
  const raw = 'Socket RPC was aborted by the caller';
  const screen = await renderReview({ reviewId: 'raw-reason', state: 'failed', comments: [], round: {
    reviewerOutcomes: [{ reviewerId: 'step-1-reviewer-1', outcome: 'failed',
      reason: { run: 'failed', errorCode: 'SOCKET_RPC_ABORTED', error: raw } }] } });
  try {
    await vi.waitFor(() => expect(screen.getTextContent()).toContain(t('runs.runDetails.failedWithoutCause')));
    expect(screen.getTextContent()).not.toContain(raw);
    await screen.pressByTestIdAsync('review-detail:tab:runs');
    await vi.waitFor(() => expect(screen.findHostByTestId('review-detail:run-details:step-1-reviewer-1')).not.toBeNull());
    expect(screen.getTextContent()).not.toContain(raw);
    await screen.pressByTestIdAsync('review-detail:run-details:step-1-reviewer-1');
    await vi.waitFor(() => expect(screen.getTextContent()).toContain(raw));
  } finally { await screen.unmount(); }
});

it('shows the saved finding alongside the failed Review verdict', async () => {
  const reviewId = 'failed-with-saved-finding';
  const title = 'Validate input before use';
  const finding = buildReviewCommentFixture({ id: 'saved-before-failure', reviewId, accountId: 'alice', roundOrdinal: 1,
    findingIdentity: 'a'.repeat(64), finding: { id: 'f1', title, summary: 'Reject invalid input.',
      severity: 'high', category: 'correctness' } });
  const screen = await renderReview({ reviewId, state: 'failed', comments: [finding] });
  try {
    await vi.waitFor(() => {
      expect(screen.getTextContent()).toContain(t('reviewWalkthrough.detail.glanceFailed'));
      expect(screen.getTextContent()).toContain(title);
    });
  } finally { await screen.unmount(); }
});

it('shows why the selected round failed despite an earlier pending finding and leads to its run', async () => {
  const { router } = await import('expo-router');
  const { createWorkflowRunRoute } = await import('@/sync/domains/workflows/workflowRunRoute');
  const reviewId = 'failed-invalid-output';
  const finding = buildReviewCommentFixture({ id: 'earlier-pending', reviewId, accountId: 'alice', roundOrdinal: 1,
    findingIdentity: 'a'.repeat(64), finding: { id: 'f1', title: 'Validate input before use', summary: 'Reject invalid input.',
      severity: 'high', category: 'correctness' } });
  const screen = await renderReview({
    reviewId, state: 'failed', comments: [finding],
    earlierRound: { ordinal: 1, state: 'completed', startedAt: 1, finishedAt: 2, reviewerIds: ['step-1-reviewer-1'], runs: [] },
    round: {
      ordinal: 2, startedAt: 3, finishedAt: 4,
      runs: [{ kind: 'workflow', runId: 'review-workflow-run' }],
      reviewerOutcomes: [{ reviewerId: 'step-1-reviewer-1', outcome: 'failed',
        reason: { run: 'failed', errorCode: 'invalid_output' } }],
    },
    metadataResponse: () => Response.json({
      review: { reviewId, projectSourceId: null, workflowId: null, subjectKind: 'repository', sourceKind: 'direct',
        state: 'failed', currentRoundOrdinal: 2, startedAt: 1, finishedAt: 4, createdAt: 1, updatedAt: 4,
        counts: { total: 1, needsDecision: 1 } },
      human: { reviewId, roundOrdinal: 2, requests: [], verdicts: [], needsYou: { reviewId, roundOrdinal: 2,
        reason: 'review_needs_you', needsYou: true, requestedVerdict: false, pendingDecisions: true, canSubmitVerdict: false } },
    }),
  });
  try {
    await vi.waitFor(() => expect(screen.getTextContent()).toContain(finding.finding?.title));
    expect(screen.getTextContent()).toContain(t('reviewWalkthrough.detail.glanceFailed'));
    expect(screen.getTextContent()).toContain(t('session.startFailure.cause.invalid_output'));
    expect(screen.getTextContent()).not.toContain('invalid_output');
    await screen.pressByTestIdAsync('review-detail:failed-run');
    expect(vi.mocked(router.push)).toHaveBeenCalledWith(
      createWorkflowRunRoute('review-workflow-run', fixture!.scope.serverId));
  } finally { await screen.unmount(); }
});

it('leads from the failed round\'s own reason to the sign-in of the Agent that needs it', async () => {
  const { router } = await import('expo-router');
  const { t } = await import('@/text');
  const screen = await renderReview({ reviewId: 'signed-out-reviewer', state: 'failed', comments: [], round: {
    reviewerAgentIds: { 'step-1-reviewer-1': 'happier.agent.claude/claude' },
    runs: [{ kind: 'execution', runId: 'signed-out-run', machineId: 'review-machine' }],
    reviewerOutcomes: [{ reviewerId: 'step-1-reviewer-1', runId: 'signed-out-run', outcome: 'failed', reason: { run: 'failed',
      errorCode: 'execution_run_failed', runtimeIssue: { code: 'provider_endpoint_auth_required', source: 'auth_error',
        failureCause: { phase: 'authentication', failureReason: 'authentication_required' } } } }],
  } });
  try {
    await vi.waitFor(() => expect(screen.getTextContent()).toContain(t('session.agentAuthRequired.title', { agent: 'Claude' })));
    vi.mocked(router.push).mockClear();
    await screen.pressByTestIdAsync('review-detail:failed-sign-in');
    expect(router.push).toHaveBeenCalledExactlyOnceWith(expect.stringMatching(/claude.*review-machine/));
  } finally { await screen.unmount(); }
});

it.each([
  { stopped: 'its usage limit', offers: true, reason: { run: 'failed', errorCode: 'execution_run_failed',
    error: 'Execution failed', runtimeIssue: { code: 'usage_limit_reached', source: 'usage_limit' } } },
  { stopped: 'its sign-in', offers: true, reason: { run: 'failed', errorCode: 'provider_endpoint_auth_required' } },
  { stopped: 'its computer', offers: false, reason: { run: 'failed', errorCode: 'machine_offline' } },
  { stopped: 'its gateway computer', offers: false, reason: { run: 'failed', errorCode: 'provider_gateway_machine_offline' } },
  { stopped: 'its result', offers: false, reason: { run: 'failed', errorCode: 'invalid_output' } },
] as const)('leads to another model for a reviewer stopped by $stopped: $offers', async ({ stopped, offers, reason }) => {
  const screen = await renderReview({ reviewId: `stopped-by-${stopped.replaceAll(' ', '-')}`, state: 'failed', comments: [], round: {
    runs: [{ kind: 'workflow', runId: 'review-workflow-run' }],
    reviewerOutcomes: [{ reviewerId: 'step-1-reviewer-1', outcome: 'failed', reason }],
  } });
  try {
    await vi.waitFor(() => expect(screen.findHostByTestId('review-detail:failed-run')).not.toBeNull());
    if ('runtimeIssue' in reason && reason.runtimeIssue?.source === 'usage_limit') {
      expect(screen.getTextContent()).toContain(t('session.usageLimitRecovery.banner.title'));
    }
    expect(screen.findHostByTestId('review-detail:failed-change-model') !== null).toBe(offers);
    if (offers) {
      const { Modal } = await import('@/modal');
      const show = vi.spyOn(Modal, 'show').mockReturnValue('modal');
      onTestFinished(() => show.mockRestore());
      await screen.pressByTestIdAsync('review-detail:failed-change-model');
      // The New round dialog of this round, with the stopped reviewer named.
      await vi.waitFor(() => expect(show).toHaveBeenCalledWith(expect.objectContaining({ props: expect.objectContaining({
        runId: 'review-workflow-run', retried: [expect.objectContaining({ reviewerId: 'step-1-reviewer-1' })] }) })));
    }
    await screen.pressByTestIdAsync('review-detail:tab:runs');
    const row = (action: string) => screen.findHostByTestId(`review-detail:run-${action}:step-1-reviewer-1`) !== null;
    await vi.waitFor(() => expect(row('change-model') || row('retry')).toBe(true));
    expect([row('change-model'), row('retry')]).toEqual([offers, !offers]);
  } finally { await screen.unmount(); }
});

it.each([['failed', true], ['failed', false], ['cancelled', true]] as const)('offers Start again on a first %s round that never got a Run, when its comparison was kept: %s', async (state, kept) => {
  const screen = await renderReview({ reviewId: `never-ran-${state}-${kept}`, state, comments: [], round: { runs: [],
    ...(kept ? { comparisonCapture: { target: { kind: 'machine', machineId: 'review-machine' },
      input: { cwd: '/repo', comparisonId: 'a'.repeat(64), source: { kind: 'workingTree' } } } } : {}) } });
  try {
    await vi.waitFor(() => expect(screen.getTextContent()).toContain(t(`reviewWalkthrough.detail.${state === 'failed' ? 'glanceFailed' : 'glanceStopped'}`)));
    await vi.waitFor(() => expect(screen.findHostByTestId('review-detail:failed-start-again') !== null).toBe(kept));
    if (!kept) return;
    const { Modal } = await import('@/modal');
    const show = vi.spyOn(Modal, 'show').mockReturnValue('modal');
    onTestFinished(() => show.mockRestore());
    await screen.pressByTestIdAsync('review-detail:failed-start-again');
    await vi.waitFor(() => expect(show).toHaveBeenCalledWith(expect.objectContaining({ props: expect.objectContaining({
      sessionId: null, workspace: { machineId: 'review-machine', cwd: '/repo' },
      comparisonReview: expect.objectContaining({ cwd: '/repo', comparison: { kind: 'workingTree' } }) }) })));
  } finally { await screen.unmount(); }
});

it('names a finding it cannot show by its place and says why, with its own words and the way to see it', async () => {
  const detailless = buildReviewCommentFixture({
    id: 'detailless-root',
    threadId: 'detailless-root',
    reviewId: 'detailless-review',
    accountId: 'alice',
    state: 'open',
    roundOrdinal: 1,
    findingIdentity: 'd'.repeat(64),
    anchor: { kind: 'line', filePath: 'qa-reviews.ts', line: 3 },
    body: 'Total subtracts each price',
  });
  const screen = await renderReview({
    reviewId: 'detailless-review',
    state: 'completed',
    comments: [detailless, buildReviewCommentFixture({
      id: 'redacted-root', reviewId: 'detailless-review', accountId: 'alice', roundOrdinal: 1,
      findingIdentity: 'f'.repeat(64), flags: { redacted: true }, body: 'Withheld sensitive finding body',
    })],
  });
  const { t } = await import('@/text');
  try {
    const testID = 'review-detail:unavailable-finding:detailless-root';
    await vi.waitFor(() =>
      expect(screen.findHostByTestId(testID)).not.toBeNull(),
    );
    const text = screen.getTextContent();
    expect(text).toContain(
      t('reviewWalkthrough.detail.findingNoDetailsAt', {
        location: 'qa-reviews.ts:3',
      }),
    );
    expect(text).toContain('Total subtracts each price');
    expect(text).not.toContain(
      t('files.reviewComments.durable.contentUnavailable'),
    );
    expect(screen.findHostByTestId('review-detail:unavailable-finding:redacted-root')).not.toBeNull();
    expect(text).toContain(t('reviewWalkthrough.detail.findingRedacted'));
    expect(text).not.toContain('Withheld sensitive finding body');
    expect(screen.findByTestId('review-detail:unavailable-finding:redacted-root:action')).toBeNull();
    await screen.pressByTestIdAsync(`${testID}:action`);
    await vi.waitFor(() =>
      expect(
        screen.findHostByTestId('review-detail:panel:changes'),
      ).not.toBeNull(),
    );
  } finally {
    await screen.unmount();
  }
});

it('says which commit fixed a resolved finding on its row (lab detail-fixed: "Fixed in a5c09e2")', async () => {
  const fixed = buildReviewCommentFixture({
    id: 'fixed-root',
    threadId: 'fixed-root',
    reviewId: 'fixed-in-review',
    accountId: 'alice',
    state: 'resolved',
    reviewTriageStatus: 'accept',
    roundOrdinal: 1,
    findingIdentity: 'e'.repeat(64),
    finding: { id: 'fixed-finding', title: 'Unsaved draft is lost when the modal closes', summary: 'The draft is cleared on close',
      severity: 'blocker', category: 'correctness' },
    transitions: [{ transitionId: 'resolve', fromState: 'open', toState: 'resolved', transitionedAt: 2,
      transitionedBy: { kind: 'user', userId: 'alice' }, serverRevision: 2,
      evidence: [{ kind: 'commit', sha: 'a5c09e2b7f0d4c1e9a8b6c5d4e3f2a1b0c9d8e7f' }] }],
  });
  const screen = await renderReview({ reviewId: 'fixed-in-review', state: 'completed', comments: [fixed] });
  const { t } = await import('@/text');
  try {
    await vi.waitFor(() => expect(screen.findHostByTestId('review-finding-decision:fixed-root')).not.toBeNull());
    expect(screen.getTextContent()).toContain(t('reviewWalkthrough.detail.fixedIn', { sha: 'a5c09e2' }));
  } finally {
    await screen.unmount();
  }
});

it('keeps an earlier fix checked only on the saved Review version that was confirmed', async () => {
  const reviewId = 'checked-review-version';
  const checkedCommit = 'a'.repeat(40);
  const verifier = { kind: 'workflow' as const, runId: 'workflow', executionRunId: 'checker' };
  const reviewerIds = ['step-1-reviewer-1'];
  const checked: ReviewCommentV1 = {
    ...buildReviewCommentFixture({
      id: 'checked-finding', reviewId, accountId: 'alice', state: 'resolved', reviewTriageStatus: 'accept',
      roundOrdinal: 1, findingIdentity: 'c'.repeat(64), serverRevision: 3,
      finding: { id: 'finding', title: 'Validate input before use', summary: 'Reject invalid input.',
        severity: 'high', category: 'correctness' },
      appearances: [{ roundOrdinal: 1, runId: 'reviewer-run', reviewerId: reviewerIds[0]! }],
      transitions: [{ transitionId: 'resolve', fromState: 'open', toState: 'resolved', transitionedAt: 2,
        transitionedBy: { kind: 'user', userId: 'alice' }, serverRevision: 2 }],
      dispositions: { 'workflow:workflow:executionRun:checker': 'suggest_ignore' },
    }),
    dispositionNotes: { 'workflow:workflow:executionRun:checker': { by: verifier, at: 3, reason: 'Validated the fix.' } },
    extensions: { [REVIEW_COMMENT_SUGGESTION_REASONS_EXTENSION_V1]: {
      'workflow:workflow:executionRun:checker': { at: 3, value: { kind: 'already_fixed' },
        checkedFinding: { comparison: { id: 'a'.repeat(64), commit: checkedCommit }, expectedServerRevision: 2, bodyVersion: 1 } },
    } },
  };
  const screen = await renderReview({
    reviewId, state: 'completed', comments: [checked],
    earlierRound: { ordinal: 1, state: 'completed', startedAt: 1, finishedAt: 2, reviewerIds, runs: [], reviewedHead: checkedCommit },
    round: { ordinal: 2, startedAt: 4, finishedAt: 5, reviewedHead: 'b'.repeat(40) },
  });
  const fixedChecked = t('reviewWalkthrough.detail.fixedChecked');
  const notFound = t('reviewWalkthrough.detail.notFoundInRound', { round: 2 });
  try {
    await vi.waitFor(() => expect(screen.getTextContent()).toContain(notFound));
    expect(screen.getTextContent()).not.toContain(fixedChecked);
    await chooseReviewRound(screen, 1);
    await vi.waitFor(() => expect(screen.getTextContent()).toContain(fixedChecked));
    await chooseReviewRound(screen, 2);
    await vi.waitFor(() => expect(screen.getTextContent()).toContain(notFound));
    expect(screen.getTextContent()).not.toContain(fixedChecked);
  } finally { await screen.unmount(); }
});
