import { expect, it, onTestFinished, vi } from 'vitest';
import axios from 'axios';
import { createAccountEncryptionCurrentnessFixture, createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { deriveWorkflowSessionInputLocalIdV2 } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { reviewTryItViewIdV1 } from '@happier-dev/protocol/reviews/reviewTryItViewIdV1';
import { rm } from 'node:fs/promises';
import { captureScmComparison } from '@/scm/comparisons/captureScmComparison';
import { projectCapturedComparison } from '@/scm/comparisons/projectCapturedComparison';
import { executeScmActionOperation } from '@/scm/actions/executeScmActionOperation';
import { runWithScmAccountScope } from '@/scm/accountScope';
import { createLocalScmRepositoryFixture } from '@/testkit/scm/scmBackendContractFixtures';
import { dispatchReviewSettlementAction } from '@happier-dev/protocol/actions/executor/review/settlement';
import type { ActionExecutorDeps } from '@happier-dev/protocol/actions/actionExecutor';
import type { ScmComparisonCaptureActionInput, ScmDiffFileActionRequest } from '@happier-dev/protocol/scm';
import { createInMemoryReviewRecordPortV1 } from '../../../../../packages/protocol/src/reviews/reviewArtifactV1.testkit';
import { ReviewStartTerminalValueV1Schema } from '@happier-dev/protocol/actions/specs/executionRunCompletion';
import { zodSchemaToJsonSchemaObject } from '@happier-dev/protocol/actions/actionInputJsonSchema';
import { projectNativeJsonValueForTransport, type JsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import type { SessionMessageReplyOutcomeV1 } from '@happier-dev/protocol/sessions/messages/sessionMessageReplyV1';

import { createProductionWorkflowSessionStepExecutor, createWorkflowSessionStepExecutor } from './sessionStepExecutor';
import { createAdmittedFreshWorkflowSessionConversation } from './workflowSessionStartup.testkit';
import { materializeAuthorizedWorkflowSessionReview, materializeWorkflowSessionReview, projectWorkflowSessionReviewResult } from './reviewSessionStep';
import { WORKFLOW_SESSION_REPLY_SECRET_MASKED_CODE } from '@happier-dev/protocol/workflows/workflowResultFieldsV1';
import { TRANSCRIPT_SECRET_REDACTED } from '@/api/session/client/transport/transcriptSecretRedaction';

const reviewRound = { reviewId: 'actual-review', roundOrdinal: 2 };
const workflowRunId = 'actual-workflow';
const authorization = { admittedPermissionCeiling: 'default', principal: { kind: 'host' } } as const;

async function executeSessionReview(reply: string | SessionMessageReplyOutcomeV1, setup?: Readonly<{
  prepared: JsonValue;
  originSessionId: string;
  root: string;
  comments: NonNullable<ActionExecutorDeps['reviewCommentAction']>;
  executeCapturedFile: (request: ScmDiffFileActionRequest) => Promise<unknown>;
  executeCapturedComparison: (request: ScmComparisonCaptureActionInput) => Promise<unknown>;
  reviewRecords: ReturnType<typeof createInMemoryReviewRecordPortV1>;
}>, reviewer = { reviewRound, id: 'step-1-reviewer-1', localInputId: 'actual-input' }) {
  const execute = createWorkflowSessionStepExecutor({
    credentials: { token: 'token', encryption: null },
    prepareConversation: async () => { throw new Error('An admitted input is observed in place'); },
    materializeConversation: async () => { throw new Error('An admitted input is observed in place'); },
    sessionInput: {
      enqueue: async () => { throw new Error('An admitted input is observed in place'); },
      observe: async () => ({ ok: true, sessionId: 'actual-session', localId: reviewer.localInputId,
        result: typeof reply === 'string' ? { kind: 'final_text', text: reply } : { kind: 'fulfilled', outcome: reply } }),
    },
    materializeReview: input => materializeWorkflowSessionReview({ ...input, context: { surface: 'agent' },
      agentId: 'actual-agent', serverId: 'actual-home', workspace: { machineId: 'machine', path: '/repo' },
      comments: async () => { throw new Error('Empty findings do not publish a comment'); },
      ...(setup ? { workspace: { machineId: 'machine', path: setup.root }, comments: setup.comments,
        executeCapturedFile: setup.executeCapturedFile, executeCapturedComparison: setup.executeCapturedComparison,
        reviewRecords: setup.reviewRecords } : {}),
    }),
  });
  return await execute({ runId: workflowRunId,
    step: { kind: 'step', id: 'review', document: { text: 'Inspect', references: [], attachments: [] }, input: [],
      result: { kind: 'json', schema: zodSchemaToJsonSchemaObject(ReviewStartTerminalValueV1Schema) } },
    invocation: { kind: 'happier.workflow-progress.v1', blockKind: 'step', invocationPath: { blockId: 'review', scope: [] },
      attempt: '1', logicalInvocationRecordId: 'actual-invocation',
      execution: { kind: 'session', sessionId: 'actual-session', localInputId: reviewer.localInputId } },
    input: { text: 'Inspect', references: [], attachments: [], values: [setup?.prepared ?? { reviewRound: reviewer.reviewRound },
      { kind: 'review_session.v1', reviewerId: reviewer.id }] },
    execution: {}, executionTarget: { kind: 'session' },
    authorization,
    workspace: { machineId: 'machine', directory: setup?.root ?? '/repo', checkoutRootPath: setup?.root ?? '/repo' },
    ...(setup ? { originSessionId: setup.originSessionId } : {}),
    beforeInputAdmission: async () => { throw new Error('An admitted input is observed in place'); }, onInputAccepted: async () => {},
  });
}

it.each(['complete', 'partial'] as const)('publishes a restored Session review as host receipts with %s coverage', async reviewOutcome => {
  const rawText = JSON.stringify({ reviewOutcome, summary: 'Inspected.', overviewMarkdown: 'Inspected.', findings: [],
    questions: [], assumptions: [], reviewRound: { reviewId: 'model-invented', roundOrdinal: 99 },
    commentIds: ['model-invented'], perEngineOutcome: [] });
  const result = await executeSessionReview(rawText);
  expect(result).toEqual({ kind: 'completed', resultEncoding: 'typed', result: {
    reviewRound, reviewedFingerprint: null, commentIds: [],
    perEngineOutcome: [{ key: 'step-1-reviewer-1', outcome: 'completed', reviewOutcome, materialization: { kind: 'complete' },
      questionSummary: { runRef: { runId: workflowRunId, callId: 'actual-input', backendId: 'actual-agent' },
        overviewMarkdown: 'Inspected.', questions: [], assumptions: [] },
      finishedAt: expect.any(Number) }],
  } });
});

it('reopens a settled Workflow Review with both Session reviewers’ summaries', async () => {
  const records = createInMemoryReviewRecordPortV1();
  const reviewers = [
    { id: 'first-reviewer', localInputId: 'first-input', subject: 'permissions' },
    { id: 'second-reviewer', localInputId: 'second-input', subject: 'navigation' },
  ];
  const { reviewRound } = await records.start({
    reviewId: 'review-with-two-sessions', title: 'Review', subjectKind: 'comparison', sourceKind: 'workflow',
    reviewerIds: reviewers.map(reviewer => reviewer.id), startedAt: 1,
  });
  const summaries = reviewers.map(({ subject }) => ({
    overviewMarkdown: `Reviewed ${subject}.`,
    questions: [{ id: 'q1', text: `Who owns ${subject}?`, status: 'open' }],
    assumptions: [{ id: 'a1', text: `Existing ${subject} will be preserved.` }],
  }));
  const reviewerResults = await Promise.all(reviewers.map(async (reviewer, index) => {
    const result = await executeSessionReview(JSON.stringify({
      reviewOutcome: 'complete', summary: `Inspected ${reviewer.subject}.`, findings: [], ...summaries[index],
      runRef: { runId: 'model-run', callId: 'model-input', backendId: 'model-agent' },
    }), undefined, { ...reviewer, reviewRound });
    if (result.kind !== 'completed') throw new Error('Expected the Session reviewer receipt');
    return result.result;
  }));
  expect(await dispatchReviewSettlementAction({
    deps: { reviewRecords: () => records },
    ctx: { surface: 'agent', actionCaller: { kind: 'workflowRun', runId: workflowRunId, authorization } },
    data: { reviewRound, reviewerResults },
  })).toMatchObject({ ok: true });

  const artifact = await records.read(reviewRound.reviewId);
  expect(artifact?.rounds.at(-1)).toMatchObject({
    state: 'completed',
    runs: [{ kind: 'workflow', runId: workflowRunId }],
    reviewerQuestionSummaries: reviewers.map((reviewer, index) => ({
      reviewerId: reviewer.id, ...summaries[index],
      runRef: { runId: workflowRunId, callId: reviewer.localInputId, backendId: 'actual-agent' },
    })),
  });
});

it('seals Workflow Session findings with the admitted hosted patch from the originating Session', async () => {
  const repository = createLocalScmRepositoryFixture({ executable: 'git', repoMode: '.git', prefix: 'review-session-anchor-' });
  try {
    await runWithScmAccountScope('requester', async () => {
      const root = repository.rootPath;
      const originSessionId = 'origin-session';
      const baseOid = 'a'.repeat(40);
      const headOid = 'b'.repeat(40);
      const locator = { providerId: 'github', repository: 'owner/repo', number: 17 };
      const path = 'totals.py';
      const url = 'https://github.com/owner/repo/pull/17';
      const captureInput = { cwd: root, sessionId: originSessionId,
        source: { kind: 'pullRequest', locator: { ...locator, baseOid, headOid,
          sourceAction: { action: { pluginId: 'happier.scm.forge.github', localId: 'triage/list-github-changed-files' }, input: {} } } } } as const;
      const capture = await captureScmComparison({ ...captureInput,
        // Only the authenticated forge page and signed comment HTTP transport are boundaries in this witness.
        readPullRequestComparisonPage: async () => ({ kind: 'changedFiles', omittedRowCount: 0, projectionTruncated: false,
          rows: [{ path, status: 'added', diffAvailable: true, evidence: { state: 'available',
            patch: '@@ -0,0 +1,2 @@\n+def average(values):\n+    return sum(values) / len(values)\n' } }],
          comparison: { url, beforeOid: baseOid, baseOid, headOid, locator, totalFileCount: 1, enumeratedFileCount: 1,
            freshness: 'current', inventory: 'complete', content: 'complete', reasons: [] },
        }),
      });
      const projected = projectCapturedComparison(capture, { kind: 'index' });
      if (!projected.success) throw new Error(projected.error);
      expect(projected.comparison.inventory.files[0]?.evidence.state).toBe('deferred');
      const written: unknown[] = [];
      const reads: string[] = [];
      const comments: NonNullable<ActionExecutorDeps['reviewCommentAction']> = Object.assign(
        async () => { throw new Error('Use the batch boundary'); }, {
          createBatch: async (items: Parameters<NonNullable<NonNullable<ActionExecutorDeps['reviewCommentAction']>['createBatch']>>[0]) =>
            items.map(item => {
              written.push(item.input);
              return { ok: false as const, error: 'Test stop at the signed write boundary', errorCode: 'test_stop' };
            }),
        },
      );
      const modelFinding = { severity: 'high', category: 'correctness', filePath: path, startLine: 1, endLine: 2,
        title: 'Empty average raises', summary: 'The empty input divides by zero.' };
      const reviewRecords = createInMemoryReviewRecordPortV1();
      const authorizeSession = async (sessionId: string | undefined) => sessionId === originSessionId;
      const boundary = { originSessionId, root, comments, reviewRecords,
        executeCapturedFile: async (request: ScmDiffFileActionRequest) => {
          if (!('captured' in request) || !request.captured) throw new Error('A retained read is required');
          reads.push(request.captured.path);
          return await executeScmActionOperation({ actionId: 'scm.diff.file', input: request, workingDirectory: root, authorizeSession });
        },
        executeCapturedComparison: async (request: ScmComparisonCaptureActionInput) =>
          await executeScmActionOperation({ actionId: 'scm.diffSummary.capture', input: request, workingDirectory: root, authorizeSession }),
      };
      const reply = JSON.stringify({ reviewOutcome: 'complete', summary: 'Inspected.', overviewMarkdown: 'Inspected.',
        findings: [{ ...modelFinding, id: 'one' },
          { ...modelFinding, id: 'two', title: 'Zero denominator', startLine: 2 }],
      });
      await executeSessionReview(reply, { ...boundary, prepared: projectNativeJsonValueForTransport({
        reviewRound, comparisonId: capture.comparison.id, comparison: projected.comparison,
      }) });
      expect(written).toMatchObject([
        { anchor: { kind: 'range', filePath: path, startLine: 1, endLine: 2, side: 'after' },
          snapshot: { kind: 'text', selectedLines: ['def average(values):', '    return sum(values) / len(values)'],
            diffContext: { baseSha: baseOid, headSha: headOid, side: 'after' } } },
        { anchor: { kind: 'line', filePath: path, line: 2, side: 'after' },
          snapshot: { kind: 'text', selectedLines: ['    return sum(values) / len(values)'] } },
      ]);
      expect(reads).toEqual([path]);

      // A round over only the new commits compares a range; its findings still belong to the Review's pull request.
      await reviewRecords.start({ reviewId: reviewRound.reviewId, title: 'Pull request', subjectKind: 'comparison', sourceKind: 'workflow',
        reviewerIds: ['step-1-reviewer-1'], startedAt: 1, comparisonId: capture.comparison.id,
        comparisonCapture: { input: { ...captureInput, comparisonId: capture.comparison.id }, target: { kind: 'machine', machineId: 'machine' } } });
      written.length = 0;
      await executeSessionReview(reply, { ...boundary, prepared: projectNativeJsonValueForTransport({
        reviewRound, comparisonId: 'new-commits', comparison: { ...projected.comparison, id: 'new-commits', pullRequest: undefined,
          source: { kind: 'revisionRange', baseOid, headOid } },
      }) });
      const link = { kind: 'pullRequest', url };
      expect(written).toMatchObject([{ linkedRefs: expect.arrayContaining([link]) }, { linkedRefs: expect.arrayContaining([link]) }]);
    });
  } finally {
    await rm(repository.rootPath, { recursive: true, force: true });
  }
});

it('names secret masking when the stored Session review reply no longer parses', async () => {
  // The reply as the transcript writer stored it: a registered secret replaced part of the JSON.
  expect(await executeSessionReview(`{"reviewOutcome":"complete","findings":[{"line":${TRANSCRIPT_SECRET_REDACTED}2}]}`))
    .toMatchObject({ kind: 'completed', result: { reviewRound, perEngineOutcome: [
      { key: 'step-1-reviewer-1', outcome: 'failed', errorCode: WORKFLOW_SESSION_REPLY_SECRET_MASKED_CODE },
    ] } });
  expect(await executeSessionReview('not a review')).toMatchObject({ kind: 'completed', result: { reviewRound,
    perEngineOutcome: [{ key: 'step-1-reviewer-1', outcome: 'failed', errorCode: 'invalid_output' }] } });
});

it('retains failed Session review receipts and a stopped reviewer, while leaving attention with the Session owner', async () => {
  const issue = { v: 1 as const, scope: 'primary_session' as const, status: 'failed' as const,
    code: 'agent_cli_not_ready', source: 'agent_session_error' as const, occurredAt: 1 };
  const failed = await executeSessionReview({ kind: 'failed', runtimeIssueV1: issue });
  expect(failed).toMatchObject({ kind: 'completed', resultEncoding: 'typed', result: { reviewRound,
    perEngineOutcome: [{ key: 'step-1-reviewer-1', outcome: 'failed', errorCode: 'agent_cli_not_ready', runtimeIssueV1: issue }] } });
  if (failed.kind !== 'completed') throw new Error('Expected a retained Review receipt');
  expect(ReviewStartTerminalValueV1Schema.safeParse(failed.result).success).toBe(true);
  expect(await executeSessionReview({ kind: 'failed', runtimeIssueV1: { ...issue, source: 'usage_limit' } }))
    .toMatchObject({ kind: 'needs_attention', code: 'agent_cli_not_ready' });
  // Stopping one reviewer is that reviewer's own result, so the other reviewers finish.
  const stopped = await executeSessionReview({ kind: 'cancelled' });
  expect(stopped).toMatchObject({ kind: 'completed', result: { reviewRound,
    perEngineOutcome: [{ key: 'step-1-reviewer-1', outcome: 'cancelled' }] } });
  if (stopped.kind !== 'completed') throw new Error('Expected a retained stopped reviewer');
  expect(ReviewStartTerminalValueV1Schema.safeParse(stopped.result).success).toBe(true);
});


it('retains the startup Action cause when an admitted reviewer Agent is no longer installed', async () => {
  const absent = async () => { throw new Error('The removed Agent cannot reach Session transport'); };
  const host = { credentials: { token: 'token', encryption: null }, machineId: 'machine', machineAdmissionTransport: absent };
  const execute = createProductionWorkflowSessionStepExecutor({ ...host,
    createFreshConversation: createAdmittedFreshWorkflowSessionConversation({
      ...host, serverId: 'home', originRunId: 'actual-workflow', workDepth: 0,
    }),
    resolveSharedRunConversation: absent, resolveProducerConversation: absent, resolveExistingSessionConversation: absent,
  });
  const result = await execute({ runId: 'actual-workflow',
    step: { kind: 'step', id: 'review', document: { text: 'Inspect', references: [], attachments: [] }, input: [],
      result: { kind: 'json', schema: zodSchemaToJsonSchemaObject(ReviewStartTerminalValueV1Schema) } },
    invocation: { kind: 'happier.workflow-progress.v1', blockKind: 'step', invocationPath: { blockId: 'review', scope: [] },
      attempt: '1', logicalInvocationRecordId: 'actual-invocation' },
    input: { text: 'Inspect', references: [], attachments: [], values: [{ reviewRound },
      { kind: 'review_session.v1', reviewerId: 'step-1-reviewer-1' }] },
    execution: { conversation: { kind: 'fresh' }, agentTarget: { kind: 'agent',
      identity: { pluginId: 'happier.agent.claude', localId: 'removed-fixture-contribution' } } },
    executionTarget: { kind: 'session' },
    authorization: { admittedPermissionCeiling: 'default', principal: { kind: 'host' } },
    workspace: { machineId: 'machine', directory: '/repo', checkoutRootPath: '/repo' },
    beforeInputAdmission: absent, onInputAccepted: absent,
  });
  expect(result.kind).toBe('completed');
  if (result.kind !== 'completed') throw new Error('Expected the retained Review startup receipt');
  expect(ReviewStartTerminalValueV1Schema.parse(result.result).perEngineOutcome).toEqual([
    { key: 'step-1-reviewer-1', outcome: 'failed', errorCode: 'target_unavailable', finishedAt: expect.any(Number),
      failureCause: { phase: 'session.agent_target', errorClass: 'Error', errorCode: 'agent_contribution_unavailable',
        httpStatus: null } },
  ]);
});

const outputLimitIssue = { v: 1, scope: 'primary_session', status: 'failed',
  code: 'agent_turn_output_limit', source: 'agent_session_error', occurredAt: 7,
} as const;

const unreadAnswerB = 'All four Ledger pages captured and posted — Invoices (snap1), Customers, Payments, and Reports — each with heading-visible 16:10 crops from laptop captures, sample data left intact, browser kept open.';
const unreadAnswerC = 'All distinct features have now been posted via `session.update.post` — 7 features: view-invoices, filter-invoices, view-payments, view-customers, view-reports, add-invoice and navigation — each with 16:10 crops and request IDs. The earlier `publish_draft` blocker was resolved by using the correct schema (summary + appFeature). The JSON report from the previous turn remains the delivered review outcome; browser recording was stopped at 93s and the view remains open.';

it.each([
  { name: 'C keeps the last readable answer in the step', rawText: unreadAnswerC, explore: true, posts: true, earlier: true },
  { name: 'B settles from the feature posts and keeps their film', rawText: unreadAnswerB, explore: true, posts: true, earlier: false },
  { name: 'B still settles from the retained posts when the Browser runtime is gone', rawText: unreadAnswerB, explore: true, posts: true, earlier: false, browserGone: true },
  { name: 'an ambiguous Browser request leaves the posted feature self-reported', rawText: unreadAnswerB, explore: true, posts: true, earlier: false, ambiguousRequest: true },
  { name: 'exploration without posts keeps the failure and film', rawText: unreadAnswerB, explore: true, posts: false, earlier: false },
  { name: 'ordinary Try it keeps the failure and film despite a post', rawText: unreadAnswerB, explore: false, posts: true, earlier: false },
  { name: 'interrupted exploration keeps its posted feature and film', rawText: '{"reviewOutcome":"complete","findings":[', explore: true, posts: true,
    earlier: false, issue: outputLimitIssue },
  { name: 'textless failed exploration joins its posted feature and film through live settlement', rawText: '', explore: true, posts: true,
    earlier: false, issue: { ...outputLimitIssue, code: 'agent_crashed' }, textless: true },
])('$name', async ({ rawText, explore, posts, earlier, browserGone, ambiguousRequest, issue, textless }) => {
  const sessionId = 'ledger-tester';
  const reviewerId = 'ledger-reviewer';
  const invocationRecordId = 'ledger-invocation';
  const turn = { runId: workflowRunId, invocationRecordId };
  const localInputId = deriveWorkflowSessionInputLocalIdV2({ purpose: 'invocation', ...turn });
  const params = {
    runId: workflowRunId, invocationRecordId, step: { id: 'review' },
    invocation: { kind: 'happier.workflow-progress.v1', blockKind: 'step',
      invocationPath: { blockId: 'review', scope: [] }, attempt: '1', logicalInvocationRecordId: invocationRecordId },
    workspace: { machineId: 'machine', directory: '/repo', checkoutRootPath: '/repo' },
    input: { values: [{ reviewRound }, { kind: 'review_session.v1', reviewerId, tryIt: {
      app: { url: 'https://ledger.example.test' }, targets: [{ targetId: 'desktop', kind: 'browser' }],
      ...(explore ? { exploreApp: true } : {}),
    } }] as const },
  } satisfies Parameters<typeof materializeAuthorizedWorkflowSessionReview>[0]['params'];
  const report = (name: string) => JSON.stringify({ reviewOutcome: 'complete', summary: name, overviewMarkdown: name,
    findings: [], tryIt: { notCovered: [], scenarios: [{ scenarioId: name, title: name, steps: [{
      stepId: 'see-page', targetId: 'desktop', title: name, verdict: 'passed', requestIds: ['customers-request'],
    }] }] } });
  const row = (seq: number, content: Record<string, unknown>, runtimeTurnId = 'ledger-turn') => ({
    id: 'message-' + seq, seq, createdAt: seq,
    content: { t: 'plain', v: { role: 'agent', content, meta: { runtimeTurnId } } },
  });
  const answer = (seq: number, text: string, turnId?: string) =>
    row(seq, { type: 'acp', agentId: 'claude', data: { type: 'text', text } }, turnId);
  const post = (seq: number, name: string) => row(seq, { type: 'event', id: 'post-' + seq,
    data: { type: 'worker-report', appFeature: {
      page: { name, title: 'Customers', way: ['Open Customers'], tests: [] },
      evidence: { targetId: 'desktop', requestId: 'customers-request' },
      picture: { kind: 'request', requestId: 'customers-request', crop: { x: 0, y: 0, width: 0.8, height: 0.5 } },
    } } });
  const rows = [post(1, 'outside-step'),
    ...(earlier ? [answer(3, report('old-report'), 'earlier-turn'), answer(5, report('last-readable'), 'earlier-turn')] : []),
    ...(posts ? [post(4, 'view-customers')] : []),
    answer(6, report('foreign-turn'), 'side-turn'), ...(textless ? [] : [answer(7, rawText)]),
    answer(8, report('later-input'), 'later-turn'), post(9, 'after-step')].sort((a, b) => a.seq - b.seq);
  const nativeTurn = { turnId: 'ledger-turn', status: issue ? 'failed' : 'completed', startedAt: 2, updatedAt: 7, terminalAt: 7,
    workflowInvocation: turn, transcriptAnchors: {
      startUserMessageSeq: earlier ? 6 : 2, userMessageSeqs: [earlier ? 6 : 2], startSeqInclusive: earlier ? 6 : 2, endSeqInclusive: 7, finalAssistantMessageSeq: textless ? null : 7,
    } };
  const previousTurn = { ...nativeTurn, turnId: 'earlier-turn', startedAt: 2, updatedAt: 5, terminalAt: 5,
    transcriptAnchors: { startUserMessageSeq: 2, userMessageSeqs: [2], startSeqInclusive: 2, endSeqInclusive: 5, finalAssistantMessageSeq: 5 },
  };
  const http = vi.spyOn(axios, 'get').mockImplementation(async (request: string) => {
    const { pathname, searchParams } = new URL(request);
    if (pathname === '/v1/account/encryption/currentness') return { status: 200, data: createAccountEncryptionCurrentnessFixture() };
    if (pathname === '/v2/sessions/' + sessionId) return { status: 200, data: { session: createSessionRecordFixture({
      id: sessionId, active: true, encryptionMode: 'plain', machineId: 'machine', metadata: JSON.stringify({
        machineId: 'machine', path: '/repo', runtimeDescriptorV1: { v: 1, agentId: 'claude', agent: {} },
      }),
    }) } };
    if (pathname === '/v1/sessions/' + sessionId + '/turns') return { status: 200, data: { v: 1, sessionId, updatedAt: 7, turns: earlier ? [nativeTurn, previousTurn] : [nativeTurn] } };
    if (pathname === '/v2/sessions/' + sessionId + '/pending') return { status: 200, data: { pending: [] } };
    if (pathname === '/v1/sessions/' + sessionId + '/messages') return { status: 200, data: {
      hasMore: false, messages: searchParams.get('role') === 'user' ? [] : rows.filter(row => row.seq > Number(searchParams.get('afterSeq'))),
    } };
    throw new Error('Unexpected Home read ' + request);
  });
  onTestFinished(() => { http.mockRestore(); });
  const materialize = (input: Parameters<typeof materializeAuthorizedWorkflowSessionReview>[0]) =>
    materializeAuthorizedWorkflowSessionReview(input, { surface: 'agent' }, {
    credentials: { token: 'token', encryption: null }, serverId: 'home',
    actionExecutor: { execute: async () => { throw new Error('No action should be started'); } },
    resolveReviewServices: async () => ({ comments: async () => { throw new Error('No findings should be written'); } }),
    readTryItView: async ({ browserSessionId, viewId }) => {
      expect(browserSessionId).toBe(sessionId);
      expect(viewId).toBe(reviewTryItViewIdV1(reviewRound, reviewerId, 'desktop', invocationRecordId));
      if (browserGone) return { actions: [], recordings: [] };
      return {
        actions: [{ requestId: 'customers-request', actionId: 'browser.automation.check', status: 'succeeded',
          timelineEntryId: 'customers-chapter', ...(ambiguousRequest ? { ambiguousRequestId: true } : {}), check: { met: true, expected: 'Customers', observed: 'Customers' } }],
        recordings: [{ recordingId: 'ledger-film', coverage: 'complete', sessionId,
          mediaRef: { refKind: 'sessionMedia', mediaKind: 'video', mediaId: 'ledger-video', mimeType: 'video/webm', sizeBytes: 27 },
          chapters: [{ v: 1, chapterId: 'customers-chapter', actionId: 'browser.automation.check', startOffsetMs: 1, endOffsetMs: 5,
            status: 'succeeded', requesterClass: 'agent', actionKind: 'check', diagnosticsRefs: [] }] }],
      };
    },
  });
  const receipt = textless && issue ? await createWorkflowSessionStepExecutor({
    credentials: { token: 'token', encryption: null },
    prepareConversation: async () => { throw new Error('An admitted input is observed in place'); },
    materializeConversation: async () => { throw new Error('An admitted input is observed in place'); },
    sessionInput: {
      enqueue: async () => { throw new Error('An admitted input is observed in place'); },
      observe: async () => ({ ok: true, sessionId, localId: localInputId,
        result: { kind: 'fulfilled', outcome: { kind: 'failed', runtimeIssueV1: issue } } }),
    },
    materializeReview: materialize,
  })({
    ...params, execution: {}, executionTarget: { kind: 'session' }, authorization,
    step: { ...params.step, kind: 'step', document: { text: 'Explore', references: [], attachments: [] }, input: [],
      result: { kind: 'json', schema: zodSchemaToJsonSchemaObject(ReviewStartTerminalValueV1Schema) } },
    invocation: { ...params.invocation, execution: { kind: 'session', sessionId, localInputId } },
    input: { ...params.input, text: 'Explore', references: [], attachments: [] },
    beforeInputAdmission: async () => { throw new Error('An admitted input is observed in place'); }, onInputAccepted: async () => {},
  }) : projectWorkflowSessionReviewResult(params, await materialize({ params, sessionId, localInputId, rawText,
    ...(issue ? { interruption: { code: issue.code, runtimeIssueV1: issue } } : {}) }), rawText);
  expect(receipt.kind).toBe('completed');
  if (receipt.kind !== 'completed') throw new Error('Expected a Review receipt');
  const outcome = ReviewStartTerminalValueV1Schema.parse(receipt.result).perEngineOutcome[0];
  if (browserGone) {
    expect(outcome).toMatchObject({ outcome: 'completed', reviewOutcome: 'partial', tryIt: {
      steps: [{ scenarioId: 'view-customers', targetId: 'desktop', verification: 'self_reported', verdict: 'not_run',
        reason: expect.stringContaining('customers-request'), actions: [], moments: [] }],
      recordings: [],
    } });
    return;
  }
  if (ambiguousRequest) {
    expect(outcome).toMatchObject({ outcome: 'completed', reviewOutcome: 'partial', tryIt: {
      steps: [{ scenarioId: 'view-customers', targetId: 'desktop', verification: 'self_reported', verdict: 'not_run',
        actions: [], moments: [] }],
      recordings: [{ recordingId: 'ledger-film' }],
    } });
    return;
  }
  expect(outcome).toMatchObject({ tryIt: { recordings: [{ recordingId: 'ledger-film', sessionId, mediaRef: { mediaId: 'ledger-video' } }] } });
  if (earlier || (explore && posts)) {
    expect(outcome).toMatchObject({ ...(issue
      ? { outcome: 'failed', errorCode: issue.code, runtimeIssueV1: issue }
      : { outcome: 'completed', reviewOutcome: earlier ? 'complete' : 'partial' }), tryIt: {
      steps: [{ scenarioId: earlier ? 'last-readable' : 'view-customers', targetId: 'desktop',
        ...(earlier ? { verdict: 'passed', verification: 'checked' } : { verdict: 'not_run', verification: 'self_reported' }),
        actions: [{ requestId: 'customers-request' }], moments: [{ recordingId: 'ledger-film', chapterId: 'customers-chapter' }] }],
    } });
    if (earlier) expect(outcome?.questionSummary?.overviewMarkdown).toBe('last-readable');
    else {
      expect(outcome?.tryIt?.notCovered).toContain('The tester did not return a readable Try it report.');
      expect(outcome?.tryIt?.sourceTurn).toMatchObject({ sessionId, startSeqInclusive: 2, endSeqInclusive: 7 });
    }
    expect(outcome?.tryIt?.recordings[0]?.chapters[0]?.actionId).toBe('browser.automation.check');
  } else {
    expect(outcome).toMatchObject({ outcome: 'failed', errorCode: 'invalid_output', tryIt: { steps: [] } });
  }
});
