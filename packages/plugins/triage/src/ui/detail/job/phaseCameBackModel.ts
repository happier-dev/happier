import { reportOpening } from '../deliveryFacts.js';
import type { TriageJobModel, TriageJobTask } from './jobModel.js';
import { triageJobPhaseCanStart, triageJobPhaseStatus } from './jobWords.js';

type ReturnedTask = Readonly<{
  task: TriageJobTask;
  say?: string;
  editions: NonNullable<TriageJobTask['results']>;
}>;

/** One finished group of the phase, or a finished Task that stands in it by itself. */
type FinishedPart = Readonly<{
  key: string;
  title: string;
  say?: string;
  /** What a group without words of its own is about. */
  names: readonly string[];
  /** How many Tasks of a group are done. */
  count?: number;
}>;

export type PhaseCameBackModel = Readonly<{
  say?: string;
  finished: readonly FinishedPart[];
  returned: readonly ReturnedTask[];
  completion?: Readonly<{ done: number; canceled: number; lastAt?: number }>;
  next?: Readonly<{ title: string; kind: 'can_start' | 'started' }>;
}>;

type Finished = Readonly<{ completedAt?: number }> | null;
/** Phase reuse and the return summary use the recorded finish time, oldest first. */
export const comparePhaseFinishTime = (a: Finished, b: Finished) =>
  (a?.completedAt ?? Number.MAX_SAFE_INTEGER) - (b?.completedAt ?? Number.MAX_SAFE_INTEGER);

export function readFinishedPhaseMembers(model: TriageJobModel) {
  if (model.readPhaseMembers === undefined || (!model.complete && model.root.state !== 'completed')) return null;
  const members = model.readPhaseMembers();
  const tasks = members.filter(task => task.groupTask !== true);
  if (model.complete && (tasks.length === 0 || tasks.some(task => task.state !== 'completed' && task.state !== 'canceled'))) return null;
  return { members, tasks };
}

/** Read the phase's visible members. Only complete membership proves a count, last date or following phase. */
export function phaseCameBackModel(model: TriageJobModel, around: TriageJobModel,
  finishedPhase = readFinishedPhaseMembers(model)): PhaseCameBackModel | null {
  if (finishedPhase === null) return null;
  const { tasks } = finishedPhase;
  const members = [...finishedPhase.members].sort(comparePhaseFinishTime);
  const completed = tasks.filter(task => task.state === 'completed');
  const canceled = tasks.length - completed.length;

  const say = reportOpening(model.root.report, 2);
  const returned = members.filter(task => task.state === 'completed').map(task => ({
    task, say: reportOpening(task.report, 2), editions: task.results ?? [],
  }));
  const said = new Map(returned.map(({ task }) => [task.key, reportOpening(task.report, 1)]));
  const finished = [...model.phases].sort((a, b) => comparePhaseFinishTime(a.task, b.task)).flatMap(({ task, pieces }): readonly FinishedPart[] => {
    const done = pieces.filter(piece => piece.state === 'completed').sort(comparePhaseFinishTime);
    if (task === null) return done.map(({ key, title }) => ({ key, title, say: said.get(key), names: [] }));
    if (done.length === 0 && task.state !== 'completed') return [];
    return [{ key: task.key, title: task.title, say: said.get(task.key), names: done.slice(0, 2).map(piece => piece.title),
      ...(model.complete ? { count: done.length } : {}) }];
  });
  if (!model.complete) return { say, finished, returned };

  const lastAt = completed.length > 0 && completed.every(task => task.completedAt !== undefined)
    ? completed.reduce((latest, task) => Math.max(latest, task.completedAt ?? latest), 0)
    : undefined;
  const completion = { done: completed.length, canceled, ...(lastAt === undefined ? {} : { lastAt }) };
  if (!around.complete) return { say, finished, returned, completion };
  const at = around.childPhases.findIndex(phase => phase.key === model.root.key);
  const next = at < 0 ? undefined : around.childPhases[at + 1];
  if (next?.task == null) return { say, finished, returned, completion };
  const status = triageJobPhaseStatus(next, around.complete);
  const kind = status === 'started' || status === 'completed' ? 'started'
    : status === 'unstarted' && triageJobPhaseCanStart(next) ? 'can_start'
    : undefined;
  return { say, finished, returned, completion, ...(kind === undefined ? {} : { next: { kind, title: next.task.title } }) };
}
