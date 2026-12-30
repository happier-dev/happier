import { expect, it } from 'vitest';
import type { ReviewCommentV1 } from '@happier-dev/protocol/reviews/comments/v1';
import { buildReviewCommentFixture } from '@/dev/testkit/fixtures/reviewComments';

import { projectReviewRoundThreads } from './reviewRoundThreads';

const round = (ordinal: number) => ({ ordinal, state: 'completed' as const, reviewerIds: ['codex'] });
const seenIn = (id: string, ...rounds: number[]): ReviewCommentV1 => buildReviewCommentFixture({ id, reviewId: 'r', accountId: 'alice', roundOrdinal: rounds[0]!, findingIdentity: id.charAt(0).repeat(64),
  appearances: rounds.map(roundOrdinal => ({ roundOrdinal, reviewerId: 'codex', runId: `run-${roundOrdinal}` })) } as never);

it('follows each finding from the round that found it to the one that no longer did', () => {
  const comments = [seenIn('a', 1), seenIn('b', 2, 3), seenIn('c', 1), seenIn('d', 3), seenIn('e', 1, 2, 3)];
  const row = (rowId: string, decision: 'accept' | 'reject' | 'undecided' = 'accept', fixed = false) => ({ rowId, finding: { title: rowId }, decision, fixed });
  const threads = projectReviewRoundThreads({ reviewId: 'r', rounds: [round(1), round(2), round(3)],
    rows: [row('a'), row('b'), row('c', 'reject'), row('d', 'undecided'), row('e', 'reject')], commentById: new Map(comments.map(comment => [comment.id, comment])) });
  expect(threads.map(({ rowId, from, state }) => [rowId, from, state.kind === 'gone' ? `gone ${state.round}` : state.kind])).toEqual([
    ['a', 1, 'gone 2'], ['c', 1, 'gone 2'], ['e', 1, 'left'], ['b', 2, 'open'], ['d', 3, 'new']]);
});

it('says which findings the next fix takes while it is made', () => {
  const comments = [seenIn('a', 1), seenIn('b', 1, 2), seenIn('c', 2), seenIn('d', 1, 2)];
  const row = (rowId: string, decision: 'accept' | 'reject' | 'undecided') => ({ rowId, finding: { title: rowId }, decision });
  const threads = projectReviewRoundThreads({ reviewId: 'r', rounds: [round(1), round(2)], fixing: true,
    rows: [row('a', 'accept'), row('b', 'accept'), row('c', 'undecided'), row('d', 'reject')], commentById: new Map(comments.map(comment => [comment.id, comment])) });
  // Only an accepted finding is fixed; one nobody decided on stays what it is.
  expect(Object.fromEntries(threads.map(({ rowId, state }) => [rowId, state.kind]))).toEqual({ a: 'gone', b: 'fixing', c: 'new', d: 'left' });
});

it('keeps a marked fix distinct from a reviewer no longer reporting it', () => {
  const comment = seenIn('f', 1, 2, 3);
  const threads = projectReviewRoundThreads({
    reviewId: 'r',
    rounds: [round(1), round(2), round(3)],
    rows: [{ rowId: comment.id, finding: { title: 'Marked fixed' }, decision: 'accept', fixed: true }],
    commentById: new Map([[comment.id, comment]]),
  });
  expect(threads[0]?.state).toEqual({ kind: 'fixed' });
});
