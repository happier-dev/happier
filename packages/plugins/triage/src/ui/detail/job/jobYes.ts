import type { PluginTranslate } from '@happier-dev/plugin-ui';
import type { TriageJobModel, TriageJobTask } from './jobModel.js';
import type { TriageJobPieceActivity } from './useTriageJobActivity.js';
import { triageJobPhaseTally } from './jobWords.js';

/** A person's yes to work that came back, read as the job stood when they gave it. */
export type TriageJobYes = Readonly<{ task: TriageJobTask; title: string; phaseKey?: string; waited: ReadonlySet<string>;
  /** Its pull request still has to be merged: the yes stands, nothing is done yet, and no write takes the yes back. */
  waitsForMerge: boolean }>;

export function readTriageJobYes(text: PluginTranslate, job: TriageJobModel, task: TriageJobTask): TriageJobYes {
  const phase = job.phases.find(({ pieces }) => pieces.some(piece => piece.key === task.key));
  const waitsForMerge = task.acceptance?.pullRequest === 'open';
  const last = !waitsForMerge && phase?.task != null && triageJobPhaseTally(
    phase.pieces.map(piece => piece.key === task.key ? { ...piece, group: 'done' as const } : piece), job.complete).status === 'completed';
  return {
    task, waitsForMerge, ...(phase === undefined ? {} : { phaseKey: phase.key }),
    title: last ? text('plugins.triage.tasks.job.phaseIsDone', '{phase} is done', { phase: phase!.task!.title })
      : text('plugins.triage.tasks.job.accepted', 'You accepted “{name}”', { name: task.title }),
    waited: new Set(job.pieces.filter(piece => piece.group === 'waiting').map(piece => piece.key)),
  };
}

/** What a yes changes next, once the job was read again: the merge it waits for, or the Task that no longer waits for it. */
export function triageJobAfterYes(text: PluginTranslate, job: TriageJobModel, yes: TriageJobYes,
  activity: ReadonlyMap<string, TriageJobPieceActivity> | undefined): string | undefined {
  if (yes.waitsForMerge) return text('plugins.triage.tasks.returned.waitsForMerge', 'It’s done once the pull request is merged.');
  const waited = job.pieces.filter(piece => yes.waited.has(piece.key));
  for (const piece of waited) {
    const agent = piece.group === 'working' ? activity?.get(piece.key)?.agentName : undefined;
    if (agent !== undefined) return text('plugins.triage.tasks.job.begins', '{agent} begins “{name}” now.', { agent, name: piece.title });
  }
  const freed = waited.find(piece => piece.group === 'can_start');
  if (freed === undefined) return undefined;
  // Its phase is named only where that is another one than the yes was given in.
  const phase = freed.phaseKey === yes.phaseKey ? undefined : job.phases.find(({ key }) => key === freed.phaseKey)?.task?.title;
  return phase === undefined ? text('plugins.triage.tasks.job.startsNow', '“{name}” can start now.', { name: freed.title })
    : text('plugins.triage.tasks.job.startsNowIn', '“{name}” in {phase} can start now.', { name: freed.title, phase });
}
