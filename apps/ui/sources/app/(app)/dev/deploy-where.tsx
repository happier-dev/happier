import { useLocalSearchParams } from 'expo-router';
import * as React from 'react';

import { DeployWhereSpecimen } from '@/components/dev/deployments/DeployWhereSpecimen';
import { useDeviceType } from '@/utils/platform/responsive';

/** Dev-only: Deploy an app's Where cards over the four bundled deploy targets. `?lead=1` spans the first across its row. */
export default function DeployWhereDevScreen() {
  const params = useLocalSearchParams<{ lead?: string }>();
  return <DeployWhereSpecimen phone={useDeviceType() === 'phone'} lead={params.lead === '1'} />;
}
