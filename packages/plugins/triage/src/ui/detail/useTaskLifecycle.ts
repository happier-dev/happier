import * as React from 'react';
import { usePluginHostApi, type PluginTranslate } from '@happier-dev/plugin-ui';
import type { TriageEntryRefV1 } from '@happier-dev/triage-protocol/v1';

import { deleteTriageTask } from './taskGraphActions.js';

export const TASK_PAUSE_ACTION = 'pause-task';
export const TASK_ALLOW_ACTION = 'allow-task';
export const TASK_DELETE_ACTION = 'delete-task';

export function taskLifecycleLabel(text: PluginTranslate, action: typeof TASK_PAUSE_ACTION | typeof TASK_ALLOW_ACTION | typeof TASK_DELETE_ACTION) {
  if (action === TASK_PAUSE_ACTION) return text('plugins.triage.tasks.hold.pause', 'Pause new work');
  if (action === TASK_ALLOW_ACTION) return text('plugins.triage.tasks.hold.allow', 'Allow new work');
  return `${text('plugins.triage.text.deleteTask', 'Delete task')}…`;
}

/** The second line of "Pause new work". */
export function taskPauseSubtitle(text: PluginTranslate) {
  return text('plugins.triage.tasks.hold.running', 'Agents already working will finish.');
}

type DeletedTaskParent = Extract<Awaited<ReturnType<typeof deleteTriageTask>>, { kind: 'deleted' }>['parent'];

export function useTriageTaskDeletion(entryRef: TriageEntryRefV1, onDeleted: (parent: DeletedTaskParent) => void | Promise<void>) {
  const host = usePluginHostApi();
  const active = React.useRef(false);
  const [busy, setBusy] = React.useState(false);
  const [failure, setFailure] = React.useState<Exclude<Awaited<ReturnType<typeof deleteTriageTask>>, { kind: 'deleted' | 'cancelled' }> | null>(null);
  const remove = async () => {
    if (active.current) return null;
    active.current = true;
    setBusy(true);
    setFailure(null);
    const result = await deleteTriageTask(host, entryRef);
    active.current = false;
    setBusy(false);
    if (result.kind === 'cancelled') return null;
    if (result.kind !== 'deleted') {
      setFailure(result);
      return result;
    }
    void Promise.resolve().then(() => onDeleted(result.parent)).catch(() => {
      host.diagnostic({ code: 'triage_task_reread_unavailable', severity: 'warning',
        message: 'The task write settled, but its authoritative reread was unavailable.' });
    });
    return null;
  };
  return { busy, failure, remove };
}
