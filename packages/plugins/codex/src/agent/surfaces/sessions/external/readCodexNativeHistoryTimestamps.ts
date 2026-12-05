import { join } from 'node:path';

import { openSqliteDatabaseSync, type SqliteDatabaseSync } from '@happier-dev/plugin-sdk/fs';

import { resolveExistingCodexIndexedRolloutPath } from '../../../auth/services/state/sharing/reconcileResumeRolloutPath.js';
import { readCodexPaginatedHistoryBase } from '../../../rollout/discovery/historyBase.js';
import { isMatchingCodexRolloutIdentity, readCodexPhysicalRolloutId, readCodexSessionMetaFromRollout } from '../../../rollout/discovery/indexData.js';
import { collectCodexSessionRolloutFiles, resolveCodexHistoryBaseRollout } from '../../../rollout/discovery/sessionsForHome.js';
import { throwIfCodexExternalSessionInvocationStopped, type CodexExternalSessionInvocationBounds } from './invocationBounds.js';

type NativeItemIdentity = Readonly<{ turnId: string; itemId: string }>;

function readIndexedDates(params: Readonly<{
  database: SqliteDatabaseSync;
  rolloutId: string;
  startOrdinal?: number;
  endOrdinal?: number;
  items: readonly NativeItemIdentity[];
  dates: Map<string, number>;
}>): void {
  // Join only this page's identities to the native primary key.
  const range: number[] = [];
  if (params.startOrdinal !== undefined) range.push(params.startOrdinal);
  if (params.endOrdinal !== undefined) range.push(params.endOrdinal);
  const rows = params.database.prepare(`
    SELECT history.turn_id, history.item_id, history.created_at_ms
    FROM json_each(?) AS requested
    JOIN thread_items AS history ON history.thread_id = ?
      AND history.turn_id = json_extract(requested.value, '$.turnId')
      AND history.item_id = json_extract(requested.value, '$.itemId')
      ${params.startOrdinal === undefined ? '' : 'AND history.rollout_ordinal >= ?'}
      ${params.endOrdinal === undefined ? '' : 'AND history.rollout_ordinal < ?'}
  `).all(JSON.stringify(params.items), params.rolloutId, ...range);
  for (const row of rows) {
    const value = row as { turn_id: string; item_id: string; created_at_ms: unknown };
    if (typeof value.created_at_ms === 'number' && Number.isSafeInteger(value.created_at_ms) && value.created_at_ms > 0) {
      params.dates.set(JSON.stringify([value.turn_id, value.item_id]), value.created_at_ms);
    }
  }
}

/** Enrich undated API items using their physical rollout and its visible ordinal range. */
export async function readCodexNativeHistoryTimestamps(params: Readonly<{
  codexHome: string;
  sqliteHome: string;
  threadId: string;
  items: readonly NativeItemIdentity[];
}> & CodexExternalSessionInvocationBounds): Promise<Map<string, number>> {
  const dates = new Map<string, number>();
  throwIfCodexExternalSessionInvocationStopped(params);
  if (params.items.length === 0) return dates;

  try {
    const database = openSqliteDatabaseSync(join(params.sqliteHome, 'thread_history_1.sqlite'), { readOnly: true });
    try {
      let filePath = await resolveExistingCodexIndexedRolloutPath({
        store: { sqliteHome: params.sqliteHome, environment: { CODEX_HOME: params.codexHome } },
        vendorResumeId: params.threadId,
        signal: params.signal,
      });
      throwIfCodexExternalSessionInvocationStopped(params);
      if (!filePath) {
        const candidates = await collectCodexSessionRolloutFiles({ ...params, remoteSessionId: params.threadId });
        if (candidates.length === 1) filePath = candidates[0]!.filePath;
      }
      let metadata = filePath ? await readCodexSessionMetaFromRollout(filePath, params) : null;
      throwIfCodexExternalSessionInvocationStopped(params);
      if (!filePath || !isMatchingCodexRolloutIdentity(metadata?.id, params.threadId)) {
        // A readable native index can exist without a discoverable rollout.
        readIndexedDates({ database, rolloutId: params.threadId, items: params.items, dates });
        return dates;
      }

      const visited = new Set<string>();
      let items = params.items;
      let endOrdinal: number | undefined;
      while (filePath && metadata && items.length > 0) {
        throwIfCodexExternalSessionInvocationStopped(params);
        const rolloutId = readCodexPhysicalRolloutId(filePath);
        if (!rolloutId || visited.has(filePath) || (endOrdinal !== undefined && metadata.history_mode !== 'paginated')) break;
        visited.add(filePath);

        const base = readCodexPaginatedHistoryBase(metadata);
        readIndexedDates({ database, rolloutId, items, dates, endOrdinal,
          startOrdinal: base ? base.endOrdinalExclusive + 1 : undefined });
        if (!base || dates.size === params.items.length) break;

        items = items.filter(({ turnId, itemId }) => !dates.has(JSON.stringify([turnId, itemId])));
        const ancestor = await resolveCodexHistoryBaseRollout({ ...params, rolloutId: base.rolloutId });
        filePath = ancestor?.filePath ?? null;
        metadata = filePath ? await readCodexSessionMetaFromRollout(filePath, params) : null;
        endOrdinal = base.endOrdinalExclusive;
      }
    } finally {
      database.close();
    }
  } catch {
    // The native index is optional. Its absence must not hide readable history.
    throwIfCodexExternalSessionInvocationStopped(params);
  }
  return dates;
}
