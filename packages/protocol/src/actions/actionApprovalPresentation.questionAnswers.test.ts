import { expect, it } from 'vitest';
import { describeApprovalActionFields } from './actionApprovalPresentation.js';
import { prepareApprovalRequest } from './executor/approvalPreparation.js';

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

it('shows an answer to a question that no longer waits as it was sent', async () => {
  expect(await present('gone', { values: ['ask:0:choice:1'] })).toContainEqual(expect.objectContaining({ kind: 'structuredAnswers',
    answers: [{ question: 'ask:0', values: ['ask:0:choice:1'] }] }));
});
