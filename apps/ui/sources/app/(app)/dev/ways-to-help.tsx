import { useLocalSearchParams } from 'expo-router';
import * as React from 'react';

import { WaysToHelpSpecimen } from '@/components/dev/ways/WaysToHelpSpecimen';

/** Dev-only: `?scene=ask|session|one|looking|found|unread|nothing|quiet|failed|cards` opens the window in that state, or its cards. */
export default function WaysToHelpDevScreen() {
  const { scene } = useLocalSearchParams<{ scene?: string }>();
  return <WaysToHelpSpecimen scene={scene} />;
}
