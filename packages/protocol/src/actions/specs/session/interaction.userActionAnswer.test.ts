import { expect, it } from 'vitest';

import { getActionSpec } from '../../actionSpecs.js';

it('rejects caller-supplied actor metadata while accepting an authored scalar answer', () => {
  const schema = getActionSpec('session.user_action.answer').inputSchema;
  const answer = {
    sessionId: 'session-a',
    requestId: 'question-a',
    answers: [{ question: 'Continue?', answer: 'Yes' }],
  };
  expect(schema.safeParse(answer).success).toBe(true);
  expect(schema.safeParse({ ...answer, answeredBy: { kind: 'session', sessionId: 'session-b' } }).success).toBe(false);
});

it('accepts the turn stamped by Activity question answers', () => {
  const input = { sessionId: 'session-a', requestId: 'question-a', turnId: 'turn-a', answers: [{ question: 'Continue?', values: ['Yes'] }] };
  expect(getActionSpec('session.user_action.answer').inputSchema.safeParse(input).success).toBe(true);
});

it('accepts the displayed occurrence for an answer or dismissal', () => {
  const schema = getActionSpec('session.user_action.answer').inputSchema;
  const occurrence = { sessionId: 'session-a', requestId: 'question-a', turnId: 'turn-a', requestCreatedAt: 200 };
  const answer = { ...occurrence, answers: [{ question: 'Continue?', values: ['Yes'] }] };
  const dismissal = { ...occurrence, decision: 'reject' };
  expect(schema.parse(answer)).toEqual(answer);
  expect(schema.parse(dismissal)).toEqual(dismissal);
  expect(schema.safeParse({ ...occurrence, disposition: 'pass_up' }).success).toBe(false);
  expect(schema.safeParse({ ...answer, requestCreatedAt: '200' }).success).toBe(false);
});

it('keeps tool grants on permission response and accepts the legacy question compatibility field', () => {
  const target = { sessionId: 'session-a', requestId: 'request-a' };
  const answer = getActionSpec('session.user_action.answer').inputSchema;
  const legacyAnswer = { ...target, answers: [{ question: 'Continue?', values: ['Yes'] }], updatedPermissions: [] };
  expect(answer.parse(legacyAnswer)).toEqual(legacyAnswer);
  expect(answer.safeParse({ ...target, decision: 'approve', allowedTools: ['Read'] }).success).toBe(false);

  const permission = { ...target, decision: 'allow', allowedTools: ['Read'] };
  expect(getActionSpec('session.permission.respond').inputSchema.parse(permission)).toEqual(permission);
});
