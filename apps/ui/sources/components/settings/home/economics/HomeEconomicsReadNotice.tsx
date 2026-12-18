import type * as React from 'react';
import type { HomeEconomicsOverviewV1 } from '@happier-dev/protocol/home/economics';

import { AttentionBanner } from '@/components/ui/lists/AttentionBanner';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import type { HomeEconomicsReadResult } from '@/sync/api/home/apiHomeEconomics';
import { t } from '@/text';

import type { HomeEconomicsMonth } from './homeEconomicsStatement';

export function HomeEconomicsPeriodNotice({ status }: Readonly<{ status: HomeEconomicsOverviewV1['periodStatus'] }>) {
  if (!status || (!status.open && !status.pendingRevenue)) return null;
  const openMonth = status.open ? t('homeGovernance.economics.openPeriod') : undefined;
  return status.pendingRevenue ? (
    <AttentionBanner testID="home-economics-period-provisional" tone="neutral"
      title={t('homeGovernance.economics.pendingRevenue')} description={openMonth} />
  ) : openMonth ? (
    <AttentionBanner testID="home-economics-period-open" tone="neutral" title={openMonth} />
  ) : null;
}

/** Render the current read status, including a failure beside previously loaded content. */
export function HomeEconomicsReadNotice(
  props: Readonly<{
    read: HomeEconomicsReadResult<unknown> | null;
    loading: boolean;
    refreshFailed: boolean;
    retry: () => void;
    month: HomeEconomicsMonth;
    testID: string;
  }>,
): React.ReactElement | null {
  const { read } = props;
  if (read?.kind === 'ready' && !props.refreshFailed) return null;
  if (read === null) {
    return (
      <SurfaceStateCard
        testID={`${props.testID}-loading`}
        kind="loading"
        size="line"
        title={t('homeGovernance.economics.analysisLoading', {
          month: props.month.label,
        })}
      />
    );
  }
  if (read.kind === 'forbidden') {
    return (
      <SurfaceStateCard
        testID={`${props.testID}-forbidden`}
        kind="denied"
        size="line"
        title={t('homeGovernance.forbiddenTitle')}
        reason={t('homeGovernance.economics.ownersOnly')}
      />
    );
  }
  if (read.kind === 'unavailable') {
    return (
      <SurfaceStateCard testID={`${props.testID}-unavailable`} kind="unavailable" size="line"
        title={t('homeGovernance.economics.unavailableTitle')}
        reason={t('homeGovernance.economics.unavailableBody')} />
    );
  }
  return (
    <SurfaceStateCard
      testID={`${props.testID}-failed`}
      kind="error"
      size="line"
      title={t('homeGovernance.economics.loadFailed', {
        month: props.month.label,
      })}
      action={{
        testID: `${props.testID}-retry`,
        label: t('homeGovernance.retry'),
        onPress: props.retry,
        busy: props.loading,
      }}
    />
  );
}
