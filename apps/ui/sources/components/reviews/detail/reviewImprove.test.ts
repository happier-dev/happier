import { expect, it } from 'vitest';

import { t } from '@/text';

import { projectReviewImproveGlance } from './reviewImprove';

it('says that nothing is open once every finding left at the limit is decided, and only when that is known', () => {
  const at = (open: number | null) => {
    const { sentence, tone } = projectReviewImproveGlance('limit', { worker: 'Claude', roundOrdinal: 3, openCounts: open === null ? null : { open, foundAgain: 0, stillFixed: 0 }, unfinishedNames: [] });
    return [sentence, tone];
  };
  expect(at(2)).toEqual([t('reviewImprove.openAfterRounds', { count: 2, rounds: 3 }), 'attention']);
  expect(at(0)).toEqual([t('reviewImprove.nothingOpen'), 'quiet']);
  expect(at(null)).toEqual([t('reviewImprove.limit'), 'attention']);
});
