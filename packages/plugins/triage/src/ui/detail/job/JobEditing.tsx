import * as React from 'react';
import { isPluginActionApprovalRequestCreated } from '@happier-dev/plugin-sdk/actions';
import { Button, Form, Row, Stack, usePluginHostApi } from '@happier-dev/plugin-ui';
import { triageTaskWriteInvocationFailureV1 } from '../../../actions/taskWriteFailure.js';
import { internalTaskWriteFailureV1 } from '../../../internalTasks/source.js';
import type { TaskWritePresentationResult } from '../../taskWriteMessage.js';
import { sayTriageTaskDeleted } from '../taskGraphActions.js';
import { TaskWriteNotice } from '../TaskWriteNotice.js';
import { canMoveTriageJobPiece, TriageJobChangeNotice, TriageJobMoveWindow, type TriageJobMoveSelection } from './JobMove.js';
import type { TriageJobModel, TriageJobPiece, TriageJobTask } from './jobModel.js';
import type { useTriageJobEdits } from './useTriageJobEdits.js';
import type { TriageJobWords } from './jobWords.js';

type Edits = ReturnType<typeof useTriageJobEdits>;
/** What is being named: a new phase, a new Task in one, or something that has a name already. */
type Naming = Readonly<{ kind: 'phase' }> | Readonly<{ kind: 'task'; into: TriageJobTask }> | Readonly<{ kind: 'rename'; task: TriageJobTask }>;
/** A move or a new place that landed, and what puts it back. */
type Change = Readonly<{ key: string; title: string; detail: string; undo: () => Promise<unknown> }>;

export type TriageJobEditing = Readonly<{
  addPhase: (() => void) | null;
  addTask: ((into: TriageJobTask) => void) | null;
  rename: (task: TriageJobTask) => void;
  /** Asks where to; `null` where a Task can only stand where it stands. */
  move: (piece: TriageJobPiece, destinations?: TriageJobModel) => (() => void) | null;
  /** Changes a phase's place with its neighbour; `null` where the order is not this person's. */
  place: ((phase: TriageJobTask, beside: TriageJobTask, placement: 'before' | 'after') => void) | null;
  remove: (task: TriageJobTask) => void;
  /** The yes to work that came back, and what stopped it, which stands with the card it was given on. */
  accept: Readonly<{ press: (task: TriageJobTask) => void; busy: boolean; notice: React.ReactNode }>;
  /** Makes a Task or phase wait for another one, or no longer. */
  connect: (task: TriageJobTask, blocker: TriageJobTask, wait: boolean) => void;
  /** The name field of something new is open, in place of the rows that add. */
  adding: boolean;
  /** What stands at one row: its name field in the row's place, or beneath it what a change did. */
  at: Readonly<{ key: string; instead: boolean; content: React.ReactNode }> | null;
  /** The name field of something new, and what a write said, where the person is looking. */
  foot: React.ReactNode;
  window: React.ReactNode;
}>;

/** Shaping a job from its page. A deletion asks through its own Action, so nothing here asks a second time. */
export function useTriageJobEditing(edits: Edits, words: TriageJobWords, job: TriageJobModel): TriageJobEditing {
  const { text, count } = words;
  const host = usePluginHostApi();
  const [naming, setNaming] = React.useState<Naming | null>(null);
  const [moving, setMoving] = React.useState<TriageJobMoveSelection | null>(null);
  const [change, setChange] = React.useState<Change | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [failure, setFailure] = React.useState<TaskWritePresentationResult | null>(null);
  const [accepting, setAccepting] = React.useState(false);
  const run = <Result,>(write: () => Promise<Result>, then?: (result: Result) => void, accept = false) => {
    setBusy(true); setFailure(null); setAccepting(accept);
    void write().then(result => {
      const stopped = readJobWriteFailure(result);
      if (stopped === null) then?.(result); else setFailure(stopped);
    }, error => setFailure(triageTaskWriteInvocationFailureV1(error))).finally(() => setBusy(false));
  };
  const start = (next: Naming) => { setChange(null); setFailure(null); setNaming(next); };
  const field = naming === null ? null : (
    <NameField key={naming.kind === 'rename' ? naming.task.key : naming.kind} busy={busy}
      label={naming.kind === 'phase' ? text('plugins.triage.tasks.job.phaseName', 'Name of the phase')
        : naming.kind === 'task' ? text('plugins.triage.tasks.job.taskName', 'What has to be done?') : text('plugins.triage.tasks.job.newName', 'New name')}
      initial={naming.kind === 'rename' ? naming.task.title : ''} cancel={text('plugins.triage.tasks.job.cancel', 'Cancel')}
      submit={naming.kind === 'rename' ? text('plugins.triage.tasks.job.rename', 'Rename') : text('plugins.triage.tasks.job.add', 'Add')}
      onCancel={() => { setNaming(null); setFailure(null); }}
      onSubmit={title => run<unknown>(() => naming.kind === 'phase' ? edits.addPhase!(title) : naming.kind === 'task' ? edits.addTask(naming.into, title) : edits.rename(naming.task, title), () => setNaming(null))} />
  );
  const { placePhase } = edits;
  return {
    addPhase: edits.addPhase === null ? null : () => start({ kind: 'phase' }),
    addTask: into => start({ kind: 'task', into }),
    rename: task => start({ kind: 'rename', task }),
    move: (piece, destinations = job) => canMoveTriageJobPiece(destinations, piece)
      ? () => { setChange(null); setMoving({ job: destinations, piece }); } : null,
    place: placePhase === null ? null : (phase, beside, placement) => { setChange(null); run(() => placePhase(phase, beside, placement), () => setChange({
      key: phase.key, title: text('plugins.triage.tasks.job.placed', '“{name}” moved', { name: phase.title }),
      detail: text('plugins.triage.tasks.job.onlyPlace', 'Only its place. What waits for what stays the same.'),
      undo: () => placePhase(phase, beside, placement === 'before' ? 'after' : 'before'),
    })); },
    connect: (task, blocker, wait) => run(() => edits.connect(task, blocker, wait)),
    remove: task => { setChange(null); run(() => edits.remove(task), result => {
      if (result.kind === 'deleted') sayTriageTaskDeleted(host, text, count, task.title, result);
    }); },
    accept: { press: task => { setChange(null); run(() => edits.accept(task), undefined, true); }, busy: accepting && busy,
      notice: accepting && failure !== null ? <TaskWriteNotice result={failure} context={{ sourceName: 'Happier', operation: 'edit' }} /> : null },
    adding: naming !== null && naming.kind !== 'rename',
    at: naming?.kind === 'rename' ? { key: naming.task.key, instead: true, content: field }
      : change === null ? null : { key: change.key, instead: false, content: <TriageJobChangeNotice text={text} title={change.title} detail={change.detail} undoing={busy}
        onUndo={() => run(change.undo, () => setChange(null))} onClose={() => setChange(null)} /> },
    foot: (naming === null || naming.kind === 'rename') && (failure === null || accepting) ? null : <Stack gap="small">
      {naming?.kind === 'rename' ? null : field}
      <TaskWriteNotice result={accepting ? null : failure} context={{ sourceName: 'Happier', operation: 'edit' }} />
    </Stack>,
    window: <TriageJobMoveWindow selection={moving} text={text} onClose={() => setMoving(null)} onMove={({ job, piece }, to, place) => {
      setMoving(null);
      const from = job.phases.find(phase => phase.key === piece.phaseKey)?.task ?? job.root;
      // The move gave the Task a new version, so the way back names none.
      const { version: _version, ...moved } = piece;
      run(() => edits.movePiece(piece, to), () => setChange({
        key: piece.key, title: to.key === job.root.key
          ? text('plugins.triage.tasks.job.isDirect', '“{name}” stands directly in the job now', { name: piece.title })
          : text('plugins.triage.tasks.job.isIn', '“{name}” is in {place} now', { name: piece.title, place }),
        detail: text('plugins.triage.tasks.job.orderStays', 'What waits for what stays the same.'),
        undo: () => edits.movePiece(moved, from),
      }));
    }} />,
  };
}

/** `null` when the write landed or the person declined its confirmation; otherwise what stopped it. */
function readJobWriteFailure(result: unknown): TaskWritePresentationResult | null {
  if (result === null || typeof result !== 'object') return null;
  // Its review waits for the person; nothing has been refused.
  if (isPluginActionApprovalRequestCreated(result)) return null;
  if ('kind' in result) {
    const { kind } = result as Readonly<{ kind: string }>;
    return kind === 'applied' || kind === 'deleted' || kind === 'cancelled' ? null : result as TaskWritePresentationResult;
  }
  const { status } = result as Readonly<{ status?: unknown }>;
  if (status === 'applied' || status === 'deleted' || status === 'cancelled') return null;
  return internalTaskWriteFailureV1(result as Parameters<typeof internalTaskWriteFailureV1>[0]);
}

function NameField(props: Readonly<{
  label: string; initial: string; submit: string; cancel: string; busy: boolean; onSubmit: (title: string) => void; onCancel: () => void;
}>): React.ReactElement {
  const [value, setValue] = React.useState(props.initial);
  const title = value.trim();
  const ready = title !== '' && title !== props.initial && !props.busy;
  const submit = () => { if (ready) props.onSubmit(title); };
  return (
    <Row gap="xsmall" align="center">
      <Stack grow><Form.TextField presentation="field" label={props.label} placeholder={props.label} value={value} onChange={setValue} autoFocus
        onSubmitEditing={submit} onEscape={() => { props.onCancel(); return true; }} /></Stack>
      <Button title={props.cancel} variant="plain" size="small" onPress={props.onCancel} />
      <Button title={props.submit} variant="primary" size="small" disabled={!ready} onPress={submit} />
    </Row>
  );
}
