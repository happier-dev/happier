import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, expect, it, vi } from 'vitest';
import { openStoredReviewCommentV1, sealReviewCommentSensitiveEnvelopeV1 } from '@happier-dev/protocol/reviews/comments/content';
import {
  applyReviewCommentPreparedSensitiveMutationV1,
  deriveReviewCommentStructuralMutationV1,
  projectReviewCommentStructuralMutationV1,
} from '@happier-dev/protocol/reviews/comments/mutation';
import { REVIEW_COMMENT_SUGGESTION_REASONS_EXTENSION_V1 } from '@happier-dev/protocol/reviews/comments/v1';
import { buildReviewTriageTransitionRequestV1 } from '@happier-dev/protocol/reviews/comments/triageTransition';
import { collectNodeText, createDeferred, standardCleanup } from '@/dev/testkit';
import type { DecryptedArtifact } from '@/sync/domains/artifacts/artifactTypes';
import {
  createSessionFilesViewFixture,
  installSessionFilesViewBoundaries,
  prepareSessionFilesViewTestkit,
} from '@/components/sessions/files/views/sessionFilesViewTestkit';
import {
  buildReviewCommentFixture,
  storePlainReviewCommentFixture,
} from '@/dev/testkit/fixtures/reviewComments';
import { createPlainArtifactHttpFixture, projectArtifactBoundaryReadRow } from '@/dev/testkit/harness/artifactStoreBoundary';

let width = 390;

// A phone: the opened finding is pushed as its own page (lab `detail-finding-390`).
installSessionFilesViewBoundaries({
  platformOS: 'web',
  reactNativeOverrides: {
    useWindowDimensions: () => ({
      width,
      height: 844,
      scale: 2,
      fontScale: 1,
    }),
  },
});
await prepareSessionFilesViewTestkit();
const { ReviewDetailHost } = await import('./ReviewDetailHost');
// Transform the lazy body during test setup so it cannot consume a case's timeout.
await import('@/components/reviews/finding/ReviewFindingBody');
let fixture:
  | Awaited<ReturnType<typeof createSessionFilesViewFixture>>
  | undefined;
afterEach(async () => {
  standardCleanup();
  await fixture?.dispose();
  fixture = undefined;
  width = 390;
});

it.each(['finding', 'overview'] as const)('shows the typed decision refusal safely on the %s page', async page => {
  const reviewId = `decision-refusal-${page}`;
  const root = buildReviewCommentFixture({ id: 'refused-root', threadId: 'refused-root', reviewId,
    accountId: 'alice', state: 'open', roundOrdinal: 1, findingIdentity: 'd'.repeat(64),
    finding: { id: 'refused-finding', title: 'Retained finding', summary: 'Still needs a decision', severity: 'high', category: 'correctness' } });
  fixture = await createSessionFilesViewFixture({ serverUrl: `https://${reviewId}.test`, request: async url => {
    const path = new URL(String(url)).pathname;
    if (path === '/v1/reviews/comments') return Response.json({ items: [storePlainReviewCommentFixture(root)], cursor: null });
    if (path.endsWith('/transition') || path.endsWith('/bulkTransition') || path.endsWith('/mutations/prepare')) {
      return Response.json({ error: 'review_comment_conflict', details: { privateDiagnostic: 'secret transport detail' },
        failureCause: { phase: 'reviews.comments.transition', errorClass: 'HttpStatusError', errorCode: 'review_comment_conflict', httpStatus: 409 } }, { status: 409 });
    }
    return Response.json({}, { status: 404 });
  } });
  const artifact: DecryptedArtifact = { id: reviewId, sourceServerId: fixture.scope.serverId, title: 'Refused decision', isDecrypted: true,
    header: { kind: 'review.v1', v: 1, reviewId, title: 'Refused decision' },
    body: JSON.stringify({ v: 1, rounds: [{ ordinal: 1, state: 'completed', startedAt: 1, finishedAt: 2, reviewerIds: [], runs: [] }] }),
    ownerAccountId: 'alice', access: 'owner', storageMode: 'plain', headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 };
  fixture.artifacts.replaceStoredRow(createPlainArtifactHttpFixture(artifact, 'alice'));
  const { SurfaceStateCard } = await import('@/components/ui/surfaces/SurfaceStateCard');
  const screen = await fixture.render(<ReviewDetailHost artifact={artifact} bodyState="ready" onRetry={() => {}}
    focusThreadId={page === 'finding' ? root.id : undefined} />);
  try {
    if (page === 'overview') {
      await vi.waitFor(() => expect(screen.findHostByTestId('review-findings:select-mode')).not.toBeNull());
      await screen.pressByTestIdAsync('review-findings:select-mode');
      await screen.pressByTestIdAsync(`review-findings:select:${root.id}`);
    }
    const decision = page === 'finding' ? 'review-detail:decision:reject' : 'review-detail:bulk:reject';
    await vi.waitFor(() => expect(screen.findHostByTestId(decision)).not.toBeNull());
    await screen.pressByTestIdAsync(decision);
    await vi.waitFor(() => {
      const notice = screen.findAllByType(SurfaceStateCard).find(node => node.props.diagnosticCode === 'review_comment_conflict');
      expect(notice).toBeDefined();
      expect(notice?.props.diagnosticDetail).toContain('reviews.comments.transition');
      expect(notice?.props.diagnosticDetail).not.toContain('secret transport detail');
    });
    expect(screen.getTextContent()).toContain(root.finding!.title);
    expect(screen.getTextContent()).not.toContain('secret transport detail');
    // A refused decision releases pending state, so the same visible choice remains available.
    await vi.waitFor(() => expect(screen.findHostByTestId(decision)?.props.accessibilityState?.disabled).not.toBe(true));
  } finally { await screen.unmount(); }
});

it('says that a choice was not saved and makes it again, with the exception only in Technical details', async () => {
  const reviewId = 'choice-lost';
  const raw = 'Lost the reply while restarting';
  const root = buildReviewCommentFixture({ id: 'lost-root', threadId: 'lost-root', reviewId, accountId: 'alice', state: 'open', roundOrdinal: 1,
    findingIdentity: 'c'.repeat(64), finding: { id: 'lost-finding', title: 'Totals subtract', summary: 'Adds nothing', severity: 'high', category: 'correctness' } });
  let writes = 0;
  fixture = await createSessionFilesViewFixture({ serverUrl: `https://${reviewId}.test`, request: async url => {
    const path = new URL(String(url)).pathname;
    if (path === '/v1/reviews/comments') return Response.json({ items: [storePlainReviewCommentFixture(root)], cursor: null });
    if (path.startsWith('/v1/reviews/comments/')) {
      writes += 1;
      return Response.json({ error: raw, errorCode: 'action_failed' }, { status: 500 });
    }
    return Response.json({}, { status: 404 });
  } });
  const artifact: DecryptedArtifact = { id: reviewId, sourceServerId: fixture.scope.serverId, title: 'Lost', isDecrypted: true,
    header: { kind: 'review.v1', v: 1, reviewId, title: 'Lost' },
    body: JSON.stringify({ v: 1, rounds: [{ ordinal: 1, state: 'completed', startedAt: 1, finishedAt: 2, reviewerIds: [], runs: [] }] }),
    ownerAccountId: 'alice', access: 'owner', storageMode: 'plain', headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 };
  fixture.artifacts.replaceStoredRow(createPlainArtifactHttpFixture(artifact, 'alice'));
  const { SurfaceStateCard } = await import('@/components/ui/surfaces/SurfaceStateCard');
  const { t } = await import('@/text');
  const screen = await fixture.render(<ReviewDetailHost artifact={artifact} bodyState="ready" onRetry={() => {}} focusThreadId={root.id} />);
  try {
    const notice = () => screen.findAllByType(SurfaceStateCard).find(node => node.props.diagnosticCode === 'action_failed');
    await vi.waitFor(() => expect(screen.findHostByTestId('review-detail:decision:defer')).not.toBeNull());
    await screen.pressByTestIdAsync('review-detail:decision:defer');
    await vi.waitFor(() => expect(notice()).toBeDefined());
    expect(notice()!.props.title).toBe(t('runPage.review.couldNotSaveChoice'));
    expect(notice()!.props.title).not.toBe('runPage.review.couldNotSaveChoice');
    expect(notice()!.props.reason ?? '').not.toContain(raw);
    const before = writes;
    await screen.pressByTestIdAsync('review-findings:choice-retry');
    await vi.waitFor(() => expect(writes).toBeGreaterThan(before));
    await vi.waitFor(() => expect(notice()).toBeDefined());
  } finally { await screen.unmount(); }
});

it('offers to open a finding again on its page when a round found what the person had marked fixed', async () => {
  const reviewId = 'fixed-found-again';
  const base = buildReviewCommentFixture({ id: 'fixed-root', threadId: 'fixed-root', reviewId, accountId: 'alice', state: 'resolved',
    reviewTriageStatus: 'accept', roundOrdinal: 1, findingIdentity: 'e'.repeat(64),
    finding: { id: 'fixed-finding', title: 'Totals subtract', summary: 'Adds nothing', severity: 'high', category: 'correctness' } });
  const root = { ...base, appearances: [1, 2].map(roundOrdinal => ({ roundOrdinal, runId: `run-${roundOrdinal}`, reviewerId: 'first' })) };
  const sent: string[] = [];
  fixture = await createSessionFilesViewFixture({ serverUrl: `https://${reviewId}.test`, request: async (url, init) => {
    const path = new URL(String(url)).pathname;
    if (path === '/v1/reviews/comments') return Response.json({ items: [storePlainReviewCommentFixture(root)], cursor: null });
    if (path.startsWith('/v1/reviews/comments/')) sent.push(String(init?.body));
    return Response.json({}, { status: 404 });
  } });
  const artifact: DecryptedArtifact = { id: reviewId, sourceServerId: fixture.scope.serverId, title: 'Fixed', isDecrypted: true,
    header: { kind: 'review.v1', v: 1, reviewId, title: 'Fixed' },
    body: JSON.stringify({ v: 1, rounds: [1, 2].map(ordinal => ({ ordinal, state: 'completed', startedAt: ordinal, finishedAt: ordinal + 1,
      reviewerIds: ['first'], runs: [] })) }),
    ownerAccountId: 'alice', access: 'owner', storageMode: 'plain', headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 };
  fixture.artifacts.replaceStoredRow(createPlainArtifactHttpFixture(artifact, 'alice'));
  const screen = await fixture.render(<ReviewDetailHost artifact={artifact} bodyState="ready" onRetry={() => {}} focusThreadId={root.id} />);
  try {
    await vi.waitFor(() => expect(screen.findHostByTestId('review-detail:decision:reopen')).not.toBeNull());
    expect(screen.findHostByTestId('review-detail:decision:accept')).toBeNull();
    // It says what the person decided, as its row does.
    const { t } = await import('@/text');
    expect(screen.getTextContent()).toContain(t('session.reviewFindings.status.accept'));
    await screen.pressByTestIdAsync('review-detail:decision:reopen');
    await vi.waitFor(() => expect(sent.join()).toContain('"toState":"open"'));
  } finally { await screen.unmount(); }
});

it.each(['undecided', 'accept', 'list', 'round', 'self', 'other-review'] as const)('opens a finding with both saved suggestions and the person’s %s decision', async decision => {
  const reviewId = `pushed-finding-review-${decision}`;
  const first = { ...buildReviewCommentFixture({
    id: 'first-root',
    threadId: 'first-root',
    reviewId,
    accountId: 'alice',
    state: 'open',
    roundOrdinal: 1,
    findingIdentity: 'a'.repeat(64),
    finding: {
      id: 'first-finding',
      title: 'Settings modal remounts',
      summary: 'Remounts on every tab',
      severity: 'blocker',
      category: 'correctness',
    },
    dispositions: { 'agent:codex:check': 'suggest_ignore' },
  }), dispositionNotes: { 'agent:codex:check': { reason: 'Already covered.', at: 1, by: { kind: 'agent' as const, agentId: 'codex', sessionId: 'check' } } } };
  const firstKey = 'workflow:workflow:executionRun:verify-1';
  const secondKey = 'workflow:workflow:executionRun:verify-2';
  const sessionKey = 'agent:open-code:verifier-session';
  const latestKey = 'workflow:round-two:executionRun:verify-3';
  const duplicateId = decision === 'self' ? 'opened-root' : first.id;
  const opened = { ...buildReviewCommentFixture({
    id: 'opened-root',
    threadId: 'opened-root',
    reviewId,
    accountId: 'alice',
    state: 'open',
    ...(decision === 'accept' ? { reviewTriageStatus: 'accept' } : {}),
    dispositions: { [secondKey]: 'suggest_ignore', [firstKey]: 'suggest_fix', [sessionKey]: 'suggest_fix',
      ...(decision === 'list' ? { [latestKey]: 'suggest_fix' } : {}) },
    roundOrdinal: 1,
    findingIdentity: 'b'.repeat(64),
    finding: {
      id: 'opened-finding',
      title: 'Effect re-subscribes every `render`',
      summary: 'No dependency list',
      severity: 'high',
      category: 'correctness',
    },
  }), appearances: [1, 2].map(roundOrdinal => ({ roundOrdinal, runId: `run-${roundOrdinal}`, reviewerId: 'reviewer' })),
    dispositionNotes: {
    ...(decision === 'list' ? { [latestKey]: { by: { kind: 'workflow' as const, runId: 'round-two', executionRunId: 'verify-3' },
      at: 5, reason: 'Still reproducible in round two.' } } : {}),
    [secondKey]: { by: { kind: 'workflow' as const, runId: 'workflow', executionRunId: 'verify-2' }, at: 3, reason: 'Unreachable after the guard.' },
    [firstKey]: { by: { kind: 'workflow' as const, runId: 'workflow', executionRunId: 'verify-1' }, at: 2, reason: 'Reproduced after opening Settings.' },
    [sessionKey]: { by: { kind: 'agent' as const, agentId: 'open-code', sessionId: 'verifier-session' }, at: 4, reason: 'Also reproduced in the Session.' },
  }, extensions: { [REVIEW_COMMENT_SUGGESTION_REASONS_EXTENSION_V1]: {
    [secondKey]: { at: 3, value: { kind: 'duplicate', commentId: duplicateId } },
  } } };
  fixture = await createSessionFilesViewFixture({
    serverUrl: 'https://pushed-finding-review.test',
    request: async (url) => {
      const pathname = new URL(String(url)).pathname;
      if (pathname === '/v1/reviews/get') return Response.json({
        review: { reviewId, projectSourceId: null, workflowId: null, subjectKind: 'comparison',
          sourceKind: 'direct', state: 'completed', currentRoundOrdinal: 1, startedAt: 1,
          finishedAt: 2, createdAt: 1, updatedAt: 2, counts: { total: 2, needsDecision: 2 } },
        human: { reviewId, roundOrdinal: 1, requests: [], verdicts: [], needsYou: {
          reviewId, roundOrdinal: 1, reason: 'review_needs_you', needsYou: true,
          requestedVerdict: false, pendingDecisions: true, canSubmitVerdict: false } },
        contentArtifact: projectArtifactBoundaryReadRow(createPlainArtifactHttpFixture(artifact, 'alice')),
      });
      if (pathname === '/v1/reviews/comments')
        return Response.json({
          items: (decision === 'other-review' ? [opened] : [first, opened]).map(storePlainReviewCommentFixture),
          cursor: null,
        });
      return Response.json({}, { status: 404 });
    },
  });
  const artifact: Extract<DecryptedArtifact, { isDecrypted: true }> = {
    id: reviewId,
    sourceServerId: fixture.scope.serverId,
    title: 'Pushed finding',
    isDecrypted: true,
    header: { kind: 'review.v1', v: 1, reviewId, title: 'Pushed finding' },
    body: JSON.stringify({
      v: 1,
      rounds: [
        {
          ordinal: 1,
          state: 'completed',
          startedAt: 1,
          finishedAt: 2,
          reviewerIds: ['step-2-reviewer-1', 'step-2-reviewer-2'],
          reviewerOutcomes: [
            { reviewerId: 'step-2-reviewer-1', runId: 'verify-1', outcome: 'completed', displayName: 'Codex' },
            { reviewerId: 'step-2-reviewer-2', runId: 'verify-2', outcome: 'completed', displayName: 'Claude' },
          ],
          runs: [],
        },
        { ordinal: 2, state: 'completed', startedAt: 3, finishedAt: 4, reviewerIds: ['reviewer'], runs: [] },
      ],
    }),
    ownerAccountId: 'alice',
    access: 'owner',
    storageMode: 'plain',
    headerVersion: 1,
    bodyVersion: 1,
    seq: 1,
    createdAt: 1,
    updatedAt: 1,
  };
  fixture.artifacts.replaceStoredRow(
    createPlainArtifactHttpFixture(artifact, 'alice'),
  );
  const { PageHeader } = await import('@/components/ui/layout/PageHeader');
  const { t } = await import('@/text');
  const screen = await fixture.render(
    <ReviewDetailHost
      artifact={artifact}
      bodyState="ready"
      onRetry={() => {}}
      focusThreadId={decision === 'list' ? undefined : 'opened-root'}
      roundOrdinal={decision === 'round' ? 2 : 1}
    />,
  );
  try {
    if (decision === 'list') {
      await vi.waitFor(() => expect(screen.getTextContent()).toContain(t('reviewWalkthrough.detail.checkerVerdict.fix')));
      expect(screen.getTextContent()).not.toContain('Checkers differ');
      await screen.pressByTestIdAsync('review-findings:filter:checker-ignore');
      expect(screen.getTextContent()).toContain(first.finding!.title);
      expect(screen.getTextContent()).not.toContain(opened.finding!.title);
      await screen.pressByTestIdAsync('review-findings:select-mode');
      await screen.pressByTestIdAsync(`review-findings:select:${first.id}`);
      expect(screen.findHostByTestId('review-detail:bulk:reject')).not.toBeNull();
      return;
    }
    await vi.waitFor(() =>
      expect(
        screen.findHostByTestId('review-detail:finding-page'),
      ).not.toBeNull(),
    );
    const duplicateLink = `review-finding:duplicate:${duplicateId}`;
    if (decision === 'self' || decision === 'other-review') {
      expect(screen.getTextContent()).toContain(t('reviewWalkthrough.detail.checkerDuplicate'));
      expect(screen.findHostByTestId(duplicateLink)).toBeNull();
      return;
    }
    expect(screen.findHostByTestId(duplicateLink)).not.toBeNull();
    if (decision === 'round') {
      const { router } = await import('expo-router');
      vi.mocked(router.push).mockClear();
      await screen.pressByTestIdAsync(duplicateLink);
      expect(router.push).toHaveBeenCalledExactlyOnceWith(
        `/reviews/${reviewId}?thread=${first.id}&serverId=${encodeURIComponent(fixture.scope.serverId)}&roundOrdinal=2`,
      );
      return;
    }
    const header = screen.findByType(PageHeader);
    // The finding is the page's title; the Review's own title is not repeated over it.
    expect(header.props.title).toBe('Effect re-subscribes every `render`');
    // It is read whole where it is decided on, its code words as code.
    const heading = header.findAll(node => typeof node.type === 'string' && node.props['aria-level'] === 1)[0]!;
    expect(heading.props.numberOfLines).toBeUndefined();
    expect(screen.getTextContent()).not.toContain('`render`');
    expect(header.props.kicker).toContain(
      t('reviewWalkthrough.detail.findingPosition', { index: 2, total: 2 }),
    );
    // Its decision waits in the one bottom bar, the persisted decision chosen.
    expect(
      screen.findHostByTestId('review-detail:decision-bar'),
    ).not.toBeNull();
    expect(
      screen.findHostByTestId('review-detail:decision:accept')?.props
        .accessibilityState.checked,
    ).toBe(decision === 'accept');
    expect(
      screen.findHostByTestId('review-detail:decision:reject')?.props
        .accessibilityState.checked,
    ).toBe(false);
    // The page header is available before its lazy body finishes loading.
    await vi.waitFor(() => expect(screen.getTextContent()).toContain('Reproduced after opening Settings.'));
    const rendered = screen.getTextContent();
    const fix = rendered.indexOf('Reproduced after opening Settings.');
    const ignore = rendered.indexOf('Unreachable after the guard.');
    expect(fix).toBeGreaterThan(-1);
    expect(ignore).toBeGreaterThan(fix);
    expect(rendered).toContain('Codex');
    expect(rendered).toContain('Claude');
    expect(rendered).toContain('OpenCode');
    expect(rendered).toContain('Also reproduced in the Session.');
    expect(screen.findHostByTestId('review-finding-suggestion-guidance') !== null).toBe(decision === 'undecided');
  } finally {
    await screen.unmount();
  }
});

it.each([390, 1440])('opens the exact finding decision history at %d px', async windowWidth => {
  width = windowWidth;
  const reviewId = `finding-history-${width}`;
  const root = (id: string, title: string, findingIdentity: string) => {
    let stored = storePlainReviewCommentFixture(buildReviewCommentFixture({
      id, reviewId, accountId: 'alice', roundOrdinal: 1, findingIdentity,
      finding: { id, title, summary: title, severity: 'high', category: 'correctness' },
    }));
    for (const [decision, userId, now] of [['reject', 'bob', 10], ['accept', 'alice', 20]] as const) {
      const opened = openStoredReviewCommentV1({ mode: 'plain', stored });
      if (opened.status !== 'available') throw new Error('Review finding could not be opened');
      const input = buildReviewTriageTransitionRequestV1({
        comment: opened.comment, decision, clientMutationId: `${id}-${decision}`,
      });
      const mutation = projectReviewCommentStructuralMutationV1('reviews.comments.transition', input);
      const prepared = deriveReviewCommentStructuralMutationV1({
        mutation, accountId: 'alice', actor: { kind: 'user', userId }, current: [stored.structural],
        runtime: { now: () => now, createId: prefix => `${prefix}-${id}-${decision}` },
      }).records[0]!;
      const sensitive = applyReviewCommentPreparedSensitiveMutationV1({
        mutation, input, prepared, previous: opened.comment,
      });
      stored = { v: 1, structural: prepared.structural, sensitiveEnvelope: sealReviewCommentSensitiveEnvelopeV1({
        mode: 'plain', structural: prepared.structural, sensitive,
      }) };
    }
    return stored;
  };
  const findings = [root('opened-history', 'Reconnect failure', 'a'.repeat(64)), root('other-history', 'Unrelated finding', 'b'.repeat(64))];
  fixture = await createSessionFilesViewFixture({ serverUrl: `https://${reviewId}.test`, request: async url => {
    if (new URL(String(url)).pathname === '/v1/reviews/comments') {
      return Response.json({ items: findings, cursor: null });
    }
    return Response.json({}, { status: 404 });
  } });
  const artifact: DecryptedArtifact = { id: reviewId, sourceServerId: fixture.scope.serverId, title: 'Finding history', isDecrypted: true,
    header: { kind: 'review.v1', v: 1, reviewId, title: 'Finding history' },
    body: JSON.stringify({ v: 1, rounds: [{ ordinal: 1, state: 'completed', startedAt: 1, finishedAt: 2, reviewerIds: [], runs: [] }] }),
    ownerAccountId: 'alice', access: 'owner', storageMode: 'plain', headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 };
  fixture.artifacts.replaceStoredRow(createPlainArtifactHttpFixture(artifact, 'alice'));
  const screen = await fixture.render(<ReviewDetailHost artifact={artifact} bodyState="ready" onRetry={() => {}}
    focusThreadId={findings[0]!.structural.id} />);
  try {
    const trigger = 'review-finding-decision-history:opened-history';
    const oldDecision = 'review-activity:transition:review-comment-transition-opened-history-reject';
    await vi.waitFor(() => expect(screen.getTextContent()).toContain('Reconnect failure'));
    await vi.waitFor(() => expect(screen.findHostByTestId(trigger)).not.toBeNull());
    expect(screen.findHostByTestId('review-detail:finding-page') !== null).toBe(windowWidth === 390);
    expect(screen.findHostByTestId(oldDecision)).toBeNull();
    await screen.pressByTestIdAsync(trigger);
    await vi.waitFor(() => expect(screen.findHostByTestId(oldDecision)).not.toBeNull());
    expect(screen.findHostByTestId('review-activity:transition:review-comment-transition-opened-history-accept')).not.toBeNull();
    expect(screen.findHostByTestId('review-activity:transition:review-comment-transition-other-history-reject')).toBeNull();
    // The finding's own title stands above its history, so no line repeats it.
    const { t } = await import('@/text');
    const said = (testID: string) => screen.findAllByTestId(testID).flatMap(node => collectNodeText(node)).join('');
    expect(said(oldDecision)).toContain(t('reviewWalkthrough.detail.findingDecided', { decision: t('session.reviewFindings.status.reject') }));
    expect(said(oldDecision)).not.toContain('Reconnect failure');
    await screen.pressByTestIdAsync(trigger);
    expect(screen.findHostByTestId(oldDecision)).toBeNull();
  } finally { await screen.unmount(); }
});

it('shows the Action refusal when Create task is selected from a pushed finding', async () => {
  const reviewId = 'pushed-finding-review';
  const first = buildReviewCommentFixture({
    id: 'first-root',
    threadId: 'first-root',
    reviewId,
    accountId: 'alice',
    state: 'open',
    roundOrdinal: 1,
    findingIdentity: 'a'.repeat(64),
    finding: {
      id: 'first-finding',
      title: 'Settings modal remounts',
      summary: 'Remounts on every tab',
      severity: 'blocker',
      category: 'correctness',
    },
  });
  const opened = buildReviewCommentFixture({
    id: 'opened-root',
    threadId: 'opened-root',
    reviewId,
    accountId: 'alice',
    state: 'open',
    reviewTriageStatus: 'accept',
    roundOrdinal: 1,
    findingIdentity: 'b'.repeat(64),
    finding: {
      id: 'opened-finding',
      title: 'Effect re-subscribes every render',
      summary: 'No dependency list',
      severity: 'high',
      category: 'correctness',
    },
  });
  fixture = await createSessionFilesViewFixture({
    serverUrl: 'https://pushed-finding-review.test',
    request: async (url) => {
      if (new URL(String(url)).pathname === '/v1/reviews/comments')
        return Response.json({
          items: [first, opened].map(storePlainReviewCommentFixture),
          cursor: null,
        });
      return Response.json({}, { status: 404 });
    },
  });
  const artifact: DecryptedArtifact = {
    id: reviewId,
    sourceServerId: fixture.scope.serverId,
    title: 'Pushed finding',
    isDecrypted: true,
    header: { kind: 'review.v1', v: 1, reviewId, title: 'Pushed finding' },
    body: JSON.stringify({
      v: 1,
      rounds: [
        {
          ordinal: 1,
          state: 'completed',
          startedAt: 1,
          finishedAt: 2,
          reviewerIds: [],
          runs: [],
        },
      ],
    }),
    ownerAccountId: 'alice',
    access: 'owner',
    storageMode: 'plain',
    headerVersion: 1,
    bodyVersion: 1,
    seq: 1,
    createdAt: 1,
    updatedAt: 1,
  };
  fixture.artifacts.replaceStoredRow(
    createPlainArtifactHttpFixture(artifact, 'alice'),
  );
  const { DropdownMenu } = await import('@/components/ui/forms/dropdown/DropdownMenu');
  const { t } = await import('@/text');
  const screen = await fixture.render(
    <ReviewDetailHost
      artifact={artifact}
      bodyState="ready"
      onRetry={() => {}}
      focusThreadId="opened-root"
    />,
  );
  try {
    await vi.waitFor(() =>
      expect(
        screen.findHostByTestId('review-detail:finding-page'),
      ).not.toBeNull(),
    );
    const taskTestID = 'review-detail:decision:create-task';
    const menu = screen.tree.root.findAllByType(DropdownMenu).find(node =>
      node.props.items.some((item: { testID?: string }) => item.testID === taskTestID));
    expect(menu).toBeDefined();
    const item = menu!.props.items.find((entry: { testID?: string }) => entry.testID === taskTestID);
    expect(item).toBeDefined();
    const { act } = await import('react-test-renderer');
    // No Triage installation is advertised through the Account transport fixture.
    // Select the actual menu item and let the mounted host dispatch and settle.
    const before = screen.getTextContent();
    await act(async () => { menu!.props.onSelect(item!.id); });
    await vi.waitFor(() => {
      const text = screen.getTextContent();
      expect(text).not.toBe(before);
      expect(text).toContain(t('common.error'));
    });
  } finally {
    await screen.unmount();
  }
});

it('heads a pushed fixed finding as Fixed under "Review" in the bar, names its reviewer, and says its title and fix once', async () => {
  const reviewId = 'pushed-fixed-review';
  const title = 'Effect re-subscribes every render';
  const suggestion = 'Keep the subscription in a ref';
  const opened = buildReviewCommentFixture({
    id: 'fixed-root',
    threadId: 'fixed-root',
    reviewId,
    accountId: 'alice',
    state: 'resolved',
    reviewTriageStatus: 'accept',
    roundOrdinal: 1,
    findingIdentity: 'c'.repeat(64),
    appearances: [{ roundOrdinal: 1, runId: 'run-1', reviewerId: 'step-1-reviewer-1' }],
    // The fix Session resolved it with the commit that fixed it.
    transitions: [{ transitionId: 'fixed-resolve', fromState: 'open', toState: 'resolved', transitionedAt: 2,
      transitionedBy: { kind: 'user', userId: 'alice' }, serverRevision: 2,
      evidence: [{ kind: 'commit', sha: 'a5c09e2b7f0d4c1e9a8b6c5d4e3f2a1b0c9d8e7f' }] }],
    // The first body is the reviewer's finding written out (title, summary, fix); its fields already say it.
    body: [title, 'No dependency list', suggestion].join('\n\n'),
    bodyVersion: 1,
    finding: {
      id: 'fixed-finding',
      title,
      summary: 'No dependency list',
      suggestion,
      severity: 'high',
      category: 'correctness',
    },
  });
  fixture = await createSessionFilesViewFixture({
    serverUrl: 'https://pushed-fixed-review.test',
    request: async (url) => {
      if (new URL(String(url)).pathname === '/v1/reviews/comments')
        return Response.json({ items: [storePlainReviewCommentFixture(opened)], cursor: null });
      return Response.json({}, { status: 404 });
    },
  });
  const artifact: DecryptedArtifact = {
    id: reviewId,
    sourceServerId: fixture.scope.serverId,
    title: 'Pushed fixed finding',
    isDecrypted: true,
    header: { kind: 'review.v1', v: 1, reviewId, title: 'Pushed fixed finding' },
    body: JSON.stringify({ v: 1, rounds: [{ ordinal: 1, state: 'completed', startedAt: 1, finishedAt: 2,
      reviewerIds: ['step-1-reviewer-1'], runs: [] }] }),
    ownerAccountId: 'alice',
    access: 'owner',
    storageMode: 'plain',
    headerVersion: 1,
    bodyVersion: 1,
    seq: 1,
    createdAt: 1,
    updatedAt: 1,
  };
  fixture.artifacts.replaceStoredRow(createPlainArtifactHttpFixture(artifact, 'alice'));
  const { PageHeader } = await import('@/components/ui/layout/PageHeader');
  const { t } = await import('@/text');
  const screen = await fixture.render(
    <ReviewDetailHost artifact={artifact} bodyState="ready" onRetry={() => {}} focusThreadId="fixed-root" />,
  );
  try {
    await vi.waitFor(() => expect(screen.findHostByTestId('review-detail:finding-page')).not.toBeNull());
    const header = screen.findByType(PageHeader);
    // The bar above names where Back goes, not the generic Artifacts destination.
    expect(header.props.navigationTitle).toBe(t('detailsSurface.review.title'));
    // A fixed finding says so on its own page, as its row does; nothing is left to decide.
    expect(header.props.meta.map((fact: { text: string }) => fact.text)).toContain(t('reviewWalkthrough.detail.fixedIn', { sha: 'a5c09e2' }));
    expect(screen.findHostByTestId('review-detail:decision-bar')).toBeNull();
    const text = screen.getTextContent();
    // The reviewer reads by its name or "Reviewer 1", never its positional id.
    expect(text).toContain(t('runPage.review.foundIt', { reviewer: t('reviewWalkthrough.detail.reviewerRun', { count: 1 }) }));
    expect(text).not.toContain('step-1-reviewer-1');
    // The title is the page's; the body does not open with it again, and the fix is said once.
    expect(text.split(title)).toHaveLength(2);
    expect(text.split(suggestion)).toHaveLength(2);
  } finally {
    await screen.unmount();
  }
});

it('gives the phone finding page its own bottom: the decision bar folds the tab bar and the page follows the keyboard', async () => {
  // Plan 04 C merged B: a phone pushes the finding with a pinned decision bar and safe-area/keyboard handling; DESIGN.md
  // "a page with its own bottom bar folds the tab bar".
  const { usePageBarFoldsChrome } = await import('@/components/navigation/mobile/chrome/pageBarChromeFold');
  let folds: boolean | null = null;
  function TabBarProbe() {
    folds = usePageBarFoldsChrome();
    return null;
  }
  const reviewId = 'phone-bottom-review';
  const root = buildReviewCommentFixture({ id: 'phone-bottom-root', threadId: 'phone-bottom-root', reviewId,
    accountId: 'alice', state: 'open', roundOrdinal: 1, findingIdentity: 'e'.repeat(64),
    finding: { id: 'phone-bottom-finding', title: 'Totals drop repeated values', summary: 'Sums a set', severity: 'high', category: 'correctness' } });
  fixture = await createSessionFilesViewFixture({ serverUrl: `https://${reviewId}.test`, request: async url => {
    if (new URL(String(url)).pathname === '/v1/reviews/comments') return Response.json({ items: [storePlainReviewCommentFixture(root)], cursor: null });
    return Response.json({}, { status: 404 });
  } });
  const artifact: DecryptedArtifact = { id: reviewId, sourceServerId: fixture.scope.serverId, title: 'Phone bottom', isDecrypted: true,
    header: { kind: 'review.v1', v: 1, reviewId, title: 'Phone bottom' },
    body: JSON.stringify({ v: 1, rounds: [{ ordinal: 1, state: 'completed', startedAt: 1, finishedAt: 2, reviewerIds: [], runs: [] }] }),
    ownerAccountId: 'alice', access: 'owner', storageMode: 'plain', headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 };
  fixture.artifacts.replaceStoredRow(createPlainArtifactHttpFixture(artifact, 'alice'));
  const { KeyboardAwareScrollView } = await import('@/components/ui/keyboardAvoidance/KeyboardAwareScrollView');
  const screen = await fixture.render(<>
    <ReviewDetailHost artifact={artifact} bodyState="ready" onRetry={() => {}} focusThreadId={root.id} />
    <TabBarProbe />
  </>);
  try {
    await vi.waitFor(() => expect(screen.findHostByTestId('review-detail:decision-bar')).not.toBeNull());
    expect(folds).toBe(true);
    // The clarification field is on this page: its one scroller is the shared keyboard owner's.
    expect(screen.findAllByType(KeyboardAwareScrollView as never)).toHaveLength(1);
  } finally {
    await screen.unmount();
  }
});

it('opens a finding on its own phone page at the Home its Review belongs to', async () => {
  const { ReviewDetailView } = await import('./ReviewDetailView');
  const { router } = await import('expo-router');
  const reviewId = 'phone-home-review';
  const root = buildReviewCommentFixture({ id: 'phone-home-root', threadId: 'phone-home-root', reviewId,
    accountId: 'alice', state: 'open', roundOrdinal: 1, findingIdentity: 'f'.repeat(64),
    finding: { id: 'phone-home-finding', title: 'Totals drop repeated values', summary: 'Sums a set', severity: 'high', category: 'correctness' } });
  const later = { ...root, id: 'later-root', threadId: 'later-root', roundOrdinal: 2, findingIdentity: 'a'.repeat(64) };
  fixture = await createSessionFilesViewFixture({ serverUrl: `https://${reviewId}.test`, request: async url => {
    const path = new URL(String(url)).pathname;
    if (path === '/v1/reviews/comments') return Response.json({ items: [root, later].map(storePlainReviewCommentFixture), cursor: null });
    if (path === '/v1/reviews/get') return Response.json({ review: { reviewId, projectSourceId: null, workflowId: null,
      subjectKind: 'repository', sourceKind: 'direct', state: 'completed', currentRoundOrdinal: 2, startedAt: 1, finishedAt: 4,
      createdAt: 1, updatedAt: 4, counts: { total: 2, needsDecision: 2 } },
      human: { reviewId, roundOrdinal: 2, requests: [], verdicts: [], needsYou: { reviewId, roundOrdinal: 2, reason: 'review_needs_you',
        needsYou: false, requestedVerdict: false, pendingDecisions: false, canSubmitVerdict: true } } });
    if (path === `/v1/reviews/comments/${root.id}`) return Response.json({ comment: storePlainReviewCommentFixture(root) });
    return Response.json({}, { status: 404 });
  } });
  const artifact: DecryptedArtifact = { id: reviewId, sourceServerId: fixture.scope.serverId, title: 'Phone Home', isDecrypted: true,
    header: { kind: 'review.v1', v: 1, reviewId, title: 'Phone Home' },
    body: JSON.stringify({ v: 1, rounds: [{ ordinal: 1, state: 'completed', startedAt: 1, finishedAt: 2, reviewerIds: [], runs: [] },
      { ordinal: 2, state: 'completed', startedAt: 3, finishedAt: 4, reviewerIds: [], runs: [] }] }),
    ownerAccountId: 'alice', access: 'owner', storageMode: 'plain', headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 };
  fixture.artifacts.replaceStoredRow(createPlainArtifactHttpFixture(artifact, 'alice'));
  const { ReviewFindingRow } = await import('@/components/sessions/reviews/findings/ReviewFindingRow');
  const screen = await fixture.render(<ReviewDetailHost artifact={artifact} bodyState="ready" onRetry={() => {}} />);
  try {
    expect(screen.findByType(ReviewDetailView).props.selectedRound).toBe(2);
    await act(async () => screen.findByType(ReviewDetailView).props.onSelectRound(1));
    await vi.waitFor(() => expect(screen.findHostByTestId(`review-finding:${root.id}`)).not.toBeNull());
    vi.mocked(router.push).mockClear();
    await act(async () => { screen.findAllByType(ReviewFindingRow).find(row => row.props.rowId === root.id)!.props.onToggleExpanded(root.id); });
    expect(router.push).toHaveBeenCalledExactlyOnceWith(
      `/reviews/${reviewId}?thread=${root.id}&serverId=${encodeURIComponent(fixture.scope.serverId)}&roundOrdinal=1`);
  } finally { await screen.unmount(); }
  const link = String(vi.mocked(router.push).mock.calls[0]?.[0]);
  const { ReviewDetailRoute } = await import('@/app/(app)/reviews/[id]');
  const params = new URL(link, 'https://link.test').searchParams;
  router.setParams({ id: reviewId, ...Object.fromEntries(params) });
  const opened = await fixture.render(<ReviewDetailRoute />);
  try {
    await vi.waitFor(() => expect(opened.findHostByTestId('review-detail:finding-page'), opened.getTextContent()).not.toBeNull());
    expect(opened.getTextContent()).toContain(root.finding!.title);
  } finally {
    await opened.unmount();
    router.setParams({ id: undefined, thread: undefined, serverId: undefined, roundOrdinal: undefined });
  }
});

it('loads three cursor pages for 450 findings while applying a pushed revision', async () => {
  const reviewId = 'progressive-findings';
  const rows = Array.from({ length: 450 }, (_, index) => buildReviewCommentFixture({
    id: `row-${index}`, accountId: 'alice', reviewId, roundOrdinal: 1, findingIdentity: index.toString(16).padStart(64, '0'),
    finding: { id: `finding-${index}`, title: `Finding ${index}`, summary: 'A review finding',
      severity: index === 449 ? 'high' : 'low', category: 'correctness' },
  }));
  const pages: (string | null)[] = [];
  const third = createDeferred<void>();
  let targeted = 0;
  fixture = await createSessionFilesViewFixture({ serverUrl: `https://${reviewId}.test`, request: async url => {
    const { pathname, searchParams } = new URL(String(url));
    if (pathname === '/v1/reviews/comments/row-0') {
      targeted += 1;
      return Response.json({ comment: storePlainReviewCommentFixture({ ...rows[0]!, serverRevision: 2, reviewTriageStatus: 'accept' }) });
    }
    if (pathname !== '/v1/reviews/comments') return Response.json({}, { status: 404 });
    const cursor = searchParams.get('cursor');
    pages.push(cursor);
    const offset = Number(cursor ?? 0);
    if (offset === 400) await third.promise;
    return Response.json({ items: rows.slice(offset, offset + 200).map(storePlainReviewCommentFixture),
      cursor: offset < 400 ? String(offset + 200) : null });
  } });
  const artifact: DecryptedArtifact = { id: reviewId, sourceServerId: fixture.scope.serverId, title: 'Progressive findings', isDecrypted: true,
    header: { kind: 'review.v1', v: 1, reviewId, title: 'Progressive findings' },
    body: JSON.stringify({ v: 1, rounds: [{ ordinal: 1, state: 'completed', startedAt: 1, finishedAt: 2, reviewerIds: [], runs: [] }] }),
    ownerAccountId: 'alice', access: 'owner', storageMode: 'plain', headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 };
  fixture.artifacts.replaceStoredRow(createPlainArtifactHttpFixture(artifact, 'alice'));
  const { publishHomeAccountChange } = await import('@/sync/runtime/orchestration/homeAccountChange');
  const { SegmentedTabBar } = await import('@/components/ui/navigation/SegmentedTabBar');
  const { List } = await import('@happier-dev/plugin-ui/components');
  const screen = await fixture.render(<ReviewDetailHost artifact={artifact} bodyState="ready" onRetry={() => {}} />);
  const findTabs = () => screen.findAllByType(SegmentedTabBar)
    .find(node => node.props.testIDPrefix === 'review-findings:filters')?.props.tabs;
  try {
    await vi.waitFor(() => expect(pages).toEqual([null, '200', '400']));
    expect(findTabs()).toEqual(expect.arrayContaining([expect.objectContaining({ id: 'all' })]));
    expect(findTabs().find((tab: { id: string }) => tab.id === 'all').count).toBeUndefined();
    await act(async () => publishHomeAccountChange(fixture!.scope.serverId, [reviewId], { changeKinds: ['artifact'],
      artifactKinds: ['review.v1'], feedPageConsumed: true, reviewCommentChanges: [{ reviewId, commentId: 'row-0', serverRevision: 2, state: 'open' }] }));
    await vi.waitFor(() => expect(targeted).toBe(1));
    third.resolve();
    await vi.waitFor(() => expect(findTabs()).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'all', count: '450' }), expect.objectContaining({ id: 'accept', count: '1' }),
    ])));
    const list = screen.findAllByType(List).find(node =>
      node.props.sections?.reduce((total: number, section: { data: unknown[] }) => total + section.data.length, 0) === 450);
    expect(list?.props.sections[0].data[0]).toMatchObject({ rowId: 'row-449', severity: 'high' });
    const store = list?.props.selection.multiple.store;
    await act(async () => store.selectAllVisible());
    expect(store.getSnapshot().selectedKeys.size).toBe(450);
    expect(pages).toEqual([null, '200', '400']);
  } finally { third.resolve(); await screen.unmount(); }
}, 30_000);

it.each([
  ['opens it on a phone', 390, 'found'],
  ['opens it in a wide window', 1440, 'found'],
  ['never opens a finding of another Review', 390, 'foreign'],
] as const)('reads a linked finding beyond the first page once: %s', async (_name, windowWidth, answer) => {
  width = windowWidth;
  const reviewId = `linked-finding-${answer}-${windowWidth}`;
  const finding = (id: string, title: string, owner = reviewId) => storePlainReviewCommentFixture(buildReviewCommentFixture({
    id, threadId: id, reviewId: owner, accountId: 'alice', state: 'open', roundOrdinal: 1,
    findingIdentity: (id === 'first-page' ? 'a' : 'b').repeat(64),
    finding: { id, title, summary: `${title} summary`, severity: 'high', category: 'correctness' } }));
  const reads: string[] = [];
  fixture = await createSessionFilesViewFixture({ serverUrl: `https://${reviewId}.test`, request: async url => {
    const { pathname, searchParams } = new URL(String(url));
    if (pathname.startsWith('/v1/reviews/comments')) reads.push(`${pathname}?reviewId=${searchParams.get('reviewId')}&cursor=${searchParams.get('cursor')}`);
    if (pathname === '/v1/reviews/comments') return Response.json({ items: [finding('first-page', 'Listed finding')], cursor: 'page-2' });
    if (pathname === '/v1/reviews/comments/linked') return Response.json({
      comment: finding('linked', 'Linked finding', answer === 'foreign' ? 'another-review' : reviewId) });
    return Response.json({}, { status: 404 });
  } });
  const artifact: DecryptedArtifact = { id: reviewId, sourceServerId: fixture.scope.serverId, title: 'Long Review', isDecrypted: true,
    header: { kind: 'review.v1', v: 1, reviewId, title: 'Long Review' },
    body: JSON.stringify({ v: 1, rounds: [{ ordinal: 1, state: 'completed', startedAt: 1, finishedAt: 2, reviewerIds: [], runs: [] }] }),
    ownerAccountId: 'alice', access: 'owner', storageMode: 'plain', headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 };
  fixture.artifacts.replaceStoredRow(createPlainArtifactHttpFixture(artifact, 'alice'));
  const screen = await fixture.render(<ReviewDetailHost artifact={artifact} bodyState="ready" onRetry={() => {}} focusThreadId="linked" />);
  const { t } = await import('@/text');
  try {
    if (answer === 'found') {
      await vi.waitFor(() => expect(screen.getTextContent()).toContain('Linked finding summary'));
      expect(screen.findHostByTestId('review-detail:finding-page') !== null).toBe(windowWidth === 390);
      // Findings not loaded yet have no known place or total.
      expect(screen.getTextContent()).not.toContain(t('reviewWalkthrough.detail.findingPosition', { index: 2, total: 2 }));
    } else {
      await vi.waitFor(() => expect(reads.some(read => read.startsWith('/v1/reviews/comments/linked'))).toBe(true));
      await vi.waitFor(() => expect(screen.getTextContent()).toContain('Listed finding'));
      expect(screen.getTextContent()).not.toContain('Linked finding');
      expect(screen.findHostByTestId('review-detail:finding-page')).toBeNull();
    }
    // The first page and the finding itself: later pages wait until the person asks for them.
    expect([...new Set(reads)]).toEqual([`/v1/reviews/comments?reviewId=${reviewId}&cursor=null`,
      `/v1/reviews/comments/linked?reviewId=${reviewId}&cursor=null`]);
  } finally { await screen.unmount(); }
});
