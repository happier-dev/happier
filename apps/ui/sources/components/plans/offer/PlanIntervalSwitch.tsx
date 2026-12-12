import * as React from 'react';

import { SegmentedTabBar } from '@/components/ui/navigation/SegmentedTabBar';
import { t } from '@/text';

import type { PlanInterval } from '../planSurfaceCopy';

/** Monthly or yearly prices, beside the plans' title. Drawn only where the Home offers a plan by the year. */
export function PlanIntervalSwitch(props: Readonly<{ value: PlanInterval; onChange: (interval: PlanInterval) => void }>) {
  return (
    <SegmentedTabBar<PlanInterval>
      role="radiogroup"
      segmentSizing="content"
      accessibilityLabel={t('planInterval.title')}
      testIDPrefix="plan-interval"
      activeTabId={props.value}
      tabs={[
        { id: 'month', label: t('planInterval.monthly') },
        { id: 'year', label: t('planInterval.yearly') },
      ]}
      onSelectTab={props.onChange}
    />
  );
}
