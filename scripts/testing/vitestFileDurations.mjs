import fs from 'node:fs';
import path from 'node:path';

import { partitionByWeight } from './weightedPartition.mjs';

/** Path key shared by recorders and partitioners: relative to the test root, with POSIX separators. */
export function vitestDurationKey(file, root = process.cwd()) {
  return path.relative(root, path.resolve(root, file)).split(path.sep).join('/');
}

/** @returns {Map<string, number>} empty when no timings have been recorded yet */
export function loadVitestFileDurations(file) {
  if (!fs.existsSync(file)) return new Map();
  const { seconds } = JSON.parse(fs.readFileSync(file, 'utf8'));
  return new Map(Object.entries(seconds ?? {}).filter(([, value]) => Number.isFinite(value) && value > 0));
}

/**
 * Balances shards by measured file seconds. A file with no measurement weighs
 * the median measured file. Without timings, files have equal weight.
 */
export function partitionVitestFilesIntoShards(files, shardCount, weights = new Map(), root = process.cwd()) {
  const count = Number.isFinite(shardCount) && shardCount > 0 ? Math.floor(shardCount) : 1;
  const measured = [...weights.values()].sort((a, b) => a - b);
  const fallback = measured.length ? measured[Math.floor(measured.length / 2)] : 1;
  return partitionByWeight({
    items: Array.from(files ?? []).filter(Boolean),
    partitionCount: count,
    weightOf: (file) => weights.get(vitestDurationKey(file, root)) ?? fallback,
  });
}
