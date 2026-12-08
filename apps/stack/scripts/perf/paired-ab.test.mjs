import assert from 'node:assert/strict';
import test from 'node:test';
import { runPairedAB, summarizePairedRuns } from './paired-ab.mjs';

test('alternates independent pairs and calibrates the same baseline against itself', async () => {
  const calls = [];
  const report = await runPairedAB({
    pairs: 4, seed: 33,
    measure: async ({ side, control, index }) => {
      calls.push(side);
      return { value: 10 + index * 100 + (side === 'b' && !control ? 3 : 0), competingCpuCores: 0 };
    },
  });
  assert.deepEqual(calls, ['a', 'b', 'b', 'a', 'a', 'b', 'b', 'a', 'a', 'b', 'b', 'a', 'a', 'b', 'b', 'a']);
  assert.deepEqual(report.comparison.ci95, [3, 3]);
  assert.equal(report.comparison.medianDelta, 3);
  assert.equal(report.noiseFloor, 0);
});

test('flags unbalanced pairs in either direction and retains their raw evidence', () => {
  const pair = (a, b, delta) => ({ a: { value: 10, competingCpuCores: a }, b: { value: 10 + delta, competingCpuCores: b } });
  const result = summarizePairedRuns([pair(1, 0.79, 10), pair(0.79, 1, 100), pair(0.8, 1, 2), pair(0, 0, 4), pair(null, 0, 9)], 33);
  assert.equal(result.medianDelta, 3);
  assert.deepEqual(result.ci95, [2, 4]);
  assert.deepEqual(result.pairs.map(row => row.hostBalance), ['unbalanced', 'unbalanced', 'balanced', 'balanced', 'unavailable']);
});

test('a single balanced pair cannot produce a confidence interval', () => {
  const result = summarizePairedRuns([{ a: { value: 1, competingCpuCores: 0 }, b: { value: 1, competingCpuCores: 0 } }], 33);
  assert.equal(result.ci95, null);
});

test('competing CPU subtracts workload CPU and rejects a replaced workload', async () => {
  const { competingCpuCores } = await import('./host-cpu.mjs');
  const before = { atMs: 100, busyMs: 2000, workload: [{ ticks: 30, started: 'runner' }, { ticks: 50, started: 'server' }] };
  const after = { atMs: 1100, busyMs: 3700, workload: [{ ticks: 90, started: 'runner' }, { ticks: 80, started: 'server' }] };
  assert.equal(competingCpuCores(before, after, 100), 0.8);
  assert.equal(competingCpuCores(before, { ...after, workload: [{ ticks: 90, started: 'replacement' }] }, 100), null);
});

test('reports unguarded estimates when the host cannot sample competing CPU', async () => {
  const report = await runPairedAB({
    pairs: 3,
    measure: async ({ side, control }) => ({ value: control || side === 'a' ? 10 : 13, competingCpuCores: null }),
  });
  assert.equal(report.comparison.cpuGuarded, false);
  assert.deepEqual(report.comparison.ci95, [3, 3]);
  assert.equal(report.noiseFloor, 0);
  assert.equal(report.clearsNoise, null);
});
