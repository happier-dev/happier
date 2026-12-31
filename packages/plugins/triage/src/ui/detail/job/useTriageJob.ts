import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { usePluginSurfaceVisible } from '@happier-dev/plugin-ui';
import type { TriageEntryRefV1 } from '@happier-dev/triage-protocol/v1';
import type { TriageListSessionReads } from '../../list/useListSessionActivity.js';
import { buildTriageJobContext, EMPTY_TRIAGE_JOB_CONTEXT, type TriageJobContext } from './jobModel.js';
import { useTriageJobActivity, type TriageJobPieceActivity } from './useTriageJobActivity.js';

import type { TriageTaskInventory } from './useTriageTaskInventory.js';

export type TriageJobRead = TriageJobContext & Readonly<{
  pending: boolean;
  /** The Tasks couldn't be read; `retry` asks again. */
  failed: boolean;
  retry?: TriageTaskInventory['retry'];
  firstReadFailure: TriageTaskInventory['firstReadFailure'];
  /** Changes with every list that arrived, also when nothing in this job did. */
  lastRead: TriageTaskInventory['list'];
  activity: ReadonlyMap<string, TriageJobPieceActivity>;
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
  return { ...context, activity, pending: input.inventory?.pending ?? false, failed: input.inventory?.failed ?? false,
    retry: input.inventory?.retry, firstReadFailure: input.inventory?.firstReadFailure, lastRead: inventory };
}
