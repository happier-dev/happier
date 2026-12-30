import { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState } from 'react';
import { usePluginHostApi, usePluginSurfaceVisible, usePluginUiDataClientOrNull, useSurfaceContext } from '@happier-dev/plugin-ui';
import type { TaskList } from '../../../internalTasks/source.js';

/** The open Task's one authorized list and Account change subscription. */
export function useTriageTaskInventory(key: string | null, presented = true, onBroadChange?: () => void) {
  const host = usePluginHostApi();
  const data = usePluginUiDataClientOrNull();
  const visible = usePluginSurfaceVisible() && presented;
  const { accountScope } = useSurfaceContext();
  const accountKey = JSON.stringify([accountScope?.serverId, accountScope?.accountId]);
  const authority = useMemo(() => ({ host, accountKey, key }), [host, accountKey, key]);
  const [retained, setRetained] = useState<Readonly<{
    authority: typeof authority;
    list?: TaskList;
    pending: boolean;
    failed: boolean;
  }>>();
  const active = key !== null && visible;
  const refreshCurrent = useRef<() => Promise<void>>(undefined);
  const retry = useCallback(() => { void refreshCurrent.current?.(); }, []);
  const refreshUnansweredEntry = useEffectEvent(() => onBroadChange?.());
  useEffect(() => {
    if (!active) return;
    const controller = new AbortController();
    const { signal } = controller;
    let subscription: { dispose(): void } | undefined;
    let reading = false;
    let refreshRequested = false;

    const refresh = async () => {
      if (signal.aborted) return;
      if (reading) { refreshRequested = true; return; }
      reading = true;
      setRetained(prior => ({ authority, list: prior?.authority === authority ? prior.list : undefined,
        pending: true, failed: false }));
      let list: TaskList | undefined;
      try {
        const result = await host.executeAction('tasks.internal.list', {}, { signal });
        if (result.status === 'ok') list = result;
      } catch {
        // The job can keep its last graph. Pickers fall back to the window.
      }
      reading = false;
      if (signal.aborted) return;
      setRetained(prior => ({ authority, list: list ?? (prior?.authority === authority ? prior.list : undefined),
        pending: false, failed: list === undefined }));
      if (refreshRequested) { refreshRequested = false; void refresh(); }
    };

    if (data !== null) void data.watchAccountData({ kind: 'internalTasks' }, change => {
      if (signal.aborted) return;
      if (change === undefined) refreshUnansweredEntry();
      void refresh();
    }, { signal })
      .then(watch => {
        if (signal.aborted) watch.dispose();
        else subscription = watch;
      }).catch(() => { /* An unavailable push adapter leaves the admitted read usable. */ });
    refreshCurrent.current = refresh;
    void refresh();
    return () => { refreshCurrent.current = undefined; controller.abort(); subscription?.dispose(); };
  }, [active, authority, data, host]);

  const current = retained?.authority === authority ? retained : undefined;
  const list = current?.list;
  const pending = active && (current?.pending ?? true);
  const failed = current?.failed === true;
  return useMemo(() => ({ authority, list, pending, failed, retry }), [authority, list, pending, failed, retry]);
}

export type TriageTaskInventory = ReturnType<typeof useTriageTaskInventory>;
