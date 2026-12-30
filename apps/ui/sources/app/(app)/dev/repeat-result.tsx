import { useLocalSearchParams } from 'expo-router';
import * as React from 'react';

import { RepeatResultSpecimen } from '@/components/dev/repeatResult/RepeatResultSpecimen';

/** Dev-only: `?scene=ask|making|example|nothing|on|change|week|failed|month&kind=page|sheet|design|plain` opens the window in that state. */
export default function RepeatResultDevScreen() {
  const { scene, kind } = useLocalSearchParams<{ scene?: string; kind?: string }>();
  return <RepeatResultSpecimen scene={scene} kind={kind} />;
}
