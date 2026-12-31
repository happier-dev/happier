import * as React from 'react';
import {
  Action,
  Button,
  Card,
  ContentPreview,
  HappierStatusDot,
  HappierText,
  HappierTextLinkButton,
  Markdown,
  Row,
  Stack,
  Status,
  Surface,
  Text,
  usePluginHostApi,
  usePluginTheme,
  usePluginTranslation,
  WorkerUpdateCard,
} from '@happier-dev/plugin-ui';
import { PieceMark } from '@happier-dev/plugin-ui/components';
import type { TriageEntryRefV1 } from '@happier-dev/triage-protocol/v1';
import type { InternalTaskDetailDataV1 } from '../../internalTasks/detailData.js';
import type { TriageJobStoryParts } from './job/useJobStory.js';
import { TriageReturnedStep } from './returnedStep.js';
import { TriageAskForChange, type TriageAskForChangeV1 } from './taskAskChange.js';
import type { TriageEditTaskPlacementV1 } from './taskFields.js';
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
function TaskCameBackCard({ agentName, agentMark, said, mergeFailure, children, actions, form }: Readonly<{
  agentName: string | undefined;
  agentMark: React.ReactNode;
  said: string;
  mergeFailure?: ReturnedTaskMergeFailure | null;
  children: React.ReactNode;
  actions: React.ReactNode;
  form: React.ReactNode;
}>): React.ReactElement {
  const text = usePluginTranslation();
  return (
    <Card padding="large">
      <Stack gap="medium" testID={TRIAGE_TASK_REVIEW_TEST_ID_V1}>
        <Row gap="small" align="center">
          {agentMark}
          <Text variant="label" emphasis="semiBold" value={text('plugins.triage.tasks.handover.cameBack', 'What came back')} />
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
  showResult?: boolean;
  mergeFailure?: ReturnedTaskMergeFailure | null;
  complete: TriageEditTaskPlacementV1['complete'];
  /** The Agent that brought it back, once its Session is read. */
  agentName?: string | undefined;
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
  // A Run's own report comes as a card, so nothing frames it a second time.
  const own = props.review?.runLink === undefined ? props.own : undefined;
  const complete = props.complete ?? null;
  const { ask } = props;
  const sending = ask?.sending ?? null;
  const runLink = props.review?.runLink;
  const earlierResult = props.review?.earlierResult;
  const acceptance = props.review?.acceptance;
  const report = earlierResult?.report?.trim();
  const words = !report ? null : <TriageReturnedReport report={report} />;
  const answered = runLink !== undefined ? <WorkerUpdateCard run={runLink} />
    : own !== undefined ? words ?? <Text variant="reading" value={text('plugins.triage.tasks.handover.returned', 'A result, without a report.')} />
      : words === null ? null : <Card padding="medium">{words}</Card>;
  const result = props.showResult === false ? null : answered;
  const changesUrl = earlierResult?.pullRequestUrl;
  // The yes stands for the edition it was given to; one that waits for its own says so instead.
  const accepted = props.acceptedBy === undefined || acceptance?.by === undefined || acceptance.asked === true ? null : (
    <Row gap="small" align="center">
      <HappierStatusDot glyph="check" color={theme.colors.success} size={MARK_PX} />
      <Row gap="xsmall" align="center" wrap>
        <Text value={props.acceptedBy.you ? text('plugins.triage.tasks.returned.acceptedYou', 'You accepted it.')
          : props.acceptedBy.name === undefined ? text('plugins.triage.tasks.returned.accepted', 'It was accepted.')
            : text('plugins.triage.tasks.returned.acceptedBy', '{name} accepted it.', { name: props.acceptedBy.name })} />
        {changesUrl === undefined ? null : <HappierTextLinkButton presentation="inline" Text={LinkWords}
          label={text('plugins.triage.tasks.returned.seeChanges', 'See the changes')}
          labelStyle={{ lineHeight: theme.typography.caption.lineHeight, color: theme.colors.text }}
          hoverColor={theme.colors.text} focusColor={theme.colors.focus}
          onPress={() => { void host.openExternalLink(changesUrl); }} />}
      </Row>
    </Row>
  );
  const pullRequestStep = changesUrl === undefined || accepted !== null ? null : (
    <Button variant="secondary" title={text('plugins.triage.tasks.earlier.pullRequest', 'Open pull request')}
      onPress={() => { void host.openExternalLink(changesUrl); }} />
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
        <TaskCameBackCard agentName={props.agentName} agentMark={own.agentMark} said="" form={undefined}
          actions={accepted ?? pullRequestStep}>{result}</TaskCameBackCard>
      </Stack>
    );
    // The link leads to the result; without one, this is the only place to read it.
    const shown = accepted !== null && changesUrl !== undefined ? null : result;
    return shown === null && accepted === null && notSent === null ? null : (
      <Stack gap="small" testID={TRIAGE_TASK_REVIEW_TEST_ID_V1}>
        {notSent}
        {returnedBy === undefined ? null : <Text variant="meta" tone="secondary" value={returnedBy} />}
        {accepted}
        {shown}
      </Stack>
    );
  }
  const pullRequest = acceptance?.pullRequest;
  const mergeFailure = pullRequest === 'open' ? props.mergeFailure : null;
  const merged = taskMergedSentence(text, mergeFailure);
  const said = [
    returnedBy,
    props.place?.lastOf === undefined ? undefined
      : text('plugins.triage.tasks.returned.last', 'It’s the last one of {phase}.', { phase: props.place.lastOf }),
    merged ?? (accepted !== null && pullRequest === 'open'
      ? text('plugins.triage.tasks.returned.waitsForMerge', 'It’s done once the pull request is merged.') : undefined),
    acceptance?.asked === true && pullRequest === 'merged'
      ? text('plugins.triage.tasks.returned.merged', 'It’s merged, and still waits for your Accept.') : undefined,
    acceptance?.asked === true && acceptance.earlier === true
      ? text('plugins.triage.tasks.returned.newer', 'An earlier version was accepted. This one is new.') : undefined,
  ].filter(part => part !== undefined).join(' ');
  const asking = ask !== undefined && (sending !== null || (ask.offered && accepted === null)) ? ask : null;
  const shown = sending ?? { waits: props.place?.waits, said, mergeFailure, result };
  const form = asking?.open !== true ? undefined
    : <TriageAskForChange ask={asking} agentName={props.agentName} narrow={props.narrow} onSend={() => { void asking.send(shown); }} />;
  const completion = complete === null ? null : <TriageTaskCompletion complete={complete} acceptance={acceptance} inJob={props.place != null}
    narrow={asking !== null && props.narrow === true} />;
  // An accepted Task ends with its merge. Where that merge doesn't count, the person ends it.
  const actions = accepted !== null ? <>{accepted}{merged === undefined ? null : completion}</> : complete === null ? null : <>
        {completion}
        {asking === null ? null : <TriageReturnedStep narrow={props.narrow}>
          <Button variant="secondary" title={text('plugins.triage.tasks.returned.askChange', 'Ask for a change')} disabled={complete.disabled}
            onPress={asking.start} />
        </TriageReturnedStep>}
        {own === undefined || pullRequestStep === null ? null : <TriageReturnedStep narrow={props.narrow}>{pullRequestStep}</TriageReturnedStep>}
      </>;
  if (own !== undefined) return <TaskCameBackCard agentName={props.agentName} agentMark={own.agentMark} said={shown.said} mergeFailure={shown.mergeFailure} form={form} actions={actions}>{shown.result}</TaskCameBackCard>;
  return <TriageReturnedCard waits={shown.waits} said={shown.said} mergeFailure={shown.mergeFailure} form={form} actions={actions}>{shown.result}</TriageReturnedCard>;
}
