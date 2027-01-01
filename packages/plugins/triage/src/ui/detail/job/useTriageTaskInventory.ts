import { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState } from 'react';
import { usePluginHostApi, usePluginSurfaceVisible, usePluginUiDataClientOrNull, useSurfaceContext } from '@happier-dev/plugin-ui';
import { isPluginError, readPluginErrorRequestIdV1 } from '@happier-dev/plugin-sdk';
import type { PluginUiActionFailureV1 } from '@happier-dev/plugin-sdk/ui';
import type { TaskList } from '../../../internalTasks/source.js';

/** The admitted open Task's Account list and the Home wake for exact reads. */
export function useTriageTaskInventory(
  key: string | null, presented = true, onBroadChange?: () => void, watchChanges = true, carry = false,
  { recoverExactRead = false }: Readonly<{ recoverExactRead?: boolean }> = {},
) {
  const host = usePluginHostApi();
  const data = usePluginUiDataClientOrNull();
  const visible = usePluginSurfaceVisible() && presented;
  const { accountScope } = useSurfaceContext();
  const accountKey = JSON.stringify([accountScope?.serverId, accountScope?.accountId]);
  const listKey = carry ? null : key;
  const authority = useMemo(() => ({ host, accountKey, key: listKey }), [host, accountKey, listKey]);
  const [retained, setRetained] = useState<Readonly<{
    authority: typeof authority;
    list?: TaskList;
    pending: boolean;
    failed: boolean;
    firstReadFailure?: PluginUiActionFailureV1;
  }>>();
  const current = retained?.authority === authority ? retained : undefined;
  const active = visible && (key !== null || (carry && current !== undefined));
  const needsHomeWake = visible && recoverExactRead;
  const refreshCurrent = useRef<Readonly<{ authority: typeof authority; run: () => Promise<TaskList | undefined> }>>(undefined);
  const refresh = useCallback(async () => {
    const current = refreshCurrent.current;
    return current !== undefined && current.authority === authority ? current.run() : undefined;
  }, [authority]);
  const retry = useCallback(() => { void refresh(); }, [refresh]);
  const refreshUnansweredEntry = useEffectEvent(() => onBroadChange?.());
  useEffect(() => {
    if (!active && !needsHomeWake) return;
    const controller = new AbortController();
    const { signal } = controller;
    let subscription: { dispose(): void } | undefined;
    let reading: AbortController | undefined;
    let refreshRequested = false;
    let firstReadFailure: PluginUiActionFailureV1 | null | undefined;

    /** `anew` drops a read that is still out: one sent before the connection was lost may never be answered. */
    const refresh = async (anew = false) => {
      if (signal.aborted) return;
      if (reading !== undefined && !anew) { refreshRequested = true; return; }
      reading?.abort();
      const own = reading = new AbortController();
      refreshRequested = false;
      setRetained(prior => ({ authority, list: prior?.authority === authority ? prior.list : undefined,
        pending: true, failed: false, firstReadFailure: firstReadFailure ?? undefined }));
      let list: TaskList | undefined;
      let failure: PluginUiActionFailureV1 | null = null;
      try {
        const result = await host.executeAction('tasks.internal.list', {}, { signal: own.signal });
        if (result.status === 'ok') list = result;
        else failure = { ok: false, errorCode: 'reason' in result ? result.reason : 'unavailable' };
      } catch (error) {
        const requestId = isPluginError(error) ? readPluginErrorRequestIdV1(error) : undefined;
        failure = { ok: false, errorCode: isPluginError(error) ? error.code : 'unavailable',
          ...(requestId === undefined ? {} : { requestId }) };
      }
      if (signal.aborted || reading !== own) return;
      reading = undefined;
      // A queued refresh can begin before React commits the first answer.
      if (firstReadFailure === undefined) firstReadFailure = failure;
      const initialFailure = firstReadFailure ?? undefined;
      setRetained(prior => ({ authority, list: list ?? (prior?.authority === authority ? prior.list : undefined),
        pending: false, failed: failure !== null, firstReadFailure: initialFailure }));
      if (refreshRequested) { refreshRequested = false; void refresh(); }
      return list;
    };

    if (watchChanges && data !== null) void data.watchAccountData({ kind: 'internalTasks' }, change => {
      if (signal.aborted) return;
      if (change === undefined) refreshUnansweredEntry();
      if (active) void refresh(change === undefined);
    }, { signal })
      .then(watch => {
        if (signal.aborted) watch.dispose();
        else subscription = watch;
      }).catch(() => { /* An unavailable push adapter leaves the admitted read usable. */ });
    if (active) {
      refreshCurrent.current = { authority, run: () => refresh(true) };
      void refresh();
    }
    return () => { refreshCurrent.current = undefined; controller.abort(); reading?.abort(); subscription?.dispose(); };
  }, [active, authority, data, host, needsHomeWake, watchChanges]);

  const list = key !== null || carry ? current?.list : undefined;
  const pending = active && (current?.pending ?? true);
  const failed = current?.failed === true;
  const firstReadFailure = current?.firstReadFailure;
  return useMemo(() => ({ authority, list, pending, failed, firstReadFailure, retry, refresh }),
    [authority, list, pending, failed, firstReadFailure, retry, refresh]);
}

export type TriageTaskInventory = ReturnType<typeof useTriageTaskInventory>;
