import * as React from 'react';
import { useSessionReadTitle, type PieceGroup, type PiecePictureMark } from '@happier-dev/plugin-ui/components';
import { usePluginTranslation, useSurfaceContext, type TaskStatusCategory } from '@happier-dev/plugin-ui';
import { describeTriageStoppedTask } from '../agentState.js';
import { formatTriageDateTime } from '../../triageIntlCache.js';
import { useTriagePluralCount, type TriagePluralCountV1 } from '../../pluralCount.js';
import { triageTaskStatusCategoryV1 } from '@happier-dev/triage-protocol/v1';
import { internalTaskStateV1 } from '../../../internalTasks/source.js';
import type { TodoReadinessV1 } from '@happier-dev/plugin-sdk/protocol';
import { projectTriageDisplayTextV1 } from '@happier-dev/triage-protocol/v1';
import { isFinishedTriageJobGroup, readTriageJobProgressPieces, triageJobGroupMark, type TriageJobGroup, type TriageJobModel, type TriageJobPhase, type TriageJobPiece, type TriageJobTask } from './jobModel.js';

/** Who has a Task, as its rows name them. */
export type TriageJobDoer = Readonly<{ name: string; you: boolean }>;

/** Everything a job's page says about its pieces, once for the picture, the rows, the Board and Flow. */
export type TriageJobWords = Readonly<{
  text: ReturnType<typeof usePluginTranslation>;
  count: TriagePluralCountV1;
  group: Readonly<Record<TriageJobGroup, string>>;
  phaseTitle: (phase: TriageJobPhase) => string;
  /** Progress when the phase’s full membership is known: under its picture, a phase nobody began only says its size. */
  phaseSummary: (phase: TriageJobPhase) => string;
  /** The same in its row, always as a count: "0 of 48". */
  phaseCount: (phase: TriageJobPhase) => string;
  /** What matters now, of a job or one phase: "2 working · 3 can start". Empty when nothing of it moves yet.
   * A job's lead Session that waits for the person counts beside its Tasks. */
  now: (pieces: readonly Pick<TriageJobPiece, 'group'>[], additionalQuestions?: number) => string;
  /** The same under a phase's name, which also says that it is empty or done. */
  phaseNow: (phase: TriageJobPhase) => string;
  /** The one thing a closed phase says beside its count: Tasks that came back, or that need the person. */
  phaseNeed: (phase: TriageJobPhase) => Readonly<{ group: PieceGroup; words: string }> | null;
  /** Why it stands where it stands: what it waits for, or how many wait for it. */
  pieceReason: (piece: TriageJobPiece) => string | undefined;
  /** What stands under a Task's name in a row or on a card: always a reason, and who does it by name. */
  pieceLine: (piece: TriageJobPiece, doer?: TriageJobDoer, includeStatus?: boolean) => string | undefined;
}>;

/** The Task's own status mark: a piece's group says more in words, never in a second mark. */
export const TRIAGE_JOB_GROUP_STATUS: Readonly<Record<TriageJobGroup, TaskStatusCategory>> = Object.freeze({
  needs_you: 'started', failed: 'started', working: 'started', ready_for_review: 'started', stopped: 'started',
  can_start: 'unstarted', waiting: 'unstarted', backlog: 'backlog', done: 'completed', canceled: 'canceled',
});

/** A finished Task says its day where the reader is. */
const DONE_DAY: Intl.DateTimeFormatOptions = { day: 'numeric', month: 'long' };
const NOW_ORDER = ['needs_you', 'ready_for_review', 'working', 'can_start', 'stopped', 'failed'] as const satisfies readonly TriageJobGroup[];

export type TriageJobPhaseTally = Readonly<{
  done: number;
  canceled: number;
  settled: number;
  total: number;
  begun: boolean;
}>;

export function triageJobPhaseTally(tasks: readonly (Pick<TriageJobTask, 'state'> & Partial<Pick<TriageJobPiece, 'group'>>)[]): TriageJobPhaseTally {
  let done = 0;
  let canceled = 0;
  let begun = false;
  for (const task of tasks) {
    if (task.state === 'completed') done++;
    else if (task.state === 'canceled') canceled++;
    else if (task.group === 'working' || task.group === 'ready_for_review') begun = true;
  }
  const settled = done + canceled;
  return { done, canceled, settled, total: tasks.length, begun: begun || settled > 0 };
}

export function formatTriageJobSettled(
  { done, canceled }: Pick<TriageJobPhaseTally, 'done' | 'canceled'>, text: TriageJobWords['text'],
): string {
  return text('plugins.triage.tasks.phaseCameBack.settled', '{done} done · {canceled} canceled', { done, canceled });
}

export function triageJobTaskStatus(task: TriageJobTask): TaskStatusCategory {
  return triageTaskStatusCategoryV1(internalTaskStateV1(task.state)) ?? 'unstarted';
}

export function triageJobPhaseCanStart(phase: TriageJobPhase): boolean {
  return readTriageJobProgressPieces(phase).some(piece => piece.group === 'can_start');
}

/** The phase's own state, as the list and the Task Actions read it; Tasks outside every phase only have what they are. */
export function triageJobPhaseStatus({ task, pieces }: Pick<TriageJobPhase, 'task' | 'pieces'>, complete: boolean): TaskStatusCategory {
  if (task !== null) return triageJobTaskStatus(task);
  const { settled, total, begun } = triageJobPhaseTally(pieces);
  return complete && total > 0 && settled === total ? 'completed' : begun ? 'started' : 'unstarted';
}

/** A phase as one mark: done, all that is left came back, begun, or not begun. */
export function triageJobPhaseMark(phase: TriageJobPhase, complete: boolean): PieceGroup {
  const status = triageJobPhaseStatus(phase, complete);
  if (status === 'completed') return 'done';
  if (status === 'canceled') return 'canceled';
  if (phase.questionWaiting) return 'needs_you';
  const left = readTriageJobProgressPieces(phase).filter(piece => !isFinishedTriageJobGroup(piece.group));
  if (left.length > 0 && left.every(piece => piece.group === 'ready_for_review')) return 'ready_for_review';
  if (status === 'started') return 'working';
  if (status === 'backlog' || (left.length > 0 && left.every(piece => piece.group === 'backlog'))) return 'waiting';
  return 'can_start';
}

export function triageJobPhaseMarks(phase: TriageJobPhase): readonly PiecePictureMark[] {
  return readTriageJobProgressPieces(phase).map(piece => ({ key: piece.key, state: triageJobGroupMark(piece.group), step: piece.column }));
}

export function readTriageUnseenTaskWaitLabelV1(text: ReturnType<typeof usePluginTranslation>): string {
  return text('plugins.triage.tasks.job.waitsUnseen', 'Waits for something you can’t see here');
}

export function readTriageTaskWaitLabelV1(
  readiness: TodoReadinessV1 | undefined,
  text: ReturnType<typeof usePluginTranslation>,
  count: TriagePluralCountV1,
  previousNames: readonly string[] = [],
): string | undefined {
  if (readiness?.ready !== false) return undefined;
  if (readiness.reason === 'blocker_unreadable') {
    return readTriageUnseenTaskWaitLabelV1(text);
  }
  if (readiness.reason !== 'blocker_not_terminal') return undefined;
  const names = readiness.blockerTitles?.map(title => projectTriageDisplayTextV1(title).value).filter(Boolean) ?? previousNames;
  const [name] = names;
  if (name === undefined) return text('plugins.triage.tasks.progress.blocked', 'Blocked');
  return names.length === 1
    ? text('plugins.triage.tasks.job.waitsFor', 'After “{name}”', { name })
    : count('tasks.job.waitsForMore', names.length - 1, { one: 'After “{name}” and {count} more', other: 'After “{name}” and {count} more' }, { name });
}

export function useTriageJobWords(model: TriageJobModel): TriageJobWords {
  const text = usePluginTranslation();
  const nameSession = useSessionReadTitle();
  const count = useTriagePluralCount();
  const { locale } = useSurfaceContext();
  return React.useMemo(() => {
    const titles = new Map<string, string>();
    for (const phase of model.phases) if (phase.task !== null) titles.set(phase.key, phase.task.title);
    for (const piece of model.pieces) titles.set(piece.key, piece.title);
    const open = new Set(model.pieces.filter(piece => !isFinishedTriageJobGroup(piece.group)).map(piece => piece.key));
    const group: Record<TriageJobGroup, string> = {
      needs_you: text('plugins.triage.tasks.job.needsYou', 'Needs you'),
      failed: text('plugins.triage.tasks.job.failed', 'Failed'),
      can_start: text('plugins.triage.tasks.job.canStart', 'Can start'),
      working: text('plugins.triage.tasks.job.working', 'Working'),
      waiting: text('plugins.triage.tasks.job.waiting', 'Waiting'),
      backlog: text('plugins.triage.tasks.backlog', 'Backlog'),
      ready_for_review: text('plugins.triage.status.readyForReview', 'Ready for review'),
      done: text('plugins.triage.tasks.job.done', 'Done'),
      stopped: describeTriageStoppedTask(undefined, text),
      canceled: text('plugins.triage.tasks.job.canceled', 'Canceled'),
    };
    const some: Record<(typeof NOW_ORDER)[number], (value: number) => string> = {
      needs_you: value => count('tasks.job.countNeedYou', value, { one: '{count} needs you', other: '{count} need you' }),
      failed: value => count('tasks.job.countFailed', value, { one: '{count} failed', other: '{count} failed' }),
      ready_for_review: value => count('tasks.job.countReview', value, { one: '{count} ready for review', other: '{count} ready for review' }),
      working: value => count('tasks.job.countWorking', value, { one: '{count} working', other: '{count} working' }),
      can_start: value => count('tasks.job.countCanStart', value, { one: '{count} can start', other: '{count} can start' }),
      stopped: value => count('tasks.job.countStopped', value, { one: '{count} stopped', other: '{count} stopped' }),
    };
    const now: TriageJobWords['now'] = (pieces, additionalQuestions = 0) => NOW_ORDER.flatMap(key => {
      const value = pieces.reduce((sum, piece) => sum + Number(piece.group === key), key === 'needs_you' ? additionalQuestions : 0);
      return value === 0 ? [] : [some[key](value)];
    }).join(' · ');
    const pieceReason: TriageJobWords['pieceReason'] = piece => {
      if (piece.group === 'waiting' || piece.group === 'backlog') {
        const names = piece.after.flatMap(key => open.has(key) ? [titles.get(key) ?? ''] : []).filter(name => name !== '');
        if (names.length === 0 && piece.readiness?.ready === false && piece.readiness.reason === 'blocker_unreadable' && piece.waitsFor.some(wait => wait.kind === 'outside')) {
          return text('plugins.triage.tasks.job.waitsSourceCheck', 'Waiting for a source check');
        }
        const readiness = piece.readiness ?? (piece.waitsFor.some(wait => wait.kind === 'unreadable')
          ? { ready: false, reason: 'blocker_unreadable' }
          : names.length === 0 ? undefined : { ready: false, reason: 'blocker_not_terminal' });
        return readTriageTaskWaitLabelV1(readiness, text, count, names)
          ?? (piece.sessionLoading === true ? nameSession({ status: 'loading' }, undefined) : undefined);
      }
      return isFinishedTriageJobGroup(piece.group) || piece.heldCount === 0 ? undefined
        : count('tasks.job.heldBy', piece.heldCount, { one: '{count} waits for it', other: '{count} wait for it' });
    };
    const share = (done: number, total: number) => text('plugins.triage.tasks.job.tally', '{done} of {total}', { done, total });
    return {
      text, count, group,
      // Its Tasks stand in the job itself: beside phases they need a name, alone they are the whole job.
      phaseTitle: phase => phase.task?.title ?? (model.phases.length === 1 ? '' : text('plugins.triage.tasks.job.outsidePhases', 'No phase')),
      phaseSummary: phase => {
        if (!model.complete) return '';
        const { settled, total } = triageJobPhaseTally(readTriageJobProgressPieces(phase));
        if (total === 0) return text('plugins.triage.tasks.job.empty', 'Empty');
        const mark = triageJobPhaseMark(phase, model.complete);
        if (mark === 'done' || mark === 'canceled' || mark === 'ready_for_review') return group[mark];
        return settled > 0 || triageJobPhaseStatus(phase, model.complete) === 'started' ? share(settled, total) : String(total);
      },
      phaseCount: phase => {
        if (!model.complete) return '';
        const { settled, total } = triageJobPhaseTally(readTriageJobProgressPieces(phase));
        return total === 0 ? text('plugins.triage.tasks.job.empty', 'Empty') : share(settled, total);
      },
      now,
      phaseNow: phase => {
        const pieces = readTriageJobProgressPieces(phase);
        if (phase.questionWaiting) return now(pieces, 1);
        if (!model.complete) return now(pieces);
        const tally = triageJobPhaseTally(pieces);
        if (tally.total === 0) return text('plugins.triage.tasks.job.phaseEmpty', 'Nothing in it yet');
        if (tally.settled !== tally.total || triageJobPhaseStatus(phase, model.complete) !== 'completed') return now(pieces);
        return tally.canceled > 0 ? formatTriageJobSettled(tally, text)
          : text('plugins.triage.tasks.job.phaseDone', 'Every Task in it is done');
      },
      phaseNeed: phase => {
        const pieces = readTriageJobProgressPieces(phase);
        for (const key of ['ready_for_review', 'failed', 'needs_you'] as const) {
          const value = pieces.reduce((sum, piece) => sum + Number(piece.group === key), Number(key === 'needs_you' && phase.questionWaiting === true));
          if (value > 0) return { group: key, words: some[key](value) };
        }
        return null;
      },
      pieceReason,
      pieceLine: (piece, doer, includeStatus = true) => {
        switch (piece.group) {
          case 'needs_you': return text('plugins.triage.tasks.job.waitsForAnswer', 'Waits for your answer');
          case 'ready_for_review': return includeStatus ? group.ready_for_review : undefined;
          case 'working': return doer === undefined ? undefined : doer.you ? text('plugins.triage.tasks.job.youWork', 'You’re on it')
            : text('plugins.triage.tasks.job.works', '{name} works on it', { name: doer.name });
          case 'can_start': return pieceReason(piece) ?? (includeStatus ? group.can_start : undefined);
          case 'waiting': return pieceReason(piece);
          case 'backlog': return includeStatus ? [group.backlog, pieceReason(piece)].filter(Boolean).join(' · ') : pieceReason(piece);
          default: return [
            ...(doer === undefined ? [] : [doer.you ? text('plugins.triage.surface.row.you', 'You') : doer.name]),
            ...(piece.completedAt === undefined ? [] : [formatTriageDateTime(locale, 'day-month', DONE_DAY, piece.completedAt)]),
          ].join(' · ') || undefined;
        }
      },
    };
  }, [count, locale, model, nameSession, text]);
}
