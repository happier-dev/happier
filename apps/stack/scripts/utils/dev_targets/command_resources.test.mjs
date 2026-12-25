// @happier-test-preparation source
import assert from 'node:assert/strict';
import test from 'node:test';
import { COMMAND_MEMORY_MEASUREMENTS } from './command_resources.mjs';
import { resolveHeavyweightMemoryFloorKiB } from './remote_commands.mjs';

test('peak-calibrated floors round up to the first increment covering the measured maximum', () => {
  for (const [className, measurement] of Object.entries(COMMAND_MEMORY_MEASUREMENTS)) {
    // Declaration comparison records a single cgroup peak rather than a sampled distribution.
    if (className !== 'gate-declaration-comparison') assert.ok(measurement.samples >= 10, className);
    const floor = resolveHeavyweightMemoryFloorKiB(className);
    if (className === 'gate-entry-loads') {
      // Speculative preparation has its own measurement. Cold admission shares the entry-load budget.
      assert.equal(floor, resolveHeavyweightMemoryFloorKiB('entry-loads'));
      continue;
    }
    assert.equal(floor % measurement.roundingKiB, 0, className);
    assert.ok(floor >= measurement.maxKiB && floor - measurement.roundingKiB < measurement.maxKiB, className);
  }
});

test('cold package builds cover the windows2-linux peak at half-GiB granularity', () => {
  const measurement = COMMAND_MEMORY_MEASUREMENTS['package-dist'];
  assert.ok(measurement.maxKiB >= 7_290_444);
  assert.equal(measurement.roundingKiB, 512 * 1024);
});

test('source producers retain the startup envelope', () => {
  assert.equal(resolveHeavyweightMemoryFloorKiB('source-bundle'), 12 * 1024 * 1024,
    'producer startup has no separate heavy reservation; retain the source envelope');
});
