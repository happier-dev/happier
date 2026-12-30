import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { usePluginHostApi, usePluginSurfaceVisible, usePluginUiDataClientOrNull, useSurfaceContext } from '@happier-dev/plugin-ui';
import type { TriageEntryRefV1 } from '@happier-dev/triage-protocol/v1';
import { isInternalTaskReferenceV1 } from '../../../internalTasks/identity.js';
import type { TaskList } from '../../../internalTasks/source.js';
import { triageEntryRowKey } from '../../../projection/listWindow.js';
import type { TriageListSessionReads } from '../../list/useListSessionActivity.js';
import { buildTriageJobContext, type TriageJobContext } from './jobModel.js';
import { useTriageJobActivity, type TriageJobPieceActivity } from './useTriageJobActivity.js';

export type TriageJobRead = TriageJobContext & Readonly<{
  pending: boolean;
  failure: string | null;
  activity: ReadonlyMap<string, TriageJobPieceActivity>;
}>;
const EMPTY_JOB: TriageJobContext = { key: null, model: null, parent: null, job: null, path: [] };

export function useTriageJob(input: Readonly<{
  entryRef: TriageEntryRefV1 | null;
  /** Child evidence from the existing Task observation, independent of the loaded Collection rows. */
  hasChildren: boolean;
  /** It stands inside another Task: a phase, or a piece of a job. */
  hasParent?: boolean;
  presented?: boolean;
  /** Only a whole, current authorized inventory qualifies here. */
  inventory?: TaskList;
  listSessionReads?: TriageListSessionReads;
}>): TriageJobRead {
  const host = usePluginHostApi();
  const data = usePluginUiDataClientOrNull();
  const visible = usePluginSurfaceVisible() && input.presented !== false;
  const { accountScope } = useSurfaceContext();
  const entry = input.entryRef;
  const key = entry !== null && isInternalTaskReferenceV1(entry) ? triageEntryRowKey(entry) : null;
  const accountKey = JSON.stringify([accountScope?.serverId, accountScope?.accountId]);
  const authority = useMemo(() => ({ host, accountKey }), [host, accountKey]);
  const [retained, setRetained] = useState<Readonly<{
    authority: typeof authority;
    list?: TaskList;
    pending: boolean;
    failure: string | null;
  }>>();
  const enabled = key !== null && (input.hasChildren || input.hasParent === true);
  const supplied = input.inventory !== undefined;
  useEffect(() => {
    if (!enabled || !visible || supplied) return;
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
        pending: true, failure: null }));
      let list: TaskList | undefined;
      let failure: string | null = null;
      try {
        const result = await host.executeAction('tasks.internal.list', {}, { signal });
        if (result.status === 'ok') list = result;
        else failure = 'reason' in result ? result.reason : result.status;
      } catch {
        failure = 'unavailable';
      }
      reading = false;
      if (signal.aborted) return;
      setRetained(prior => ({ authority, list: list ?? (prior?.authority === authority ? prior.list : undefined),
        pending: false, failure }));
      if (refreshRequested) { refreshRequested = false; void refresh(); }
    };

    if (data !== null) void data.watchAccountData({ kind: 'internalTasks' }, () => { void refresh(); }, { signal })
      .then(watch => {
        if (signal.aborted) watch.dispose();
        else subscription = watch;
      }).catch(() => { /* An unavailable push adapter leaves the admitted read usable. */ });
    void refresh();
    return () => { controller.abort(); subscription?.dispose(); };
  }, [authority, data, enabled, host, supplied, visible]);

  const current = retained?.authority === authority ? retained : undefined;
  const inventory = input.inventory ?? current?.list;
  const previous = useRef<{ authority: typeof authority; raw: TriageJobContext; context: TriageJobContext } | undefined>(undefined);
  const raw = useMemo(() => key !== null && entry !== null && inventory !== undefined
    ? buildTriageJobContext(inventory, entry, {
      previous: previous.current?.authority === authority ? previous.current.raw : undefined,
    }) : EMPTY_JOB, [authority, key, entry, inventory]);
  // The parent graph already contains the opened phase's pieces, so both views share one activity join.
  const activity = useTriageJobActivity(visible ? raw.parent ?? raw.model ?? raw.job : null, input.listSessionReads);
  const context = useMemo(() => activity.size > 0 && entry !== null && inventory !== undefined
    ? buildTriageJobContext(inventory, entry, {
      previous: previous.current?.authority === authority ? previous.current.context : raw,
      activity,
    }) : raw, [activity, authority, entry, inventory, raw]);
  useLayoutEffect(() => { previous.current = { authority, raw, context }; }, [authority, raw, context]);
  return { ...context, activity, pending: enabled && visible && !supplied && (current?.pending ?? true),
    failure: enabled && !supplied ? current?.failure ?? null : null };
}
