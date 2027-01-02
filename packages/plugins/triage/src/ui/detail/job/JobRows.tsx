import * as React from 'react';
import { Button, Collection, Icon, Row, Spinner, Stack, Text, useHappierCollection, usePluginTheme, type CollectionAnatomy } from '@happier-dev/plugin-ui';
import { HappierFilterChip, PieceMark } from '@happier-dev/plugin-ui/components';
import { isShortTriageJob, triageJobGroupMark, type TriageJobModel, type TriageJobPiece, type TriageJobTask } from './jobModel.js';
import type { TriageJobDoer, TriageJobWords } from './jobWords.js';
import type { TriageJobTracker } from './JobTracker.js';
import { TriageSourceMark } from '../../list/sourceMark.js';
import { useTriageJobIssue, type TriageJobIssue } from './jobIssues.js';

export const TRIAGE_JOB_ROW_MARK_PX = 16;
/** The mark stands on the page's own edge, in the middle of its row's two lines. */
/** A Task's mark in front of its name. A few Tasks turn while somebody works on them (lab 3); a large job stays still (lab 13). */
export function TriageJobPieceMark({ model, piece }: Readonly<{ model: TriageJobModel; piece: TriageJobPiece }>): React.ReactElement {
  return piece.group === 'working' && isShortTriageJob(model) ? <Spinner size={TRIAGE_JOB_ROW_MARK_PX} variant="work" />
    : <PieceMark state={triageJobGroupMark(piece.group)} size={TRIAGE_JOB_ROW_MARK_PX} />;
}

export const TRIAGE_JOB_ROW_MARK = Object.freeze({ widthPx: TRIAGE_JOB_ROW_MARK_PX, heightPx: TRIAGE_JOB_ROW_MARK_PX });

type RowsProps = Readonly<{
  model: TriageJobModel;
  words: TriageJobWords;
  /** Who does it: a face or an Agent's mark. */
  renderWho: (piece: TriageJobPiece) => React.ReactNode;
  /** The same by name, once it is read. */
  doerOf?: (piece: TriageJobPiece) => TriageJobDoer | undefined;
  /** The whole job goes to a tracker: each Task names its issue beside its title. */
  tracker?: TriageJobTracker | null;
}>;

/** What a Task that waits for the person offers in its row or on its card: its own page, where the answer is given. */
export function TriageJobPieceStep(props: Readonly<{ piece: TriageJobPiece; words: TriageJobWords; onOpen: (task: TriageJobTask) => void }>): React.ReactElement | null {
  const { piece, words: { text }, onOpen } = props;
  const title = piece.group === 'ready_for_review' ? text('plugins.triage.tasks.returned.look', 'Look at it')
    : piece.group === 'needs_you' ? text('plugins.triage.tasks.job.answer', 'Answer') : null;
  return title === null ? null : <Button size="small" variant="secondary" title={title} accessibilityLabel={`${title}, ${piece.title}`} onPress={() => onOpen(piece)} />;
}

const LINE = Object.freeze({ flexShrink: 1, minWidth: 0 });
const MAKING_STYLE = Object.freeze({ width: 42, height: 8, borderRadius: 4, alignSelf: 'center' as const });
const OUTSIDE_MARK = Object.freeze({ flexShrink: 0 });

export type TriageJobPieceRow = TriageJobPiece & Readonly<{ issue?: TriageJobIssue }>;

export function useTriageJobPieceRow(piece: TriageJobPieceRow): TriageJobPieceRow {
  const issue = useTriageJobIssue(piece);
  return React.useMemo(() => issue === undefined ? piece : { ...piece, issue }, [issue, piece]);
}

export function TriageJobOutsideMark({ issue, followed }: Readonly<{
  issue?: TriageJobIssue; followed: boolean;
}>): React.ReactElement | null {
  if (issue === undefined) return null;
  const { source, designation } = issue;
  return <Row gap="xsmall" align="center" style={OUTSIDE_MARK} testID="triage-job-issue">
    <TriageSourceMark source={source} pixelSize={13} />
    <Text variant="meta" tone="secondary" value={designation === undefined ? '\u00a0' : followed ? `${designation} ·` : designation} />
  </Row>;
}

/** The job's own tracker has this issue: its number stands behind the title, so the line under it leaves it out. */
function isTrackerIssue(piece: TriageJobPieceRow, tracker: TriageJobTracker): boolean {
  return piece.issue?.source.pluginId === tracker.copy.pluginId;
}

/** A part's issue, or what stands in its place until there is one. */
function TriageJobPieceIssue({ piece, tracker, words: { text } }: Readonly<{ piece: TriageJobPieceRow; tracker: TriageJobTracker; words: TriageJobWords }>): React.ReactElement | null {
  const theme = usePluginTheme();
  const issue = tracker.issues.get(piece.ref.entryId);
  const number = (isTrackerIssue(piece, tracker) ? piece.issue?.designation : undefined) ?? (issue?.kind === 'made' ? issue.number : undefined);
  return number !== undefined ? <Text variant="code" tone="secondary" value={number} />
    : issue?.kind === 'making' ? <Stack style={{ ...MAKING_STYLE, backgroundColor: theme.colors.control }} />
    : issue?.kind === 'missing' ? <Text variant="meta" emphasis="medium" tone="danger" value={text('plugins.triage.tasks.job.tracker.noIssue', 'No issue')} />
    : issue?.kind === 'unknown' ? <Text variant="meta" emphasis="medium" tone="secondary" value={text('plugins.triage.tasks.job.tracker.noAnswer', 'No answer')} />
    : null;
}

/** A Task of a job in every list of its page and on its Board: its mark and title, and under them who does it and why it stands there. */
export function useTriageJobPieceAnatomy({ model, words, renderWho, doerOf, tracker = null, onOpen }: RowsProps & Readonly<{ onOpen: (task: TriageJobTask) => void }>): CollectionAnatomy<TriageJobPieceRow> {
  const { text } = words;
  const phases = React.useMemo(() => new Map(model.phases.map(phase => [phase.key, phase.task?.title])), [model]);
  return React.useMemo(() => {
    const line = (piece: TriageJobPiece, includeStatus = true) => [phases.get(piece.phaseKey), words.pieceLine(piece, doerOf?.(piece), includeStatus)]
      .filter(part => part !== undefined && part !== '').join(' · ');
    const facts = (piece: TriageJobPieceRow, lines: number) => {
      const who = renderWho(piece);
      const said = line(piece);
      const outside = tracker !== null && isTrackerIssue(piece, tracker) ? undefined : piece.issue;
      return who === null && said === '' && outside === undefined ? null : (
        <Row gap="small" align="center" style={LINE}>
          {who}
          <TriageJobOutsideMark issue={outside} followed={said !== ''} />
          {said === '' ? null : <Stack style={LINE}><Text variant="meta" tone="secondary" value={said} numberOfLines={lines} /></Stack>}
        </Row>
      );
    };
    return {
      glyph: piece => <TriageJobPieceMark model={model} piece={piece} />,
      glyphPicture: TRIAGE_JOB_ROW_MARK,
      columnTitles: { title: text('plugins.triage.tasks.job.task', 'Task') },
      title: piece => piece.title,
      titleQuiet: piece => triageJobGroupMark(piece.group) === 'waiting' || piece.group === 'done' || piece.group === 'canceled',
      ...(tracker === null ? {} : {
        titleSuffix: (piece: TriageJobPieceRow) => <TriageJobPieceIssue piece={piece} tracker={tracker} words={words} />,
        titleSuffixOnTitleLine: () => true,
      }),
      byline: piece => facts(piece, 1),
      card: { dense: true, emptyNarrow: true, facts: piece => facts(piece, 2), footer: { heightAtNormalText: 28,
        render: piece => piece.group === 'ready_for_review' || piece.group === 'needs_you' ? <TriageJobPieceStep piece={piece} words={words} onOpen={onOpen} /> : null } },
      needsYou: piece => piece.group === 'needs_you' ? { unopened: true } : null,
      accessibilityLabel: piece => [piece.title, piece.issue?.designation, words.group[piece.group], line(piece, false)].filter(Boolean).join(', '),
    };
  }, [doerOf, model, onOpen, phases, renderWho, text, tracker, words]);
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
