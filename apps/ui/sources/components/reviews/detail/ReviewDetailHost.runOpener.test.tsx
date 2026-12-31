import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, expect, it, vi } from 'vitest';
import { ExecutionRunGetRequestSchema, ExecutionRunPublicStateSchema } from '@happier-dev/protocol/execution/runs/responseSchemas';
import { RPC_METHODS, SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc';
import { standardCleanup } from '@/dev/testkit';
import { EXECUTION_RUN_CAPABILITIES_DESCRIBE_FIXTURE } from '@/dev/testkit/fixtures/executionRunCapabilitiesDescribe';
import { createPlainArtifactHttpFixture } from '@/dev/testkit/harness/artifactStoreBoundary';
import { createSessionFilesViewFixture, installSessionFilesViewBoundaries, prepareSessionFilesViewTestkit } from '@/components/sessions/files/views/sessionFilesViewTestkit';
import { CurrentUiContextCommandsProvider, useCurrentUiContextComposedCommands } from '@/components/appShell/currentUiContext/CurrentUiContextCommands';
import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import type { DecryptedArtifact } from '@/sync/domains/artifacts/artifactTypes';

installSessionFilesViewBoundaries({ platformOS: 'web' });
const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
// Keep the real custom Run content inside the test's platform modal and router boundaries.
const modal = createModalModuleMock({ renderCustomModals: true });
const navigation = createExpoRouterMock();
vi.doMock('@/modal', () => modal.module);
vi.doMock('expo-router', () => navigation.module);
await prepareSessionFilesViewTestkit();

let fixture: Awaited<ReturnType<typeof createSessionFilesViewFixture>> | undefined;
afterEach(async () => {
  modal.spies.hideAll();
  navigation.spies.push.mockClear();
  standardCleanup();
  await fixture?.dispose();
  fixture = undefined;
});

it.each([
  { name: 'keeps the Run refusal on the addressed detached reviewer', running: false },
  { name: 'stops the selected round’s addressed detached reviewer', running: true },
])('$name in Review Detail', async ({ running }) => {
  const reviewId = 'opening-review';
  const reviewTitle = 'Review to inspect';
  const runId = 'reviewer-child-run';
  const deniedRun = ExecutionRunPublicStateSchema.parse({
    runId, callId: 'reviewer-call', sidechainId: 'reviewer-side', intent: 'review',
    backendTarget: { kind: 'builtInAgent', agentId: 'claude' }, permissionMode: 'default',
    retentionPolicy: 'resumable', runClass: 'bounded', ioMode: 'streaming',
    status: running ? 'running' : 'succeeded', startedAtMs: 1,
  });
  fixture = await createSessionFilesViewFixture({
    serverUrl: 'https://refused-review-run.test', machineId: 'reviewer-machine',
    request: async url => new URL(String(url)).pathname === '/v1/reviews/comments'
      ? Response.json({ items: [], cursor: null }) : Response.json({}, { status: 404 }),
    rpc: request => {
      if (request.method === RPC_METHODS.CAPABILITIES_DESCRIBE) return EXECUTION_RUN_CAPABILITIES_DESCRIBE_FIXTURE;
      if (request.method === SESSION_RPC_METHODS.EXECUTION_RUN_STOP) return { ok: true, status: 'cancelled' };
      if (request.method !== SESSION_RPC_METHODS.EXECUTION_RUN_GET) return undefined;
      const input = ExecutionRunGetRequestSchema.parse(request.payload);
      expect(input.runId).toBe(runId);
      return !running && input.includeStructured ? { ok: false, errorCode: 'execution_run_not_found', error: 'Not found' } : { run: deniedRun };
    },
  });
  const { scope, requests } = fixture;
  const artifact: DecryptedArtifact = {
    id: reviewId, sourceServerId: scope.serverId, title: reviewTitle, isDecrypted: true,
    header: { kind: 'review.v1', v: 1, reviewId, title: reviewTitle },
    body: JSON.stringify({ v: 1, rounds: [{
      ordinal: 1, state: running ? 'running' : 'completed', startedAt: 1, finishedAt: running ? null : 2,
      reviewerIds: ['reviewer'], reviewerDisplayNames: { reviewer: 'Security reviewer' },
      runs: [{ kind: 'execution', machineId: scope.machineId, runId }],
      ...(running ? {} : { reviewerOutcomes: [{ reviewerId: 'reviewer', outcome: 'completed', runId }] }),
    }] }),
    ownerAccountId: 'alice', access: 'owner', storageMode: 'plain', headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1,
  };
  fixture.artifacts.replaceStoredRow(createPlainArtifactHttpFixture(artifact, 'alice'));
  const { ReviewDetailHost } = await import('./ReviewDetailHost');
  const { ModalProvider } = modal.module;
  let commands: ReturnType<typeof useCurrentUiContextComposedCommands> = [];
  function ObserveCommands() { commands = useCurrentUiContextComposedCommands(); return null; }
  function OpenReview() {
    const { binding } = useServerCredentialAccountScopeBinding(scope.serverId);
    return <CurrentUiContextCommandsProvider authority={binding}>
      <ObserveCommands />
      <ModalProvider><ReviewDetailHost artifact={artifact} bodyState="ready" onRetry={() => {}} /></ModalProvider>
    </CurrentUiContextCommandsProvider>;
  }
  const screen = await fixture.render(<OpenReview />);
  try {
    await vi.waitFor(() => expect(screen.findHostByTestId('review-detail:panel:findings')).not.toBeNull());
    if (running) {
      await vi.waitFor(() => expect(requests).toContainEqual(expect.objectContaining({
        method: SESSION_RPC_METHODS.EXECUTION_RUN_GET, targetId: scope.machineId,
        payload: expect.objectContaining({ runId }),
      })), { timeout: 5000 });
      await act(async () => {});
      expect(screen.findHostByTestId('review-detail:stop'), 'the selected running execution offers Stop').not.toBeNull();
      await screen.pressByTestIdAsync('review-detail:stop');
      await vi.waitFor(() => expect(requests).toContainEqual(expect.objectContaining({
        method: SESSION_RPC_METHODS.EXECUTION_RUN_STOP, targetId: scope.machineId,
        payload: expect.objectContaining({ runId }),
      })));
      return;
    }
    const command = commands.find(row => row.description?.includes('Open a Review tab'))?.command;
    if (command?.kind !== 'hostLocal') throw new Error('Missing mounted Review tab command');
    await act(async () => {
      expect(await command.invoke({ input: { tab: 'runs' }, signal: new AbortController().signal,
        context: { surface: 'agent' } })).toMatchObject({ ok: true });
    });
    expect(screen.findHostByTestId('review-detail:panel:runs')).not.toBeNull();
    const runTestId = `review-detail:run:${runId}`;
    const row = screen.findByTestId(runTestId);
    expect(row?.props.onPress ?? row?.props.onClick, 'an admitted reviewer row opens the addressed Run').toBeTypeOf('function');
    const readsBeforeOpen = fixture.requests.length;
    await screen.pressByTestIdAsync(runTestId);
    await vi.waitFor(() => expect(screen.findHostByTestId('session-run-details-gone')).not.toBeNull());
    expect(navigation.spies.push).not.toHaveBeenCalled();
    expect(fixture.requests.slice(readsBeforeOpen)).toContainEqual(expect.objectContaining({
      method: SESSION_RPC_METHODS.EXECUTION_RUN_GET, targetId: scope.machineId,
      payload: expect.objectContaining({ runId, includeStructured: true }),
    }));
  } finally { await screen.unmount(); }
});

it.each([
  ['needs approval', { kind: 'permission_required', requestIds: ['shell'] }, 'sessionAgentActivity.attention.permission', 'inbox.work.detail.openApproval'],
  ['asks a question', { kind: 'user_action_required', requestIds: ['ask'] }, 'sessionAgentActivity.attention.userAction', 'session.reviewFindings.actions.answerQuestion'],
  ['does both', { kind: 'permission_required', requestIds: ['shell', 'ask'], questionRequestIds: ['ask'] }, 'sessionAgentActivity.attention.both', 'inbox.work.detail.openApproval'],
] as const)('says a reviewer %s and opens its Run to answer', async (_what, attention, waits, action) => {
  const reviewId = 'waiting-review';
  const runId = 'waiting-run';
  fixture = await createSessionFilesViewFixture({
    serverUrl: 'https://waiting-review-run.test', machineId: 'reviewer-machine',
    request: async url => new URL(String(url)).pathname === '/v1/reviews/comments'
      ? Response.json({ items: [], cursor: null }) : Response.json({}, { status: 404 }),
    rpc: request => {
      if (request.method === RPC_METHODS.CAPABILITIES_DESCRIBE) return EXECUTION_RUN_CAPABILITIES_DESCRIBE_FIXTURE;
      if (request.method !== SESSION_RPC_METHODS.EXECUTION_RUN_GET) return undefined;
      return { run: ExecutionRunPublicStateSchema.parse({
        runId, callId: 'call', sidechainId: 'side', intent: 'review',
        backendTarget: { kind: 'builtInAgent', agentId: 'claude' }, permissionMode: 'default',
        retentionPolicy: 'resumable', runClass: 'bounded', ioMode: 'streaming', status: 'running', startedAtMs: 1,
        attention,
      }) };
    },
  });
  const { scope } = fixture;
  const artifact: DecryptedArtifact = {
    id: reviewId, sourceServerId: scope.serverId, title: 'Waiting', isDecrypted: true,
    header: { kind: 'review.v1', v: 1, reviewId, title: 'Waiting' },
    body: JSON.stringify({ v: 1, rounds: [{ ordinal: 1, state: 'running', startedAt: 1, finishedAt: null,
      reviewerIds: ['reviewer'], runs: [{ kind: 'execution', machineId: scope.machineId, runId }] }] }),
    ownerAccountId: 'alice', access: 'owner', storageMode: 'plain', headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1,
  };
  fixture.artifacts.replaceStoredRow(createPlainArtifactHttpFixture(artifact, 'alice'));
  const { ReviewDetailHost } = await import('./ReviewDetailHost');
  const { ReviewDetailView } = await import('./ReviewDetailView');
  const { t } = await import('@/text');
  const { ModalProvider } = modal.module;
  const screen = await fixture.render(<ModalProvider><ReviewDetailHost artifact={artifact} bodyState="ready" onRetry={() => {}} /></ModalProvider>);
  try {
    const label = t(waits);
    await vi.waitFor(() => expect(screen.findByType(ReviewDetailView).props.rounds[0].groups[0].participants[0])
      .toMatchObject({ state: label, tone: 'attention' }), { timeout: 5000 });
    expect(screen.findByType(ReviewDetailView).props.glance).toMatchObject({ sentence: label, tone: 'attention' });
    expect(screen.findByType(ReviewDetailView).props.primaryAction).toMatchObject({ testID: 'review-detail:waiting-run', title: t(action) });
    expect(t(action)).not.toBe(action);
    await screen.pressByTestIdAsync('review-detail:waiting-run');
    await vi.waitFor(() => expect(modal.spies.show).toHaveBeenCalledWith(expect.objectContaining({
      props: expect.objectContaining({ runId, serverId: scope.serverId, workspace: { machineId: scope.machineId } }) })));
  } finally { await screen.unmount(); }
});
