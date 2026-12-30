import * as React from 'react';
import {
  Collection, EmptyState, Row, Select, Stack, TaskStatusGlyph, Text, useHappierCollection,
  Icon, Item, type CollectionAnatomy, type CollectionRowActions, type HappierCollectionGrouping,
} from '@happier-dev/plugin-ui';
import { PIECE_GROUP_ORDER, PiecePictureMini, type PieceGroup } from '@happier-dev/plugin-ui/components';
import { isShortTriageJob, type TriageJobModel, type TriageJobPhase, type TriageJobPiece, type TriageJobTask } from './jobModel.js';
import type { TriageJobEditing } from './JobEditing.js';
import { TriageJobFlow } from './JobFlow.js';
import { TRIAGE_JOB_GROUP_STATUS, triageJobPhaseMarks, triageJobPhaseTally, type TriageJobWords } from './jobWords.js';

export const TRIAGE_JOB_SUB_TASKS_TEST_ID_V1 = 'triage-job-sub-tasks';

export type TriageJobViewV1 = 'list' | 'board' | 'flow';
export type TriageJobFilterV1 = 'all' | 'can_start' | 'mine' | 'agents';

export type TriageJobSubTasksProps = Readonly<{
  model: TriageJobModel;
  words: TriageJobWords;
  viewerAccountId: string | undefined;
  view: TriageJobViewV1;
  onViewChange: (view: TriageJobViewV1) => void;
  filter: TriageJobFilterV1;
  onFilterChange: (filter: TriageJobFilterV1) => void;
  onOpen: (task: TriageJobTask) => void;
  renderWho: (piece: TriageJobPiece) => React.ReactNode;
  /** This is a phase of a job: phases stand side by side, never inside each other. */
  isPhase: boolean;
  /** `null` where the person may only look. */
  editing: TriageJobEditing | null;
}>;

/** Columns a person expects on every job; the others stand only while something is in them. */
const STANDING: ReadonlySet<PieceGroup> = new Set(['can_start', 'working', 'waiting', 'done']);
const keyOf = (item: Readonly<{ key: string }>) => item.key;

export function TriageJobSubTasks(props: TriageJobSubTasksProps): React.ReactElement {
  const { model, words, view, filter, viewerAccountId } = props;
  const { text } = words;
  const [find, setFind] = React.useState('');
  const query = find.trim().toLocaleLowerCase();
  const visible = React.useCallback((piece: TriageJobPiece) => {
    if (query !== '' && !piece.title.toLocaleLowerCase().includes(query)) return false;
    switch (filter) {
      case 'can_start': return piece.group === 'can_start';
      case 'mine': return piece.assignee?.kind === 'person' && piece.assignee.accountId === viewerAccountId;
      case 'agents': return piece.assignee !== undefined && piece.assignee.kind !== 'person';
      default: return true;
    }
  }, [filter, query, viewerAccountId]);
  const short = isShortTriageJob(model);
  const pieces = React.useMemo(() => model.pieces.filter(visible), [model, visible]);
  const byPhase = model.phases.length > 1 || model.phases[0]?.task != null;
  const phasesShown = view === 'list' && byPhase && query === '' && filter === 'all';
  const filters: ReadonlyArray<readonly [TriageJobFilterV1, string]> = [
    ['all', text('plugins.triage.tasks.job.filterAll', 'All')],
    ['can_start', words.group.can_start],
    ['mine', text('plugins.triage.tasks.job.filterMine', 'Mine')],
    ['agents', text('plugins.triage.tasks.job.filterAgents', 'Agents’')],
  ];
  return (
    <Stack gap="small" testID={TRIAGE_JOB_SUB_TASKS_TEST_ID_V1}>
      <Row gap="small" align="center" justify={short ? 'flex-end' : 'space-between'} wrap>
        {short ? null : <Select label={text('plugins.triage.tasks.job.show', 'Show')} presentation="segmented" value={filter}
          options={filters.map(([value, label]) => ({ value, label }))}
          onChange={value => props.onFilterChange(filters.find(([id]) => id === value)?.[0] ?? 'all')} />}
        <Select label={text('plugins.triage.tasks.job.view', 'View')} presentation="segmented" value={view}
          options={[
            { value: 'list', label: text('plugins.triage.tasks.job.viewList', 'List') },
            { value: 'board', label: text('plugins.triage.tasks.job.viewBoard', 'Board') },
            { value: 'flow', label: text('plugins.triage.tasks.job.viewFlow', 'Flow') },
          ]}
          onChange={value => props.onViewChange(value === 'board' || value === 'flow' ? value : 'list')} />
      </Row>
      {view === 'flow' ? <TriageJobFlow model={model} words={words} visible={visible} onOpen={props.onOpen} renderWho={props.renderWho} editing={props.editing} />
        : phasesShown ? <JobPhases {...props} />
          : pieces.length === 0 && model.pieces.length > 0
            ? <Text tone="secondary" value={text('plugins.triage.tasks.job.noneFound', 'No Task fits this.')} />
            : <JobPieces {...props} pieces={pieces} search={short ? undefined : { value: find, onValueChange: setFind,
              label: text('plugins.triage.tasks.job.find', 'Find a Task') }} />}
      {props.editing?.foot}
      {props.editing === null || props.editing.naming ? null : (
        <Stack gap="none">
          {props.editing.addPhase === null || props.isPhase ? null
            : <AddRow title={text('plugins.triage.tasks.job.addPhase', 'Add a phase')} onPress={props.editing.addPhase} />}
          {props.editing.addTask === null || (byPhase && phasesShown) ? null
            : <AddRow title={text('plugins.triage.tasks.job.addTask', 'Add a Task')} onPress={() => props.editing!.addTask!(model.root)} />}
        </Stack>
      )}
    </Stack>
  );
}

function AddRow(props: Readonly<{ title: string; onPress: () => void }>): React.ReactElement {
  return <Item title={props.title} icon={<Icon name="add" tone="secondary" />} onPress={props.onPress} />;
}

function JobPhases(props: TriageJobSubTasksProps): React.ReactElement {
  const { model, words, onOpen } = props;
  const { text } = words;
  const collection = useHappierCollection<TriageJobPhase>({
    items: model.phases, keyOf, openKey: null, expandable: false,
    onOpenChange: key => {
      const task = model.phases.find(phase => phase.key === key)?.task;
      if (task != null) onOpen(task);
    },
  });
  const anatomy = React.useMemo<CollectionAnatomy<TriageJobPhase>>(() => ({
    glyph: phase => <TaskStatusGlyph category={triageJobPhaseTally(phase.pieces, model.complete).status} />,
    columnTitles: { title: text('plugins.triage.tasks.job.phase', 'Phase') },
    title: phase => phase.task?.title ?? text('plugins.triage.tasks.job.noPhase', 'Without a phase'),
    byline: phase => {
      const now = words.phaseNow(phase);
      return now === '' ? null : <Text variant="meta" tone="secondary" value={now} />;
    },
    // The same marks as the picture above, small: what a phase holds and how far it is, before anybody opens it.
    signal: phase => phase.pieces.length === 0 ? null : <PhaseMini phase={phase} />,
    // One end column on the row's centre, so the row's menu takes its place there and never covers half of it.
    titleMetaAlign: 'row',
    titleMeta: phase => <Text variant="meta" tone="secondary" value={words.phaseSummary(phase)} />,
    accessibilityLabel: phase => [phase.task?.title ?? '', words.phaseSummary(phase), words.phaseNow(phase)].filter(part => part !== '').join(', '),
  }), [model.complete, text, words]);
  const { editing } = props;
  const useRowActions = React.useCallback((phase: TriageJobPhase): CollectionRowActions => {
    const { task } = phase;
    return editing === null || task === null ? {} : {
      secondaryActionAccessibilityLabel: text('plugins.triage.tasks.job.moreFor', 'More for {name}', { name: task.title }),
      secondaryActions: [
        { id: 'add', label: text('plugins.triage.tasks.job.addTask', 'Add a Task') },
        { id: 'rename', label: text('plugins.triage.tasks.job.rename', 'Rename') },
        { id: 'delete', label: text('plugins.triage.tasks.job.deletePhase', 'Delete the phase'), destructive: true },
      ],
      onSecondaryAction: id => { if (id === 'add') editing.addTask?.(task); else if (id === 'rename') editing.rename(task); else editing.remove(task); },
    };
  }, [editing, text]);
  return <Collection model={collection} anatomy={anatomy} useRowActions={useRowActions} accessibilityLabel={text('plugins.triage.tasks.job.phases', 'Phases')}
    presentation="list" scroll="page" detail="none" minListWidth={280} minDetailWidth={320} preferredListRatio={1} />;
}

const PhaseMini = React.memo(function PhaseMini({ phase }: Readonly<{ phase: TriageJobPhase }>) {
  return <PiecePictureMini marks={React.useMemo(() => triageJobPhaseMarks(phase), [phase])} />;
});

/** A card's name stays readable from here on, as on Work's Board; columns that don't fit scroll sideways. */
const BOARD_CARD_MIN_WIDTH_PX = 188;

function JobPieces(props: TriageJobSubTasksProps & Readonly<{
  pieces: readonly TriageJobPiece[];
  search?: Readonly<{ value: string; onValueChange: (value: string) => void; label: string }>;
}>): React.ReactElement {
  const { model, words, onOpen, pieces, view, renderWho } = props;
  const { text } = words;
  const phases = React.useMemo(() => new Map(model.phases.map(phase => [phase.key, phase.task?.title ?? ''])), [model]);
  const groups = React.useMemo<HappierCollectionGrouping<TriageJobPiece>>(() => ({
    axis: PIECE_GROUP_ORDER.filter(group => STANDING.has(group) && view === 'board' || pieces.some(piece => piece.group === group))
      .map(group => ({ key: group, title: words.group[group] })),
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
  const anatomy = React.useMemo<CollectionAnatomy<TriageJobPiece>>(() => {
    const line = (piece: TriageJobPiece) => [phases.get(piece.phaseKey), words.pieceReason(piece)]
      .filter(part => part !== undefined && part !== '').join(' · ');
    return {
      glyph: piece => <TaskStatusGlyph category={TRIAGE_JOB_GROUP_STATUS[piece.group]} />,
      columnTitles: { title: text('plugins.triage.tasks.job.task', 'Task') },
      title: piece => piece.title,
      byline: piece => line(piece) === '' ? null : <Text variant="meta" tone="secondary" value={line(piece)} numberOfLines={1} />,
      agent: piece => renderWho(piece),
      needsYou: piece => piece.group === 'needs_you' ? { unopened: true } : null,
      accessibilityLabel: piece => [piece.title, words.group[piece.group], line(piece)].filter(part => part !== '').join(', '),
    };
  }, [phases, renderWho, text, words]);
  const { editing } = props;
  const useRowActions = React.useCallback((piece: TriageJobPiece): CollectionRowActions => editing === null ? {} : {
    secondaryActionAccessibilityLabel: text('plugins.triage.tasks.job.moreFor', 'More for {name}', { name: piece.title }),
    secondaryActions: [
      { id: 'rename', label: text('plugins.triage.tasks.job.rename', 'Rename') },
      ...model.phases.flatMap(phase => phase.task === null || phase.key === piece.phaseKey ? []
        : [{ id: `move:${phase.key}`, label: text('plugins.triage.tasks.job.moveTo', 'Move to {name}', { name: phase.task.title }) }]),
      { id: 'delete', label: text('plugins.triage.tasks.job.deleteTask', 'Delete the Task'), destructive: true },
    ],
    onSecondaryAction: id => {
      const to = id.startsWith('move:') ? model.phases.find(phase => phase.key === id.slice(5)) : undefined;
      if (to !== undefined) editing.move(piece, to); else if (id === 'rename') editing.rename(piece); else editing.remove(piece);
    },
  }, [editing, model, text]);
  return <Collection model={collection} anatomy={anatomy} useRowActions={useRowActions} accessibilityLabel={text('plugins.triage.tasks.relations.subTasks', 'Sub-tasks')}
    presentation={view === 'board' ? 'board' : 'list'} scroll="page" detail="none" withinSection
    {...(view === 'board' ? { minCardWidth: BOARD_CARD_MIN_WIDTH_PX } : {})}
    {...(props.search === undefined ? {} : { search: { ...props.search, placeholder: props.search.label } })}
    minListWidth={280} minDetailWidth={320} preferredListRatio={1}
    empty={<EmptyState titleKey="plugins.triage.tasks.job.phaseEmpty" title="Nothing in it yet" />} />;
}
