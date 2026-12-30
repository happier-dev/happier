import * as React from 'react';
import {
  Button, Collection, EmptyState, Form, Row, Select, Stack, Text, useHappierCollection, usePluginTheme,
  Icon, Item, type CollectionAnatomy, type CollectionRowActions, type HappierCollectionGrouping,
} from '@happier-dev/plugin-ui';
import { HappierFilterChip, PIECE_GROUP_ORDER, PieceMark, PiecePictureMini, type PieceGroup } from '@happier-dev/plugin-ui/components';
import { isShortTriageJob, phaseNeighbours, type TriageJobModel, type TriageJobPhase, type TriageJobPiece, type TriageJobTask } from './jobModel.js';
import type { TriageJobEditing } from './JobEditing.js';
import { TriageJobFlow } from './JobFlow.js';
import { TRIAGE_JOB_ROW_MARK_PX } from './JobTop.js';
import { triageJobPhaseMark, triageJobPhaseMarks, type TriageJobWords } from './jobWords.js';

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
  filter: TriageJobFilterV1;
  onFilterChange: (filter: TriageJobFilterV1) => void;
  onOpen: (task: TriageJobTask) => void;
  renderWho: (piece: TriageJobPiece) => React.ReactNode;
  /** This is a phase of a job: phases stand side by side, never inside each other. */
  isPhase: boolean;
  /** `null` where the person may only look. */
  editing: TriageJobEditing | null;
}>;

/** So many other people get a filter of their own; more would push the row onto a second line. */
const PEOPLE_FILTERS = 2;
const FIND_WIDTH = Object.freeze({ width: 240, maxWidth: '100%' as const });
/** From here a phase's row has room for its small picture in the middle. */
const PICTURE_ROW_MIN_PX = 600;
const ATTENTION: ReadonlySet<PieceGroup> = new Set(['needs_you']);

/** List, Board and Flow: how the same Tasks are drawn, beside the section's name. */
export function TriageJobViewSwitch(props: Readonly<{ words: TriageJobWords; view: TriageJobViewV1; onViewChange: (view: TriageJobViewV1) => void }>): React.ReactElement {
  const { text } = props.words;
  return <Select label={text('plugins.triage.tasks.job.view', 'View')} presentation="segmented" value={props.view}
    options={[
      { value: 'list', label: text('plugins.triage.tasks.job.viewList', 'List') },
      { value: 'board', label: text('plugins.triage.tasks.job.viewBoard', 'Board') },
      { value: 'flow', label: text('plugins.triage.tasks.job.viewFlow', 'Flow') },
    ]}
    onChange={value => props.onViewChange(value === 'board' || value === 'flow' ? value : 'list')} />;
}

function Filters(props: Readonly<{
  options: ReadonlyArray<readonly [TriageJobFilterV1, string]>; value: TriageJobFilterV1; onChange: (value: TriageJobFilterV1) => void;
}>): React.ReactElement {
  const theme = usePluginTheme();
  return (
    <Row gap="none" align="center" wrap>
      {props.options.map(([value, label]) => {
        const chosen = value === props.value;
        return (
          <HappierFilterChip key={value} gap={0} accessibilityRole="button" selected={chosen} accessibilityLabel={label}
            onPress={() => props.onChange(value)}
            style={{ borderColor: 'transparent', backgroundColor: chosen ? theme.colors.control : 'transparent' }}>
            <Text variant="label" tone={chosen ? 'neutral' : 'secondary'} value={label} />
          </HappierFilterChip>
        );
      })}
    </Row>
  );
}

/** Columns a person expects on every job; the others stand only while something is in them. */
const STANDING: ReadonlySet<PieceGroup> = new Set(['can_start', 'working', 'waiting', 'ready_for_review', 'done']);
const keyOf = (item: Readonly<{ key: string }>) => item.key;

export function TriageJobSubTasks(props: TriageJobSubTasksProps): React.ReactElement {
  const { model, words, view, filter, viewerAccountId, editing } = props;
  const { text } = words;
  const [find, setFind] = React.useState('');
  const query = find.trim().toLocaleLowerCase();
  const visible = React.useCallback((piece: TriageJobPiece) => {
    if (query !== '' && !piece.title.toLocaleLowerCase().includes(query)) return false;
    switch (filter) {
      case 'can_start': return piece.group === 'can_start';
      case 'mine': return piece.assignee?.kind === 'person' && piece.assignee.accountId === viewerAccountId;
      case 'agents': return piece.assignee !== undefined && piece.assignee.kind !== 'person';
      case 'all': return true;
      default: return piece.assignee?.kind === 'person' && filter === `person:${piece.assignee.accountId}`;
    }
  }, [filter, query, viewerAccountId]);
  const short = isShortTriageJob(model);
  const pieces = React.useMemo(() => model.pieces.filter(visible), [model, visible]);
  const byPhase = model.phases.length > 1 || model.phases[0]?.task != null;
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
  const rows: readonly Readonly<{ key: string }>[] = view !== 'list' ? [] : phasesShown ? model.phases : pieces;
  // A row that isn't on the screen can't hold its own field or notice, so they stand under the list.
  const below = at === null || at.key === model.root.key || rows.some(row => row.key === at.key) ? null : at.content;
  const findLabel = text('plugins.triage.tasks.job.find', 'Find a Task');
  return (
    <Stack gap="small" testID={TRIAGE_JOB_SUB_TASKS_TEST_ID_V1}>
      {short && !narrowed ? null : (
        <Row gap="small" align="center" justify="space-between" wrap>
          <Stack style={FIND_WIDTH}>
            <Form.TextField presentation="field" label={findLabel} placeholder={findLabel} value={find} onChange={setFind} autoCapitalize="none" autoCorrect={false}
              leading={<Icon name="search" size="small" tone="secondary" />} onEscape={() => { if (find === '') return false; setFind(''); return true; }} />
          </Stack>
          <Filters options={filters} value={filter} onChange={props.onFilterChange} />
        </Row>
      )}
      {pieces.length === 0 && narrowed ? <EmptyState titleKey="plugins.triage.tasks.job.noneLike" title="No Task like this"
        action={<Button size="small" variant="secondary" title={text('plugins.triage.tasks.job.showAll', 'Show all')}
          onPress={() => { setFind(''); props.onFilterChange('all'); }} />} />
        : view === 'flow' ? <TriageJobFlow model={model} words={words} visible={visible} onOpen={props.onOpen} renderWho={props.renderWho} editing={editing} />
          : phasesShown ? <JobPhases {...props} /> : <JobPieces {...props} pieces={pieces} />}
      {below}
      {editing?.foot}
      {editing === null || editing.adding || narrowed ? null : (
        <Stack gap="none">
          {editing.addPhase === null || props.isPhase ? null
            : <AddRow title={text('plugins.triage.tasks.job.addPhase', 'Add a phase')} onPress={editing.addPhase} />}
          {editing.addTask === null || (byPhase && phasesShown) ? null
            : <AddRow title={text('plugins.triage.tasks.job.addTask', 'Add a Task')} onPress={() => editing.addTask!(model.root)} />}
        </Stack>
      )}
    </Stack>
  );
}

/** A row's own field takes the row's place beside its mark; what a change did stands right under the row. */
function wrapJobRow(at: TriageJobEditing['at'], key: string, mark: React.ReactNode, content: React.ReactNode): React.ReactNode {
  if (at === null || at.key !== key) return content;
  return at.instead ? <Row gap="small" align="center" style={ROW_FIELD_STYLE}>{mark}<Stack grow>{at.content}</Stack></Row>
    : <Stack gap="xsmall">{content}{at.content}</Stack>;
}
const ROW_FIELD_STYLE = Object.freeze({ minHeight: 48 });

function AddRow(props: Readonly<{ title: string; onPress: () => void }>): React.ReactElement {
  return <Item title={props.title} icon={<Icon name="add" tone="secondary" />} onPress={props.onPress} />;
}

function JobPhases(props: TriageJobSubTasksProps): React.ReactElement {
  const { model, words, onOpen } = props;
  const { text } = words;
  const [width, setWidth] = React.useState(0);
  const pictured = width >= PICTURE_ROW_MIN_PX;
  const collection = useHappierCollection<TriageJobPhase>({
    items: model.phases, keyOf, openKey: null, expandable: false,
    onOpenChange: key => {
      const task = model.phases.find(phase => phase.key === key)?.task;
      if (task != null) onOpen(task);
    },
  });
  const { editing } = props;
  const at = editing?.at ?? null;
  const anatomy = React.useMemo<CollectionAnatomy<TriageJobPhase>>(() => ({
    glyph: phase => <PieceMark state={triageJobPhaseMark(phase.pieces, model.complete)} size={TRIAGE_JOB_ROW_MARK_PX} />,
    wrapItem: (phase, content) => wrapJobRow(at, phase.key, <PieceMark state={triageJobPhaseMark(phase.pieces, model.complete)} size={TRIAGE_JOB_ROW_MARK_PX} />, content),
    columnTitles: { title: text('plugins.triage.tasks.job.phase', 'Phase') },
    title: phase => phase.task?.title ?? text('plugins.triage.tasks.job.noPhase', 'Without a phase'),
    byline: phase => {
      const now = words.now(phase.pieces);
      return now === '' ? null : <Text variant="meta" tone="secondary" value={now} />;
    },
    // One end column on the row's centre, so the row's menu takes its place there and never covers half of it. Where the
    // row has room it holds the marks of the picture above, small: what a phase holds before anybody opens it.
    titleMetaAlign: 'row',
    titleMeta: phase => {
      const count = <Text variant="meta" tone="secondary" value={words.phaseCount(phase)} />;
      return !pictured ? count : (
        <Row gap="none" align="center" justify="space-between" style={{ width: Math.round(width * 0.5) }}>
          {phase.pieces.length === 0 ? <Stack /> : <PhaseMini phase={phase} />}
          {count}
        </Row>
      );
    },
    accessibilityLabel: phase => [phase.task?.title ?? '', words.phaseCount(phase), words.now(phase.pieces)].filter(part => part !== '').join(', '),
  }), [at, model.complete, pictured, text, width, words]);
  const useRowActions = React.useCallback((phase: TriageJobPhase): CollectionRowActions => {
    const { task } = phase;
    if (editing === null || task === null) return {};
    const { before, after } = phaseNeighbours(model, phase.key);
    const { place } = editing;
    return {
      secondaryActionAccessibilityLabel: text('plugins.triage.tasks.job.moreFor', 'More for {name}', { name: task.title }),
      secondaryActions: [
        { id: 'rename', label: text('plugins.triage.tasks.job.rename', 'Rename') },
        ...(place === null || before?.task == null ? []
          : [{ id: 'before', label: text('plugins.triage.tasks.job.moveBefore', 'Move before {name}', { name: before.task.title }) }]),
        ...(place === null || after?.task == null ? []
          : [{ id: 'after', label: text('plugins.triage.tasks.job.moveAfter', 'Move after {name}', { name: after.task.title }) }]),
        { id: 'delete', label: text('plugins.triage.tasks.job.deletePhase', 'Delete the phase'),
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
      presentation="list" scroll="page" detail="none" minListWidth={280} minDetailWidth={320} preferredListRatio={1} />
  </Stack>;
}

const PhaseMini = React.memo(function PhaseMini({ phase }: Readonly<{ phase: TriageJobPhase }>) {
  return <PiecePictureMini marks={React.useMemo(() => triageJobPhaseMarks(phase), [phase])} />;
});

/** A card's name stays readable from here on, as on Work's Board; columns that don't fit scroll sideways. */
const BOARD_CARD_MIN_WIDTH_PX = 188;

function JobPieces(props: TriageJobSubTasksProps & Readonly<{
  pieces: readonly TriageJobPiece[];
}>): React.ReactElement {
  const { model, words, onOpen, pieces, view, renderWho } = props;
  const { text } = words;
  const phases = React.useMemo(() => new Map(model.phases.map(phase => [phase.key, phase.task?.title ?? ''])), [model]);
  const groups = React.useMemo<HappierCollectionGrouping<TriageJobPiece>>(() => ({
    axis: PIECE_GROUP_ORDER.filter(group => STANDING.has(group) && view === 'board' || pieces.some(piece => piece.group === group))
      .map(group => ({ key: group, title: words.group[group], mark: <PieceMark state={group} size={TRIAGE_JOB_ROW_MARK_PX} />,
        ...(ATTENTION.has(group) ? { tone: 'attention' as const } : {}) })),
    groupOf: piece => piece.group,
    retainEmpty: view === 'board',
  }), [pieces, view, words]);
  const collection = useHappierCollection<TriageJobPiece>({
    items: pieces, keyOf, groups, openKey: null, expandable: false,
    onOpenChange: key => {
      const piece = model.pieces.find(candidate => candidate.key === key);
      if (piece !== undefined) onOpen(piece);
    },
  });
  const { editing } = props;
  const at = view === 'list' ? editing?.at ?? null : null;
  const anatomy = React.useMemo<CollectionAnatomy<TriageJobPiece>>(() => {
    const line = (piece: TriageJobPiece) => [phases.get(piece.phaseKey), words.pieceReason(piece) ?? (piece.group === 'can_start' ? words.group.can_start : undefined)]
      .filter(part => part !== undefined && part !== '').join(' · ');
    return {
      glyph: piece => <PieceMark state={piece.group} size={TRIAGE_JOB_ROW_MARK_PX} />,
      wrapItem: (piece, content) => wrapJobRow(at, piece.key, <PieceMark state={piece.group} size={TRIAGE_JOB_ROW_MARK_PX} />, content),
      columnTitles: { title: text('plugins.triage.tasks.job.task', 'Task') },
      title: piece => piece.title,
      byline: piece => line(piece) === '' ? null : <Text variant="meta" tone="secondary" value={line(piece)} numberOfLines={1} />,
      agent: piece => renderWho(piece),
      needsYou: piece => piece.group === 'needs_you' ? { unopened: true } : null,
      accessibilityLabel: piece => [piece.title, words.group[piece.group], line(piece)].filter(part => part !== '').join(', '),
    };
  }, [at, phases, renderWho, text, words]);
  const useRowActions = React.useCallback((piece: TriageJobPiece): CollectionRowActions => {
    if (editing === null) return {};
    const move = editing.move(piece);
    return {
      secondaryActionAccessibilityLabel: text('plugins.triage.tasks.job.moreFor', 'More for {name}', { name: piece.title }),
      secondaryActions: [
        { id: 'rename', label: text('plugins.triage.tasks.job.rename', 'Rename') },
        ...(move === null ? [] : [{ id: 'move', label: text('plugins.triage.tasks.job.moveTitle', 'Move to another phase') }]),
        { id: 'delete', label: text('plugins.triage.tasks.job.delete', 'Delete') },
      ],
      onSecondaryAction: id => { if (id === 'move') move?.(); else if (id === 'rename') editing.rename(piece); else editing.remove(piece); },
    };
  }, [editing, text]);
  return <Collection model={collection} anatomy={anatomy} useRowActions={useRowActions} accessibilityLabel={text('plugins.triage.tasks.relations.subTasks', 'Sub-tasks')}
    presentation={view === 'board' ? 'board' : 'list'} scroll="page" detail="none" withinSection
    {...(view === 'board' ? { minCardWidth: BOARD_CARD_MIN_WIDTH_PX } : {})}
    minListWidth={280} minDetailWidth={320} preferredListRatio={1}
    empty={<EmptyState titleKey="plugins.triage.tasks.job.phaseEmpty" title="Nothing in it yet" />} />;
}
