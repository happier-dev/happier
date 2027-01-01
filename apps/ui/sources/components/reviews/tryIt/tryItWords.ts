import type { ReviewTryItVerdictV1 } from '@happier-dev/protocol/reviews/reviewTryItV1';

import { t } from '@/text';

import { countTryItGroups, type TryItExpectation } from './tryItReport';

export const TRY_IT_GROUP_KEYS = {
  failed: 'reviewWalkthrough.detail.tryIt.groupFailed',
  could_not_do: 'reviewWalkthrough.detail.tryIt.groupBlocked',
  not_run: 'reviewWalkthrough.detail.tryIt.groupNotRun',
  passed: 'reviewWalkthrough.detail.tryIt.groupPassed',
} as const satisfies Record<ReviewTryItVerdictV1, string>;

/** A round that keeps earlier results says of each group which round it is from. */
export function tryItGroupTitle(verdict: ReviewTryItVerdictV1, count: number, carriedRound: number | null, keepsEarlier: boolean): string {
  const group = t(TRY_IT_GROUP_KEYS[verdict], { count });
  return carriedRound !== null ? t('reviewWalkthrough.detail.tryIt.groupInRound', { group, round: carriedRound })
    : keepsEarlier ? t('reviewWalkthrough.detail.tryIt.groupThisRound', { group }) : group;
}

/** The App check as one fact of its Review, in the words of the report's own groups; null when nothing was tried. */
export function tryItFact(expectations: readonly TryItExpectation[]): string | null {
  const counts = countTryItGroups(expectations);
  const keepsEarlier = counts.some(item => item.carriedRound !== null);
  return counts.length === 0 ? null : t('reviewWalkthrough.detail.appCheckFact',
    { results: counts.map(item => tryItGroupTitle(item.verdict, item.count, item.carriedRound, keepsEarlier)) });
}
