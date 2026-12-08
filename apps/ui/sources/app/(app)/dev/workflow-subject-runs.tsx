import { useLocalSearchParams } from 'expo-router';
import * as React from 'react';

import {
  WorkflowSubjectRunsSpecimen,
  type WorkflowSubjectRunsSpecimenScene,
} from '@/components/dev/workflows/WorkflowSubjectRunsSpecimen';

const SCENES: readonly WorkflowSubjectRunsSpecimenScene[] = [
  'active',
  'none',
  'offline',
  'wait',
  'answered',
];

/** Dev-only: a pull request's Workflow runs and the wait card they open. `?scene=active|none|offline|wait|answered`. */
export default function WorkflowSubjectRunsDevScreen() {
  const params = useLocalSearchParams<{ scene?: string }>();
  const scene =
    SCENES.find((candidate) => candidate === params.scene) ?? 'active';
  return <WorkflowSubjectRunsSpecimen key={scene} scene={scene} />;
}
