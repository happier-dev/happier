import * as React from 'react';
import { presentActionFailure, type PluginUiActionFailureV1, type PluginUiHeldAction } from '@happier-dev/plugin-sdk/ui';
import { usePluginHostApi, usePluginSurfaceVisible, usePluginTranslation } from '@happier-dev/plugin-ui';
import type { TriageEntryRefV1 } from '@happier-dev/triage-protocol/v1';
import { internalTaskRef, type TaskList } from '../../../internalTasks/source.js';
import type { TriageOwnTaskDeleteArrival } from '../../taskDraftHandoff.js';
import { isHomeUnreachable, taskWriteMessage, taskWriteNoticeMessage } from '../../taskWriteMessage.js';
import { useTriagePluralCount } from '../../pluralCount.js';
import { deleteTriageTask, triageTaskDeletedDetail } from '../taskGraphActions.js';
import type { TriageDetailRefresh } from '../useTriagePostMutationRow.js';
import { TriageJobNoticeCard, type TriageJobNotice } from './JobNotice.js';
import { countJobTaskWaiters, jobInventoryTaskKey, localRefKey, type TriageJobPhase, type TriageJobTask } from './jobModel.js';
import type { TriageJobYes } from './jobYes.js';
import { refreshTriageJobAfterWrite } from './useTriageJobEdits.js';

export type HeldDeletionTask = Pick<TriageJobTask, 'key' | 'ref' | 'title'>;

/** The list and the Job Story both hold and settle deletions through this page-local owner. */
export function useHeldTaskDeletion({ entryKey, lastRead, onApplied, presented = true, setRemoved, describeYes }: Readonly<{
  entryKey: string;
  lastRead: TaskList | undefined;
  onApplied: TriageDetailRefresh;
  presented?: boolean;
  describeYes?: (yes: TriageJobYes) => { title: string; detail: string | undefined };
  setRemoved: React.Dispatch<React.SetStateAction<readonly string[]>>;
}>) {
  const host = usePluginHostApi();
  const text = usePluginTranslation();
  const count = useTriagePluralCount();
  const visible = usePluginSurfaceVisible();
  const active = React.useRef<object | null>(null);
  /** The deletion Undo can still take back. */
  const pending = React.useRef<PluginUiHeldAction | null>(null);
  /** A change is waiting to start, or a deletion is waiting for admission or an answer. */
  const waiting = React.useRef(false);
  /** Settles with the last deletion, before another write against its job can start. */
  const deleted = React.useRef<Promise<unknown>>(SETTLED);
  const leaving = React.useRef<Readonly<{ phase: TriageJobPhase; kept: Promise<boolean> }> | null>(null);
  /** Counts the person's changes: a later one may need the card, so an earlier refusal goes to the App's notice. */
  const changes = React.useRef(0);
  React.useLayoutEffect(() => {
    active.current = visible && presented ? {} : null;
    return () => {
      active.current = null;
      pending.current?.send();
    };
  }, [entryKey, presented, visible]);
  const [notice, setNotice] = React.useState<TriageJobNotice | null>(null);
  const [busy, setBusy] = React.useState(false);
  const retireNotice = React.useCallback(() => {
    pending.current?.send();
    pending.current = null;
    setNotice(null);
  }, []);
  const settleDeletion = React.useCallback(async (nextDeleteTitle?: string, options?: { keepUnrelatedNotice?: true }) => {
    const successor = nextDeleteTitle !== undefined;
    if (successor && waiting.current) {
      setNotice({ title: text('plugins.triage.tasks.job.stillThere', '“{name}” is still there', { name: nextDeleteTitle }), stopped: CHANGED });
      return false;
    }
    if (successor) waiting.current = true;
    if (pending.current !== null || options?.keepUnrelatedNotice !== true) retireNotice();
    try { await deleted.current; return true; }
    finally { if (successor) waiting.current = false; }
  }, [retireNotice, text]);
  const begin = () => { retireNotice(); setBusy(true); waiting.current = true; return ++changes.current; };
  const send = <Result,>(write: () => Promise<Result>) => deleted.current.then(() => { waiting.current = false; return write(); });
  const remove = (task: HeldDeletionTask, phase?: TriageJobPhase, onBegin?: () => void) => {
    const unchanged = text('plugins.triage.tasks.job.stillThere', '“{name}” is still there', { name: task.title });
    if (waiting.current) { setNotice({ title: unchanged, stopped: CHANGED }); return; }
    const change = begin();
    onBegin?.();
    const initiatedAt = active.current;
    let held: PluginUiHeldAction | undefined;
    const restore = () => {
      if (leaving.current?.phase.key === task.key) leaving.current = null;
      setRemoved(keys => keys.filter(key => key !== task.key));
    };
    const context = { sourceName: 'Happier', operation: 'edit' } as const;
    const answer = deleted.current.then(() => deleteTriageTask(host, task.ref, (admitted, expected) => {
      held = admitted;
      waiting.current = false;
      if (initiatedAt === null || active.current !== initiatedAt) {
        admitted.send();
        return;
      }
      pending.current = admitted;
      if (phase !== undefined) leaving.current = { phase, kept: answer.then(result => result.kind !== 'deleted') };
      setRemoved(keys => [...keys, task.key]);
      setBusy(false);
      const waiterCount = Math.max(lastRead === undefined ? 0 : countJobTaskWaiters(lastRead, task.key), expected.released.length);
      const detail = expected.group || expected.children > 0
        ? triageTaskDeletedDetail(text, count, { ...expected, group: expected.group === true })
        : waiterCount === 0 ? '' : count('tasks.job.notWaiting', waiterCount, {
          one: 'One Task doesn’t wait for it any more.', other: '{count} Tasks don’t wait for it any more.',
        });
      setNotice({
        title: text('plugins.triage.tasks.job.deleted', '“{name}” is deleted', { name: task.title }),
        ...(detail === '' ? {} : { detail }),
        press: { kind: 'undo', run: admitted.drop },
      });
      void admitted.decision.then(decision => {
        if (pending.current === admitted) {
          pending.current = null;
          setNotice(null);
        }
        if (decision === 'dropped') restore();
      });
    }));
    deleted.current = answer;
    return answer.then(async result => {
      if (held === undefined) { waiting.current = false; setBusy(false); }
      if (result.kind === 'deleted') {
        await refreshTriageJobAfterWrite(host, onApplied);
        return;
      }
      if (result.kind === 'uncertain') void refreshTriageJobAfterWrite(host, onApplied);
      if (held !== undefined && await held.decision === 'dropped') return;
      if (held !== undefined) restore();
      if (result.kind === 'cancelled') return;
      const stopped = result;
      if (initiatedAt === null || active.current !== initiatedAt || changes.current !== change) {
        if (held !== undefined) {
          const reason = await taskWriteNoticeMessage(held, text, stopped, context);
          held.notify([unchanged, reason].join('\n'));
        }
        return;
      }
      setNotice(stopped.kind === 'uncertain'
        ? { persistent: true, title: taskWriteMessage(text, { ...stopped, message: undefined }, context) }
        : { title: unchanged, stopped, ...(held === undefined && stopped.kind === 'failed'
          ? { press: { kind: 'again', run: () => remove(task, phase, onBegin) } } : {}) });
    });
  };
  // The arrival ending drops its inventory. Only a new read shows that the Home answers again.
  React.useEffect(() => {
    if (lastRead === undefined) return;
    setNotice(shown => shown?.stopped !== undefined && isHomeUnreachable(shown.stopped) ? null : shown);
  }, [lastRead]);
  const shown = React.useMemo(() => {
    if (notice?.yes === undefined || describeYes === undefined) return notice;
    const { title, detail } = describeYes(notice.yes);
    return { ...notice, title, ...(detail === undefined ? {} : { detail }) };
  }, [describeYes, notice]);
  const card = React.useMemo(() => shown === null ? null
    : <TriageJobNoticeCard text={text} notice={shown} busy={busy} onClose={retireNotice} />, [busy, retireNotice, shown, text]);

  return { begin, busy, card, changes, leaving, remove, retireNotice, send, setBusy, setNotice, settleDeletion, waiting };
}

const SETTLED: Promise<unknown> = Promise.resolve();
export const CHANGED = { kind: 'refused', reason: 'task_graph_changed' } as const;

/** Adopt the handoff only against the target's settled task read, including the task's current parent. */
export function useArrivedTaskDeletion(
  arrival: TriageOwnTaskDeleteArrival | undefined,
  parent: TriageEntryRefV1 | null,
  { lastRead, pending, firstReadFailure }: Readonly<{
    lastRead: TaskList | undefined; pending: boolean; firstReadFailure: PluginUiActionFailureV1 | undefined;
  }>,
  remove: ((task: HeldDeletionTask) => Promise<void> | undefined) | undefined,
): void {
  const host = usePluginHostApi();
  const text = usePluginTranslation();
  React.useEffect(() => {
    if (arrival === undefined) return;
    if (firstReadFailure !== undefined) {
      if (!arrival.take()) return;
      arrival.finish();
      const title = text('plugins.triage.tasks.job.stillThere', '“{name}” is still there', { name: arrival.title });
      void presentActionFailure(host, firstReadFailure).catch(() => null).then(presentation => {
        const reason = presentation?.reason == null || presentation.reason === firstReadFailure.errorCode
          ? text('plugins.triage.internal.unavailable', 'This task could not be read') : presentation.reason;
        return host.notify([title, reason].join('\n'), { severity: 'error' });
      }).catch(() => {});
      return;
    }
    if (pending || lastRead === undefined) return;
    const viewer = lastRead.scope.accountId;
    const parentKey = parent === null ? null : localRefKey(parent, viewer);
    if (parentKey !== (arrival.parent === null ? null : localRefKey(arrival.parent, viewer)) || !arrival.take()) return;
    if (remove === undefined) { arrival.finish(); return; }
    const key = localRefKey(arrival.task, viewer);
    const task = lastRead.todos.find(todo => jobInventoryTaskKey(todo, viewer) === key);
    if (task === undefined) { arrival.finish(); return; }
    const owner = task.ownerAccountId ?? viewer;
    const currentParentKey = task.parentId === undefined ? null
      : localRefKey(internalTaskRef(task.parentId, owner, viewer), viewer);
    const settled = currentParentKey === parentKey
      ? remove({ key, ref: internalTaskRef(task.id, owner, viewer), title: task.title })
      : undefined;
    if (settled === undefined) arrival.finish();
    else void settled.finally(arrival.finish);
  }, [arrival, firstReadFailure, host, lastRead, parent, pending, remove, text]);
}
