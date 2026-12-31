import { isPluginActionApprovalRequestCreated, type PluginActionInputById } from '@happier-dev/plugin-sdk/actions';
import type { PluginTranslate } from '@happier-dev/plugin-ui';
import type { PluginUiHeldAction, PluginUiHostApi } from '@happier-dev/plugin-sdk/ui';
import type { TriageEntryRefV1 } from '@happier-dev/triage-protocol/v1';

import { TRIAGE_TASKS_DELETE_ACTION_LOCAL_ID_V1, TriageDeleteTaskActionResultV1Schema } from '../../actions/tasksProtocol.js';
import { triageTaskWriteInvocationFailureV1 } from '../../actions/taskWriteFailure.js';
import type { TriagePluralCountV1 } from '../pluralCount.js';
import { openTriageLinkedEntry } from '../navigation/openLinkedEntry.js';
import { internalTaskActionAddress, internalTaskWriteFailure, isTaskConfirmationDeclined } from './useTaskPause.js';

type TaskActions = Pick<PluginUiHostApi, 'executeAction'>;

export async function readTriageTaskGraphPreview(host: TaskActions, entryRef: TriageEntryRefV1,
  preview: NonNullable<Extract<PluginActionInputById['tasks.internal.read'], { preview?: unknown }>['preview']>, signal?: AbortSignal) {
  const address = internalTaskActionAddress(entryRef);
  if (address === null) return { kind: 'refused', reason: 'unsupportedField' } as const;
  const input = { ...address, preview };
  const result = await host.executeAction('tasks.internal.read', input, signal === undefined ? undefined : { signal });
  if (isPluginActionApprovalRequestCreated(result)) return { kind: 'refused', reason: 'approvalRequired' } as const;
  if (result.status === 'present_content_withheld') return { kind: 'refused', reason: result.reason } as const;
  if (result.status !== 'applied' && result.status !== 'plan_applied') return internalTaskWriteFailure(result);
  return result.status !== 'applied' || result.preview === undefined ? { kind: 'failed', failure: { class: 'transient', code: 'taskDataUnavailable' } } as const
    : { kind: 'preview', expected: result.preview } as const;
}

export async function prepareTriageTaskMove(host: Pick<PluginUiHostApi, 'executeAction' | 'notify' | 'openSurface'>,
  entryRef: TriageEntryRefV1, previous: TriageEntryRefV1 | null, destination: TriageEntryRefV1 | null,
  text: PluginTranslate, readTitle: (ref: TriageEntryRefV1) => string | undefined, signal?: AbortSignal): Promise<{ afterApplied(): Promise<void> }> {
  const result = await readTriageTaskGraphPreview(host, entryRef, { kind: 'move', parentId: destination?.entryId ?? null }, signal)
    .catch(() => undefined);
  const expected = result?.kind === 'preview' ? result.expected : undefined;
  const title = destination === null ? (previous === null ? undefined : readTitle(previous))
    : expected?.parent?.title ?? readTitle(destination);
  return {
    async afterApplied() {
      const lines: string[] = [];
      if (title !== undefined) lines.push(destination === null
        ? text('plugins.triage.tasks.move.out', 'Moved out of {title}', { title })
        : text('plugins.triage.tasks.move.done', 'Moved to {title}', { title }));
      if (expected !== undefined && expected.children > 0) lines.push(expected.children === 1
        ? text('plugins.triage.tasks.move.children.one', 'Its sub-task goes along.')
        : text('plugins.triage.tasks.move.children.other', 'Its {count} sub-tasks go along.', { count: expected.children }));
      if (expected !== undefined && expected.released.length > 0) lines.push(text('plugins.triage.tasks.move.canStart',
        'Can start now: {names}', { names: expected.released.map(task => task.title).join(', ') }));
      if (lines.length > 0) await host.notify(lines.join('\n')).catch(() => undefined);
      if (destination !== null) await openTriageLinkedEntry(host, destination);
    },
  };
}

/** The row is gone, so the App says what went, where its Tasks are and what can begin. */
export function sayTriageTaskDeleted(host: Pick<PluginUiHostApi, 'notify'>, text: PluginTranslate, count: TriagePluralCountV1, title: string,
  deleted: Parameters<typeof triageTaskDeletedDetail>[2]): void {
  const detail = triageTaskDeletedDetail(text, count, deleted);
  void host.notify([text('plugins.triage.tasks.job.deleted', '“{name}” is deleted', { name: title }), ...(detail === '' ? [] : [detail])]
    .join('\n')).catch(() => undefined);
}

/** Where the Tasks inside stand now, and what can begin. */
export function triageTaskDeletedDetail(text: PluginTranslate, count: TriagePluralCountV1,
  deleted: Pick<Extract<Awaited<ReturnType<typeof deleteTriageTask>>, { kind: 'deleted' }>, 'children' | 'group' | 'released'>
    & Pick<Extract<Awaited<ReturnType<typeof readTriageTaskGraphPreview>>, { kind: 'preview' }>['expected'], 'parent'>): string {
  return [
    ...(!deleted.group || deleted.children === 0 ? [] : [deleted.parent === undefined
      ? count('tasks.job.deletedJobTasks', deleted.children, { one: 'Its Task stays in your list.', other: 'Its {count} Tasks stay in your list.' })
      : count('tasks.job.deletedTasks', deleted.children,
        { one: 'Its Task stands directly in the job.', other: 'Its {count} Tasks stand directly in the job.' })]),
    ...(deleted.released.length === 0 ? [] : [text('plugins.triage.tasks.move.canStart', 'Can start now: {names}',
      { names: deleted.released.map(task => task.title).join(', ') })]),
  ].join('\n');
}

export type OnTriageTaskDeletionHeld = (
  held: PluginUiHeldAction,
  expected: Extract<Awaited<ReturnType<typeof readTriageTaskGraphPreview>>, { kind: 'preview' }>['expected'],
) => void;

/** Each attempt reviews the current consequence. An outdated confirmation cannot authorize a different graph. */
export async function deleteTriageTask(host: TaskActions, entryRef: TriageEntryRefV1, onHeld?: OnTriageTaskDeletionHeld) {
  const address = internalTaskActionAddress(entryRef);
  if (address === null) return { kind: 'refused', reason: 'unsupportedField' } as const;
  const attempt = async () => {
    const preview = await readTriageTaskGraphPreview(host, entryRef, { kind: 'delete' });
    if (preview.kind !== 'preview') return preview;
    const input = { v: 1, ...address, expected: preview.expected } as const;
    const value = onHeld === undefined ? await host.executeAction(TRIAGE_TASKS_DELETE_ACTION_LOCAL_ID_V1, input)
      : await host.executeAction(TRIAGE_TASKS_DELETE_ACTION_LOCAL_ID_V1, input, { onHeld: held => onHeld(held, preview.expected) });
    if (isPluginActionApprovalRequestCreated(value)) return { kind: 'refused', reason: 'approvalRequired' } as const;
    const result = TriageDeleteTaskActionResultV1Schema.parse(value);
    return result.status === 'deleted' ? { kind: 'deleted', parent: preview.expected.parent, children: preview.expected.children,
      group: preview.expected.group === true, released: preview.expected.released } as const : internalTaskWriteFailure(result);
  };
  try {
    const result = await attempt();
    return onHeld === undefined && result.kind === 'refused' && result.reason === 'task_graph_changed' ? await attempt() : result;
  } catch (error) {
    if (isTaskConfirmationDeclined(error)) return { kind: 'cancelled' } as const;
    return triageTaskWriteInvocationFailureV1(error);
  }
}
