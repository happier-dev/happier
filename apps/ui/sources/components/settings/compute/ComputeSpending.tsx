import * as React from 'react';

import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { t } from '@/text';
import { joinList } from '@/utils/text/joinList';

import { ComputeLimitRow } from './ComputeLimitRow';
import { computeRefusal, type ComputeOwner, type ComputeWriteResult } from './computeOwner';
import { computeProviderName, type ComputeRead } from './computePresentation';

type Save = (usd: number | null) => Promise<ComputeWriteResult>;

/**
 * What a Home or a Team may spend a day and a month on all of its providers together. `onMonthly` is absent on a Home
 * from before the monthly limit.
 */
export function ComputeSpending(props: Readonly<{
  owner: ComputeOwner;
  read: ComputeRead;
  limits: NonNullable<ComputeRead['payerSpendLimits']>;
  onDaily: Save;
  onMonthly?: Save;
}>) {
  const { owner, read, limits, onDaily, onMonthly } = props;
  const disabled = !owner.canChange;
  const uncounted = read.providers.filter(({ entry }) => entry.standardHourUsd === undefined).map(({ entry }) => computeProviderName(read, entry.id));
  return (
    <ItemGroup
      title={t('homeGovernance.compute.spending')}
      description={[t('homeGovernance.compute.spendingBody'),
        ...(uncounted.length > 0 ? [t('homeGovernance.compute.notCounted', { providers: joinList(uncounted) })] : [])].join('\n')}
    >
      <ComputeLimitRow testID={`${owner.testID}-daily-spend`} kind="usd" disabled={disabled}
        title={t('homeGovernance.compute.dailySpendLimit')} hint={t('homeGovernance.compute.dailySpendResets')}
        value={limits.dailySpendUsd} onCommit={async (usd) => computeRefusal(await onDaily(usd))} />
      {onMonthly ? (
        <ComputeLimitRow testID={`${owner.testID}-monthly-spend`} kind="usd" disabled={disabled}
          title={t('homeGovernance.compute.monthlySpendLimit')} hint={t('homeGovernance.compute.monthlySpendResets')}
          value={limits.monthlySpendUsd} onCommit={async (usd) => computeRefusal(await onMonthly(usd))} />
      ) : null}
    </ItemGroup>
  );
}
