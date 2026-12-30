import * as React from 'react';
import { beforeEach, expect, it, vi } from 'vitest';
import '@/sync/ops/actions/defaultActionExecutor';
import { renderScreen } from '@/dev/testkit';
import {
  createHomeGovernanceHarness,
  installHomeGovernanceBoundaries,
  waitForHomeGovernance,
} from '@/dev/testkit/harness/homeGovernanceHarness';
import { buildReviewCommentFixture, storePlainReviewCommentFixture } from '@/dev/testkit/fixtures/reviewComments';
import { createPlainArtifactHttpFixture } from '@/dev/testkit/harness/artifactStoreBoundary';
import { storage } from '@/sync/domains/state/storage';
import { publishAppliedActiveServerSnapshot } from '@/sync/runtime/orchestration/appliedActiveServerRuntime';
import { t } from '@/text';
import { ApprovalReviewFacts } from './ApprovalReviewFacts';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { ActionApprovalFieldsCard } from './ActionApprovalFieldsCard';
import { describeApprovalActionFields } from './approvalFieldValues';

// Navigation and authenticated HTTP are the boundaries; the Review detail reader and reviewer projection stay real.
vi.mock(
  'expo-router',
  async () =>
    (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({})
      .module,
);
vi.mock('react-native', async () =>
  (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock(),
);
vi.mock('react-native-unistyles', async () =>
  (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock(),
);

await loadSyncSingletonForTests();
const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
const reviewId = 'fix-review';
const review = {
  reviewId,
  projectSourceId: null,
  workflowId: 'fix-workflow',
  workflowRunId: 'fix-run',
  subjectKind: 'repository',
  sourceKind: 'workflow',
  state: 'partial',
  currentRoundOrdinal: 1,
  startedAt: 1,
  finishedAt: 3,
  createdAt: 1,
  updatedAt: 3,
  counts: { total: 2, needsDecision: 0 },
};
const needsYou = {
  reviewId,
  roundOrdinal: 1,
  reason: 'review_needs_you',
  needsYou: false,
  requestedVerdict: false,
  pendingDecisions: false,
  canSubmitVerdict: false,
};
let serverId = '';

function answerReview(state: string) {
  homes.answer(serverId, 'POST /v1/reviews/get', {
    body: {
      review: { ...review, state },
      human: {
        reviewId,
        roundOrdinal: 1,
        requests: [],
        verdicts: [],
        needsYou,
      },
    },
  });
}

function storeRound() {
  homes.artifacts(serverId).replaceStoredRow(
    createPlainArtifactHttpFixture(
      {
        id: reviewId,
        title: 'Security sweep',
        isDecrypted: true,
        header: { kind: 'review.v1', v: 1, reviewId, title: 'Security sweep' },
        body: JSON.stringify({
          v: 1,
          rounds: [
            {
              ordinal: 1,
              state: 'partial',
              startedAt: 1,
              finishedAt: 3,
              reviewerIds: ['first', 'second', 'third'],
              runs: [],
              reviewerOutcomes: [
                {
                  reviewerId: 'first',
                  displayName: 'Claude',
                  outcome: 'completed',
                },
                {
                  reviewerId: 'second',
                  displayName: 'Codex',
                  outcome: 'completed',
                },
                {
                  reviewerId: 'third',
                  displayName: 'Gemini',
                  outcome: 'failed',
                  reason: { run: 'launch_failed' },
                },
              ],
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
        updatedAt: 3,
      },
      'alice',
    ),
  );
}

beforeEach(async () => {
  await homes.reset();
  serverId = await homes.addHome({
    name: 'Fixes',
    serverUrl: 'https://fix-coverage.test',
    accountId: 'alice',
    currentAccount: true,
  });
  publishAppliedActiveServerSnapshot({
    serverId,
    serverUrl: 'https://fix-coverage.test',
    generation: 1,
  });
  storage.getState().activateProfileScope({ serverId, accountId: 'alice' });
  storage.setState({ settingsScope: { serverId, accountId: 'alice' } });
});

const answerComments = (items: readonly Record<string, unknown>[]) => homes.answer(serverId, 'GET /v1/reviews/comments', { body: {
  items: items.map(item => storePlainReviewCommentFixture(buildReviewCommentFixture({ reviewId, accountId: 'alice', ...item } as never))),
  cursor: null,
} });
const finding = (id: string, title: string, over: Record<string, unknown>) => ({ id, findingId: id,
  findingIdentity: id.charCodeAt(0).toString(16).repeat(32), reviewTriageStatus: 'accept',
  finding: { id, title, summary: title, severity: 'low', category: 'style', filePath: `src/${id}.ts`, startLine: 4 }, ...over });

it.each(['page', 'card'] as const)('names what a Fix would apply and what nobody decided yet on the %s', async (anatomy) => {
  answerReview('completed');
  storeRound();
  answerComments([
    finding('a', 'Rename the helper', {}),
    finding('b', 'Not chosen yet', { reviewTriageStatus: undefined }),
    finding('c', 'Fixed already', { state: 'resolved' }),
    finding('d', 'Removed by its author', { reviewTriageStatus: undefined, tombstone: { deletedAt: 2, deletedBy: { kind: 'user', userId: 'alice' }, redacted: true } }),
  ]);
  const actionArgs = { sessionId: 'session-1', reviewId };
  const request = { actionId: 'review.apply' as const, actionArgs, preview: null, status: 'open' as const };
  const screen = await renderScreen(<ActionApprovalFieldsCard anatomy={anatomy} request={request} serverId={serverId}
    presentation={describeApprovalActionFields(request)} />);
  try {
    await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('Rename the helper'));
    expect(screen.getTextContent()).toContain('src/a.ts:4');
    expect(screen.getTextContent()).toContain(t('runPage.review.findings'));
    const text = screen.getTextContent();
    const toDecide = text.indexOf(t('reviewWalkthrough.detail.glanceToDecide', { count: 1 }));
    expect(toDecide).toBeGreaterThan(text.indexOf('Rename the helper'));
    expect(text.indexOf('Not chosen yet')).toBeGreaterThan(toDecide);
    expect(text).toContain(t('reviewWalkthrough.detail.applyChooseFirst', { choice: t('session.reviewFindings.status.accept') }));
    expect(screen.findByTestId('approvals.review-open')).not.toBeNull();
    expect(screen.getTextContent()).not.toContain('Fixed already');
    expect(screen.getTextContent()).not.toContain('Removed by its author');
  } finally { await screen.unmount(); }
});

it('shows a selected finding from the next page of a cold Review approval', async () => {
  answerReview('completed');
  storeRound();
  const storedFinding = (id: string, title: string) =>
    storePlainReviewCommentFixture(buildReviewCommentFixture({ reviewId, accountId: 'alice', ...finding(id, title, {}) } as never));
  homes.answer(serverId, 'GET /v1/reviews/comments', { select: (_input, request) =>
    new URL(request.url).searchParams.has('cursor')
      ? { body: { items: [storedFinding('b', 'Keep the fallback')], cursor: null } }
      : { body: { items: [storedFinding('a', 'Unselected helper')], cursor: 'next-page' } },
  });
  const request = { actionId: 'review.apply' as const, actionArgs: { sessionId: 'session-1', reviewId, commentIds: ['b'] },
    preview: null, status: 'open' as const };
  const screen = await renderScreen(<ActionApprovalFieldsCard anatomy="page" request={request} serverId={serverId}
    presentation={describeApprovalActionFields(request)} />);
  try {
    await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('Keep the fallback'));
    expect(screen.getTextContent()).toContain('src/b.ts:4');
    expect(screen.getTextContent()).not.toContain('Unselected helper');
  } finally { await screen.unmount(); }
});

function facts() {
  return (
    <ApprovalReviewFacts
      actionId="review.apply"
      actionArgs={{ sessionId: 'session-1', reviewId }}
      preview={null}
      serverId={serverId}
      testID="approval"
    />
  );
}

const partialLine = () => [
  t('reviewWalkthrough.detail.reviewersFinishedOf', { count: 2, total: 3 }),
  t('reviewWalkthrough.detail.reviewersDidntFinish', {
    names: 'Gemini',
    count: 1,
  }),
];

// R12 M13: a Fix approved away from the Review card still says which reviewers its findings come from.
it('names the reviewers that did not finish when coverage is partial', async () => {
  answerReview('partial');
  storeRound();
  storage.getState().applyArtifacts([{
    id: reviewId,
    title: 'Security sweep',
    header: { kind: 'review.v1', v: 1, reviewId, title: 'Security sweep' },
    isDecrypted: true,
    headerVersion: 1,
    seq: 1,
    createdAt: 1,
    updatedAt: 1,
  }]);
  const screen = await renderScreen(facts());
  try {
    await waitForHomeGovernance(() =>
      expect(screen.findHostByTestId('approval.review-coverage')).not.toBeNull(),
    );
    for (const part of partialLine())
      expect(screen.getTextContent()).toContain(part);
    await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('Security sweep'));
    expect(screen.getTextContent()).not.toContain(reviewId);
    await screen.pressByTestIdAsync('approvals.technical-details.header');
    expect(screen.getTextContent()).toContain(reviewId);
  } finally {
    await screen.unmount();
  }
});

it('says coverage could not be read when the partial Review body cannot be opened', async () => {
  answerReview('partial');
  const screen = await renderScreen(facts());
  try {
    await waitForHomeGovernance(() =>
      expect(screen.getTextContent()).toContain(
        t('reviewWalkthrough.detail.reviewerCoverageUnavailable'),
      ),
    );
    expect(screen.getTextContent()).not.toContain(partialLine()[0]);
  } finally {
    await screen.unmount();
  }
});

it('adds no line when every reviewer finished', async () => {
  answerReview('completed');
  storeRound();
  const screen = await renderScreen(facts());
  try {
    await waitForHomeGovernance(() =>
      expect(homes.requestsFor('/v1/reviews/get').length).toBeGreaterThan(0),
    );
    expect(screen.findHostByTestId('approval.review-coverage')).toBeNull();
    expect(screen.getTextContent()).not.toContain(
      t('reviewWalkthrough.detail.reviewerCoverageUnavailable'),
    );
  } finally {
    await screen.unmount();
  }
});
