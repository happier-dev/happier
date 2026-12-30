import * as React from 'react';
import { isPluginActionApprovalRequestCreated } from '@happier-dev/plugin-sdk/actions';
import { Button, Form, IconButton, Icon, Row, Stack } from '@happier-dev/plugin-ui';
import { triageTaskWriteInvocationFailureV1 } from '../../../actions/taskWriteFailure.js';
import { internalTaskWriteFailureV1 } from '../../../internalTasks/source.js';
import type { TaskWritePresentationResult } from '../../taskWriteMessage.js';
import { TaskWriteNotice } from '../TaskWriteNotice.js';
import type { TriageJobPhase, TriageJobTask } from './jobModel.js';
import type { useTriageJobEdits } from './useTriageJobEdits.js';
import type { TriageJobWords } from './jobWords.js';

type Edits = ReturnType<typeof useTriageJobEdits>;
/** What is being named: a new phase, a new Task in one, or something that has a name already. */
type Naming = Readonly<{ kind: 'phase' }> | Readonly<{ kind: 'task'; into: TriageJobTask }> | Readonly<{ kind: 'rename'; task: TriageJobTask }>;

export type TriageJobEditing = Readonly<{
  addPhase: (() => void) | null;
  addTask: ((into: TriageJobTask) => void) | null;
  rename: (task: TriageJobTask) => void;
  move: (piece: TriageJobTask, to: TriageJobPhase) => void;
  remove: (task: TriageJobTask) => void;
  /** Makes a Task or phase wait for another one, or no longer. */
  connect: (task: TriageJobTask, blocker: TriageJobTask, wait: boolean) => void;
  /** The name field is open, in place of the rows that add. */
  naming: boolean;
  /** The name field and what a write said, where the person is looking. */
  foot: React.ReactNode;
}>;

/** Shaping a job from its page. A deletion asks through its own Action, so nothing here asks a second time. */
export function useTriageJobEditing(edits: Edits, words: TriageJobWords): TriageJobEditing {
  const { text } = words;
  const [naming, setNaming] = React.useState<Naming | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [failure, setFailure] = React.useState<TaskWritePresentationResult | null>(null);
  const run = (write: () => Promise<unknown>, then?: () => void) => {
    setBusy(true); setFailure(null);
    void write().then(result => {
      const stopped = readJobWriteFailure(result);
      if (stopped === null) then?.(); else setFailure(stopped);
    }, error => setFailure(triageTaskWriteInvocationFailureV1(error))).finally(() => setBusy(false));
  };
  const field = naming === null ? null : (
    <NameField key={naming.kind === 'rename' ? naming.task.key : naming.kind} words={words} busy={busy}
      label={naming.kind === 'phase' ? text('plugins.triage.tasks.job.phaseName', 'Name of the phase')
        : naming.kind === 'task' ? text('plugins.triage.tasks.job.taskName', 'Name of the Task') : text('plugins.triage.tasks.job.newName', 'New name')}
      initial={naming.kind === 'rename' ? naming.task.title : ''} submit={naming.kind === 'rename' ? text('plugins.triage.tasks.job.save', 'Save') : text('plugins.triage.tasks.job.add', 'Add')}
      onCancel={() => { setNaming(null); setFailure(null); }}
      onSubmit={title => run(() => naming.kind === 'phase' ? edits.addPhase!(title) : naming.kind === 'task' ? edits.addTask(naming.into, title) : edits.rename(naming.task, title), () => setNaming(null))} />
  );
  return {
    addPhase: edits.addPhase === null ? null : () => setNaming({ kind: 'phase' }),
    addTask: into => setNaming({ kind: 'task', into }),
    rename: task => setNaming({ kind: 'rename', task }),
    move: (piece, to) => { const target = to.task; if (target !== null) run(() => edits.movePiece(piece, target)); },
    connect: (task, blocker, wait) => run(() => edits.connect(task, blocker, wait)),
    remove: task => run(() => edits.remove(task)),
    naming: field !== null,
    foot: field === null && failure === null ? null : <Stack gap="small">
      {field}
      <TaskWriteNotice result={failure} context={{ sourceName: 'Happier', operation: 'edit' }} />
    </Stack>,
  };
}

/** `null` when the write landed or the person declined its confirmation; otherwise what stopped it. */
function readJobWriteFailure(result: unknown): TaskWritePresentationResult | null {
  if (result === null || typeof result !== 'object') return null;
  // Its review waits for the person; nothing has been refused.
  if (isPluginActionApprovalRequestCreated(result)) return null;
  if ('kind' in result) {
    const settled = result as TaskWritePresentationResult;
    return settled.kind === 'applied' ? null : settled;
  }
  const { status } = result as Readonly<{ status?: unknown }>;
  if (status === 'applied' || status === 'deleted' || status === 'cancelled') return null;
  return internalTaskWriteFailureV1(result as Parameters<typeof internalTaskWriteFailureV1>[0]);
}

function NameField(props: Readonly<{
  words: TriageJobWords; label: string; initial: string; submit: string; busy: boolean; onSubmit: (title: string) => void; onCancel: () => void;
}>): React.ReactElement {
  const [value, setValue] = React.useState(props.initial);
  const title = value.trim();
  const ready = title !== '' && title !== props.initial && !props.busy;
  const submit = () => { if (ready) props.onSubmit(title); };
  return (
    <Row gap="small" align="center">
      <Stack grow><Form.TextField presentation="field" label={props.label} placeholder={props.label} value={value} onChange={setValue} autoFocus
        onSubmitEditing={submit} onEscape={() => { props.onCancel(); return true; }} /></Stack>
      <Button title={props.submit} variant="primary" disabled={!ready} onPress={submit} />
      <IconButton icon={<Icon name="close" tone="secondary" />} accessibilityLabel={props.words.text('plugins.triage.tasks.job.cancel', 'Cancel')} onPress={props.onCancel} />
    </Row>
  );
}
