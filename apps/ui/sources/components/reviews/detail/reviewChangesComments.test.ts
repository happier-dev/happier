import { expect, it } from 'vitest';
import { buildReviewCommentFixture } from '@/dev/testkit/fixtures/reviewComments';
import { filterReviewChangesComments } from './reviewChangesComments';

it('narrows the opened round to the chosen reviewer while All includes personal gutter comments and repeated findings', () => {
  const claude = buildReviewCommentFixture({ id: 'claude', roundOrdinal: 2, engineId: 'claude' });
  const codex = buildReviewCommentFixture({ id: 'codex', roundOrdinal: 2, engineId: 'codex' });
  const previous = buildReviewCommentFixture({ id: 'previous', roundOrdinal: 1, engineId: 'claude' });
  const repeated = buildReviewCommentFixture({ id: 'repeated', roundOrdinal: 1, engineId: 'codex',
    appearances: [
      { roundOrdinal: 1, runId: 'run-1', reviewerId: 'reviewer-1' },
      { roundOrdinal: 2, runId: 'run-2', reviewerId: 'reviewer-1' },
      { roundOrdinal: 2, runId: 'run-3', reviewerId: 'reviewer-2' },
    ] });
  const personal = buildReviewCommentFixture({ id: 'personal', roundOrdinal: 2 });
  const comments = [claude, codex, previous, repeated, personal];
  const currentRound = { roundOrdinal: 2, reviewerEngineIds: { 'reviewer-1': 'claude', 'reviewer-2': 'claude' } };
  const earlierRound = { roundOrdinal: 1, reviewerEngineIds: { 'reviewer-1': 'codex' } };
  expect(filterReviewChangesComments(comments, { ...currentRound, reviewerId: null })).toEqual([claude, codex, repeated, personal]);
  expect(filterReviewChangesComments(comments, { ...currentRound, reviewerId: 'claude' })).toEqual([claude, repeated]);
  expect(filterReviewChangesComments(comments, { ...currentRound, reviewerId: 'codex' })).toEqual([codex]);
  expect(filterReviewChangesComments(comments, { ...earlierRound, reviewerId: 'claude' })).toEqual([previous]);
  expect(filterReviewChangesComments(comments, { ...earlierRound, reviewerId: 'codex' })).toEqual([repeated]);
});

it('keeps a finding an Agent reviewer saw again under that Agent', () => {
  const repeated = buildReviewCommentFixture({ id: 'repeated', roundOrdinal: 1, engineId: 'codex',
    appearances: [{ roundOrdinal: 2, runId: 'run-2', reviewerId: 'reviewer-1' }] });
  const round = { roundOrdinal: 2, reviewerAgentIds: { 'reviewer-1': 'happier.agent.codex/codex' } };
  expect(filterReviewChangesComments([repeated], { ...round, reviewerId: 'codex' })).toEqual([repeated]);
  expect(filterReviewChangesComments([repeated], { ...round, reviewerAgentIds: { 'reviewer-1': 'happier.agent.claude/claude' }, reviewerId: 'codex' })).toEqual([]);
});
