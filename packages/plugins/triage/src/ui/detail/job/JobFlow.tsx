import * as React from 'react';
import {
  Collection, Text, TaskStatusGlyph, useHappierCollection, type CollectionAnatomy, type CollectionProps,
} from '@happier-dev/plugin-ui';
import { PiecePictureMini } from '@happier-dev/plugin-ui/components';
import { taskWriteMessage } from '../../taskWriteMessage.js';
import type { TriageJobModel, TriageJobPhase, TriageJobPiece, TriageJobTask } from './jobModel.js';
import type { TriageJobEditing } from './JobEditing.js';
import { TRIAGE_JOB_GROUP_STATUS, triageJobPhaseMarks, type TriageJobWords } from './jobWords.js';

type FlowItem = Readonly<{ kind: 'phase'; phase: TriageJobPhase; task: TriageJobTask }> | Readonly<{ kind: 'piece'; task: TriageJobPiece }>;
type Edge = Readonly<{ from: string; to: string }>;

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
}>): React.ReactElement {
  const { model, words, visible, onOpen, renderWho, editing } = props;
  const { text } = words;
  const items = React.useMemo(() => model.phases.flatMap((phase): FlowItem[] => {
    const pieces = phase.pieces.filter(visible);
    return [
      ...(phase.task === null || (pieces.length === 0 && phase.pieces.length > 0) ? [] : [{ kind: 'phase' as const, phase, task: phase.task }]),
      ...pieces.map(task => ({ kind: 'piece' as const, task })),
    ];
  }), [model, visible]);
  const tasks = React.useMemo(() => new Map(items.map(item => [keyOf(item), item])), [items]);
  const edges = React.useMemo(() => items.flatMap((item): Edge[] => {
    const { after } = item.kind === 'phase' ? item.phase : item.task;
    return after.filter(key => tasks.has(key)).map(from => ({ from, to: keyOf(item) }));
  }), [items, tasks]);

  // The phase where something happens now stands open; the person opens and closes the others.
  const [openGroups, setOpenGroups] = React.useState<ReadonlySet<string>>(() => new Set(currentPhaseKeys(model)));
  const collection = useHappierCollection<FlowItem>({
    items, keyOf, openKey: null, expandable: false,
    onOpenChange: key => {
      const item = key === null ? undefined : tasks.get(key);
      if (item !== undefined) onOpen(item.task);
    },
  });
  const anatomy = React.useMemo<CollectionAnatomy<FlowItem>>(() => ({
    glyph: item => item.kind === 'phase' ? null : <TaskStatusGlyph category={TRIAGE_JOB_GROUP_STATUS[item.task.group]} />,
    columnTitles: { title: text('plugins.triage.tasks.job.task', 'Task') },
    title: titleOf,
    titleMeta: item => item.kind === 'phase' ? null : renderWho(item.task),
    accessibilityLabel: item => [item.task.title, item.kind === 'phase' ? words.phaseSummary(item.phase) : words.group[item.task.group], noteOf(item, words)]
      .filter(part => part !== '').join(', '),
  }), [renderWho, text, words]);
  const connect = editing?.connect;
  const flow = React.useMemo<NonNullable<CollectionProps<FlowItem>['flow']>>(() => ({
    nodeForItem: item => item.kind === 'phase' ? { group: true }
      : { column: item.task.column, ...(tasks.has(item.task.phaseKey) ? { parentNodeId: item.task.phaseKey } : {}) },
    edges,
    openGroupIds: openGroups,
    onToggleGroup: key => setOpenGroups(current => {
      const next = new Set(current);
      if (!next.delete(key)) next.add(key);
      return next;
    }),
    renderDetail: item => item.kind === 'phase' && item.phase.pieces.length > 0 ? <PhaseMini phase={item.phase} /> : null,
    renderSubtitle: item => {
      const note = item.kind === 'phase' ? [words.phaseSummary(item.phase), noteOf(item, words)].filter(part => part !== '').join(' · ') : noteOf(item, words);
      return note === '' ? null : <Text variant="meta" tone="secondary" value={note} numberOfLines={1} />;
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
  }), [connect, edges, model, openGroups, tasks, text, words]);
  return <Collection model={collection} anatomy={anatomy} accessibilityLabel={text('plugins.triage.tasks.job.viewFlow', 'Flow')}
    presentation="flow" flow={flow} scroll="page" detail="none" minListWidth={280} minDetailWidth={320} preferredListRatio={1}
    empty={<Text tone="secondary" value={text('plugins.triage.tasks.job.noneFound', 'No Task fits this.')} />} />;
}

function noteOf(item: FlowItem, words: TriageJobWords): string {
  if (item.kind === 'phase') return words.phaseNow(item.phase);
  return words.pieceReason(item.task) ?? words.group[item.task.group];
}

const PhaseMini = React.memo(function PhaseMini({ phase }: Readonly<{ phase: TriageJobPhase }>) {
  return <PiecePictureMini marks={React.useMemo(() => triageJobPhaseMarks(phase), [phase])} />;
});

function currentPhaseKeys(model: TriageJobModel): readonly string[] {
  const moving = model.phases.find(phase => phase.pieces.some(piece => piece.group === 'needs_you' || piece.group === 'working'))
    ?? model.phases.find(phase => phase.pieces.some(piece => piece.group === 'can_start'));
  return moving === undefined ? [] : [moving.key];
}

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
