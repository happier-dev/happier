import { WorkflowInvocationDetailV1Schema } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { createWorkflowInvocationIndexFixture } from '@/dev/testkit/fixtures/workflowRunFixtures';
import { expect, it } from 'vitest';
import { ExecutionRunPublicStateSchema } from '@happier-dev/protocol/execution/runs/responseSchemas';
import { createReviewRecordPortV1, projectReviewRoundReviewerOutcomeV1, ReviewArtifactBodyV1Schema, type ReviewArtifactTransportV1 } from '@happier-dev/protocol/reviews/reviewArtifactV1';
import { projectReviewRunReasonV1, ReviewReviewerOutcomeV1Schema } from '@happier-dev/protocol/reviews/reviewPublicationEvidence';
import { projectTryItAgain, projectTryItExpectations } from './tryIt/tryItReport';
import type { ReviewTryItReportV1 } from '@happier-dev/protocol/reviews/reviewTryItV1';
import { buildReviewTryItReportFixture } from '@/dev/testkit/fixtures/reviewTryIt';
import settledRound from '@/dev/testkit/fixtures/settledReviewRound.json';
import historicalRound from '@/dev/testkit/fixtures/historicalReviewRound.json';
import twoStepRound from '@/dev/testkit/fixtures/twoStepPartialReviewRound.json';
import nativeModelReviewer from '@/dev/testkit/fixtures/nativeModelReviewReviewer.json';
import { presentExecutionRunFailure, presentExecutionRunFailureSummary } from '@/components/sessions/presentation/sessionRuntimeIssuePresentation';
import { joinHappierFacts } from '@happier-dev/plugin-ui/presentation';
import { ReviewStartInputSchema, reviewReviewerIdentitiesForStartV1 } from '@happier-dev/protocol/reviews/reviewStart';
import { projectRoundReviewerSteps, projectReviewRoundReviewers, reviewRosterOf, reviewRoundReviewerName, reviewRoundReviewerOutcomeLabel, reviewRoundReviewerReasonWords, reviewRoundReviewerStateLabel,
  reviewRoundReviewerRowCount, reviewRoundUnfinishedReviewers } from './reviewRoundReviewers';

it('shows the Codex HTTP status on both the Run and the settled Review', async () => {
  const error = {
    code: 'codex_app_server_turn_failed',
    message: 'Provider session failed',
    runtimeIssueV1: {
      v: 1, scope: 'primary_session', status: 'failed', source: 'agent_session_error', occurredAt: 5,
      code: 'codex_app_server_turn_failed', sanitizedPreview: 'Provider session failed',
      failureCause: {
        phase: 'turn', failureReason: 'unclassified_provider_error', providerErrorCode: 'HttpConnectionFailed', httpStatus: 404,
      },
    },
  } as const;
  let row: Awaited<ReturnType<Parameters<typeof createReviewRecordPortV1>[0]['read']>> = null;
  const records = createReviewRecordPortV1({
    read: async () => row,
    create: async input => (row = { ...input, revision: { headerVersion: 1, bodyVersion: 1 } }),
    update: async input => {
      row = { ...row!, header: input.header, body: input.body, revision: { headerVersion: 2, bodyVersion: 1 } };
      return { ok: true, revision: row.revision };
    },
  });
  const reviewerId = 'step-1-reviewer-1';
  const { reviewRound } = await records.start({ reviewId: 'refused-review', title: 'Review', subjectKind: 'repository',
    sourceKind: 'workflow', reviewerIds: [reviewerId], startedAt: 1 });
  await records.settle({ ...reviewRound, outcome: 'failed', finishedAt: 9, runs: [], reviewerOutcomes: [
    ReviewReviewerOutcomeV1Schema.parse({ key: reviewerId, outcome: 'failed',
      ...projectReviewRunReasonV1({ status: 'failed', error }, 'failed') }),
  ] });
  const [reviewer] = projectReviewRoundReviewers((await records.read('refused-review'))!.rounds[0]!, undefined);
  const { summary } = presentExecutionRunFailureSummary(error);

  expect(summary).toContain('HTTP 404');
  expect(presentExecutionRunFailure(error)?.message).toContain('HTTP 404');
  expect(reviewer?.reason).toBe(summary);
});

it('says how a tester’s checks ended when it could check nothing, and only an unread result couldn’t be read', async () => {
  const { t } = await import('@/text');
  const round = ReviewArtifactBodyV1Schema.parse(historicalRound).rounds[0]!;
  const reviewerId = round.reviewerIds[0]!;
  const reasonOf = (tryIt?: ReviewTryItReportV1) => projectReviewRoundReviewers({ ...round, reviewerOutcomes: [
    { reviewerId, outcome: 'failed', reason: { run: 'completed', reviewOutcome: 'failed' }, ...(tryIt ? { tryIt } : {}) }] }, undefined)[0]?.reason;
  const report = buildReviewTryItReportFixture({ story: 'blocked', recording: 'unavailable' });
  const blocked = { ...report, steps: report.steps.filter(step => step.scenarioId === 'share') };
  expect(reasonOf(blocked)).toBe(t('reviewWalkthrough.detail.appCheckFact', { results: [t('reviewWalkthrough.detail.tryIt.groupBlocked', { count: 1 })] }));
  expect(reasonOf({ ...report, steps: [] })).toBe(t('reviewWalkthrough.detail.reasonNoResult'));
  expect(reasonOf()).toBe(t('reviewWalkthrough.detail.reasonNoResult'));
});

it('uses the typed Provider key refusal when the Run also carries a generic HTTP status', () => {
  expect(reviewRoundReviewerReasonWords({ run: 'failed', errorCode: 'provider_endpoint_unauthorized',
    error: 'Authentication failed', runtimeIssue: { source: 'agent_session_error', code: 'codex_app_server_turn_failed',
      failureCause: { phase: 'turn', failureReason: 'unclassified_provider_error', httpStatus: 401 } } }))
    .toContain('Replace the Saved Secret with a valid key');
});

it('shows the settled reviewer owner refusal rather than a generic launch failure', () => {
  expect(reviewRoundReviewerReasonWords({ run: 'launch_failed', errorCode: 'review_engine_not_available',
    error: 'Enable this reviewer on the selected Machine before starting a new round.', requestId: 'settled-refusal',
    details: { reason: 'engine_disabled' }, failureCause: { phase: 'review.start', errorClass: 'HttpStatusError',
      errorCode: 'review_engine_not_available', httpStatus: 409 } })).toBe('Enable this reviewer on the selected Machine before starting a new round.');
});

it.each([['SOCKET_RPC_ABORTED', 'Socket RPC was aborted by the caller'], ['ECONNRESET', 'read ECONNRESET'], ['action_failed', 'Cannot read properties of undefined']])(
  'keeps the text beside %s, a code without a cause of its own, for Details', async (errorCode, error) => {
    const { t } = await import('@/text');
    const reason = { run: 'failed', errorCode, error } as const;
    expect(reviewRoundReviewerReasonWords(reason)).toBe(t('runs.runDetails.failedWithoutCause'));
    expect(reviewRoundReviewerReasonWords({ ...reason, run: 'launch_failed' })).toBe(t('reviewWalkthrough.detail.reasonLaunchFailed'));
    const round = { ...ReviewArtifactBodyV1Schema.parse(historicalRound).rounds[0]!, state: 'failed' as const };
    const [reviewer] = projectReviewRoundReviewers({ ...round, reviewerOutcomes: [{ reviewerId: round.reviewerIds[0]!, outcome: 'failed', reason }] }, undefined);
    expect(reviewer?.failure).toMatchObject({ errorCode, error });
  });

// Recorded from a reviewer whose program printed this and exited with 1 before it was ready (Review c409200d, round 2).
const programOutput = 'Error: spawn EACCES at ChildProcess._handle.onexit (node:internal/child_process:285:19)';
const brokenStart = (error: string, issue: object = {}) => ({ status: 'failed', error: { code: 'claude_sdk_stream_error', message: error,
  runtimeIssueV1: { v: 1, scope: 'primary_session', status: 'failed', occurredAt: 5, code: 'stream_error', source: 'stream_error',
    sanitizedPreview: 'Provider stream failed', failureCause: { code: 'agent_startup_transport_failed', phase: 'client_start',
      failureReason: 'unclassified_provider_error', providerErrorCode: 1, providerErrorMessage: error }, ...issue } } });
const settledReviewer = (run: ReturnType<typeof brokenStart>) => {
  const round = { ...ReviewArtifactBodyV1Schema.parse(historicalRound).rounds[0]!, state: 'failed' as const };
  const reviewerId = round.reviewerIds[0]!;
  const receipt = ReviewReviewerOutcomeV1Schema.parse({ key: reviewerId, outcome: 'failed',
    ...projectReviewRunReasonV1(ExecutionRunPublicStateSchema.parse({ runId: 'run', callId: 'call', sidechainId: 'side', intent: 'review',
      backendTarget: { kind: 'builtInAgent', agentId: 'claude' }, permissionMode: 'read_only', retentionPolicy: 'ephemeral', runClass: 'bounded', ioMode: 'request_response', startedAtMs: 1, finishedAtMs: 5, ...run }), 'failed') });
  return projectReviewRoundReviewers({ ...round, reviewerOutcomes: [projectReviewRoundReviewerOutcomeV1(reviewerId, round,
    { outcome: 'failed', reviewerOutcomes: [receipt] })] }, undefined)[0]!;
};

it('shows the native folder refusal on the settled Review', async () => {
  const { t } = await import('@/text');
  const error = {
    ...brokenStart('Provider stream failed').error,
    failureCause: { phase: 'project.launch', errorClass: 'Error' as const, errorCode: 'access_denied',
      nativeErrorReason: 'outside_root', httpStatus: null },
  };
  const reviewer = settledReviewer({ status: 'failed', error });
  expect(reviewer.reason).toBe(t('session.startFailure.cause.workspace_access_denied'));
  expect(reviewer.failure?.failureCause).toMatchObject(error.failureCause);
});

it('says that a reviewer whose program broke at its start stopped, and keeps all the program printed for Details', async () => {
  const { t } = await import('@/text');
  const reviewer = settledReviewer(brokenStart(programOutput));
  expect(reviewer.reason).toBe(t('errors.agentStoppedWithError'));
  expect(reviewer.failure?.error).toBe(programOutput);
});

it.each([
  ['a sign-in', 'errors.authenticationFailed', { source: 'auth_error', code: 'claude_authentication_failed',
    failureCause: { phase: 'authentication', failureReason: 'authentication_required', providerErrorCode: 'authentication_failed' } }],
  ['a usage limit', 'session.usageLimitRecovery.banner.title', { source: 'usage_limit', code: 'usage_limit_reached' }],
  ['a refused model', 'session.startFailure.modelUnavailable', { source: 'agent_status_error', code: 'provider_model_not_found' }],
] as const)('keeps %s as the sentence of a reviewer that could not start', async (_cause, words, issue) => {
  const { t } = await import('@/text');
  expect(settledReviewer(brokenStart('Raw text of the program', issue)).reason).toBe(t(words));
});

it('keeps what the Agent itself said when it stopped during its turn', () => {
  const said = 'This model is not part of your plan. Choose another one.';
  expect(settledReviewer(brokenStart(said, { failureCause: { phase: 'turn', failureReason: 'unclassified_provider_error',
    providerErrorMessage: said } })).reason).toBe(said);
});

it.each([
  ['execution_run_child_default_unavailable', 'defaultModelUnavailable'], ['review_work_unavailable', 'savedReviewUnavailable'],
  ['review_import_unsupported', 'reviewImportUnsupported'], ['review_import_invalid', 'reviewImportInvalid'],
] as const)('says %s in words of the App, not the English sentence the computer recorded', async (errorCode, key) => {
  const { t } = await import('@/text');
  const words = t(`runs.runDetails.${key}`);
  expect(words).not.toBe(`runs.runDetails.${key}`);
  expect(reviewRoundReviewerReasonWords({ run: 'failed', errorCode, error: 'Recorded on the computer.' })).toBe(words);
});

it('shows why a reviewer could not recover its Session after startup was interrupted', async () => {
  const { t } = await import('@/text');
  expect(reviewRoundReviewerReasonWords({ run: 'failed', errorCode: 'workflow_startup_owner_absent' }))
    .toBe(t('workflows.problem.interruptedSessionStartup'));
  expect(reviewRoundReviewerReasonWords({ run: 'failed', errorCode: 'workflow_startup_discovery_unavailable' }))
    .toBe(t('workflows.problem.interruptedSessionDiscoveryUnavailable'));
});

it('says a reviewer could not start with its selected model, and keeps the typed cause for Details', async () => {
  const { createReviewRecordPortV1: createRecords } = await import('@happier-dev/protocol/reviews/reviewArtifactV1');
  const { ReviewReviewerOutcomeV1Schema: outcomeSchema } = await import('@happier-dev/protocol/reviews/reviewPublicationEvidence');
  const { presentActionExecutionFailure } = await import('@/sync/ops/actions/resolveActionExecutionFailureMessage');
  const { t } = await import('@/text');
  // The real record port in memory settles the failed Session step of Review 9aed5b68 (v1-a-leaf-failure.jsonl).
  let row: Awaited<ReturnType<Parameters<typeof createRecords>[0]['read']>> = null;
  const records = createRecords({
    read: async () => row,
    create: async input => (row = { ...input, revision: { headerVersion: 1, bodyVersion: 1 } }),
    update: async input => {
      row = { ...row!, header: input.header, body: input.body, revision: { headerVersion: 2, bodyVersion: row!.revision.bodyVersion + 1 } };
      return { ok: true, revision: row.revision };
    },
  });
  const { reviewRound } = await records.start({ reviewId: 'model-review', title: 'Review', subjectKind: 'repository',
    sourceKind: 'workflow', reviewerIds: ['step-1-reviewer-1'], startedAt: 1 });
  await records.settle({ ...reviewRound, outcome: 'failed', finishedAt: 9, runs: [], reviewerOutcomes: [outcomeSchema.parse({
    key: 'step-1-reviewer-1', outcome: 'failed', errorCode: 'session_input_failed', runtimeIssueV1: { v: 1, scope: 'primary_session',
      status: 'failed', code: 'session_model_transition_apply_failed', source: 'agent_session_error', occurredAt: 5,
      sanitizedPreview: 'Provider session failed', failureCause: { phase: 'turn_start', failureReason: 'unknown' } },
  })] });
  const settled = (await records.read('model-review'))!.rounds[0]!;
  const [reviewer] = projectReviewRoundReviewers(settled, undefined);
  expect(reviewer!.reason).toBe(t('session.modelTransitionFailure.withoutRestart.notStarted'));
  const technical = presentActionExecutionFailure(reviewer!.failure!).technicalDetails.map(detail => detail.value);
  expect(technical).toEqual(expect.arrayContaining(['session_input_failed', 'session_model_transition_apply_failed']));
  // The existing per-reviewer Retry still covers it.
  expect(reviewRoundUnfinishedReviewers(settled, [reviewer!]).map(item => item.reviewerId)).toEqual(['step-1-reviewer-1']);
});

it('names a reviewer failure code once in Details when the Agent reported the same code', async () => {
  const { ReviewReviewerOutcomeV1Schema: outcomeSchema } = await import('@happier-dev/protocol/reviews/reviewPublicationEvidence');
  const { presentActionExecutionFailure } = await import('@/sync/ops/actions/resolveActionExecutionFailureMessage');
  const outcome = outcomeSchema.parse({ key: 'reviewer-1', outcome: 'failed', errorCode: 'acp_turn_failed', runtimeIssueV1: { v: 1,
    scope: 'primary_session', status: 'failed', code: 'acp_turn_failed', source: 'agent_session_error', occurredAt: 5 } });
  const { createReviewRecordPortV1: createRecords } = await import('@happier-dev/protocol/reviews/reviewArtifactV1');
  // The real record port in memory settles the round, as the Review writer does.
  let row: Awaited<ReturnType<Parameters<typeof createRecords>[0]['read']>> = null;
  const records = createRecords({ read: async () => row, create: async input => (row = { ...input, revision: { headerVersion: 1, bodyVersion: 1 } }),
    update: async input => {
      row = { ...row!, header: input.header, body: input.body, revision: { headerVersion: 2, bodyVersion: row!.revision.bodyVersion + 1 } };
      return { ok: true, revision: row.revision };
    } });
  const { reviewRound } = await records.start({ reviewId: 'same-code', title: 'Review', subjectKind: 'repository', sourceKind: 'workflow',
    reviewerIds: ['reviewer-1'], startedAt: 1 });
  await records.settle({ ...reviewRound, outcome: 'failed', finishedAt: 9, runs: [], reviewerOutcomes: [outcome] });
  const [reviewer] = projectReviewRoundReviewers((await records.read('same-code'))!.rounds[0]!, undefined);
  const technical = presentActionExecutionFailure(reviewer!.failure!).technicalDetails.map(detail => detail.value);
  expect(technical.filter(value => value === 'acp_turn_failed')).toHaveLength(1);
});

it('keeps an explicit native model reviewer identified by its Agent and mark across steps (U8 R7 NM1)', () => {
  // Captured SHIP-02 1123-mixed-workflow-terminal accepted launch; only Home, Machine and path are anonymized.
  const input = ReviewStartInputSchema.parse({ reviewers: [nativeModelReviewer], instructions: 'Review.', steps: [
    { kind: 'review', instructions: 'Review.', reviewers: [nativeModelReviewer] },
    { kind: 'verify', instructions: 'Verify.', reviewers: [nativeModelReviewer] },
  ] });
  const round = ReviewArtifactBodyV1Schema.parse(twoStepRound).rounds[0]!;
  // Current producer writes both fields, as captured on fresh mixed Review 760595ab (2026-11-23).
  const named = { ...round, reviewerOutcomes: undefined, ...reviewReviewerIdentitiesForStartV1(input) };
  expect(projectReviewRoundReviewers(named, undefined).map(({ name, agentId }) => ({ name, agentId }))).toEqual([
    { name: 'Claude · step 1', agentId: 'claude' }, { name: 'Claude · step 2', agentId: 'claude' },
  ]);
  // Another plugin's identically named local contribution is not the bundled Claude Agent.
  const other = ReviewStartInputSchema.parse({ reviewers: [{ ...nativeModelReviewer, launch: {
    ...nativeModelReviewer.launch, agentTarget: { kind: 'agent', identity: { pluginId: 'other.agent', localId: 'claude' } },
  } }], instructions: 'Review.' });
  const otherNamed = { ...named, reviewerIds: ['step-1-reviewer-1'], ...reviewReviewerIdentitiesForStartV1(other) };
  expect(projectReviewRoundReviewers(otherNamed, undefined)[0]?.agentId).toBeNull();
});

it('reopens the mixed roster with a plugin engine and its runner after a leaf cannot start', async () => {
  const input = ReviewStartInputSchema.parse({ instructions: 'Review.', reviewers: [
    { kind: 'engine', engineId: 'clawpatch',
      runnerAgentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } },
    { kind: 'engine', engineId: 'codex',
      runnerAgentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } },
  ] });
  let row: Awaited<ReturnType<ReviewArtifactTransportV1['read']>> = null;
  const transport: ReviewArtifactTransportV1 = {
    read: async () => row && structuredClone(row),
    create: async input => (row = { ...input, revision: { headerVersion: 1, bodyVersion: 1 } }),
    update: async input => {
      row = { ...row!, header: input.header, body: input.body, revision: { headerVersion: 2, bodyVersion: row!.revision.bodyVersion + 1 } };
      return { ok: true, revision: row.revision };
    },
  };
  const records = createReviewRecordPortV1(transport);
  const reviewerIds = ['step-1-reviewer-1', 'step-1-reviewer-2'];
  const { reviewRound } = await records.start({ reviewId: 'mixed-engine-roster', title: 'Review', subjectKind: 'repository',
    sourceKind: 'workflow', reviewerIds, startedAt: 1, ...reviewReviewerIdentitiesForStartV1(input) });
  expect((await records.read('mixed-engine-roster'))?.rounds[0]?.reviewerEngineIds).toEqual({
    'step-1-reviewer-1': 'clawpatch', 'step-1-reviewer-2': 'codex',
  });
  await records.settle({ ...reviewRound, outcome: 'partial', finishedAt: 2, runs: [], reviewerOutcomes: [
    ReviewReviewerOutcomeV1Schema.parse({ key: reviewerIds[0], outcome: 'launch_failed' }),
    ReviewReviewerOutcomeV1Schema.parse({ key: reviewerIds[1], outcome: 'completed',
      reviewOutcome: 'complete', materialization: { kind: 'complete' } }),
  ] });
  const reopened = await createReviewRecordPortV1(transport).read('mixed-engine-roster');
  const round = reopened!.rounds[0]!;
  expect(projectReviewRoundReviewers(round, undefined)).toMatchObject([
    { name: 'clawpatch on Codex', agentId: 'codex', outcome: 'failed' },
    { name: 'Codex', agentId: 'codex', outcome: 'completed' },
  ]);
  expect(round.reviewerOutcomes).toMatchObject([
    { engineId: 'clawpatch', agentId: 'happier.agent.codex/codex' },
    { engineId: 'codex', agentId: 'happier.agent.codex/codex' },
  ]);
});

it.each(['running', 'completed'] as const)('names a Session reviewer by its recorded Agent, not by the Session title, while %s', state => {
  // b9002f44's titled Session slot, augmented with P03A's admitted NM1b identity contract.
  const captured = ReviewArtifactBodyV1Schema.parse(settledRound).rounds[0]!;
  const round = { ...captured, state, reviewerIds: ['step-1-reviewer-1'], runs: [],
    reviewerDisplayNames: { 'step-1-reviewer-1': 'NM1 Security double-check' },
    reviewerAgentIds: { 'step-1-reviewer-1': 'happier.agent.claude/claude' },
    reviewerOutcomes: state === 'running' ? undefined : [{ reviewerId: 'step-1-reviewer-1',
      displayName: 'NM1 Security double-check', agentId: 'happier.agent.claude/claude', outcome: 'completed' as const }],
  };
  expect(projectReviewRoundReviewers(round, undefined)).toMatchObject([
    { name: 'Claude', agentId: 'claude', outcome: state },
  ]);
  // Two Sessions of one Agent read the same, so there their titles tell them apart.
  const second = 'step-2-reviewer-1';
  const two = { ...round, reviewerIds: [...round.reviewerIds, second],
    reviewerDisplayNames: { ...round.reviewerDisplayNames, [second]: 'Performance pass' },
    reviewerAgentIds: { ...round.reviewerAgentIds, [second]: 'happier.agent.claude/claude' },
    reviewerOutcomes: round.reviewerOutcomes && [...round.reviewerOutcomes, { reviewerId: second,
      displayName: 'Performance pass', agentId: 'happier.agent.claude/claude', outcome: 'completed' as const }] };
  expect(projectReviewRoundReviewers(two, undefined, reviewRosterOf([two])).map(reviewer => reviewer.name)).toEqual([
    joinHappierFacts('Claude', 'NM1 Security double-check'), joinHappierFacts('Claude', 'Performance pass'),
  ]);
  // Titled alike, they still get different names.
  const alike = { ...two, reviewerIds: ['a', 'b'], reviewerDisplayNames: { a: 'Review this change.', b: 'Review this change.' },
    reviewerAgentIds: { a: 'happier.agent.claude/claude', b: 'happier.agent.claude/claude' }, reviewerOutcomes: undefined };
  expect(new Set(projectReviewRoundReviewers(alike, undefined).map(reviewer => reviewer.name)).size).toBe(2);
});

it('keeps settled and retried Session identity authoritative without guessing from a Session title', () => {
  const captured = ReviewArtifactBodyV1Schema.parse(settledRound).rounds[0]!;
  const first = { ...captured, reviewerIds: ['session'], reviewerDisplayNames: { session: 'Security double-check' },
    reviewerAgentIds: { session: 'happier.agent.codex/codex' }, reviewerOutcomes: [{ reviewerId: 'session',
      displayName: 'Security double-check', agentId: 'happier.agent.claude/claude', outcome: 'completed' as const }],
  };
  const roster = reviewRosterOf([first]);
  expect(projectReviewRoundReviewers(first, undefined, roster)[0]).toMatchObject({ name: 'Claude', agentId: 'claude' });
  const retry = { ...first, state: 'running' as const, reviewerOutcomes: undefined, reviewerDisplayNames: undefined, reviewerAgentIds: undefined };
  expect(projectReviewRoundReviewers(retry, undefined, roster)[0]).toMatchObject({ name: 'Claude', agentId: 'claude' });
  // A titled historical round without Agent identity cannot borrow a later round's mark.
  const historical = { ...retry, reviewerDisplayNames: first.reviewerDisplayNames };
  expect(projectReviewRoundReviewers(historical, undefined, roster)[0]).toMatchObject({ name: 'Security double-check', agentId: null });
  // A Session can be titled like an Agent; another plugin's local id still cannot claim that mark.
  const other = { ...retry, reviewerDisplayNames: { session: 'claude' }, reviewerAgentIds: { session: 'other.agent/claude' } };
  expect(projectReviewRoundReviewers(other, undefined, roster)[0]).toMatchObject({ name: 'claude', agentId: null });
});

it('uses the sealed reviewer result and timing after settlement, even while its continued execution still runs', () => {
  // Captured real createReviewRecordPortV1.start/settle output (P02 producer e, 2026-11-22).
  const round = ReviewArtifactBodyV1Schema.parse(settledRound).rounds[0]!;
  const run = ExecutionRunPublicStateSchema.parse({ runId: 'claude', callId: 'call', sidechainId: 'side', intent: 'review',
    backendTarget: { kind: 'builtInAgent', agentId: 'claude' }, permissionMode: 'default', retentionPolicy: 'resumable',
    runClass: 'long_lived', ioMode: 'streaming', status: 'running', startedAtMs: 5000 });
  expect(projectReviewRoundReviewers(round, new Map([['claude', { run, findingsCount: 99 }]]))).toMatchObject([
    { reviewerId: 'first', name: 'Claude reviewer', outcome: 'partial', runId: 'claude', startedAt: 2000,
      finishedAt: 9000, findingsCount: null, run: null },
    { reviewerId: 'second', name: 'Codex reviewer', outcome: 'completed' },
  ]);
});

it('keeps captured historical Review A names without inventing individual results or timing from its running marker', () => {
  // Captured Review A, 2026-11-22T02:15:33Z: b1-refetched.json. Individual facts cannot be recovered from Partial.
  const round = ReviewArtifactBodyV1Schema.parse(historicalRound).rounds[0]!;
  const runId = round.runs[0]!.runId;
  const run = ExecutionRunPublicStateSchema.parse({ runId, callId: 'call', sidechainId: 'side', intent: 'review',
    backendTarget: { kind: 'builtInAgent', agentId: 'claude' }, permissionMode: 'default', retentionPolicy: 'resumable',
    runClass: 'long_lived', ioMode: 'streaming', status: 'running', startedAtMs: round.startedAt });
  expect(projectReviewRoundReviewers(round, new Map([[runId, { run, findingsCount: 99 }]]))).toEqual([
    { reviewerId: 'step-1-reviewer-1', name: 'Claude', named: true, agentId: 'claude', outcome: null, reason: null, findingsCount: null, run: null },
  ]);
  // The older completed neighbor also has no individual facts, even if its execution has since succeeded.
  expect(projectReviewRoundReviewers({ ...round, state: 'completed' }, new Map([[runId, {
    run: { ...run, status: 'succeeded', finishedAtMs: round.finishedAt! }, findingsCount: 99,
  }]]))).toEqual([
    { reviewerId: 'step-1-reviewer-1', name: 'Claude', named: true, agentId: 'claude', outcome: null, reason: null, findingsCount: null, run: null },
  ]);
  // A producer explicitly recording no outcomes is authoritative; only an absent field preserves the older roster.
  expect(projectReviewRoundReviewers({ ...round, reviewerOutcomes: [] }, undefined)).toEqual([]);
});

it('names same-Agent reviewers through the catalog with their mark and step, with one outcome word (captured Review 5bee0f3e)', async () => {
  // Captured public artifact body of the U8 R4 two-step Partial (two sequential Review steps, one Claude each).
  const round = ReviewArtifactBodyV1Schema.parse(twoStepRound).rounds[0]!;
  const { t } = await import('@/text');
  const reviewers = projectReviewRoundReviewers(round, undefined);
  expect(reviewers.map(reviewer => [reviewer.name, reviewer.agentId])).toEqual([
    [t('reviewWalkthrough.detail.reviewerInStep', { name: 'Claude', step: 1 }), 'claude'],
    [t('reviewWalkthrough.detail.reviewerInStep', { name: 'Claude', step: 2 }), 'claude'],
  ]);
  expect(reviewRoundReviewerOutcomeLabel('partial')).toBe(t('reviewWalkthrough.collection.statePartial'));
  // The Runs tab counts the rows it draws: one per reviewer, not the round's one Workflow run reference.
  expect(reviewRoundReviewerRowCount(round)).toBe(2);
  // Two reviewers of one step with the same Agent are told apart by their place, never by a raw id.
  const parallel = { ...round, reviewerIds: ['step-1-reviewer-1', 'step-1-reviewer-2'],
    reviewerDisplayNames: { 'step-1-reviewer-1': 'claude', 'step-1-reviewer-2': 'claude' }, reviewerOutcomes: undefined };
  expect(projectReviewRoundReviewers(parallel, undefined).map(reviewer => reviewer.name)).toEqual([
    t('reviewWalkthrough.detail.reviewerOrdinal', { name: 'Claude', count: 1 }),
    t('reviewWalkthrough.detail.reviewerOrdinal', { name: 'Claude', count: 2 }),
  ]);
  // A recorded name that is not an Agent (an engine label) stays as recorded, with no mark.
  expect(reviewRoundReviewerName({ reviewerIds: ['a'], reviewerDisplayNames: { a: 'CodeRabbit' } }, 'a')).toBe('CodeRabbit');
});

it('names a reviewer once per Review across rounds, names a lone unfinished reviewer, and says why it did not finish (U8 R5 P7, P8, reason)', async () => {
  const { t } = await import('@/text');
  const first = ReviewArtifactBodyV1Schema.parse(twoStepRound).rounds[0]!;
  // Round 2 from "Retry Claude · step 2": the same roster slot, alone, settled with P02's typed reason (887367bc64d).
  const second = ReviewArtifactBodyV1Schema.parse({ v: 1, rounds: [{ ...first, ordinal: 2, reviewerIds: ['step-2-reviewer-1'],
    reviewerDisplayNames: { 'step-2-reviewer-1': 'claude' }, reviewerOutcomes: [{ reviewerId: 'step-2-reviewer-1', displayName: 'claude',
      outcome: 'partial', reason: { run: 'failed', runtimeIssue: { source: 'usage_limit', code: 'usage_limit' } } }] }] }).rounds[0]!;
  const [only] = projectReviewRoundReviewers(second, undefined, reviewRosterOf([first, second]));
  expect(only!.name).toBe(t('reviewWalkthrough.detail.reviewerInStep', { name: 'Claude', step: 2 }));
  expect(reviewRoundReviewerName(second, 'step-2-reviewer-1', reviewRosterOf([first, second]))).toBe(only!.name);
  // The reason in words from the runtime-issue owner, never its code; one with no typed cause names how the run ended.
  expect(only!.reason).toEqual(expect.any(String));
  expect(only!.reason).not.toContain('usage_limit');
  expect(reviewRoundReviewerReasonWords({ run: 'launch_failed' })).toBe(t('reviewWalkthrough.detail.reasonLaunchFailed'));
  expect(reviewRoundReviewerReasonWords(undefined)).toBeNull();
  // An older one-reviewer Partial round has no individual result, yet its only reviewer is the one that didn't finish.
  const historical = ReviewArtifactBodyV1Schema.parse(historicalRound).rounds[0]!;
  expect(reviewRoundUnfinishedReviewers(historical, projectReviewRoundReviewers(historical, undefined)).map(reviewer => reviewer.name))
    .toEqual(['Claude']);
  expect(reviewRoundUnfinishedReviewers({ ...historical, state: 'completed' }, projectReviewRoundReviewers(historical, undefined))).toEqual([]);
});

it('keeps a scored partial distinct from a failed reviewer and names the typed provider cause', async () => {
  const { t } = await import('@/text');
  const round = ReviewArtifactBodyV1Schema.parse(twoStepRound).rounds[0]!;
  const reviewerId = round.reviewerIds[0]!;
  const [partial] = projectReviewRoundReviewers({ ...round, reviewerOutcomes: [{
    reviewerId, displayName: 'CodeRabbit', outcome: 'partial',
    reason: { run: 'completed', errorCode: 'coderabbit_rate_limit', reviewOutcome: 'partial',
      runtimeIssue: { source: 'usage_limit', code: 'coderabbit_rate_limit' } },
  }] }, undefined);
  expect(partial).toMatchObject({ outcome: 'partial', reason: t('session.usageLimitRecovery.banner.title'), engineStopped: true });
  expect(reviewRoundReviewerStateLabel(partial!)).toBe(t('reviewWalkthrough.collection.statePartial'));
  const reason = reviewRoundReviewerReasonWords({ run: 'failed', errorCode: 'provider_model_not_found', runtimeIssue: { source: 'agent_status_error', code: 'provider_model_not_found' } });
  expect(reason).toBe(t('session.startFailure.modelUnavailable'));
  expect(reviewRoundReviewerStateLabel({ outcome: 'failed', reason })).toBe(reason);
});

it('names a typed provider refusal in the run-failure words, never the producer text with its code inline (J5 N2)', () => {
  // The reviewer's settled reason as the CLI's Provider refusal presenter composes it: sentence, code, CLI recovery.
  const reason = reviewRoundReviewerReasonWords({ run: 'failed', errorCode: 'provider_endpoint_rate_limited',
    error: 'The Provider endpoint is rate limited. (provider_endpoint_rate_limited) Reload current Provider state and try again.' });
  expect(reason).not.toBeNull();
  expect(reason).not.toContain('provider_endpoint_rate_limited');
  expect(reason).not.toContain('Reload current Provider state');
});

it('names the runtime issue a generic run failure carries, never the composed producer text (J5 N2, Session Review)', () => {
  // A Session Review reviewer settles as execution_run_failed with its Session's runtime issue and the composed text.
  const reason = reviewRoundReviewerReasonWords({ run: 'failed', errorCode: 'execution_run_failed',
    error: 'The Provider endpoint is rate limited. (provider_endpoint_rate_limited) Reload current Provider state and try again.',
    runtimeIssue: { source: 'agent_session_error', code: 'provider_endpoint_rate_limited' } });
  expect(reason).not.toBeNull();
  expect(reason).not.toContain('provider_endpoint_rate_limited');
  expect(reason).not.toContain('Reload current Provider state');
});

it('names the reviewer usage limit carried by a generic Run failure', async () => {
  const { t } = await import('@/text');
  const round = ReviewArtifactBodyV1Schema.parse(twoStepRound).rounds[0]!;
  const reviewerId = round.reviewerIds[0]!;
  const receipt = ReviewReviewerOutcomeV1Schema.parse({ key: reviewerId, outcome: 'failed',
    ...projectReviewRunReasonV1({ status: 'failed', error: {
      code: 'execution_run_failed', message: 'Execution failed',
      runtimeIssueV1: { v: 1, scope: 'primary_session', status: 'failed', occurredAt: 5,
        code: 'usage_limit_reached', source: 'usage_limit' },
    } }, 'failed'),
  });
  const result = projectReviewRoundReviewerOutcomeV1(reviewerId, round, { outcome: 'failed', reviewerOutcomes: [receipt] });
  const [reviewer] = projectReviewRoundReviewers({ ...round, reviewerOutcomes: [result] }, undefined);
  expect(reviewer).toMatchObject({ reason: t('session.usageLimitRecovery.banner.title'), engineStopped: true });
});

it('says a reviewer stopped on its Agent sign-in, from the typed cause its Run settled with', async () => {
  // The real record port in memory: the Review settles the reviewer's own failed Run receipt (live Review ea34df55).
  let row: Awaited<ReturnType<ReviewArtifactTransportV1['read']>> = null;
  const records = createReviewRecordPortV1({
    read: async () => row,
    create: async input => (row = { ...input, revision: { headerVersion: 1, bodyVersion: 1 } }),
    update: async input => {
      row = { ...row!, header: input.header, body: input.body, revision: { headerVersion: 2, bodyVersion: row!.revision.bodyVersion + 1 } };
      return { ok: true, revision: row.revision };
    },
  });
  const { reviewRound } = await records.start({ reviewId: 'auth-review', title: 'Review', subjectKind: 'repository',
    sourceKind: 'workflow', reviewerIds: ['step-1-reviewer-1'], startedAt: 1 });
  await records.settle({ ...reviewRound, outcome: 'failed', finishedAt: 9, runs: [], reviewerOutcomes: [ReviewReviewerOutcomeV1Schema.parse({
    key: 'step-1-reviewer-1', outcome: 'failed', errorCode: 'execution_run_failed', runtimeIssueV1: { v: 1, scope: 'primary_session',
      status: 'failed', code: 'claude_authentication_failed', source: 'auth_error', occurredAt: 5,
      failureCause: { phase: 'authentication', failureReason: 'authentication_required', providerErrorCode: 'authentication_failed' } },
  })] });
  const settled = (await records.read('auth-review'))!.rounds[0]!;
  const { t } = await import('@/text');
  expect(projectReviewRoundReviewers(settled, undefined)[0]?.reason).toBe(t('errors.authenticationFailed'));
});

it('shows finished size evidence while the same tester continues at another size', () => {
  const prior = ReviewArtifactBodyV1Schema.parse(historicalRound).rounds[0]!;
  const reviewerId = 'step-1-reviewer-1';
  const reviewId = 'split-review';
  const round = { ...prior, state: 'running' as const, reviewerIds: [reviewerId], reviewerOutcomes: undefined };
  const full = buildReviewTryItReportFixture({ story: 'blocked', recording: 'unavailable' });
  const target = full.targets[0]!;
  const report = { ...full, targets: [target], steps: full.steps.filter(step => step.targetId === target.targetId), recordings: [] };
  const invocation = (size: number, lifecycle: 'completed' | 'running' | 'failed', result?: object, input?: unknown[]) => {
    const index = createWorkflowInvocationIndexFixture({ sequence: String(size), lifecycle });
    return WorkflowInvocationDetailV1Schema.parse({ index, parentRevision: 1, progress: {
      kind: 'happier.workflow-progress.v1', blockKind: 'step',
      invocationPath: { blockId: `${reviewerId}-size-${size}`, scope: [] }, attempt: '0',
      logicalInvocationRecordId: index.id, ...(result ? { result } : {}),
      ...(input ? { input: { document: { text: '', references: [] }, input }, reason: { code: 'workflow_step_preparation_failed' } } : {}),
    } });
  };
  const live = projectRoundReviewerSteps(reviewId, round, [
    invocation(1, 'completed', { reviewRound: { reviewId, roundOrdinal: round.ordinal }, reviewedFingerprint: null,
      commentIds: [], perEngineOutcome: [{ key: reviewerId, targetId: target.targetId, outcome: 'completed', tryIt: report }] }),
    invocation(2, 'running'),
  ]);
  expect(live.steps.has(reviewerId)).toBe(false);
  expect(live.tryItOutcomes).toHaveLength(1);
  expect(live.tryItOutcomes[0]?.tryIt?.steps).toMatchObject(report.steps);

  const binding = { reviewId, roundOrdinal: round.ordinal };
  const failedTarget = { ...target, targetId: 'other-size' };
  const failed = projectRoundReviewerSteps(reviewId, round, [
    invocation(1, 'running'),
    invocation(2, 'failed', undefined, [{ reviewRound: binding }, {
      kind: 'review_session.v1', reviewerId, targetId: failedTarget.targetId,
      tryIt: { app: { url: 'https://example.test' }, targets: [failedTarget],
        chosenFeatures: [{ name: 'saved-filters', title: 'Saved filters', reason: 'Selected' }] },
    }]),
  ]);
  expect(failed.steps.has(reviewerId)).toBe(false);
  expect(failed.tryItOutcomes[0]).toMatchObject({ outcome: 'failed', tryIt: {
    notCovered: ['other-size — The tester did not return a readable Try it report.'],
  } });
  expect(failed.tryItOutcomes[0]?.tryIt?.steps).toMatchObject([
    { targetId: failedTarget.targetId, scenarioId: 'saved-filters', verdict: 'could_not_do' },
  ]);
});

it('counts one expectation to retry when neither split size reached the chosen feature', () => {
  const full = buildReviewTryItReportFixture({ story: 'blocked', recording: 'unavailable' });
  const targets = full.targets.slice(0, 2);
  const title = 'Saved filters';
  const report: ReviewTryItReportV1 = { ...full, sourceTurnsByTarget: {}, targets, recordings: [],
    scenarios: [{ scenarioId: 'saved-filters', title, reason: 'Selected' }],
    steps: targets.map(({ targetId }) => ({ scenarioId: 'saved-filters', targetId, stepId: 'check', occurrence: 1,
      attempt: 1, title, verdict: 'not_run', actions: [], moments: [] })),
  };
  const testers = [{ rowId: 'tester', name: 'Tester', agentId: null, model: null, finishedAt: 1, report }];
  const retry = projectTryItAgain(testers, projectTryItExpectations(testers));
  expect(retry.failedCount).toBe(1);
  expect(new Set(retry.failed.map(({ targetId }) => targetId))).toEqual(new Set(targets.map(({ targetId }) => targetId)));
});
