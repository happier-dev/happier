import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, expect, it, vi } from 'vitest';
import { WorkflowRunControlResultV1Schema } from '@happier-dev/protocol/workflows/actionsV1';
import { standardCleanup } from '@/dev/testkit';
import {
  createWorkflowDefinitionFixture,
  createWorkflowRunListStorageFixture,
  createWorkflowRunSummaryFixture,
} from '@/dev/testkit/fixtures/workflowRunFixtures';
import { createPlainArtifactHttpFixture } from '@/dev/testkit/harness/artifactStoreBoundary';
import type { DecryptedArtifact } from '@/sync/domains/artifacts/artifactTypes';
import {
  createSessionFilesViewFixture,
  installSessionFilesViewBoundaries,
  prepareSessionFilesViewTestkit,
} from '@/components/sessions/files/views/sessionFilesViewTestkit';

installSessionFilesViewBoundaries({ platformOS: 'web' });
await prepareSessionFilesViewTestkit();

let fixture: Awaited<ReturnType<typeof createSessionFilesViewFixture>> | undefined;
afterEach(async () => {
  standardCleanup();
  await fixture?.dispose();
  fixture = undefined;
});

type WorkflowStorageOperation = Readonly<{
  operation?: string;
  request?: Readonly<{ runIds?: readonly string[] }>;
  runId?: string;
  expectedRevision?: number;
}>;

function createRunningReviewArtifact(params: Readonly<{
  reviewId: string;
  runId: string;
  sourceServerId: string;
  reviewerIds?: readonly string[];
}>): Extract<DecryptedArtifact, { isDecrypted: true }> {
  return {
    id: params.reviewId,
    sourceServerId: params.sourceServerId,
    title: 'Running review lean summary check',
    isDecrypted: true,
    header: {
      kind: 'review.v1',
      v: 1,
      reviewId: params.reviewId,
      title: 'Running review lean summary check',
    },
    body: JSON.stringify({
      v: 1,
      rounds: [{
        ordinal: 1,
        state: 'running',
        startedAt: 1,
        finishedAt: null,
        reviewerIds: params.reviewerIds ?? [],
        runs: [{ kind: 'workflow', runId: params.runId }],
      }],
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
}

it('hydrates an uncached running Review Stop action via 1 lean summary list call and 0 full workflow.run.get calls, then allows Stop again after a refusal', async () => {
  const reviewId = 'w94-r3-cold-review';
  const runId = '55555555-5555-4555-8555-555555555551';
  const run = createWorkflowRunSummaryFixture({
    id: runId,
    ownerAccountId: 'alice',
    machineId: 'm1',
    origin: { kind: 'direct' },
  });
  const stored = await createWorkflowRunListStorageFixture({
    runs: [run],
    definition: createWorkflowDefinitionFixture({
      blocks: [{ kind: 'wait', id: 'review-wait', document: { text: 'Review in progress', references: [], attachments: [] } }],
    }),
  });
  const operations: WorkflowStorageOperation[] = [];
  let stopAttempt = 0;

  fixture = await createSessionFilesViewFixture({
    serverUrl: 'https://w94-r3-cold.test',
    accountId: 'alice',
    request: async (url, init) => {
      const path = new URL(String(url)).pathname;
      if (path === '/v1/reviews/comments') return Response.json({ items: [], cursor: null });
      if (path !== '/v3/automations/runs/workflow-storage') return Response.json({}, { status: 404 });
      const input = JSON.parse(String(init?.body)) as WorkflowStorageOperation;
      operations.push(input);
      if (input.operation === 'list') return Response.json(stored);
      if (input.operation === 'get') {
        return Response.json({
          run,
          acceptedEnvelope: stored.acceptedEnvelopesByRunId[runId],
          checkpointEnvelope: null,
          resultEnvelope: null,
          keyCensus: stored.keyCensusByRunId[runId],
        });
      }
      if (input.operation === 'cancel') {
        stopAttempt += 1;
        if (stopAttempt === 1) return Response.json({ error: 'currentness_conflict' }, { status: 409 });
        return Response.json(WorkflowRunControlResultV1Schema.parse({ run, intent: 'cancel_requested' }));
      }
      return Response.json({}, { status: 404 });
    },
  });

  const artifact = createRunningReviewArtifact({ reviewId, runId, sourceServerId: fixture.scope.serverId });
  fixture.artifacts.replaceStoredRow(createPlainArtifactHttpFixture(artifact, 'alice'));

  const { ReviewDetailHost } = await import('./ReviewDetailHost');
  const { t } = await import('@/text');
  const screen = await fixture.render(<ReviewDetailHost artifact={artifact} bodyState="ready" onRetry={() => {}} />);
  try {
    await vi.waitFor(() => expect(screen.findHostByTestId('review-detail:stop')).not.toBeNull());
    const listOps = operations.filter(op => op.operation === 'list');
    const getOps = operations.filter(op => op.operation === 'get');
    const invocationsOps = operations.filter(op => op.operation === 'invocations.list');
    expect(listOps).toHaveLength(1);
    expect(listOps[0]).toEqual(expect.objectContaining({
      operation: 'list',
      request: expect.objectContaining({ runIds: [runId] }),
    }));
    expect(getOps).toHaveLength(0);
    expect(invocationsOps).toHaveLength(0);

    const stop = 'review-detail:stop';
    const error = 'review-detail:stop-control-error';
    await screen.pressByTestIdAsync(stop);
    await vi.waitFor(() => expect(stopAttempt).toBe(1));
    await vi.waitFor(() => expect(screen.findHostByTestId(error)).not.toBeNull());
    expect(screen.getTextContent()).toContain(t('workflows.problem.runMovedOn'));

    await screen.pressByTestIdAsync(stop);
    await vi.waitFor(() => expect(screen.findHostByTestId(stop)?.props.accessibilityLabel).toBe(t('workflows.run.stopping')));
    expect(screen.findHostByTestId(stop)?.props.disabled).toBe(true);
    expect(screen.findHostByTestId(error)).toBeNull();
    expect(operations.filter(op => op.operation === 'cancel')).toEqual(
      Array.from({ length: 2 }, () => ({ operation: 'cancel', runId, expectedRevision: run.revision })),
    );
  } finally {
    await screen.unmount();
  }
});

it.each([
  { reviewers: 'no reviewers to count', reviewerIds: [], reads: [] },
  // How each reviewer stands is only in the run's own steps; one read serves them all.
  { reviewers: 'two reviewers', reviewerIds: ['claude', 'codex'], reads: ['invocations.list'] },
])('reads only the reviewers\' steps when the running Review summary is already in the store ($reviewers)', async ({ reviewerIds, reads }) => {
  const reviewId = 'w94-r3-warm-review';
  const runId = '55555555-5555-4555-8555-555555555552';
  const run = createWorkflowRunSummaryFixture({
    id: runId,
    ownerAccountId: 'alice',
    machineId: 'm1',
    origin: { kind: 'direct' },
  });
  const operations: WorkflowStorageOperation[] = [];

  fixture = await createSessionFilesViewFixture({
    serverUrl: 'https://w94-r3-warm.test',
    accountId: 'alice',
    request: async (url, init) => {
      const path = new URL(String(url)).pathname;
      if (path === '/v1/reviews/comments') return Response.json({ items: [], cursor: null });
      if (path !== '/v3/automations/runs/workflow-storage') return Response.json({}, { status: 404 });
      operations.push(JSON.parse(String(init?.body)) as WorkflowStorageOperation);
      return Response.json({}, { status: 404 });
    },
  });

  const { getStorage } = await import('@/sync/domains/state/storage');
  const { workflowRunRowFromSummary } = await import('@/sync/store/domains/workflowRuns');
  const scope = { serverId: fixture.scope.serverId, accountId: 'alice' };
  getStorage().getState().upsertWorkflowRuns([workflowRunRowFromSummary(run)], scope);

  const artifact = createRunningReviewArtifact({ reviewId, runId, sourceServerId: fixture.scope.serverId, reviewerIds });
  fixture.artifacts.replaceStoredRow(createPlainArtifactHttpFixture(artifact, 'alice'));

  const { ReviewDetailHost } = await import('./ReviewDetailHost');
  const screen = await fixture.render(<ReviewDetailHost artifact={artifact} bodyState="ready" onRetry={() => {}} />);
  try {
    await vi.waitFor(() => expect(screen.findHostByTestId('review-detail:stop')).not.toBeNull());
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(operations.map(op => op.operation)).toEqual(reads);
  } finally {
    await screen.unmount();
  }
});

it('aborts the in-flight Stop summary when the retained Review hides and reads once on reveal', async () => {
  const reviewId = 'w94-r3-abort-review';
  const runId = '55555555-5555-4555-8555-555555555553';
  const operations: WorkflowStorageOperation[] = [];
  const signals: Array<AbortSignal | null | undefined> = [];
  let resolveStarted: (() => void) | undefined;
  const readStarted = new Promise<void>(resolve => { resolveStarted = resolve; });
  const unhandledRejections: unknown[] = [];
  const onUnhandledRejection = (reason: unknown) => { unhandledRejections.push(reason); };
  process.on('unhandledRejection', onUnhandledRejection);

  fixture = await createSessionFilesViewFixture({
    serverUrl: 'https://w94-r3-abort.test',
    accountId: 'alice',
    request: async (url, init) => {
      const path = new URL(String(url)).pathname;
      if (path === '/v1/reviews/comments') return Response.json({ items: [], cursor: null });
      if (path !== '/v3/automations/runs/workflow-storage') return Response.json({}, { status: 404 });
      const input = JSON.parse(String(init?.body)) as WorkflowStorageOperation;
      operations.push(input);
      if (input.operation === 'list') {
        signals.push(init?.signal);
        resolveStarted?.();
        return await new Promise<Response>((_resolve, reject) => {
          const abort = () => reject(new DOMException('Aborted', 'AbortError'));
          if (init?.signal?.aborted) {
            abort();
            return;
          }
          init?.signal?.addEventListener('abort', abort, { once: true });
        });
      }
      return Response.json({}, { status: 404 });
    },
  });

  const artifact = createRunningReviewArtifact({ reviewId, runId, sourceServerId: fixture.scope.serverId });
  fixture.artifacts.replaceStoredRow(createPlainArtifactHttpFixture(artifact, 'alice'));

  const { ReviewDetailHost } = await import('./ReviewDetailHost');
  const { PluginSurfaceFocusEligibilityProvider } = await import('@/components/ui/presentation/PluginSurfaceFocusEligibility');
  const view = (presented: boolean) => <PluginSurfaceFocusEligibilityProvider active presentationActive={presented}>
    <ReviewDetailHost artifact={artifact} bodyState="ready" onRetry={() => {}} />
  </PluginSurfaceFocusEligibilityProvider>;
  const screen = await fixture.render(view(true));
  try {
    await vi.waitFor(() => expect(signals).toHaveLength(1), { timeout: 5000 });
    expect(operations.filter(op => op.operation === 'get')).toHaveLength(0);
    await readStarted;
    expect(signals[0]?.aborted).toBe(false);

    await screen.update(fixture.wrap(view(false)));

    expect(signals[0]?.aborted).toBe(true);
    expect(operations.filter(op => op.operation === 'list')).toHaveLength(1);
    expect(screen.findHostByTestId('review-detail:stop')).toBeNull();
    await screen.update(fixture.wrap(view(true)));
    await vi.waitFor(() => expect(signals).toHaveLength(2), { timeout: 5000 });
    expect(signals[1]?.aborted).toBe(false);
    await screen.unmount();
    expect(signals[1]?.aborted).toBe(true);
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    const { getStorage } = await import('@/sync/domains/state/storage');
    const { workflowRunStoreKey } = await import('@/sync/store/domains/workflowRuns');
    const scope = { serverId: fixture.scope.serverId, accountId: 'alice' };
    expect(getStorage().getState().workflowRunsById[workflowRunStoreKey(runId, scope)]).toBeUndefined();
    expect(unhandledRejections).toEqual([]);
  } finally {
    process.off('unhandledRejection', onUnhandledRejection);
  }
});
