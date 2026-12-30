import * as React from 'react';
import { PiecePicture, type PiecePictureGroup } from '@happier-dev/plugin-ui/components';
import { useSurfaceContext } from '@happier-dev/plugin-ui';
import { formatTriageDateTime } from '../../triageIntlCache.js';
import type { TriageJobModel, TriageJobPhase, TriageJobTask } from './jobModel.js';
import { triageJobPhaseMarks, triageJobPhaseStatus, type TriageJobWords } from './jobWords.js';

/** A day is a day: the Task's own due date is kept as UTC midnight. */
const DAY: Intl.DateTimeFormatOptions = { day: 'numeric', month: 'long', timeZone: 'UTC' };

export const TRIAGE_JOB_PICTURE_TEST_ID_V1 = 'triage-job-picture';

function useReach(model: TriageJobModel) {
  return React.useMemo(() => {
    const edges = new Map<string, Readonly<{ before: readonly string[]; after: readonly string[] }>>();
    for (const phase of model.phases) if (phase.task !== null) edges.set(phase.key, phase);
    for (const piece of model.pieces) edges.set(piece.key, piece);
    const reach = (from: string, side: 'before' | 'after') => {
      const found = new Set<string>();
      const open = [...edges.get(from)?.[side] ?? []];
      while (open.length > 0) {
        const key = open.pop()!;
        if (found.has(key)) continue;
        found.add(key);
        open.push(...edges.get(key)?.[side] ?? []);
      }
      return found;
    };
    // In the model `before` names what comes after a piece (it stands before them); the picture asks who waits for it.
    return (key: string) => ({ waiting: reach(key, 'before'), before: reach(key, 'after') });
  }, [model]);
}

export function TriageJobPicture(props: Readonly<{
  model: TriageJobModel;
  words: TriageJobWords;
  accessibilityLabel: string;
  openPhaseKey?: string;
  onOpen: (task: TriageJobTask) => void;
}>): React.ReactElement {
  const { model, words, onOpen } = props;
  const { locale } = useSurfaceContext();
  const { text } = words;
  const tasks = React.useMemo(() => new Map<string, TriageJobTask>([
    ...model.phases.flatMap(phase => phase.task === null ? [] : [[phase.key, phase.task] as const]),
    ...model.pieces.map(piece => [piece.key, piece] as const),
  ]), [model]);
  const pieces = React.useMemo(() => new Map(model.pieces.map(piece => [piece.key, piece])), [model]);
  const groups = React.useMemo(() => model.phases.map((phase: TriageJobPhase): PiecePictureGroup => {
    const status = triageJobPhaseStatus(phase, model.complete);
    return {
      key: phase.key,
      title: words.phaseTitle(phase),
      summary: phase.task === null && model.phases.length === 1 ? '' : words.phaseSummary(phase),
      progress: status === 'completed' || status === 'canceled' ? 'done' : status === 'started' ? 'now' : 'later',
      ...(phase.task?.dueAt === undefined ? {} : { day: {
        title: formatTriageDateTime(locale, 'utc-day-month', DAY, phase.task.dueAt),
        detail: text('plugins.triage.tasks.job.daySet', 'The day set for it'),
      } }),
      marks: triageJobPhaseMarks(phase),
    };
  }), [locale, model, text, words]);
  const related = useReach(model);
  const describe = React.useCallback((key: string) => {
    const piece = pieces.get(key);
    if (piece === undefined) return { title: '', state: '' };
    const detail = words.pieceReason(piece);
    return { title: piece.title, state: words.group[piece.group], ...(detail === undefined ? {} : { detail }) };
  }, [pieces, words]);
  const open = React.useCallback((key: string) => {
    const task = tasks.get(key);
    if (task !== undefined) onOpen(task);
  }, [onOpen, tasks]);
  return (
    <PiecePicture accessibilityLabel={props.accessibilityLabel} groups={groups} describe={describe} related={related}
      onOpen={open} onOpenGroup={open} {...(props.openPhaseKey === undefined ? {} : { openGroupKey: props.openPhaseKey })}
      emptyLabel={props.openPhaseKey !== undefined ? '' : text('plugins.triage.tasks.job.phaseEmpty', 'Nothing in it yet')} testID={TRIAGE_JOB_PICTURE_TEST_ID_V1} />
  );
}
