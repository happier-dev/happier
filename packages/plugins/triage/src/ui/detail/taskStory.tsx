import * as React from 'react';

import {
  Action,
  AnchoredDiscussionThread,
  Banner,
  Divider,
  HAPPIER_PAGE_METRICS,
  Icon,
  IconButton,
  Stack,
  Step,
  Row,
  Text,
  usePluginTranslation,
  WorkerUpdateCard,
} from '@happier-dev/plugin-ui';
import { SessionQuestion } from '@happier-dev/plugin-ui/components';
import { isInternalTaskReferenceV1, type TriageEntryRefV1 } from '@happier-dev/triage-protocol/v1';
import type { InternalTaskDetailDataV1 } from '../../internalTasks/detailData.js';
import type { TriageTaskClaimReleaseReasonV1 } from '../../internalTasks/claimRelease.js';

import type { TriageDetailRefresh } from './useTriagePostMutationRow.js';
import { TriageJobStory } from './job/useJobStory.js';
import type { TriageJobRead } from './job/useTriageJob.js';
import type {
  TriageEditTaskPlacementV1,
  TriageTaskRelationChapterV1,
} from './taskFields.js';

const NO_REFRESH: TriageDetailRefresh = async () => {};
const NO_ACTIONS: React.ComponentProps<typeof TriageJobStory>['configuredActions'] = Object.freeze({
  actions: [], resolveForExecution: async () => ({ status: 'unavailable' as const }),
});
export const TRIAGE_TASK_STORY_TEST_ID_V1 = 'triage-task-story';
export const TRIAGE_TASK_ACTIVITY_TEST_ID_V1 = 'triage-task-activity';
export const TRIAGE_TASK_REVIEW_TEST_ID_V1 = 'triage-task-review';

/**
 * A task's Overview as calm typographic sections (work-loop R3 `detail:A`): Notes, Blocked by, Sub-tasks, Activity, then
 * the agent's work, one shared left edge with a hairline between sections and no counted markers. The notes are the
 * source's own detail; the relations and the editor come from the task's one edit owner (`TriageEditTaskScope`); the
 * agent section is Triage's. A relation the source did not read has no section.
 */
export function TriageTaskStory(
  props: Readonly<{
    task: TriageEditTaskPlacementV1;
    /** The source's own detail for this task (its notes). */
    notes: React.ReactNode;
    /** The agent's work as the story's last section; `null` without a linked Session or an agent entry to offer. */
    renderAgentStep(): React.ReactNode;
    /** The task's own reference: a Happier Task's comments are its one host Discussion, after its relations. */
    entryRef?: TriageEntryRefV1;
    /** A Happier Task's own read (its state and the Run that last worked on it), from its exact-read `detailData`. */
    review?: InternalTaskDetailDataV1 | null;
    /** The positive fact that released this Task's claim (its Run ended or its Machine went offline); `null` while held. */
    claimRelease?: TriageTaskClaimReleaseReasonV1 | null;
    /** The Task's working Session, where a question of its agent would wait. */
    questionSessionId?: string | null;
    /** The connection this Task is read through: a Happier Task with Tasks inside opens as a job through it. */
    sourceInstanceId?: string;
    jobRead?: TriageJobRead;
    /** The configured actions a job's start offers. */
    configuredActions?: React.ComponentProps<typeof TriageJobStory>['configuredActions'];
    /** Reads the open Task again after one of its Sub-tasks changed. */
    onApplied?: TriageDetailRefresh;
    /** New work on this Task is paused, or is being paused: said above everything it holds back. */
    pause?(workingInside: number): React.ReactNode;
    /** An agent holds this Task or works in a linked Session. */
    agentAtWork?: boolean;
    startDisabledReason?: string | undefined;
  }>,
): React.ReactElement {
  const { entryRef, sourceInstanceId } = props;
  if (entryRef === undefined || sourceInstanceId === undefined || props.jobRead === undefined || !isInternalTaskReferenceV1(entryRef)) return <TaskStoryBody {...props} job={null} />;
  return (
    <TriageJobStory entryRef={entryRef} sourceInstanceId={sourceInstanceId} read={props.jobRead}
      startDisabledReason={props.startDisabledReason} canEdit={props.task.edit !== null} onApplied={props.onApplied ?? NO_REFRESH} configuredActions={props.configuredActions ?? NO_ACTIONS}>
      {job => <TaskStoryBody {...props} job={job} />}
    </TriageJobStory>
  );
}

function TaskStoryBody(props: React.ComponentProps<typeof TriageTaskStory> & Readonly<{
  job: Parameters<React.ComponentProps<typeof TriageJobStory>['children']>[0];
}>): React.ReactElement {
  const text = usePluginTranslation();
  const { task, job } = props;
  const workingInside = job?.top != null || task.relations.subTasks !== null
    ? job?.working ?? 0
    : Number(props.agentAtWork === true);
  const relations: Array<readonly [string, TriageTaskRelationChapterV1]> = [];
  if (task.relations.blockedBy !== null) {
    relations.push(['blockedBy', task.relations.blockedBy]);
  }
  if (job?.then != null) {
    relations.push(['then', { title: text('plugins.triage.tasks.job.then', 'Then can start'), list: () => <>{job.then}</> }]);
  }
  if (task.relations.subTasks !== null) {
    relations.push(['subTasks', task.relations.subTasks]);
  } else if (job?.subTasks != null) {
    relations.push(['subTasks', { title: text('plugins.triage.tasks.relations.subTasks', 'Sub-tasks'), list: () => <>{job.subTasks}</> }]);
  }
  const agent = props.renderAgentStep();
  // Ready for review (work-loop R3 detail:A): the agent's finished report leads the story, and completing the task is
  // the view's one primary step, through the source's own completed transition.
  const readyForReview = props.review?.state === 'ready_for_review';
  const runLink = props.review?.runLink;
  const complete = readyForReview ? task.complete ?? null : null;
  const hero = runLink === undefined && complete === null ? null : (
    <Stack gap="small" testID={TRIAGE_TASK_REVIEW_TEST_ID_V1}>
      {runLink === undefined ? null : <>
        <WorkerUpdateCard run={runLink} />
        {props.review?.earlierResult?.addedAtSave === true ? (
          <Text variant="meta" tone="muted" value={text('plugins.triage.tasks.review.addedAtSave', 'Result added when this was saved as a task')} />
        ) : null}
      </>}
      {complete === null ? null : (
        <Row gap="small" align="center">
          <Action.Control action={complete.action} controller={complete.controller} variant="primary"
            title={text('plugins.triage.tasks.markCompleted', 'Mark completed')} disabled={complete.disabled} />
        </Row>
      )}
    </Stack>
  );
  // A released claim is said once, calmly, above the story: the Task is free again and nothing it kept is lost.
  const released = props.claimRelease == null ? null : (
    <Banner tone="info" title={text('plugins.triage.tasks.released.title', 'Released')}
      description={props.claimRelease === 'host_lost'
        ? text('plugins.triage.tasks.released.hostLost', 'The agent’s Machine went offline, so this task is free to take again. Nothing it already did is lost.')
        : text('plugins.triage.tasks.released.runEnded', 'The agent’s Run ended before it finished, so this task is free to take again. Nothing it already did is lost.')} />
  );
  const sections: Array<readonly [string, React.ReactNode]> = [
    ['notes', (
      <Step
        testID={`${TRIAGE_TASK_STORY_TEST_ID_V1}:notes`}
        title={task.form === null ? text('plugins.triage.tasks.body', 'Notes') : task.edit?.label ?? text('plugins.triage.tasks.editShort', 'Edit')}
        trailing={
          task.edit === null || task.form !== null ? undefined : (
            <IconButton icon={<Icon name="edit" tone="secondary" size="small" />} accessibilityLabel={task.edit.label} disabled={task.edit.disabled} onPress={task.edit.open} />
          )
        }
      >
        {task.form ?? props.notes}
      </Step>
    )],
    ...relations.map(([id, chapter]) => [id, (
      <Step
        testID={`${TRIAGE_TASK_STORY_TEST_ID_V1}:${id}`}
        title={chapter.title}
        {...(chapter.summary === undefined || (id === 'subTasks' && job?.subTasks != null) ? {} : {
          trailing: <Text variant="meta" tone="secondary" value={chapter.summary} />,
        })}
      >
        {id === 'subTasks' && job?.subTasks != null ? job.subTasks : chapter.list('chapter')}
      </Step>
    )] as const),
    ...(props.entryRef === undefined || !isInternalTaskReferenceV1(props.entryRef) ? [] : [['activity', (
      <Step title={text('plugins.triage.tasks.activity', 'Activity')}>
        {/* Who may read and post is the Task's; View only is the edit owner's own decision. An external
            item's private comments ride its source composer's Internal switch instead. */}
        <AnchoredDiscussionThread anchor={props.entryRef} readOnly={task.edit === null}
          testID={TRIAGE_TASK_ACTIVITY_TEST_ID_V1} />
      </Step>
    )] as const]),
    ...(agent === null ? [] : [['agent', agent] as const]),
  ];
  return (
    <Stack gap="large" testID={TRIAGE_TASK_STORY_TEST_ID_V1}>
      {job?.path}
      {props.pause?.(workingInside)}
      {job?.top != null || task.relations.subTasks !== null || props.questionSessionId == null ? null
        : <SessionQuestion candidates={[{ sessionId: props.questionSessionId }]} />}
      {released}
      {hero}
      {job?.top}
      {/* A hairline between sections, each section header the shared heading rhythm away from it (16 above, 4 over
          its body; round 2, owner 2026-12-01). */}
      <Stack gap="none">
        {sections.map(([id, section], index) => (
          <React.Fragment key={id}>
            {index === 0 ? null : <Divider />}
            <Stack gap="none" style={index === 0 ? (sections.length === 1 ? undefined : STORY_FIRST_SECTION_STYLE_V1)
              : index === sections.length - 1 ? STORY_LAST_SECTION_STYLE_V1 : STORY_SECTION_STYLE_V1}>
              {section}
            </Stack>
          </React.Fragment>
        ))}
      </Stack>
    </Stack>
  );
}

/** A section's header stands the shared heading gap under the hairline above it, and its body as far over the next. */
const STORY_SECTION_GAP_PX_V1 = HAPPIER_PAGE_METRICS.sectionHeadingGapAbovePx;
const STORY_FIRST_SECTION_STYLE_V1 = Object.freeze({ paddingBottom: STORY_SECTION_GAP_PX_V1 });
const STORY_SECTION_STYLE_V1 = Object.freeze({ paddingTop: STORY_SECTION_GAP_PX_V1, paddingBottom: STORY_SECTION_GAP_PX_V1 });
const STORY_LAST_SECTION_STYLE_V1 = Object.freeze({ paddingTop: STORY_SECTION_GAP_PX_V1 });
