import * as React from 'react';
import { usePluginHostApi, usePluginTranslation, type PluginTranslate } from '@happier-dev/plugin-ui';
import type { TriageEntryRefV1 } from '@happier-dev/triage-protocol/v1';

import { useTriagePluralCount } from '../pluralCount.js';
import { deleteTriageTask, sayTriageTaskDeleted } from './taskGraphActions.js';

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

type DeletedTaskParent = Extract<Awaited<ReturnType<typeof deleteTriageTask>>, { kind: 'deleted' }>['parent'];

export function useTriageTaskDeletion(entryRef: TriageEntryRefV1, title: string,
  onDeleted: (parent: DeletedTaskParent) => void | Promise<void>, before?: (title: string) => Promise<boolean>) {
  const host = usePluginHostApi();
  const text = usePluginTranslation();
  const count = useTriagePluralCount();
  const active = React.useRef(false);
  const [busy, setBusy] = React.useState(false);
  const [failure, setFailure] = React.useState<Exclude<Awaited<ReturnType<typeof deleteTriageTask>>, { kind: 'deleted' | 'cancelled' }> | null>(null);
  const remove = async () => {
    if (active.current) return null;
    active.current = true;
    setBusy(true);
    setFailure(null);
    try {
      if (before !== undefined && !await before(title)) return null;
      const result = await deleteTriageTask(host, entryRef);
      if (result.kind === 'cancelled') return null;
      if (result.kind !== 'deleted') {
        setFailure(result);
        return result;
      }
      sayTriageTaskDeleted(host, text, count, title, result);
      void Promise.resolve().then(() => onDeleted(result.parent)).catch(() => {
        host.diagnostic({ code: 'triage_task_reread_unavailable', severity: 'warning',
          message: 'The task write settled, but its authoritative reread was unavailable.' });
      });
      return null;
    } finally {
      active.current = false;
      setBusy(false);
    }
  };
  return { busy, failure, remove };
}
