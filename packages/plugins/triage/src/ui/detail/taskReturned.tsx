import * as React from 'react';
import {
  Action,
  Card,
  ContentPreview,
  Row,
  Stack,
  Surface,
  Text,
  usePluginTranslation,
  WorkerUpdateCard,
} from '@happier-dev/plugin-ui';
import { PieceMark } from '@happier-dev/plugin-ui/components';
import type { InternalTaskDetailDataV1 } from '../../internalTasks/detailData.js';
import type { TriageJobStoryParts } from './job/useJobStory.js';
import type { TriageEditTaskPlacementV1 } from './taskFields.js';

export const TRIAGE_TASK_REVIEW_TEST_ID_V1 = 'triage-task-review';
const MARK_PX = 16;
/** Enough to judge a short result; a long one opens in place. */
const REPORT_LINES = 8;

/**
 * Work that came back (lab 13-8): what it is, who waits for it, the result itself, then the person's step. It is what
 * the page is about now, so it stands above everything else. Without a step to take only the Run's own report stands here.
 */
export function TriageTaskReturned(props: Readonly<{
  review: InternalTaskDetailDataV1 | null;
  complete: TriageEditTaskPlacementV1['complete'];
  /** The Agent that brought it back, once its Session is read. */
  agentName?: string | undefined;
  /** Its place in a job: who waits for it, and the phase it is the last open Task of. */
  place?: TriageJobStoryParts['place'];
}>): React.ReactElement | null {
  const text = usePluginTranslation();
  const complete = props.complete ?? null;
  const runLink = props.review?.runLink;
  const earlierResult = props.review?.earlierResult;
  const report = earlierResult?.report?.trim();
  const added = earlierResult?.addedAtSave !== true ? null : (
    <Text variant="meta" tone="muted" value={text('plugins.triage.tasks.review.addedAtSave', 'Result added when this was saved as a task')} />
  );
  const answer = runLink !== undefined ? <WorkerUpdateCard run={runLink} /> : complete === null || !report ? null : (
    <Card padding="medium">
      <ContentPreview lines={REPORT_LINES}
        showMoreLabel={text('happier.plugin-ui.returnedAnswer.showMore', 'Show more')}
        showLessLabel={text('happier.plugin-ui.returnedAnswer.showLess', 'Show less')}>
        <Text variant="reading" value={report} />
      </ContentPreview>
    </Card>
  );
  const result = answer === null && added === null ? null : <>{answer}{added}</>;
  // A job goes on from here, so the yes leads; a Task on its own only gets ticked off (lab stories 13 and 11).
  const inJob = props.place != null;
  if (complete === null) return result === null ? null : <Stack gap="small" testID={TRIAGE_TASK_REVIEW_TEST_ID_V1}>{result}</Stack>;
  const said = [
    props.agentName === undefined ? undefined
      : text('plugins.triage.tasks.returned.by', '{agent} brought it back.', { agent: props.agentName }),
    props.place?.lastOf === undefined ? undefined
      : text('plugins.triage.tasks.returned.last', 'It’s the last one of {phase}.', { phase: props.place.lastOf }),
  ].filter(part => part !== undefined).join(' ');
  return (
    <Surface tone="inset" padding="medium">
      <Stack gap="medium" testID={TRIAGE_TASK_REVIEW_TEST_ID_V1}>
        <Stack gap="xsmall">
          <Row gap="small" align="center">
            <PieceMark state="ready_for_review" size={MARK_PX} />
            <Stack grow><Text variant="label" emphasis="semiBold" value={text('plugins.triage.status.readyForReview', 'Ready for review')} /></Stack>
            {props.place?.waits === undefined ? null : <Text variant="meta" tone="secondary" value={props.place.waits} />}
          </Row>
          {said === '' ? null : <Text variant="meta" tone="secondary" value={said} />}
        </Stack>
        {result}
        <Row gap="small" align="center" wrap>
          <Action.Control action={complete.action} controller={complete.controller} variant={inJob ? 'primary' : 'secondary'}
            title={inJob ? text('plugins.triage.tasks.returned.accept', 'Accept') : text('plugins.triage.tasks.complete', 'Mark as done')}
            disabled={complete.disabled} />
        </Row>
      </Stack>
    </Surface>
  );
}
