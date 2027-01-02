import { fileURLToPath } from 'node:url';

import { loadVitestFileDurations } from '../testing/vitestFileDurations.mjs';
import { partitionByWeight } from '../testing/weightedPartition.mjs';

// Run 9 recorded 100.09 minutes of file durations by the 116-minute heartbeat.
// Reserve four minutes for runner preparation and apply the observed execution overhead.
const maxFileSeconds = (120 - 4) * 60 * 100.09 / 116;

export function planSelectedCoreSlowParts(files) {
  const parts = [{ part: 'regressions', fast_shard: 0 }];
  const selected = [...new Set(files)];
  if (selected.length === 0) return parts;

  const weights = loadVitestFileDurations(fileURLToPath(new URL('../../packages/tests/vitest.core.slow-durations.json', import.meta.url)));
  const measured = [...weights.values()].sort((a, b) => a - b);
  if (measured.length === 0) throw new Error('Core slow shard timing data is empty');
  const fallback = measured[Math.floor(measured.length / 2)];
  const weightOf = file => weights.get(file) ?? fallback;
  const total = group => group.reduce((seconds, file) => seconds + weightOf(file), 0);
  let count = Math.min(selected.length, Math.ceil(total(selected) / maxFileSeconds));
  let groups = partitionByWeight({ items: selected, partitionCount: count, weightOf });
  // An individually over-budget file can only run on its own runner.
  while (groups.some(group => group.length > 1 && total(group) > maxFileSeconds)) {
    count += 1;
    groups = partitionByWeight({ items: selected, partitionCount: count, weightOf });
  }
  return parts.concat(groups.map((group, index) => ({
    part: 'selected-slow-' + (index + 1),
    fast_shard: 0,
    slow_files: group.join(' '),
  })));
}
