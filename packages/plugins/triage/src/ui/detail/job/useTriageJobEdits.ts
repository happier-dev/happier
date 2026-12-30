import { usePluginHostApi } from '@happier-dev/plugin-ui';
import { TriageTaskWriteResultV1Schema, type TriageEntryRefV1 } from '@happier-dev/triage-protocol/v1';
import { TRIAGE_TASKS_EDIT_ACTION_LOCAL_ID_V1 } from '../../../actions/tasksProtocol.js';
import { internalTaskOwnerAccountIdV1 } from '../../../internalTasks/identity.js';
import { triageEntryRowKey } from '../../../projection/listWindow.js';
import type { TriageDetailRefresh } from '../useTriagePostMutationRow.js';
import type { TriageJobModel, TriageJobTask } from './jobModel.js';

export function useTriageJobEdits(model: TriageJobModel | null, sourceInstanceId: string, onApplied: TriageDetailRefresh) {
  const host = usePluginHostApi();
  function refresh() {
    void Promise.resolve().then(() => onApplied()).catch(() => {
      host.diagnostic({ code: 'triage_task_reread_unavailable', severity: 'warning',
        message: 'The task write settled, but its authoritative reread was unavailable.' });
    });
  }
  async function create(parent: TriageJobTask, title: string, group: boolean, signal?: AbortSignal) {
    const result = await host.executeAction('tasks.internal.create', {
      fields: { title, parentId: parent.ref, ...(group ? { group: true as const } : {}) },
    }, { signal });
    if (result.status === 'applied') refresh();
    return result;
  }
  async function edit(task: TriageJobTask, fields: { title: string } | { parent: TriageEntryRefV1 } | { blockedBy: readonly TriageEntryRefV1[] }, signal?: AbortSignal) {
    const result = TriageTaskWriteResultV1Schema.parse(await host.executeAction(TRIAGE_TASKS_EDIT_ACTION_LOCAL_ID_V1, {
      v: 1, entryRef: task.ref, sourceInstanceId, ...(task.version === undefined ? {} : { expectedVersion: task.version }), fields,
    }, { signal }));
    if (result.kind === 'applied' || result.kind === 'uncertain') refresh();
    return result;
  }
  async function remove(task: TriageJobTask, signal?: AbortSignal) {
    const owner = internalTaskOwnerAccountIdV1(task.ref, '');
    const result = await host.executeAction('tasks.internal.delete', {
      taskId: task.ref.entryId, ...(owner ? { ownerAccountId: owner } : {}),
    }, { signal });
    if (result.status === 'deleted' || result.status === 'uncertain') refresh();
    return result;
  }
  return {
    addPhase: model === null ? null : (title: string, signal?: AbortSignal) => create(model.root, title, true, signal),
    addTask: (phase: TriageJobTask, title: string, signal?: AbortSignal) => create(phase, title, false, signal),
    rename: (task: TriageJobTask, title: string, signal?: AbortSignal) => edit(task, { title }, signal),
    movePiece: (piece: TriageJobTask, phase: TriageJobTask, signal?: AbortSignal) => edit(piece, { parent: phase.ref }, signal),
    /** Makes `task` wait for `blocker`, or no longer. */
    connect: (task: TriageJobTask, blocker: TriageJobTask, wait: boolean, signal?: AbortSignal) => edit(task, {
      blockedBy: [...task.blockers.filter(ref => triageEntryRowKey(ref) !== blocker.key), ...(wait ? [blocker.ref] : [])],
    }, signal),
    deletePhase: remove,
    deleteTask: remove,
  };
}
