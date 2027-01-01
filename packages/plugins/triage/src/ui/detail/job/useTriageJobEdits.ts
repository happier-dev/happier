import { isPluginActionApprovalRequestCreated, type PluginActionResultById } from '@happier-dev/plugin-sdk/actions';
import { usePluginHostApi, useSurfaceContext } from '@happier-dev/plugin-ui';
import { TriageTaskWriteResultV1Schema, type TriageEntryRefV1 } from '@happier-dev/triage-protocol/v1';
import { TRIAGE_TASKS_EDIT_ACTION_LOCAL_ID_V1, TRIAGE_TASKS_TRANSITION_ACTION_LOCAL_ID_V1 } from '../../../actions/tasksProtocol.js';
import { isPersonalTaskReferenceV1 } from '../../../internalTasks/identity.js';
import { internalTaskRef, internalTaskWriteFailureV1 } from '../../../internalTasks/source.js';
import { buildTriageTaskTransitionV1 } from '../../../projection/taskTransitions.js';
import { triageEntryRowKey } from '../../../projection/listWindow.js';
import type { PluginUiHostApi } from '@happier-dev/plugin-sdk/ui';
import type { TriageDetailRefresh } from '../useTriagePostMutationRow.js';
import type { TriageJobModel, TriageJobTask } from './jobModel.js';

export function refreshTriageJobAfterWrite(host: Pick<PluginUiHostApi, 'diagnostic'>, onApplied: TriageDetailRefresh): Promise<void> {
  return Promise.resolve().then(() => onApplied()).catch(() => {
    host.diagnostic({ code: 'triage_task_reread_unavailable', severity: 'warning',
      message: 'The task write settled, but its authoritative reread was unavailable.' });
  });
}

export type TriageJobIssueTaskChoice = Extract<PluginActionResultById['tasks.internal.create'], { status: 'task_choices' }>['choices'][number]['task'];

export function useTriageJobEdits(model: TriageJobModel | null, sourceInstanceId: string, onApplied: TriageDetailRefresh) {
  const host = usePluginHostApi();
  const { accountScope } = useSurfaceContext();
  const refresh = () => refreshTriageJobAfterWrite(host, onApplied);
  async function create(parent: TriageJobTask, title: string, group: boolean, signal?: AbortSignal, after?: TriageJobTask, about?: TriageEntryRefV1, useTask?: TriageJobIssueTaskChoice) {
    const result = await host.executeAction('tasks.internal.create', {
      fields: { title, parentId: parent.ref, ...(group ? { group: true as const } : {}), ...(after === undefined ? {} : { blockedBy: [after.ref] }), ...(about === undefined ? {} : { about }) },
      ...(useTask === undefined ? {} : { useTask }),
    }, { signal });
    if (!isPluginActionApprovalRequestCreated(result) && result.status === 'applied') refresh();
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
  async function takeBackAccept(task: TriageJobTask, after = onApplied) {
    const result = TriageTaskWriteResultV1Schema.parse(await host.executeAction(TRIAGE_TASKS_TRANSITION_ACTION_LOCAL_ID_V1,
      buildTriageTaskTransitionV1({ entryRef: task.ref, sourceInstanceId }, 'ready_for_review')));
    if (result.kind !== 'failed') void refreshTriageJobAfterWrite(host, after);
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
    addTask: (phase: TriageJobTask, title: string, signal?: AbortSignal, about?: TriageEntryRefV1, useTask?: TriageJobIssueTaskChoice) =>
      create(phase, title, false, signal, undefined, about, useTask),
    /** A new Task in `phase` that waits for `task`. */
    addAfter: (task: TriageJobTask, phase: TriageJobTask, title: string) => create(phase, title, false, undefined, task),
    /** A new Task in `phase` that `task` waits for. Pressed again after only the waiting failed, it isn't made twice. */
    addNeed: (task: TriageJobTask, phase: TriageJobTask, title: string) => {
      let made: TriageEntryRefV1 | undefined;
      return { made: () => made !== undefined, write: async () => {
        if (made === undefined) {
          const result = await create(phase, title, false);
          if (result.status !== 'applied') return result;
          made = internalTaskRef(result.todo.id, result.todo.ownerAccountId ?? accountScope?.accountId ?? '', accountScope?.accountId ?? '');
        }
        return await edit(task, { blockedBy: [...task.blockers, made] });
      } };
    },
    rename: (task: TriageJobTask, title: string, signal?: AbortSignal) => edit(task, { title }, signal),
    movePiece: (piece: TriageJobTask, target: TriageJobTask, signal?: AbortSignal) => edit(piece, { parent: target.ref }, signal),
    /** Makes `task` wait for `blocker`, or no longer. */
    connect: (task: TriageJobTask, blocker: TriageJobTask, wait: boolean, signal?: AbortSignal) => edit(task, {
      blockedBy: [...task.blockers.filter(ref => triageEntryRowKey(ref) !== blocker.key), ...(wait ? [blocker.ref] : [])],
    }, signal),
    accept,
    takeBackAccept,
  };
}
