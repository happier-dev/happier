import * as React from 'react';
import { isPluginActionApprovalRequestCreated } from '@happier-dev/plugin-sdk/actions';
import type { PluginUiHeldAction } from '@happier-dev/plugin-sdk/ui';
import { Button, Form, Row, Stack, usePluginSurfaceVisible } from '@happier-dev/plugin-ui';
import { triageTaskWriteInvocationFailureV1 } from '../../../actions/taskWriteFailure.js';
import { internalTaskWriteFailureV1, type TaskList } from '../../../internalTasks/source.js';
import { isHomeUnreachable, taskWriteMessage, taskWriteNoticeMessage, type TaskWritePresentationResult } from '../../taskWriteMessage.js';
import { triageTaskDeletedDetail } from '../taskGraphActions.js';
import { TaskWriteNotice } from '../TaskWriteNotice.js';
import { canMoveTriageJobPiece, TriageJobMoveWindow, type TriageJobMoveSelection } from './JobMove.js';
import { TriageJobNoticeCard, useTriageJobNoticeSeat, type TriageJobNotice } from './JobNotice.js';
import { countJobTaskWaiters, jobInventoryTaskKey, type TriageJobModel, type TriageJobPhase, type TriageJobPiece, type TriageJobTask } from './jobModel.js';
import { readTriageJobYes, triageJobAfterYes, triageJobAfterYesTitle, type TriageJobYes } from './jobYes.js';
import type { TriageJobRead } from './useTriageJob.js';
import type { useTriageJobEdits } from './useTriageJobEdits.js';
import type { TriageJobWords } from './jobWords.js';

type Edits = ReturnType<typeof useTriageJobEdits>;
/** What is being named: a new phase, a new Task in one, or something that has a name already. */
type Naming = Readonly<{ kind: 'phase' }> | Readonly<{ kind: 'task'; into: TriageJobTask }> | Readonly<{ kind: 'rename'; task: TriageJobTask }>;
type Stopped = Exclude<TaskWritePresentationResult, { kind: 'applied' }>;

export type TriageJobEditing = Readonly<{
  addPhase: (() => void) | null;
  addTask: ((into: TriageJobTask) => void) | null;
  rename: (task: TriageJobTask) => void;
  /** Asks where to; `null` where a Task can only stand where it stands. */
  move: (piece: TriageJobPiece, destinations?: TriageJobModel) => (() => void) | null;
  /** Changes a phase's place with its neighbour; `null` where the order is not this person's. */
  place: ((phase: TriageJobTask, beside: TriageJobTask, placement: 'before' | 'after') => void) | null;
  /** Takes a phase or Task off the page and offers Undo; the Home hears of it once that offer has gone. */
  remove: (task: TriageJobTask) => void;
  /** Sends a deletion the page still holds back, and settles with the Home's answer. */
  settleDeletion: () => Promise<unknown>;
  /** The yes to work that came back, and what stopped it, which stands with the card it was given on. */
  accept: Readonly<{ press: (task: TriageJobTask) => void; busy: boolean; notice: React.ReactNode }>;
  /** Says what a yes that has landed did to the job, with the way back. */
  accepted: (yes: TriageJobYes) => void;
  /** Makes a Task or phase wait for another one, or no longer. */
  connect: (task: TriageJobTask, blocker: TriageJobTask, wait: boolean) => void;
  /** The name field of something new is open, in place of the rows that add. */
  adding: boolean;
  /** A row's own name field, in the row's place. */
  at: Readonly<{ key: string; content: React.ReactNode }> | null;
  /** The name field of something new, and what a write said, where the person is looking. */
  foot: React.ReactNode;
  window: React.ReactNode;
}>;

/** Shaping a job from its page. A deletion asks through its own Action, so nothing here asks a second time. */
export function useTriageJobEditing(edits: Edits, words: TriageJobWords, job: TriageJobModel, page: Readonly<{
  entryKey: string;
  lastRead: TaskList | undefined;
  /** What the page leaves out until the Home has deleted it too. */
  setRemoved: React.Dispatch<React.SetStateAction<readonly string[]>>;
  /** Which Agent works on what, by its name. */
  activity: TriageJobRead['activity'] | undefined;
}>): TriageJobEditing {
  const { text, count } = words;
  const { entryKey, lastRead, setRemoved } = page;
  const visible = usePluginSurfaceVisible();
  const active = React.useRef(false);
  /** The deletion Undo can still take back. */
  const pending = React.useRef<PluginUiHeldAction | null>(null);
  /** Settles with the last deletion that was sent, so what comes after it meets the job as it then is. */
  const deleted = React.useRef<Promise<unknown>>(SETTLED);
  /** The phase the page left out last, and whether the Home kept it after all. */
  const leaving = React.useRef<Readonly<{ phase: TriageJobPhase; kept: Promise<boolean> }> | null>(null);
  /**
   * A change was pressed that the Home has not been given yet: it waits for a deletion, or is one the page does not show.
   * What is on the page is then about to change, so nothing further is built on it.
   */
  const waiting = React.useRef(false);
  /** Counts the person's changes: a later one may need the card, so an earlier refusal goes to the App's notice. */
  const changes = React.useRef(0);
  React.useLayoutEffect(() => {
    active.current = visible;
    return () => {
      active.current = false;
      pending.current?.send();
    };
  }, [entryKey, visible]);
  const [naming, setNaming] = React.useState<Naming | null>(null);
  const [moving, setMoving] = React.useState<TriageJobMoveSelection | null>(null);
  const [notice, setNotice] = React.useState<TriageJobNotice & Readonly<{ yes?: TriageJobYes }> | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [failure, setFailure] = React.useState<Stopped | null>(null);
  const [accepting, setAccepting] = React.useState(false);
  const retireNotice = React.useCallback(() => {
    pending.current?.send();
    pending.current = null;
    setNotice(null);
  }, []);
  const settleDeletion = React.useCallback(() => { retireNotice(); return deleted.current; }, [retireNotice]);
  const begin = () => { retireNotice(); setBusy(true); setFailure(null); waiting.current = true; return ++changes.current; };
  const send = <Result,>(write: () => Promise<Result>) => deleted.current.then(() => { waiting.current = false; return write(); });
  const run = <Result,>(write: () => Promise<Result>, then?: (result: Result) => void, accept = false) => {
    if (waiting.current) { setAccepting(accept); setFailure(CHANGED); return; }
    begin(); setAccepting(accept);
    void send(write).then(result => {
      const stopped = readJobWriteFailure(result);
      if (stopped === null) then?.(result); else setFailure(stopped);
    }, error => setFailure(triageTaskWriteInvocationFailureV1(error))).finally(() => setBusy(false));
  };
  /** One press on a row: the card says what it did, or what did not happen and why. */
  const press = <Result,>(write: () => Promise<Result>, unchanged: string, done?: (result: Result) => TriageJobNotice | null) => {
    if (waiting.current) { setNotice({ title: unchanged, stopped: CHANGED }); return; }
    const change = begin(); setAccepting(false);
    const stop = (stopped: Stopped) => setNotice(stopped.kind === 'uncertain'
      // Nobody knows whether it landed, so nothing is claimed and nothing is sent twice.
      ? { persistent: true, title: taskWriteMessage(text, { ...stopped, message: undefined }, { sourceName: 'Happier', operation: 'edit' }) }
      : { title: unchanged, stopped,
        // A later change may have taken away what this one points at.
        ...(stopped.kind === 'failed' && changes.current === change ? { press: { kind: 'again', run: () => press(write, unchanged, done) } } : {}) });
    void send(write).then(result => {
      const stopped = readJobWriteFailure(result);
      if (stopped !== null) stop(stopped);
      // A later change has the card, and may have taken away what this one's Undo leads back to.
      else if (changes.current === change) setNotice(done?.(result) ?? null);
    }, error => stop(triageTaskWriteInvocationFailureV1(error))).finally(() => setBusy(false));
  };
  const remove: TriageJobEditing['remove'] = task => {
    const unchanged = text('plugins.triage.tasks.job.stillThere', '“{name}” is still there', { name: task.title });
    if (waiting.current) { setNotice({ title: unchanged, stopped: CHANGED }); return; }
    const change = begin(); setNaming(null);
    let held: PluginUiHeldAction | undefined;
    const restore = () => { if (leaving.current?.phase.key === task.key) leaving.current = null; setRemoved(keys => keys.filter(key => key !== task.key)); };
    const context = { sourceName: 'Happier', operation: 'edit' } as const;
    const phase = job.phases.find(candidate => candidate.key === task.key);
    const answer: ReturnType<typeof edits.remove> = deleted.current.then(() => edits.remove(task, (admitted, expected) => {
      held = admitted;
      waiting.current = false;
      if (!active.current) {
        admitted.send();
        return;
      }
      pending.current = admitted;
      if (phase !== undefined) leaving.current = { phase, kept: answer.then(result => result.kind !== 'deleted') };
      setRemoved(keys => [...keys, task.key]);
      setBusy(false);
      const waiterCount = Math.max(lastRead === undefined ? 0 : countJobTaskWaiters(lastRead, task.key), expected.released.length);
      const detail = expected.group || expected.children > 0
        ? triageTaskDeletedDetail(text, count, { ...expected, group: expected.group === true })
        : waiterCount === 0 ? '' : count('tasks.job.notWaiting', waiterCount, {
          one: 'One Task doesn’t wait for it any more.', other: '{count} Tasks don’t wait for it any more.',
        });
      setNotice({
        title: text('plugins.triage.tasks.job.deleted', '“{name}” is deleted', { name: task.title }),
        ...(detail === '' ? {} : { detail }),
        press: { kind: 'undo', run: admitted.drop },
      });
      void admitted.decision.then(decision => {
        if (pending.current === admitted) {
          pending.current = null;
          setNotice(null);
        }
        if (decision === 'dropped') restore();
      });
    }));
    deleted.current = answer;
    void answer.then(async result => {
      if (held === undefined) { waiting.current = false; setBusy(false); }
      if (result.kind === 'deleted') return;
      if (held !== undefined && await held.decision === 'dropped') return;
      if (held !== undefined) restore();
      const stopped = readJobWriteFailure(result);
      if (stopped === null) return;
      if (!active.current || changes.current !== change) {
        if (held !== undefined) {
          const reason = await taskWriteNoticeMessage(held, text, stopped, context);
          held.notify([unchanged, reason].join('\n'));
        }
        return;
      }
      setNotice(stopped.kind === 'uncertain'
        ? { persistent: true, title: taskWriteMessage(text, { ...stopped, message: undefined }, context) }
        : { title: unchanged, stopped, ...(held === undefined && stopped.kind === 'failed'
          ? { press: { kind: 'again', run: () => remove(task) } } : {}) });
    });
  };
  // The Tasks were read again, so the Home answers: that it could not be reached is no longer true.
  React.useEffect(() => {
    setNotice(shown => shown?.stopped !== undefined && isHomeUnreachable(shown.stopped) ? null : shown);
    if (lastRead !== undefined) setRemoved(keys => {
      if (keys.length === 0) return keys;
      const present = new Set(lastRead.todos.map(task => jobInventoryTaskKey(task, lastRead.scope.accountId)));
      const remaining = keys.filter(key => present.has(key));
      return remaining.length === keys.length ? keys : remaining;
    });
  }, [lastRead, setRemoved]);
  const accepted = (yes: TriageJobYes) => setNotice({
    yes, accepted: true, title: yes.title, ...(yes.waitsForMerge ? {} : { press: { kind: 'undo', run: () => press(() => edits.takeBackAccept(yes.task),
      text('plugins.triage.tasks.job.staysDone', '“{name}” stays done', { name: yes.task.title })) } }),
  });
  const shown = React.useMemo(() => {
    if (notice?.yes === undefined) return notice;
    const detail = triageJobAfterYes(text, job, notice.yes, page.activity);
    return { ...notice, title: triageJobAfterYesTitle(text, job, notice.yes), ...(detail === undefined ? {} : { detail }) };
  }, [job, notice, page.activity, text]);
  const card = React.useMemo(() => shown === null ? null
    : <TriageJobNoticeCard text={text} notice={shown} busy={busy} onClose={retireNotice} />, [busy, retireNotice, shown, text]);
  useTriageJobNoticeSeat(card);
  const notMoved = (name: string) => text('plugins.triage.tasks.job.notMoved', '“{name}” didn’t move', { name });
  const start = (next: Naming) => { retireNotice(); setFailure(null); setNaming(next); };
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
  /** A deletion sent when the move window opened may have given the Task a new version since. */
  const latest = (piece: TriageJobPiece) => job.pieces.find(candidate => candidate.key === piece.key) ?? piece;
  return {
    addPhase: edits.addPhase === null ? null : () => start({ kind: 'phase' }),
    addTask: into => start({ kind: 'task', into }),
    rename: task => start({ kind: 'rename', task }),
    move: (piece, destinations = job) => canMoveTriageJobPiece(destinations, piece)
      ? () => {
        if (waiting.current) { setNotice({ title: notMoved(piece.title), stopped: CHANGED }); return; }
        retireNotice();
        const left = leaving.current;
        setMoving({ job: destinations, piece, kept: left?.phase.pieces.some(inside => inside.key === piece.key) ? left.kept : NOT_KEPT });
      } : null,
    place: placePhase === null ? null : (phase, beside, placement) => { press(() => placePhase(phase, beside, placement), notMoved(phase.title), result => isPluginActionApprovalRequestCreated(result) ? null : {
      title: text('plugins.triage.tasks.job.placed', '“{name}” moved', { name: phase.title }),
      detail: text('plugins.triage.tasks.job.onlyPlace', 'Only its place. What waits for what stays the same.'),
      press: { kind: 'undo', run: () => press(() => placePhase(phase, beside, placement === 'before' ? 'after' : 'before'), notMoved(phase.title)) },
    }); },
    connect: (task, blocker, wait) => press(() => edits.connect(task, blocker, wait),
      text('plugins.triage.tasks.job.nothingChanged', 'Nothing changed for “{name}”', { name: task.title })),
    remove,
    settleDeletion,
    accepted,
    accept: { press: task => {
      const yes = readTriageJobYes(text, job, task);
      // A later change has the card.
      run(() => edits.accept(task), () => { if (changes.current === change) accepted(yes); }, true);
      const change = changes.current;
    }, busy: accepting && busy,
      notice: accepting && failure !== null ? <TaskWriteNotice result={failure} context={{ sourceName: 'Happier', operation: 'edit' }} /> : null },
    adding: naming !== null && naming.kind !== 'rename',
    at: naming?.kind === 'rename' ? { key: naming.task.key, content: field } : null,
    foot: (naming === null || naming.kind === 'rename') && (failure === null || accepting) ? null : <Stack gap="small">
      {naming?.kind === 'rename' ? null : field}
      <TaskWriteNotice result={accepting ? null : failure} context={{ sourceName: 'Happier', operation: 'edit' }} />
    </Stack>,
    window: <TriageJobMoveWindow selection={moving} text={text} onClose={() => setMoving(null)} onMove={({ job, piece, kept }, to, place) => {
      setMoving(null);
      const from = job.phases.find(phase => phase.key === piece.phaseKey)?.task ?? job.root;
      // The move gave the Task a new version, so the way back names none.
      const { version: _version, ...moved } = piece;
      const waits = (key: string) => job.phases.some(phase => phase.key === key && phase.after.length + phase.waitsFor.length > 0);
      // Chosen while the Task stood outside a phase the Home then kept: that job was never there.
      press<unknown>(async () => await kept ? CHANGED : edits.movePiece(latest(piece), to), notMoved(piece.title), () => ({
        title: to.key === job.root.key
          ? text('plugins.triage.tasks.job.isDirect', '“{name}” stands directly in the job now', { name: piece.title })
          : text('plugins.triage.tasks.job.isIn', '“{name}” is in {place} now', { name: piece.title, place }),
        // A phase that waits holds its Tasks back too, so moving in or out of it does change what this one waits for.
        ...(waits(to.key) || waits(from.key) ? {} : { detail: text('plugins.triage.tasks.job.orderStays', 'What waits for what stays the same.') }),
        press: { kind: 'undo', run: () => press(() => edits.movePiece(moved, from), notMoved(piece.title)) },
      }));
    }} />,
  };
}

const SETTLED: Promise<unknown> = Promise.resolve();
const NOT_KEPT = Promise.resolve(false);
const CHANGED = { kind: 'refused', reason: 'task_graph_changed' } as const satisfies Stopped;

/** `null` when the write landed or the person declined its confirmation; otherwise what stopped it. */
function readJobWriteFailure(result: unknown): Stopped | null {
  if (result === null || typeof result !== 'object') return null;
  // Its review waits for the person; nothing has been refused.
  if (isPluginActionApprovalRequestCreated(result)) return null;
  if ('kind' in result) {
    const { kind } = result as Readonly<{ kind: string }>;
    return kind === 'applied' || kind === 'deleted' || kind === 'cancelled' ? null : result as Stopped;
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
