import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, expect, it, vi } from 'vitest';
import {
  ReviewCommentCommitMutationRequestV1Schema,
  ReviewCommentPrepareMutationRequestV1Schema,
  deriveReviewCommentStructuralMutationV1,
} from '@happier-dev/protocol/reviews/comments/mutation';
import type { StoredReviewCommentV1 } from '@happier-dev/protocol/reviews/comments/content';
import { standardCleanup } from '@/dev/testkit';
import { t } from '@/text';
import { publishHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';
import type { DecryptedArtifact } from '@/sync/domains/artifacts/artifactTypes';
import {
  createSessionFilesViewFixture,
  installSessionFilesViewBoundaries,
  prepareSessionFilesViewTestkit,
} from '@/components/sessions/files/views/sessionFilesViewTestkit';
import { buildReviewCommentFixture, storePlainReviewCommentFixture } from '@/dev/testkit/fixtures/reviewComments';
import { createPlainArtifactHttpFixture } from '@/dev/testkit/harness/artifactStoreBoundary';

installSessionFilesViewBoundaries({
  platformOS: 'web',
  reactNativeOverrides: { useWindowDimensions: () => ({ width: 390, height: 844, scale: 2, fontScale: 1 }) },
});
await prepareSessionFilesViewTestkit();
const { ReviewDetailHost } = await import('@/components/reviews/detail/ReviewDetailHost');
await import('@/components/reviews/finding/ReviewFindingBody');
let fixture: Awaited<ReturnType<typeof createSessionFilesViewFixture>> | undefined;
afterEach(async () => {
  standardCleanup();
  await fixture?.dispose();
  fixture = undefined;
});

const FINDINGS = [
  ['blocker-one', 'blocker', 'The parcel goes to the wrong city'],
  ['blocker-two', 'blocker', 'Swedish customers cannot pay'],
  ['should-one', 'high', 'The message stays English'],
  ['small-one', 'nit', 'Two words for one thing'],
  ['small-two', 'nit', 'A name is too long'],
] as const;

/** The Home's side of a Review: it keeps the decisions it was sent, so a reopened Review reads them back. */
async function openReview(reviewId: string, withSecondRound = false) {
  const findings = FINDINGS.map(([id, severity, title], index) =>
    buildReviewCommentFixture({ id, threadId: id, reviewId, accountId: 'alice', state: 'open', roundOrdinal: 1, findingIdentity: String(index + 1).repeat(64),
      workspace: { machineId: 'm1', path: '/repo/current' },
      finding: { id: `finding-${id}`, title, summary: `Why ${title}`, severity, category: 'correctness', filePath: 'src/shop.ts', startLine: 9 } }));
  const stored = new Map<string, StoredReviewCommentV1>(findings.map(comment => [comment.id, storePlainReviewCommentFixture(comment)]));
  if (withSecondRound) {
    const id = 'other-round';
    stored.set(id, storePlainReviewCommentFixture(buildReviewCommentFixture({
      id, threadId: id, reviewId, accountId: 'alice', state: 'open', roundOrdinal: 2, reviewTriageStatus: 'accept',
      findingIdentity: 'a'.repeat(64), workspace: { machineId: 'm1', path: '/repo/other' },
      finding: { id, title: 'The other round has its own correction', summary: 'Only round two', severity: 'high', category: 'correctness', filePath: 'src/shop.ts' },
    })));
  }
  let prepared: ReturnType<typeof deriveReviewCommentStructuralMutationV1>['records'] = [];
  let saves = 0;
  let made = 0;
  let bulk: { bulkActionId?: string } = {};
  fixture = await createSessionFilesViewFixture({ serverUrl: `https://${reviewId}.test`, request: async (url, init) => {
    const requestUrl = new URL(String(url));
    const path = requestUrl.pathname;
    if (path === '/v1/reviews/comments') {
      const selected = requestUrl.searchParams.get('commentIds');
      const ids: string[] | null = selected ? JSON.parse(selected) : null;
      return Response.json({ items: [...stored.values()].filter(item => !ids || ids.includes(item.structural.id)), cursor: null });
    }
    if (path.startsWith('/v1/reviews/comments/') && init?.method !== 'POST') {
      const comment = stored.get(decodeURIComponent(path.split('/').at(-1)!));
      return comment ? Response.json({ comment }) : Response.json({}, { status: 404 });
    }
    if (path.endsWith('/mutations/prepare')) {
      const request = ReviewCommentPrepareMutationRequestV1Schema.parse(JSON.parse(String(init?.body)));
      const { mutation } = request;
      const ids = mutation.actionId === 'reviews.comments.bulkTransition' ? mutation.input.commentIds
        : 'commentId' in mutation.input ? [mutation.input.commentId] : [];
      const current = ids.map(id => stored.get(id)!);
      const now = ++saves;
      bulk = mutation.actionId === 'reviews.comments.bulkTransition' ? { bulkActionId: `bulk-${now}` } : {};
      prepared = deriveReviewCommentStructuralMutationV1({ mutation, accountId: 'alice', actor: { kind: 'user', userId: 'alice' },
        current: current.map(item => item.structural), runtime: { now: () => now, createId: prefix => `${prefix}-${now}-${++made}` } })
        .records.map(record => {
          const previous = stored.get(record.structural.id)!;
          return { ...record, previous: { structural: previous.structural,
            source: { v: 1 as const, layout: 'canonical_v1' as const, envelope: previous.sensitiveEnvelope } } };
        });
      return Response.json({ v: 1, receipt: 'receipt', request, records: prepared, replayed: false, failed: [], ...bulk });
    }
    if (path.endsWith('/mutations/commit')) {
      const { records } = ReviewCommentCommitMutationRequestV1Schema.parse(JSON.parse(String(init?.body)));
      const comments = records.map(record => ({ v: 1 as const, sensitiveEnvelope: record.sensitiveEnvelope,
        structural: prepared.find(item => item.structural.id === record.commentId)!.structural }));
      for (const comment of comments) stored.set(comment.structural.id, comment);
      return Response.json({ v: 1, comments, replayed: false, failed: [], ...bulk });
    }
    return Response.json({}, { status: 404 });
  } });
  const artifact: DecryptedArtifact = { id: reviewId, sourceServerId: fixture.scope.serverId, title: 'Checkout for Norway', isDecrypted: true,
    header: { kind: 'review.v1', v: 1, reviewId, title: 'Checkout for Norway' },
    body: JSON.stringify({ v: 1, rounds: [
      { ordinal: 1, state: 'completed', startedAt: 1, finishedAt: 2, reviewerIds: [], runs: [] },
      ...(withSecondRound ? [{ ordinal: 2, state: 'completed', startedAt: 3, finishedAt: 4, reviewerIds: [], runs: [] }] : []),
    ] }),
    ownerAccountId: 'alice', access: 'owner', storageMode: 'plain', headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 };
  fixture.artifacts.replaceStoredRow(createPlainArtifactHttpFixture(artifact, 'alice'));
  const open = fixture;
  const decision = (id: string) => stored.get(id)!.structural.reviewTriageStatus;
  const pushChangesFromAnotherPerson = async () => {
    const [fixed, rejected] = findings;
    const changed = [
      storePlainReviewCommentFixture({ ...fixed!, state: 'resolved', serverRevision: 2 }),
      storePlainReviewCommentFixture({ ...rejected!, reviewTriageStatus: 'reject', serverRevision: 2,
        transitions: [...rejected!.transitions, { transitionId: 'remote-answer', toState: 'open', reviewTriageStatus: 'reject',
          transitionedAt: 2, transitionedBy: { kind: 'user', userId: 'bob' }, serverRevision: 2 }] }),
      storePlainReviewCommentFixture(buildReviewCommentFixture({
        id: 'arrival', reviewId, accountId: 'alice', state: 'open', roundOrdinal: 1, findingIdentity: 'a'.repeat(64),
        finding: { id: 'arrival', title: 'The cart loses its coupon', summary: 'A new blocker', severity: 'blocker', category: 'correctness' },
      })),
    ];
    for (const comment of changed) stored.set(comment.structural.id, comment);
    await act(async () => publishHomeAccountChange(open.scope.serverId, [reviewId], {
      changeKinds: ['artifact'], artifactKinds: ['review.v1'], feedPageConsumed: true,
      reviewCommentChanges: changed.map(({ structural }) => ({
        reviewId, commentId: structural.id, serverRevision: structural.serverRevision, state: structural.state,
        reviewTriageStatus: structural.reviewTriageStatus,
      })),
    }));
  };
  return { decision, pushChangesFromAnotherPerson, render: (oneByOne: boolean) => open.render(<ReviewDetailHost artifact={artifact} bodyState="ready" onRetry={() => {}} roundOrdinal={1} oneByOne={oneByOne} />) };
}

it('walks the undecided findings, stops after the blockers and goes on there when it is opened again', async () => {
  const review = await openReview('walk-review');
  let screen = await review.render(true);
  await vi.waitFor(() => expect(screen.findHostByTestId('review-one:card:blocker-one')).not.toBeNull());
  // One finding at a time, with the four answers.
  expect(screen.findHostByTestId('review-one:card:blocker-two')).toBeNull();
  for (const answer of ['accept', 'reject', 'defer', 'ask']) expect(screen.findHostByTestId(`review-one:${answer}`)).not.toBeNull();

  await screen.pressByTestIdAsync('review-one:accept');
  await vi.waitFor(() => expect(screen.findHostByTestId('review-one:card:blocker-two')).not.toBeNull());
  await vi.waitFor(() => expect(review.decision('blocker-one')).toBe('accept'));

  // Leaving in the middle keeps the first answer; the next walk starts at the first undecided finding.
  await screen.unmount();
  screen = await review.render(true);
  await vi.waitFor(() => expect(screen.findHostByTestId('review-one:card:blocker-two')).not.toBeNull());
  expect(screen.findHostByTestId('review-one:card:blocker-one')).toBeNull();

  await screen.pressByTestIdAsync('review-one:reject');
  await vi.waitFor(() => expect(screen.findHostByTestId('review-one:stop')).not.toBeNull());
  expect(screen.findHostByTestId('review-one:left:should-one')).not.toBeNull();
  await screen.pressByTestIdAsync('review-one:go-on');
  await vi.waitFor(() => expect(screen.findHostByTestId('review-one:card:should-one')).not.toBeNull());
  await screen.pressByTestIdAsync('review-one:defer');
  // Small remarks stand together as lines, never as cards.
  await vi.waitFor(() => expect(screen.findHostByTestId('review-one:small')).not.toBeNull());
  expect(screen.findHostByTestId('review-one:small:small-two')).not.toBeNull();
  expect(screen.findHostByTestId('review-one:card:small-one')).toBeNull();
  await screen.pressByTestIdAsync('review-one:reject');
  await vi.waitFor(() => expect(screen.findHostByTestId('review-one:last')).not.toBeNull());
  expect(['blocker-two', 'should-one', 'small-one', 'small-two'].map(review.decision)).toEqual(['reject', 'defer', 'reject', 'reject']);
  // Only the finding chosen for a fix goes into the message.
  expect(screen.findHostByTestId('review-one:chosen:blocker-one')).not.toBeNull();
  expect(screen.findHostByTestId('review-one:chosen:blocker-two')).toBeNull();
  await screen.unmount();
});

it('takes back the last answer and shows that finding again', async () => {
  const review = await openReview('walk-undo');
  const screen = await review.render(true);
  await vi.waitFor(() => expect(screen.findHostByTestId('review-one:card:blocker-one')).not.toBeNull());
  await screen.pressByTestIdAsync('review-one:reject');
  await vi.waitFor(() => expect(screen.findHostByTestId('review-one:undo')?.props.accessibilityState?.disabled).toBe(false));
  await screen.pressByTestIdAsync('review-one:undo');
  await vi.waitFor(() => expect(screen.findHostByTestId('review-one:card:blocker-one')).not.toBeNull());
  expect(review.decision('blocker-one')).not.toBe('reject');
  await screen.unmount();
});

it('offers the walk on the findings list', async () => {
  const review = await openReview('walk-entry');
  const screen = await review.render(false);
  await vi.waitFor(() => expect(screen.findHostByTestId('review-findings:one-by-one')).not.toBeNull());
  await screen.unmount();
});

it('previews the chosen findings in their folder when another round has accepted findings', async () => {
  const review = await openReview('walk-round-scope', true);
  const screen = await review.render(true);
  await vi.waitFor(() => expect(screen.findHostByTestId('review-one:card:blocker-one')).not.toBeNull());
  await screen.pressByTestIdAsync('review-one:accept');
  await vi.waitFor(() => expect(screen.findHostByTestId('review-one:card:blocker-two')).not.toBeNull());
  await screen.pressByTestIdAsync('review-one:reject');
  await vi.waitFor(() => expect(screen.findHostByTestId('review-one:stop')).not.toBeNull());
  await screen.pressByTestIdAsync('review-one:later');
  await vi.waitFor(() => expect(screen.findHostByTestId('review-one:message')).not.toBeNull());
  expect(screen.findHostByTestId('review-one:chosen:blocker-one')).not.toBeNull();
  expect(screen.findHostByTestId('review-one:chosen:other-round')).toBeNull();
  expect(screen.getTextContent()).toContain(t('reviewOneByOne.fixesIn', { folder: 'current' }));
  expect(screen.getTextContent()).toContain('/repo/current');
  await screen.unmount();
});

it('can keep walking when the current finding is fixed elsewhere, and only adds new findings by choice', async () => {
  const review = await openReview('walk-live-changes');
  const screen = await review.render(true);
  await vi.waitFor(() => expect(screen.findHostByTestId('review-one:card:blocker-one')).not.toBeNull());
  await review.pushChangesFromAnotherPerson();
  await vi.waitFor(() => expect(screen.findHostByTestId('one-by-one.add-arrived')).not.toBeNull());
  expect(screen.findHostByTestId('review-one:undo')).toBeNull();
  expect(screen.findHostByTestId('review-one:card:arrival')).toBeNull();
  await screen.pressByTestIdAsync('one-by-one.add-arrived');
  expect(screen.findHostByTestId('review-one:go-on')).not.toBeNull();
  await screen.pressByTestIdAsync('review-one:go-on');
  await vi.waitFor(() => expect(screen.findHostByTestId('review-one:card:arrival')).not.toBeNull());
  await screen.pressByTestIdAsync('review-one:reject');
  await vi.waitFor(() => expect(screen.findHostByTestId('review-one:stop')).not.toBeNull());
  await screen.pressByTestIdAsync('review-one:later');
  await vi.waitFor(() => expect(screen.findHostByTestId('review-one:done')).not.toBeNull());
  expect(screen.findHostByTestId('review-one:send')).toBeNull();
  await screen.unmount();
});
