import * as React from 'react';
import type { HomeComputeReadV1 } from '@happier-dev/protocol/home/governance';

import type { HomeAdministrationContext } from '@/components/settings/home/governance/homeAdministrationContext';
import { homeGovernanceFailureNotice } from '@/components/settings/home/governance/homeGovernanceLabels';
import { AttentionBanner } from '@/components/ui/lists/AttentionBanner';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ItemLoadStateRows } from '@/components/ui/lists/ItemLoadStateRows';
import { SurfaceFreshnessLine } from '@/components/ui/surfaces/SurfaceFreshnessLine';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { t } from '@/text';

import type { HomeCompute } from './useHomeCompute';

/** What a compute page shows until it has the Home's answer, and what it says above the last one it has. */
export function HomeComputeStateNotices(props: Readonly<{
  context: HomeAdministrationContext;
  compute: HomeCompute;
  children: (read: HomeComputeReadV1) => React.ReactNode;
}>) {
  const { snapshot, refresh } = props.compute;
  if (!props.context.projection.capabilities.manageHomeSettings) {
    return (
      <ItemGroup>
        <SurfaceStateCard testID="home-compute-forbidden" kind="denied" size="line"
          title={t('homeGovernance.forbiddenTitle')} reason={t('homeGovernance.compute.ownersOnly')} />
      </ItemGroup>
    );
  }
  const read = snapshot?.data ?? null;
  const failure = snapshot?.failure ?? null;
  const failed = failure ? homeGovernanceFailureNotice(failure, { effect: 'read' }).body : null;
  if (!read) {
    return (
      <ItemGroup>
        {failed ? (
          <SurfaceStateCard testID="home-compute-failed" kind="error" size="line" title={t('homeGovernance.compute.readFailed')} reason={failed}
            action={{ testID: 'home-compute-retry', label: t('homeGovernance.retry'), onPress: refresh, busy: snapshot?.loading === true }} />
        ) : (
          <ItemLoadStateRows testID="home-compute-loading" state={{ kind: 'loading' }} rows={3} accessibilityLabel={t('homeGovernance.loading')} />
        )}
      </ItemGroup>
    );
  }
  return (
    <>
      {failed ? (
        <ItemGroup surface="none">
          <SurfaceFreshnessLine testID="home-compute-stale" asOf={snapshot?.readAt ?? null} reason={failed} busy={snapshot?.loading === true}
            action={{ label: t('homeGovernance.retry'), onPress: refresh }} />
        </ItemGroup>
      ) : null}
      {read.isDeploymentLocked ? (
        <AttentionBanner testID="home-compute-locked" tone="neutral" placement="page-section"
          title={t('homeGovernance.compute.lockedTitle')} description={t('homeGovernance.compute.lockedBody')} />
      ) : null}
      {props.children(read)}
    </>
  );
}
