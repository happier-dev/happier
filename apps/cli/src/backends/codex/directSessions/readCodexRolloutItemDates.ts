import { resolveExistingCodexIndexedRolloutPath } from '../connectedServices/reconcileCodexResumeRolloutPath';
import { readCodexRolloutHistoryLineage } from '../localControl/readCodexRolloutHistoryLineage';
import { readCodexSessionMetaFromRollout } from '../localControl/rolloutDiscovery';
import { normalizeCodexVendorResumeId, parseCodexRolloutFilename } from '../utils/codexSessionFiles';
import { collectCodexSessionRolloutFiles } from './collectCodexSessionRolloutFiles';
import { readCodexNativeHistoryTimestamps } from './readCodexNativeHistoryTimestamps';

/** The native pager selects the messages and their order. Copied continuations can store dates under
 * their physical rollout UUID instead of the logical thread UUID. */
export async function readCodexRolloutItemDates(
  home: string,
  threadId: string,
  sqliteHome: string,
  items: readonly { turnId: string; itemId: string }[],
): Promise<Map<string, number>> {
  const dates = new Map<string, number>();
  if (!items.length) return dates;
  let head = await resolveExistingCodexIndexedRolloutPath({ sqliteHome, vendorResumeId: threadId, codexHome: home });
  if (!head) {
    const candidates = await collectCodexSessionRolloutFiles({ codexHome: home, remoteSessionId: threadId });
    if (candidates.length !== 1) return dates;
    head = candidates[0]!.filePath;
  }
  const pending = [{ filePath: head, owner: threadId, end: Infinity }];
  const visited = new Map<string, number>();
  for (const { filePath, owner, end } of pending) {
    if ((visited.get(filePath) ?? 0) >= end) continue;
    visited.set(filePath, end);
    const meta = await readCodexSessionMetaFromRollout(filePath);
    if (meta?.id !== owner) continue;
    const parsed = parseCodexRolloutFilename(filePath);
    const physicalId = parsed?.turnId ?? parsed?.threadId;
    if (physicalId && physicalId !== threadId && parsed?.threadId === owner) {
      const found = readCodexNativeHistoryTimestamps({
        sqliteHome, threadId: physicalId, items, endOrdinal: Number.isFinite(end) ? end : undefined,
      });
      for (const [key, date] of found) dates.set(key, date);
      if (dates.size === items.length) break;
    }
    const lineage = readCodexRolloutHistoryLineage(meta);
    if (lineage.kind === 'inherited') {
      // A continued fork retains forked_from_id even when its immediate base is its own earlier segment.
      const forkParent = normalizeCodexVendorResumeId(meta.forked_from_id);
      const owners = forkParent && forkParent !== owner ? [owner, forkParent] : [owner];
      for (const parent of owners) {
        const candidates = await collectCodexSessionRolloutFiles({ codexHome: home, remoteSessionId: parent });
        const base = candidates.filter(file => {
          const name = parseCodexRolloutFilename(file.filePath);
          return name?.threadId === parent && (name.turnId ?? name.threadId) === lineage.baseRolloutId;
        });
        if (base.length === 0) continue;
        if (base.length === 1) {
          pending.push({ filePath: base[0]!.filePath, owner: parent, end: Math.min(end, lineage.endOrdinal) });
        }
        break;
      }
    }
  }
  return dates;
}
