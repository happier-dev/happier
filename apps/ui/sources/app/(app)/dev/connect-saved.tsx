import { useLocalSearchParams } from 'expo-router';
import * as React from 'react';

import { ConnectSavedSpecimen } from '@/components/dev/connectedServices/ConnectSavedSpecimen';

/** Dev-only: the Connect sheet's saved accounts through the real sheet. `?frame=connected|signedOut|teams|empty`. */
export default function ConnectSavedDevScreen() {
  const params = useLocalSearchParams<{ frame?: string }>();
  return <ConnectSavedSpecimen frame={typeof params.frame === 'string' ? params.frame : undefined} />;
}
