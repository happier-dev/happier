import { useLocalSearchParams } from 'expo-router';
import * as React from 'react';

import { WorkflowRunSpecimen } from '@/components/dev/workflowRun/WorkflowRunSpecimen';
import { isWorkflowTestChoiceScene, WorkflowTestChoiceSpecimen } from '@/components/dev/workflowRun/WorkflowTestChoiceSpecimen';
import { isWorkflowSuiteRunScene, WorkflowSuiteRunSpecimen } from '@/components/dev/workflowRun/WorkflowSuiteRunSpecimen';

/** Dev-only: Run detail specimen (workflows lab run-R1). `?scene=failed|succeeded|offline|asleep|paused`, `?suite=mixed|running|…` for a suite's Run, `?start=ordinary|one|nine|…` for its Run now. */
export default function WorkflowRunDevScreen() {
  const params = useLocalSearchParams<{ scene?: string; suite?: string; view?: string; start?: string }>();
  if (isWorkflowTestChoiceScene(params.start)) return <WorkflowTestChoiceSpecimen scene={params.start} />;
  if (isWorkflowSuiteRunScene(params.suite)) return <WorkflowSuiteRunSpecimen scene={params.suite}
    initialView={params.view === 'steps' || params.view === 'activity' ? params.view : 'flow'} />;
  return (
    <WorkflowRunSpecimen
      scene={
        params.scene === 'succeeded' || params.scene === 'offline' || params.scene === 'asleep' || params.scene === 'paused'
          ? params.scene
          : 'failed'
      }
    />
  );
}
