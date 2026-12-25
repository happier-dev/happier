import * as React from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { ExecutionRunGetRequestSchema, ExecutionRunPublicStateSchema } from '@happier-dev/protocol/execution/runs/responseSchemas';
import { ReviewArtifactBodyV1Schema } from '@happier-dev/protocol/reviews/reviewArtifactV1';
import { RPC_METHODS, SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc';
import { standardCleanup } from '@/dev/testkit';
import { EXECUTION_RUN_CAPABILITIES_DESCRIBE_FIXTURE } from '@/dev/testkit/fixtures/executionRunCapabilitiesDescribe';
import { createPlainSessionByIdResponseFixture, createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { createPlainArtifactHttpFixture } from '@/dev/testkit/harness/artifactStoreBoundary';
import { createSessionReadBatchFetchBoundary } from '@/dev/testkit/harness/sessionReadBatchHttpBoundary';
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

const WORKFLOW_RUN_ID = '55555555-5555-4555-8555-555555555555';

// A round nothing works on any more ends when the person says so; one that may still be worked on does not.
it.each([
  { name: 'its Workflow run ended', workflow: 'ended', closes: true },
  { name: 'its Workflow run never began', workflow: 'missing', closes: true },
  { name: 'it never got a Run', closes: true },
  { name: 'its Runs ended', runs: ['run-a', 'run-b'], closes: true },
  { name: 'one of its Runs still works', runs: ['run-a', 'run-working'], closes: false },
  { name: 'the computer of its Runs is offline', runs: ['run-a', 'run-offline'], closes: false },
  { name: 'its ended Workflow run still waits for its computer', workflow: 'settling', closes: false },
  { name: 'the Home cannot say what became of its Workflow run', workflow: 'unread', closes: false },
  { name: 'somebody else asked for it and its Workflow run is not shown', workflow: 'missing', requestedBy: 'bob', closes: false },
  { name: 'the person may only read it', access: 'view', closes: false },
] as const)('Stop reviewing closes a running round when $name: $closes', async scenario => {
  const workflow = 'workflow' in scenario ? scenario.workflow : undefined;
  const runs = 'runs' in scenario ? scenario.runs ?? [] : [];
  const reviewId = 'round-without-work';
  const { createWorkflowRunSummaryFixture } = await import('@/dev/testkit/fixtures/workflowRunFixtures');
  const reads: string[] = [];
  fixture = await createSessionFilesViewFixture({
    serverUrl: 'https://round-without-work.test', accountId: 'alice',
    request: createSessionReadBatchFetchBoundary(async (url, init) => {
      const path = new URL(String(url)).pathname;
      if (path === '/v2/sessions/s1') return Response.json(createPlainSessionByIdResponseFixture(
        createSessionFixture({ id: 's1', metadata: { path: '/repo', host: 'test', machineId: 'm1' } })));
      if (path === '/v1/sessions/s1/turns') return Response.json({ v: 1, sessionId: 's1', updatedAt: 1, turns: [] });
      if (path === '/v3/automations/runs/workflow-storage') {
        const input = JSON.parse(String(init?.body)) as { operation?: string };
        if (input.operation === 'list') reads.push('workflow');
        if (input.operation === 'list' && workflow === 'missing') return Response.json({ runs: [], acceptedEnvelopesByRunId: {},
          displayEnvelopesByRunId: {}, keyCensusByRunId: {} });
      }
      return path === '/v1/reviews/comments' ? Response.json({ items: [], cursor: null }) : Response.json({}, { status: 404 });
    }),
    rpc: request => {
      if (request.method === RPC_METHODS.CAPABILITIES_DESCRIBE) return EXECUTION_RUN_CAPABILITIES_DESCRIBE_FIXTURE;
      if (request.method !== SESSION_RPC_METHODS.EXECUTION_RUN_GET) return undefined;
      const { runId } = ExecutionRunGetRequestSchema.parse(request.payload);
      reads.push(runId);
      if (runId === 'run-offline') return { ok: false, errorCode: 'machine_offline', error: 'Disconnected' };
      return { run: ExecutionRunPublicStateSchema.parse({ runId, callId: `call-${runId}`, sidechainId: `sidechain-${runId}`, intent: 'review',
        backendTarget: { kind: 'builtInAgent', agentId: 'opencode' }, permissionMode: 'read_only', retentionPolicy: 'resumable',
        runClass: 'bounded', ioMode: 'streaming', startedAtMs: 1,
        ...(runId === 'run-working' ? { status: 'running' } : { status: 'cancelled', finishedAtMs: 2 }) }) };
    },
  });
  const accountId = 'alice';
  const machineId = fixture.scope.machineId;
  const requestedBy = { actorKind: 'person', accountId: 'requestedBy' in scenario ? scenario.requestedBy : accountId };
  const artifact: DecryptedArtifact = { id: reviewId, sourceServerId: fixture.scope.serverId, title: 'Code review', isDecrypted: true,
    header: { kind: 'review.v1', v: 1, reviewId, title: 'Code review', requestedBy },
    body: JSON.stringify({ v: 1, rounds: [{ ordinal: 1, state: 'running', startedAt: 1, finishedAt: null, reviewerIds: ['first', 'second'],
      runs: workflow ? [{ kind: 'workflow', runId: WORKFLOW_RUN_ID }]
        : runs.map(runId => ({ kind: 'execution', runId, sessionId: 's1', machineId })) }] }),
    ownerAccountId: accountId, access: 'access' in scenario ? scenario.access : 'owner', storageMode: 'plain',
    headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 };
  fixture.artifacts.replaceStoredRow(createPlainArtifactHttpFixture(artifact, accountId));
  if (workflow === 'ended' || workflow === 'settling') {
    const { getStorage } = await import('@/sync/domains/state/storage');
    const { workflowRunRowFromSummary } = await import('@/sync/store/domains/workflowRuns');
    getStorage().getState().upsertWorkflowRuns([workflowRunRowFromSummary(createWorkflowRunSummaryFixture({ id: WORKFLOW_RUN_ID,
      ownerAccountId: accountId, machineId, origin: { kind: 'direct' }, state: 'cancelled',
      workflowCustodyState: workflow === 'ended' ? 'settled' : 'pending', availability: { cancel: false } }))],
    { serverId: fixture.scope.serverId, accountId });
  }
  const { ReviewDetailHost } = await import('./ReviewDetailHost');
  const { ReviewDetailView } = await import('./ReviewDetailView');
  const screen = await fixture.render(<ReviewDetailHost artifact={artifact} bodyState="ready" onRetry={() => {}} />);
  const stored = () => ReviewArtifactBodyV1Schema.parse(JSON.parse(fixture!.artifacts.readPlainBody(reviewId)!)).rounds[0];
  try {
    await vi.waitFor(() => expect(screen.findAllByType(ReviewDetailView)).toHaveLength(1), { timeout: 5000 });
    await vi.waitFor(() => expect(reads).toEqual(expect.arrayContaining([...runs,
      ...(workflow === 'missing' || workflow === 'unread' ? ['workflow'] : [])])), { timeout: 5000 });
    if (!scenario.closes) {
      await new Promise(resolve => setTimeout(resolve, 50));
      expect(screen.findHostByTestId('review-detail:stop')).toBeNull();
      expect(stored()?.state).toBe('running');
      return;
    }
    await vi.waitFor(() => expect(screen.findHostByTestId('review-detail:stop')).not.toBeNull(), { timeout: 5000 });
    await screen.pressByTestIdAsync('review-detail:stop');
    await vi.waitFor(() => expect(stored()).toMatchObject({ state: 'cancelled', reviewerOutcomes: [
      { reviewerId: 'first', outcome: 'cancelled' }, { reviewerId: 'second', outcome: 'cancelled' }] }), { timeout: 5000 });
    expect(stored()?.runs).toMatchObject(workflow ? [{ kind: 'workflow', runId: WORKFLOW_RUN_ID }] : runs.map(runId => ({ runId })));
  } finally { await screen.unmount(); }
});
