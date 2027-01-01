import { reviewTryItViewIdV1 } from '../../reviews/reviewTryItViewIdV1.js';
import { projectSessionSummaryV1 } from '../../sessions/control/listResult.js';
import { describe, expect, it } from 'vitest';
import { createActionExecutor, type ActionExecutorContext, type ActionExecutorDeps } from '../actionExecutor.js';
import { ActionRequestAttributionV1Schema } from '../actionRequestAttributionV1.js';
import { ReviewGetRequestV1Schema } from '../../reviews/reviewListV1.js';
import { WorkflowCaptureActionRequestV1Schema } from '../../workflows/workflowDiscussionCaptureV1.js';
import { WorkflowActionFailureV1Schema } from '../../workflows/workflowProgressV1.js';
import { createWorkflowActionExecutor } from './workflowAccountActions.js';
import { captureWorkflowDefinitionV1 } from './workflowDefinitionCapture.js';
import { createWorkflowDefinitionActions } from './workflowDefinitions.js';
import { DiscussionOpenedMessageV1Schema, DiscussionReadInputV1Schema, type DiscussionReadInputV1 } from '../../discussions/actions.js';
import { DISCUSSION_DEFAULT_PAGE_SIZE_V1 } from '../../discussions/query.js';
import { validateWorkflowDefinition } from '../../workflows/workflowValidationV1.js';
import { validateHostInputTypeValue } from '../../inputs/inputTypeRuntime.js';
import { WorkflowDefinitionCaptureResultV1Schema } from '../../workflows/workflowDiscussionCaptureV1.js';
import { ReviewTryItReportV1Schema } from '../../reviews/reviewTryItV1.js';
import { createInMemoryReviewRecordPortV1 } from '../../reviews/reviewArtifactV1.testkit.js';

const discussion = { serverId: 'home', discussionId: 'discussion' };
const message = (id: string, seq: number, text: string, sessionId?: string, parent?: string) => DiscussionOpenedMessageV1Schema.parse({
  id, seq, discussionId: discussion.discussionId, localId: null, authorAccountId: null, accountActor: null,
  producerV1: sessionId ? { v: 1, kind: 'agent', sessionId } : null,
  content: { v: 1, parts: [{ t: 'text', text }] }, mentionedAccountIds: [], createdAt: seq,
  messageRef: { kind: 'discussion', discussion, messageId: id },
  ...(parent ? { replyTarget: { kind: 'message', messageId: parent } } : {}),
});
const question = message('question', 1, 'Compare the proposals');
const answer = message('answer', 2, 'An answer must not become an instruction', 'answerer', 'question');
const review = message('review', 3, 'A review result', 'reviewer', 'answer');

function harness(messages = [question, answer, review], responseHome = discussion.serverId,
  currentMessageSeq = (_readNumber: number) => Math.max(20, ...messages.map(message => message.seq)),
  featureEnabled = true, reviewRecords?: ActionExecutorDeps['reviewRecords'], homeDomainAction?: ActionExecutorDeps['homeDomainAction'],
  sessionReads?: Pick<ActionExecutorDeps, 'sessionStatusGet' | 'sessionTranscriptGet' | 'readSessionWorkflowCaptureSources'>) {
  const unused = (): never => { throw new Error('capture_must_not_write_or_run'); };
  const definitions = createWorkflowDefinitionActions({ artifactStore: { read: unused, list: unused,
    create: unused, update: unused, delete: unused }, encodeListCursor: unused, assertDefinitionWriteAllowed: unused });
  let featureReads = 0;
  let ingressReads = 0;
  const workflowAction = createWorkflowActionExecutor({ definitions,
    isWorkflowFeatureEnabled: () => { featureReads += 1; return featureEnabled; },
    resolveIngressContext: async () => { ingressReads += 1; return undefined; }, runs: { execute: unused } });
  // Discussion HTTP and Artifact persistence are the only substituted boundaries.
  const reads: DiscussionReadInputV1[] = [];
  const discussionAction: NonNullable<ActionExecutorDeps['discussionAction']> = async ({ input }) => {
    const read = DiscussionReadInputV1Schema.parse(input);
    reads.push(read);
    const messageSeq = Math.min(currentMessageSeq(reads.length), read.throughSeq ?? Infinity);
    const eligible = messages.filter(message => message.seq <= messageSeq
      && (read.beforeSeq === undefined || message.seq < read.beforeSeq));
    const selected = read.messageId === undefined
      ? eligible.sort((a, b) => b.seq - a.seq).slice(0, read.limit ?? DISCUSSION_DEFAULT_PAGE_SIZE_V1)
      : eligible.filter(message => message.id === read.messageId);
    return { v: 1, serverId: responseHome, discussionId: discussion.discussionId, messages: selected,
      hasMoreOlder: read.messageId === undefined && selected.length < eligible.length, messageSeq, incomplete: false };
  };
  const executor = createActionExecutor({ workflowAction, discussionAction, reviewRecords, homeDomainAction, ...sessionReads } as unknown as ActionExecutorDeps);
  return Object.assign((input: unknown, surface: 'ui' | 'mcp' | 'agent' = 'ui', runtimeAccountId = 'account') => executor.execute('workflow.definition.capture', input,
    { surface, serverId: 'home', runtimeAccountId, ...(surface === 'agent' ? { actionCaller: { kind: 'plugin', pluginId: 'example.patterns' } } : {}) }),
    { executor, workflowAction, reads, costs: () => ({ featureReads, ingressReads }) });
}

describe('capturing a Review test through the Action owner', () => {
  it('carries the Review read refusal to a borrowed requester without reading evidence', async () => {
    const records = createInMemoryReviewRecordPortV1();
    const reviewRecords = () => records;
    const { executor, workflowAction } = harness(undefined, undefined, undefined, true, reviewRecords, async ({ input }) => {
      if (ReviewGetRequestV1Schema.parse(input).reviewId === 'missing') return { ok: false,
        errorCode: 'review_not_found', error: 'review_not_found', details: { error: 'review_not_found', signInTeamId: 'team' } };
      return { review: { reviewId: 'private', projectSourceId: null, workflowId: null, subjectKind: 'comparison',
        sourceKind: 'direct', state: 'completed', currentRoundOrdinal: 1, startedAt: 1, finishedAt: 2, sourceSessionId: null,
        createdAt: 1, updatedAt: 2, counts: { total: 0, needsDecision: 0 } },
        human: { reviewId: 'private', roundOrdinal: 1, requests: [], verdicts: [], needsYou: null } };
    });
    const context: ActionExecutorContext = {
      surface: 'agent', serverId: 'home', runtimeAccountId: 'account',
      authority: 'account_automation', defaultSessionId: 'session', callerPermissionMode: 'safe-yolo',
      actionCaller: { kind: 'session', sessionId: 'session', starterDepth: 0, turnDepth: 0 },
      actionRequestAttributionV1: ActionRequestAttributionV1Schema.parse({ requestRef: 'turn',
        requester: { serverId: 'home', accountId: 'guest' }, persona: { serverId: 'home', sessionId: 'session' }, origin: null }),
    };
    const select = async (reviewId: string) => {
      const input = WorkflowCaptureActionRequestV1Schema.parse({ kind: 'review', reviewId, roundOrdinal: 1, reviewerId: 'tester',
        scenarios: [{ scenarioId: 'scenario', targetId: 'target', row: 'row', attempt: 1 }] });
      const result = await workflowAction({ actionId: 'workflow.definition.capture', input, context,
        captureDefinition: admitted => captureWorkflowDefinitionV1(input, admitted, { reviewRecords },
          (id, requester) => executor.execute('review.get', { reviewId: id }, requester)) });
      return WorkflowActionFailureV1Schema.parse(result);
    };
    expect(await select('private')).toMatchObject({ ok: false, errorCode: 'permission_denied' });
    expect(await select('missing')).toMatchObject({ ok: false, errorCode: 'review_not_found', details: { signInTeamId: 'team' } });
    expect(records.readTransportCounts().reads).toBe(0);
  });

  it('opens only the selected tester turn and offers exact values only to its authorized reader', async () => {
    const records = createInMemoryReviewRecordPortV1();
    const testers = ['tester', 'other-tester'];
    const { reviewRound } = await records.start({ reviewId: 'review', title: 'Review', subjectKind: 'repository',
      sourceKind: 'workflow', reviewerIds: testers, startedAt: 1 });
    const scenario = { scenarioId: 'pay', targetId: 'app', attempt: 2 };
    const source = (tester: string) => ({ sessionId: tester, invocationRecordId: `${tester}-retry`,
      startSeqInclusive: 6, endSeqInclusive: 9 });
    await records.settle({ ...reviewRound, outcome: 'completed', finishedAt: 2, runs: [], reviewerOutcomes: testers.map(key => ({
      key, outcome: 'completed' as const, materialization: { kind: 'complete' as const }, tryIt: ReviewTryItReportV1Schema.parse({
        v: 1, sourceTurn: source(key), targets: [{ targetId: 'app', kind: 'browser' }], recordings: [], notCovered: [],
        scenarios: [{ scenarioId: 'pay', title: 'Pay' }],
        steps: [{ ...scenario, stepId: 'type', occurrence: 1, title: 'Enter name', verdict: 'passed', moments: [],
          actions: [
            { requestId: 'reused', actionId: 'browser.automation.type', status: 'succeeded', withheldOperand: { protection: 'unobserved' } },
            { requestId: 'check', actionId: 'browser.automation.check', status: 'succeeded', withheldOperand: { protection: 'unobserved' } },
            { requestId: 'navigate', actionId: 'browser.automation.navigate', status: 'succeeded', withheldOperand: { protection: 'unobserved' } },
          ] }],
      }),
    })) });
    let sessionState = 'available';
    const statuses: string[] = [];
    const pages: string[] = [];
    const capture = harness(undefined, undefined, undefined, true, () => records, undefined, {
      sessionStatusGet: async ({ context, sessionId }) => {
        statuses.push(sessionId);
        return context?.runtimeAccountId !== 'account' || sessionState === 'deleted'
          ? { ok: false, code: 'session_not_found' }
          : { ok: true, session: projectSessionSummaryV1({
            row: { id: sessionId, createdAt: 1, updatedAt: 1, active: false, activeAt: 1,
              archivedAt: sessionState === 'archived' ? 100 : null },
            metadata: null, encryption: null,
          }) };
      },
      sessionTranscriptGet: async ({ context, sessionId, cursor, direction }) => {
        expect(context.runtimeAccountId).toBe('account');
        expect(direction).toBe('before');
        pages.push(`${sessionId}:${cursor}`);
        if (sessionState === 'unreadable' && cursor === '9') return { ok: false, errorCode: 'denied', errorMessage: 'denied' };
        const item = (seq: number, invocation: string, actionKind: string, automationRequestId: string, payload: unknown) =>
          ({ id: String(seq), seq, createdAt: seq, semanticRole: 'tool' as const, role: 'tool' as const, kind: 'tool_call',
            raw: { role: 'agent', content: { type: 'acp', data: { type: 'tool-call', callId: String(seq), name: 'agent-specific',
              input: { actionId: `browser.automation.${actionKind}`, input: { v: 1, browserSessionId: sessionId, automationRequestId,
                viewId: reviewTryItViewIdV1(reviewRound, sessionId, 'app', invocation),
                requestedBy: 'agent', requesterRef: { kind: 'session', id: sessionId }, navigationGeneration: 1,
                actionKind, timeoutMs: 2000, payload } } } } },
          });
        const text = sessionState === 'masked' ? '[redacted]' : sessionId === 'tester' ? 'AC/DC?' : 'Other tester';
        const { invocationRecordId } = source(sessionId);
        return { ok: true, sessionId, items: cursor === '10'
          ? [
            ...(sessionState === 'refused' ? [{ id: 'refused-result', seq: 9, createdAt: 9, semanticRole: 'tool' as const,
              role: 'tool' as const, kind: 'tool_result', raw: { role: 'agent', content: { type: 'acp', data: {
                type: 'tool-result', callId: '9', isError: false, output: { ok: false, errorCode: 'permission_denied', error: 'Denied' },
              } } } }] : []),
            ...(sessionState === 'conflicting' || sessionState === 'refused' || sessionState === 'malformed'
              ? [item(9, invocationRecordId, 'type', 'reused', { locator: '#name', text: sessionState === 'malformed' ? 123 : 'OTHER CALL' })]
              : [item(9, 'prior-attempt', 'type', 'reused', { locator: '#name', text: 'WRONG RETRY' })]),
            ...(sessionState === 'conflicting-check'
              ? [item(9, invocationRecordId, 'check', 'check', { locator: '#name', expect: { kind: 'text', match: 'equals', value: 'OTHER CHECK' } })] : []),
          ]
          : [item(8, invocationRecordId, 'navigate', 'navigate', { url: sessionState === 'masked' ? '[redacted]' : 'https://ledger.test/reset?a=b' }),
            item(7, invocationRecordId, 'check', 'check', { locator: '#name', expect: { kind: 'value', value: text } }),
            item(6, invocationRecordId, 'type', 'reused', { locator: '#name', text }),
            item(5, invocationRecordId, 'type', 'reused', { locator: '#name', text: 'OUTSIDE TURN' })],
        hasMore: true, nextCursor: cursor === '10' ? '9' : '5',
        diagnostics: { rawRowsScanned: 2, pagesFetched: 1, scanLimitReached: false, payloadTruncations: 0 } };
      },
    });
    const request = (reviewerId: string) => ({ kind: 'review', reviewId: 'review', roundOrdinal: 1, reviewerId, scenarios: [scenario] });
    for (const [tester, value] of [['tester', 'AC/DC?'], ['other-tester', 'Other tester']]) {
      const result = await capture(request(tester));
      expect(statuses.at(-1)).toBe(tester);
      expect(pages.at(-1)).toBe(tester + ':9');
      expect(result).toMatchObject({ ok: true, result: { drafts: [{
        unresolved: [], proposedOperands: [
          { stepId: 'type', occurrence: 1, requestId: 'reused', value, inputName: 'step_1_operand' },
          { stepId: 'type', occurrence: 1, requestId: 'check', value, inputName: 'step_2_operand',
            inputValue: expect.objectContaining({ kind: 'value', value }) },
          { stepId: 'type', occurrence: 1, requestId: 'navigate', value: 'https://ledger.test/reset?a=b', inputName: 'step_3_operand' },
        ],
        definition: { inputs: expect.arrayContaining([expect.objectContaining({ name: 'step_1_operand' })]) },
      }] } });
      if (result.ok) expect(JSON.stringify((result.result as { drafts: [{ definition: unknown }] }).drafts[0].definition)).not.toContain(value);
    }
    expect(pages).toEqual(['tester:10', 'tester:9', 'other-tester:10', 'other-tester:9']);
    const unavailable = { ok: true, result: { drafts: [{ proposedOperands: [],
      unresolved: expect.arrayContaining([{ stepId: 'type', occurrence: 1, name: 'Enter name', reason: 'session_operand_unavailable', actionIndex: 0 }]) }] } };
    expect(await capture(request('tester'), 'ui', 'guest')).toMatchObject(unavailable);
    for (const state of ['archived', 'deleted', 'unreadable', 'masked']) {
      sessionState = state;
      expect(await capture(request('tester'))).toMatchObject(unavailable);
    }
    expect(pages.slice(4)).toEqual(['tester:10', 'tester:9', 'tester:10', 'tester:9']);

    for (const state of ['refused', 'malformed']) {
      sessionState = state;
      expect.soft(await capture(request('tester')), state).toMatchObject({ ok: true, result: { drafts: [{
        unresolved: [], proposedOperands: [
          { requestId: 'reused', value: 'AC/DC?', inputName: 'step_1_operand' },
          { requestId: 'check', inputValue: { kind: 'value', value: 'AC/DC?' }, inputName: 'step_2_operand' },
          { requestId: 'navigate', inputName: 'step_3_operand' },
        ],
      }] } });
    }
    sessionState = 'conflicting';
    const conflict = await capture(request('tester'));
    expect.soft(conflict).toMatchObject({ ok: true, result: { drafts: [{
      unresolved: [{ stepId: 'type', occurrence: 1, name: 'Enter name', reason: 'session_operand_unavailable' }],
      proposedOperands: [
        { requestId: 'check', inputValue: { kind: 'value', value: 'AC/DC?' }, inputName: 'step_1_operand' },
        { requestId: 'navigate', inputName: 'step_2_operand' },
      ],
    }] } });
    expect.soft(JSON.stringify(conflict)).not.toContain('OTHER CALL');

    sessionState = 'conflicting-check';
    expect(await capture(request('tester'))).toMatchObject({ ok: true, result: { drafts: [{
      unresolved: [
        { stepId: 'type', occurrence: 1, name: 'Enter name', reason: 'session_operand_unavailable', actionIndex: 1 },
        { name: 'Pay', reason: 'needs_check' },
      ],
      proposedOperands: [{ requestId: 'reused' }, { requestId: 'navigate' }],
    }] } });
  });

  it('reads the authorized round once for either 2 or 20 exact scenarios', async () => {
    const scenarios = Array.from({ length: 20 }, (_, index) => ({ scenarioId: `scenario-${index}`, targetId: 'target', row: 'row', attempt: 2 }));
    const recordedAddress = { v: 1, automationRequestId: 'prior-request', browserSessionId: 'old-browser-session',
      viewId: 'old-view', navigationGeneration: 71, requestedBy: 'agent', requesterRef: { kind: 'session', id: 'old-tester' } };
    const tryIt = ReviewTryItReportV1Schema.parse({
      v: 1, targets: [{ targetId: 'target', kind: 'browser' }], recordings: [], notCovered: [],
      scenarios: scenarios.map(({ scenarioId }) => ({ scenarioId, title: `Test ${scenarioId}` })),
      steps: scenarios.flatMap(selection => [
        { ...selection, stepId: 'focus', occurrence: 1, title: 'Focus email field', verdict: 'passed', moments: [],
          actions: [{ requestId: 'prior-focus', actionId: 'browser.automation.focus', status: 'succeeded',
            input: { ...recordedAddress, automationRequestId: 'prior-focus', actionKind: 'focus', timeoutMs: 2000, payload: { locator: '#email' } } }] },
        { ...selection, stepId: 'check', occurrence: 1, title: 'Check confirmation', verdict: 'failed', verification: 'checked', moments: [],
          actions: [{ requestId: 'prior-check', actionId: 'browser.automation.check', status: 'succeeded',
            input: { ...recordedAddress, automationRequestId: 'prior-check', actionKind: 'check', payload: { locator: '#status',
              expect: { kind: 'text', match: 'equals', value: 'Confirmation' } } } }] },
        { ...selection, stepId: 'secret', occurrence: 1, title: 'Enter credentials', verdict: 'passed', moments: [],
          observed: 'DO_NOT_COPY_PRIVATE_REVIEW_PROSE',
          actions: [{ requestId: 'prior-request', actionId: 'browser.automation.secret.fill', status: 'succeeded' }] },
        { ...selection, stepId: 'coordinates', occurrence: 1, title: 'Tap by position', verdict: 'passed', moments: [],
          actions: [{ requestId: 'prior-tap', actionId: 'browser.automation.tap', status: 'succeeded',
            input: { ...recordedAddress, automationRequestId: 'prior-tap', actionKind: 'tap', timeoutMs: 2000, payload: { x: 10, y: 30 } } }] },
        { ...selection, attempt: 1, stepId: 'previous', occurrence: 1, title: 'Unselected attempt', verdict: 'passed', actions: [], moments: [] },
        { ...selection, row: 'different-row', stepId: 'previous', occurrence: 1, title: 'Unselected row', verdict: 'passed', actions: [], moments: [] },
      ]),
    });
    const records = createInMemoryReviewRecordPortV1();
    const otherAccountRecords = createInMemoryReviewRecordPortV1();
    const { reviewRound } = await records.start({ reviewId: 'review', title: 'Review', subjectKind: 'repository',
      sourceKind: 'workflow', reviewerIds: ['other-tester', 'tester'], startedAt: 1 });
    await records.settle({ ...reviewRound, outcome: 'completed', finishedAt: 2, runs: [], reviewerOutcomes: [
      { key: 'other-tester', outcome: 'completed', materialization: { kind: 'complete' } },
      { key: 'tester', outcome: 'completed', materialization: { kind: 'complete' }, tryIt },
    ] });
    const capture = harness(undefined, undefined, undefined, true,
      context => context.runtimeAccountId === 'account' ? records : otherAccountRecords);
    const selection = { kind: 'review', reviewId: 'review', roundOrdinal: reviewRound.roundOrdinal, reviewerId: 'tester' };
    for (const count of [2, 20]) {
      const before = records.readTransportCounts();
      const value = await capture({ ...selection, scenarios: scenarios.slice(0, count) });
      if (!value.ok) throw new Error(JSON.stringify(value));
      expect(value).toMatchObject({ ok: true, result: { kind: 'review', drafts: scenarios.slice(0, count).map(selection => ({
        scenario: selection, definition: { purpose: 'test', inputs: expect.arrayContaining([
          expect.objectContaining({ name: 'app_url' }),
          expect.objectContaining({ name: 'saved_secret', required: false, inputType: { hostType: 'savedSecretReference' } })]), blocks: [
          { kind: 'group', purpose: 'setup', body: [{ kind: 'action', actionId: 'browser.view.open' }] },
          { kind: 'action', actionId: 'browser.automation.focus', input: { payload: { kind: 'literal', value: { locator: '#email' } } } },
          { kind: 'action', actionId: 'browser.automation.check', input: { payload: { kind: 'literal', value: {
            locator: '#status', expect: { kind: 'text', match: 'equals', value: 'Confirmation' },
          } } } }] },
        unresolved: [{ stepId: 'secret', reason: 'needs_saved_secret', suggestedInput: 'saved_secret' },
          { stepId: 'coordinates', reason: 'needs_agent' }],
      })) } });
      for (const draft of value.result.drafts) {
        expect(draft.definition?.inputs.map(input => input.name)).toEqual(['app_url', 'saved_secret']);
        expect(draft.definition?.alwaysAtEnd).toBeUndefined();
        // A saved step looks for its element on the page that is open when it runs.
        expect(JSON.stringify(draft.definition?.blocks)).not.toContain('navigationGeneration');
      }
      expect(JSON.stringify(value)).not.toMatch(/old-view|old-tester|old-browser-session|DO_NOT_COPY_PRIVATE_REVIEW_PROSE|Unselected attempt|Unselected row/);
      expect(records.readTransportCounts()).toEqual({ ...before, reads: before.reads + 1 });
    }
    const before = records.readTransportCounts();
    expect(await capture({ ...selection, scenarios }, 'ui', 'other-account'))
      .toMatchObject({ ok: false, errorCode: 'content_unavailable' });
    expect(records.readTransportCounts()).toEqual(before);
    expect(otherAccountRecords.readTransportCounts().reads).toBe(1);
  });
});

describe('workflow.definition.capture through the public Action owner', () => {
  it('admits capture at the family feature gate before source reads without a validation probe', async () => {
    const disabled = harness([question, answer], discussion.serverId, () => 20, false);
    expect(await disabled({ discussion, messageIds: ['question', 'answer'] }))
      .toMatchObject({ ok: false, errorCode: 'content_unavailable' });
    expect(disabled.reads).toEqual([]);
    expect(disabled.costs()).toEqual({ featureReads: 1, ingressReads: 0 });
    const enabled = harness();
    expect(await enabled({ discussion, messageIds: ['question', 'answer'] }))
      .toMatchObject({ ok: true, result: { status: 'ready' } });
    expect(enabled.reads).toHaveLength(2);
    expect(enabled.costs()).toEqual({ featureReads: 1, ingressReads: 0 });
  });
  it.each(['file', 'folder'] as const)('holds selected %s content for review instead of silently capturing text only', async kind => {
    const attachment = kind === 'folder'
      ? { kind, id: '7578de54-3f59-4d6d-8293-ff6e4682fd11', name: 'project', entries: [], directories: [] } as const
      : { kind, id: '7578de54-3f59-4d6d-8293-ff6e4682fd10', name: 'notes.txt', file: {
        blobId: '7578de54-3f59-4d6d-8293-ff6e4682fd10', mime: 'text/plain', sizeBytes: 0, sha256: 'a'.repeat(64),
      } } as const;
    const attached = DiscussionOpenedMessageV1Schema.parse({ ...question, content: { v: 1, parts: [
      { t: 'text' as const, text: 'Inspect the evidence' }, { t: 'attachment' as const, attachment },
    ] } });
    expect(await harness([attached, answer])({ discussion, messageIds: ['question', 'answer'] }))
      .toMatchObject({ ok: true, result: { status: 'needs_review', definition: null,
        unresolved: [{ messageId: 'question', reason: 'unsupported_content' }] } });
    const excluded = { ...attached, id: 'excluded', seq: 3,
      messageRef: { ...attached.messageRef, messageId: 'excluded' } };
    const capture = harness([question, answer, excluded]);
    for (const selection of [{ messageIds: ['question', 'answer'] },
      { messageIds: ['question', 'answer', 'excluded'], choices: [{ messageId: 'excluded', role: 'exclude' }] }]) {
      expect(await capture({ discussion, ...selection })).toMatchObject({ ok: true, result: { status: 'ready', unresolved: [] } });
    }
  });
  it('keeps the unverified guest with the text supplied to captured Workflow inputs', async () => {
    const forwarded = DiscussionOpenedMessageV1Schema.parse({ ...question, authorAccountId: 'poster', content: {
      v: 1, parts: [{ t: 'text', text: 'Compare the proposals' }],
      forwardedGuest: { name: ' Lea\r\n& QA' },
    } });
    const result = await harness([forwarded, answer])({ discussion, messageIds: ['question', 'answer'],
      choices: [{ messageId: 'question', role: 'input', perRun: false }] }, 'agent');
    expect(result).toMatchObject({ ok: true, result: { status: 'ready' } });
    if (!result.ok) throw new Error(result.errorCode);
    const draft = WorkflowDefinitionCaptureResultV1Schema.parse(result.result);
    const promptInput = draft.inputs.question as string;
    const [text, guest] = promptInput.split('\n');
    expect(guest).toContain('Lea & QA');
    expect(guest).toContain('unverified');
    expect(text).toBe('Compare the proposals');
    expect(draft.definition?.inputs.find(input => input.name === 'question')?.default).toBe(promptInput);
  });

  it('reads only the selected committed messages and pins every later read to the first frontier', async () => {
    const unrelated = Array.from({ length: 1_000 }, (_, index) => message(`unrelated-${index}`, index + 4, 'UNRELATED_PRIVATE_SENTINEL'));
    const capture = harness([question, answer, review, ...unrelated]);
    expect(await capture({ discussion, messageIds: ['review', 'question', 'answer'] }))
      .toMatchObject({ ok: true, result: { status: 'ready', steps: [
        expect.objectContaining({ messageId: 'question' }), expect.objectContaining({ messageId: 'answer' }),
        expect.objectContaining({ messageId: 'review' }),
      ] } });
    expect(capture.reads).toEqual([
      { discussionId: discussion.discussionId, messageId: 'review' },
      { discussionId: discussion.discussionId, messageId: 'question', throughSeq: 1_003 },
      { discussionId: discussion.discussionId, messageId: 'answer', throughSeq: 1_003 },
    ]);
  });

  it('refuses a selected message committed after the captured frontier without falling back to history', async () => {
    const capture = harness([question, answer, review], discussion.serverId, readNumber => readNumber === 1 ? 2 : 3);
    expect(await capture({ discussion, messageIds: ['question', 'review'] }))
      .toMatchObject({ ok: false, errorCode: 'content_unavailable' });
    expect(capture.reads).toEqual([
      { discussionId: discussion.discussionId, messageId: 'question' },
      { discussionId: discussion.discussionId, messageId: 'review', throughSeq: 2 },
    ]);
  });

  it.each(['ui', 'mcp', 'agent'] as const)('captures exact dependencies without copying answer prose on %s', async surface => {
    const capture = harness([... [question, answer, review], message('private', 4, 'UNRELATED_PRIVATE_SENTINEL')]);
    const value = await capture({ discussion, messageIds: ['question', 'answer', 'review'], name: 'Compare and review' }, surface);
    expect(value).toMatchObject({ ok: true, result: { status: 'ready', name: 'Compare and review',
      steps: [expect.objectContaining({ messageId: 'question', role: 'input' }),
        expect.objectContaining({ messageId: 'answer', dependsOnMessageIds: ['question'] }),
        expect.objectContaining({ messageId: 'review', dependsOnMessageIds: ['answer'] })] } });
    if (!value.ok) throw new Error(value.errorCode);
    const draft = value.result as { definition: unknown };
    const produced = WorkflowDefinitionCaptureResultV1Schema.parse(value.result);
    expect(validateHostInputTypeValue({ hostType: 'agentParticipant' }, produced.inputs.participant_1)).toMatchObject({ status: 'valid' });
    expect(validateWorkflowDefinition(draft.definition)).toMatchObject({ valid: true });
    expect(JSON.stringify(draft.definition)).not.toContain('UNRELATED_PRIVATE_SENTINEL');
    expect(JSON.stringify(draft.definition)).not.toContain('An answer must not become an instruction');
    expect(JSON.stringify(draft.definition)).toContain('"blockId":"step_1"');
  });
  it('keeps an unlinked selection unresolved until an explicit role is supplied', async () => {
    const capture = harness([question, message('orphan', 3, 'Unlinked answer', 'answerer')]);
    expect(await capture({ discussion, messageIds: ['question', 'orphan'] })).toMatchObject({ ok: true,
      result: { status: 'needs_review', definition: null, unresolved: expect.arrayContaining([
        { messageId: 'orphan', reason: 'unlinked_message' }, { messageId: 'question', reason: 'unlinked_message' },
      ]) } });
  });
  it('requires a choice for a human selection outside the executable dependency closure', async () => {
    const capture = harness([question, answer, message('unlinked-human', 3, 'A separate human note')]);
    const input = { discussion, messageIds: ['question', 'answer', 'unlinked-human'] };
    expect(await capture(input)).toMatchObject({ ok: true, result: {
      status: 'needs_review', definition: null,
      unresolved: [{ messageId: 'unlinked-human', reason: 'unlinked_message' }],
    } });
    for (const role of ['input', 'exclude'] as const) {
      expect(await capture({ ...input, choices: [{ messageId: 'unlinked-human', role }] }))
        .toMatchObject({ ok: true, result: { status: 'ready', unresolved: [] } });
    }
  });
  it('lets review choose fixed defaults and repair an unlinked dependency explicitly', async () => {
    const capture = harness([question, message('orphan', 3, 'Unlinked answer', 'answerer'),
      message('excluded', 4, 'Unrelated answer', 'other-answerer', 'unselected-parent')]);
    const value = await capture({ discussion, messageIds: ['question', 'orphan', 'excluded'], choices: [
      { messageId: 'question', role: 'input', perRun: false },
      { messageId: 'orphan', role: 'step', dependsOnMessageIds: ['question'], instruction: 'Compare both proposals carefully.', perRun: false },
      { messageId: 'excluded', role: 'exclude' },
    ] });
    expect(value).toMatchObject({ ok: true, result: { status: 'ready', definition: { inputs: [
      { name: 'question', required: false, default: 'Compare the proposals' },
      expect.objectContaining({ name: 'participant_1', required: false, default: { kind: 'session', session: { serverId: 'home', sessionId: 'answerer' } } }),
    ] } } });
  });
  it('keeps an exact second answer separate from the interchangeable roster', async () => {
    const capture = harness([question, answer, message('cited', 3, 'Cited answer', 'cited-answerer', 'question'),
      message('other', 4, 'Other answer', 'other-answerer', 'question'), message('review', 5, 'Review result', 'reviewer', 'cited')]);
    const value = await capture({ discussion, messageIds: ['question', 'answer', 'cited', 'other', 'review'] });
    if (!value.ok) throw new Error(value.errorCode);
    const draft = WorkflowDefinitionCaptureResultV1Schema.parse(value.result);
    expect(draft.inputs).toMatchObject({ participant_2: { kind: 'session', session: { sessionId: 'cited-answerer' } },
      participants: [{ session: { sessionId: 'answerer' } }, { session: { sessionId: 'other-answerer' } }] });
    expect(draft.definition?.blocks).toMatchObject([
      { kind: 'parallel', branches: [
        { blocks: [{ kind: 'loop', repetition: { items: { kind: 'input', name: 'participants' } } }] },
        { blocks: [{ kind: 'step', id: 'step_2', execution: { participant: { kind: 'input', name: 'participant_2' } } }] },
      ] },
      { kind: 'step', input: [{ kind: 'result', producer: { blockId: 'exchange_1' }, path: [1, 'results', 'step_2'] }] },
    ]);
    expect(validateWorkflowDefinition(draft.definition)).toMatchObject({ valid: true });
  });
  it.each([true, false])('folds independent answerers into one typed participants input (per run: %s)', async perRun => {
    const capture = harness([question, answer, message('other', 3, 'Other answer', 'other-answerer', 'question')]);
    const value = await capture({ discussion, messageIds: ['question', 'answer', 'other'], choices: [
      { messageId: 'answer', role: 'step', perRun }, { messageId: 'other', role: 'step', perRun },
    ] });
    if (!value.ok) throw new Error(value.errorCode);
    const draft = WorkflowDefinitionCaptureResultV1Schema.parse(value.result);
    const participants = ['answerer', 'other-answerer'].map(sessionId => ({ kind: 'session', session: { serverId: 'home', sessionId } }));
    expect(draft.definition?.inputs).toEqual([
      { name: 'question', valueType: 'string', required: true },
      { name: 'participants', valueType: 'json', multiple: true, required: perRun,
        inputType: { hostType: 'agentParticipant' }, ...(!perRun ? { default: participants } : {}) },
    ]);
    expect(draft.inputs.participants).toEqual(participants);
    expect(draft.steps.filter(step => ['answer', 'other'].includes(step.messageId)).map(step => step.participantInputName))
      .toEqual(['participants', 'participants']);
    expect(draft.definition?.blocks[0]).toMatchObject({ kind: 'loop', repetition: {
      kind: 'items', items: { kind: 'input', name: 'participants' }, execution: 'parallel', failurePolicy: 'collect_outcomes',
    }, body: [{ id: 'step_1', execution: { participant: { kind: 'item', field: 'value' } } }] });
    expect(validateWorkflowDefinition(draft.definition)).toMatchObject({ valid: true });
  });
  it('carries an exact answer dependency through a human review request instead of scheduling both agents independently', async () => {
    const capture = harness([question, answer, message('review-request', 3, 'Review this answer for missing evidence', undefined, 'answer'),
      message('review', 4, 'Review result', 'reviewer', 'review-request')]);
    const value = await capture({ discussion, messageIds: ['question', 'answer', 'review-request', 'review'] });
    expect(value).toMatchObject({ ok: true, result: { definition: { blocks: [
      { kind: 'step', id: 'step_1' },
      { kind: 'step', id: 'step_2', input: expect.arrayContaining([
        expect.objectContaining({ kind: 'input', name: 'context_2' }),
        { kind: 'result', producer: { blockId: 'step_1', scope: { kind: 'current' } }, path: [] },
      ]) },
    ] } } });
  });
  it('refuses a mis-bound Home response and never falls back to local text', async () => {
    expect(await harness([question, answer], 'other-home')({ discussion, messageIds: ['question', 'answer'] }))
      .toMatchObject({ ok: false, errorCode: 'content_unavailable' });
  });
  it('refuses a selected unreadable source before returning any draft', async () => {
    expect(await harness([question, { ...answer, content: null }])({ discussion, messageIds: ['question', 'answer'] }))
      .toMatchObject({ ok: false, errorCode: 'content_unavailable' });
  });
});


describe('capturing a Session through the Action owner', () => {
  const session = { serverId: 'home', sessionId: 'source' };
  const agentTarget = { kind: 'agent' as const, identity: { pluginId: 'happier.agent.claude', localId: 'claude' } };
  const planAgentTarget = { kind: 'agent' as const, identity: { pluginId: 'happier.agent.codex', localId: 'codex' } };
  const sessionAction = harness(undefined, undefined, undefined, true, undefined, undefined, {
    // The host opens these facts from the exact authorized Session and its retained helper evidence.
    readSessionWorkflowCaptureSources: async () => ({ kind: 'session_sources', items: [
      { id: 'todo', kind: 'plan_item', title: 'Review', requestText: 'Review the response', actor: { kind: 'agent', agentTarget: planAgentTarget },
        outcome: 'pending', order: 0, dependsOnIds: [] },
      { id: 'run', kind: 'helper_run', title: 'Answer', requestText: 'Answer the question', actor: { kind: 'agent', agentTarget },
        outcome: 'succeeded', order: 1, dependsOnIds: [] },
      { id: 'config', kind: 'plan_item', title: 'Question', requestText: 'Original request to review', outcome: 'completed', order: 2, dependsOnIds: [] },
    ] }),
  });

  it('carries each recorded portable Agent and edited dependency into the shared draft graph', async () => {
    const result = await sessionAction({ kind: 'session', session, itemIds: ['todo', 'run', 'config'], name: 'Answer and review', choices: [
      { id: 'todo', role: 'step', instruction: 'Review the supplied response', dependsOnIds: ['run', 'config'] },
      { id: 'config', role: 'input' },
    ] });
    expect(result).toMatchObject({ ok: true, result: {
      status: 'ready', name: 'Answer and review', unresolved: [],
      provenance: { session, items: [{ id: 'todo', kind: 'plan_item' }, { id: 'run', kind: 'helper_run' }, { id: 'config', kind: 'plan_item' }] },
      inputs: { input_1: 'Original request to review' },
      definition: { inputs: [
        { name: 'input_1', required: true },
      ], blocks: [
        { kind: 'step', execution: { agentTarget }, document: { text: 'Answer the question' }, input: [] },
        { kind: 'step', execution: { agentTarget: planAgentTarget }, document: { text: 'Review the supplied response' },
          input: [{ kind: 'result', producer: { blockId: 'step_1' } }, { kind: 'input', name: 'input_1' }] },
      ] },
    } });
  });

  it('defaults Uses to the previous kept Session step and honors an explicit empty Uses choice', async () => {
    const item = (id: string, kind: 'plan_item' | 'request' | 'helper_run', order: number) => ({
      id, kind, title: id, requestText: id, actor: { kind: 'agent', agentTarget }, outcome: 'completed', order, dependsOnIds: [],
    });
    const capture = harness(undefined, undefined, undefined, true, undefined, undefined, {
      readSessionWorkflowCaptureSources: async () => ({ kind: 'session_sources', items: [
        item('second', 'request', 5), item('first', 'plan_item', 1), item('helper', 'helper_run', 4),
        item('excluded-first', 'plan_item', 0), item('excluded-middle', 'request', 2),
        item('input', 'plan_item', 3), item('cleared', 'plan_item', 6), item('after-clear', 'request', 7),
      ] }),
    });
    const result = await capture({ kind: 'session', session, name: 'Keep the Session order',
      itemIds: ['second', 'after-clear', 'cleared', 'input', 'excluded-middle', 'excluded-first', 'helper', 'first'],
      choices: [
        { id: 'excluded-first', role: 'exclude' }, { id: 'excluded-middle', role: 'exclude' },
        { id: 'input', role: 'input' }, { id: 'cleared', role: 'step', dependsOnIds: [] },
      ],
    });
    expect(result).toMatchObject({ ok: true, result: { status: 'ready', steps: [
      { id: 'excluded-first', role: 'exclude', dependsOnIds: [] },
      { id: 'first', role: 'step', dependsOnIds: [] },
      { id: 'excluded-middle', role: 'exclude', dependsOnIds: [] },
      { id: 'input', role: 'input', dependsOnIds: [] },
      { id: 'helper', role: 'step', dependsOnIds: [] },
      { id: 'second', role: 'step', dependsOnIds: ['first'] },
      { id: 'cleared', role: 'step', dependsOnIds: [] },
      { id: 'after-clear', role: 'step', dependsOnIds: ['cleared'] },
    ] } });
    await expect(capture({ kind: 'session', session, name: 'One request', itemIds: ['second'] }))
      .resolves.toMatchObject({ ok: true, result: { status: 'ready', steps: [{ id: 'second', dependsOnIds: [] }] } });
  });

  it('asks once per unknown or non-portable Agent in workflow step order', async () => {
    const capture = harness(undefined, undefined, undefined, true, undefined, undefined, {
      readSessionWorkflowCaptureSources: async () => ({ kind: 'session_sources', items: [
        { id: 'unknown', kind: 'request', title: 'Summarize', requestText: 'Summarize the result', outcome: 'submitted',
          order: 0, dependsOnIds: ['configured'] },
        { id: 'configured', kind: 'plan_item', title: 'Investigate', requestText: 'Investigate the cause', outcome: 'completed',
          actor: { kind: 'agent', agentTarget: { kind: 'agent', definitionId: 'private-agent',
            identity: { pluginId: 'happier.agent.custom-acp', localId: 'custom-acp' } } }, order: 1, dependsOnIds: [] },
      ] }),
    });
    const result = await capture({ kind: 'session', session, itemIds: ['unknown', 'configured'], name: 'Investigate and summarize',
      choices: [{ id: 'configured', role: 'step', dependsOnIds: [] }] });
    expect(result).toMatchObject({ ok: true, result: { status: 'needs_review', unresolved: [
      { id: 'unknown', reason: 'agent_required', inputName: 'participant_2' },
      { id: 'configured', reason: 'agent_required', inputName: 'participant_1' },
    ], definition: { inputs: [
      { name: 'participant_1', required: true, inputType: { hostType: 'agentParticipant' } },
      { name: 'participant_2', required: true, inputType: { hostType: 'agentParticipant' } },
    ], blocks: [
      { kind: 'step', execution: { participant: { kind: 'input', name: 'participant_1' } } },
      { kind: 'step', execution: { participant: { kind: 'input', name: 'participant_2' } } },
    ] } } });
  });

  it('leaves protected operands as named inputs and does not fabricate a missing request', async () => {
    const capture = harness(undefined, undefined, undefined, true, undefined, undefined, {
      readSessionWorkflowCaptureSources: async () => ({ kind: 'session_sources', items: [{
        id: 'run', kind: 'helper_run', title: 'Release checklist', requestText: '', outcome: 'succeeded',
        actor: { kind: 'agent', agentTarget }, order: 0, dependsOnIds: [],
        requiredInputs: [{ name: 'release_token', kind: 'saved_secret' }],
      }] }),
    });
    const request = { kind: 'session', session, itemIds: ['run'], name: 'Release checklist' };
    await expect(capture(request)).resolves.toMatchObject({ ok: true, result: {
      status: 'needs_review', definition: null, unresolved: expect.arrayContaining([{ id: 'run', reason: 'instruction_required' }]),
    } });
    await expect(capture({ ...request, choices: [{ id: 'run', role: 'step', instruction: 'Review the checklist' }] }))
      .resolves.toMatchObject({ ok: true, result: {
        status: 'needs_review', inputs: {},
        unresolved: [{ id: 'run', reason: 'saved_secret', inputName: 'release_token' }],
        definition: { inputs: [{ name: 'release_token', required: true, inputType: { hostType: 'savedSecretReference' } }] },
    } });
  });

  it('keeps excluded or cyclic dependencies open instead of inventing a replacement dependency', async () => {
    const request = { kind: 'session', session, itemIds: ['todo', 'run'], name: 'Review the answer' } as const;
    expect(await sessionAction({ ...request, choices: [
      { id: 'todo', role: 'step', dependsOnIds: ['run'] }, { id: 'run', role: 'exclude' },
    ] })).toMatchObject({ ok: true, result: { status: 'needs_review', definition: null,
      unresolved: expect.arrayContaining([{ id: 'todo', reason: 'missing_dependency', dependencyId: 'run' }]) } });
    expect(await sessionAction({ ...request, choices: [
      { id: 'todo', role: 'step', dependsOnIds: ['run'] }, { id: 'run', role: 'step', dependsOnIds: ['todo'] },
    ] })).toMatchObject({ ok: true, result: { status: 'needs_review', definition: null,
      unresolved: expect.arrayContaining([expect.objectContaining({ reason: 'dependency_cycle' })]) } });
  });
});
