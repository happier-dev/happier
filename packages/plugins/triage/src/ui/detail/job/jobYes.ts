import type { PluginTranslate } from '@happier-dev/plugin-ui';
import type { TriageJobModel, TriageJobTask } from './jobModel.js';
import { triageJobPhaseTally } from './jobWords.js';

/** A person's yes to work that came back, read as the job stood when they gave it. */
export type TriageJobYes = Readonly<{ task: TriageJobTask; title: string; waited: ReadonlySet<string> }>;

export function readTriageJobYes(text: PluginTranslate, job: TriageJobModel, task: TriageJobTask): TriageJobYes {
  const phase = job.phases.find(({ pieces }) => pieces.some(piece => piece.key === task.key));
  const last = phase?.task != null && triageJobPhaseTally(
    phase.pieces.map(piece => piece.key === task.key ? { ...piece, group: 'done' as const } : piece), job.complete).status === 'completed';
  return {
    task,
    title: last ? text('plugins.triage.tasks.job.phaseIsDone', '{phase} is done', { phase: phase!.task!.title })
      : text('plugins.triage.tasks.job.accepted', 'You accepted “{name}”', { name: task.title }),
    waited: new Set(job.pieces.filter(piece => piece.group === 'waiting').map(piece => piece.key)),
  };
}

/** The Task that waited for the yes and no longer does, once the job was read again. */
export function triageJobStartsNow(text: PluginTranslate, job: TriageJobModel, { waited }: TriageJobYes): string | undefined {
  const freed = job.pieces.find(piece => waited.has(piece.key) && piece.group === 'can_start');
  if (freed === undefined) return undefined;
  const phase = job.phases.find(({ key }) => key === freed.phaseKey)?.task?.title;
  return phase === undefined ? text('plugins.triage.tasks.job.startsNow', '“{name}” can start now.', { name: freed.title })
    : text('plugins.triage.tasks.job.startsNowIn', '“{name}” in {phase} can start now.', { name: freed.title, phase });
}
