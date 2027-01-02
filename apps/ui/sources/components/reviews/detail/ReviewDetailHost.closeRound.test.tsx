import * as React from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { act } from 'react-test-renderer';
import { ACCOUNT_ENCRYPTION_SEAL_CURRENTNESS_PATH_V1 } from '@happier-dev/protocol/account/encryptionMode';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { ExecutionRunGetRequestSchema, ExecutionRunPublicStateSchema } from '@happier-dev/protocol/execution/runs/responseSchemas';
import { ReviewArtifactBodyV1Schema } from '@happier-dev/protocol/reviews/reviewArtifactV1';
import { RPC_METHODS, SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc';
import { standardCleanup } from '@/dev/testkit';
import { EXECUTION_RUN_CAPABILITIES_DESCRIBE_FIXTURE } from '@/dev/testkit/fixtures/executionRunCapabilitiesDescribe';
import { createPlainSessionByIdResponseFixture, createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { createArtifactStoreBoundary, createPlainArtifactHttpFixture } from '@/dev/testkit/harness/artifactStoreBoundary';
import { createSealingLegacyAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createAccountTokenForTests } from '@/dev/testkit/harness/homeGovernanceHarness';
import { createSessionReadBatchFetchBoundary } from '@/dev/testkit/harness/sessionReadBatchHttpBoundary';
import { t } from '@/text';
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
      if (workflow === 'settling') {
        expect(screen.findHostByTestId('review-detail:stop')?.props.accessibilityLabel).toBe(t('workflows.run.stopping'));
      } else {
        expect(screen.findHostByTestId('review-detail:stop')).toBeNull();
      }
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

it.each([
  { surface: 'agent', entry: 'Review page', linked: false },
  { surface: 'agent', entry: 'Review page', linked: false, encrypted: true },
  { surface: 'agent', entry: 'Document line', linked: false },
  { surface: 'ui', entry: 'Review page', linked: true },
  { surface: 'ui', entry: 'Review page', linked: true, stale: true },
] as const)('stops the Document reviewer started through the $surface Action ($entry, stale $stale, encrypted $encrypted)', async scenario => {
  const { surface, entry, linked } = scenario;
  const stale = 'stale' in scenario && scenario.stale;
  const encrypted = 'encrypted' in scenario && scenario.encrypted;
  const accountId = 'alice';
  const serverUrl = encrypted ? 'https://encrypted-stop-review.test' : 'https://stop-started-review.test';
  const serverIdentityId = 'srv_encrypted_review_stop';
  const secret = new Uint8Array(32).fill(37);
  const credentials = encrypted
    ? { token: createAccountTokenForTests(accountId, { currentAccount: true }), secret: encodeBase64(secret, 'base64url') }
    : undefined;
  const encryptedArtifacts = encrypted ? createArtifactStoreBoundary({ ownerAccountId: () => accountId, encryptionMode: 'e2ee' }) : null;
  const currentness = encrypted
    ? await createSealingLegacyAccountEncryptionCurrentnessFixture({ accountId, homeId: serverIdentityId, secret })
    : null;
  const { createActionExecutor } = await import('@happier-dev/protocol/actions/actionExecutor');
  const { createReviewRecordPortV1 } = await import('@happier-dev/protocol/reviews/reviewArtifactV1');
  const { ReviewRoundBindingV1Schema } = await import('@happier-dev/protocol/reviews/reviewRoundAddressV1');
  const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
  const sessionId = 's1';
  const machineId = 'm1';
  const documentId = 'saved-report';
  const identity = { runId: 'native-review', callId: 'review-call', sidechainId: 'review-call' };
  const expectedRef = { kind: 'execution' as const, runId: identity.runId, machineId, sessionId };
  let roundBinding: ReturnType<typeof ReviewRoundBindingV1Schema.parse> | undefined;
  let finishStop!: () => void;
  const reviewerExit = new Promise<void>(resolve => { finishStop = resolve; });
  let stopped = false;
  const stopRequests: unknown[] = [];
  let settle: () => Promise<unknown>;
  const observedRun = () => ({ ...identity, intent: 'review', backendTarget: { kind: 'builtInAgent', agentId: 'opencode' },
    permissionMode: 'read_only', retentionPolicy: 'resumable', runClass: 'bounded', ioMode: 'streaming',
    startedAtMs: 1, status: stopped ? 'cancelled' : 'running', ...(stopped ? { finishedAtMs: 2 } : {}),
    reviewRound: roundBinding });
  fixture = await createSessionFilesViewFixture({ serverUrl, accountId, sessionId, machineId,
    ...(credentials ? { credentials, serverIdentityId } : {}),
    request: createSessionReadBatchFetchBoundary(async (url, init) => {
      const { pathname: path, search } = new URL(String(url));
      if (currentness) {
        if (path === '/v1/account/project-rows/list') return Response.json({ status: 'listed', coverage: 'complete', rows: [] });
        if (path === '/v1/account/encryption') return Response.json({ mode: 'e2ee', updatedAt: 1 });
        if (path + search === ACCOUNT_ENCRYPTION_SEAL_CURRENTNESS_PATH_V1 || path === '/v1/account/encryption/currentness') {
          return Response.json(currentness);
        }
        const artifactResponse = encryptedArtifacts?.handle(path + search, init);
        if (artifactResponse) return artifactResponse;
      }
      if (path === '/v2/sessions/s1') return Response.json(createPlainSessionByIdResponseFixture(
        createSessionFixture({ id: sessionId, metadata: { path: '/repo', host: 'test', machineId } })));
      if (path === '/v1/reviews/comments') return Response.json({ items: [], cursor: null });
      if (path === '/v1/reviews/get' && roundBinding) {
        const { reviewId, roundOrdinal } = roundBinding;
        return Response.json({ review: { reviewId, projectSourceId: null, workflowId: null, workflowRunId: null,
          sourceSessionId: sessionId, sourceSessionSeq: 0, subjectKind: 'document', sourceKind: 'direct',
          state: stopped ? 'cancelled' : 'running', currentRoundOrdinal: roundOrdinal, startedAt: 1,
          finishedAt: stopped ? 2 : null, createdAt: 1, updatedAt: stopped ? 2 : 1,
          counts: { total: 0, needsDecision: 0 } },
          human: { reviewId, roundOrdinal, requests: [], verdicts: [], needsYou: { reviewId, roundOrdinal,
            reason: 'review_needs_you', needsYou: false, requestedVerdict: false, pendingDecisions: false, canSubmitVerdict: false } } });
      }
      return Response.json({}, { status: 404 });
    }),
    rpc: async request => {
      if (request.method === RPC_METHODS.CAPABILITIES_DESCRIBE) return EXECUTION_RUN_CAPABILITIES_DESCRIBE_FIXTURE;
      if (request.method === SESSION_RPC_METHODS.EXECUTION_RUN_LIST) return { runs: [observedRun()] };
      if (request.method === SESSION_RPC_METHODS.EXECUTION_RUN_GET) {
        const { runId } = ExecutionRunGetRequestSchema.parse(request.payload);
        return runId === identity.runId ? { run: observedRun() } : { ok: false, errorCode: 'execution_run_not_found' };
      }
      if (request.method !== SESSION_RPC_METHODS.EXECUTION_RUN_STOP) return { ok: false, errorCode: 'not_found' };
      stopRequests.push(request.payload);
      await reviewerExit;
      stopped = true;
      return { ok: true, status: 'cancelled' };
    },
  });
  const account = await captureLazyActionAccountContext(fixture.scope.serverId);
  try {
    const records = createReviewRecordPortV1(account.homeHubArtifactTransport);
    const start = createActionExecutor({
      reviewRecords: () => records,
      reviewEnginesList: async () => ({ items: [{ value: 'opencode', label: 'OpenCode' }] }),
      sessionStatusGet: async () => ({ session: { id: sessionId, createdAt: 1, updatedAt: 1, active: true,
        activeAt: 1, encryption: null, path: '/repo', machineId } }),
      artifactAction: async () => ({ artifact: { artifactId: documentId, header: { title: 'Saved report' },
        body: 'Review these recorded facts.', revision: { headerVersion: 1, bodyVersion: 1 },
        access: 'owner', publicAudience: 'none', seq: 1, createdAt: 1, updatedAt: 1 } }),
      executionRunCheckProtocolV2: async () => ({ ok: true, exactMachineId: machineId }),
      executionRunStart: async (target, request, options) => {
        expect(target).toBe(sessionId);
        roundBinding = ReviewRoundBindingV1Schema.parse((request.intentInput as { reviewRound: unknown }).reviewRound);
        // The Agent's older host admits a reviewer without returning its route to Review Start.
        if (linked) options?.onStartMachine?.(machineId);
        return stale ? { ...identity, runId: 'stale-review-run' } : identity;
      },
    });
    const admission = await start.execute('review.start', { scope: 'document', sessionId, instructions: 'Review the saved report.',
      subject: { kind: 'document', artifactId: documentId, bodyVersion: 1 },
      reviewers: [{ kind: 'engine', engineId: 'opencode' }] }, {
      surface, authority: surface === 'ui' ? 'present_user' : 'account_automation',
      defaultSessionId: sessionId, defaultSessionMachineId: machineId,
      serverId: fixture.scope.serverId, serverIdentityId: fixture.scope.serverId,
      ...(surface === 'agent' ? {
        actionCaller: { kind: 'session', sessionId, starterDepth: 0, turnDepth: 0 },
        callerPermissionMode: 'default',
        agentStartContext: { caller: { kind: 'session', sessionId, starterDepth: 0, turnDepth: 0 },
          baseline: { machineId, directory: '/repo' }, roles: {}, ledSubtreeSessionIds: [], workDepthLimit: 1,
          callerPermissionCeiling: 'default' },
      } : {}),
    });
    expect(admission, JSON.stringify(admission)).toMatchObject({ ok: true, result: { results: [{ ok: true, result: { runId: stale ? 'stale-review-run' : identity.runId } }] } });
    const binding = ReviewRoundBindingV1Schema.parse(observedRun().reviewRound);
    const reviewId = binding.reviewId;
    const record = () => records.read(reviewId);
    if (encryptedArtifacts) {
      expect(encryptedArtifacts.read(reviewId)).toMatchObject({ encryptionMode: 'e2ee' });
      expect(JSON.stringify(encryptedArtifacts.read(reviewId))).not.toContain('Review the saved report.');
    }
    const storedRound = (await record())?.rounds[0];
    const linkedRef = stale ? { ...expectedRef, runId: 'stale-review-run' } : expectedRef;
    expect(storedRound).toMatchObject({ state: 'running', runs: linked ? [linkedRef] : [] });
    settle = () => records.settle({ ...binding, outcome: 'cancelled', finishedAt: Date.now(), runs: [expectedRef] });
    const artifact = await account.readArtifactContent(reviewId);
    if (!artifact) throw new Error('Review Action did not keep its record');
    const { ReviewDetailHost } = await import('./ReviewDetailHost');
    const { useDocumentReview } = await import('@/components/artifacts/review/useDocumentReview');
    const { useDocumentReviewSteps } = await import('@/components/artifacts/review/DocumentReviewSteps');
    const scope = account.accountLifetime.scope;
    const document: DecryptedArtifact = {
      id: documentId, sourceServerId: scope.serverId, title: 'Saved report', isDecrypted: true,
      header: { title: 'Saved report' }, body: 'Review these recorded facts.', ownerAccountId: scope.accountId,
      access: 'owner', storageMode: 'plain', headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1,
    };
    function OpenDocumentLine() {
      const review = useDocumentReview({ artifactId: documentId, shownVersion: 1, reviewAddress: binding, enabled: true, scope });
      const { end } = useDocumentReviewSteps({ review, artifact: document, scope, lifetime: account.accountLifetime,
        canStart: true, canChange: true, earlier: false, column: null });
      return <>{end}</>;
    }
    const isDocumentLine = entry === 'Document line';
    const stopButton = isDocumentLine ? 'document-review:stop' : 'review-detail:stop';
    const screen = await fixture.render(isDocumentLine ? <OpenDocumentLine />
      : <ReviewDetailHost artifact={artifact.artifact} bodyState="ready" onRetry={() => {}} />);
    try {
      await vi.waitFor(() => expect(screen.findHostByTestId(stopButton)).not.toBeNull(), { timeout: 5000 });
      const press = screen.pressByTestIdAsync(stopButton);
      void press.catch(() => undefined);
      try {
        await vi.waitFor(() => expect(stopRequests).toEqual([expect.objectContaining({ runId: identity.runId })]));
        expect((await record())?.rounds[0]?.state).toBe('running');
        await vi.waitFor(() => expect(screen.getTextContent()).toContain(t('workflows.run.stopping')));
      } finally { finishStop(); await press; }
      // An answered Stop can't be pressed again while the page has not read that its round ended.
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 250)); });
      const answeredStop = screen.findHostByTestId(stopButton);
      if (answeredStop) expect(answeredStop.props.disabled).toBe(true);
      await settle();
      await vi.waitFor(async () => expect((await record())?.rounds[0]).toMatchObject({
        state: 'cancelled', runs: [expectedRef],
      }), { timeout: 5000 });
    } finally { await screen.unmount(); }
  } finally { account.dispose(); }
}, 30_000);
