import { describe, expect, it } from 'vitest';
import { formatReviewCommentPublicationMarkerV1 } from '@happier-dev/plugin-sdk/reviews';
import { createRawCollectionMarkerMatcher } from './reviewPublication.js';

const corrId = (index: number) => `A${String(index).padStart(42, '0')}`;

describe('W16-C GitLab review publication marker indexing cost contract', () => {
  it('indexes raw collection markers once in O(M) instead of O(E * M) scans per batch reconciliation', () => {
    const M = 1_000;
    const E = 50;
    let bodyReads = 0;

    const rows = Array.from({ length: M }, (_, i) => {
      const marker = i < E ? `\n\n${formatReviewCommentPublicationMarkerV1('entry', corrId(i))}` : '';
      const rawBody = `Discussion note ${i}${marker}`;
      return {
        id: String(1000 + i),
        get body() {
          bodyReads += 1;
          return rawBody;
        },
      };
    });

    const match = createRawCollectionMarkerMatcher(rows);
    for (let i = 0; i < E; i += 1) {
      const marker = formatReviewCommentPublicationMarkerV1('entry', corrId(i));
      expect(match(marker)).toEqual({ kind: 'unique', externalRef: String(1000 + i) });
    }
    expect(match(formatReviewCommentPublicationMarkerV1('entry', 'Z'.repeat(43)))).toEqual({ kind: 'absent' });

    // Before: E * M = 50,000 row body reads + 50,000 mapped objects!
    // After: 1 pass over M rows (<= 2 * M reads total).
    expect(bodyReads).toBeLessThanOrEqual(M * 2);
  });
});
