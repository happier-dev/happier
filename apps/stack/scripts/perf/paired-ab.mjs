import { mulberry32 } from '../../../../packages/tests/src/testkit/seed.ts';
import { percentile } from './analysis.mjs';

export const DEFAULT_PAIRED_SEED = 0x5eed;
const BOOTSTRAP_RESAMPLES = 2000;

export function alternatingPairOrder(index, a, b) {
  return index % 2 === 0 ? [a, b] : [b, a];
}

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor((sorted.length - 1) / 2)] / 2 + sorted[Math.floor(sorted.length / 2)] / 2;
}

export function pairedStatistics(deltas, seed = DEFAULT_PAIRED_SEED) {
  if (!deltas.length) return { medianDelta: null, ci95: null };
  if (deltas.length === 1) return { medianDelta: deltas[0], ci95: null };
  const random = mulberry32(seed);
  const distribution = Array.from({ length: BOOTSTRAP_RESAMPLES }, () =>
    median(deltas.map(() => deltas[Math.floor(random() * deltas.length)])));
  return { medianDelta: median(deltas), ci95: [percentile(distribution, .025), percentile(distribution, .975)] };
}

function hostBalance(a, b) {
  if (![a, b].every(value => Number.isFinite(value) && value >= 0)) return 'unavailable';
  return Math.min(a, b) < Math.max(a, b) * .8 ? 'unbalanced' : 'balanced';
}

export function summarizePairedRuns(pairs, seed = DEFAULT_PAIRED_SEED) {
  const rows = pairs.map(pair => {
    const delta = pair.b.value - pair.a.value;
    if (![pair.a.value, pair.b.value, delta].every(Number.isFinite)) {
      throw new Error('Paired timings require two finite measurements and a finite delta');
    }
    return { ...pair, delta, hostBalance: hostBalance(pair.a.competingCpuCores, pair.b.competingCpuCores) };
  });
  const balanced = rows.filter(pair => pair.hostBalance === 'balanced');
  const cpuGuarded = rows.some(pair => pair.hostBalance !== 'unavailable');
  const included = cpuGuarded ? balanced : rows;
  return {
    ...pairedStatistics(included.map(pair => pair.delta), seed),
    medians: included.length ? { a: median(included.map(pair => pair.a.value)), b: median(included.map(pair => pair.b.value)) } : null,
    cpuGuarded,
    balancedPairs: balanced.length,
    pairs: rows,
  };
}

export async function runPairedAB({ pairs, seed = DEFAULT_PAIRED_SEED, measure, signal }) {
  if (!Number.isSafeInteger(pairs) || pairs < 2) throw new Error('At least two pairs are required');
  if (!Number.isInteger(seed) || seed < 0 || seed > 0xffffffff) throw new Error('Seed must be an unsigned 32-bit integer');
  async function collect(control) {
    const results = [];
    for (let index = 0; index < pairs; index++) {
      const row = { index };
      for (const side of alternatingPairOrder(index, 'a', 'b')) {
        signal?.throwIfAborted();
        row[side] = await measure({ side, control, index });
      }
      results.push(row);
    }
    return summarizePairedRuns(results, seed);
  }
  const control = await collect(true);
  const comparison = await collect(false);
  const controlDeltas = control.pairs
    .filter(pair => !control.cpuGuarded || pair.hostBalance === 'balanced')
    .map(pair => Math.abs(pair.delta));
  const noiseFloor = controlDeltas.length >= 2 ? percentile(controlDeltas, .95) : null;
  const ci = comparison.ci95;
  const clearsNoise = control.cpuGuarded && comparison.cpuGuarded && noiseFloor !== null && ci !== null
    ? ci[0] > noiseFloor || ci[1] < -noiseFloor
    : null;
  return { seed, control, comparison, noiseFloor, clearsNoise };
}
