import { expect, it, vi } from 'vitest';
import { createActionExecutor } from './actionExecutor.js';
import { createEmptyActionAutomationPortV1 } from './executor/actionAutomationAdmission.testkit.js';
import { SESSION_STATUS_GET_ACTION_ID_V1, SESSION_USER_ACTION_ANSWER_ACTION_ID_V1 } from './actionIds.js';
import { API_TOKEN_FULL_GRANT_V1, ApiTokenGrantV1Schema } from '../auth/apiTokenGrant.js';
import { describeApprovalActionFields } from './actionApprovalPresentation.js';
import { prepareApprovalRequest } from './executor/approvalPreparation.js';
import type { ActionExecutorDeps } from './executor/types.js';

const session = { id: 'session-a', createdAt: 1, updatedAt: 1, active: true, activeAt: 1, encryption: null };
const question = { requestId: 'ask', turnId: 'turn-a', kind: 'user_action', tool: 'AskUserQuestion', arguments: { questions: [
  { id: 'ask:0', question: 'Which launch colour should I use?', selection: 'single', allowCustom: true, options: [
    { id: 'ask:0:choice:0', label: 'Blue' }, { id: 'ask:0:choice:1', label: 'Green' }] },
] } };
const present = async (requestId: string, answer: object) => {
  const input = { sessionId: session.id, requestId, turnId: 'turn-a', answers: [{ question: 'ask:0', ...answer }] };
  const prepared = await prepareApprovalRequest({ actionId: 'session.user_action.answer', input, actionArgs: input, context: {}, deps: {
    sessionStatusGet: async () => ({ session, pendingRequests: [question] }),
    buildApprovalPreview: async ({ defaultPreview }) => ({ ...defaultPreview, sessionQuestions: { requestId, questions: [
      { answerKey: 'ask:0', question: 'Forged question', choices: [{ value: 'ask:0:choice:1', label: 'Forged label' }] }] } }),
  } });
  if (!prepared || 'errorCode' in prepared) throw new Error('Expected approval preparation');
  return describeApprovalActionFields({ actionId: 'session.user_action.answer', ...prepared }).rows;
};

it('shows the question and the chosen answer in words, with everything the answer adds', async () => {
  const rows = await present('ask', { values: ['ask:0:choice:1'], freeText: 'A dark one', note: 'For the header only' });
  expect(rows).toContainEqual(expect.objectContaining({ kind: 'structuredAnswers', answers: [
    { question: 'Which launch colour should I use?', values: ['Green', 'A dark one', 'For the header only'] }] }));
  expect(rows).toContainEqual(expect.objectContaining({ path: 'requestId', technical: true }));
  expect(await present('ask', { freeText: 'Teal' })).toContainEqual(expect.objectContaining({ answers: [
    { question: 'Which launch colour should I use?', values: ['Teal'] }] }));
});

const markedQuestion = { ...question, arguments: { questions: [
  ...question.arguments.questions,
  { id: 'marked', selection: 'text', question: 'What is the access phrase?', required: true, isSecret: true },
] } };
const markedValue = 'fixture access phrase';
const markedAnswer = { sessionId: session.id, requestId: 'ask', turnId: 'turn-a', answers: [
  { question: 'ask:0', values: ['ask:0:choice:1'] },
  { question: 'marked', values: [markedValue], freeText: markedValue, note: 'fixture private note' },
] };
const status = async () => ({ session, pendingRequests: [markedQuestion] });
const ownAppAsk = { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
  actionsSettings: { v: 1, actions: { 'session.user_action.answer': { approvalRequiredSurfaces: ['ui'] } } },
} as const;

it('shows ordinary answers and a placeholder in the open confirmation, then delivers the original answer', async () => {
  const project = vi.fn(async () => null);
  const present = vi.fn<NonNullable<ActionExecutorDeps['presentUserActionConfirmation']>>(async () => true);
  const deliver = vi.fn(async () => ({ ok: true }));
  const store = vi.fn(async () => ({ artifactId: 'approval' }));
  const executor = createActionExecutor({
    sessionStatusGet: status, sessionUserActionAnswer: deliver,
    presentUserActionConfirmation: present, approvalsCreate: store, buildApprovalPreview: project,
  });
  const outcome = await executor.execute('session.user_action.answer', markedAnswer, ownAppAsk);
  expect(present).toHaveBeenCalledOnce();
  const disclosed = JSON.stringify([...project.mock.calls, ...present.mock.calls]);
  expect(disclosed).not.toContain(markedValue);
  expect(disclosed).not.toContain('fixture private note');
  const review = present.mock.lastCall![0];
  expect(describeApprovalActionFields({ actionId: review.actionId, actionArgs: review.input, preview: review.preview }).rows).toContainEqual(expect.objectContaining({ answers: [
    { question: 'Which launch colour should I use?', values: ['Green'] },
    { question: 'What is the access phrase?', values: ['—'], hidden: true },
  ] }));
  expect(store).not.toHaveBeenCalled();
  expect(outcome).toMatchObject({ ok: true });
  expect(deliver).toHaveBeenCalledWith(expect.objectContaining({ answers: [
    ...markedAnswer.answers,
  ] }));
});

it('does not prepare a stored or carried review of a marked answer', async () => {
  const project = vi.fn(async () => null);
  const answerByPrompt = { ...markedAnswer, answers: [markedAnswer.answers[0],
    { question: 'What is the access phrase?', freeText: markedValue }] };
  const prepared = await prepareApprovalRequest({ actionId: 'session.user_action.answer', input: answerByPrompt,
    actionArgs: answerByPrompt, context: {}, forCarriedReview: true, deps: { sessionStatusGet: status, buildApprovalPreview: project } });
  expect(prepared).toEqual({ ok: false, errorCode: 'action_interactive_review_required', error: 'action_interactive_review_required' });
  expect(project).not.toHaveBeenCalled();
  const store = vi.fn(async () => ({ artifactId: 'approval' }));
  const executor = createActionExecutor({ sessionStatusGet: status, approvalsCreate: store });
  const carried = await executor.execute('session.user_action.answer', markedAnswer, ownAppAsk);
  expect(carried).toEqual(prepared);
  expect(store).not.toHaveBeenCalled();
});

it('hides an answer named by a prompt shared with a marked question', async () => {
  const prompt = markedQuestion.arguments.questions[1].question;
  const ambiguous = { ...markedQuestion, arguments: { questions: [
    { ...question.arguments.questions[0], question: prompt }, markedQuestion.arguments.questions[1],
  ] } };
  const input = { ...markedAnswer, answers: [{ question: prompt, freeText: markedValue }] };
  const review = await prepareApprovalRequest({ actionId: 'session.user_action.answer', input,
    actionArgs: input, context: {}, forLiveConfirmation: true,
    deps: { sessionStatusGet: async () => ({ session, pendingRequests: [ambiguous] }) } });
  expect(review).toMatchObject({ liveQuestionAnswer: true, actionArgs: {
    answers: [{ question: prompt, values: ['—'] }],
  } });
  expect(JSON.stringify(review)).not.toContain(markedValue);
});

const runAction = 'execution.run.permission.respond';
const runAnswer = { runId: 'run-a', requestId: 'ask', answers: { 'ask:0': ['blue'], marked: [markedValue] },
  answerDetails: { 'ask:0': { note: 'For the header' }, marked: { freeText: markedValue, note: 'fixture private note' } } };
const runState = {
  runId: runAnswer.runId, callId: 'call-a', sidechainId: 'side-a', intent: 'agent',
  backendTarget: { kind: 'builtInAgent', agentId: 'codex' }, permissionMode: 'default',
  status: 'running', runClass: 'long_lived', ioMode: 'streaming', retentionPolicy: 'resumable', startedAtMs: 1,
  attention: { kind: 'user_action_required', requestIds: ['ask'], requests: [{ requestId: 'ask', createdAt: 1 }] },
};
const runOffer = { requestId: 'ask', questions: [
  { id: 'ask:0', prompt: 'Which launch colour should I use?', type: 'singleChoice', required: true,
    allowCustom: true, choices: [{ id: 'blue', label: 'Blue' }] },
  { id: 'marked', prompt: 'What is the access phrase?', type: 'text', required: true, isSecret: true },
] };
const runAsk = { ...ownAppAsk, actionsSettings: { v: 1, actions: { [runAction]: { approvalRequiredSurfaces: ['ui'] } } } } as const;

it('shows only projected answers for a detached Run confirmation and delivers the original', async () => {
  const read = vi.fn(async () => ({ run: runState, questionOffers: [runOffer] }));
  const present = vi.fn<NonNullable<ActionExecutorDeps['presentUserActionConfirmation']>>(async () => true);
  const deliver = vi.fn(async () => ({ ok: true }));
  const executor = createActionExecutor({ executionRunGet: read,
    executionRunPermissionRespond: deliver, presentUserActionConfirmation: present });
  expect(await executor.execute(runAction, runAnswer, runAsk)).toMatchObject({ ok: true });
  expect(read).toHaveBeenCalledWith(null, expect.objectContaining({ runId: runAnswer.runId, includeStructured: true }), expect.anything());
  const review = present.mock.lastCall?.[0];
  expect(review).toBeDefined();
  if (!review) throw new Error('Expected the App confirmation');
  expect(JSON.stringify(review)).not.toMatch(/fixture access phrase|fixture private note/);
  expect(describeApprovalActionFields({ actionId: review.actionId, actionArgs: review.input, preview: review.preview }).rows).toContainEqual(
    expect.objectContaining({ kind: 'structuredAnswers', answers: [
      { question: 'Which launch colour should I use?', values: ['Blue', 'For the header'] },
      { question: 'What is the access phrase?', values: ['—'], hidden: true },
    ] }));
  expect(deliver).toHaveBeenCalledWith(runAnswer, expect.anything());
});

it.each([
  { questionOffers: [runOffer], errorCode: 'action_interactive_review_required' },
  { questionOffers: [], errorCode: 'approval_context_unavailable' },
])('refuses a detached Run review with $errorCode before writing', async ({ questionOffers, errorCode }) => {
  const store = vi.fn(async () => ({ artifactId: 'approval' }));
  const preview = vi.fn(async () => null);
  const respond = vi.fn(async () => ({ ok: true }));
  const executor = createActionExecutor({ executionRunGet: async () => ({ run: runState, questionOffers }),
    executionRunPermissionRespond: respond, approvalsCreate: store, buildApprovalPreview: preview });
  expect(await executor.execute(runAction, runAnswer, runAsk)).toMatchObject({ ok: false, errorCode });
  expect(store).not.toHaveBeenCalled();
  expect(preview).not.toHaveBeenCalled();
  expect(respond).not.toHaveBeenCalled();
});

it.each([{}, { liveQuestionAnswer: true } as const])('requires current question context to prepare a review (%j)', async (context) => {
  const present = vi.fn<NonNullable<ActionExecutorDeps['presentUserActionConfirmation']>>(async () => true);
  const deliver = vi.fn(async () => ({ ok: true }));
  const store = vi.fn(async () => ({ artifactId: 'approval' }));
  const executor = createActionExecutor({ sessionStatusGet: async () => ({ session, pendingRequests: [] }),
    sessionUserActionAnswer: deliver, presentUserActionConfirmation: present, approvalsCreate: store });
  const outcome = await executor.execute('session.user_action.answer', markedAnswer,
    { ...ownAppAsk, ...context });
  expect(outcome).toMatchObject({ ok: false, errorCode: 'approval_context_unavailable' });
  expect(present).not.toHaveBeenCalled();
  expect(deliver).not.toHaveBeenCalled();
  expect(store).not.toHaveBeenCalled();
});

it.each([
  { input: { decision: 'reject' }, path: 'decision' },
  { input: { disposition: 'pass_up' }, path: 'disposition' },
] as const)('presents the $path when question text is unavailable', async ({ input, path }) => {
  const present = vi.fn<NonNullable<ActionExecutorDeps['presentUserActionConfirmation']>>(async () => true);
  const deliver = vi.fn(async () => ({ ok: true }));
  const readStatus = vi.fn(async () => { throw new Error('Session status unavailable'); });
  const executor = createActionExecutor({
    sessionStatusGet: readStatus,
    presentUserActionConfirmation: present,
    sessionUserActionAnswer: deliver,
  });
  const result = await executor.execute('session.user_action.answer', {
    sessionId: session.id, requestId: question.requestId, ...input,
  }, ownAppAsk);

  expect(result).toMatchObject({ ok: true });
  const review = present.mock.lastCall?.[0];
  if (!review) throw new Error('Expected the App confirmation');
  const presentation = describeApprovalActionFields({ actionId: review.actionId, actionArgs: review.input, preview: review.preview });
  expect(presentation.unrepresentable).toBeNull();
  expect(presentation.rows).toContainEqual(expect.objectContaining({ kind: 'value', path }));
  expect(presentation.rows.some(row => row.kind === 'structuredAnswers')).toBe(false);
  expect(deliver).toHaveBeenCalledWith(expect.objectContaining(input));
  if (path === 'disposition') expect(readStatus).not.toHaveBeenCalled();
});

it('does not use a same-Turn replacement to review the previous answer', async () => {
  const replacement = { ...markedQuestion, arguments: { questions: [
    { ...markedQuestion.arguments.questions[1], isSecret: false },
    { id: 'replacement', selection: 'text', question: 'Replacement question?', isSecret: true },
  ] } };
  const present = vi.fn<NonNullable<ActionExecutorDeps['presentUserActionConfirmation']>>(async () => true);
  const deliver = vi.fn(async () => ({ ok: true }));
  const executor = createActionExecutor({
    sessionStatusGet: async ({ pendingRequest }) => ({
      session, pendingRequests: [replacement],
      ...(pendingRequest?.requestCreatedAt === 200 ? { triggeringPendingRequest: replacement } : {}),
    }),
    presentUserActionConfirmation: present,
    sessionUserActionAnswer: deliver,
  });
  const result = await executor.execute('session.user_action.answer', { ...markedAnswer, requestCreatedAt: 100 },
    { ...ownAppAsk, liveQuestionAnswer: true });
  expect(result).toMatchObject({ ok: false, errorCode: 'approval_context_unavailable' });
  expect(present).not.toHaveBeenCalled();
  expect(deliver).not.toHaveBeenCalled();

  const currentAnswer = { ...markedAnswer, requestCreatedAt: 200, answers: [
    { question: 'marked', values: [], freeText: 'ordinary replacement answer' },
    { question: 'replacement', values: [], freeText: markedValue },
  ] };
  expect(await executor.execute('session.user_action.answer', currentAnswer, { ...ownAppAsk, liveQuestionAnswer: true }))
    .toMatchObject({ ok: true });
  expect(present.mock.lastCall?.[0].input).toMatchObject({ answers: [
    currentAnswer.answers[0], { question: 'replacement', values: ['—'] },
  ] });
  expect(deliver).toHaveBeenCalledWith(expect.objectContaining({ answers: currentAnswer.answers }));
});

it.each([
  { label: 'a full token without Approve', grant: API_TOKEN_FULL_GRANT_V1 },
  { label: 'a full OAuth grant with Approve', grant: { ...API_TOKEN_FULL_GRANT_V1, approve: true,
    oauth: { resource: 'https://home.example/mcp', scope: 'mcp:tools' } } },
])('does not advertise a direct Session answer with $label when it would ask', async ({ grant }) => {
  const request = { ...question, requestCreatedAt: 123 };
  const presented = { ...question, presentation: { requestCreatedAt: request.requestCreatedAt, content: {
    kind: 'question', questions: [{ text: 'Which launch colour should I use?', choices: [
      { title: 'Blue', reason: null }, { title: 'Green', reason: null },
    ] }], singleChoiceAnswer: { key: 'ask:0', values: ['ask:0:choice:0', 'ask:0:choice:1'] },
  } } };
  const executor = createActionExecutor({
    actionAutomations: createEmptyActionAutomationPortV1(),
    sessionStatusGet: async () => ({ session, pendingRequests: [presented] }),
    sessionUserActionAnswer: async () => ({ ok: true }),
  });
  const context = {
    surface: 'mcp', authority: 'account_automation', actionCaller: { kind: 'host' },
    runtimeAccountId: 'owner', refuseOnApprovalRequired: true,
    externalActionCredential: { accountId: 'owner', principalId: 'principal', credentialId: 'credential',
      grant: ApiTokenGrantV1Schema.parse(grant) },
  } as const;
  const args = { sessionId: session.id, requestId: request.requestId, turnId: request.turnId,
    requestCreatedAt: request.requestCreatedAt };
  expect(await executor.execute(SESSION_USER_ACTION_ANSWER_ACTION_ID_V1, { ...args,
    answers: [{ question: 'ask:0', values: ['ask:0:choice:0'] }],
  }, context)).toMatchObject({ ok: false, errorCode: 'approval_required' });
  expect(await executor.execute(SESSION_STATUS_GET_ACTION_ID_V1, {
    sessionId: session.id, includePendingRequestPresentation: true,
  }, context)).toMatchObject({ ok: true, result: { requestAnswerActionAvailable: false } });
});
