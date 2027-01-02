import { useLocalSearchParams } from 'expo-router';
import * as React from 'react';

import { SecretStatesSpecimen } from '@/components/dev/secrets/SecretStatesSpecimen';

/** Dev-only: Secret trouble rows, a profile's required secret, and a deploy key for a Team, through the real owners. `?frame=rows|requirement|team-use`. */
export default function SecretStatesDevScreen() {
  const params = useLocalSearchParams<{ frame?: string }>();
  return (
    <SecretStatesSpecimen
      frame={typeof params.frame === 'string' ? params.frame : undefined}
    />
  );
}
