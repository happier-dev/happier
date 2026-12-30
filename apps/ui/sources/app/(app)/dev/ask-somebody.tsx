import { useLocalSearchParams } from 'expo-router';
import * as React from 'react';

import { AskSomebodySpecimen } from '@/components/dev/askSomebody/AskSomebodySpecimen';

/** Dev-only: Ask somebody. `?scene=one|four|sam|samOne|live` opens its window; the page shows what a question says meanwhile. */
export default function AskSomebodyDevScreen() {
  const { scene } = useLocalSearchParams<{ scene?: string }>();
  return <AskSomebodySpecimen scene={scene} />;
}
