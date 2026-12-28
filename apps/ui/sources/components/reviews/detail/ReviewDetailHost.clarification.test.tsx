import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, expect, it, vi } from 'vitest';
import { ExecutionRunGetResponseSchema, ExecutionRunPublicStateSchema } from '@happier-dev/protocol/execution/runs/responseSchemas';
import type { ReviewFindingsV2 } from '@happier-dev/protocol/messages/structured/reviewFindingsV2';
import { RPC_METHODS, SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc';

import { changeTextTestInstance, standardCleanup } from '@/dev/testkit';
import { t } from '@/text';
import { createPlainArtifactHttpFixture } from '@/dev/testkit/harness/artifactStoreBoundary';
import { createExternalActionAccountHttpBoundary } from '@/dev/testkit/harness/externalActionAccountHttpBoundary';
import { createSessionReadBatchFetchBoundary } from '@/dev/testkit/harness/sessionReadBatchHttpBoundary';
import { createPlainSessionByIdResponseFixture, createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { buildReviewCommentFixture, storePlainReviewCommentFixture } from '@/dev/testkit/fixtures/reviewComments';
import { EXECUTION_RUN_CAPABILITIES_DESCRIBE_FIXTURE } from '@/dev/testkit/fixtures/executionRunCapabilitiesDescribe';
import type { DecryptedArtifact } from '@/sync/domains/artifacts/artifactTypes';
import { notifyExecutionRunActivityFromUpdate } from '@/sync/runtime/executionRuns/executionRunActivityBus';
import { createSessionFilesViewFixture, installSessionFilesViewBoundaries, prepareSessionFilesViewTestkit }
  from '@/components/sessions/files/views/sessionFilesViewTestkit';

installSessionFilesViewBoundaries({ platformOS: 'web' });
await prepareSessionFilesViewTestkit();
// The finding body and its follow-up composer are lazy chunks: load them once so a settled page shows, or withholds, the composer.
await Promise.all([
  import('@/components/reviews/finding/ReviewFindingBody'),
  import('@/components/sessions/reviews/findings/ReviewFollowUpComposer'),
]);
let fixture: Awaited<ReturnType<typeof createSessionFilesViewFixture>> | undefined;
afterEach(async () => { standardCleanup(); await fixture?.dispose(); fixture = undefined; });

it('retains partial results and question states through an unavailable refresh, clarifies current appearances, and keeps View access read-only', async () => {
  const sessionId = 'retained-session';
  const reviewId = 'native-clarification';
  const finding = { id: 'original-local', title: 'Persisted finding', summary: 'Preserve the producing reviewer.',
    category: 'correctness' as const, severity: 'high' as const };
  const root = buildReviewCommentFixture({ id: 'native-root', accountId: 'alice', reviewId, findingId: finding.id, finding,
    findingIdentity: 'a'.repeat(64), sessionId, runId: 'old-run', roundOrdinal: 1,
    appearances: [{ roundOrdinal: 1, reviewerId: 'first', runId: 'old-run', sessionId },
      { roundOrdinal: 2, reviewerId: 'first', runId: 'first-current', sessionId },
      { roundOrdinal: 2, reviewerId: 'second', runId: 'second-current', sessionId }] });
  const payloadFor = (runId: string): ReviewFindingsV2 => ({
    runRef: { runId, callId: `${runId}-call`, backendId: 'claude', retentionPolicy: 'resumable' },
    summary: 'Finding', overviewMarkdown: `${runId} overview prose`, generatedAtMs: 1, reviewOutcome: 'partial',
    questions: [
      { id: `${runId}-question`, text: `${runId} retained question`, status: 'open' },
      { id: `${runId}-answered`, text: `${runId} answered question`, status: 'answered' },
      { id: `${runId}-superseded`, text: `${runId} superseded question`, status: 'superseded' },
    ], assumptions: [],
    findings: [{ ...finding, id: `${runId}-local`, comment: { id: root.id, reviewId, serverRevision: 1, state: 'open' } }],
  });
  const runFor = (runId: string) => ExecutionRunPublicStateSchema.parse({ runId, callId: `${runId}-call`,
    sidechainId: `${runId}-side`, intent: 'review', backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
    permissionMode: 'default', retentionPolicy: 'resumable', runClass: 'bounded', ioMode: 'streaming',
    status: 'succeeded', startedAtMs: 1 });
  let unavailable = false;
  fixture = await createSessionFilesViewFixture({ serverUrl: 'https://native-clarification.test', sessionId,
    settings: { actionsSettingsV1: { v: 1, actions: {}, approvalWaivedSurfaces: { 'execution.run.action': ['ui'] } } },
    rpc: request => {
      if (request.method === RPC_METHODS.CAPABILITIES_DESCRIBE) return EXECUTION_RUN_CAPABILITIES_DESCRIBE_FIXTURE;
      if (request.method === SESSION_RPC_METHODS.EXECUTION_RUN_GET) {
        if (unavailable) return { ok: false, errorCode: 'execution_run_target_unavailable', error: 'Disconnected' };
        const { runId } = request.payload as { runId: string };
        return { run: runFor(runId), reviewFindings: payloadFor(runId) };
      }
      if (request.method === SESSION_RPC_METHODS.EXECUTION_RUN_ACTION) return { ok: true };
      return undefined;
    },
    request: createSessionReadBatchFetchBoundary(async url => {
      const path = new URL(String(url)).pathname;
      if (path === '/v1/reviews/comments') return Response.json({ items: [storePlainReviewCommentFixture(root)], cursor: null });
      // The current Home serves the Session projection by id, and its turn projection beside it.
      if (path === `/v2/sessions/${sessionId}`) return Response.json(createPlainSessionByIdResponseFixture(
        createSessionFixture({ id: sessionId, metadata: { path: '/repo', host: 'test', machineId: 'm1' } })));
      if (path === `/v1/sessions/${sessionId}/turns`) return Response.json({ v: 1, sessionId, updatedAt: 1, turns: [] });
      return Response.json({}, { status: 404 });
    }),
  });
  const artifact = { id: reviewId, sourceServerId: fixture.scope.serverId, title: 'QA native clarification',
    isDecrypted: true, header: { kind: 'review.v1', v: 1, reviewId, title: 'QA native clarification' },
    body: JSON.stringify({ v: 1, rounds: [{ ordinal: 1, state: 'completed', startedAt: 1, finishedAt: 2,
      reviewerIds: ['first'], runs: [{ kind: 'execution', machineId: 'm1', sessionId, runId: 'old-run' }] },
    { ordinal: 2, state: 'partial', startedAt: 3, finishedAt: 4, reviewerIds: ['first', 'second'],
      runs: ['first-current', 'second-current'].map(runId => ({ kind: 'execution', machineId: 'm1', sessionId, runId })) }] }),
    ownerAccountId: 'alice', access: 'owner', storageMode: 'plain', headerVersion: 1, bodyVersion: 1,
    seq: 1, createdAt: 1, updatedAt: 1 } satisfies DecryptedArtifact;
  fixture.artifacts.replaceStoredRow(createPlainArtifactHttpFixture(artifact, 'alice'));
  const { ReviewDetailHost } = await import('./ReviewDetailHost');
  const screen = await fixture.render(<ReviewDetailHost artifact={artifact} bodyState="ready" onRetry={() => {}} focusThreadId={root.id} />);
  try {
    await vi.waitFor(() => expect(screen.findByTestId(`review-finding-body:${root.id}`)).not.toBeNull());
    await vi.waitFor(() => expect(fixture!.requests.filter(request => request.method === SESSION_RPC_METHODS.EXECUTION_RUN_GET)).toHaveLength(2));
    // The same real reader must successfully expose retained structured results before the missing row affordance is RED.
    await vi.waitFor(() => {
      expect(screen.getTextContent()).toContain('first-current retained question');
      expect(screen.getTextContent()).toContain('second-current retained question');
    });
    expect(screen.findByTestId('review-detail:quality')).not.toBeNull();
    // Each reviewer's overview waits folded below the findings it explains, never above them (J5 D2).
    expect(screen.getTextContent()).not.toContain('first-current overview prose');
    await screen.pressByTestIdAsync('review-detail:overview:first-current.header');
    const page = screen.getTextContent();
    expect(page).not.toContain('second-current overview prose');
    expect(page).toContain('first-current overview prose');
    expect(page.indexOf('first-current overview prose')).toBeGreaterThan(page.indexOf('Persisted finding'));
    for (const runId of ['first-current', 'second-current']) {
      expect(screen.findByTestId(`review-question-answer:${runId}-question`)).not.toBeNull();
      expect(screen.getTextContent()).toContain(`${runId} answered question`);
      expect(screen.findByTestId(`review-question-answer:${runId}-answered`)).toBeNull();
      expect(screen.findByTestId(`review-question:${runId}-superseded`)).toBeNull();
    }
    const composer = await vi.waitFor(() => {
      const found = screen.findByTestId(`review-finding-ask-field:${root.id}`);
      expect(found, 'A current retained appearance must expose the existing clarification composer').not.toBeNull();
      return found!;
    });
    const input = composer.findAll(node => node.props.testID === 'new-session-composer-input' && typeof node.props.onChangeText === 'function')[0]!;
    await act(async () => changeTextTestInstance(input, 'Why is this still a defect?'));
    const send = composer.findAll(node => node.props.testID === 'new-session-composer-send' && typeof node.props.onPress === 'function')[0]!;
    expect(send.props.accessibilityLabel).toBe(t('common.send'));
    await act(async () => { await send.props.onPress(); });
    await vi.waitFor(() => expect(fixture!.requests.filter(request => request.method === SESSION_RPC_METHODS.EXECUTION_RUN_ACTION)
      .map(request => ({ targetId: request.targetId, payload: request.payload }))).toEqual([
      { targetId: sessionId, payload: { runId: 'first-current', actionId: 'review.follow_up',
        input: { findingIds: ['first-current-local'], messageMarkdown: 'Why is this still a defect?' } } },
      { targetId: sessionId, payload: { runId: 'second-current', actionId: 'review.follow_up',
        input: { findingIds: ['second-current-local'], messageMarkdown: 'Why is this still a defect?' } } },
    ]));
    // A real pushed run invalidation reaches the retained reader; a failed transport refresh
    // must name its unavailable state without replacing prior questions or the sealed finding.
    unavailable = true;
    await act(async () => notifyExecutionRunActivityFromUpdate(fixture!.scope.serverId, {
      type: 'execution-run-updated', sessionId, run: { runId: 'first-current' },
    }));
    await vi.waitFor(() => expect(screen.findByTestId('review-detail:questions-unavailable')).not.toBeNull());
    expect(screen.findByTestId(`review-finding-body:${root.id}`)).not.toBeNull();
    for (const runId of ['first-current', 'second-current']) {
      expect(screen.getTextContent()).toContain(`${runId} retained question`);
      expect(screen.getTextContent()).toContain(`${runId} answered question`);
      expect(screen.findByTestId(`review-question:${runId}-superseded`)).toBeNull();
    }
  } finally { await screen.unmount(); }
  unavailable = false;
  const viewArtifact = { ...artifact, ownerAccountId: 'bob', access: 'view' } satisfies DecryptedArtifact;
  fixture.artifacts.replaceStoredRow(createPlainArtifactHttpFixture(viewArtifact, 'bob'));
  // The Home serves another person's Review to this Account only through a grant.
  fixture.artifacts.seedAccountGrant(reviewId, 'alice', 'view');
  const view = await fixture.render(<ReviewDetailHost artifact={viewArtifact} bodyState="ready" onRetry={() => {}} focusThreadId={root.id} />);
  try {
    await vi.waitFor(() => expect(view.getTextContent()).toContain('first-current retained question'));
    expect(view.findByTestId(`review-finding-body:${root.id}`)).not.toBeNull();
    expect(view.findByTestId(`review-finding-ask-field:${root.id}`), 'View access must not invite a refused follow-up').toBeNull();
    expect(view.findByTestId('review-question-answer:first-current-question')).toBeNull();
  } finally { await view.unmount(); }
});

it.each(['resumable', 'ephemeral'] as const)('handles a question from a detached %s reviewer', async retentionPolicy => {
  const reviewId = 'detached-question-review';
  const runId = 'detached-question-run';
  const machineId = 'reviewer-machine';
  const questionId = 'case-to-check';
  const callId = 'reviewer-call';
  const runResponse = ExecutionRunGetResponseSchema.parse({
    run: ExecutionRunPublicStateSchema.parse({ runId, callId, sidechainId: 'side', intent: 'review',
      backendTarget: { kind: 'builtInAgent', agentId: 'claude' }, permissionMode: 'default', retentionPolicy,
      runClass: 'bounded', ioMode: 'streaming', status: 'succeeded', startedAtMs: 1, finishedAtMs: 2 }),
    reviewFindings: { runRef: { runId, callId, backendId: 'claude', retentionPolicy }, summary: 'A question', overviewMarkdown: 'A question',
      generatedAtMs: 1, questions: [{ id: questionId, text: 'Which case should I check?', status: 'open' }],
      assumptions: [], findings: [] } satisfies ReviewFindingsV2,
  });
  const serverUrl = 'https://detached-question.test';
  const sent: unknown[] = [];
  const home = await createExternalActionAccountHttpBoundary({ serverUrl, accountId: 'alice', machineId, tokenEpoch: 0,
    serverIdentityId: `srv_${Buffer.from(serverUrl).toString('base64url')}`, actionId: 'execution.run.action',
    execute: (payload, { target }) => {
      sent.push({ machineId: target.machineId, payload });
      return { ok: true, result: { runId: 'answering-run' } };
    },
  });
  fixture = await createSessionFilesViewFixture({ serverUrl, machineId,
    settings: { actionsSettingsV1: { v: 1, actions: {}, approvalWaivedSurfaces: { 'execution.run.action': ['ui'] } } },
    request: async (url, init) => {
      const address = new URL(String(url));
      if (address.pathname.startsWith('/v1/actions/execution.run.action')) return await home.handle(address, init) ?? null;
      if (address.pathname === '/v1/reviews/comments') return Response.json({ items: [], cursor: null });
      return Response.json({}, { status: 404 });
    },
    rpc: request => {
      if (request.method === RPC_METHODS.CAPABILITIES_DESCRIBE) return EXECUTION_RUN_CAPABILITIES_DESCRIBE_FIXTURE;
      if (request.method === SESSION_RPC_METHODS.EXECUTION_RUN_GET) return runResponse;
      return undefined;
    },
  });
  const artifact: DecryptedArtifact = { id: reviewId, sourceServerId: fixture.scope.serverId, title: 'Detached review', isDecrypted: true,
    header: { kind: 'review.v1', v: 1, reviewId, title: 'Detached review' },
    body: JSON.stringify({ v: 1, rounds: [{ ordinal: 1, state: 'completed', startedAt: 1, finishedAt: 2,
      reviewerIds: ['reviewer'], runs: [{ kind: 'execution', machineId, runId }] }] }),
    ownerAccountId: 'alice', access: 'owner', storageMode: 'plain', headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 };
  fixture.artifacts.replaceStoredRow(createPlainArtifactHttpFixture(artifact, 'alice'));
  const { ReviewDetailHost } = await import('./ReviewDetailHost');
  const screen = await fixture.render(<ReviewDetailHost artifact={artifact} bodyState="ready" onRetry={() => {}} />);
  const answer = `review-question-answer:${questionId}`;
  try {
    await vi.waitFor(() => expect(fixture!.requests).toContainEqual(expect.objectContaining({
      method: SESSION_RPC_METHODS.EXECUTION_RUN_GET, targetId: machineId,
    })));
    await vi.waitFor(() => expect(screen.getTextContent()).toContain('Which case should I check?'));
    if (retentionPolicy === 'ephemeral') {
      expect(screen.findByTestId(answer)).toBeNull();
      expect(screen.getTextContent()).toContain(t('runPage.review.followUpUnavailable.notResumable'));
      return;
    }
    await screen.pressByTestIdAsync(answer);
    const composer = await vi.waitFor(() => {
      const field = screen.findByTestId('review-findings-follow-up');
      expect(field).not.toBeNull();
      return field!;
    });
    const input = composer.findAll(node => node.props.testID === 'new-session-composer-input' && typeof node.props.onChangeText === 'function')[0]!;
    await act(async () => changeTextTestInstance(input, 'Check the first case.'));
    const send = composer.findAll(node => node.props.testID === 'new-session-composer-send' && typeof node.props.onPress === 'function')[0]!;
    await act(async () => { await send.props.onPress(); });
    await vi.waitFor(() => expect(sent, screen.getTextContent()).toEqual([{
      machineId, payload: expect.objectContaining({ runId, actionId: 'review.follow_up',
        input: { findingIds: [], messageMarkdown: 'Check the first case.', replyToQuestionId: questionId } }),
    }]));
  } finally { await screen.unmount(); }
});

it('says the only reviewer\'s overview once when it is the summary under the verdict', async () => {
  const sessionId = 'summary-session';
  const reviewId = 'one-summary';
  const runId = 'only-run';
  const summary = 'Adds a helper that grants edit rights.';
  let overviewMarkdown = summary;
  fixture = await createSessionFilesViewFixture({ serverUrl: 'https://one-summary.test', sessionId,
    rpc: request => {
      if (request.method === RPC_METHODS.CAPABILITIES_DESCRIBE) return EXECUTION_RUN_CAPABILITIES_DESCRIBE_FIXTURE;
      if (request.method === SESSION_RPC_METHODS.EXECUTION_RUN_GET) return {
        run: ExecutionRunPublicStateSchema.parse({ runId, callId: `${runId}-call`, sidechainId: `${runId}-side`, intent: 'review',
          backendTarget: { kind: 'builtInAgent', agentId: 'claude' }, permissionMode: 'default', retentionPolicy: 'resumable',
          runClass: 'bounded', ioMode: 'streaming', status: 'succeeded', startedAtMs: 1 }),
        reviewFindings: { runRef: { runId, callId: `${runId}-call`, backendId: 'claude', retentionPolicy: 'resumable' },
          summary, overviewMarkdown, generatedAtMs: 1, questions: [{ id: 'still-open', text: 'Which people may edit?', status: 'open' }],
          assumptions: [], findings: [] } satisfies ReviewFindingsV2,
      };
      return undefined;
    },
    request: createSessionReadBatchFetchBoundary(async url => {
      const path = new URL(String(url)).pathname;
      if (path === '/v1/reviews/comments') return Response.json({ items: [], cursor: null });
      if (path === `/v2/sessions/${sessionId}`) return Response.json(createPlainSessionByIdResponseFixture(
        createSessionFixture({ id: sessionId, metadata: { path: '/repo', host: 'test', machineId: 'm1' } })));
      if (path === `/v1/sessions/${sessionId}/turns`) return Response.json({ v: 1, sessionId, updatedAt: 1, turns: [] });
      return Response.json({}, { status: 404 });
    }),
  });
  const { ReviewDetailHost } = await import('./ReviewDetailHost');
  const open = async (id: string) => {
    const artifact = { id, sourceServerId: fixture!.scope.serverId, title: 'One reviewer', isDecrypted: true,
      header: { kind: 'review.v1', v: 1, reviewId: id, title: 'One reviewer' },
      body: JSON.stringify({ v: 1, rounds: [{ ordinal: 1, state: 'completed', startedAt: 1, finishedAt: 2, summary,
        reviewerIds: ['first'], runs: [{ kind: 'execution', machineId: 'm1', sessionId, runId }] }] }),
      ownerAccountId: 'alice', access: 'owner', storageMode: 'plain', headerVersion: 1, bodyVersion: 1,
      seq: 1, createdAt: 1, updatedAt: 1 } satisfies DecryptedArtifact;
    fixture!.artifacts.replaceStoredRow(createPlainArtifactHttpFixture(artifact, 'alice'));
    const screen = await fixture!.render(<ReviewDetailHost artifact={artifact} bodyState="ready" onRetry={() => {}} />);
    // The question comes from the same read as the overview.
    await vi.waitFor(() => expect(screen.getTextContent()).toContain('Which people may edit?'));
    return screen;
  };
  const same = await open(reviewId);
  expect(same.getTextContent().split(summary)).toHaveLength(2);
  await same.unmount();
  // An overview with more to say keeps its place at the foot.
  overviewMarkdown = `${summary} It does not cover shared documents.`;
  const longer = await open(`${reviewId}-longer`);
  try {
    expect(longer.getTextContent()).toContain('It does not cover shared documents.');
  } finally { await longer.unmount(); }
});

it('keeps the notes of two Session reviewers on the same Workflow Run distinct', async () => {
  const reviewId = 'session-review';
  const workflowRunId = 'review-workflow';
  const reviewers = [
    { id: 'permissions', name: 'Permissions reviewer' },
    { id: 'navigation', name: 'Navigation reviewer' },
  ];
  const reviewerQuestionSummaries = reviewers.map(({ id }) => ({
    reviewerId: id,
    runRef: { runId: workflowRunId, callId: `${id}-input`, backendId: 'claude' },
    overviewMarkdown: `Reviewed ${id}.`,
    questions: [{ id: 'q1', text: `Who owns ${id}?`, status: 'open' }],
    assumptions: [{ id: 'a1', text: `Existing ${id} will be preserved.` }],
  }));
  fixture = await createSessionFilesViewFixture({ serverUrl: 'https://session-review.test', request: async url =>
    new URL(String(url)).pathname === '/v1/reviews/comments' ? Response.json({ items: [], cursor: null }) : null });
  const artifact = { id: reviewId, sourceServerId: fixture.scope.serverId, title: 'Review', isDecrypted: true,
    header: { kind: 'review.v1', v: 1, reviewId, title: 'Review' },
    body: JSON.stringify({ v: 1, rounds: [{ ordinal: 1, state: 'completed', startedAt: 1, finishedAt: 2,
      reviewerIds: reviewers.map(({ id }) => id), reviewerDisplayNames: { permissions: 'Permissions reviewer', navigation: 'Navigation reviewer' },
      runs: [{ kind: 'workflow', runId: workflowRunId }], reviewerQuestionSummaries }] }),
    ownerAccountId: 'alice', access: 'owner', storageMode: 'plain', headerVersion: 1, bodyVersion: 1,
    seq: 1, createdAt: 1, updatedAt: 1 } satisfies DecryptedArtifact;
  fixture.artifacts.replaceStoredRow(createPlainArtifactHttpFixture(artifact, 'alice'));
  const { ReviewDetailHost } = await import('./ReviewDetailHost');
  const consoleErrors = vi.spyOn(console, 'error');
  try {
    const screen = await fixture.render(<ReviewDetailHost artifact={artifact} bodyState="ready" onRetry={() => {}} />);
    try {
      await vi.waitFor(() => {
        for (const { id, name } of reviewers) {
          expect(screen.getTextContent()).toContain(name);
          expect(screen.getTextContent()).toContain(`Who owns ${id}?`);
          expect(screen.getTextContent()).toContain(`Existing ${id} will be preserved.`);
          expect(screen.getTextContent()).toContain(`Reviewed ${id}.`);
        }
      });
      expect(consoleErrors.mock.calls.filter(([message]) => String(message).includes('same key'))).toEqual([]);
    } finally { await screen.unmount(); }
  } finally { consoleErrors.mockRestore(); }
});
