import { expect, it } from 'vitest';
import { SessionMessageReplyOperationV1Schema, SessionMessageReplyOutcomeV1Schema, SessionMessageReplyResolvedOutcomeV1Schema,
  SessionMessageReplyAccountMutationV1Schema, SessionMessageReplyAdmissionV1Schema,
  SessionMessageReplyReadResultV1Reader, SessionMessageReplyWaitResultV1Reader } from './sessionMessageReplyV1.js';

it('projects newer attribution fields out of reply answers while preserving strict admission', () => {
  const attribution = { requestRef: 'input', origin: null, fromAnotherPerson: true,
    requester: { serverId: 'home', accountId: 'requester' },
    persona: { serverId: 'home', sessionId: 'session' } };
  const extended = { ...attribution, label: 'new field',
    requester: { ...attribution.requester, label: 'new field' },
    persona: { ...attribution.persona, label: 'new field' } };
  const progress = { v: 1, mode: 'wait', disposition: 'inline', acceptedTurnId: 'turn',
    outcome: { kind: 'answer', result: { sessionId: 'session', messageId: 'answer' } } };
  const replyWith = (actionRequestAttributionV1: unknown) =>
    ({ v: 1, status: 'available', progress: { ...progress, actionRequestAttributionV1 } });
  const heldWith = (actionRequestAttributionV1: unknown) =>
    ({ v: 1, settled: 'reply', reply: replyWith(actionRequestAttributionV1) });
  expect(SessionMessageReplyAdmissionV1Schema.parse({ mode: 'wait', actionRequestAttributionV1: attribution }))
    .toEqual({ mode: 'wait', actionRequestAttributionV1: attribution });
  expect(SessionMessageReplyAdmissionV1Schema.safeParse({ mode: 'wait', actionRequestAttributionV1: extended }).success).toBe(false);
  expect(SessionMessageReplyReadResultV1Reader.parse(replyWith(extended))).toEqual(replyWith(attribution));
  expect(SessionMessageReplyWaitResultV1Reader.parse(heldWith(extended))).toEqual(heldWith(attribution));
  expect(SessionMessageReplyWaitResultV1Reader.safeParse(heldWith({
    ...extended, requester: { ...extended.requester, accountId: null },
  })).success).toBe(false);
});

it.each([
  { code: 'action_disabled', retryable: false }, { code: 'discussions_unavailable', retryable: true },
  { code: 'discussion_answer_policy_denied', retryable: false },
])('lets only a transient code promise another publication, and any code be final ($code)', ({ code, retryable }) => {
  const mutation = { kind: 'discussion_publication', discussionId: 'discussion', messageId: 'question', acceptedTurnId: 'turn',
    publication: { kind: 'failed', failure: { code, phase: 'action_admission', retryable } } };
  expect(SessionMessageReplyAccountMutationV1Schema.safeParse(mutation).success).toBe(true);
  expect(SessionMessageReplyAccountMutationV1Schema.safeParse({ ...mutation, approvalArtifactId: 'approval' }).success).toBe(true);
  expect(SessionMessageReplyAccountMutationV1Schema.safeParse({ ...mutation, publication: { ...mutation.publication,
    failure: { ...mutation.publication.failure, retryable: !retryable } } }).success).toBe(retryable);
});

it('binds an ordinary confirmation refusal to its exact private approval', () => {
  const mutation = { kind: 'discussion_publication', discussionId: 'discussion', messageId: 'question',
    publication: { kind: 'failed', failure: { code: 'approval_rejected', phase: 'action_admission', retryable: false } } };
  expect(SessionMessageReplyAccountMutationV1Schema.safeParse(mutation).success).toBe(false);
  expect(SessionMessageReplyAccountMutationV1Schema.safeParse({ ...mutation, approvalArtifactId: 'approval' }).success).toBe(true);
  expect(SessionMessageReplyAccountMutationV1Schema.safeParse({ ...mutation, approvalArtifactId: 'approval',
    publication: { kind: 'approval_pending', artifactId: 'approval' } }).success).toBe(false);
});

it('admits a closed native committed-result binding on the existing fulfillment operation', () => {
  const operation = { kind: 'fulfill', turnId: 'turn', outcome: { kind: 'cancelled', result: { sessionId: 'session', messageId: 'committed' } },
    nativeResult: { runId: 'run', sidechainId: 'sidechain', localId: 'native-row' } };
  expect(SessionMessageReplyOperationV1Schema.parse(operation)).toEqual(operation);
  expect(SessionMessageReplyOperationV1Schema.safeParse({ ...operation,
    nativeResult: { ...operation.nativeResult, partialText: 'private' } }).success).toBe(false);
  expect(SessionMessageReplyOperationV1Schema.safeParse({ ...operation, outcome: { kind: 'cancelled' } }).success).toBe(false);
});

it('keeps stopped partial content out of custody and exposes it only in a resolved result', () => {
  const result = { sessionId: 'participant', messageId: 'partial-row' };
  expect(SessionMessageReplyOutcomeV1Schema.parse({ kind: 'cancelled', result })).toEqual({ kind: 'cancelled', result });
  expect(SessionMessageReplyOutcomeV1Schema.safeParse({ kind: 'cancelled', partialText: 'private' }).success).toBe(false);
  const resolved = { kind: 'cancelled', partialText: 'partial'.repeat(20_000),
    messageRef: { kind: 'session', session: { serverId: 'home', sessionId: 'participant' }, messageId: 'partial-row' } };
  expect(SessionMessageReplyResolvedOutcomeV1Schema.parse(resolved)).toEqual(resolved);
  expect(SessionMessageReplyResolvedOutcomeV1Schema.safeParse({ ...resolved, arbitrary: true }).success).toBe(false);
  expect(SessionMessageReplyOutcomeV1Schema.parse({ kind: 'cancelled' })).toEqual({ kind: 'cancelled' });
});
