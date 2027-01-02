import * as React from 'react';

import {
  AnchoredDiscussionThread,
  Banner,
  Button,
  Divider,
  ErrorState,
  HAPPIER_PAGE_METRICS,
  Icon,
  IconButton,
  Row,
  Stack,
  Step,
  Text,
  usePluginHostApi,
  usePluginTranslation,
  WorkerUpdateCard,
} from '@happier-dev/plugin-ui';
import { SessionQuestion, TaskPersonTop, type TaskPersonTopProps } from '@happier-dev/plugin-ui/components';
import { isInternalTaskReferenceV1, type TriageEntryRefV1 } from '@happier-dev/triage-protocol/v1';
import type { InternalTaskDetailDataV1 } from '../../internalTasks/detailData.js';
import { useLinkedSessionOpen } from './useLinkedSessionOpen.js';
import type { TriageTaskClaimReleaseReasonV1 } from '../../internalTasks/claimRelease.js';

import type { TriageDetailRefresh } from './useTriagePostMutationRow.js';
import { TriageJobStory } from './job/useJobStory.js';
import { TriageJobPath } from './job/JobPath.js';
import type { TriageJobRead } from './job/useTriageJob.js';
import { useAskForChange, type TriageAskForChangeV1 } from './taskAskChange.js';
import { TriageTaskReopen } from './taskReopen.js';
import { TriageDiscussionQuotesCard } from './discussionQuotes.js';
import { readDiscussionTaskBody } from './formatDiscussionTaskBody.js';
import { TriageReturnedContent, TriageReturnedReport, TriageTaskCompletion, TriageTaskReturned } from './taskReturned.js';
import type { TaskStep } from './taskSteps.js';
import { TaskSteps } from './taskStepsView.js';
import type {
  TriageEditTaskPlacementV1,
  TriageTaskRelationChapterV1,
} from './taskFields.js';

const NO_REFRESH: TriageDetailRefresh = async () => {};
export const TRIAGE_TASK_STORY_TEST_ID_V1 = 'triage-task-story';
export const TRIAGE_TASK_ACTIVITY_TEST_ID_V1 = 'triage-task-activity';

/** What the page of a Task opens with: the messages it was made from until somebody starts it, the work while it runs, then what came back. */
export type TriageTaskTopV1 = Readonly<{
  kind: 'quotes' | 'running' | 'returned' | 'reopen' | null;
  /** The card of a Task on its own. A part of a job and a Task given to a person draw theirs inside their story. */
  card: React.ReactNode;
  ask: TriageAskForChangeV1;
  /** Who gets the Task when it is opened again. */
  reopenFor?: string | undefined;
}>;

/**
 * The one decision about a Task's top. Beside a list the card stands over the Task's properties, on a phone under them,
 * so the page's head and its story both draw from this.
 */
export function TriageTaskTopScope({ task, review, own, unstarted, running, agentName, agentMark, assigneeName, reopenAgentName, acceptedBy, mergeFailure, narrow, requestChangesPrompt, reviewAction, entryRef, children }: Readonly<{
  task: TriageEditTaskPlacementV1;
  review: InternalTaskDetailDataV1 | null;
  /** Neither a job, nor a part of one, nor given to a person. */
  own: boolean;
  /** Nobody has worked on it yet. */
  unstarted: boolean;
  /** An agent works on it now: what the host needs to show that work. */
  running?: Omit<TaskPersonTopProps, 'ask'> | undefined;
  reviewAction?: React.ReactNode;
  entryRef?: TriageEntryRefV1 | undefined;
  agentName: string | undefined;
  agentMark: React.ReactNode;
  /** The other person this Task belongs to. */
  assigneeName?: string | undefined;
  reopenAgentName?: string | undefined;
  acceptedBy: React.ComponentProps<typeof TriageTaskReturned>['acceptedBy'];
  mergeFailure: React.ComponentProps<typeof TriageTaskReturned>['mergeFailure'];
  narrow: boolean;
  requestChangesPrompt?: string;
  children(top: TriageTaskTopV1): React.ReactElement;
}>): React.ReactElement {
  const ask = useAskForChange(task.askForChange, task.changeDraftKey, requestChangesPrompt);
  const notes = review?.notes;
  const quotes = React.useMemo(() => readDiscussionTaskBody(notes ?? '').quotes, [notes]);
  // Its Session takes the Task while the person's words are on their way: the card keeps the result until they arrived.
  const hasResult = review?.runLink !== undefined || review?.earlierResult !== undefined;
  const kind = ask.reopening ? 'reopen' : ask.sending !== null || review?.state === 'ready_for_review'
    || (review?.state === 'completed' && hasResult) ? 'returned'
    : own && running !== undefined && review?.state === 'started' ? 'running'
      : ask.reopened !== null ? 'returned' : own && unstarted && quotes.length > 0 ? 'quotes' : null;
  const reopenFor = task.askForChange?.offered && task.askForChange.recipient === 'agent' ? reopenAgentName : assigneeName;
  const reopen = <TriageTaskReopen ask={ask} name={reopenFor} around={undefined} cameBack={hasResult} />;
  const card = !own ? null : kind === 'reopen' ? reopen : kind === 'quotes' ? <TriageDiscussionQuotesCard quotes={quotes} accounts={task.linkedDiscussion?.read?.quoteAuthorAccounts} narrow={narrow} />
    // Without a result to show, a yes or a message that wasn't sent still has its line.
    : <>{ask.reopened === null ? null : reopen}{kind === 'running' && running !== undefined ? <TaskPersonTop {...running} /> : null}{ask.reopened !== null && !hasResult ? null : <TriageTaskReturned review={review} entryRef={entryRef} showResult={kind === 'returned'} complete={task.complete} agentName={agentName} changeAgentName={reopenFor} acceptedBy={acceptedBy}
      mergeFailure={mergeFailure ?? null} ask={ask} reviewAction={reviewAction} narrow={narrow} own={{ agentMark }} />}</>;
  return children({ kind, card, ask, reopenFor });
}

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
    steps?: readonly TaskStep[] | undefined;
    top: TriageTaskTopV1;
    reviewAction?: React.ReactNode;
    mergeFailure?: React.ComponentProps<typeof TriageTaskReturned>['mergeFailure'];
    phaseMergeFailure?: React.ComponentProps<typeof TriageJobStory>['mergeFailure'];
    /** The positive fact that released this Task's claim (its Run ended or its Machine went offline); `null` while held. */
    claimRelease?: TriageTaskClaimReleaseReasonV1 | null;
    /** The Task's working Session, where a question of its agent would wait. */
    questionSessionId?: string | null;
    /** The Agent that brought the Task's work back. */
    returnedBy?: string | undefined;
    /** Who accepted what came back. */
    acceptedBy?: React.ComponentProps<typeof TriageTaskReturned>['acceptedBy'];
    /** The connection this Task is read through: a Happier Task with Tasks inside opens as a job through it. */
    sourceInstanceId?: string;
    jobRead?: TriageJobRead;
    /** Reads the open Task again after one of its Sub-tasks changed. */
    onApplied?: TriageDetailRefresh;
    /** New work on this Task is paused, or is being paused: said above everything it holds back. */
    pause?(workingInside: number): React.ReactNode;
    /** The Task was given to a person: what the page knows about it, for the host's own top of such a Task. */
    person?: Omit<TaskPersonTopProps, 'completion' | 'otherwise'> | undefined;
    /** The host's own section of this Task's workflow runs, the story's last. */
    workflowRuns?: React.ReactNode;
    /** An agent holds this Task or works in a linked Session. */
    agentAtWork?: boolean;
    /** The detail is the page (a phone's column). */
    narrow?: boolean;
    onJobMenu?: React.ComponentProps<typeof TriageJobStory>['onMenu'];
    settleJobDeletion?: React.ComponentProps<typeof TriageJobStory>['settleDeletion'];
    prepareOwnAccept?: React.ComponentProps<typeof TriageJobStory>['prepareOwnAccept'];
    refreshOwnYes?: TriageDetailRefresh;
    ownDelete?: React.ComponentProps<typeof TriageJobStory>['ownDelete'];
  }>,
): React.ReactElement {
  const { entryRef, sourceInstanceId } = props;
  if (entryRef === undefined || sourceInstanceId === undefined || props.jobRead === undefined || !isInternalTaskReferenceV1(entryRef)) return <TaskStoryBody {...props} job={null} />;
  return (
    <TriageJobStory entryRef={entryRef} sourceInstanceId={sourceInstanceId} read={props.jobRead}
      ownDelete={props.ownDelete} prepareOwnAccept={props.prepareOwnAccept} refreshOwnYes={props.refreshOwnYes} narrow={props.narrow === true} canEdit={props.task.edit !== null} onApplied={props.onApplied ?? NO_REFRESH}
      mergeFailure={props.phaseMergeFailure}
      {...(props.onJobMenu === undefined ? {} : { onMenu: props.onJobMenu })}
      {...(props.settleJobDeletion === undefined ? {} : { settleDeletion: props.settleJobDeletion })}>
      {job => <TaskStoryBody {...props} job={job} />}
    </TriageJobStory>
  );
}

/** The already-read graph provides navigation while the exact Task is unavailable. */
export function TriageTaskJobReading({ entryRef, sourceInstanceId, read, narrow }: Readonly<{
  entryRef: TriageEntryRefV1;
  sourceInstanceId: string;
  read: TriageJobRead;
  narrow: boolean;
}>): React.ReactElement {
  return <TriageJobStory entryRef={entryRef} sourceInstanceId={sourceInstanceId} read={read}
    canEdit={false} readingEntry narrow={narrow} onApplied={NO_REFRESH}>
    {job => <>
      <TriageJobPath path={read.path} job={job?.top != null} fallback />
      {job?.top}
      {job?.subTasks}
    </>}
  </TriageJobStory>;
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
  if (task.relations.subTasks !== null) {
    relations.push(['subTasks', task.relations.subTasks]);
  } else if (job?.subTasks != null) {
    relations.push(['subTasks', { title: text('plugins.triage.tasks.relations.subTasks', 'Sub-tasks'), list: () => <>{job.subTasks}</> }]);
  }
  // Before the job's Tasks are read, the Task's own list of them would look like the whole job.
  const unread = job === null && props.jobRead?.lastRead === undefined ? props.jobRead : undefined;
  const subTasks = job?.subTasks ?? (unread?.failed === true
    ? <ErrorState layout="line" kind="unavailable" onRetry={unread.retry} title={text('plugins.triage.tasks.job.insideFailed', 'The tasks inside couldn’t be loaded')} />
    : unread?.pending === true ? <Text tone="secondary" value={text('plugins.triage.tasks.job.insideReading', 'Reading the tasks inside…')} /> : null);
  const { blockedBy } = task.relations;
  const order = job?.order ?? null;
  // A whole job says what it waits for once there is something; its Tasks are where that is set (lab 13-2).
  if (blockedBy !== null && order === null && (job?.top == null || blockedBy.empty !== true)) relations.push(['blockedBy', blockedBy]);
  const agent = props.renderAgentStep();
  const failed = props.review?.lastAttemptFailed === true;
  const released = props.claimRelease == null && !failed ? null : (
    <Banner tone={failed ? 'danger' : 'info'} title={failed
      ? text('plugins.triage.surface.detail.agent.failed', 'Failed')
      : text('plugins.triage.tasks.released.title', 'Released')}
      description={props.claimRelease === 'host_lost'
        ? text('plugins.triage.tasks.released.hostLost', 'The agent’s Machine went offline, so this task is free to take again. Nothing it already did is lost.')
        : text('plugins.triage.tasks.released.runEnded', 'The agent’s Run ended before it finished, so this task is free to take again. Nothing it already did is lost.')} />
  );
  // The returned card above owns a result somebody still answers. Afterwards it stays readable here, also while the next worker is on it.
  const earlier = props.review?.earlierResult;
  const runLink = props.review?.runLink;
  const { ask } = props.top;
  const shownAbove = props.top.kind === 'returned';
  const storyResult = shownAbove || ask.reopening ? null : earlier !== undefined ? <TaskEarlierResult earlier={earlier} entryRef={props.entryRef} />
    : runLink !== undefined ? <WorkerUpdateCard run={runLink} /> : null;
  const returned = props.top.card !== null ? (props.narrow === true ? props.top.card : null) : ask.reopening ? null : <TriageTaskReturned review={props.review ?? null} entryRef={props.entryRef} showResult={shownAbove} complete={task.complete} agentName={props.returnedBy} changeAgentName={props.top.reopenFor} acceptedBy={props.acceptedBy} place={job?.place}
    mergeFailure={props.mergeFailure ?? null} ask={ask} reviewAction={props.reviewAction} narrow={props.narrow === true} />;
  const tested = task.tested ?? null;
  const activityAnchor = props.entryRef;
  const sections: Array<readonly [string, React.ReactNode]> = [
    ['notes', <>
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
      {/* What shows that the Task works belongs to its notes, so no line stands between the two. */}
      {tested === null ? null : <Stack gap="none" style={STORY_TESTED_STYLE_V1}>
        <Step testID={`${TRIAGE_TASK_STORY_TEST_ID_V1}:tested`} title={tested.title}
          trailing={tested.edit === null || tested.form !== null ? undefined : (
            <IconButton icon={<Icon name="edit" tone="secondary" size="small" />} accessibilityLabel={tested.edit.label} disabled={tested.edit.disabled} onPress={tested.edit.open} />
          )}>
          {tested.form ?? <Text variant="reading" selectable value={tested.value} />}
        </Step>
      </Stack>}
    </>],
    ...(job?.picture == null ? [] : [['picture', job.picture] as const]),
    ...relations.map(([id, chapter]) => [id, (
      <Step
        testID={`${TRIAGE_TASK_STORY_TEST_ID_V1}:${id}`}
        title={chapter.title}
        {...(chapter.summary === undefined || (id === 'subTasks' && job?.subTasks != null) ? {} : {
          trailing: <Text variant="meta" tone="secondary" value={chapter.summary} />,
        })}
        {...(id === 'subTasks' && job?.subTasksView != null ? { trailing: job.subTasksView } : {})}
      >
        {id === 'subTasks' && subTasks !== null ? subTasks : chapter.list('chapter')}
      </Step>
    )] as const),
    ...(order === null ? [] : [['order', (
      <Row align="flex-start" wrap style={ORDER_COLUMNS}>
        {blockedBy === null ? null : (
          <Stack gap="none" style={ORDER_COLUMN}>
            <Step testID={`${TRIAGE_TASK_STORY_TEST_ID_V1}:blockedBy`} title={text('plugins.triage.tasks.job.needs', 'Needs')}>
              {blockedBy.list('chapter', order.needs)}
            </Step>
          </Stack>
        )}
        <Stack gap="none" style={ORDER_COLUMN}>
          <Step testID={`${TRIAGE_TASK_STORY_TEST_ID_V1}:then`} title={text('plugins.triage.tasks.job.then', 'Then can start')}>{order.then}</Step>
        </Stack>
      </Row>
    )] as const]),
    ...(storyResult === null ? [] : [['earlier', storyResult] as const]),
    ...(activityAnchor === undefined || !isInternalTaskReferenceV1(activityAnchor) ? [] : [['activity', (
      <Step title={text('plugins.triage.tasks.activity', 'Activity')}>
        {/* Who may read and post is the Task's; View only is the edit owner's own decision. An external
            item's private comments ride its source composer's Internal switch instead. */}
        <TaskSteps steps={props.steps}>
          {itemActivity => (
            <AnchoredDiscussionThread anchor={activityAnchor} readOnly={task.edit === null}
              itemActivity={itemActivity} testID={TRIAGE_TASK_ACTIVITY_TEST_ID_V1} />
          )}
        </TaskSteps>
      </Step>
    )] as const]),
    ...(agent === null ? [] : [['agent', agent] as const]),
    ...(props.workflowRuns == null ? [] : [['workflowRuns', <Stack gap="none" style={STORY_HOST_SECTION_STYLE_V1}>{props.workflowRuns}</Stack>] as const]),
  ];
  return (
    <Stack gap="large" testID={TRIAGE_TASK_STORY_TEST_ID_V1}>
      {job?.notice}
      {props.pause?.(workingInside)}
      {props.person === undefined ? null : <TaskPersonTop {...props.person} otherwise={returned}
        completion={task.complete == null ? undefined : <TriageTaskCompletion complete={task.complete} acceptance={props.review?.acceptance} inJob={job?.place != null} />} />}
      {job?.top != null || task.relations.subTasks !== null || props.questionSessionId == null ? null
        : <SessionQuestion candidates={[{ sessionId: props.questionSessionId }]} />}
      {released}
      {props.top.card !== null ? null : <TriageTaskReopen ask={ask} name={props.top.reopenFor} around={job?.reopened} cameBack={earlier !== undefined || runLink !== undefined} />}
      {props.person === undefined ? returned : null}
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

const ORDER_COLUMNS = Object.freeze({ columnGap: 28, rowGap: 16 });
const ORDER_COLUMN = Object.freeze({ flexGrow: 1, flexShrink: 1, flexBasis: 240, minWidth: 0 });
/** One returned result: its report, then where its work is. */
function TaskEarlierResult(props: Readonly<{
  earlier: NonNullable<InternalTaskDetailDataV1['earlierResult']>;
  entryRef?: TriageEntryRefV1 | undefined;
}>): React.ReactElement {
  const text = usePluginTranslation();
  const host = usePluginHostApi();
  const opener = useLinkedSessionOpen();
  const { by, report, branch, pullRequestUrl, results, runLink } = props.earlier;
  return (
    <Step testID={`${TRIAGE_TASK_STORY_TEST_ID_V1}:earlier`}
      title={text('plugins.triage.tasks.earlier.title', 'Earlier result')}
      {...(branch === undefined ? {} : { trailing: <Text variant="micro" tone="secondary" value={branch} numberOfLines={1} /> })}>
      <Stack gap="small">
        <TriageReturnedContent results={results} entryRef={props.entryRef} runLink={runLink}>
          {report?.trim() ? <TriageReturnedReport report={report.trim()} />
            : <Text variant="reading" value={text('plugins.triage.tasks.handover.returned', 'A result, without a report.')} />}
        </TriageReturnedContent>
        <Row gap="small" align="center" wrap>
          {pullRequestUrl === undefined ? null : <Button size="small" variant="secondary"
            title={text('plugins.triage.tasks.earlier.pullRequest', 'Open pull request')} onPress={() => { void host.openExternalLink(pullRequestUrl); }} />}
          <Button size="small" variant="secondary" busy={opener.busySessionId !== null}
            title={text('plugins.triage.tasks.earlier.session', 'Open its Session')} onPress={() => { void opener.open(by.sessionId); }} />
        </Row>
        {opener.failedSessionId === null ? null : <Text variant="micro" tone="secondary"
          value={text('plugins.triage.surface.detail.sessionOpenFailed', 'This Session could not be opened.')} />}
      </Stack>
    </Step>
  );
}

/** A section's header stands the shared heading gap under the hairline above it, and its body as far over the next. */
const STORY_SECTION_GAP_PX_V1 = HAPPIER_PAGE_METRICS.sectionHeadingGapAbovePx;
const STORY_FIRST_SECTION_STYLE_V1 = Object.freeze({ paddingBottom: STORY_SECTION_GAP_PX_V1 });
const STORY_SECTION_STYLE_V1 = Object.freeze({ paddingTop: STORY_SECTION_GAP_PX_V1, paddingBottom: STORY_SECTION_GAP_PX_V1 });
const STORY_TESTED_STYLE_V1 = Object.freeze({ paddingTop: STORY_SECTION_GAP_PX_V1 });
/** A section the host draws brings a page section's air above its heading; the story's own already stands there. */
const STORY_HOST_SECTION_STYLE_V1 = Object.freeze({ marginTop: -HAPPIER_PAGE_METRICS.sectionGapPx });
const STORY_LAST_SECTION_STYLE_V1 = Object.freeze({ paddingTop: STORY_SECTION_GAP_PX_V1 });
