import type { HolderReplayPosition, HolderReplayRange } from '../sessionHolderReplayPosition.js';

export type CommittedHolderReplayStream = Readonly<{
  localId: string;
  startedAtMs: number;
  text: string;
  textGeneration: number;
}>;

export type CommittedHolderReplayRow = Readonly<{ meta?: unknown; seq?: unknown; openStream?: CommittedHolderReplayStream }>;

export const HOLDER_REPLAY_METADATA_KEY = 'happierHolderReplayV1';

type CommittedHolderRange = Readonly<{ range: HolderReplayRange; seq?: number }>;

type HolderCoverageIndex = Readonly<{
  exact: ReadonlyMap<string, CommittedHolderRange>;
  entries: readonly CommittedHolderRange[];
  prefixMaxEntry: readonly CommittedHolderRange[];
  hasOverlap: boolean;
}>;

function isValidPosition(value: unknown): value is HolderReplayPosition {
  if (typeof value !== 'object' || value === null) return false;
  const candidate = value as Record<string, unknown>;
  const { sequence, byteOffset } = candidate;
  return typeof sequence === 'number'
    && Number.isSafeInteger(sequence)
    && sequence > 0
    && typeof byteOffset === 'number'
    && Number.isSafeInteger(byteOffset)
    && byteOffset >= 0;
}

function parseReplayMetadataRanges(value: unknown): readonly HolderReplayRange[] | null {
  if (typeof value !== 'object' || value === null) return null;
  const candidate = value as Record<string, unknown>;
  if (candidate.v !== 1 || !Array.isArray(candidate.ranges)) return null;
  const parsed: HolderReplayRange[] = [];
  for (let i = 0; i < candidate.ranges.length; i += 1) {
    const raw = candidate.ranges[i];
    if (typeof raw !== 'object' || raw === null) return null;
    const item = raw as Record<string, unknown>;
    if (typeof item.holderInstanceId !== 'string' || item.holderInstanceId.length === 0) return null;
    if (!isValidPosition(item.start) || !isValidPosition(item.end)) return null;
    parsed.push({
      holderInstanceId: item.holderInstanceId,
      start: { sequence: item.start.sequence, byteOffset: item.start.byteOffset },
      end: { sequence: item.end.sequence, byteOffset: item.end.byteOffset },
    });
  }
  return parsed;
}

function comparePosition(left: HolderReplayPosition, right: HolderReplayPosition): number {
  return left.sequence - right.sequence || left.byteOffset - right.byteOffset;
}

function exactRangeKey(range: HolderReplayRange): string {
  return `${range.start.sequence}:${range.start.byteOffset}:${range.end.sequence}:${range.end.byteOffset}`;
}

export function appendHolderReplayRange(ranges: HolderReplayRange[], range: HolderReplayRange): void {
  const last = ranges.at(-1);
  if (last?.holderInstanceId === range.holderInstanceId && comparePosition(last.end, range.start) === 0) {
    ranges[ranges.length - 1] = { ...last, end: range.end };
  } else {
    ranges.push(range);
  }
}

function buildHolderCoverageIndex(rawEntries: CommittedHolderRange[]): HolderCoverageIndex {
  const exact = new Map<string, CommittedHolderRange>();
  let sorted = true;
  for (let i = 0; i < rawEntries.length; i += 1) {
    const entry = rawEntries[i]!;
    const key = exactRangeKey(entry.range);
    if (!exact.has(key)) exact.set(key, entry);
    if (i > 0 && comparePosition(rawEntries[i - 1]!.range.start, entry.range.start) > 0) {
      sorted = false;
    }
  }

  const entries = sorted
    ? rawEntries
    : rawEntries.slice().sort((left, right) => comparePosition(left.range.start, right.range.start));

  const prefixMaxEntry: CommittedHolderRange[] = new Array(entries.length);
  let hasOverlap = false;
  let maxEntry = entries[0]!;
  prefixMaxEntry[0] = maxEntry;
  for (let i = 1; i < entries.length; i += 1) {
    const current = entries[i]!;
    if (comparePosition(maxEntry.range.end, current.range.start) > 0) {
      hasOverlap = true;
    }
    if (comparePosition(current.range.end, maxEntry.range.end) > 0) {
      maxEntry = current;
    }
    prefixMaxEntry[i] = maxEntry;
  }

  return { exact, entries, prefixMaxEntry, hasOverlap };
}

function findLastIndexStartingAtOrBefore(
  entries: readonly CommittedHolderRange[],
  start: HolderReplayPosition,
): number {
  let lo = 0;
  let hi = entries.length - 1;
  let result = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    if (comparePosition(entries[mid]!.range.start, start) <= 0) {
      result = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return result;
}

export function readCommittedHolderReplayStream(
  rows: readonly CommittedHolderReplayRow[],
  localId: string,
  holderInstanceId: string,
) {
  const row = rows.find(candidate => candidate.openStream?.localId === localId);
  if (!row?.openStream || !row.meta || typeof row.meta !== 'object') return undefined;
  const ranges = parseReplayMetadataRanges(Reflect.get(row.meta, HOLDER_REPLAY_METADATA_KEY));
  if (!ranges?.some(range => range.holderInstanceId === holderInstanceId)) return undefined;
  return { ...row.openStream, ranges };
}

/** Coverage comes from the existing committed transcript rows at adoption. */
export function readCommittedHolderReplayCoverage(rows: readonly CommittedHolderReplayRow[]) {
  const collected = new Map<string, CommittedHolderRange[]>();
  for (const row of rows) {
    if (typeof row.meta !== 'object' || row.meta === null || !(HOLDER_REPLAY_METADATA_KEY in row.meta)) continue;
    const ranges = parseReplayMetadataRanges((row.meta as Record<string, unknown>)[HOLDER_REPLAY_METADATA_KEY]);
    if (!ranges) continue;
    const seq = typeof row.seq === 'number' && Number.isSafeInteger(row.seq) && row.seq >= 0 ? row.seq : undefined;
    for (const range of ranges) {
      if (comparePosition(range.start, range.end) >= 0) continue;
      const list = collected.get(range.holderInstanceId);
      const committed: CommittedHolderRange = seq !== undefined ? { range, seq } : { range };
      if (list) list.push(committed);
      else collected.set(range.holderInstanceId, [committed]);
    }
  }

  const byHolder = new Map<string, HolderCoverageIndex>();
  for (const [holderInstanceId, entries] of collected) {
    byHolder.set(holderInstanceId, buildHolderCoverageIndex(entries));
  }

  return (range: HolderReplayRange): CommittedHolderRange | undefined => {
    const index = byHolder.get(range.holderInstanceId);
    if (!index) return undefined;
    if (!index.hasOverlap) {
      const exactHit = index.exact.get(exactRangeKey(range));
      if (exactHit) return exactHit;
      const pos = findLastIndexStartingAtOrBefore(index.entries, range.start);
      if (pos < 0) return undefined;
      const candidate = index.entries[pos]!;
      return comparePosition(candidate.range.end, range.end) >= 0 ? candidate : undefined;
    }
    const pos = findLastIndexStartingAtOrBefore(index.entries, range.start);
    if (pos < 0) return undefined;
    const best = index.prefixMaxEntry[pos]!;
    return comparePosition(best.range.end, range.end) >= 0 ? best : undefined;
  };
}
