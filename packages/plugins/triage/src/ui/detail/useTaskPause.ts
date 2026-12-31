import * as React from 'react';
import { usePluginHostApi } from '@happier-dev/plugin-ui';
import type { PluginUiActionControlExecution } from '@happier-dev/plugin-sdk/ui';
import type { TriageEntryRefV1 } from '@happier-dev/triage-protocol/v1';
import type { PluginActionInputById, PluginActionResultById } from '@happier-dev/plugin-sdk/actions';
import { isPluginActionApprovalRequestCreated } from '@happier-dev/plugin-sdk/actions';
import { isPluginActionConfirmationDeclined, projectPluginActionRejectionV1 } from '@happier-dev/plugin-ui/hostApi';

import { triageTaskWriteInvocationFailureV1 } from '../../actions/taskWriteFailure.js';
import { internalTaskOwnerAccountIdV1 } from '../../internalTasks/identity.js';
import { hostTaskExecution } from './taskWrite.js';

export function internalTaskActionAddress(entryRef: TriageEntryRefV1, taskId = entryRef.entryId) {
  const ownerAccountId = internalTaskOwnerAccountIdV1(entryRef, '');
  return ownerAccountId === null ? null : { taskId, ...(ownerAccountId === '' ? {} : { ownerAccountId }) };
}

export function internalTaskWriteFailure(result: Exclude<PluginActionResultById['tasks.internal.edit'], { status: 'applied' }>) {
  if (result.status === 'refused') return { kind: 'refused', reason: result.reason } as const;
  if (result.status === 'uncertain') return { kind: 'uncertain', failure: { class: 'unknown', code: result.reason } } as const;
  return { kind: 'failed', failure: { class: 'transient', code: result.status === 'failed' ? result.reason : 'taskDataUnavailable' } } as const;
}

/** The person said no to the question this press asked: nothing changed and nothing failed. */
export function isTaskConfirmationDeclined(error: unknown): boolean {
  return isPluginActionConfirmationDeclined(projectPluginActionRejectionV1(error, (_key, fallback) => fallback ?? ''));
}

export function useTriageTaskPause({ entryRef, taskId, version, before, onApplied }: Readonly<{
  entryRef: TriageEntryRefV1;
  taskId: string;
  version?: number;
  /** Settles what the page still holds back, so the pause meets the job as it then is. */
  before?: () => Promise<unknown>;
  onApplied: (result: Extract<PluginActionResultById['tasks.internal.edit'], { status: 'applied' }>) => void | Promise<void>;
}>) {
  const host = usePluginHostApi();
  const action = 'tasks.internal.edit';
  const [busy, setBusy] = React.useState(false);
  const [failure, setFailure] = React.useState<ReturnType<typeof internalTaskWriteFailure> | ReturnType<typeof triageTaskWriteInvocationFailureV1> | null>(null);
  const active = React.useRef(false);
  const reread = React.useRef<Promise<void>>(Promise.resolve());

  const prepare = (change: { hold: { reason?: string } | null }) => {
    const target = internalTaskActionAddress(entryRef, taskId);
    if (active.current || target === null) return null;
    const fields: NonNullable<PluginActionInputById['tasks.internal.edit']['fields']> = change;
    const input = {
      ...target, ...(taskId === entryRef.entryId && version !== undefined ? { expectedVersion: version } : {}),
      fields,
    };
    active.current = true;
    setBusy(true);
    setFailure(null);
    return { input };
  };
  const settle = (result: PluginActionResultById['tasks.internal.edit']) => {
    if (result.status !== 'applied') {
      const refusal = internalTaskWriteFailure(result);
      setFailure(refusal);
      return refusal;
    }
    reread.current = Promise.resolve().then(() => onApplied(result)).catch(() => {
      host.diagnostic({ code: 'triage_task_reread_unavailable', severity: 'warning',
        message: 'The task write settled, but its authoritative reread was unavailable.' });
    });
    return null;
  };
  const finish = (execution: ReturnType<typeof hostTaskExecution>) => {
    active.current = false;
    setBusy(false);
    if (execution.ok) {
      if (isPluginActionApprovalRequestCreated(execution.result)) return settle({ status: 'refused', reason: 'approvalRequired' });
      return settle(execution.result as PluginActionResultById['tasks.internal.edit']);
    }
    if (isTaskConfirmationDeclined(execution.error)) return null;
    const refusal = triageTaskWriteInvocationFailureV1(execution.error);
    setFailure(refusal);
    return refusal;
  };
  return {
    prepare: async (change: Parameters<typeof prepare>[0], signal: AbortSignal) => {
      await before?.();
      // The button went away meanwhile, and nobody would settle what begins now.
      return signal.aborted ? null : prepare(change);
    }, action, onSettled: (execution: PluginUiActionControlExecution) => finish(hostTaskExecution(execution)), busy, failure,
    apply: async (change: Parameters<typeof prepare>[0]) => {
      const prepared = prepare(change);
      if (prepared === null) return null;
      const execution = await Promise.resolve(before?.()).then(() => host.executeAction(action, prepared.input))
        .then(result => ({ ok: true as const, result }), error => ({ ok: false as const, error }));
      const refusal = finish(execution);
      // Saved is answered with the page showing it; otherwise a field falls back to the words from before.
      if (refusal === null) await reread.current;
      return refusal;
    },
  };
}
