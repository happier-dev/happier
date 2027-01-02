import * as React from 'react';
import {
  Action,
  Button,
  Card,
  ContentPreview,
  Divider,
  HappierStatusDot,
  HappierText,
  HappierTextLinkButton,
  Markdown,
  ReturnedArtifactPreview,
  Row,
  Stack,
  Status,
  Surface,
  Text,
  usePluginHostApi,
  usePluginTheme,
  usePluginTranslation,
  useSurfaceContext,
  WorkerUpdateCard,
} from '@happier-dev/plugin-ui';
import { PieceMark } from '@happier-dev/plugin-ui/components';
import type { TriageEntryRefV1 } from '@happier-dev/triage-protocol/v1';
import type { InternalTaskDetailDataV1 } from '../../internalTasks/detailData.js';
import type { TriageJobStoryParts } from './job/useJobStory.js';
import { triageStandsAsLine, TriageWhereItStandsLine } from './delivery.js';
import { projectReturnedTaskWhereItStands, splitReportHeadline } from './deliveryFacts.js';
import { TriageReturnedStep } from './returnedStep.js';
import { TriageAskForChange, type TriageAskForChangeV1 } from './taskAskChange.js';
import type { TriageEditTaskPlacementV1 } from './taskFields.js';
import { readTriageTaskShareRefV1 } from './taskProperties.js';
import { openTriageLinkedEntry } from '../navigation/openLinkedEntry.js';
import { isTaskMergeSaid, TaskMergeUnread, taskMergedSentence } from './taskMergeFailure.js';
import type { ReturnedTaskMergeFailure } from './useReturnedTaskMerge.js';

export const TRIAGE_TASK_REVIEW_TEST_ID_V1 = 'triage-task-review';
const MARK_PX = 16;
/** A link in the sentence's own size, one weight up. */
function LinkWords(props: Pick<React.ComponentProps<typeof HappierText>, 'children' | 'style'>) {
  return <HappierText variant="meta" emphasis="semiBold" {...props} />;
}

/** What an agent wrote about its work, wherever a result is shown. */
export function TriageReturnedReport({ report }: Readonly<{ report: string }>): React.ReactElement {
  const text = usePluginTranslation();
  return (
    <ContentPreview lines={REPORT_LINES}
      showMoreLabel={text('happier.plugin-ui.returnedAnswer.showMore', 'Show more')}
      showLessLabel={text('happier.plugin-ui.returnedAnswer.showLess', 'Show less')}>
      <Markdown value={report} />
    </ContentPreview>
  );
}

/** The report on the card a Task opens with: what it says first is the headline (lab 11-5). */
function ReturnedReportWithHeadline({ report }: Readonly<{ report: string }>): React.ReactElement {
  const split = splitReportHeadline(report);
  return split === null ? <TriageReturnedReport report={report} /> : (
    <Stack gap="small">
      <Text variant="title" value={split.headline} />
      {split.rest === '' ? null : <TriageReturnedReport report={split.rest} />}
    </Stack>
  );
}

/** Work that came back, as one grey card (lab 13-8): the Task's own page and the page of its phase draw it the same way. */
export function TriageReturnedCard(props: Readonly<{
  /** The Task's name, where the card doesn't stand on the Task's own page. */
  title?: string;
  waits?: string | undefined;
  said: string;
  /** What the pull request said when the page asked about its merge. */
  mergeFailure?: ReturnedTaskMergeFailure | null | undefined;
  children?: React.ReactNode;
  actions: React.ReactNode;
  /** What the person writes about the work, in place of the steps. */
  form?: React.ReactNode;
}>): React.ReactElement {
  const text = usePluginTranslation();
  return (
    <Surface tone="inset" padding="medium">
      <Stack gap="medium" testID={TRIAGE_TASK_REVIEW_TEST_ID_V1}>
        <Stack gap="xsmall">
          <Row gap="small" align="center">
            <PieceMark state="ready_for_review" size={MARK_PX} />
            <Stack grow><Text variant="label" emphasis="semiBold" value={text('plugins.triage.status.readyForReview', 'Ready for review')} /></Stack>
            {props.waits === undefined ? null : <Text variant="meta" tone="secondary" value={props.waits} />}
          </Row>
          {props.title === undefined ? null : <Text variant="heading" value={props.title} />}
          {props.said === '' ? null : <Text variant="meta" tone="secondary" value={props.said} />}
          <TaskMergeUnread failure={props.mergeFailure} />
        </Stack>
        {props.children}
        {props.form ?? <Row gap="small" align="center" wrap>{props.actions}</Row>}
      </Stack>
    </Surface>
  );
}

/** The result body shared by the Task page and its phase. */
export function TriageReturnedContent({ results, entryRef, runLink, children }: Readonly<{
  results?: NonNullable<InternalTaskDetailDataV1['earlierResult']>['results'];
  /** The Task they came back to. */
  entryRef?: TriageEntryRefV1 | undefined;
  runLink?: InternalTaskDetailDataV1['runLink'];
  children?: React.ReactNode;
}>): React.ReactElement {
  const { accountScope } = useSurfaceContext();
  const shared = entryRef === undefined ? null : readTriageTaskShareRefV1(entryRef, accountScope);
  const task = React.useMemo(() => shared === null ? undefined : { ownerAccountId: shared.ownerAccountId, taskId: shared.taskId },
    [shared?.ownerAccountId, shared?.taskId]);
  const files = children != null || runLink === undefined ? null : <WorkerUpdateCard run={runLink} taskResult="files" />;
  // The words say what it is, the picture below them shows it (labs 11-5 and 13-8).
  return <>
    {children}
    {results?.length ? <ReturnedArtifactPreview results={results} {...(task === undefined ? {} : { task })} fallback={files} /> : files}
    {runLink === undefined ? null : <WorkerUpdateCard run={runLink} taskResult="run" />}
  </>;
}

export type MergedTaskLeftOpen = Readonly<{ address: TriageEntryRefV1; title: string; failure: ReturnedTaskMergeFailure }>;

/**
 * Beside a merged pull request in its Session: the Task that merge left open and why, on the Task's own card. The
 * changes and the step that ends it stand on the Task's page, one press away.
 */
export function TriageMergedTaskLeftOpen({ task, signal, onOpened }: Readonly<{
  task: MergedTaskLeftOpen | null;
  signal: AbortSignal;
  onOpened?: (() => void) | undefined;
}>): React.ReactElement | null {
  const text = usePluginTranslation();
  const host = usePluginHostApi();
  if (task === null || !isTaskMergeSaid(task.failure)) return null;
  return (
    <TriageReturnedCard title={task.title} said={taskMergedSentence(text, task.failure) ?? ''} mergeFailure={task.failure}
      actions={<Button variant="secondary" size="small" title={text('plugins.triage.surface.actions.openTask', 'Open the Task')}
        onPress={async () => {
          if ((await openTriageLinkedEntry(host, task.address, signal)).kind === 'opened') onOpened?.();
        }} />} />
  );
}

/**
 * The one step that ends a returned Task. A job goes on from here and a pull request may wait for the yes, so it leads; a
 * Task on its own only gets ticked off (lab stories 13, 10 and 11). Where the merge alone completes the Task, nobody is
 * asked to accept it.
 */
export function TriageTaskCompletion({ complete, acceptance, inJob, narrow }: Readonly<{
  complete: NonNullable<TriageEditTaskPlacementV1['complete']>;
  acceptance: InternalTaskDetailDataV1['acceptance'];
  inJob: boolean;
  narrow?: boolean;
}>): React.ReactElement {
  const text = usePluginTranslation();
  const accepts = acceptance?.pullRequest === undefined ? inJob : acceptance.asked === true;
  return <>
    <TriageReturnedStep narrow={narrow}>
      <Action.Control action={complete.action} controller={complete.controller} variant={accepts ? 'primary' : 'secondary'}
        title={accepts ? text('plugins.triage.tasks.returned.accept', 'Accept') : text('plugins.triage.tasks.complete', 'Mark as done')}
        disabled={complete.disabled} />
    </TriageReturnedStep>
    {complete.changed !== true ? null : <Status tone="warning"
      label={text('plugins.triage.tasks.returned.changed', 'It changed while you were reading. Look at it again first.')} />}
  </>;
}
/** Enough to judge a short result; a long one opens in place. */
const REPORT_LINES = 8;

/** What came back to a Task on its own, as the card its page opens with (lab 11-5): the agent's words, then the step. */
function TaskCameBackCard({ narrow, agentName, agentMark, earlier, said, mergeFailure, children, actions, form }: Readonly<{
  narrow: boolean;
  agentName: string | undefined;
  agentMark: React.ReactNode;
  earlier: boolean;
  said: string;
  mergeFailure?: ReturnedTaskMergeFailure | null;
  children: React.ReactNode;
  actions: React.ReactNode;
  form: React.ReactNode;
}>): React.ReactElement {
  const text = usePluginTranslation();
  return (
    <Card padding={narrow ? 'medium' : 'large'}>
      <Stack gap="medium" testID={TRIAGE_TASK_REVIEW_TEST_ID_V1}>
        <Row gap="small" align="center">
          {agentMark}
          <Text variant="label" emphasis="semiBold" value={earlier ? text('plugins.triage.tasks.earlier.title', 'Earlier result')
            : text('plugins.triage.tasks.handover.cameBack', 'What came back')} />
          {agentName === undefined ? null : <Text variant="meta" tone="secondary" value={text('plugins.triage.tasks.returned.from', 'from {agent}', { agent: agentName })} />}
        </Row>
        {children}
        {said === '' ? null : <Text variant="meta" tone="secondary" value={said} />}
        <TaskMergeUnread failure={mergeFailure} />
        {form ?? (actions === null ? null : <Row gap="small" align="center" wrap>{actions}</Row>)}
      </Stack>
    </Card>
  );
}

/**
 * Work that came back (lab 13-8): what it is, who waits for it, the result itself, then the person's step. It is what
 * the page is about now, so it stands above everything else. A report can stand here even when there is no step to take.
 */
export function TriageTaskReturned(props: Readonly<{
  review: InternalTaskDetailDataV1 | null;
  entryRef?: TriageEntryRefV1 | undefined;
  showResult?: boolean;
  mergeFailure?: ReturnedTaskMergeFailure | null;
  complete: TriageEditTaskPlacementV1['complete'];
  reviewAction?: React.ReactNode;
  /** The Agent that brought it back, once its Session is read. */
  agentName?: string | undefined;
  /** The Agent the next change will go to, if the work has changed hands. */
  changeAgentName?: string | undefined;
  /** Who accepted the latest edition; its name while known. */
  acceptedBy?: Readonly<{ you: boolean; name?: string }> | undefined;
  /** Its place in a job: who waits for it, and the phase it is the last open Task of. */
  place?: TriageJobStoryParts['place'];
  /** An agent's work can go back to it with what should change. */
  ask?: TriageAskForChangeV1;
  /** The detail is a phone's column. */
  narrow?: boolean;
  /** The Task stands on its own: what came back is the card its page opens with, under the Agent's mark. */
  own?: Readonly<{ agentMark: React.ReactNode }> | undefined;
}>): React.ReactElement | null {
  const text = usePluginTranslation();
  const host = usePluginHostApi();
  const theme = usePluginTheme();
  const own = props.review?.runLink === undefined || props.review.earlierResult?.results?.length ? props.own : undefined;
  const complete = props.complete ?? null;
  const { ask } = props;
  const sending = ask?.sending ?? null;
  const runLink = props.review?.runLink;
  const earlierResult = props.review?.earlierResult;
  const earlier = props.review?.state === 'started' && earlierResult !== undefined;
  const acceptance = earlier ? undefined : props.review?.acceptance;
  const report = earlierResult?.report?.trim();
  const words = !report ? null : own === undefined ? <TriageReturnedReport report={report} /> : <ReturnedReportWithHeadline report={report} />;
  const hasEditions = Boolean(earlierResult?.results?.length);
  const answered = hasEditions ? <TriageReturnedContent results={earlierResult?.results} entryRef={props.entryRef} runLink={runLink}>{words}</TriageReturnedContent>
    : runLink !== undefined ? <WorkerUpdateCard run={runLink} fallback={words} />
      : own !== undefined || earlier ? words ?? <Text variant="reading" value={text('plugins.triage.tasks.handover.returned', 'A result, without a report.')} />
        : words === null ? null : <Card padding="medium">{words}</Card>;
  const changesUrl = props.showResult === false ? undefined : earlierResult?.pullRequestUrl;
  // The yes stands for the edition it was given to; one that waits for its own says so instead.
  const accepted = props.showResult !== false && acceptance?.by !== undefined && acceptance.asked !== true;
  const acceptedWords = !accepted ? null : (
    <Row gap="small" align="center">
      <HappierStatusDot glyph="check" color={theme.colors.success} size={MARK_PX} />
      <Row gap="xsmall" align="center" wrap>
        <Text value={props.acceptedBy?.you === true ? text('plugins.triage.tasks.returned.acceptedYou', 'You accepted it.')
          : props.acceptedBy?.name === undefined ? text('plugins.triage.tasks.returned.accepted', 'It was accepted.')
            : text('plugins.triage.tasks.returned.acceptedBy', '{name} accepted it.', { name: props.acceptedBy.name })} />
        {changesUrl === undefined ? null : <HappierTextLinkButton presentation="inline" Text={LinkWords}
          label={text('plugins.triage.tasks.returned.seeChanges', 'See the changes')}
          labelStyle={{ lineHeight: theme.typography.caption.lineHeight, color: theme.colors.text }}
          hoverColor={theme.colors.text} focusColor={theme.colors.focus}
          onPress={() => { void host.openExternalLink(changesUrl); }} />}
      </Row>
    </Row>
  );
  const pullRequestStep = changesUrl === undefined || accepted ? null : (
    <Button variant="secondary" title={text('plugins.triage.tasks.earlier.pullRequest', 'Open pull request')}
      onPress={() => { void host.openExternalLink(changesUrl); }} />
  );
  const mergeFailure = acceptance?.pullRequest === 'open' ? props.mergeFailure : null;
  const merged = taskMergedSentence(text, mergeFailure);
  const steps = props.showResult === false ? [] : projectReturnedTaskWhereItStands(acceptance, { pullRequest: changesUrl !== undefined, mergeSaid: merged !== undefined });
  const standing = !triageStandsAsLine(steps) ? null : <><Divider /><TriageWhereItStandsLine steps={steps} narrow={props.narrow === true} bare /></>;
  const result = props.showResult === false ? null : !earlier || own !== undefined ? answered : (
    <Stack gap="small">
      <Text variant="label" value={text('plugins.triage.tasks.earlier.title', 'Earlier result')} />
      {answered}
    </Stack>
  );
  // Its own card names the Agent beside its heading.
  const returnedBy = props.agentName === undefined || own !== undefined ? undefined
    : text('plugins.triage.tasks.returned.by', '{agent} brought it back.', { agent: props.agentName });
  if (complete === null && sending === null) {
    const notSent = ask == null || ask.answer === null || ask.answer === 'changed' ? null : <Status tone="warning"
      label={text('plugins.triage.tasks.returned.notSentGone', 'It wasn’t sent, and the task no longer waits for your answer. Set it back to “{status}” to try again.',
        { status: text('plugins.triage.status.readyForReview', 'Ready for review') })} />;
    if (own !== undefined && result !== null) return (
      <Stack gap="small">
        {notSent}
        <TaskCameBackCard narrow={props.narrow === true} agentName={props.agentName} agentMark={own.agentMark} earlier={earlier} said="" form={undefined}
          actions={acceptedWords ?? <>{props.reviewAction}{pullRequestStep}</>}>{result}{standing}</TaskCameBackCard>
      </Stack>
    );
    // The accepted pull request supplies the changes. Keep the Run link for the retained report.
    const shown = !hasEditions && accepted && changesUrl !== undefined
      ? runLink === undefined ? null : <WorkerUpdateCard run={runLink} taskResult="run" />
      : result;
    return shown === null && acceptedWords === null && standing === null && pullRequestStep === null && notSent === null && props.reviewAction == null ? null : (
      <Stack gap="small" testID={TRIAGE_TASK_REVIEW_TEST_ID_V1}>
        {notSent}
        {returnedBy === undefined ? null : <Text variant="meta" tone="secondary" value={returnedBy} />}
        {acceptedWords}
        {shown}
        {standing}
        {props.reviewAction}
        {pullRequestStep}
      </Stack>
    );
  }
  const said = [
    returnedBy,
    props.place?.lastOf === undefined ? undefined
      : text('plugins.triage.tasks.returned.last', 'It’s the last one of {phase}.', { phase: props.place.lastOf }),
    merged ?? (accepted && acceptance?.pullRequest === 'open'
      ? text('plugins.triage.tasks.returned.waitsForMerge', 'It’s done once the pull request is merged.') : undefined),
    acceptance?.asked === true && acceptance.pullRequest === 'merged'
      ? text('plugins.triage.tasks.returned.merged', 'It’s merged, and still waits for your Accept.') : undefined,
    acceptance?.asked === true && acceptance.earlier === true
      ? text('plugins.triage.tasks.returned.newer', 'An earlier version was accepted. This one is new.') : undefined,
  ].filter(part => part !== undefined).join(' ');
  const asking = ask !== undefined && (sending !== null || (ask.offered && !accepted)) ? ask : null;
  const shown = sending ?? { waits: props.place?.waits, said, mergeFailure, result: <>{result}{standing}</> };
  const form = asking?.open !== true ? undefined
    : <TriageAskForChange ask={asking} agentName={earlier ? props.changeAgentName : props.agentName} narrow={props.narrow} onSend={() => { void asking.send(shown); }} />;
  const completion = complete === null ? null : <TriageTaskCompletion complete={complete} acceptance={acceptance} inJob={props.place != null}
    narrow={asking !== null && props.narrow === true} />;
  // An accepted Task ends with its merge. Where that merge doesn't count, the person ends it.
  const actions = asking?.busy === true ? null
    : accepted ? <>{acceptedWords}{merged === undefined ? null : completion}</> : complete === null ? null : <>
        {completion}
        {props.reviewAction}
        {asking === null ? null : <TriageReturnedStep narrow={completion !== null && props.narrow}>
          <Button variant="secondary" title={text('plugins.triage.tasks.returned.askChange', 'Ask for a change')} disabled={complete.disabled}
            onPress={asking.start} />
        </TriageReturnedStep>}
        {pullRequestStep === null ? null : <TriageReturnedStep narrow={asking !== null && props.narrow} below>{pullRequestStep}</TriageReturnedStep>}
      </>;
  if (own !== undefined) return <TaskCameBackCard narrow={props.narrow === true} agentName={props.agentName} agentMark={own.agentMark} earlier={earlier} said={shown.said} mergeFailure={shown.mergeFailure} form={form} actions={actions}>{shown.result}</TaskCameBackCard>;
  return <TriageReturnedCard waits={shown.waits} said={shown.said} mergeFailure={shown.mergeFailure} form={form} actions={actions}>{shown.result}</TriageReturnedCard>;
}
