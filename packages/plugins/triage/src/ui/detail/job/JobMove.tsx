import * as React from 'react';
import { Button, FlowSheet, Icon, IconButton, Item, ModalCardFooterActions, Row, Stack, TaskStatusGlyph, Text, usePluginTheme } from '@happier-dev/plugin-ui';
import { HappierBanner } from '@happier-dev/plugin-ui/components';
import type { PluginTranslate } from '@happier-dev/plugin-ui';
import type { TriageJobModel, TriageJobPiece, TriageJobTask } from './jobModel.js';
import { triageJobPhaseTally } from './jobWords.js';

export const TRIAGE_JOB_MOVE_TEST_ID_V1 = 'triage-job-move';

/** What a change of the job's shape did, said where it happened, with the way back. */
export function TriageJobChangeNotice(props: Readonly<{
  text: PluginTranslate; title: string; detail: string; undoing: boolean; onUndo: () => void; onClose: () => void;
}>): React.ReactElement {
  const { text } = props;
  const theme = usePluginTheme();
  // The approved design draws a plain card without a mark, its way back beside the words on a phone too.
  return <HappierBanner tone="secondary" theme={theme} backgroundColor={theme.colors.surface} title={props.title} titleContent={
    <Row gap="small" align="center">
      <Stack grow gap="none">
        <Text variant="label" value={props.title} />
        <Text variant="meta" tone="secondary" value={props.detail} />
      </Stack>
      <Row gap="xsmall" align="center">
        <Button size="small" variant="secondary" title={text('plugins.triage.tasks.job.undo', 'Undo')} busy={props.undoing} disabled={props.undoing} onPress={props.onUndo} />
        <IconButton icon={<Icon name="close" tone="secondary" size="small" />} accessibilityLabel={text('plugins.triage.tasks.job.close', 'Close')} onPress={props.onClose} />
      </Row>
    </Row>} />;
}

/** Whether this Task can stand anywhere else in its job. */
export function canMoveTriageJobPiece(job: TriageJobModel, piece: TriageJobPiece): boolean {
  return piece.phaseKey !== job.root.key || job.phases.some(phase => phase.task !== null);
}

export type TriageJobMoveSelection = Readonly<{ job: TriageJobModel; piece: TriageJobPiece }>;

/** The job's phases with the one the Task stands in marked, and the job itself last. One press moves it. */
export function TriageJobMoveWindow(props: Readonly<{
  selection: TriageJobMoveSelection | null;
  text: PluginTranslate;
  onMove: (selection: TriageJobMoveSelection, to: TriageJobTask, place: string) => void;
  onClose: () => void;
}>): React.ReactElement {
  const { selection, text } = props;
  // The window keeps its words while it leaves.
  const [shown, setShown] = React.useState(selection);
  if (selection !== null && selection !== shown) setShown(selection);
  const job = shown?.job;
  const row = (to: TriageJobTask, title: string, icon: React.ReactNode, subtitle?: string) => {
    const current = shown?.piece.phaseKey === to.key;
    return <Item key={to.key} title={title} icon={icon} {...(subtitle === undefined ? {} : { subtitle })}
      {...(current ? { selected: true, accessory: <Icon name="check" size="small" /> } : {})}
      onPress={() => { if (current || shown === null) props.onClose(); else props.onMove(shown, to, title); }} />;
  };
  return (
    <FlowSheet open={selection !== null} onOpenChange={open => { if (!open) props.onClose(); }} testID={TRIAGE_JOB_MOVE_TEST_ID_V1}
      title={text('plugins.triage.tasks.job.moveTitle', 'Move to another phase')} {...(shown === null ? {} : { subtitle: shown.piece.title })}
      footer={<ModalCardFooterActions cancel={{ onPress: props.onClose }} />}>
      <Stack gap="none">
        {job?.phases.map(phase => phase.task === null ? null : row(phase.task, phase.task.title,
          <TaskStatusGlyph category={triageJobPhaseTally(phase.pieces, job.complete).status} />))}
        {job === undefined ? null : row(job.root, text('plugins.triage.tasks.job.outsidePhases', 'No phase'), <Stack style={NO_MARK_STYLE}>{null}</Stack>,
          text('plugins.triage.tasks.job.directly', 'Directly in the job'))}
      </Stack>
    </FlowSheet>
  );
}

/** "No phase" has no mark of its own and keeps the names in one line. */
const NO_MARK_STYLE = Object.freeze({ width: 16 });
