import { expect, it } from 'vitest';
import { matchesReviewCommentListFilters } from './queries.js';

it('selects human round attachments without treating them as an engine run', () => {
  const human = { id: 'human', reviewId: 'review', roundOrdinal: 2, sessionId: 'session',
    workspace: { machineId: 'machine', path: '/repo' }, state: 'open' as const, flags: {},
    author: { kind: 'user' as const, userId: 'person' }, anchor: { kind: 'file' as const, filePath: 'a.ts' },
    updatedAt: 1, serverRevision: 1 };
  const filters = { reviewId: 'review', roundOrdinal: 2, states: [], includeHistory: true, limit: 50 };
  expect(matchesReviewCommentListFilters(human, filters)).toBe(true);
  expect(matchesReviewCommentListFilters(human, { ...filters, sessionId: 'session' })).toBe(true);
  for (const mismatch of [{ roundOrdinal: 1 }, { reviewId: 'another' }, { runId: 'engine-run' },
    { engineId: 'engine' }, { sessionId: 'another-session' }]) {
    expect(matchesReviewCommentListFilters(human, { ...filters, ...mismatch })).toBe(false);
  }
});
