import { addUsageMeasurements } from '@happier-dev/protocol/usage/usageAggregation';
import type { UsageAnalyticsQueryResponse } from '@happier-dev/protocol/usage/usageAnalyticsContracts';
import { projectUsageCostBucket, resolveUsageCostForSelection, type UsagePageCostSelection } from '@happier-dev/protocol/usage/usageCostFacts';

import { usageHasRecordedUnpricedCost } from './usageCostPresentation';

type UsageTimelineBucket = NonNullable<UsageAnalyticsQueryResponse['engineTimeline']>[number];

/** The amounts witnessed for each dimension in a dated accounting partition. Capture partitions are details. */
export function projectUsageTimelineCosts(
  bucket: UsageTimelineBucket,
  selection: UsagePageCostSelection | null,
  keyOf: (engineKey: string) => string,
  collectBucketFacts = false,
) {
  const amounts = new Map<string, number | null>();
  const incompleteKeys = new Set<string>();
  let unpriced = false;
  for (const leader of bucket.leaders) {
    const key = keyOf(leader.key);
    const cost = selection || collectBucketFacts ? leader.cost : undefined;
    const reading = cost && collectBucketFacts ? projectUsageCostBucket(cost, selection) : null;
    const amount = reading ? reading.amountUsd : cost && selection ? resolveUsageCostForSelection(cost, selection) : null;
    amounts.set(key, addUsageMeasurements(amounts.get(key) ?? null, amount));
    if (amount === null || reading?.partial === true) incompleteKeys.add(key);
    unpriced ||= usageHasRecordedUnpricedCost(leader.eventCount, reading?.unavailableReason);
  }
  return { amounts, incomplete: incompleteKeys.size > 0, incompleteKeys, unpriced };
}
