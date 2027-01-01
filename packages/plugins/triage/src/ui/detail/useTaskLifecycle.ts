import type { PluginTranslate } from '@happier-dev/plugin-ui';

export const TASK_PAUSE_ACTION = 'pause-task';
export const TASK_ALLOW_ACTION = 'allow-task';
export const TASK_DELETE_ACTION = 'delete-task';

export function taskLifecycleLabel(text: PluginTranslate, action: typeof TASK_PAUSE_ACTION | typeof TASK_ALLOW_ACTION | typeof TASK_DELETE_ACTION) {
  if (action === TASK_PAUSE_ACTION) return text('plugins.triage.tasks.hold.pause', 'Pause new work');
  if (action === TASK_ALLOW_ACTION) return text('plugins.triage.tasks.hold.allow', 'Allow new work');
  return text('plugins.triage.tasks.job.delete', 'Delete');
}

/** The second line of "Pause new work". */
export function taskPauseSubtitle(text: PluginTranslate) {
  return text('plugins.triage.tasks.hold.running', 'Agents already working will finish.');
}
