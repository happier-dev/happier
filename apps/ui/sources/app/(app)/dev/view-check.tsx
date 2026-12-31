import { useLocalSearchParams } from 'expo-router';
import * as React from 'react';

import { ViewCheckSpecimen } from '@/components/dev/viewCheck/ViewCheckSpecimen';

/** Dev-only: Tell me when…. `?scene=orders|revenue|counted|few|first|loading|table|failed|event-…` opens the window in that state. */
export default function ViewCheckDevScreen() {
  const { scene, name } = useLocalSearchParams<{ scene?: string; name?: string }>();
  return <ViewCheckSpecimen scene={scene ?? 'orders'} name={name ?? 'Orders per day'} />;
}
