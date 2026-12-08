import * as React from 'react';
import type { AccountPlanQuotaV1 } from '@happier-dev/protocol/plans/accountPlanV1';

import { Item } from '@/components/ui/lists/Item';
import { t } from '@/text';

import { formatQuotaLastDay } from './planQuotaRows';

export type PlanReset = NonNullable<AccountPlanQuotaV1['resets']>[number];

/**
 * The resets someone holds, as one row: how many are left, what each does, and when unused ones lapse. The one
 * shape for this fact: the person's Plan page draws it among their prepaid balances, a Home owner's view of that
 * person draws it under their plan. The section passes the leading mark its other rows carry, so titles align.
 */
export function PlanResetsRow(
  props: Readonly<{
    /** The resets held, as the quota read lists them: by when they lapse, soonest first. */
    resets: readonly PlanReset[];
    icon?: React.ReactNode;
    testID: string;
  }>,
) {
  const soonest = props.resets[0];
  if (!soonest) return null;
  return (
    <Item
      testID={props.testID}
      {...(props.icon ? { icon: props.icon } : {})}
      title={t('planSurface.reset.resetsTitle')}
      subtitle={t('planSurface.reset.resetsLine', {
        count: String(props.resets.length),
        date: formatQuotaLastDay(soonest.claimExpiresAt),
      })}
      showChevron={false}
    />
  );
}
