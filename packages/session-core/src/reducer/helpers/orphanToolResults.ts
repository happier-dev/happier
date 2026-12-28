import type { MessageMeta } from "../../messages/messageMetaTypes.js";
import type { ToolResultUpdate } from "./toolResultUpdateTypes.js";

const ORPHAN_TOOL_RESULT_TTL_MS = 10 * 60_000;
const MAX_ORPHAN_TOOL_RESULTS_PER_TOOL = 100;
const MAX_TOTAL_ORPHAN_TOOL_RESULTS = 1_000;

export type BufferedToolResult = {
  key: string;
  sidechainId?: string;
  createdAt: number;
  meta?: MessageMeta;
  toolResult: ToolResultUpdate;
};

export type OrphanToolResultBucket = {
  updatedAt: number;
  results: BufferedToolResult[];
};

type OrphanToolResultState = {
  orphanToolResults: Map<string, OrphanToolResultBucket>;
};

type OrphanToolResultIndexMeta = {
  totalResults: number;
  lastUpdatedAt: number;
  orderedByUpdatedAt: boolean;
  trackedMapSize: number;
};

const orphanToolResultMetaByMap = new WeakMap<Map<string, OrphanToolResultBucket>, OrphanToolResultIndexMeta>();
const bucketKeyIndexByBucket = new WeakMap<OrphanToolResultBucket, Map<string, number>>();

function syncOrphanToolResultMeta(
  orphanToolResults: Map<string, OrphanToolResultBucket>,
): OrphanToolResultIndexMeta {
  const existing = orphanToolResultMetaByMap.get(orphanToolResults);
  if (existing && existing.trackedMapSize === orphanToolResults.size) {
    return existing;
  }
  let totalResults = 0;
  let lastUpdatedAt = -Infinity;
  let orderedByUpdatedAt = true;
  for (const bucket of orphanToolResults.values()) {
    totalResults += bucket.results.length;
    if (bucket.updatedAt < lastUpdatedAt) {
      orderedByUpdatedAt = false;
    } else {
      lastUpdatedAt = bucket.updatedAt;
    }
  }
  const synced: OrphanToolResultIndexMeta = {
    totalResults,
    lastUpdatedAt,
    orderedByUpdatedAt,
    trackedMapSize: orphanToolResults.size,
  };
  orphanToolResultMetaByMap.set(orphanToolResults, synced);
  return synced;
}

function getBucketKeyIndex(bucket: OrphanToolResultBucket): Map<string, number> {
  const existing = bucketKeyIndexByBucket.get(bucket);
  if (existing && existing.size === bucket.results.length) {
    return existing;
  }
  const rebuilt = new Map<string, number>();
  for (let i = 0; i < bucket.results.length; i += 1) {
    rebuilt.set(bucket.results[i]!.key, i);
  }
  bucketKeyIndexByBucket.set(bucket, rebuilt);
  return rebuilt;
}

function pruneOrphanToolResults(state: OrphanToolResultState, now: number): void {
  const orphanToolResults = state.orphanToolResults;
  if (orphanToolResults.size === 0) {
    const meta = orphanToolResultMetaByMap.get(orphanToolResults);
    if (meta) {
      meta.totalResults = 0;
      meta.lastUpdatedAt = -Infinity;
      meta.orderedByUpdatedAt = true;
      meta.trackedMapSize = 0;
    }
    return;
  }

  const meta = syncOrphanToolResultMeta(orphanToolResults);

  if (meta.orderedByUpdatedAt) {
    for (const [toolUseId, bucket] of orphanToolResults) {
      if (now - bucket.updatedAt > ORPHAN_TOOL_RESULT_TTL_MS) {
        orphanToolResults.delete(toolUseId);
        meta.totalResults -= bucket.results.length;
      } else {
        break;
      }
    }

    if (meta.totalResults > MAX_TOTAL_ORPHAN_TOOL_RESULTS) {
      for (const [toolUseId, bucket] of orphanToolResults) {
        if (meta.totalResults <= MAX_TOTAL_ORPHAN_TOOL_RESULTS) break;
        orphanToolResults.delete(toolUseId);
        meta.totalResults -= bucket.results.length;
      }
    }

    meta.trackedMapSize = orphanToolResults.size;
    if (orphanToolResults.size === 0) {
      meta.totalResults = 0;
      meta.lastUpdatedAt = -Infinity;
    }
    return;
  }

  for (const [toolUseId, bucket] of orphanToolResults) {
    if (now - bucket.updatedAt > ORPHAN_TOOL_RESULT_TTL_MS) {
      orphanToolResults.delete(toolUseId);
      meta.totalResults -= bucket.results.length;
    }
  }

  if (meta.totalResults <= MAX_TOTAL_ORPHAN_TOOL_RESULTS) {
    meta.trackedMapSize = orphanToolResults.size;
    return;
  }

  const buckets = [...orphanToolResults.entries()].sort(
    (a, b) => a[1].updatedAt - b[1].updatedAt
  );
  for (const [toolUseId, bucket] of buckets) {
    orphanToolResults.delete(toolUseId);
    meta.totalResults -= bucket.results.length;
    if (meta.totalResults <= MAX_TOTAL_ORPHAN_TOOL_RESULTS) break;
  }
  meta.trackedMapSize = orphanToolResults.size;
}

export function bufferOrphanToolResult(params: Readonly<{
  state: OrphanToolResultState;
  toolUseId: string;
  result: BufferedToolResult;
  now?: number;
}>): void {
  const { state, toolUseId, result } = params;
  const now = typeof params.now === 'number' ? params.now : Date.now();
  const orphanToolResults = state.orphanToolResults;
  const meta = syncOrphanToolResultMeta(orphanToolResults);

  let bucket = orphanToolResults.get(toolUseId);
  if (bucket) {
    orphanToolResults.delete(toolUseId);
    if (now - bucket.updatedAt > ORPHAN_TOOL_RESULT_TTL_MS) {
      meta.totalResults -= bucket.results.length;
      bucket = { updatedAt: now, results: [] };
    }
  } else {
    bucket = { updatedAt: now, results: [] };
  }
  bucket.updatedAt = now;

  const keyIndex = getBucketKeyIndex(bucket);
  const existingIndex = keyIndex.get(result.key);
  if (existingIndex === undefined) {
    keyIndex.set(result.key, bucket.results.length);
    bucket.results.push(result);
    meta.totalResults += 1;
  } else {
    const previous = bucket.results[existingIndex]!.toolResult;
    const next = result.toolResult;
    if (previous.toolOutputAvailability?.status !== 'expired' &&
      (next.toolOutputAvailability?.status === 'expired' ||
        (next.rowUpdatedAt !== undefined && next.rowUpdatedAt > (previous.rowUpdatedAt ?? -Infinity)))) {
      bucket.results[existingIndex] = result;
    }
  }

  if (bucket.results.length > MAX_ORPHAN_TOOL_RESULTS_PER_TOOL) {
    const overflow = bucket.results.length - MAX_ORPHAN_TOOL_RESULTS_PER_TOOL;
    bucket.results.splice(0, overflow);
    meta.totalResults -= overflow;
    keyIndex.clear();
    for (let i = 0; i < bucket.results.length; i += 1) {
      keyIndex.set(bucket.results[i]!.key, i);
    }
  }

  orphanToolResults.set(toolUseId, bucket);
  if (now < meta.lastUpdatedAt) {
    meta.orderedByUpdatedAt = false;
  } else {
    meta.lastUpdatedAt = now;
  }
  meta.trackedMapSize = orphanToolResults.size;
  pruneOrphanToolResults(state, now);
}

export function drainOrphanToolResults(params: Readonly<{
  state: OrphanToolResultState;
  toolUseId: string;
  sidechainId?: string;
}>): BufferedToolResult[] | null {
  const { state, toolUseId, sidechainId } = params;
  const bucket = state.orphanToolResults.get(toolUseId);
  if (!bucket) return null;

  const results = bucket.results.filter(result => result.sidechainId === sidechainId);
  if (results.length === 0) return null;

  const meta = syncOrphanToolResultMeta(state.orphanToolResults);
  if (results.length === bucket.results.length) {
    state.orphanToolResults.delete(toolUseId);
  } else {
    bucket.results = bucket.results.filter(result => result.sidechainId !== sidechainId);
    bucketKeyIndexByBucket.delete(bucket);
  }
  meta.totalResults -= results.length;
  meta.trackedMapSize = state.orphanToolResults.size;
  return results.sort((a, b) => {
    if (a.createdAt !== b.createdAt) return a.createdAt - b.createdAt;
    return a.key.localeCompare(b.key);
  });
}

