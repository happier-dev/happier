import * as React from 'react';
import { Pressable, Text } from 'react-native';
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest';
import { RPC_METHODS, SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc';
import { ExecutionRunGetRequestSchema, ExecutionRunGetResponseSchema, ExecutionRunPublicStateSchema, type ExecutionRunPublicState } from '@happier-dev/protocol/execution/runs/responseSchemas';
import { REVIEW_ARTIFACT_KIND_V1, type ReviewArtifactV1 } from '@happier-dev/protocol/reviews/reviewArtifactV1';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { ActionIdSchema } from '@happier-dev/protocol/actions/actionIds';
import { actionSpecToActionDefinitionV1 } from '@happier-dev/protocol/actions/actionCatalog';
import { StrictJsonValueSchema } from '@happier-dev/protocol/json/strictJsonValue';
import { ReviewStartInputSchema } from '@happier-dev/protocol/reviews/reviewStart';
import { buildReviewStepsWorkflowV1 } from '@happier-dev/protocol/workflows/builtins/reviewAndConverge';
import { materializeWorkflowAcceptedSnapshotV1 } from '@happier-dev/protocol/workflows/materializeWorkflowAcceptedSnapshotV1';
import { ACP_CATALOG_ROWS_ROUTE_V1 } from '@happier-dev/protocol/acp/catalog/catalogRowsV1';
import { WorkflowRunRecipientCensusResponseV1Schema } from '@happier-dev/protocol/workflows/workflowRunKeyV1';
import { sealWorkflowAcceptedSnapshotStoredEnvelopeV1, serializeWorkflowStoredContentEnvelopeV1 } from '@happier-dev/protocol/workflows/workflowStoredContentV1';
import { createWorkflowRunSummaryFixture } from '@/dev/testkit/fixtures/workflowRunFixtures';
import { bindExternalActionExecutionAuthorizationHttpPathV1, ExternalActionExecutionAuthorizationRequestV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import type { ScmComparisonSource } from '@happier-dev/protocol/scm/comparison';
import { act, flushHookEffects, renderHook, renderScreen, standardCleanup } from '@/dev/testkit';
import { installRealActionExecutorModuleLoader } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { createProviderSettingsAccountHarness } from '@/dev/testkit/harness/providerSettingsHarness';
import { installSessionActionRpcBoundary } from '@/dev/testkit/harness/sessionActionRpcBoundary';
import { answerExternalActionAccountForHome } from '@/dev/testkit/harness/externalActionAccountHttpBoundary';
import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { scmNetworkSnapshot } from '@/hooks/session/sourceControl/scmNetworkTestHarness';
import { EXECUTION_RUN_CAPABILITIES_DESCRIBE_FIXTURE } from '@/dev/testkit/fixtures/executionRunCapabilitiesDescribe';
import { notifyExecutionRunActivity } from '@/sync/runtime/executionRuns/executionRunActivityBus';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { Modal, ModalProvider } from '@/modal';
import { t } from '@/text';
import type { ReviewNewRoundReviewer } from './ReviewNewRoundDialog';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock({ renderCustomModals: true }).module);

const scmProvider = { id: 'github', kind: 'github' as const, displayName: 'GitHub', baseUrl: 'https://github.com',
  urlSafety: { allowedSchemes: ['https:'] } };
const machines = [createMachineFixture({ id: 'selected-machine', activeAt: Date.now() })];
const account = createProviderSettingsAccountHarness();
let run: ExecutionRunPublicState | null = null;
let headerReads = 0;
const modelReads = new Map<string, unknown>();
const rpcRequests = installSessionActionRpcBoundary(request => {
  if (request.method === `selected-machine:${RPC_METHODS.CAPABILITIES_DESCRIBE}`) return EXECUTION_RUN_CAPABILITIES_DESCRIBE_FIXTURE;
  if (request.method === `selected-machine:${SESSION_RPC_METHODS.EXECUTION_RUN_GET}`) {
    const input = ExecutionRunGetRequestSchema.parse(request.params);
    expect(input.runId).toBe('retained-run');
    headerReads++;
    return ExecutionRunGetResponseSchema.parse({ run });
  }
  const read = modelReads.get(request.method);
  if (read) return read;
  throw new Error(`Unexpected daemon RPC: ${request.method}`);
});
const { useReviewNewRound } = await import('./useReviewNewRound');
let disposeExecutor: (() => void) | undefined;
beforeAll(async () => { disposeExecutor = await installRealActionExecutorModuleLoader(); });
afterAll(() => disposeExecutor?.());
afterEach(async () => { (await import('@/modal')).Modal.hideAll(); await standardCleanup(); await account.reset(); rpcRequests.length = 0; headerReads = 0; run = null; modelReads.clear(); });

const review: ReviewArtifactV1 = { kind: REVIEW_ARTIFACT_KIND_V1, v: 1, reviewId: 'retained-review', title: 'Review', rounds: [{
  ordinal: 1, state: 'completed', startedAt: 1, finishedAt: 2, reviewerIds: ['step-1-reviewer-1'],
  runs: [{ kind: 'execution', machineId: 'selected-machine', runId: 'retained-run' }],
}] };
const people: readonly never[] = [];
function Harness({ scope, record = review, reviewers = people, newCommits }: Readonly<{
  scope: ServerAccountScope; record?: ReviewArtifactV1; reviewers?: readonly ReviewNewRoundReviewer[]; newCommits?: boolean;
}>) {
  const round = useReviewNewRound({ scope, record, canEdit: true, people: reviewers });
  return <ModalProvider><Pressable testID="open-new-round" accessibilityRole="button"
    accessibilityState={{ disabled: !round.available }} disabled={!round.available}
    onPress={() => round.open(...(newCommits ? ['new_commits'] as const : []))}>
    <Text>New round</Text></Pressable>
    <Pressable testID="change-engine" accessibilityRole="button" disabled={!round.changeEngine} /></ModalProvider>;
}

async function restoreRoundAccount() {
  await account.restore({ machines, currentAccount: true, serverIdentityId: 'srv_new_round',
    settings: { experiments: true, featureToggles: { 'execution.runs': true } } });
  const { storage } = await import('@/sync/domains/state/storage');
  const scope = storage.getState().profileScope;
  if (!scope) throw new Error('Expected the mounted Account scope');
  await answerExternalActionAccountForHome(account.home, scope.serverId, {
    machineId: 'selected-machine', actionId: 'review.engines.list', tokenEpoch: 0, requesterInvocation: 'none',
    execute: () => ({ items: [{ engineId: 'opencode', value: 'opencode', label: 'OpenCode', enabled: true,
      capabilities: { structuredNarration: false } }] }),
  });
  return scope;
}

async function serveAcceptedReview(scope: ServerAccountScope, reviewers: ReturnType<typeof ReviewStartInputSchema.parse>['reviewers']) {
  const built = buildReviewStepsWorkflowV1(ReviewStartInputSchema.parse({ scope: 'repository', instructions: 'Review the repository.', reviewers }),
    { reviewId: review.reviewId, roundOrdinal: 1 });
  const admitted = await materializeWorkflowAcceptedSnapshotV1({ definition: built.definition,
    context: { source: { kind: 'inline' }, inputs: built.inputs, machineId: 'selected-machine', executionTarget: { kind: 'session' },
      workspaceTarget: { project: { machineId: 'selected-machine', directory: '/repo', checkoutRootPath: '/repo' } },
      origin: { kind: 'direct' }, authorization: { principal: { kind: 'host' } } },
    admission: { kind: 'user' }, effects: {
      resolveTargetAvailability: async () => true,
      readActionContract: async actionId => {
        const action = actionSpecToActionDefinitionV1(getActionSpec(ActionIdSchema.parse(actionId)));
        return { inputSchema: StrictJsonValueSchema.parse(action.inputSchema), outputSchema: StrictJsonValueSchema.parse(action.outputSchema ?? {}) };
      },
    } });
  if (!admitted.ok) throw new Error(JSON.stringify(admitted.error));
  const ownerAccountId = scope.accountId;
  const workflow = createWorkflowRunSummaryFixture({ id: '11111111-1111-4111-8111-111111111111', machineId: 'selected-machine', ownerAccountId });
  const acceptedEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({ mode: 'plain',
    binding: { v: 1, purpose: 'accepted_snapshot', accountId: ownerAccountId, runId: workflow.id }, acceptedSnapshot: admitted.snapshot }));
  const keyCensus = WorkflowRunRecipientCensusResponseV1Schema.parse({ runId: workflow.id, ownerAccountId, access: 'owner',
    encryptionMode: 'plain', visibleTeamId: null, dataEncryptionKey: null, callerDataEncryptionKey: null, recipients: [],
    ownerAccountCurrentness: { mode: 'plain', version: 1, contentKeyFingerprint: null } });
  account.home.answer(scope.serverId, '/v3/automations/runs/workflow-storage', { select: input => {
    if (input && typeof input === 'object' && 'operation' in input) {
      if (input.operation === 'get' && 'runId' in input && input.runId !== workflow.id) return { status: 404, body: { error: 'run_not_found' } };
      if (input.operation === 'get') return { body: { run: workflow, acceptedEnvelope, keyCensus, checkpointEnvelope: null, resultEnvelope: null } };
      if (input.operation === 'run-key.census') return { body: keyCensus };
    }
    throw new Error('Unexpected Workflow storage read');
  } });
  return { ...review, rounds: [{ ...review.rounds[0]!, runs: [{ kind: 'workflow' as const, runId: workflow.id }] }] };
}

it('requires the current Document version before offering a new round or retries', async () => {
  const scope = await restoreRoundAccount();
  const review = await serveAcceptedReview(scope, [{ kind: 'engine', engineId: 'opencode' }]);
  const subject = { kind: 'document' as const, artifactId: 'letter', bodyVersion: 2 };
  const record = { ...review, rounds: [{ ...review.rounds[0]!, subject }] };
  const hook = await renderHook<ReturnType<typeof useReviewNewRound>, { version?: number }>(({ version }) => useReviewNewRound({
    scope, record, canEdit: true, people,
    subject: version === undefined ? undefined : { ...subject, bodyVersion: version },
  }), { initialProps: { version: 3 } });
  try {
    await vi.waitFor(() => expect(hook.getCurrent().available).toBe(true));
    expect(hook.getCurrent().retry).toBeTypeOf('function');
    expect(hook.getCurrent().tryAgain).toBeTypeOf('function');

    await hook.rerender({});
    expect(hook.getCurrent()).toMatchObject({ available: false, retry: null, tryAgain: null });
  } finally { await hook.unmount(); }
});

it('previews the current required person alongside the accepted executable reviewer', async () => {
  const scope = await restoreRoundAccount();
  const record = await serveAcceptedReview(scope, [{ kind: 'engine', engineId: 'opencode' },
    { kind: 'person', principal: { kind: 'account', accountId: scope.accountId }, required: false }]);
  const screen = await renderScreen(<Harness scope={scope} record={record}
    reviewers={[{ id: 'bob', label: 'Bob', mark: null, continuity: 'asked_again', required: true }]} />);
  try {
    await screen.pressByTestIdAsync('open-new-round');
    await vi.waitFor(() => expect(screen.findHostByTestId('review-new-round:reviewer:step-1-reviewer-1:engine')).not.toBeNull());
    expect(screen.getTextContent()).toContain('Bob');
    expect(screen.getTextContent()).toContain(t('reviewWalkthrough.detail.required'));
    expect(screen.getTextContent()).not.toContain(t('reviewWalkthrough.detail.optional'));
  } finally { await screen.unmount(); }
});

it.each(['native', 'Workflow'] as const)('retains the Team resource when confirming the same Agent in a %s round', async source => {
  const scope = await restoreRoundAccount();
  const teamCredentialModel = { kind: 'team_credential_provider_model' as const, agentTargetKey: 'agent:happier.agent.opencode/opencode',
    modelId: 'shared-model', teamId: 'team', resourceId: 'team-provider', expectedResourceRevision: 7, deliveryMode: 'brokered' as const };
  account.home.answer(scope.serverId, ACP_CATALOG_ROWS_ROUTE_V1, { body: { status: 'present', revision: 1,
    content: { t: 'plain', v: { v: 1, definitions: [] } } } });
  // This personal model has the same ID as the Team resource the reviewer already uses.
  modelReads.set(`selected-machine:${RPC_METHODS.CAPABILITIES_INVOKE}`, {
    ok: true, result: { source: 'dynamic', supportsFreeform: false,
      availableModels: [{ id: teamCredentialModel.modelId, name: teamCredentialModel.modelId }] },
  });
  const workflow = source === 'Workflow';
  const record = workflow ? await serveAcceptedReview(scope, [{ kind: 'engine', engineId: 'opencode', teamCredentialModel }]) : review;
  if (!workflow) run = ExecutionRunPublicStateSchema.parse({ runId: 'retained-run', callId: 'call', sidechainId: 'sidechain',
    intent: 'review', backendTarget: { kind: 'builtInAgent', agentId: 'opencode' },
    resolvedSelection: { source: 'explicit', modelId: teamCredentialModel.modelId, teamCredentialModel },
    permissionMode: 'read_only', retentionPolicy: 'resumable', runClass: 'bounded', ioMode: 'request_response',
    status: 'succeeded', startedAtMs: 1, finishedAtMs: 2 });
  const launches: unknown[] = [];
  if (workflow) {
    await answerExternalActionAccountForHome(account.home, scope.serverId, {
      machineId: 'selected-machine', actionId: 'workflow.run.start', tokenEpoch: 0,
      execute(input) {
        launches.push(input);
        return { run: createWorkflowRunSummaryFixture({ id: (input as { runId: string }).runId, ownerAccountId: scope.accountId,
          origin: { kind: 'direct' }, machineId: 'selected-machine' }), admission: 'created' };
      },
    });
  } else {
    await answerExternalActionAccountForHome(account.home, scope.serverId, {
      machineId: 'selected-machine', actionId: 'review.new_round', tokenEpoch: 0,
      execute(input) {
        launches.push(getActionSpec('review.new_round').inputSchema.parse(input));
        return { ok: true, result: { runId: 'next-run', callId: 'next-call', sidechainId: 'next-sidechain',
          reviewRound: { reviewId: review.reviewId, roundOrdinal: 2 } } };
      },
    });
  }
  const { AgentInputChipPickerPopover } = await import('@/components/sessions/agentInput/components/AgentInputChipPickerPopover');
  const { InjectedAuthProvider } = await import('@/auth/context/AuthContext');
  const screen = await renderScreen(
    <InjectedAuthProvider credentials={account.credentials}><Harness scope={scope} record={record} /></InjectedAuthProvider>,
  );
  try {
    await screen.pressByTestIdAsync('open-new-round');
    const reviewerId = workflow ? 'step-1-reviewer-1' : 'retained-run';
    const pickerId = `review-new-round:reviewer:${reviewerId}:engine`;
    await vi.waitFor(() => expect(screen.findHostByTestId(pickerId)).not.toBeNull());
    await screen.pressByTestIdAsync(pickerId);
    const picker = await vi.waitFor(() => {
      const field = screen.findByType(AgentInputChipPickerPopover);
      expect(field.props.options).toContainEqual(expect.objectContaining({ id: teamCredentialModel.agentTargetKey }));
      return field;
    });
    await act(async () => picker.props.onSelect(teamCredentialModel.agentTargetKey));
    await screen.pressByTestIdAsync('review-new-round:start');
    await vi.waitFor(() => expect(launches, screen.getTextContent()).toHaveLength(1));
    expect(launches[0]).toMatchObject(workflow
      ? { source: { replay: { intent: 'another_round', reviewers: { 'step-1-reviewer-1': { kind: 'engine', teamCredentialModel } } } } }
      : { reviewer: { kind: 'engine', teamCredentialModel } });
  } finally { await screen.unmount(); }
});

it.each([
  ['starts it', null, null],
  ['refused for a reader', 'run_access_denied', null],
  ['refused by an older Machine', 'invalid_parameters', 'pluginRuntime.invalidParameters'],
  ['refused for this round', 'review_reviewer_retry_unavailable', 'reviewWalkthrough.detail.tryIt.failedOnlyUnavailable'],
] as const)('tries again only what failed: %s', async (_case, errorCode, words) => {
  const scope = await restoreRoundAccount();
  const record = await serveAcceptedReview(scope, [{ kind: 'engine', engineId: 'opencode' }]);
  const launches: unknown[] = [];
  await answerExternalActionAccountForHome(account.home, scope.serverId, {
    machineId: 'selected-machine', actionId: 'review.new_round', tokenEpoch: 0,
    execute(input) {
      launches.push(input);
      return errorCode ? null : { run: createWorkflowRunSummaryFixture({ id: '22222222-2222-4222-8222-222222222222', ownerAccountId: scope.accountId,
        origin: { kind: 'direct' }, machineId: 'selected-machine' }), admission: 'created' };
    },
    ...(errorCode ? { failure: () => ({ errorCode, error: errorCode, effectAttempted: false }) } : {}),
  });
  const hook = await renderHook(() => useReviewNewRound({ scope, record, canEdit: true, people }));
  try {
    await vi.waitFor(() => expect(hook.getCurrent().tryAgain).not.toBeNull());
    let result: Awaited<ReturnType<NonNullable<ReturnType<typeof useReviewNewRound>['tryAgain']>>> | undefined;
    await act(async () => { result = await hook.getCurrent().tryAgain!('failed_only'); });
    expect(launches).toHaveLength(1);
    expect(launches[0]).toMatchObject({ runId: record.rounds[0]!.runs[0]!.runId, continuedReviewId: record.reviewId, tryItScope: 'failed_only' });
    if (errorCode === null) {
      expect(result).toEqual({ ok: true });
      expect(hook.getCurrent().starting).toBe(true);
    } else {
      if (!result || result.ok) throw new Error('Expected the refusal');
      expect(result.message).not.toContain('_');
      expect(result.message).not.toBe(t('common.error'));
      if (words) expect(result.message).toBe(t(words));
      expect(hook.getCurrent().starting).toBe(false);
    }
  } finally { await hook.unmount(); }
});

it('does not inspect retained rounds or demand run details for a read-only recipient', async () => {
  let roundReads = 0;
  const record: ReviewArtifactV1 = { ...review, get rounds() { roundReads++; return review.rounds; } };
  const hook = await renderHook(() => useReviewNewRound({ scope: null, record, canEdit: false, people }));
  try {
    expect(hook.getCurrent().available).toBe(false);
    await act(async () => { await hook.getCurrent().open(); });
    expect(roundReads).toBe(0);
    expect(headerReads).toBe(0);
    expect(rpcRequests).toHaveLength(0);
  } finally { await hook.unmount(); }
});

it('opens the person-only New round for a Review with a source Workflow', async () => {
  await account.restore({ machines, currentAccount: true, serverIdentityId: 'srv_new_round' });
  const { storage } = await import('@/sync/domains/state/storage');
  const scope = storage.getState().profileScope;
  if (!scope) throw new Error('Expected the mounted Account scope');
  const personRound: ReviewArtifactV1 = { ...review, rounds: [{
    ordinal: 1, state: 'completed', startedAt: 1, finishedAt: 1, reviewerIds: [],
    runs: [{ kind: 'workflow', runId: 'source-workflow' }],
  }] };
  const screen = await renderScreen(<Harness scope={scope} record={personRound}
    reviewers={[{ id: 'human-reviewer', label: 'Human reviewer', continuity: 'asked_again', mark: null }]} />);
  try {
    await screen.pressByTestIdAsync('open-new-round');
    expect(screen.findByTestId('review-new-round:reviewer:human-reviewer')).not.toBeNull();
    expect(screen.findHostByTestId('review-new-round:start')?.props.accessibilityState?.disabled).toBe(false);
  } finally { await screen.unmount(); }
});

it('goes on from the last Run when the latest round never got one', async () => {
  await account.restore({ machines, currentAccount: true, serverIdentityId: 'srv_new_round' });
  const { storage } = await import('@/sync/domains/state/storage');
  const scope = storage.getState().profileScope;
  if (!scope) throw new Error('Expected the mounted Account scope');
  const refused: ReviewArtifactV1 = { ...review, rounds: [...review.rounds,
    { ordinal: 2, state: 'failed', startedAt: 3, finishedAt: 4, reviewerIds: ['step-1-reviewer-1'], runs: [] }] };
  const screen = await renderScreen(<Harness scope={scope} record={refused} />);
  try {
    await screen.pressByTestIdAsync('open-new-round');
    await flushHookEffects({ cycles: 4 });
    expect(headerReads).toBeGreaterThan(0);
  } finally { await screen.unmount(); }
});

it.each<{ source: ScmComparisonSource; named: string }>([
  { source: { kind: 'workingTree', area: 'both' }, named: 'Pending changes' },
  { source: { kind: 'pullRequest', locator: { providerId: 'github', repository: 'acme/repo', number: 7 } }, named: '#7' },
  { source: { kind: 'branch', base: 'main', head: 'start-again-head' }, named: 'start-again-head' },
])('opens the start form for the same comparison when no round ever got a Run ($source.kind)', async ({ source, named }) => {
  // The form loads on demand; its first load is slower than the wait below.
  await import('@/components/sessions/runs/launcher/reviewExecutionRunLaunchSelection');
  await account.restore({ machines, currentAccount: true, serverIdentityId: 'srv_new_round',
    settings: { experiments: true, featureToggles: { 'execution.runs': true } } });
  const { storage } = await import('@/sync/domains/state/storage');
  const scope = storage.getState().profileScope;
  if (!scope) throw new Error('Expected the mounted Account scope');
  const refused: ReviewArtifactV1 = { ...review, rounds: [{ ordinal: 1, state: 'failed', startedAt: 1, finishedAt: 2,
    reviewerIds: ['step-1-reviewer-1'], runs: [], comparisonCapture: { target: { kind: 'machine', machineId: 'selected-machine' },
      input: { cwd: '/repo', comparisonId: 'a'.repeat(64), source } } }] };
  function StartAgain({ record }: Readonly<{ record: ReviewArtifactV1 }>) {
    const { available, startAgain } = useReviewNewRound({ scope, record, canEdit: true, people });
    return <ModalProvider><Pressable testID="start-again" disabled={!startAgain || available}
      onPress={() => { void startAgain?.(); }} /></ModalProvider>;
  }
  const screen = await renderScreen(<StartAgain record={refused} />);
  try {
    await screen.pressByTestIdAsync('start-again');
    await vi.waitFor(() => expect(screen.findByTestId('review-execution-run-launch-selection')).not.toBeNull());
    await vi.waitFor(() => expect(screen.getTextContent()).toContain(named));
  } finally { await screen.unmount(); }
  // A round that did run repeats through New round instead.
  const ran = await renderScreen(<StartAgain record={{ ...refused, rounds: [{ ...refused.rounds[0]!, runs: review.rounds[0]!.runs }] }} />);
  try { expect(ran.findHostByTestId('start-again')?.props.disabled).toBe(true); } finally { await ran.unmount(); }
});

it.each([
  { number: 7, ahead: 1, said: "1 commit isn’t pushed yet, so this round won’t see it." },
  { number: 7, ahead: 0, said: null },
  // An Agent repaired the folder and committed nothing.
  { number: 7, ahead: 0, changed: 1, said: 'The folder has changes that aren’t committed and pushed yet, so this round won’t see them.' },
  // A Review started without a Session still knows the folder it was started in.
  { number: 7, ahead: 0, changed: 1, sessionId: null, said: 'The folder has changes that aren’t committed and pushed yet, so this round won’t see them.' },
  // A Machine that can't ask the forge still knows which pushed commit its branch follows.
  { number: null, pushed: 'reviewed-head', ahead: 0, changed: 1, said: 'The folder has changes that aren’t committed and pushed yet, so this round won’t see them.' },
  { number: null, pushed: 'other-head', ahead: 1, changed: 1, said: null },
  // The folder has since moved on to another pull request's branch.
  { number: 8, ahead: 1, changed: 1, said: null },
])('says what the pull request does not have yet ($number, $ahead ahead, $changed changed, Session $sessionId)', async ({
  number, pushed, ahead, changed = 0, sessionId = 'fixing-session', said }) => {
  await account.restore({ machines, currentAccount: true, serverIdentityId: 'srv_new_round' });
  const { storage } = await import('@/sync/domains/state/storage');
  const scope = storage.getState().profileScope;
  if (!scope) throw new Error('Expected the mounted Account scope');
  storage.getState().applySessions([createSessionFixture({ id: 'fixing-session', serverId: scope.serverId, active: true,
    metadata: { machineId: 'selected-machine', host: 'tester.local', path: '/repo' } })]);
  storage.getState().updateSessionProjectScmSnapshot('fixing-session', { ...scmNetworkSnapshot,
    projectKey: 'selected-machine:/repo', totals: { ...scmNetworkSnapshot.totals, pendingFiles: changed }, branch: { ...scmNetworkSnapshot.branch, ahead, upstreamOid: pushed },
    pullRequestStatus: { provider: scmProvider, baseBranch: 'dev', headBranch: 'main', openPullRequest: number === null ? null : { provider: scmProvider, number, title: 'PR',
      url: `https://github.com/acme/repo/pull/${number}`, state: 'open', baseBranch: 'dev', headBranch: 'main' } } }, scope.serverId);
  const record: ReviewArtifactV1 = { ...review, rounds: [{
    ordinal: 1, state: 'completed', startedAt: 1, finishedAt: 1, reviewerIds: [], runs: [{ kind: 'workflow', runId: 'source-workflow' }], reviewedHead: 'reviewed-head',
    comparisonCapture: { target: { kind: 'machine', machineId: 'selected-machine' }, input: { cwd: '/repo', comparisonId: 'comparison',
      ...(sessionId ? { sessionId } : {}), source: { kind: 'pullRequest', locator: { providerId: 'github', repository: 'acme/repo', number: 7 } } } },
  }] };
  const screen = await renderScreen(<Harness scope={scope} record={record}
    reviewers={[{ id: 'human-reviewer', label: 'Human reviewer', continuity: 'asked_again', mark: null }]} />);
  try {
    await screen.pressByTestIdAsync('open-new-round');
    expect(screen.findByTestId('review-new-round:reviewer:human-reviewer')).not.toBeNull();
    expect(screen.findHostByTestId('review-new-round:unpushed') !== null).toBe(said !== null);
    if (said) expect(screen.getTextContent()).toContain(said);
    expect(screen.findHostByTestId('review-new-round:start')?.props.accessibilityState?.disabled).toBe(false);
  } finally { await screen.unmount(); }
});

it.each([false, true])('opens the actual native New round with exact inventory, also after the catalog could not be read (profile=%s)', async withProfile => {
  await account.restore({ machines, currentAccount: true, serverIdentityId: 'srv_new_round',
    settings: { experiments: true, featureToggles: { 'execution.runs': true } } });
  const { storage } = await import('@/sync/domains/state/storage');
  const scope = storage.getState().profileScope;
  if (!scope) throw new Error('Expected the mounted Account scope');
  run = ExecutionRunPublicStateSchema.parse({ runId: 'retained-run', callId: 'call', sidechainId: 'sidechain',
    intent: 'review', backendTarget: { kind: 'builtInAgent', agentId: withProfile ? 'claude' : 'opencode' },
    ...(withProfile ? { profileId: 'security-profile', profileSourceCustody: { kind: 'development', registeredRootId: 'selected-root' } } : {}),
    permissionMode: 'read_only', retentionPolicy: 'ephemeral', runClass: 'bounded', ioMode: 'request_response',
    status: 'succeeded', startedAtMs: 1, finishedAtMs: 2 });
  const inventoryInputs: unknown[] = [];
  await answerExternalActionAccountForHome(account.home, scope.serverId, {
    machineId: 'selected-machine', actionId: 'review.engines.list', tokenEpoch: 0, requesterInvocation: 'none',
    execute(input, context) {
      inventoryInputs.push(input);
      expect(context.target.machineId).toBe('selected-machine');
      expect(input).toMatchObject({ sessionId: null, machineId: 'selected-machine',
        engineIds: [withProfile ? 'claude' : 'opencode'],
        ...(withProfile ? { profileSelections: [{ engineId: 'claude', profileId: 'security-profile',
          profileSourceCustody: { kind: 'development', registeredRootId: 'selected-root' } }] } : {}) });
      if (withProfile && inventoryInputs.length === 1) throw Object.assign(new Error('Catalog unavailable'), { code: 'target_unavailable' });
      const item = { engineId: withProfile ? 'claude' : 'opencode', value: withProfile ? 'claude' : 'opencode',
        label: withProfile ? 'Claude' : 'OpenCode', enabled: true, capabilities: { structuredNarration: false },
        ...(withProfile ? { profileId: 'security-profile', costConsent: { optionKey: 'acceptCharge', title: 'Approve paid review' } } : {}) };
      return { items: withProfile ? [] : [item], ...(withProfile ? { selectionItems: [item] } : {}) };
    },
  });
  const launches: unknown[] = [];
  await answerExternalActionAccountForHome(account.home, scope.serverId, {
    machineId: 'selected-machine', actionId: 'review.new_round', tokenEpoch: 0,
    execute(input) {
      launches.push(getActionSpec('review.new_round').inputSchema.parse(input));
      return { ok: true, result: { runId: 'next-run', callId: 'next-call', sidechainId: 'next-sidechain',
        reviewRound: { reviewId: review.reviewId, roundOrdinal: 2 } } };
    },
  });
  const screen = await renderScreen(<Harness scope={scope} newCommits={withProfile} />);
  await vi.waitFor(() => expect(screen.findHostByTestId('open-new-round')?.props.disabled).toBe(false));
  await screen.pressByTestIdAsync('open-new-round');
  await vi.waitFor(() => expect(headerReads).toBeGreaterThan(0));
  await vi.waitFor(() => expect(inventoryInputs).toHaveLength(1));
  if (withProfile) {
    await vi.waitFor(() => expect(screen.findByTestId('review-new-round:retry')).not.toBeNull());
    await screen.pressByTestIdAsync('review-new-round:retry');
  }
  await vi.waitFor(() => expect(screen.findHostByTestId('review-new-round:start')?.props.accessibilityState?.disabled).toBe(false));
  expect(screen.getTextContent()).not.toContain('Approve paid review');
  expect(inventoryInputs).toHaveLength(withProfile ? 2 : 1);
  run = ExecutionRunPublicStateSchema.parse({ ...run, finishedAtMs: 3 });
  const before = headerReads;
  const runId = run.runId;
  await act(async () => notifyExecutionRunActivity({ serverId: scope.serverId, machineId: 'selected-machine' }, { runId }));
  await vi.waitFor(() => expect(headerReads).toBeGreaterThan(before));
  await flushHookEffects();
  expect(inventoryInputs).toHaveLength(withProfile ? 2 : 1);
  await screen.pressByTestIdAsync('review-new-round:start');
  await vi.waitFor(() => expect(launches, screen.getTextContent()).toHaveLength(1));
  expect(launches[0]).toMatchObject({ runId: 'retained-run', target: { kind: 'detached' },
    ...(withProfile ? { scope: 'new_commits' } : {}) });
  if (!withProfile) expect(launches[0]).not.toHaveProperty('scope');
  expect(launches[0]).not.toHaveProperty('costConsent');
  await screen.unmount();
});

it('asks for a reviewer in a detached round whose prior choice is unavailable', async () => {
  const scope = await restoreRoundAccount();
  run = ExecutionRunPublicStateSchema.parse({ runId: 'retained-run', callId: 'call', sidechainId: 'sidechain',
    intent: 'review', backendTarget: { kind: 'builtInAgent', agentId: 'opencode' },
    permissionMode: 'read_only', retentionPolicy: 'resumable', runClass: 'bounded', ioMode: 'request_response',
    status: 'succeeded', startedAtMs: 1, finishedAtMs: 2 });
  await answerExternalActionAccountForHome(account.home, scope.serverId, {
    machineId: 'selected-machine', actionId: 'review.new_round', tokenEpoch: 0,
    execute: () => null,
    failure: () => ({ errorCode: 'requester_agent_credential_isolation_unavailable',
      error: 'Reviewer choice unavailable', effectAttempted: false }),
  });
  const screen = await renderScreen(<Harness scope={scope} />);
  try {
    await screen.pressByTestIdAsync('open-new-round');
    await vi.waitFor(() => expect(screen.findHostByTestId('review-new-round:start')?.props.accessibilityState?.disabled).toBe(false));
    await screen.pressByTestIdAsync('review-new-round:start');
    await vi.waitFor(() => expect(screen.findByTestId('review-new-round:unavailable')).not.toBeNull());
    expect(screen.getTextContent()).toContain(t('reviewWalkthrough.start.chooseOwnAgentSignIn'));
    expect(screen.findHostByTestId('review-new-round:start')?.props.accessibilityState?.disabled).toBe(true);
    expect(screen.findHostByTestId('review-new-round:reviewer:retained-run:engine')).not.toBeNull();
  } finally {
    await screen.unmount();
  }
});

it('shows both scopes again when the observed pull request head moves after a refusal', async () => {
  const scope = await restoreRoundAccount();
  run = ExecutionRunPublicStateSchema.parse({ runId: 'retained-run', callId: 'call', sidechainId: 'sidechain',
    intent: 'review', backendTarget: { kind: 'builtInAgent', agentId: 'opencode' },
    permissionMode: 'read_only', retentionPolicy: 'resumable', runClass: 'bounded', ioMode: 'request_response',
    status: 'succeeded', startedAtMs: 1, finishedAtMs: 2 });
  await answerExternalActionAccountForHome(account.home, scope.serverId, {
    machineId: 'selected-machine', actionId: 'review.new_round', tokenEpoch: 0,
    execute(input) {
      expect(input).toMatchObject({ runId: 'retained-run', scope: 'new_commits' });
      return null;
    },
    failure: () => ({ errorCode: 'no_changes_in_scope', error: 'The range has no changes in scope' }),
  });
  const { HappierReviewNewCommits } = await import('../../../../../../packages/plugin-ui/src/components/ReviewNewCommits');
  const { PluginUiProviderInternal } = await import('../../../../../../packages/plugin-ui/src/components/PluginUiProvider');
  const { createHostApiStub, createSurfaceContext } = await import('../../../../../../packages/plugin-ui/src/surfaceFixture.testSupport');
  const context = createSurfaceContext();
  const hostApi = createHostApiStub(context);
  const record = { ...review, rounds: [{ ...review.rounds[0]!, reviewedHead: 'a'.repeat(40) }] };
  function Offer({ observedHead }: Readonly<{ observedHead: string }>) {
    const input = { scope, record, canEdit: true, people, observedHead };
    const round = useReviewNewRound(input);
    return <ModalProvider><PluginUiProviderInternal context={context} hostApi={hostApi}>
      <HappierReviewNewCommits key={observedHead} reviewedHead={round.baselineHead} observedHead={observedHead}
        refusal={round.rangeRefusal} pending={round.starting} onReview={round.open} />
    </PluginUiProviderInternal></ModalProvider>;
  }
  const screen = await renderScreen(<Offer observedHead={'b'.repeat(40)} />);
  try {
    await screen.pressByTestIdAsync('review-new-commits:new-commits');
    await vi.waitFor(() => expect(screen.findHostByTestId('review-new-round:start')?.props.disabled).toBe(false));
    await screen.pressByTestIdAsync('review-new-round:start');
    await vi.waitFor(() => expect(screen.findByTestId('review-new-commits:refusal:no_changes_in_scope')).not.toBeNull());

    await screen.update(<Offer observedHead={'c'.repeat(40)} />);
    expect(screen.findByTestId('review-new-commits:refusal:no_changes_in_scope')).toBeNull();
    expect(screen.findByTestId('review-new-commits:new-commits')).not.toBeNull();
    expect(screen.findByTestId('review-new-commits:all-changes')).not.toBeNull();
  } finally { await screen.unmount(); }
});

it('asks a Restricted computer for the reviewers of the Session a Run belongs to, not of the whole computer', async () => {
  const custodian = { accountId: 'computer-owner', displayName: 'Owner' };
  await account.restore({ machines: [{ ...machines[0]!, isShared: true, accessClass: 'restricted',
    access: { custodian, role: 'use', resourceMode: 'plain', accessState: 'ready' } }], currentAccount: true, serverIdentityId: 'srv_new_round',
    settings: { experiments: true, featureToggles: { 'execution.runs': true } } });
  const { storage } = await import('@/sync/domains/state/storage');
  const scope = storage.getState().profileScope;
  if (!scope) throw new Error('Expected the mounted Account scope');
  storage.getState().applySessions([createSessionFixture({ id: 'own-session', serverId: scope.serverId, active: true, activeAt: Date.now(),
    metadata: { machineId: 'selected-machine', path: '/repo', host: 'selected' } })]);
  modelReads.set(`own-session:${SESSION_RPC_METHODS.EXECUTION_RUN_GET}`, ExecutionRunGetResponseSchema.parse({
    run: { runId: 'retained-run', callId: 'call', sidechainId: 'sidechain', intent: 'review',
      backendTarget: { kind: 'builtInAgent', agentId: 'opencode' }, permissionMode: 'read_only', retentionPolicy: 'resumable',
      runClass: 'bounded', ioMode: 'streaming', status: 'succeeded', startedAtMs: 1, finishedAtMs: 2 } }));
  await answerExternalActionAccountForHome(account.home, scope.serverId, {
    machineId: 'selected-machine', actionId: 'review.engines.list', tokenEpoch: 0, requesterInvocation: 'none',
    custodian, accessClass: 'restricted', execute: () => ({ items: [] }) });
  // Home decides from the target it is asked for: only the guest's own Session is theirs on such a computer.
  const targets: unknown[] = [];
  account.home.answer(scope.serverId, `POST ${bindExternalActionExecutionAuthorizationHttpPathV1('review.engines.list')}`, { select: body => {
    targets.push(ExternalActionExecutionAuthorizationRequestV1Schema.parse(body).envelope.target);
    return { status: 403, body: { error: 'action_forbidden' } };
  } });
  const inSession: ReviewArtifactV1 = { ...review, rounds: [{ ...review.rounds[0]!,
    runs: [{ kind: 'execution', machineId: 'selected-machine', runId: 'retained-run', sessionId: 'own-session' }] }] };
  const screen = await renderScreen(<Harness scope={scope} record={inSession} />);
  try {
    await screen.pressByTestIdAsync('open-new-round');
    await vi.waitFor(() => expect(targets, screen.getTextContent()).toEqual([{ kind: 'session', sessionId: 'own-session' }]));
  } finally { await screen.unmount(); }
});

it.each(['e2ee', 'plain'] as const)('offers another reviewer on a Restricted computer only where it takes one (%s Account)', async mode => {
  const custodian = { accountId: 'computer-owner', displayName: 'Owner' };
  await account.restore({ machines: [{ ...machines[0]!, isShared: true, accessClass: 'restricted',
    access: { custodian, role: 'use', resourceMode: 'plain', accessState: 'ready' } }], currentAccount: true, serverIdentityId: 'srv_new_round',
    ...(mode === 'e2ee' ? { e2eeSecret: new Uint8Array(32).fill(7) } : {}),
    settings: { experiments: true, featureToggles: { 'execution.runs': true } } });
  const { storage } = await import('@/sync/domains/state/storage');
  const scope = storage.getState().profileScope;
  if (!scope) throw new Error('Expected the mounted Account scope');
  storage.getState().applySessions([createSessionFixture({ id: 'own-session', serverId: scope.serverId, active: true, activeAt: Date.now(),
    metadata: { machineId: 'selected-machine', path: '/repo', host: 'selected' } })]);
  modelReads.set(`own-session:${SESSION_RPC_METHODS.EXECUTION_RUN_GET}`, ExecutionRunGetResponseSchema.parse({
    run: { runId: 'retained-run', callId: 'call', sidechainId: 'sidechain', intent: 'review',
      backendTarget: { kind: 'builtInAgent', agentId: 'opencode' }, permissionMode: 'read_only', retentionPolicy: 'resumable',
      runClass: 'bounded', ioMode: 'streaming', status: 'succeeded', startedAtMs: 1, finishedAtMs: 2 } }));
  const inSession: ReviewArtifactV1 = { ...review, rounds: [{ ...review.rounds[0]!,
    runs: [{ kind: 'execution', machineId: 'selected-machine', runId: 'retained-run', sessionId: 'own-session' }] }] };
  const screen = await renderScreen(<Harness scope={scope} record={inSession} />);
  try {
    await vi.waitFor(() => expect(screen.findHostByTestId('open-new-round')?.props.disabled).toBe(false));
    await vi.waitFor(() => expect(screen.findHostByTestId('change-engine')?.props.disabled).toBe(mode === 'e2ee'));
    await screen.pressByTestIdAsync('open-new-round');
    await vi.waitFor(() => expect(screen.getTextContent()).toContain('OpenCode'));
    expect(screen.findHostByTestId('review-new-round:reviewer:retained-run:engine') === null).toBe(mode === 'e2ee');
  } finally { await screen.unmount(); }
});

it('says that the Session has stopped when its Run cannot be read for that reason', async () => {
  await account.restore({ machines, currentAccount: true, serverIdentityId: 'srv_new_round',
    settings: { experiments: true, featureToggles: { 'execution.runs': true } } });
  const { storage } = await import('@/sync/domains/state/storage');
  const scope = storage.getState().profileScope;
  if (!scope) throw new Error('Expected the mounted Account scope');
  storage.getState().applySessions([createSessionFixture({ id: 'stopped-session', serverId: scope.serverId, active: false,
    metadata: { machineId: 'selected-machine', path: '/repo', host: 'selected' } })]);
  const inSession: ReviewArtifactV1 = { ...review, rounds: [{ ...review.rounds[0]!,
    runs: [{ kind: 'execution', machineId: 'selected-machine', runId: 'retained-run', sessionId: 'stopped-session' }] }] };
  const screen = await renderScreen(<Harness scope={scope} record={inSession} />);
  try {
    await screen.pressByTestIdAsync('open-new-round');
    await vi.waitFor(() => expect(screen.findByTestId('review-new-round:unavailable')).not.toBeNull());
    await vi.waitFor(() => expect(screen.getTextContent()).toContain(t('sessionAgentActivity.roster.unavailable.sessionInactive')));
  } finally { await screen.unmount(); }
});

it('starts the next round with another Agent and model although the reviewer it replaces cannot run', async () => {
  await account.restore({ machines, currentAccount: true, serverIdentityId: 'srv_new_round',
    settings: { experiments: true, featureToggles: { 'execution.runs': true } } });
  const { storage } = await import('@/sync/domains/state/storage');
  const scope = storage.getState().profileScope;
  if (!scope) throw new Error('Expected the mounted Account scope');
  run = ExecutionRunPublicStateSchema.parse({ runId: 'retained-run', callId: 'call', sidechainId: 'sidechain',
    intent: 'review', backendTarget: { kind: 'builtInAgent', agentId: 'opencode' },
    resolvedSelection: { source: 'explicit', modelId: 'spent-model' },
    permissionMode: 'read_only', retentionPolicy: 'ephemeral', runClass: 'bounded', ioMode: 'request_response',
    status: 'failed', startedAtMs: 1, finishedAtMs: 2 });
  await answerExternalActionAccountForHome(account.home, scope.serverId, {
    machineId: 'selected-machine', actionId: 'review.engines.list', tokenEpoch: 0, requesterInvocation: 'none',
    execute: () => ({ items: [{ engineId: 'opencode', value: 'opencode', label: 'OpenCode', enabled: false,
      unavailableCode: 'provider_endpoint_auth_required', capabilities: { structuredNarration: false } }] }),
  });
  const launches: unknown[] = [];
  await answerExternalActionAccountForHome(account.home, scope.serverId, {
    machineId: 'selected-machine', actionId: 'review.new_round', tokenEpoch: 0,
    execute(input) {
      launches.push(getActionSpec('review.new_round').inputSchema.parse(input));
      return { ok: true, result: { runId: 'next-run', callId: 'next-call', sidechainId: 'next-sidechain',
        reviewRound: { reviewId: review.reviewId, roundOrdinal: 2 } } };
    },
  });
  const { RoleEngineField } = await import('@/components/roles/engine/RoleEngineField');
  const screen = await renderScreen(<Harness scope={scope} />);
  try {
    await vi.waitFor(() => expect(screen.findHostByTestId('open-new-round')?.props.disabled).toBe(false));
    await screen.pressByTestIdAsync('open-new-round');
    await vi.waitFor(() => expect(screen.findByTestId('review-new-round:unavailable')).not.toBeNull());
    expect(screen.findHostByTestId('review-new-round:start')?.props.accessibilityState?.disabled).toBe(true);
    expect(screen.getTextContent()).toContain('spent-model');
    // What the shared engine picker reports; its own tests drive it.
    const agentTarget = { kind: 'agent' as const, identity: { pluginId: 'happier.agent.codex', localId: 'codex' } };
    await act(async () => screen.findByType(RoleEngineField).props.onChangeSelection!({ agentTarget, modelSelection: { v: 1, updatedAt: 0,
      ref: { agentTargetKey: 'agent:happier.agent.codex/codex', providerConnectionId: null, modelId: 'other-model' } } }));
    await vi.waitFor(() => expect(screen.findHostByTestId('review-new-round:unavailable') !== null, screen.getTextContent()).toBe(false));
    expect(screen.getTextContent()).toContain('Codex');
    expect(screen.getTextContent()).toContain('other-model');
    expect(screen.getTextContent()).not.toContain('spent-model');
    await screen.pressByTestIdAsync('review-new-round:start');
    await vi.waitFor(() => expect(launches, screen.getTextContent()).toHaveLength(1));
    expect(launches[0]).toMatchObject({ runId: 'retained-run', reviewer: { kind: 'engine', engineId: 'codex',
      modelSelection: { providerConnectionId: null, modelId: 'other-model' } } });
  } finally { await screen.unmount(); }
});

it('goes on from the correction limit once even before a double press can rerender', async () => {
  const scope = await restoreRoundAccount();
  const record = await serveAcceptedReview(scope, [{ kind: 'engine', engineId: 'opencode' }]);
  const { runId } = record.rounds[0]!.runs[0]!;
  const launches: { runId: string; source: { replay: unknown } }[] = [];
  await answerExternalActionAccountForHome(account.home, scope.serverId, {
    machineId: 'selected-machine', actionId: 'workflow.run.start', tokenEpoch: 0,
    execute(input) {
      launches.push(input as (typeof launches)[number]);
      return { run: createWorkflowRunSummaryFixture({ id: (input as { runId: string }).runId, ownerAccountId: scope.accountId,
        origin: { kind: 'direct' }, machineId: 'selected-machine' }), admission: 'created' };
    },
  });
  const hook = await renderHook(() => useReviewNewRound({ scope, record, canEdit: true, people: [] }));
  await vi.waitFor(() => expect(hook.getCurrent().available).toBe(true));
  await act(async () => {
    const { continueOnce } = hook.getCurrent();
    await Promise.all([
      continueOnce(runId, 'selected-machine'),
      continueOnce(runId, 'selected-machine'),
    ]);
  });
  // Nothing about the reviewers or what they read: that would start a whole new Review instead of one more fix.
  expect(launches.map(launch => launch.source.replay)).toEqual([{ runId, intent: 'another_round' }]);
  // One whose fix changes nothing ends without a round, so nothing waits for one.
  expect(hook.getCurrent().starting).toBe(false);
  await hook.unmount();
});

it('tells the second person their continuation was not applied when the winning Run is private', async () => {
  const scope = await restoreRoundAccount();
  const accepted = await serveAcceptedReview(scope, [{ kind: 'engine', engineId: 'opencode' }]);
  const record: ReviewArtifactV1 = { ...accepted, requestedBy: { actorKind: 'person', accountId: 'other-account' } };
  const { runId } = record.rounds[0]!.runs[0]!;
  // The receiving Account collides at admission, while its Get cannot read the winner.
  await answerExternalActionAccountForHome(account.home, scope.serverId, {
    machineId: 'selected-machine', actionId: 'workflow.run.start', tokenEpoch: 0,
    execute: () => null,
    failure: () => ({ errorCode: 'currentness_conflict', error: 'currentness_conflict', effectAttempted: false }),
  });
  const alert = vi.spyOn(Modal, 'alert');
  function Offer() {
    const round = useReviewNewRound({ scope, record, canEdit: true, people: [] });
    return <Pressable testID="continue-shared-review" disabled={!round.available}
      onPress={() => round.continueOnce(runId, 'selected-machine')}><Text>One more round</Text></Pressable>;
  }
  const screen = await renderScreen(<Offer />);
  try {
    await vi.waitFor(() => expect(screen.findHostByTestId('continue-shared-review')?.props.disabled).toBe(false));
    await screen.pressByTestIdAsync('continue-shared-review');
    await vi.waitFor(() => expect(alert).toHaveBeenLastCalledWith(
      t('common.error'), t('approvals.conflictFailure'), expect.any(Array),
    ));
  } finally {
    await screen.unmount();
    alert.mockClear();
  }
});

const NATIVE_MODEL = { modelId: 'nemotron-3.5-lightning-free' };
const PROVIDER_MODEL = { modelId: 'deepseek/deepseek-v4.1-flash', modelSelection: { agentTargetKey: 'agent:happier.agent.opencode/opencode',
  providerConnectionId: 'pc_vercel', modelId: 'deepseek/deepseek-v4.1-flash' } };
it.each([
  { source: "the Agent's own", selection: NATIVE_MODEL, method: RPC_METHODS.CAPABILITIES_INVOKE, named: 'Nemotron 3.5 Lightning', answer: {
    ok: true, result: { source: 'dynamic', supportsFreeform: false, availableModels: [{ id: NATIVE_MODEL.modelId, name: 'Nemotron 3.5 Lightning' }] } } },
  { source: "a Provider connection's", selection: PROVIDER_MODEL, method: RPC_METHODS.DAEMON_PROVIDERS_MODELS, named: 'DeepSeek V4.1 Flash', answer: {
    status: 'success', connectionId: 'pc_vercel', connectionRevision: 1, manualModelPolicy: 'catalog-only', modelLoadAction: 'descriptor_absent',
    models: [{ id: PROVIDER_MODEL.modelId, source: 'probe', stale: false, loadState: 'unknown', visibility: 'visible',
      descriptor: { id: PROVIDER_MODEL.modelId, name: 'DeepSeek V4.1 Flash' } }] } },
])('names the model of a reviewer that keeps $source model', async ({ selection, method, named, answer }) => {
  await account.restore({ machines, currentAccount: true, serverIdentityId: 'srv_new_round',
    settings: { experiments: true, featureToggles: { 'execution.runs': true } } });
  const { storage } = await import('@/sync/domains/state/storage');
  const scope = storage.getState().profileScope;
  if (!scope) throw new Error('Expected the mounted Account scope');
  modelReads.set(`selected-machine:${method}`, answer);
  run = ExecutionRunPublicStateSchema.parse({ runId: 'retained-run', callId: 'call', sidechainId: 'sidechain',
    intent: 'review', backendTarget: { kind: 'builtInAgent', agentId: 'opencode' },
    resolvedSelection: { source: 'explicit', ...selection },
    permissionMode: 'read_only', retentionPolicy: 'resumable', runClass: 'bounded', ioMode: 'request_response',
    status: 'succeeded', startedAtMs: 1, finishedAtMs: 2 });
  const screen = await renderScreen(<Harness scope={scope} />);
  try {
    await vi.waitFor(() => expect(screen.findHostByTestId('open-new-round')?.props.disabled).toBe(false));
    await screen.pressByTestIdAsync('open-new-round');
    await vi.waitFor(() => expect(screen.getTextContent(), rpcRequests.map(request => request.method).join()).toContain(named));
    expect(screen.getTextContent()).not.toContain('nemotron-3.5');
    expect(screen.getTextContent()).not.toContain('deepseek-v4.1');
  } finally { await screen.unmount(); }
});
