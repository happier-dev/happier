import * as React from 'react';
import {
  Collection, Row, Stack, Text, useHappierCollection, type CollectionAnatomy, type CollectionProps,
} from '@happier-dev/plugin-ui';
import { isFinishedTaskFlowState, PieceMark, PiecePictureMini } from '@happier-dev/plugin-ui/components';
import { taskWriteMessage } from '../../taskWriteMessage.js';
import { previewTriageJobConnection, readTriageJobFlow, readTriageJobProgressPieces, type TriageJobModel, type TriageJobPhase, type TriageJobPiece, type TriageJobTask } from './jobModel.js';
import type { TriageJobEditing } from './JobEditing.js';
import { usePublishedTriageDesignation } from '../../list/rowBylinePublication.js';
import { TRIAGE_JOB_ROW_MARK_PX, TriageJobOutsideMark, TriageJobQuietRow } from './JobRows.js';
import { triageJobPhaseMarks, type TriageJobWords } from './jobWords.js';

type FlowItem = Readonly<{ designation?: string }> & (Readonly<{ kind: 'phase'; phase: TriageJobPhase; task: TriageJobTask }> | Readonly<{ kind: 'piece'; task: TriageJobPiece }>);
const NO_GROUPS: ReadonlySet<string> = new Set();

const keyOf = (item: FlowItem) => item.task.key;
const titleOf = (item: FlowItem) => item.task.title;

function useFlowItem(item: FlowItem): FlowItem {
  const designation = usePublishedTriageDesignation(item.kind === 'piece' ? item.task.outsideRef : undefined);
  return React.useMemo(() => designation === null ? item : { ...item, designation }, [designation, item]);
}

/** What waits for what, phase by phase: a closed phase is one box with its small picture, an open one shows its Tasks. */
export function TriageJobFlow(props: Readonly<{
  model: TriageJobModel;
  words: TriageJobWords;
  visible: (piece: TriageJobPiece) => boolean;
  onOpen: (task: TriageJobTask) => void;
  renderWho: (piece: TriageJobPiece) => React.ReactNode;
  editing: TriageJobEditing | null;
  narrow: boolean;
}>): React.ReactElement {
  const { model, words, visible, onOpen, renderWho, editing, narrow } = props;
  const { text, count } = words;
  const [showDone, setShowDone] = React.useState(false);
  const projection = readTriageJobFlow(model);
  const items = React.useMemo(() => {
    const byId = new Map(model.phases.map(phase => [phase.key, phase]));
    const byPiece = new Map(model.pieces.map(piece => [piece.key, piece]));
    const rows = projection.rows.flat().map(({ id, members }) => {
      const phase = byId.get(id ?? model.root.key)!;
      const tasks = members.map(key => byPiece.get(key)!);
      const begun = tasks.some(piece => !isFinishedTaskFlowState(piece.group));
      const pieces = tasks.filter(piece => visible(piece) && (showDone || !begun || !isFinishedTaskFlowState(piece.group)));
      return { phase, pieces };
    });
    const shown = new Set(rows.filter(({ phase, pieces }) => pieces.length > 0 || phase.pieces.length === 0).map(({ phase }) => phase.key));
    // Keep an ancestor row when only a nested phase matches the filter.
    for (let index = model.phases.length - 1; index >= 0; index -= 1) {
      const { key, parentKey } = model.phases[index]!;
      if (parentKey !== undefined && shown.has(key)) shown.add(parentKey);
    }
    const items: FlowItem[] = [];
    for (const { phase, pieces } of rows) {
      if (phase.task !== null && shown.has(phase.key)) items.push({ kind: 'phase', phase, task: phase.task });
      for (const task of pieces) items.push({ kind: 'piece', task });
    }
    return items;
  }, [model, projection, showDone, visible]);
  // A column whose Tasks all stepped aside leaves no gap.
  const columns = React.useMemo(() => {
    const byPhase = new Map<string, Set<number>>();
    for (const { kind, task } of items) if (kind === 'piece') byPhase.set(task.phaseKey, (byPhase.get(task.phaseKey) ?? new Set()).add(task.column));
    return new Map([...byPhase].map(([key, used]) => [key, [...used].sort((left, right) => left - right)]));
  }, [items]);
  const tasks = React.useMemo(() => new Map(items.map(item => [keyOf(item), item])), [items]);
  const edges = React.useMemo(() => projection.edges.filter(({ from, to }) => tasks.has(from) && tasks.has(to)), [projection, tasks]);

  const [openGroups, setOpenGroups] = React.useState<ReadonlySet<string>>(NO_GROUPS);
  const collection = useHappierCollection<FlowItem>({
    items, keyOf, openKey: null, expandable: false,
    onOpenChange: key => {
      const item = key === null ? undefined : tasks.get(key);
      if (item !== undefined) onOpen(item.task);
    },
  });
  const anatomy = React.useMemo<CollectionAnatomy<FlowItem>>(() => ({
    glyph: (item, layout) => {
      if (item.kind === 'phase') return null;
      const mark = <PieceMark state={item.task.group} size={TRIAGE_JOB_ROW_MARK_PX} />;
      return layout?.narrow === true || item.designation === undefined ? mark : <Row gap="small" align="center">
        {mark}
        <TriageJobOutsideMark task={item.task} designation={item.designation} followed />
      </Row>;
    },
    columnTitles: { title: text('plugins.triage.tasks.job.task', 'Task') },
    title: titleOf,
    titleMeta: item => item.kind !== 'phase' ? renderWho(item.task) : readTriageJobProgressPieces(item.phase).length === 0 ? null : <PhaseMini phase={item.phase} />,
    accessibilityLabel: item => [item.task.title, item.designation, item.kind === 'phase' ? words.phaseCount(item.phase) : words.group[item.task.group], noteOf(item, words)]
      .filter(Boolean).join(', '),
  }), [renderWho, text, words]);
  const connect = editing?.connect;
  const flow = React.useMemo<NonNullable<CollectionProps<FlowItem>['flow']>>(() => ({
    nodeForItem: item => item.kind === 'phase' ? { group: true, foot: words.phaseNeed(item.phase) !== null,
      ...(item.phase.parentKey === undefined ? {} : { parentNodeId: item.phase.parentKey }) }
      : { column: columns.get(item.task.phaseKey)?.indexOf(item.task.column) ?? 0, ...(tasks.has(item.task.phaseKey) ? { parentNodeId: item.task.phaseKey } : {}) },
    toneOf: item => item.kind === 'phase' ? 'neutral' : item.task.group === 'needs_you' ? 'attention' : item.task.group === 'failed' ? 'danger' : 'neutral',
    edges,
    openGroupIds: openGroups,
    onToggleGroup: key => setOpenGroups(current => {
      const next = new Set(current);
      if (!next.delete(key)) next.add(key);
      return next;
    }),
    renderDetail: item => {
      const need = item.kind === 'phase' ? words.phaseNeed(item.phase) : null;
      return need === null ? null : <Row gap="small" align="center">
        <PieceMark state={need.group} size={TRIAGE_JOB_ROW_MARK_PX} />
        <Text variant="body" tone="secondary" value={need.words} numberOfLines={1} />
      </Row>;
    },
    renderSubtitle: item => {
      const note = item.kind === 'phase' ? words.phaseCount(item.phase) : noteOf(item, words);
      const line = note === '' ? null : <Text variant={item.kind === 'phase' ? 'body' : 'meta'} tone="secondary" value={note} numberOfLines={1} />;
      return item.designation === undefined ? line : <Row gap="small" align="center">
        <TriageJobOutsideMark task={item.task} designation={item.designation} followed={line !== null} />
        {line}
      </Row>;
    },
    ...(connect === undefined ? {} : {
      onConnect: (from, to) => connect(tasks.get(to)!.task, tasks.get(from)!.task, true),
      onDisconnect: (from, to) => connect(tasks.get(to)!.task, tasks.get(from)!.task, false),
      refuse: (from, to) => {
        const reason = previewTriageJobConnection(model, from, to);
        return reason === null ? null : taskWriteMessage(text, { kind: 'refused', reason });
      },
      removeLabel: text('plugins.triage.tasks.job.removeLine', 'Remove this line'),
    }),
  }), [columns, connect, edges, model, openGroups, tasks, text, words]);
  const closed = openGroups.size === 0 && items.some(item => item.kind === 'phase');
  // Finished Tasks step aside while others are open: they wait for nothing, and what waited for them can go on.
  const aside = closed ? 0 : model.phases.filter(phase => (phase.task === null || openGroups.has(phase.key)) && phase.pieces.some(piece => !isFinishedTaskFlowState(piece.group)))
    .reduce((sum, phase) => sum + phase.pieces.filter(piece => visible(piece) && isFinishedTaskFlowState(piece.group)).length, 0);
  return <Stack gap="small">
    {closed ? <Text tone="secondary"
      value={text('plugins.triage.tasks.job.flowHint', 'Press a phase to see its Tasks, and what waits for what.')} />
      : connect === undefined || narrow ? null : <Text tone="secondary"
        value={text('plugins.triage.tasks.job.flowDraw', 'Drag from the dot of one Task to another, and the other one waits for it. Press a line to take it away.')} />}
    {aside === 0 ? null : <TriageJobQuietRow mark={<PieceMark state="done" size={TRIAGE_JOB_ROW_MARK_PX} />} onPress={() => setShowDone(!showDone)} title={showDone
      ? count('tasks.job.doneHide', aside, { one: 'Hide the {count} that is done', other: 'Hide the {count} that are done' })
      : count('tasks.job.doneBefore', aside, { one: '{count} done before this', other: '{count} done before this' })} />}
    <Collection model={collection} anatomy={anatomy} useRowItem={useFlowItem} accessibilityLabel={text('plugins.triage.tasks.job.viewFlow', 'Flow')}
    presentation="flow" flow={flow} scroll="page" detail="none" minListWidth={280} minDetailWidth={320} preferredListRatio={1}
    empty={<Text tone="secondary" value={text('plugins.triage.tasks.job.noneFound', 'No Task fits this.')} />} />
  </Stack>;
}

function noteOf(item: FlowItem, words: TriageJobWords): string {
  if (item.kind === 'phase') return words.now(readTriageJobProgressPieces(item.phase), Number(item.phase.questionWaiting === true));
  return words.pieceReason(item.task) ?? words.group[item.task.group];
}

const PhaseMini = React.memo(function PhaseMini({ phase }: Readonly<{ phase: TriageJobPhase }>) {
  return <PiecePictureMini marks={React.useMemo(() => triageJobPhaseMarks(phase), [phase])} />;
});
