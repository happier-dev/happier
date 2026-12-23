import { useLocalSearchParams } from 'expo-router';
import * as React from 'react';

import { SessionResourcesSpecimen } from '@/components/dev/sessionResources/SessionResourcesSpecimen';
import { useDeviceType } from '@/utils/platform/responsive';

/** Dev-only: Session Resources over wire-shaped fixtures. `?scene=tab-partial&pane=380`. */
export default function SessionResourcesSpecimenScreen() {
  const params = useLocalSearchParams<{ scene?: string; pane?: string }>();
  const pane = Number(params.pane);
  return <SessionResourcesSpecimen scene={params.scene ?? 'tab-partial'} paneWidth={Number.isFinite(pane) && pane > 0 ? pane : 380}
    phone={useDeviceType() === 'phone'} />;
}
