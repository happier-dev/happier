import { useLocalSearchParams } from 'expo-router';
import * as React from 'react';

import { AssignmentStartSpecimen } from '@/components/dev/assignmentStart/AssignmentStartSpecimen';

/** Dev-only: the window behind "Start by itself…" on example data. `?scene=first|options|noAddress|nothing|on|three|one|edited`. */
export default function AssignmentStartDevScreen() {
  const { scene } = useLocalSearchParams<{ scene?: string }>();
  return <AssignmentStartSpecimen scene={scene} />;
}
