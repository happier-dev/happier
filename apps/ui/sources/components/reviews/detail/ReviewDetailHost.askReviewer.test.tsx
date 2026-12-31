import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, expect, it, vi } from 'vitest';
import { ExecutionRunPublicStateSchema } from '@happier-dev/protocol/execution/runs/responseSchemas';
import type { ReviewFindingsV2 } from '@happier-dev/protocol/messages/structured/reviewFindingsV2';
import { deriveReviewCommentStructuralMutationV1, ReviewCommentCommitMutationRequestV1Schema, ReviewCommentPrepareMutationRequestV1Schema,
  type ReviewCommentPreparedRecordV1 } from '@happier-dev/protocol/reviews/comments/mutation';
import { RPC_METHODS, SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc';

import { changeTextTestInstance, createDeferred, standardCleanup } from '@/dev/testkit';
import { t } from '@/text';
import { createExternalActionAccountHttpBoundary } from '@/dev/testkit/harness/externalActionAccountHttpBoundary';
import { createPlainArtifactHttpFixture } from '@/dev/testkit/harness/artifactStoreBoundary';
import { buildReviewCommentFixture, storePlainReviewCommentFixture } from '@/dev/testkit/fixtures/reviewComments';
import { EXECUTION_RUN_CAPABILITIES_DESCRIBE_FIXTURE } from '@/dev/testkit/fixtures/executionRunCapabilitiesDescribe';
import type { DecryptedArtifact } from '@/sync/domains/artifacts/artifactTypes';
import { createSessionFilesViewFixture, installSessionFilesViewBoundaries, prepareSessionFilesViewTestkit }
  from '@/components/sessions/files/views/sessionFilesViewTestkit';

installSessionFilesViewBoundaries({ platformOS: 'web' });
await prepareSessionFilesViewTestkit();
await Promise.all([
  import('@/components/reviews/finding/ReviewFindingBody'),
  import('@/components/sessions/reviews/findings/ReviewFollowUpComposer'),
]);
let fixture: Awaited<ReturnType<typeof createSessionFilesViewFixture>> | undefined;
afterEach(async () => { standardCleanup(); await fixture?.dispose(); fixture = undefined; });

const runId = 'background-reviewer';
const finding = { id: 'f1', title: 'Owner check is inverted', summary: 'Strangers can edit.', category: 'correctness' as const, severity: 'high' as const };
const runRef = { runId, callId: 'call', backendId: 'claude', retentionPolicy: 'resumable' as const };

/** A finished Review its Workflow started from a pull request: its reviewer ran on a computer, in no Session. */
async function openBackgroundReview(name: string, input: Readonly<{
  access?: 'owner' | 'view'; detached?: boolean; reviewerSessionId?: string;
  readError?: () => 'target_unavailable' | undefined;
  previousQuestion?: string; beforeSavingQuestion?: Promise<void>;
}> = {}, answering = { ended: false }) {
  const reviewId = `ask-${name}`;
  const root = buildReviewCommentFixture({ id: `${name}-root`, threadId: `${name}-root`, accountId: 'alice', reviewId, runId, findingId: finding.id,
    finding, findingIdentity: 'a'.repeat(64), roundOrdinal: 1, author: { kind: 'workflow', runId: 'workflow-run' },
    appearances: [{ roundOrdinal: 1, reviewerId: 'first', machineId: 'm1',
      ...(input.reviewerSessionId ? { runId: 'workflow-run', sessionId: input.reviewerSessionId } : { runId }) }] });
  const stored = [storePlainReviewCommentFixture(root)];
  if (input.previousQuestion) stored.push(storePlainReviewCommentFixture(buildReviewCommentFixture({
    id: 'previous-question', parentCommentId: root.id, threadId: root.threadId, accountId: 'alice',
    reviewId, body: input.previousQuestion, createdAt: 8, author: { kind: 'user', userId: 'alice' },
  })));
  let prepared: ReviewCommentPreparedRecordV1[] = [];
  const serverUrl = `https://${reviewId}.test`;
  // A background reviewer is asked through the Home's own authorization for this Account and computer.
  const asked: unknown[] = [];
  const home = await createExternalActionAccountHttpBoundary({ serverUrl, accountId: 'alice', machineId: 'm1', tokenEpoch: 0,
    serverIdentityId: `srv_${Buffer.from(serverUrl).toString('base64url')}`, actionId: 'execution.run.action',
    execute: (payload, { target }) => { asked.push({ machineId: target.machineId, payload }); return { ok: true, result: { threadId: 'thread', runId: 'answering-run' } }; } });
  fixture = await createSessionFilesViewFixture({ serverUrl,
    settings: { actionsSettingsV1: { v: 1, actions: {}, approvalWaivedSurfaces: { 'execution.run.action': ['ui'] } } },
    rpc: request => {
      if (request.method === RPC_METHODS.CAPABILITIES_DESCRIBE) return EXECUTION_RUN_CAPABILITIES_DESCRIBE_FIXTURE;
      if (request.method.endsWith(SESSION_RPC_METHODS.EXECUTION_RUN_GET)) {
        const errorCode = input.readError?.();
        if (errorCode) return { ok: false, errorCode, error: errorCode };
        // An older computer answers in the Run and saves nothing with the finding.
        if ((request.payload as { runId?: string }).runId === 'answering-run') return { run: ExecutionRunPublicStateSchema.parse({ ...runRef,
          runId: 'answering-run', sidechainId: 'side', intent: 'review', backendTarget: { kind: 'builtInAgent', agentId: 'claude' }, permissionMode: 'default',
          runClass: 'bounded', ioMode: 'streaming', status: answering.ended ? 'succeeded' : 'running', startedAtMs: 1 }) };
        return { run: ExecutionRunPublicStateSchema.parse({ ...runRef, sidechainId: 'side', intent: 'review',
          backendTarget: { kind: 'builtInAgent', agentId: 'claude' }, permissionMode: 'default', runClass: 'bounded',
          ioMode: 'streaming', status: 'succeeded', startedAtMs: 1, lifecycle: { v: 1, state: 'recoverable_with_input' } }),
          reviewFindings: { runRef, summary: 'Reviewed.', overviewMarkdown: 'Reviewed.', generatedAtMs: 1, questions: [], assumptions: [],
            findings: [{ ...finding, comment: { id: root.id, reviewId, serverRevision: 1, state: 'open' } }] } satisfies ReviewFindingsV2 };
      }
      return undefined;
    },
    request: async (url, init) => {
      const path = new URL(String(url)).pathname;
      if (path.startsWith('/v1/actions/execution.run.action')) return await home.handle(new URL(String(url)), init) ?? null;
      if (path === '/v1/reviews/comments') return Response.json({ items: stored, cursor: null });
      if (path.endsWith('/mutations/prepare')) {
        await input.beforeSavingQuestion;
        const request = ReviewCommentPrepareMutationRequestV1Schema.parse(JSON.parse(String(init?.body)));
        prepared = deriveReviewCommentStructuralMutationV1({ mutation: request.mutation, accountId: 'alice', actor: { kind: 'user', userId: 'alice' },
          current: [stored[0]!.structural], runtime: { now: () => 10, createId: kind => `${name}-${kind}` } }).records
          .map(record => ({ ...record, previous: { structural: stored[0]!.structural,
            source: { v: 1 as const, layout: 'canonical_v1' as const, envelope: stored[0]!.sensitiveEnvelope } } }));
        return Response.json({ v: 1, receipt: 'receipt', request, records: prepared, replayed: false, failed: [] });
      }
      if (path.endsWith('/mutations/commit')) {
        const { records } = ReviewCommentCommitMutationRequestV1Schema.parse(JSON.parse(String(init?.body)));
        const comments = records.map(record => ({ v: 1 as const, sensitiveEnvelope: record.sensitiveEnvelope,
          structural: prepared.find(item => item.structural.id === record.commentId)!.structural }));
        stored.push(...comments);
        return Response.json({ v: 1, comments, replayed: false, failed: [] });
      }
      return Response.json({}, { status: 404 });
    },
  });
  const artifact = { id: reviewId, sourceServerId: fixture.scope.serverId, title: 'Pull request', isDecrypted: true,
    header: { kind: 'review.v1', v: 1, reviewId, title: 'Pull request' },
    body: JSON.stringify({ v: 1, rounds: [{ ordinal: 1, state: 'completed', startedAt: 1, finishedAt: 2, reviewerIds: ['first'],
      reviewerDisplayNames: { first: 'Claude Opus' },
      runs: input.detached ? [{ kind: 'execution', machineId: 'm1', runId }] : [{ kind: 'workflow', runId: 'workflow-run' }],
      reviewerQuestionSummaries: [{ reviewerId: 'first', runRef, questions: [], assumptions: [] }] }] }),
    ownerAccountId: 'alice', access: input.access ?? 'owner', storageMode: 'plain', headerVersion: 1, bodyVersion: 1,
    seq: 1, createdAt: 1, updatedAt: 1 } satisfies DecryptedArtifact;
  fixture.artifacts.replaceStoredRow(createPlainArtifactHttpFixture(artifact, 'alice'));
  const { ReviewDetailHost } = await import('./ReviewDetailHost');
  const open = async (focus = true) => fixture!.render(<ReviewDetailHost artifact={artifact} bodyState="ready" onRetry={() => {}}
    focusThreadId={focus ? root.id : undefined} />);
  const calls = (method: string) => fixture!.requests.filter(request => request.method.endsWith(method));
  return { root, open, calls, asked };
}

it('asks a finished background reviewer about a finding and keeps the question and its answer', async () => {
  const save = createDeferred<void>();
  const olderQuestion = 'Did you check the Linux path?';
  const review = await openBackgroundReview('background', { previousQuestion: olderQuestion, beforeSavingQuestion: save.promise });
  const screen = await review.open();
  const question = 'Which line proves it?';
  try {
    const composer = await vi.waitFor(() => {
      const found = screen.findByTestId(`review-finding-ask-field:${review.root.id}`);
      expect(found).not.toBeNull();
      return found!;
    });
    const input = composer.findAll(node => node.props.testID === 'new-session-composer-input' && typeof node.props.onChangeText === 'function')[0]!;
    await act(async () => changeTextTestInstance(input, question));
    const send = composer.findAll(node => node.props.testID === 'new-session-composer-send' && typeof node.props.onPress === 'function')[0]!;
    await act(async () => { await send.props.onPress(); });
    await vi.waitFor(() => expect(review.asked).toEqual([{ machineId: 'm1', payload: expect.objectContaining({ runId, actionId: 'review.follow_up',
        input: expect.objectContaining({ findingIds: ['f1'], messageMarkdown: question }) }) }]));
    await vi.waitFor(() => {
      expect(screen.getTextContent()).toContain(t('runPage.review.waitingForAnswer', { reviewer: 'Claude Opus' }));
      expect(screen.getTextContent()).toContain(olderQuestion);
      expect(screen.getTextContent()).toContain(question);
    });
    await act(async () => { save.resolve(); });
    // The saved question replaces its echo; the page keeps waiting for the reviewer.
    const { readReviewRunComments, recordReviewCommentWrites } = await import('@/sync/domains/reviews/comments/reviewRunComments');
    const scope = { serverId: fixture!.scope.serverId, accountId: 'alice' };
    await vi.waitFor(() => expect(readReviewRunComments({ scope, reviewId: review.root.reviewId! }).comments).toHaveLength(3));
    await vi.waitFor(() => {
      expect(screen.getTextContent().split(question)).toHaveLength(2);
      expect(screen.getTextContent()).toContain(t('runPage.review.waitingForAnswer', { reviewer: 'Claude Opus' }));
    });
    await act(async () => recordReviewCommentWrites([buildReviewCommentFixture({ id: 'answer', threadId: review.root.threadId,
      accountId: 'alice', reviewId: review.root.reviewId, parentCommentId: review.root.id, body: 'Line 3 proves it.', createdAt: 20,
      author: { kind: 'executionRun', agentId: 'claude', runId } })], scope));
    await vi.waitFor(() => {
      const page = screen.getTextContent();
      expect(page).not.toContain(t('runPage.review.waitingForAnswer', { reviewer: 'Claude Opus' }));
      expect(page.indexOf('Line 3 proves it.')).toBeGreaterThan(page.indexOf(question));
      expect(page.slice(page.indexOf(question), page.indexOf('Line 3 proves it.'))).toContain('Claude Opus');
    });
  } finally {
    await act(async () => { save.resolve(); });
    await screen.unmount();
  }
});

it('stops waiting when the answering Run ended and nothing was saved, and leads to that Run', async () => {
  const answering = { ended: false };
  const review = await openBackgroundReview('unsaved', {}, answering);
  const screen = await review.open();
  const waiting = t('runPage.review.waitingForAnswer', { reviewer: 'Claude Opus' });
  try {
    const composer = await vi.waitFor(() => {
      const found = screen.findByTestId(`review-finding-ask-field:${review.root.id}`);
      expect(found).not.toBeNull();
      return found!;
    });
    const input = composer.findAll(node => node.props.testID === 'new-session-composer-input' && typeof node.props.onChangeText === 'function')[0]!;
    await act(async () => changeTextTestInstance(input, 'Which line proves it?'));
    const send = composer.findAll(node => node.props.testID === 'new-session-composer-send' && typeof node.props.onPress === 'function')[0]!;
    await act(async () => { await send.props.onPress(); });
    await vi.waitFor(() => expect(review.calls(SESSION_RPC_METHODS.EXECUTION_RUN_GET)
      .filter(request => (request.payload as { runId?: string }).runId === 'answering-run')).not.toEqual([]));
    expect(screen.getTextContent()).toContain(waiting);
    expect(screen.getTextContent()).not.toContain(t('runPage.review.answerMissing'));
    answering.ended = true;
    const { notifyExecutionRunActivity } = await import('@/sync/runtime/executionRuns/executionRunActivityBus');
    await act(async () => notifyExecutionRunActivity({ serverId: fixture!.scope.serverId, machineId: 'm1' }, { runId: 'answering-run' }));
    await vi.waitFor(() => expect(screen.getTextContent()).toContain(t('runPage.review.answerMissing')));
    expect(screen.getTextContent()).not.toContain(waiting);
    expect(screen.findByTestId(`review-finding-open-answer-run:${review.root.id}`)).not.toBeNull();
  } finally { await screen.unmount(); }
});

it('retries a saved finding’s reviewer after the computer becomes reachable', async () => {
  let reachable = false;
  const review = await openBackgroundReview('unreachable', {
    detached: true,
    readError: () => reachable ? undefined : 'target_unavailable',
  });
  const list = await review.open(false);
  try {
    await vi.waitFor(() => expect(list.getTextContent()).toContain(finding.title));
    expect(review.calls(SESSION_RPC_METHODS.EXECUTION_RUN_GET)).toEqual([]);
  } finally { await list.unmount(); }
  const opened = await review.open();
  try {
    await vi.waitFor(() => expect(opened.findByTestId(`review-finding-ask-unavailable:${review.root.id}`)).not.toBeNull());
    const retry = opened.findByTestId(`review-finding-ask-unavailable:${review.root.id}-action`);
    expect(retry).not.toBeNull();
    expect(opened.getTextContent()).toContain(t('session.reviewFindings.questionsMachineUnavailable'));
    expect(opened.getTextContent()).not.toContain(t('runPage.review.followUpUnavailable.resumeUnavailable'));
    expect(opened.findByTestId(`review-finding-ask-field:${review.root.id}`)).toBeNull();
    reachable = true;
    await act(async () => { retry!.props.onPress(); });
    await vi.waitFor(() => expect(opened.findByTestId(`review-finding-ask-field:${review.root.id}`)).not.toBeNull());
    expect(opened.findByTestId(`review-finding-ask-unavailable:${review.root.id}`)).toBeNull();
  } finally { await opened.unmount(); }
});

it('leads to the Session of a reviewer that worked in one, instead of calling it unreachable', async () => {
  const review = await openBackgroundReview('session', { reviewerSessionId: 'reviewer-session' });
  const screen = await review.open();
  try {
    await vi.waitFor(() => expect(screen.findByTestId(`review-finding-open-reviewer-session:${review.root.id}`)).not.toBeNull());
    expect(screen.getTextContent()).not.toContain(t('runPage.review.followUpUnavailable.resumeUnavailable'));
    expect(review.calls(SESSION_RPC_METHODS.EXECUTION_RUN_GET)).toEqual([]);
  } finally { await screen.unmount(); }
});

it('offers a reader no question and reads no reviewer for them', async () => {
  const review = await openBackgroundReview('reader', { access: 'view' });
  const screen = await review.open();
  try {
    await vi.waitFor(() => expect(screen.findByTestId(`review-finding-body:${review.root.id}`)).not.toBeNull());
    expect(screen.findByTestId(`review-finding-ask-field:${review.root.id}`)).toBeNull();
    expect(screen.findByTestId(`review-finding-ask-unavailable:${review.root.id}`)).toBeNull();
    // Without a Task there is nothing to send, so nothing to choose either.
    expect(screen.findByTestId('review-findings:select-mode')).toBeNull();
    expect(review.calls(SESSION_RPC_METHODS.EXECUTION_RUN_GET)).toEqual([]);
  } finally { await screen.unmount(); }
});
