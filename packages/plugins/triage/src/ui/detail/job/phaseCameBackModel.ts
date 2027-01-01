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
/** Lists run newest finished first; what came back is told in the order of the work. */
const firstFinished = (a: Finished, b: Finished) =>
  (a?.completedAt ?? Number.MAX_SAFE_INTEGER) - (b?.completedAt ?? Number.MAX_SAFE_INTEGER);

/** Read the phase's visible members. Only complete membership proves a count, last date or following phase. */
export function phaseCameBackModel(model: TriageJobModel, around: TriageJobModel): PhaseCameBackModel | null {
  if (model.readPhaseMembers === undefined) return null;
  if (!model.complete && model.root.state !== 'completed') return null;
  const members = [...model.readPhaseMembers()].sort(firstFinished);
  const tasks = members.filter(task => task.groupTask !== true);
  const completed = tasks.filter(task => task.state === 'completed');
  const canceled = tasks.length - completed.length;
  if (model.complete && (tasks.length === 0 || tasks.some(task => task.state !== 'completed' && task.state !== 'canceled'))) return null;

  const say = reportOpening(model.root.report, 2);
  const returned = members.filter(task => task.state === 'completed').map(task => ({
    task, say: reportOpening(task.report, 2), editions: task.results ?? [],
  }));
  const said = new Map(returned.map(({ task }) => [task.key, reportOpening(task.report, 1)]));
  const finished = [...model.phases].sort((a, b) => firstFinished(a.task, b.task)).flatMap(({ task, pieces }): readonly FinishedPart[] => {
    const done = pieces.filter(piece => piece.state === 'completed').sort(firstFinished);
    if (task === null) return done.map(({ key, title }) => ({ key, title, say: said.get(key), names: [] }));
    if (done.length === 0 && task.state !== 'completed') return [];
    return [{ key: task.key, title: task.title, say: said.get(task.key), names: done.slice(0, 2).map(piece => piece.title), count: done.length }];
  });
  if (!model.complete) return { say, finished, returned };

  const lastAt = completed.length > 0 && completed.every(task => task.completedAt !== undefined)
    ? completed.reduce((latest, task) => Math.max(latest, task.completedAt ?? latest), 0)
    : undefined;
  const completion = { done: completed.length, canceled, ...(lastAt === undefined ? {} : { lastAt }) };
  if (!around.complete) return { say, finished, returned, completion };
  const at = around.phases.findIndex(phase => phase.key === model.root.key);
  const next = at < 0 ? undefined : around.phases[at + 1];
  if (next?.task == null) return { say, finished, returned, completion };
  const status = triageJobPhaseStatus(next, around.complete);
  const kind = status === 'started' || status === 'completed' ? 'started'
    : status === 'unstarted' && triageJobPhaseCanStart(next) ? 'can_start'
    : undefined;
  return { say, finished, returned, completion, ...(kind === undefined ? {} : { next: { kind, title: next.task.title } }) };
}
