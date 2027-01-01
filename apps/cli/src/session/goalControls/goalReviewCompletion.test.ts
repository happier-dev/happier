import { describe, expect, it } from 'vitest';
import { SessionWorkStateV1Schema } from '@happier-dev/protocol/sessions/work/state/sessionWorkStateV1';

import { admitGoalMutationWithReviews, type ReadGoalReviewRound } from './goalReviewCompletion';

const round = { reviewId: 'payments-review', roundOrdinal: 1 };
const review = { id: 'review', name: 'Payments review', kind: 'qualitative', words: 'The Review is clear.', mustStay: true, proof: 'independent', source: { kind: 'review', round } };
const invocation = { runId: 'run', invocationRecordId: 'check', invocationAttempt: '0' };
const goalWith = (conditions: readonly object[], conditionAnswers: readonly object[] = []) => SessionWorkStateV1Schema.parse({ v: 1, backendId: 'happier', updatedAt: 1,
  items: [{ id: 'goal:happier', kind: 'goal', origin: 'happier', status: 'active', title: 'Ship checkout', updatedAt: 1, revision: 'r1', conditions, conditionAnswers }] });
const finish = async (state: ReturnType<typeof goalWith>, options: Partial<Parameters<typeof admitGoalMutationWithReviews>[2]> = {}) =>
  (await admitGoalMutationWithReviews(state, { status: 'complete' }, { expectedRevision: 'r1', presentPerson: false, ...options })).refusal;
const CODE = /[a-z]+_[a-z]+/u;

describe('what a Goal says when it stays open', () => {
  const head = 'c'.repeat(40), comparisonId = 'a'.repeat(64);
  const capture = { target: { kind: 'machine', machineId: 'machine' }, input: { cwd: '/repo', comparisonId,
    source: { kind: 'pullRequest', locator: { providerId: 'github', repository: 'acme/repo', number: 7 } } } } as const;
  type ReviewFacts = NonNullable<Extract<Awaited<ReturnType<ReadGoalReviewRound>>, { admitted: true }>['facts']>;
  const read = (facts: Partial<ReviewFacts>): ReadGoalReviewRound => async address => ({ address, admitted: true,
    record: { reviewId: round.reviewId, rounds: [{ ordinal: 1, state: 'completed', reviewedHead: head, comparisonId, comparisonCapture: capture }] },
    facts: { roundOrdinal: 1, requiredRepliesSettled: true, changesRequested: false, hasOpenFinding: false, ...facts },
    subject: { source: { kind: 'pullRequest', locator: { ...capture.input.source.locator, headOid: head } } },
  });
  const unread = (reason: string): ReadGoalReviewRound => async address => ({ address, admitted: false, reason });

  it.each([
    ['no reviewer has answered yet', read({ requiredRepliesSettled: false }), 'its Review gives no clear answer yet'],
    ['a reviewer wants changes', read({ changesRequested: true }), 'its Review asks for changes'],
    ['a finding is open', read({ hasOpenFinding: true }), 'its Review still has an open finding'],
    ['the Review isn\'t there', unread('review_not_found'), 'its Review can\'t be found, or the person who asked can\'t open it'],
    ['the person may not read it', unread('permission_denied'), 'its Review can\'t be read for the person who asked'],
    ['nobody is named', unread('not_authenticated'), 'it isn\'t clear for whom its Review should be read'],
    ['the reader failed some other way', unread('some_new_code'), 'its Review couldn\'t be read just now'],
  ] as const)('says it in words when %s', async (_case, readRound, because) => {
    expect(await finish(goalWith([review]), { readRound })).toEqual({ ok: false, errorCode: 'goal_conditions_open', error: `The Goal stays open. "Payments review": ${because}.` });
  });

  it('names every open condition and why, and how to finish a Goal nobody read', async () => {
    const speed = { id: 'speed', name: 'Speed', kind: 'measure', measure: 'latency', subject: 'search', unit: 'ms', comparator: 'lte', target: '200', precision: 0, mustStay: false, proof: 'self' };
    const looked = { id: 'looked', name: 'Looks right', kind: 'qualitative', words: 'It looks right.', mustStay: false, proof: 'person' };
    const tests = { ...looked, id: 'tests', name: 'Tests', words: 'They pass.', proof: 'self' };
    const answer = { revision: 'r1', invocation };
    const open = goalWith([speed, looked, tests, review], [
      { ...answer, conditionId: 'speed', verdict: 'not_known', evidenceReason: 'missing_report', condition: { kind: 'measure', name: 'Speed', unit: 'ms', comparator: 'lte', target: '200' } },
      { ...answer, conditionId: 'tests', verdict: 'met', condition: { kind: 'qualitative', name: 'Tests', words: 'They pass.' } },
    ]);
    expect((await finish(open))?.error).toBe('The Goal stays open. "Speed": its script didn\'t report a number; "Looks right": a person has to confirm it; "Payments review": its Review has to be clear.');
    for (const expectedRevision of [undefined, 'r0']) expect((await finish(open, { expectedRevision }))?.error).not.toMatch(CODE);
  });
});
