import * as React from 'react';
import type { PieceGroup, PiecePictureMark } from '@happier-dev/plugin-ui/components';
import { usePluginTranslation, type TaskStatusCategory } from '@happier-dev/plugin-ui';
import { useTriagePluralCount, type TriagePluralCountV1 } from '../../pluralCount.js';
import type { TriageJobModel, TriageJobPhase, TriageJobPiece } from './jobModel.js';

/** Everything a job's page says about its pieces, once for the picture, the rows, the Board and Flow. */
export type TriageJobWords = Readonly<{
  text: ReturnType<typeof usePluginTranslation>;
  count: TriagePluralCountV1;
  group: Readonly<Record<PieceGroup, string>>;
  phaseTitle: (phase: TriageJobPhase) => string;
  /** Progress when the phase’s full membership is known. */
  phaseSummary: (phase: TriageJobPhase) => string;
  /** What matters in a phase now: "2 working · 3 can start". Empty when nothing of it moves yet. */
  phaseNow: (phase: TriageJobPhase) => string;
  /** The same for a whole job, with what only waits, so that beside the done ones every piece is named. */
  jobNow: (pieces: readonly TriageJobPiece[]) => string;
  /** Why it stands where it stands: what it waits for, or how many wait for it. */
  pieceReason: (piece: TriageJobPiece) => string | undefined;
}>;

/** The Task's own status mark: a piece's group says more in words, never in a second mark. */
export const TRIAGE_JOB_GROUP_STATUS: Readonly<Record<PieceGroup, TaskStatusCategory>> = Object.freeze({
  needs_you: 'started', failed: 'started', working: 'started', ready_for_review: 'started', stopped: 'started',
  can_start: 'unstarted', waiting: 'unstarted', done: 'completed', canceled: 'canceled',
});

const NOW_ORDER = ['needs_you', 'failed', 'ready_for_review', 'working', 'can_start', 'stopped'] as const satisfies readonly PieceGroup[];
const JOB_ORDER = [...NOW_ORDER, 'waiting'] as const;
const FINISHED: ReadonlySet<PieceGroup> = new Set(['done', 'canceled']);

/** A complete, nonempty phase is Done once all its Tasks have finished. */
export function triageJobPhaseStatus(
  { done, total, complete }: Readonly<{ done: number; total: number; complete: boolean }>,
  begun = false,
): 'completed' | 'started' | 'unstarted' {
  return complete && total > 0 && done === total ? 'completed' : begun || done > 0 ? 'started' : 'unstarted';
}

export function triageJobPhaseTally(pieces: readonly TriageJobPiece[], complete: boolean): Readonly<{
  done: number; total: number; status: 'completed' | 'started' | 'unstarted';
}> {
  let done = 0;
  let begun = false;
  for (const piece of pieces) {
    if (FINISHED.has(piece.group)) done += 1;
    else if (piece.group === 'working' || piece.group === 'ready_for_review') begun = true;
  }
  const total = pieces.length;
  return { done, total, status: triageJobPhaseStatus({ done, total, complete }, begun) };
}

export function triageJobPhaseMarks(phase: TriageJobPhase): readonly PiecePictureMark[] {
  return phase.pieces.map(piece => ({ key: piece.key, state: piece.group, step: piece.column }));
}

export function useTriageJobWords(model: TriageJobModel): TriageJobWords {
  const text = usePluginTranslation();
  const count = useTriagePluralCount();
  return React.useMemo(() => {
    const titles = new Map<string, string>();
    for (const phase of model.phases) if (phase.task !== null) titles.set(phase.key, phase.task.title);
    for (const piece of model.pieces) titles.set(piece.key, piece.title);
    const open = new Set(model.pieces.filter(piece => !FINISHED.has(piece.group)).map(piece => piece.key));
    const group: Record<PieceGroup, string> = {
      needs_you: text('plugins.triage.tasks.job.needsYou', 'Needs you'),
      failed: text('plugins.triage.tasks.job.failed', 'Failed'),
      can_start: text('plugins.triage.tasks.job.canStart', 'Can start'),
      working: text('plugins.triage.tasks.job.working', 'Working'),
      waiting: text('plugins.triage.tasks.job.waiting', 'Waiting'),
      ready_for_review: text('plugins.triage.status.readyForReview', 'Ready for review'),
      done: text('plugins.triage.tasks.job.done', 'Done'),
      stopped: text('plugins.triage.tasks.job.stopped', 'Stopped'),
      canceled: text('plugins.triage.tasks.job.canceled', 'Canceled'),
    };
    const some: Record<(typeof JOB_ORDER)[number], (value: number) => string> = {
      needs_you: value => count('tasks.job.countNeedYou', value, { one: '{count} needs you', other: '{count} need you' }),
      failed: value => count('tasks.job.countFailed', value, { one: '{count} failed', other: '{count} failed' }),
      ready_for_review: value => count('tasks.job.countReview', value, { one: '{count} ready for review', other: '{count} ready for review' }),
      working: value => count('tasks.job.countWorking', value, { one: '{count} working', other: '{count} working' }),
      can_start: value => count('tasks.job.countCanStart', value, { one: '{count} can start', other: '{count} can start' }),
      stopped: value => count('tasks.job.countStopped', value, { one: '{count} stopped', other: '{count} stopped' }),
      waiting: value => count('tasks.job.countWaiting', value, { one: '{count} waiting', other: '{count} waiting' }),
    };
    const tally = (order: readonly (typeof JOB_ORDER)[number][], pieces: readonly TriageJobPiece[]) => order.flatMap(key => {
      const value = pieces.reduce((sum, piece) => sum + Number(piece.group === key), 0);
      return value === 0 ? [] : [some[key](value)];
    }).join(' · ');
    return {
      text, count, group,
      phaseTitle: phase => phase.task?.title ?? '',
      phaseSummary: phase => {
        if (!model.complete) return '';
        const { done, total, status } = triageJobPhaseTally(phase.pieces, model.complete);
        if (total === 0) return text('plugins.triage.tasks.job.empty', 'Empty');
        if (status === 'completed') return group.done;
        return status === 'started' ? text('plugins.triage.tasks.job.tally', '{done} of {total}', { done, total }) : String(total);
      },
      phaseNow: phase => tally(NOW_ORDER, phase.pieces),
      jobNow: pieces => tally(JOB_ORDER, pieces),
      pieceReason: piece => {
        if (piece.group === 'waiting') {
          const names = piece.after.flatMap(key => open.has(key) ? [titles.get(key) ?? ''] : []).filter(name => name !== '');
          if (names.length > 0) {
            return names.length === 1
              ? text('plugins.triage.tasks.job.waitsFor', 'Waits for {name}', { name: names[0]! })
              : count('tasks.job.waitsForMore', names.length - 1, { one: 'Waits for {name} and {count} more', other: 'Waits for {name} and {count} more' }, { name: names[0]! });
          }
          if (piece.waitsFor.some(wait => wait.kind === 'unreadable')) {
            return text('plugins.triage.tasks.job.waitsUnseen', 'Waits for something you can’t see here');
          }
          return undefined;
        }
        return FINISHED.has(piece.group) || piece.heldCount === 0 ? undefined
          : count('tasks.job.heldBy', piece.heldCount, { one: '{count} waits for it', other: '{count} wait for it' });
      },
    };
  }, [count, model, text]);
}
