import * as React from 'react';
import { Button, Collection, Icon, Row, Stack, Text, useHappierCollection, type CollectionAnatomy } from '@happier-dev/plugin-ui';
import { HappierFilterChip, PieceMark } from '@happier-dev/plugin-ui/components';
import type { TriageJobModel, TriageJobPiece, TriageJobTask } from './jobModel.js';
import type { TriageJobDoer, TriageJobWords } from './jobWords.js';
import { TriageSourceMark } from '../../list/sourceMark.js';
import { usePublishedTriageDesignation } from '../../list/rowBylinePublication.js';

export const TRIAGE_JOB_ROW_MARK_PX = 16;
/** The mark stands on the page's own edge, in the middle of its row's two lines. */
export const TRIAGE_JOB_ROW_MARK = Object.freeze({ widthPx: TRIAGE_JOB_ROW_MARK_PX, heightPx: TRIAGE_JOB_ROW_MARK_PX });

type RowsProps = Readonly<{
  model: TriageJobModel;
  words: TriageJobWords;
  /** Who does it: a face or an Agent's mark. */
  renderWho: (piece: TriageJobPiece) => React.ReactNode;
  /** The same by name, once it is read. */
  doerOf?: (piece: TriageJobPiece) => TriageJobDoer | undefined;
}>;

/** What a Task that waits for the person offers in its row or on its card: its own page, where the answer is given. */
export function TriageJobPieceStep(props: Readonly<{ piece: TriageJobPiece; words: TriageJobWords; onOpen: (task: TriageJobTask) => void }>): React.ReactElement | null {
  const { piece, words: { text }, onOpen } = props;
  const title = piece.group === 'ready_for_review' ? text('plugins.triage.tasks.returned.look', 'Look at it')
    : piece.group === 'needs_you' ? text('plugins.triage.tasks.job.answer', 'Answer') : null;
  return title === null ? null : <Button size="small" variant="secondary" title={title} accessibilityLabel={`${title}, ${piece.title}`} onPress={() => onOpen(piece)} />;
}

const LINE = Object.freeze({ flexShrink: 1, minWidth: 0 });
const OUTSIDE_MARK = Object.freeze({ flexShrink: 0 });

export type TriageJobPieceRow = TriageJobPiece & Readonly<{ designation?: string }>;

export function useTriageJobPieceRow(piece: TriageJobPieceRow): TriageJobPieceRow {
  const designation = usePublishedTriageDesignation(piece.outsideRef);
  return React.useMemo(() => designation === null ? piece : { ...piece, designation }, [designation, piece]);
}

export function TriageJobOutsideMark({ task, designation, followed }: Readonly<{
  task: TriageJobTask; designation?: string; followed: boolean;
}>): React.ReactElement | null {
  if (task.outsideRef === undefined || designation === undefined) return null;
  return <Row gap="xsmall" align="center" style={OUTSIDE_MARK}>
    <TriageSourceMark source={task.outsideRef.source} pixelSize={13} />
    <Text variant="meta" tone="secondary" value={followed ? `${designation} ·` : designation} />
  </Row>;
}

/** A Task of a job in every list of its page and on its Board: its mark and title, and under them who does it and why it stands there. */
export function useTriageJobPieceAnatomy({ model, words, renderWho, doerOf, onOpen }: RowsProps & Readonly<{ onOpen: (task: TriageJobTask) => void }>): CollectionAnatomy<TriageJobPieceRow> {
  const { text } = words;
  const phases = React.useMemo(() => new Map(model.phases.map(phase => [phase.key, phase.task?.title])), [model]);
  return React.useMemo(() => {
    const line = (piece: TriageJobPiece) => [phases.get(piece.phaseKey), words.pieceLine(piece, doerOf?.(piece))]
      .filter(part => part !== undefined && part !== '').join(' · ');
    const facts = (piece: TriageJobPieceRow, lines: number) => {
      const who = renderWho(piece);
      const said = line(piece);
      return who === null && said === '' && piece.designation === undefined ? null : (
        <Row gap="small" align="center" style={LINE}>
          {who}
          <TriageJobOutsideMark task={piece} designation={piece.designation} followed={said !== ''} />
          {said === '' ? null : <Stack style={LINE}><Text variant="meta" tone="secondary" value={said} numberOfLines={lines} /></Stack>}
        </Row>
      );
    };
    return {
      glyph: piece => <PieceMark state={piece.group} size={TRIAGE_JOB_ROW_MARK_PX} />,
      glyphPicture: TRIAGE_JOB_ROW_MARK,
      columnTitles: { title: text('plugins.triage.tasks.job.task', 'Task') },
      title: piece => piece.title,
      titleQuiet: piece => piece.group === 'waiting' || piece.group === 'done' || piece.group === 'canceled',
      byline: piece => facts(piece, 1),
      card: { dense: true, emptyNarrow: true, facts: piece => facts(piece, 2), footer: { heightAtNormalText: 28,
        render: piece => piece.group === 'ready_for_review' || piece.group === 'needs_you' ? <TriageJobPieceStep piece={piece} words={words} onOpen={onOpen} /> : null } },
      needsYou: piece => piece.group === 'needs_you' ? { unopened: true } : null,
      accessibilityLabel: piece => [piece.title, piece.designation, words.group[piece.group], line(piece)].filter(Boolean).join(', '),
    };
  }, [doerOf, onOpen, phases, renderWho, text, words]);
}

/** Some Tasks of a job, named once above them, with the rest one press away. */
export function TriageJobRows(props: RowsProps & Readonly<{
  title: string;
  total: number;
  pieces: readonly TriageJobPiece[];
  /** Said at the end of the line that names them. */
  note?: string | undefined;
  onOpen: (task: TriageJobTask) => void;
  onSeeAll?: () => void;
}>): React.ReactElement {
  const { pieces, onOpen, words } = props;
  const collection = useHappierCollection<TriageJobPieceRow>({
    items: pieces, keyOf: piece => piece.key, openKey: null, expandable: false,
    onOpenChange: key => {
      const piece = pieces.find(candidate => candidate.key === key);
      if (piece !== undefined) onOpen(piece);
    },
  });
  return (
    <Stack gap="xsmall">
      <Row gap="small" align="baseline">
        <Text variant="label" emphasis="semiBold" value={props.title} />
        <Text variant="label" tone="secondary" value={String(props.total)} />
        {props.note === undefined ? null : <Stack grow align="flex-end"><Text variant="meta" tone="secondary" value={props.note} /></Stack>}
      </Row>
      <Collection model={collection} anatomy={useTriageJobPieceAnatomy(props)} useRowItem={useTriageJobPieceRow} accessibilityLabel={props.title}
        presentation="list" scroll="page" detail="none" withinSection minListWidth={280} minDetailWidth={320} preferredListRatio={1} />
      {props.onSeeAll === undefined ? null
        : <TriageJobQuietRow title={words.text('plugins.triage.tasks.job.seeAll', 'See all {count}', { count: props.total })} onPress={props.onSeeAll} />}
    </Stack>
  );
}

const QUIET_ROW = Object.freeze({ borderColor: 'transparent', paddingHorizontal: 0, alignSelf: 'flex-start' as const });
/** Under a Board's cards the step stands on the edge of their words, as the cards' own column and card insets set it. */
const QUIET_ROW_UNDER_CARDS = Object.freeze({ ...QUIET_ROW, paddingHorizontal: 21 });

/** One quiet step under a job's rows, on their edge: add one, or see the rest. */
export function TriageJobQuietRow(props: Readonly<{ title: string; add?: boolean; underCards?: boolean; mark?: React.ReactNode; onPress: () => void }>): React.ReactElement {
  return (
    <HappierFilterChip gap={10} accessibilityRole="button" accessibilityLabel={props.title} onPress={props.onPress}
      style={props.underCards === true ? QUIET_ROW_UNDER_CARDS : QUIET_ROW}>
      {props.mark}
      {props.add === true ? <Icon name="add" size="small" tone="secondary" /> : null}
      <Text variant="body" tone="secondary" value={props.title} />
    </HappierFilterChip>
  );
}
