import { resolveExistingCodexIndexedRolloutPath } from '../connectedServices/reconcileCodexResumeRolloutPath';
import { readCodexRolloutHistoryLineage } from '../localControl/readCodexRolloutHistoryLineage';
import { readCodexSessionMetaFromRollout } from '../localControl/rolloutDiscovery';
import { isMatchingCodexRolloutIdentity, readCodexPhysicalRolloutId } from '../utils/codexSessionFiles';
import { collectCodexSessionRolloutFiles, resolveCodexHistoryBaseRollout } from './collectCodexSessionRolloutFiles';
import { readCodexNativeHistoryTimestamps } from './readCodexNativeHistoryTimestamps';

type NativeItemIdentity = Readonly<{ turnId: string; itemId: string }>;

/** Native paging owns the items and their order. The SQLite index keys dates by physical rollout. */
export async function readCodexRolloutItemDates(
  home: string,
  threadId: string,
  sqliteHome: string,
  items: readonly NativeItemIdentity[],
): Promise<Map<string, number>> {
  let filePath = await resolveExistingCodexIndexedRolloutPath({ sqliteHome, vendorResumeId: threadId, codexHome: home });
  if (!filePath) {
    const candidates = await collectCodexSessionRolloutFiles({ codexHome: home, remoteSessionId: threadId, includeCompressed: true });
    if (candidates.length === 1) filePath = candidates[0]!.filePath;
  }
  const headMeta = filePath ? await readCodexSessionMetaFromRollout(filePath) : null;
  if (!filePath || !isMatchingCodexRolloutIdentity(headMeta?.id, threadId)) {
    // Older and independently stored native indexes may have no discoverable rollout.
    return readCodexNativeHistoryTimestamps({ sqliteHome, threadId, items });
  }

  const dates = new Map<string, number>();
  const visited = new Set<string>();
  let meta = headMeta;
  let endOrdinal: number | undefined;
  let remaining = items;
  while (filePath && remaining.length > 0) {
    const rolloutId = readCodexPhysicalRolloutId(filePath);
    if (!rolloutId || visited.has(filePath) || !meta) break;
    visited.add(filePath);

    const lineage = readCodexRolloutHistoryLineage(meta);
    if (lineage.kind === 'invalid-base' || (endOrdinal !== undefined && meta.history_mode !== 'paginated')) break;
    const startOrdinal = lineage.kind === 'inherited' ? lineage.endOrdinal + 1 : undefined;
    const found = readCodexNativeHistoryTimestamps({ sqliteHome, threadId: rolloutId, items: remaining, startOrdinal, endOrdinal });
    for (const [key, date] of found) dates.set(key, date);
    if (lineage.kind !== 'inherited' || dates.size === items.length) break;

    // Ordinals continue across rollouts. Each edge names the exclusive bound in its base.
    remaining = remaining.filter(({ turnId, itemId }) => !found.has(JSON.stringify([turnId, itemId])));
    const base = await resolveCodexHistoryBaseRollout({ codexHome: home, rolloutId: lineage.baseRolloutId, includeCompressed: true });
    filePath = base?.filePath ?? null;
    meta = filePath ? await readCodexSessionMetaFromRollout(filePath) : null;
    endOrdinal = lineage.endOrdinal;
  }
  return dates;
}
