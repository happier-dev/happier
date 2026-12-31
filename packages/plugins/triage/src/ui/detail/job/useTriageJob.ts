import { useCallback, useLayoutEffect, useMemo, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import { PIECE_GROUP_ORDER, type PieceGroup } from '@happier-dev/plugin-ui/components';
import { usePluginSurfaceVisible } from '@happier-dev/plugin-ui';
import type { TriageEntryRefV1 } from '@happier-dev/triage-protocol/v1';
import { triageEntryRowKey } from '../../../projection/listWindow.js';
import type { TriageListSessionReads } from '../../list/useListSessionActivity.js';
import { buildTriageJobContext, EMPTY_TRIAGE_JOB_CONTEXT, projectJobInventoryRemoval, type TriageJobContext, type TriageJobModel, type TriageJobTask } from './jobModel.js';
import { useTriageJobActivity, type TriageJobPieceActivity } from './useTriageJobActivity.js';

import type { TriageTaskInventory } from './useTriageTaskInventory.js';

const NONE_REMOVED: readonly string[] = Object.freeze([]);

export function emptyPhaseModel(root: TriageJobTask, job: TriageJobModel): TriageJobModel {
  return { root, phases: [], pieces: [], complete: job.complete,
    counts: Object.fromEntries(PIECE_GROUP_ORDER.map(group => [group, 0])) as Record<PieceGroup, number> };
}

export type TriageJobRead = TriageJobContext & Readonly<{
  pending: boolean;
  /** The Tasks couldn't be read; `retry` asks again. */
  failed: boolean;
  retry?: TriageTaskInventory['retry'];
  firstReadFailure: TriageTaskInventory['firstReadFailure'];
  /** Changes with every list that arrived, also when nothing in this job did. */
  lastRead: TriageTaskInventory['list'];
  activity: ReadonlyMap<string, TriageJobPieceActivity>;
  shown: TriageJobContext;
  setRemoved: Dispatch<SetStateAction<readonly string[]>>;
  refreshStartModel: (() => Promise<TriageJobModel | null>) | undefined;
}>;

export function useTriageJob(input: Readonly<{
  entryRef: TriageEntryRefV1 | null;
  presented?: boolean;
  inventory?: TriageTaskInventory;
  listSessionReads?: TriageListSessionReads;
}>): TriageJobRead {
  const visible = usePluginSurfaceVisible() && input.presented !== false;
  const entry = input.entryRef;
  const authority = input.inventory?.authority;
  const inventory = input.inventory?.list;
  const previous = useRef<{ authority: typeof authority; raw: TriageJobContext; context: TriageJobContext } | undefined>(undefined);
  const raw = useMemo(() => {
    if (entry === null || inventory === undefined) return EMPTY_TRIAGE_JOB_CONTEXT;
    const prior = previous.current;
    return buildTriageJobContext(inventory, entry, {
      previous: prior !== undefined && prior.authority === authority ? prior.raw : undefined,
    });
  }, [authority, entry, inventory]);
  // The parent graph already contains the opened phase's pieces, so both views share one activity join.
  const activity = useTriageJobActivity(visible ? raw.parent ?? raw.model ?? raw.job : null, input.listSessionReads);
  const context = useMemo(() => {
    if (activity.size === 0 || entry === null || inventory === undefined) return raw;
    const prior = previous.current;
    return buildTriageJobContext(inventory, entry, {
      previous: prior !== undefined && prior.authority === authority ? prior.context : raw,
      activity,
    });
  }, [activity, authority, entry, inventory, raw]);
  useLayoutEffect(() => { previous.current = { authority, raw, context }; }, [authority, raw, context]);
  const entryKey = entry === null ? null : triageEntryRowKey(entry);
  const scope = useMemo(() => ({ authority, entryKey }), [authority, entryKey]);
  const [held, setHeld] = useState({ scope, keys: NONE_REMOVED });
  if (held.scope !== scope) setHeld({ scope, keys: NONE_REMOVED });
  const removed = held.scope === scope ? held.keys : NONE_REMOVED;
  const setRemoved = useCallback<TriageJobRead['setRemoved']>(change => {
    setHeld(current => current.scope === scope ? { scope, keys: typeof change === 'function' ? change(current.keys) : change } : current);
  }, [scope]);
  // One projection feeds the story and its Start lead while the Home still has the held Tasks.
  const shown = useMemo(() => {
    if (entry === null || inventory === undefined || removed.length === 0) return context;
    const projected = buildTriageJobContext(projectJobInventoryRemoval(inventory, removed), entry, { activity });
    return { ...projected,
      model: projected.model ?? (context.model === null ? null : emptyPhaseModel(context.model.root, context.model)),
      parent: projected.parent ?? context.parent, job: projected.job ?? context.job };
  }, [activity, context, entry, inventory, removed]);
  const refresh = input.inventory?.refresh;
  const refreshModel = useCallback(async () => {
    const list = await refresh?.();
    return list === undefined || entry === null ? null : buildTriageJobContext(list, entry, { activity }).model;
  }, [activity, entry, refresh]);
  return { ...context, shown, setRemoved, refreshStartModel: removed.length === 0 ? undefined : refreshModel,
    activity, pending: input.inventory?.pending ?? false, failed: input.inventory?.failed ?? false,
    retry: input.inventory?.retry, firstReadFailure: input.inventory?.firstReadFailure, lastRead: inventory };
}
