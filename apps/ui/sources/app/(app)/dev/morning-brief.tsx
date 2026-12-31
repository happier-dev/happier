import { useLocalSearchParams } from 'expo-router';
import * as React from 'react';

import { MorningBriefSpecimen } from '@/components/dev/workflows/MorningBriefSpecimen';

/** Dev-only: `?scene=brief|whole|quiet|home|setup|send`. */
export default function MorningBriefDevScreen() {
  const { scene } = useLocalSearchParams<{ scene?: string }>();
  return <MorningBriefSpecimen scene={scene} />;
}
