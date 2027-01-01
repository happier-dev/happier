import * as React from 'react';
import type { TriageEntryRefV1 } from '@happier-dev/triage-protocol/v1';
import { isPluginActionApprovalRequestCreated } from '@happier-dev/plugin-sdk/actions';
import { Stack, usePluginHostApi } from '@happier-dev/plugin-ui';
import { triageTaskWriteInvocationFailureV1 } from '../../../actions/taskWriteFailure.js';
import { sameTriageEntryReference } from '../../../corpus/identity/components.js';
import { internalTaskRef, internalTaskWriteFailureV1, readIssueTaskFacts, type TaskList } from '../../../internalTasks/source.js';
import { triageEntryRowKey } from '../../../projection/listWindow.js';
import { taskWriteMessage, taskWriteNoticeMessage, type TaskWritePresentationResult } from '../../taskWriteMessage.js';
import { TaskWriteNotice } from '../TaskWriteNotice.js';
import { canMoveTriageJobPiece, TriageJobMoveWindow, type TriageJobMoveSelection } from './JobMove.js';
import { TriageJobNameField, TriageJobTaskField, type TriageJobIssueTask } from './JobTaskField.js';
import { useTriageJobNoticeSeat, type TriageJobNotice } from './JobNotice.js';
import type { TriageJobModel, TriageJobPiece, TriageJobTask } from './jobModel.js';
import { readTriageJobYes, triageJobAfterYes, triageJobAfterYesTitle, type TriageJobYes } from './jobYes.js';
import type { TriageJobRead } from './useTriageJob.js';
import type { TriageJobIssueTaskChoice, useTriageJobEdits } from './useTriageJobEdits.js';
import { CHANGED, useHeldTaskDeletion, type HeldDeletionTask } from './useHeldTaskDeletion.js';
import type { TriageDetailRefresh } from '../useTriagePostMutationRow.js';
import type { TriageJobWords } from './jobWords.js';

type Edits = ReturnType<typeof useTriageJobEdits>;
/** What is being named: a new phase, a new Task in one, or something that has a name already. */
type Naming = Readonly<{ kind: 'phase' }> | Readonly<{ kind: 'task'; into: TriageJobTask }> | Readonly<{ kind: 'rename'; task: TriageJobTask }>;
type IssueChoices = Readonly<{
  issue: TriageEntryRefV1;
  choices: readonly Readonly<{ task: TriageJobIssueTaskChoice; title: string }>[];
  choose: (task: TriageJobIssueTaskChoice) => void;
}>;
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
  remove: (task: HeldDeletionTask) => Promise<void> | undefined;
  /** Sends a deletion the page still holds back, and settles with the Home's answer. */
  settleDeletion: ReturnType<typeof useHeldTaskDeletion>['settleDeletion'];
  /** Admits the Task's Accept and gives its settlement the card while it is current. */
  prepareOwnAccept: (yes: TriageJobYes | undefined, signal: AbortSignal) => Promise<(() => void) | null>;
  /** The yes to work that came back, and what stopped it, which stands with the card it was given on. */
  accept: Readonly<{ press: (task: TriageJobTask) => void; busy: boolean; notice: React.ReactNode }>;
  /** Makes a Task or phase wait for another one, or no longer. */
  connect: (task: TriageJobTask, blocker: TriageJobTask, wait: boolean) => void;
  /** Writes a new Task beside the open one, before or after it, in one press. */
  addBeside: (task: TriageJobTask, into: TriageJobTask, title: string, place: 'before' | 'after') => void;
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
  onApplied: TriageDetailRefresh;
  onOpen: (task: TriageJobTask) => void;
  narrow: boolean;
  /** What the page leaves out until the Home has deleted it too. */
  setRemoved: React.Dispatch<React.SetStateAction<readonly string[]>>;
  /** Which Agent works on what, by its name. */
  activity: TriageJobRead['activity'] | undefined;
  /** The surrounding job for a yes to the Task open on its own page. */
  ownYesJob?: TriageJobModel | null;
  refreshOwnYes?: TriageDetailRefresh | undefined;
}>): TriageJobEditing {
  const { text } = words;
  const host = usePluginHostApi();
  const { activity, entryKey, ownYesJob } = page;
  const describeYes = React.useCallback((yes: TriageJobYes) => {
    const acceptedJob = yes.task.key === entryKey ? ownYesJob ?? job : job;
    return {
      title: triageJobAfterYesTitle(text, acceptedJob, yes),
      detail: triageJobAfterYes(text, acceptedJob, yes, activity),
    };
  }, [activity, entryKey, job, ownYesJob, text]);
  const deletion = useHeldTaskDeletion({ ...page, describeYes });
  const { begin, busy, card, changes, leaving, retireNotice, send, setBusy, setNotice, settleDeletion, waiting } = deletion;
  const [naming, setNaming] = React.useState<Naming | null>(null);
  const [issueChoices, setIssueChoices] = React.useState<IssueChoices | null>(null);
  const [moving, setMoving] = React.useState<TriageJobMoveSelection | null>(null);
  const [failure, setFailure] = React.useState<Stopped | null>(null);
  const [accepting, setAccepting] = React.useState(false);
  const beginWrite = () => { setFailure(null); return begin(); };
  const run = <Result,>(write: () => Promise<Result>, then?: (result: Result, change: number) => void, accept = false, intercept?: (result: Result) => boolean) => {
    if (waiting.current) { setAccepting(accept); setFailure(CHANGED); return; }
    const change = beginWrite(); setAccepting(accept);
    void send(write).then(result => {
      if (intercept?.(result)) return;
      const stopped = readJobWriteFailure(result);
      if (stopped === null) then?.(result, change); else setFailure(stopped);
    }, error => setFailure(triageTaskWriteInvocationFailureV1(error))).finally(() => setBusy(false));
  };
  /** One press on a row: the card says what it did, or what did not happen and why. */
  const press = <Result,>(write: () => Promise<Result>, unchanged: string | (() => string), done?: (result: Result) => TriageJobNotice | null) => {
    const said = () => typeof unchanged === 'string' ? unchanged : unchanged();
    if (waiting.current) { setNotice({ title: said(), stopped: CHANGED }); return; }
    const change = beginWrite(); setAccepting(false);
    const stop = async (stopped: Stopped) => {
      const context = { sourceName: 'Happier', operation: 'edit' } as const;
      const uncertain = stopped.kind === 'uncertain'
        ? taskWriteMessage(text, { ...stopped, message: undefined }, context) : undefined;
      if (changes.current !== change) {
        const message = uncertain ?? [said(), await taskWriteNoticeMessage(host, text, stopped, context)].join('\n');
        await host.notify(message).catch(() => {});
        return;
      }
      setNotice(uncertain !== undefined ? { persistent: true, title: uncertain }
        : { title: said(), stopped,
          ...(stopped.kind === 'failed' ? { press: { kind: 'again', run: () => press(write, unchanged, done) } } : {}) });
    };
    void send(write).then(result => {
      const stopped = readJobWriteFailure(result);
      if (stopped !== null) return stop(stopped);
      // A later change has the card, and may have taken away what this one's Undo leads back to.
      if (changes.current === change) setNotice(done?.(result) ?? null);
    }, error => stop(triageTaskWriteInvocationFailureV1(error))).finally(() => {
      if (changes.current === change) setBusy(false);
    });
  };
  const remove: TriageJobEditing['remove'] = task => deletion.remove(task, job.phases.find(phase => phase.key === task.key), () => {
    setFailure(null);
    setNaming(null);
  });
  const accepted = (yes: TriageJobYes, refresh?: TriageDetailRefresh) => setNotice({
    yes, accepted: true, title: yes.title, ...(yes.waitsForMerge ? {} : { press: { kind: 'undo', run: () => press(() => edits.takeBackAccept(yes.task, refresh),
      text('plugins.triage.tasks.job.staysDone', '“{name}” stays done', { name: yes.task.title })) } }),
  });
  const prepareOwnAccept: TriageJobEditing['prepareOwnAccept'] = async (yes, signal) => {
    if (signal.aborted) return null;
    if (waiting.current) {
      void host.notify(taskWriteMessage(text, CHANGED)).catch(() => {});
      return null;
    }
    const change = beginWrite();
    setAccepting(false);
    return send(async () => {
      setBusy(false);
      if (signal.aborted) return null;
      return () => { if (yes !== undefined && changes.current === change) accepted(yes, page.refreshOwnYes); };
    });
  };
  useTriageJobNoticeSeat(card);
  const notMoved = (name: string) => text('plugins.triage.tasks.job.notMoved', '“{name}” didn’t move', { name });
  const start = (next: Naming) => { retireNotice(); setFailure(null); setIssueChoices(null); setNaming(next); };
  const submitIssue = (into: TriageJobTask, issue: TriageEntryRefV1, title: string, useTask?: TriageJobIssueTaskChoice) => {
    setIssueChoices(null);
    run(() => edits.addTask(into, title, undefined, issue, useTask), () => setNaming(null), false, result => {
      if (isPluginActionApprovalRequestCreated(result) || result.status !== 'task_choices') return false;
      setIssueChoices({ issue, choices: result.choices, choose: task => submitIssue(into, issue, title, task) });
      return true;
    });
  };
  const issueTaskRow = (ref: TriageEntryRefV1): TriageJobIssueTask | undefined => {
    const viewer = page.lastRead?.scope.accountId;
    const about = new Set(page.lastRead?.todos.flatMap(todo => todo.about !== undefined && sameTriageEntryReference(todo.about, ref)
      ? [triageEntryRowKey(internalTaskRef(todo.id, todo.ownerAccountId ?? viewer!, viewer!))] : []));
    const piece = job.pieces.find(candidate => about.has(candidate.key) && candidate.group !== 'done' && candidate.group !== 'canceled');
    return piece === undefined ? undefined : { state: words.group[piece.group], open: () => page.onOpen(piece) };
  };
  const choiceTasks = issueChoices?.choices.map(({ task, title }) => {
    const viewer = page.lastRead?.scope.accountId ?? '';
    const id = triageEntryRowKey(internalTaskRef(task.taskId, task.ownerAccountId, viewer));
    const read = page.lastRead?.todos.find(todo => todo.id === task.taskId && (todo.ownerAccountId ?? viewer) === task.ownerAccountId);
    return { id, title, ...(read === undefined ? {} : { facts: readIssueTaskFacts(read) }), open: () => issueChoices.choose(task) };
  });
  const field = naming === null ? null : naming.kind === 'task' ? (
    <TriageJobTaskField key="task" busy={busy} narrow={page.narrow} words={words} inJob={issueTaskRow}
      choices={issueChoices === null || choiceTasks === undefined ? null : { issue: issueChoices.issue, tasks: choiceTasks }}
      onChange={() => setIssueChoices(null)}
      onCancel={() => { if (issueChoices !== null) { setIssueChoices(null); return; } setNaming(null); setFailure(null); }}
      onAdd={(title, issue) => { if (issue !== undefined) submitIssue(naming.into, issue, title); else run(() => edits.addTask(naming.into, title), () => setNaming(null)); }} />
  ) : (
    <TriageJobNameField key={naming.kind === 'rename' ? naming.task.key : naming.kind} busy={busy}
      label={naming.kind === 'phase' ? text('plugins.triage.tasks.job.phaseName', 'Name of the phase') : text('plugins.triage.tasks.job.newName', 'New name')}
      initial={naming.kind === 'rename' ? naming.task.title : ''} cancel={text('plugins.triage.tasks.job.cancel', 'Cancel')}
      submit={naming.kind === 'rename' ? text('plugins.triage.tasks.job.rename', 'Rename') : text('plugins.triage.tasks.job.add', 'Add')}
      onCancel={() => { setNaming(null); setFailure(null); }}
      onSubmit={title => run<unknown>(() => naming.kind === 'phase' ? edits.addPhase!(title) : edits.rename(naming.task, title), () => setNaming(null))} />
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
    addBeside: (task, into, title, place) => {
      const nothing = text('plugins.triage.tasks.job.nothingChanged', 'Nothing changed for “{name}”', { name: task.title });
      if (place === 'after') { press(() => edits.addAfter(task, into, title), nothing); return; }
      const need = edits.addNeed(task, into, title);
      press<unknown>(need.write, () => need.made()
        ? text('plugins.triage.tasks.job.addedNotLinked', '“{title}” was added, but “{name}” doesn’t wait for it yet', { title, name: task.title }) : nothing);
    },
    remove,
    settleDeletion,
    prepareOwnAccept,
    accept: { press: task => {
      const yes = readTriageJobYes(text, job, task);
      // A later change has the card.
      run(() => edits.accept(task), (result, change) => {
        if (result.kind === 'applied' && changes.current === change) accepted(yes);
      }, true);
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

const NOT_KEPT = Promise.resolve(false);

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
