import * as React from 'react';
import {
  Collection, Row, Stack, Text, useHappierCollection, type CollectionAnatomy, type CollectionProps,
} from '@happier-dev/plugin-ui';
import { PieceMark, PiecePictureMini } from '@happier-dev/plugin-ui/components';
import { taskWriteMessage } from '../../taskWriteMessage.js';
import type { TriageJobModel, TriageJobPhase, TriageJobPiece, TriageJobTask } from './jobModel.js';
import type { TriageJobEditing } from './JobEditing.js';
import { TRIAGE_JOB_ROW_MARK_PX } from './JobRows.js';
import { TriageJobQuietRow } from './JobRows.js';
import { triageJobPhaseMarks, type TriageJobWords } from './jobWords.js';

type FlowItem = Readonly<{ kind: 'phase'; phase: TriageJobPhase; task: TriageJobTask }> | Readonly<{ kind: 'piece'; task: TriageJobPiece }>;
type Edge = Readonly<{ from: string; to: string }>;
const FINISHED: ReadonlySet<TriageJobPiece['group']> = new Set(['done', 'canceled']);
const NO_GROUPS: ReadonlySet<string> = new Set();

const keyOf = (item: FlowItem) => item.task.key;
const titleOf = (item: FlowItem) => item.task.title;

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
  const items = React.useMemo(() => model.phases.flatMap((phase): FlowItem[] => {
    const begun = phase.pieces.some(piece => !FINISHED.has(piece.group));
    const pieces = phase.pieces.filter(piece => visible(piece) && (showDone || !begun || !FINISHED.has(piece.group)));
    return [
      ...(phase.task === null || (pieces.length === 0 && phase.pieces.length > 0) ? [] : [{ kind: 'phase' as const, phase, task: phase.task }]),
      ...pieces.map(task => ({ kind: 'piece' as const, task })),
    ];
  }), [model, showDone, visible]);
  // A column whose Tasks all stepped aside leaves no gap.
  const columns = React.useMemo(() => {
    const byPhase = new Map<string, Set<number>>();
    for (const { kind, task } of items) if (kind === 'piece') byPhase.set(task.phaseKey, (byPhase.get(task.phaseKey) ?? new Set()).add(task.column));
    return new Map([...byPhase].map(([key, used]) => [key, [...used].sort((left, right) => left - right)]));
  }, [items]);
  const tasks = React.useMemo(() => new Map(items.map(item => [keyOf(item), item])), [items]);
  const edges = React.useMemo(() => items.flatMap((item): Edge[] => {
    const { after } = item.kind === 'phase' ? item.phase : item.task;
    return after.filter(key => tasks.has(key)).map(from => ({ from, to: keyOf(item) }));
  }), [items, tasks]);

  const [openGroups, setOpenGroups] = React.useState<ReadonlySet<string>>(NO_GROUPS);
  const collection = useHappierCollection<FlowItem>({
    items, keyOf, openKey: null, expandable: false,
    onOpenChange: key => {
      const item = key === null ? undefined : tasks.get(key);
      if (item !== undefined) onOpen(item.task);
    },
  });
  const anatomy = React.useMemo<CollectionAnatomy<FlowItem>>(() => ({
    glyph: item => item.kind === 'phase' ? null : <PieceMark state={item.task.group} size={TRIAGE_JOB_ROW_MARK_PX} />,
    columnTitles: { title: text('plugins.triage.tasks.job.task', 'Task') },
    title: titleOf,
    titleMeta: item => item.kind !== 'phase' ? renderWho(item.task) : item.phase.pieces.length === 0 ? null : <PhaseMini phase={item.phase} />,
    accessibilityLabel: item => [item.task.title, item.kind === 'phase' ? words.phaseCount(item.phase) : words.group[item.task.group], noteOf(item, words)]
      .filter(part => part !== '').join(', '),
  }), [renderWho, text, words]);
  const connect = editing?.connect;
  const flow = React.useMemo<NonNullable<CollectionProps<FlowItem>['flow']>>(() => ({
    nodeForItem: item => item.kind === 'phase' ? { group: true, foot: words.phaseNeed(item.phase) !== null }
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
      return note === '' ? null : <Text variant={item.kind === 'phase' ? 'body' : 'meta'} tone="secondary" value={note} numberOfLines={1} />;
    },
    ...(connect === undefined ? {} : {
      onConnect: (from, to) => connect(tasks.get(to)!.task, tasks.get(from)!.task, true),
      onDisconnect: (from, to) => connect(tasks.get(to)!.task, tasks.get(from)!.task, false),
      refuse: (from, to) => {
        const reason = refusal(model, from, to);
        return reason === null ? null : taskWriteMessage(text, { kind: 'refused', reason });
      },
      removeLabel: text('plugins.triage.tasks.job.removeLine', 'Remove this line'),
    }),
  }), [columns, connect, edges, model, openGroups, tasks, text, words]);
  const closed = openGroups.size === 0 && items.some(item => item.kind === 'phase');
  // Finished Tasks step aside while others are open: they wait for nothing, and what waited for them can go on.
  const aside = closed ? 0 : model.phases.filter(phase => (phase.task === null || openGroups.has(phase.key)) && phase.pieces.some(piece => !FINISHED.has(piece.group)))
    .reduce((sum, phase) => sum + phase.pieces.filter(piece => visible(piece) && FINISHED.has(piece.group)).length, 0);
  return <Stack gap="small">
    {closed ? <Text tone="secondary"
      value={text('plugins.triage.tasks.job.flowHint', 'Press a phase to see its Tasks, and what waits for what.')} />
      : connect === undefined || narrow ? null : <Text tone="secondary"
        value={text('plugins.triage.tasks.job.flowDraw', 'Drag from the dot of one Task to another, and the other one waits for it. Press a line to take it away.')} />}
    {aside === 0 ? null : <TriageJobQuietRow mark={<PieceMark state="done" size={TRIAGE_JOB_ROW_MARK_PX} />} onPress={() => setShowDone(!showDone)} title={showDone
      ? count('tasks.job.doneHide', aside, { one: 'Hide the {count} that is done', other: 'Hide the {count} that are done' })
      : count('tasks.job.doneBefore', aside, { one: '{count} done before this', other: '{count} done before this' })} />}
    <Collection model={collection} anatomy={anatomy} accessibilityLabel={text('plugins.triage.tasks.job.viewFlow', 'Flow')}
    presentation="flow" flow={flow} scroll="page" detail="none" minListWidth={280} minDetailWidth={320} preferredListRatio={1}
    empty={<Text tone="secondary" value={text('plugins.triage.tasks.job.noneFound', 'No Task fits this.')} />} />
  </Stack>;
}

function noteOf(item: FlowItem, words: TriageJobWords): string {
  if (item.kind === 'phase') return words.now(item.phase.pieces);
  return words.pieceReason(item.task) ?? words.group[item.task.group];
}

const PhaseMini = React.memo(function PhaseMini({ phase }: Readonly<{ phase: TriageJobPhase }>) {
  return <PiecePictureMini marks={React.useMemo(() => triageJobPhaseMarks(phase), [phase])} />;
});

/** What the drop would be told by the Task owner, said while the line is still in the hand. The owner decides. */
function refusal(model: TriageJobModel, from: string, to: string): 'task_dependency_cycle' | 'task_blocker_added_after_start' | null {
  const phases = new Map(model.phases.map(phase => [phase.key, phase]));
  const pieces = new Map(model.pieces.map(piece => [piece.key, piece]));
  const reached = new Set<string>();
  const pending = [from];
  while (pending.length > 0) {
    const key = pending.pop()!;
    if (key === to) return 'task_dependency_cycle';
    if (reached.has(key)) continue;
    reached.add(key);
    const phase = phases.get(key);
    const piece = pieces.get(key);
    // A phase is finished by its Tasks, and a Task waits for whatever its phase waits for.
    if (phase !== undefined) pending.push(...phase.after, ...phase.pieces.map(child => child.key));
    if (piece !== undefined) {
      if (piece.phaseKey === to) return 'task_dependency_cycle';
      pending.push(...piece.after, ...(phases.get(piece.phaseKey)?.after ?? []));
    }
  }
  const target = pieces.get(to);
  return target !== undefined && target.state !== 'unstarted' ? 'task_blocker_added_after_start' : null;
}
