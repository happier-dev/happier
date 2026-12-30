import * as React from 'react';
import { isPluginActionApprovalRequestCreated } from '@happier-dev/plugin-sdk/actions';
import { Banner, Button, Form, IconButton, Icon, Row, Stack } from '@happier-dev/plugin-ui';
import type { TriageTaskWriteResultV1 } from '@happier-dev/triage-protocol/v1';
import { taskWriteMessage } from '../../taskWriteMessage.js';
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
  remove: (task: TriageJobTask, phase: boolean) => void;
  /** Makes a Task or phase wait for another one, or no longer. */
  connect: (task: TriageJobTask, blocker: TriageJobTask, wait: boolean) => void;
  /** The name field and what a write said, where the person is looking. */
  foot: React.ReactNode;
}>;

/** Shaping a job from its page. A deletion asks through its own Action, so nothing here asks a second time. */
export function useTriageJobEditing(edits: Edits, words: TriageJobWords): TriageJobEditing {
  const { text } = words;
  const [naming, setNaming] = React.useState<Naming | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [failure, setFailure] = React.useState<string | null>(null);
  const run = (write: () => Promise<unknown>, then?: () => void) => {
    setBusy(true); setFailure(null);
    void write().then(result => {
      const said = readJobWriteFailure(result, words);
      if (said === null) then?.(); else setFailure(said);
    }, () => setFailure(text('plugins.triage.tasks.job.writeFailed', 'This couldn’t be saved. Try again.'))).finally(() => setBusy(false));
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
    remove: (task, phase) => run(() => phase ? edits.deletePhase(task) : edits.deleteTask(task)),
    foot: field === null && failure === null ? null : <Stack gap="small">
      {field}
      {failure === null ? null : <Banner tone="warning" title={failure} />}
    </Stack>,
  };
}

/** `null` when the write landed or the person declined its confirmation; otherwise what stopped it, in words. */
function readJobWriteFailure(result: unknown, words: TriageJobWords): string | null {
  if (result === null || typeof result !== 'object') return null;
  // Its review waits for the person; nothing has been refused.
  if (isPluginActionApprovalRequestCreated(result)) return null;
  if ('kind' in result) {
    const settled = result as TriageTaskWriteResultV1;
    return settled.kind === 'applied' ? null : taskWriteMessage(words.text, settled);
  }
  const { status, reason } = result as Readonly<{ status?: unknown; reason?: unknown }>;
  if (status === 'applied' || status === 'deleted' || status === 'cancelled') return null;
  if (status === 'uncertain') return words.text('plugins.triage.tasks.job.unsure', 'It isn’t certain yet whether this was saved. The page shows it as soon as it is.');
  return taskWriteMessage(words.text, { kind: 'refused', reason: typeof reason === 'string' ? reason : String(status) } as TriageTaskWriteResultV1);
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
