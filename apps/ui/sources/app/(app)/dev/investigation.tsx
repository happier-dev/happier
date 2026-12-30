import { useLocalSearchParams } from 'expo-router';
import * as React from 'react';

import { INVESTIGATION_SCENES, InvestigationSpecimen } from '@/components/dev/investigation/InvestigationSpecimen';

/** Dev-only: several things looked into together. `?scene=found|none|states|mixed`. */
export default function InvestigationDevScreen() {
  const params = useLocalSearchParams<{ scene?: string }>();
  return <InvestigationSpecimen scene={INVESTIGATION_SCENES.find((name) => name === params.scene) ?? 'found'} />;
}
