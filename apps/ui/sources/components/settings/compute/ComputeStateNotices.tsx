import * as React from 'react';

import { AttentionBanner } from '@/components/ui/lists/AttentionBanner';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ItemLoadStateRows } from '@/components/ui/lists/ItemLoadStateRows';
import { SurfaceFreshnessLine } from '@/components/ui/surfaces/SurfaceFreshnessLine';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { t } from '@/text';

import type { ComputeOwner } from './computeOwner';
import type { ComputeRead } from './computePresentation';

/** What a compute page shows until it has its owner's answer, and what it says above the last one it has. */
export function ComputeStateNotices<Read extends ComputeRead>(props: Readonly<{
  owner: ComputeOwner<Read>;
  children: (read: Read) => React.ReactNode;
}>) {
  const { testID, state: { read, readAt, failure, isLoading, refresh } } = props.owner;
  if (!read) {
    return (
      <ItemGroup>
        {failure ? (
          <SurfaceStateCard testID={`${testID}-failed`} kind="error" size="line" title={t('homeGovernance.compute.readFailed')} reason={failure}
            action={{ testID: `${testID}-retry`, label: t('homeGovernance.retry'), onPress: refresh, busy: isLoading }} />
        ) : (
          <ItemLoadStateRows testID={`${testID}-loading`} state={{ kind: 'loading' }} rows={3} accessibilityLabel={t('homeGovernance.loading')} />
        )}
      </ItemGroup>
    );
  }
  return (
    <>
      {failure ? (
        <ItemGroup surface="none">
          <SurfaceFreshnessLine testID={`${testID}-stale`} asOf={readAt} reason={failure} busy={isLoading}
            action={{ label: t('homeGovernance.retry'), onPress: refresh }} />
        </ItemGroup>
      ) : null}
      {read.isDeploymentLocked ? (
        <AttentionBanner testID={`${testID}-locked`} tone="neutral" placement="page-section"
          title={t('homeGovernance.compute.lockedTitle')} description={t('homeGovernance.compute.lockedBody')} />
      ) : null}
      {props.children(read)}
    </>
  );
}
