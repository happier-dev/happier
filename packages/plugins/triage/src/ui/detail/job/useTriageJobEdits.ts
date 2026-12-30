import { isPluginActionApprovalRequestCreated } from '@happier-dev/plugin-sdk/actions';
import { usePluginHostApi, useSurfaceContext } from '@happier-dev/plugin-ui';
import { TriageTaskWriteResultV1Schema, type TriageEntryRefV1 } from '@happier-dev/triage-protocol/v1';
import { TRIAGE_TASKS_EDIT_ACTION_LOCAL_ID_V1, TRIAGE_TASKS_TRANSITION_ACTION_LOCAL_ID_V1 } from '../../../actions/tasksProtocol.js';
import { isPersonalTaskReferenceV1 } from '../../../internalTasks/identity.js';
import { internalTaskWriteFailureV1 } from '../../../internalTasks/source.js';
import { buildTriageTaskTransitionV1 } from '../../../projection/taskTransitions.js';
import { triageEntryRowKey } from '../../../projection/listWindow.js';
import { deleteTriageTask, type OnTriageTaskDeletionHeld } from '../taskGraphActions.js';
import type { TriageDetailRefresh } from '../useTriagePostMutationRow.js';
import type { TriageJobModel, TriageJobTask } from './jobModel.js';

export function useTriageJobEdits(model: TriageJobModel | null, sourceInstanceId: string, onApplied: TriageDetailRefresh) {
  const host = usePluginHostApi();
  const { accountScope } = useSurfaceContext();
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
  /** The yes to work that came back, for the edition the card stands for: the same write its own page makes. */
  async function accept(task: TriageJobTask) {
    const result = TriageTaskWriteResultV1Schema.parse(await host.executeAction(TRIAGE_TASKS_TRANSITION_ACTION_LOCAL_ID_V1,
      { ...buildTriageTaskTransitionV1({ entryRef: task.ref, sourceInstanceId }, 'completed'),
        ...(task.version === undefined ? {} : { expectedVersion: task.version }),
        ...(task.acceptance?.asked !== true ? {} : { claim: { kind: 'accept', returnVersion: task.acceptance.returnVersion } }) }));
    // Also after a refusal: the card then stands for what is there now. A Home out of reach has nothing newer to read,
    // and a read that fails too would take the page away.
    if (result.kind !== 'failed') refresh();
    return result;
  }
  /** Takes the yes back: the Task waits for it again, with the work that came back still there. */
  async function takeBackAccept(task: TriageJobTask) {
    const result = TriageTaskWriteResultV1Schema.parse(await host.executeAction(TRIAGE_TASKS_TRANSITION_ACTION_LOCAL_ID_V1,
      buildTriageTaskTransitionV1({ entryRef: task.ref, sourceInstanceId }, 'ready_for_review')));
    if (result.kind !== 'failed') refresh();
    return result;
  }
  async function remove(task: TriageJobTask, onHeld: OnTriageTaskDeletionHeld) {
    const result = await deleteTriageTask(host, task.ref, onHeld);
    if (result.kind === 'deleted' || result.kind === 'uncertain') refresh();
    return result;
  }
  const placePhase = model === null || accountScope == null || !isPersonalTaskReferenceV1(model.root.ref, accountScope.accountId)
    ? null
    : async (phase: TriageJobTask, beside: TriageJobTask, placement: 'before' | 'after') => {
      const result = await host.executeAction('tasks.internal.reorder', {
        scope: accountScope, sourceId: phase.ref.entryId, position: { anchorId: beside.ref.entryId, placement },
      });
      if (isPluginActionApprovalRequestCreated(result)) return result;
      if (result.status !== 'applied') return internalTaskWriteFailureV1(result);
      refresh();
      return result;
    };
  return {
    placePhase,
    addPhase: model === null ? null : (title: string, signal?: AbortSignal) => create(model.root, title, true, signal),
    addTask: (phase: TriageJobTask, title: string, signal?: AbortSignal) => create(phase, title, false, signal),
    rename: (task: TriageJobTask, title: string, signal?: AbortSignal) => edit(task, { title }, signal),
    movePiece: (piece: TriageJobTask, target: TriageJobTask, signal?: AbortSignal) => edit(piece, { parent: target.ref }, signal),
    /** Makes `task` wait for `blocker`, or no longer. */
    connect: (task: TriageJobTask, blocker: TriageJobTask, wait: boolean, signal?: AbortSignal) => edit(task, {
      blockedBy: [...task.blockers.filter(ref => triageEntryRowKey(ref) !== blocker.key), ...(wait ? [blocker.ref] : [])],
    }, signal),
    accept,
    takeBackAccept,
    remove,
  };
}
