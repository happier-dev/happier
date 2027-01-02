import * as React from 'react';

import { joinHappierFacts } from '@happier-dev/plugin-ui/presentation';

import { t } from '@/text';
import { workflowRunWaitingWord } from '@/components/work/status/workflowWorkStatusFacts';

import { useWorkflowLibrarySummaries } from '../library/useWorkflowLibrarySummaries';
import { readWorkflowLibraryActiveRunState } from '../library/workflowRunStrip';
import { WorkflowCardGutterRow, WorkflowKindCard } from './WorkflowKindCard';

/**
 * "When it runs" (owner 2026-11-15, lab round 1115 r16 "Two cards"): the page's first card, triggers
 * only. The collapsed header reads the trigger owner's summary. The expanded body presents the
 * individual trigger sentences beside their controls. While one of its Runs waits to start or runs, the header
 * says so, open or closed, as its row in the library does.
 */
export function WorkflowWhenItRunsCard(
  props: Readonly<{
    /** The saved workflow; an unsaved one has no Runs. */
    workflowDefinitionId?: string;
    /** The trigger owner's one-sentence summary ("Every weekday at 09:00"). */
    summary: string;
    /** The saved triggers are switched off as a whole: the closed card says so, as the open one does. */
    off?: boolean;
    /** The trigger owner's section (`WorkflowEditorTriggerSection`). */
    children: React.ReactNode;
    expanded: boolean;
    onExpandedChange: (expanded: boolean) => void;
    testIDPrefix: string;
  }>,
): React.ReactElement {
  const { workflowDefinitionId } = props;
  const runs = useWorkflowLibrarySummaries(workflowDefinitionId === undefined ? [] : [workflowDefinitionId]);
  const active = readWorkflowLibraryActiveRunState(workflowDefinitionId === undefined ? undefined : runs.summaries?.get(workflowDefinitionId));
  const activity = active === 'waiting'
    ? workflowRunWaitingWord()
    : active === null ? null : t(`workflows.runState.${active}`);
  return (
    // How and where it runs always follows, so the spine runs on to its mark.
    <WorkflowCardGutterRow icon="clock" spineTo="card">
      <WorkflowKindCard
        testID={`${props.testIDPrefix}-when`}
        title={t('workflows.page.sections.whenTitle')}
        summary={joinHappierFacts(activity, !props.expanded && props.off ? t('workflows.destination.off') : null, props.expanded ? null : props.summary) || undefined}
        disclosure={{
          expanded: props.expanded,
          onExpandedChange: props.onExpandedChange,
        }}
      >
        {props.children}
      </WorkflowKindCard>
    </WorkflowCardGutterRow>
  );
}
