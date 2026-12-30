import * as React from 'react';
import {
  usePluginHostApi,
  usePluginSurfaceActivity,
  usePluginTranslation,
  useSurfaceContext,
} from '@happier-dev/plugin-ui';

import type { InternalTaskListProjection } from '../internalTasks/listProjection.js';
import { isHostCancellation } from '../hostCancellation.js';
import { triageEntryRowKey, type TriageListRowV1 } from '../projection/listWindow.js';
import { presentTriageMountedUiActionFailure } from '../ui/mountedActions.js';
import { openTriageLinkedEntry } from '../ui/navigation/openLinkedEntry.js';
import { useTriageListWindow } from '../ui/window/useTriageListWindow.js';
import { useTriageListWindowViewDemand } from '../ui/window/useTriageListWindowViewDemand.js';

const EMPTY_ROWS: readonly TriageListRowV1[] = Object.freeze([]);

/**
 * Pure projection of Tasks linked to or claimed/assigned to one exact Session.
 *
 * Reads only the already-projected Task list window (`readOwner.getRow` / `rows` + `taskProjection`):
 * zero new pollers, zero N+1 reads, zero settings-blob writes.
 */
function projectSessionTasks(input: Readonly<{
  sessionId: string;
  rows: readonly TriageListRowV1[] | undefined;
  getRow?: ((key: string) => TriageListRowV1 | null) | undefined;
  taskProjection: InternalTaskListProjection | undefined;
}>): readonly TriageListRowV1[] {
  const { sessionId, rows, getRow, taskProjection } = input;
  if (!sessionId || !taskProjection) return EMPTY_ROWS;

  const matchedKeys: string[] = [];
  const seen = new Set<string>();
  for (const entry of taskProjection.entries) {
    const linked = entry.result.kind !== 'failed'
      && entry.result.links.some((link) => link.sessionId === sessionId);
    const claimed = entry.claim?.attemptBinding.sessionId === sessionId;
    if (!linked && !claimed) continue;
    const key = triageEntryRowKey(entry.entryRef);
    if (seen.has(key)) continue;
    seen.add(key);
    matchedKeys.push(key);
  }
  if (matchedKeys.length === 0) return EMPTY_ROWS;

  // The Session relation names the entries. The list lens only names which ones
  // the Triage list is currently displaying, so prefer unfiltered retained truth.
  if (getRow !== undefined) {
    const resolved: TriageListRowV1[] = [];
    for (const key of matchedKeys) {
      const row = getRow(key);
      if (row !== null) resolved.push(row);
    }
    return resolved;
  }

  if (!rows || rows.length === 0) return EMPTY_ROWS;
  return rows.filter((row) => seen.has(triageEntryRowKey(row.entryRef)));
}

/** The Tasks of the Session this surface belongs to, from the one mounted list, and the way to open one. */
export function useSessionTasks() {
  const text = usePluginTranslation();
  const hostApi = usePluginHostApi();
  const { active } = usePluginSurfaceActivity();
  const surfaceContext = useSurfaceContext();
  const sessionId = surfaceContext.target.kind === 'session' ? surfaceContext.target.sessionId : null;
  const window = useTriageListWindow();
  useTriageListWindowViewDemand(active && sessionId !== null, window.refresh, window.readiness, window.readOwner);

  const tasks = React.useMemo(
    () => (sessionId === null ? EMPTY_ROWS : projectSessionTasks({
      sessionId,
      rows: window.snapshot.window?.rows,
      getRow: window.readOwner ? (key) => window.readOwner!.getRow(key) : undefined,
      taskProjection: window.snapshot.taskProjection,
    })),
    [sessionId, window.readOwner, window.snapshot],
  );

  const openTask = React.useCallback((row: TriageListRowV1) => {
    void openTriageLinkedEntry(hostApi, row.entryRef).then((result) => {
      if (result.kind === 'refused' && result.reason === 'unavailable') {
        return presentTriageMountedUiActionFailure(hostApi, result.error, text);
      }
    }).catch((error: unknown) => {
      if (!isHostCancellation(error, undefined)) {
        return presentTriageMountedUiActionFailure(hostApi, error, text);
      }
    });
  }, [hostApi, text]);

  return { tasks, window, openTask, active };
}
