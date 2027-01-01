import { useLocalSearchParams } from 'expo-router';
import * as React from 'react';

import { SessionRowStatusSpecimen } from '@/components/dev/sessions/SessionRowStatusSpecimen';
import { WorkflowRunItemsSpecimen, WorkflowRunSpecimen } from '@/components/dev/workflowRun/WorkflowRunSpecimen';
import { isWorkflowLocatorRepairScene, WorkflowLocatorRepairSpecimen } from '@/components/dev/workflowRun/WorkflowLocatorRepairSpecimen';
import { isWorkflowRunReuseScene, WorkflowRunReuseSpecimen } from '@/components/dev/workflowRun/WorkflowRunReuseSpecimen';
import { isWorkflowRunStepsScene, WorkflowRunStepsSpecimen } from '@/components/dev/workflowRun/WorkflowRunStepsSpecimen';
import { isWorkflowTestChoiceScene, WorkflowTestChoiceSpecimen } from '@/components/dev/workflowRun/WorkflowTestChoiceSpecimen';
import { isWorkflowTriggerTestsScene, WorkflowTriggerTestsSpecimen } from '@/components/dev/workflowRun/WorkflowTriggerTestsSpecimen';
import { isWorkflowRepositoryTriggersScene, WorkflowRepositoryTriggersSpecimen } from '@/components/dev/workflowRun/WorkflowRepositoryTriggersSpecimen';
import { isWorkflowSuitePageScene, WorkflowSuitePageSpecimen } from '@/components/dev/workflowRun/WorkflowSuitePageSpecimen';
import { isWorkflowSuiteRunScene, WorkflowSuiteRunSpecimen } from '@/components/dev/workflowRun/WorkflowSuiteRunSpecimen';
import { isWorkflowSuiteStartingStateScene, WorkflowSuiteStartingStateSpecimen } from '@/components/dev/workflowRun/WorkflowSuiteStartingStateSpecimen';

/** Dev-only: Run detail specimen (workflows lab run-R1). `?scene=failed|succeeded|offline|asleep|paused|interrupted|retried|items|items-reading|items-ended|dates`, `?suite=mixed|running|sizes|…` for a suite's Run, `?repair=found|running|film|…` for a stopped step’s repair and its recording, `?reuse=own|plain|kept|fileGone|fileReplaced|team|chats|file|reference|child|reader|only` for using a Run again (`&view=repeat|changed` for the other two ways), `?steps=open|other|newStart|newer|away|view|ended|leftOut|leftOutSaved|stillUses|agent|added|addedRefused|addedFault` for changing the steps of a Run that is going on, `?start=ordinary|one|size|sizes|nine|…` for its Run now, `?page=nightly|new|readonly|sixty|loop|broken|runs|sizes` for its own page, `?trigger=nightly|limit|pullRequest|gone|test` for its triggers, `?starting=nothing|plain|three|four|branch|oneTest` for what a suite starts from (`&view=readOnly|noPlace|noSignIn`). */
export default function WorkflowRunDevScreen() {
  const params = useLocalSearchParams<{ scene?: string; suite?: string; trigger?: string; repository?: string; view?: string; start?: string; repair?: string; reuse?: string; steps?: string; page?: string; starting?: string }>();
  if (isWorkflowSuitePageScene(params.page)) return <WorkflowSuitePageSpecimen scene={params.page} />;
  if (isWorkflowSuiteStartingStateScene(params.starting)) return <WorkflowSuiteStartingStateSpecimen scene={params.starting} readOnly={params.view === 'readOnly'} noPlace={params.view === 'noPlace'} noSignIn={params.view === 'noSignIn'} />;
  if (isWorkflowRunReuseScene(params.reuse)) return <WorkflowRunReuseSpecimen scene={params.reuse} choice={params.view} />;
  if (isWorkflowRunStepsScene(params.steps)) return <WorkflowRunStepsSpecimen scene={params.steps} />;
  if (isWorkflowTestChoiceScene(params.start)) return <WorkflowTestChoiceSpecimen scene={params.start} />;
  if (isWorkflowLocatorRepairScene(params.repair)) return <WorkflowLocatorRepairSpecimen scene={params.repair} />;
  if (isWorkflowTriggerTestsScene(params.trigger)) return <WorkflowTriggerTestsSpecimen scene={params.trigger} />;
  if (isWorkflowRepositoryTriggersScene(params.repository)) return <WorkflowRepositoryTriggersSpecimen scene={params.repository} />;
  if (isWorkflowSuiteRunScene(params.suite)) return <WorkflowSuiteRunSpecimen scene={params.suite}
    initialView={params.view === 'steps' || params.view === 'activity' ? params.view : 'flow'} />;
  if (params.scene === 'dates') return <SessionRowStatusSpecimen only="dates" />;
  if (params.scene === 'items' || params.scene === 'items-reading' || params.scene === 'items-ended') return <WorkflowRunItemsSpecimen scene={params.scene} />;
  return (
    <WorkflowRunSpecimen
      scene={
        params.scene === 'succeeded' || params.scene === 'offline' || params.scene === 'asleep' || params.scene === 'paused' || params.scene === 'interrupted' || params.scene === 'retried'
          ? params.scene
          : 'failed'
      }
    />
  );
}
