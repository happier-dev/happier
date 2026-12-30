import * as React from 'react';

import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { t } from '@/text';

/** What the Home's compute pages say to everybody but its owners. */
export function HomeComputeDenied() {
  return (
    <ItemGroup>
      <SurfaceStateCard testID="home-compute-forbidden" kind="denied" size="line"
        title={t('homeGovernance.forbiddenTitle')} reason={t('homeGovernance.compute.ownersOnly')} />
    </ItemGroup>
  );
}
