import * as React from 'react';
import {
  Button, Collection, EmptyState, Form, Row, Select, Stack, Text, useHappierCollection, usePluginTheme,
  type CollectionAnatomy, type CollectionRowActions, type HappierCollectionGrouping,
} from '@happier-dev/plugin-ui';
import { HappierFilterChip, PieceMark, PiecePictureMini, projectTaskFlow } from '@happier-dev/plugin-ui/components';
import { isFinishedTriageJobGroup, isShortTriageJob, readTriageJobProgressPieces, phaseNeighbours, triageJobGroupMark, TRIAGE_JOB_GROUP_ORDER, type TriageJobGroup, type TriageJobModel, type TriageJobPhase, type TriageJobPiece, type TriageJobTask } from './jobModel.js';
import type { TriageJobEditing } from './JobEditing.js';
import { TriageJobFlow } from './JobFlow.js';
import { useTriageJobStartHere } from './JobStart.js';
import { presentTriageJobStartPiece } from './useTriageJobStart.js';
import { TRIAGE_JOB_ROW_MARK, TRIAGE_JOB_ROW_MARK_PX, TriageJobPieceStep, TriageJobQuietRow, useTriageJobPieceAnatomy, useTriageJobPieceRow, type TriageJobPieceRow, TriageJobPieceMark } from './JobRows.js';
import { TriageJobTrackerNotices, type TriageJobTracker } from './JobTracker.js';
import { triageJobPhaseMark, triageJobPhaseMarks, triageJobPhaseStatus, type TriageJobDoer, type TriageJobWords } from './jobWords.js';

export const TRIAGE_JOB_SUB_TASKS_TEST_ID_V1 = 'triage-job-sub-tasks';

export type TriageJobViewV1 = 'list' | 'board' | 'flow';
/** `person:<Account>`: the Tasks of one other person. */
export type TriageJobFilterV1 = 'all' | 'can_start' | 'mine' | 'agents' | `person:${string}`;

export type TriageJobSubTasksProps = Readonly<{
  model: TriageJobModel;
  words: TriageJobWords;
  viewerAccountId: string | undefined;
  /** What a person is called here, once read. */
  nameOf: (accountId: string) => string | undefined;
  view: TriageJobViewV1;
  onViewChange: (view: TriageJobViewV1) => void;
  filter: TriageJobFilterV1;
  onFilterChange: (filter: TriageJobFilterV1) => void;
  onOpen: (task: TriageJobTask) => void;
  renderWho: (piece: TriageJobPiece) => React.ReactNode;
  doerOf?: (piece: TriageJobPiece) => TriageJobDoer | undefined;
  /** The tracker the whole job goes to. */
  tracker?: TriageJobTracker | null;
  /** The open Task is a phase. */
  isPhase: boolean;
  /** The page is a phone's column: each control takes a line of its own. */
  narrow?: boolean;
  /** `null` where the person may only look. */
  editing: TriageJobEditing | null;
}>;

/** So many other people get a filter of their own; more would push the row onto a second line. */
const PEOPLE_FILTERS = 2;
const FIND_WIDTH = Object.freeze({ width: 240, maxWidth: '100%' as const });
const FIND_WIDTH_NARROW = Object.freeze({ width: '100%' as const });
const FILTER_RADIUS_PX = 9;
/** The first filter's word stands on the page's edge, its fill in the gutter. */
const FILTERS_NARROW = Object.freeze({ marginLeft: -10 });
/** From here a phase's row has room for its small picture in the middle. */
const PICTURE_ROW_MIN_PX = 600;
const ATTENTION: ReadonlySet<TriageJobGroup> = new Set(['needs_you']);

/** List, Board and Flow: how the same Tasks are drawn, beside the section's name. */
export function TriageJobViewSwitch(props: Readonly<{ words: TriageJobWords; view: TriageJobViewV1; onViewChange: (view: TriageJobViewV1) => void; fill?: boolean }>): React.ReactElement {
  const { text } = props.words;
  return <Select label={text('plugins.triage.tasks.job.view', 'View')} presentation="segmented" fill={props.fill === true} value={props.view}
    options={[
      { value: 'list', label: text('plugins.triage.tasks.job.viewList', 'List') },
      { value: 'board', label: text('plugins.triage.tasks.job.viewBoard', 'Board') },
      { value: 'flow', label: text('plugins.triage.tasks.job.viewFlow', 'Flow') },
    ]}
    onChange={value => props.onViewChange(value === 'board' || value === 'flow' ? value : 'list')} />;
}

function Filters(props: Readonly<{
  narrow: boolean; options: ReadonlyArray<readonly [TriageJobFilterV1, string]>; value: TriageJobFilterV1; onChange: (value: TriageJobFilterV1) => void;
}>): React.ReactElement {
  const theme = usePluginTheme();
  return (
    <Row gap="none" align="center" wrap style={props.narrow ? FILTERS_NARROW : undefined}>
      {props.options.map(([value, label]) => {
        const chosen = value === props.value;
        return (
          <HappierFilterChip key={value} gap={0} accessibilityRole="button" selected={chosen} accessibilityLabel={label}
            onPress={() => props.onChange(value)}
            style={{ borderColor: 'transparent', borderRadius: FILTER_RADIUS_PX, backgroundColor: chosen ? theme.colors.control : 'transparent' }}>
            <Text variant="body" emphasis="medium" tone={chosen ? 'neutral' : 'secondary'} value={label} />
          </HappierFilterChip>
        );
      })}
    </Row>
  );
}

/** Columns a person expects on every job; the others stand only while something is in them. */
const STANDING: ReadonlySet<TriageJobGroup> = new Set(['needs_you', 'can_start', 'working', 'waiting', 'ready_for_review', 'done']);
const keyOf = (item: Readonly<{ key: string }>) => item.key;

export function TriageJobSubTasks(props: TriageJobSubTasksProps): React.ReactElement {
  const { model, words, view, filter, viewerAccountId, editing, narrow = false } = props;
  const { text } = words;
  const readyKeys = useTriageJobStartHere()?.readyKeys;
  const [find, setFind] = React.useState('');
  const query = find.trim().toLocaleLowerCase();
  const visible = React.useCallback((piece: TriageJobPiece) => {
    if (query !== '' && !piece.title.toLocaleLowerCase().includes(query)) return false;
    switch (filter) {
      case 'can_start': return presentTriageJobStartPiece(piece, readyKeys).group === 'can_start';
      case 'mine': return piece.assignee?.kind === 'person' && piece.assignee.accountId === viewerAccountId;
      case 'agents': return piece.assignee !== undefined && piece.assignee.kind !== 'person';
      case 'all': return true;
      default: return piece.assignee?.kind === 'person' && filter === `person:${piece.assignee.accountId}`;
    }
  }, [filter, query, readyKeys, viewerAccountId]);
  const short = isShortTriageJob(model);
  const pieces = React.useMemo(() => {
    const visiblePieces = model.pieces.filter(visible);
    return readyKeys === undefined ? visiblePieces : visiblePieces.map(piece => presentTriageJobStartPiece(piece, readyKeys));
  }, [model, readyKeys, visible]);
  const byPhase = model.childPhases.length > 1 || model.childPhases[0]?.task != null;
  const narrowed = query !== '' || filter !== 'all';
  const phasesShown = view === 'list' && byPhase && !narrowed;
  const others = React.useMemo(() => [...new Set(model.pieces.flatMap(piece =>
    piece.assignee?.kind === 'person' && piece.assignee.accountId !== viewerAccountId ? [piece.assignee.accountId] : []))], [model, viewerAccountId]);
  const filters: ReadonlyArray<readonly [TriageJobFilterV1, string]> = [
    ['all', text('plugins.triage.tasks.job.filterAll', 'All')],
    ['can_start', words.group.can_start],
    ['mine', text('plugins.triage.tasks.job.filterMine', 'Mine')],
    ...others.flatMap(accountId => {
      const name = props.nameOf(accountId);
      return name === undefined ? [] : [[`person:${accountId}`, text('plugins.triage.tasks.job.filterPerson', '{name}’s', { name })] as const];
    }).slice(0, PEOPLE_FILTERS),
    ['agents', text('plugins.triage.tasks.job.filterAgents', 'Agents’')],
  ];
  const at = editing?.at ?? null;
  const rows: readonly Readonly<{ key: string }>[] = view !== 'list' ? [] : phasesShown ? model.childPhases : pieces;
  // A row that isn't on the screen can't hold its own field, so it stands under the list.
  const below = at === null || at.key === model.root.key || rows.some(row => row.key === at.key) ? null : at.content;
  const findLabel = text('plugins.triage.tasks.job.find', 'Find a Task');
  return (
    <Stack gap="small" style={UNDER_HEAD_STYLE} testID={TRIAGE_JOB_SUB_TASKS_TEST_ID_V1}>
      {narrow ? <TriageJobViewSwitch fill words={words} view={view} onViewChange={props.onViewChange} /> : null}
      {props.tracker == null ? null : <TriageJobTrackerNotices tracker={props.tracker} words={words} />}
      {short && !narrowed ? null : (
        <Row gap="small" align="center" justify="space-between" wrap>
          <Stack style={narrow ? FIND_WIDTH_NARROW : FIND_WIDTH}>
            <Form.TextField presentation="search" label={findLabel} placeholder={findLabel} value={find} onChange={setFind} autoCapitalize="none" autoCorrect={false}
              onEscape={() => { if (find === '') return false; setFind(''); return true; }} />
          </Stack>
          <Filters narrow={narrow} options={filters} value={filter} onChange={props.onFilterChange} />
        </Row>
      )}
      {pieces.length === 0 && narrowed ? <EmptyState titleKey="plugins.triage.tasks.job.noneLike" title="No Task like this"
        action={<Button size="small" variant="secondary" title={text('plugins.triage.tasks.job.showAll', 'Show all')}
          onPress={() => { setFind(''); props.onFilterChange('all'); }} />} />
        : view === 'flow' && narrow && props.isPhase ? <JobPieces {...props} pieces={pieces} />
        : view === 'flow' ? <TriageJobFlow narrow={narrow} model={model} words={words} visible={visible} onOpen={props.onOpen} renderWho={props.renderWho} editing={editing} />
          : phasesShown ? <JobPhases {...props} /> : <JobPieces {...props} pieces={pieces} />}
      {below}
      {editing?.foot}
      {editing === null || editing.adding || narrowed ? null : (
        <Stack gap="none">
          {editing.addPhase === null || props.isPhase ? null
            : <TriageJobQuietRow add title={text('plugins.triage.tasks.job.addPhase', 'Add a phase')} onPress={editing.addPhase} />}
          {editing.addTask === null || (byPhase && phasesShown) ? null
            : <TriageJobQuietRow add title={text('plugins.triage.tasks.job.addTask', 'Add a Task')} onPress={() => editing.addTask!(model.root)} />}
        </Stack>
      )}
    </Stack>
  );
}

/** A row's own field takes the row's place beside its mark. */
function wrapJobRow(at: TriageJobEditing['at'], key: string, mark: React.ReactNode, content: React.ReactNode): React.ReactNode {
  if (at === null || at.key !== key) return content;
  return <Row gap="small" align="center" style={ROW_FIELD_STYLE}>{mark}<Stack grow>{at.content}</Stack></Row>;
}
/** The first control stands clear of the section's name and of the view switch beside it. */
const UNDER_HEAD_STYLE = Object.freeze({ paddingTop: 8 });
const ROW_FIELD_STYLE = Object.freeze({ minHeight: 48 });

function JobPhases(props: TriageJobSubTasksProps): React.ReactElement {
  const { model, words, onOpen } = props;
  const { text } = words;
  const [width, setWidth] = React.useState(0);
  const pictured = width >= PICTURE_ROW_MIN_PX;
  const collection = useHappierCollection<TriageJobPhase>({
    items: model.childPhases, keyOf, openKey: null, expandable: false,
    onOpenChange: key => {
      const task = model.childPhases.find(phase => phase.key === key)?.task;
      if (task != null) onOpen(task);
    },
  });
  const { editing } = props;
  const at = editing?.at ?? null;
  const anatomy = React.useMemo<CollectionAnatomy<TriageJobPhase>>(() => ({
    glyphPicture: TRIAGE_JOB_ROW_MARK,
    glyph: phase => <PieceMark state={triageJobPhaseMark(phase, model.complete)} size={TRIAGE_JOB_ROW_MARK_PX} />,
    wrapItem: (phase, content) => wrapJobRow(at, phase.key, <PieceMark state={triageJobPhaseMark(phase, model.complete)} size={TRIAGE_JOB_ROW_MARK_PX} />, content),
    columnTitles: { title: text('plugins.triage.tasks.job.phase', 'Phase') },
    title: words.phaseTitle,
    titleQuiet: phase => ['completed', 'canceled'].includes(triageJobPhaseStatus(phase, model.complete)),
    byline: phase => {
      const now = words.phaseNow(phase);
      return now === '' ? null : <Text variant="meta" tone="secondary" value={now} />;
    },
    // One end column on the row's centre, so the row's menu takes its place there and never covers half of it. Where the
    // row has room it holds the marks of the picture above, small: what a phase holds before anybody opens it.
    titleMetaAlign: 'row',
    titleMeta: phase => {
      const count = <Text variant="meta" tone="secondary" value={words.phaseCount(phase)} />;
      return !pictured ? count : (
        <Row gap="none" align="center" justify="space-between" style={{ width: Math.round(width * 0.5) }}>
          {readTriageJobProgressPieces(phase).length === 0 ? <Stack /> : <PhaseMini phase={phase} />}
          {count}
        </Row>
      );
    },
    accessibilityLabel: phase => [words.phaseTitle(phase), words.phaseCount(phase), words.phaseNow(phase)].filter(part => part !== '').join(', '),
  }), [at, model.complete, pictured, text, width, words]);
  const useRowActions = React.useCallback((phase: TriageJobPhase): CollectionRowActions => {
    const { task } = phase;
    if (editing === null || task === null) return {};
    const { before, after } = phaseNeighbours(model, phase.key);
    const { place } = editing;
    return {
      secondaryActionAccessibilityLabel: text('plugins.triage.tasks.job.moreFor', 'More for {name}', { name: task.title }),
      secondaryActionsSheet: { title: task.title },
      secondaryActions: [
        { id: 'rename', label: text('plugins.triage.tasks.job.rename', 'Rename') },
        ...(place === null || before?.task == null ? []
          : [{ id: 'before', label: text('plugins.triage.tasks.job.moveBefore', 'Move before {name}', { name: before.task.title }) }]),
        ...(place === null || after?.task == null ? []
          : [{ id: 'after', label: text('plugins.triage.tasks.job.moveAfter', 'Move after {name}', { name: after.task.title }) }]),
        { id: 'delete', apart: true, label: text('plugins.triage.tasks.job.deletePhase', 'Delete the phase'),
          subtitle: text('plugins.triage.tasks.job.tasksStay', 'Its Tasks stay') },
      ],
      onSecondaryAction: id => {
        if (id === 'rename') editing.rename(task);
        else if (id === 'before') { if (before?.task != null) place?.(task, before.task, 'before'); }
        else if (id === 'after') { if (after?.task != null) place?.(task, after.task, 'after'); }
        else editing.remove(task);
      },
    };
  }, [editing, model, text]);
  return <Stack gap="none" onLayout={event => setWidth(Math.round(event.nativeEvent.layout.width))}>
    <Collection model={collection} anatomy={anatomy} useRowActions={useRowActions} accessibilityLabel={text('plugins.triage.tasks.job.phases', 'Phases')}
      rowActionsAtRest presentation="list" scroll="page" detail="none" minListWidth={280} minDetailWidth={320} preferredListRatio={1} />
  </Stack>;
}

/** Every phase's row stays as high as the others, however many Tasks its longest way has. */
const PHASE_PICTURE_PX = 26;
const PhaseMini = React.memo(function PhaseMini({ phase }: Readonly<{ phase: TriageJobPhase }>) {
  return <PiecePictureMini within={PHASE_PICTURE_PX} marks={React.useMemo(() => triageJobPhaseMarks(phase), [phase])} />;
});

const STEP_KEYS = ['now', 'after', 'then', 'later', 'done'] as const;
type StepKey = (typeof STEP_KEYS)[number];

/** How far each open Task is from now: what waits for nothing open, what waits only for that, and so on. */
function stepsAhead(pieces: readonly TriageJobPiece[]): ReadonlyMap<string, StepKey> {
  const open = pieces.filter(piece => !isFinishedTriageJobGroup(piece.group));
  const { columns } = projectTaskFlow(open.map(({ key: id, after: blockedBy }) => ({ id, blockedBy })));
  return new Map(pieces.map(({ key }) => {
    const column = columns.get(key);
    return [key, column === undefined ? 'done' : STEP_KEYS[Math.min(3, column)]!];
  }));
}

function stepWord(key: StepKey, { text, group }: TriageJobWords): string {
  switch (key) {
    case 'now': return text('plugins.triage.tasks.job.stepNow', 'Now');
    case 'after': return text('plugins.triage.tasks.job.stepAfter', 'After that');
    case 'then': return text('plugins.triage.tasks.job.stepThen', 'Then');
    case 'later': return text('plugins.triage.tasks.job.stepLater', 'And then');
    case 'done': return group.done;
  }
}

/** So many of a group stand at once; the rest is one press away. One or two more than that are simply shown. */
const LISTED: Partial<Record<TriageJobGroup, number>> = { done: 4, waiting: 8 };
const LISTED_ELSE = 12;
const ON_BOARD = 5;

/** What holds the most up comes first, and of what is finished the latest. */
function byWeight(left: TriageJobPiece, right: TriageJobPiece): number {
  if (left.group !== right.group) return 0;
  if (left.group === 'done') return (right.completedAt ?? 0) - (left.completedAt ?? 0);
  return left.group === 'can_start' || left.group === 'needs_you' ? right.heldCount - left.heldCount : 0;
}

function JobPieces(props: TriageJobSubTasksProps & Readonly<{
  pieces: readonly TriageJobPiece[];
}>): React.ReactElement {
  const { model, words, onOpen, view, narrow = false } = props;
  const { text } = words;
  const [unfolded, setUnfolded] = React.useState<ReadonlySet<TriageJobGroup>>(() => new Set());
  const pieces = React.useMemo(() => view === 'flow' ? props.pieces : [...props.pieces].sort(byWeight), [props.pieces, view]);
  // A long group shows its first Tasks and says under the last of them how many more there are.
  const { shown, totals, rest } = React.useMemo(() => {
    const totals = new Map<TriageJobGroup, number>();
    for (const piece of pieces) totals.set(piece.group, (totals.get(piece.group) ?? 0) + 1);
    const rest = new Map<string, Readonly<{ group: TriageJobGroup; count: number }>>();
    const seen = new Map<TriageJobGroup, number>();
    const shown = view === 'flow' ? pieces : pieces.filter(piece => {
      const total = totals.get(piece.group)!;
      const most = view === 'board' ? ON_BOARD : LISTED[piece.group] ?? LISTED_ELSE;
      const at = (seen.get(piece.group) ?? 0) + 1;
      seen.set(piece.group, at);
      if (total <= most + 1 || unfolded.has(piece.group)) return true;
      if (at === most) rest.set(piece.key, { group: piece.group, count: total - most });
      return at <= most;
    });
    return { shown, totals, rest };
  }, [pieces, unfolded, view]);
  // A phone has no room for lines between boxes: what can go on now stands first, then what comes after that.
  const steps = React.useMemo(() => view === 'flow' ? stepsAhead(pieces) : null, [pieces, view]);
  const groups = React.useMemo<HappierCollectionGrouping<TriageJobPiece>>(() => steps !== null ? {
    axis: STEP_KEYS.flatMap(key => pieces.some(piece => steps.get(piece.key) === key) ? [{ key, title: stepWord(key, words) }] : []),
    groupOf: piece => steps.get(piece.key)!,
    retainEmpty: false,
  } : ({
    axis: TRIAGE_JOB_GROUP_ORDER.filter(group => STANDING.has(group) && view === 'board' && !(narrow && group === 'needs_you') || pieces.some(piece => piece.group === group))
      .map(group => ({ key: group, title: words.group[group], count: totals.get(group) ?? 0, mark: <PieceMark state={triageJobGroupMark(group)} size={TRIAGE_JOB_ROW_MARK_PX} quiet={!totals.has(group)} />,
        ...(view === 'board' ? { emptyStatement: text('plugins.triage.tasks.job.nothingHere', 'Nothing here') } : {}),
        ...(ATTENTION.has(group) ? { tone: 'attention' as const } : {}) })),
    groupOf: piece => piece.group,
    retainEmpty: view === 'board',
  }), [narrow, pieces, steps, text, totals, view, words]);
  const collection = useHappierCollection<TriageJobPieceRow>({
    items: shown, keyOf, groups, openKey: null, expandable: false,
    onOpenChange: key => {
      const piece = model.pieces.find(candidate => candidate.key === key);
      if (piece !== undefined) onOpen(piece);
    },
  });
  const { editing } = props;
  const at = view === 'list' ? editing?.at ?? null : null;
  const row = useTriageJobPieceAnatomy(props);
  const anatomy = React.useMemo<CollectionAnatomy<TriageJobPieceRow>>(() => ({ ...row,
    wrapItem: (piece, content) => {
      const drawn = wrapJobRow(at, piece.key, <TriageJobPieceMark model={model} piece={piece} />, content);
      const more = rest.get(piece.key);
      return more === undefined ? drawn : <Stack gap="xsmall">{drawn}<TriageJobQuietRow underCards={view === 'board'}
        title={text('plugins.triage.widget.more', '{count} more', { count: more.count })}
        onPress={() => setUnfolded(open => new Set([...open, more.group]))} /></Stack>;
    } }), [at, model, rest, row, text, view]);
  const useRowActions = React.useCallback((piece: TriageJobPiece): CollectionRowActions => {
    // A row says its step at its end; a card carries it under its facts, and a phone's row is pressed itself.
    const step = view === 'list' && !narrow && (piece.group === 'ready_for_review' || piece.group === 'needs_you')
      ? { accessory: <TriageJobPieceStep piece={piece} words={words} onOpen={onOpen} /> } : {};
    if (editing === null) return step;
    const move = editing.move(piece);
    return {
      ...step,
      secondaryActionAccessibilityLabel: text('plugins.triage.tasks.job.moreFor', 'More for {name}', { name: piece.title }),
      secondaryActionsSheet: { title: piece.title },
      secondaryActions: [
        { id: 'rename', label: text('plugins.triage.tasks.job.rename', 'Rename') },
        ...(move === null ? [] : [{ id: 'move', label: text('plugins.triage.tasks.job.moveTitle', 'Move to another phase') }]),
        { id: 'delete', apart: true, label: text('plugins.triage.tasks.job.delete', 'Delete') },
      ],
      onSecondaryAction: id => { if (id === 'move') move?.(); else if (id === 'rename') editing.rename(piece); else editing.remove(piece); },
    };
  }, [editing, narrow, onOpen, text, view, words]);
  return <Collection model={collection} anatomy={anatomy} useRowItem={useTriageJobPieceRow} useRowActions={useRowActions}
    accessibilityLabel={text('plugins.triage.tasks.relations.subTasks', 'Sub-tasks')} rowActionsAtRest presentation={view === 'board' ? 'board' : 'list'} scroll="page" detail="none" withinSection
    minListWidth={280} minDetailWidth={320} preferredListRatio={1}
    empty={<EmptyState titleKey="plugins.triage.tasks.job.phaseEmpty" title="Nothing in it yet" />} />;
}
