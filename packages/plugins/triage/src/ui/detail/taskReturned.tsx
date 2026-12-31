import * as React from 'react';
import {
  Action,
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
import type { InternalTaskDetailDataV1 } from '../../internalTasks/detailData.js';
import type { TriageJobStoryParts } from './job/useJobStory.js';
import type { TriageEditTaskPlacementV1 } from './taskFields.js';
import type { ReturnedTaskMergeFailure } from './useReturnedTaskMerge.js';

export const TRIAGE_TASK_REVIEW_TEST_ID_V1 = 'triage-task-review';
const MARK_PX = 16;
/** A link in the sentence's own size, one weight up. */
function LinkWords(props: Pick<React.ComponentProps<typeof HappierText>, 'children' | 'style'>) {
  return <HappierText variant="meta" emphasis="semiBold" {...props} />;
}

/** Work that came back, as one grey card (lab 13-8): the Task's own page and the page of its phase draw it the same way. */
export function TriageReturnedCard(props: Readonly<{
  /** The Task's name, where the card doesn't stand on the Task's own page. */
  title?: string;
  waits?: string | undefined;
  said: string;
  children?: React.ReactNode;
  actions: React.ReactNode;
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
        </Stack>
        {props.children}
        <Row gap="small" align="center" wrap>{props.actions}</Row>
      </Stack>
    </Surface>
  );
}
/**
 * The one step that ends a returned Task. A job goes on from here and a pull request may wait for the yes, so it leads; a
 * Task on its own only gets ticked off (lab stories 13, 10 and 11). Where the merge alone completes the Task, nobody is
 * asked to accept it.
 */
export function TriageTaskCompletion({ complete, acceptance, inJob }: Readonly<{
  complete: NonNullable<TriageEditTaskPlacementV1['complete']>;
  acceptance: InternalTaskDetailDataV1['acceptance'];
  inJob: boolean;
}>): React.ReactElement {
  const text = usePluginTranslation();
  const accepts = acceptance?.pullRequest === undefined ? inJob : acceptance.asked === true;
  return <>
    <Action.Control action={complete.action} controller={complete.controller} variant={accepts ? 'primary' : 'secondary'}
      title={accepts ? text('plugins.triage.tasks.returned.accept', 'Accept') : text('plugins.triage.tasks.complete', 'Mark as done')}
      disabled={complete.disabled} />
    {complete.changed !== true ? null : <Status tone="warning"
      label={text('plugins.triage.tasks.returned.changed', 'It changed while you were reading. Look at it again first.')} />}
  </>;
}
/** Enough to judge a short result; a long one opens in place. */
const REPORT_LINES = 8;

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
}>): React.ReactElement | null {
  const text = usePluginTranslation();
  const host = usePluginHostApi();
  const theme = usePluginTheme();
  const complete = props.complete ?? null;
  const runLink = props.review?.runLink;
  const earlierResult = props.review?.earlierResult;
  const acceptance = props.review?.acceptance;
  const report = earlierResult?.report?.trim();
  const added = earlierResult?.addedAtSave !== true ? null : (
    <Text variant="meta" tone="muted" value={text('plugins.triage.tasks.review.addedAtSave', 'Result added when this was saved as a task')} />
  );
  const answer = runLink !== undefined ? <WorkerUpdateCard run={runLink} /> : !report ? null : (
    <Card padding="medium">
      <ContentPreview lines={REPORT_LINES}
        showMoreLabel={text('happier.plugin-ui.returnedAnswer.showMore', 'Show more')}
        showLessLabel={text('happier.plugin-ui.returnedAnswer.showLess', 'Show less')}>
        <Markdown value={report} />
      </ContentPreview>
    </Card>
  );
  const result = props.showResult === false || (answer === null && added === null) ? null : <>{answer}{added}</>;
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
  const returnedBy = props.agentName === undefined ? undefined
    : text('plugins.triage.tasks.returned.by', '{agent} brought it back.', { agent: props.agentName });
  if (complete === null) {
    // The link leads to the result; without one, this is the only place to read it.
    const shown = accepted !== null && changesUrl !== undefined ? null : result;
    return shown === null && accepted === null ? null : (
      <Stack gap="small" testID={TRIAGE_TASK_REVIEW_TEST_ID_V1}>
        {returnedBy === undefined ? null : <Text variant="meta" tone="secondary" value={returnedBy} />}
        {accepted}
        {shown}
      </Stack>
    );
  }
  const pullRequest = acceptance?.pullRequest;
  const said = [
    returnedBy,
    props.place?.lastOf === undefined ? undefined
      : text('plugins.triage.tasks.returned.last', 'It’s the last one of {phase}.', { phase: props.place.lastOf }),
    accepted !== null && pullRequest === 'open'
      ? text('plugins.triage.tasks.returned.waitsForMerge', 'It’s done once the pull request is merged.') : undefined,
    acceptance?.asked === true && pullRequest === 'merged'
      ? text('plugins.triage.tasks.returned.merged', 'It’s merged, and still waits for your Accept.') : undefined,
    acceptance?.asked === true && acceptance.earlier === true
      ? text('plugins.triage.tasks.returned.newer', 'An earlier version was accepted. This one is new.') : undefined,
  ].filter(part => part !== undefined).join(' ');
  return (
    <TriageReturnedCard waits={props.place?.waits} said={said} actions={accepted
      ?? <TriageTaskCompletion complete={complete} acceptance={acceptance} inJob={props.place != null} />}>{result}</TriageReturnedCard>
  );
}
