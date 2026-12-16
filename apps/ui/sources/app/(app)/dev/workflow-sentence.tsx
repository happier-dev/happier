import { useLocalSearchParams } from 'expo-router';
import * as React from 'react';

import {
  isWorkflowSentenceSpecimenStarts,
  WorkflowSentenceSpecimen,
  type WorkflowSentenceSpecimenScene,
} from '@/components/dev/workflowSentence/WorkflowSentenceSpecimen';

const SCENES: readonly WorkflowSentenceSpecimenScene[] = ['step1', 'step2', 'step3', 'options', 'empty', 'conditional', 'conditionalBranch'];

/** Dev-only: the workflow editor's Sentence view (workflows lab round 1116c). `?scene=step1|step2|step3|options|empty&starts=hand|both|unread&workflow=&step=`. */
export default function WorkflowSentenceDevScreen() {
  const params = useLocalSearchParams<{ scene?: string; starts?: string; workflow?: string; step?: string }>();
  const scene = SCENES.find((candidate) => candidate === params.scene) ?? 'step1';
  const chosen = (value: string | undefined) => value === 'settings' ? null : value;
  const approvals = { workflow: chosen(params.workflow), step: chosen(params.step),
    ...(isWorkflowSentenceSpecimenStarts(params.starts) ? { starts: params.starts } : {}) };
  return <WorkflowSentenceSpecimen key={JSON.stringify([scene, approvals])} scene={scene} approvals={approvals} />;
}
