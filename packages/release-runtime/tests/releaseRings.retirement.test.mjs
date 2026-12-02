import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import * as sourceRings from '../src/releaseRings.ts';
const require = createRequire(import.meta.url);
const rings = require('../releaseRings.cjs');
test('retired public rings retain identity and expose one migration notice', () => {
  assert.equal(rings.normalizePublicReleaseRingId('preview'), 'preview');
  assert.equal(rings.getReleaseRingCatalogEntry('preview').retired, true);
  assert.deepEqual(rings.getReleaseRingRetirement('preview')?.replacementRingIds, ['stable', 'publicdev']);
  for (const id of rings.RELEASE_RING_IDS.filter(id => id !== 'preview')) assert.equal(rings.getReleaseRingRetirement(id), null);
});

test('config-time CJS and runtime source expose the same retirement decision', () => {
  for (const id of rings.RELEASE_RING_IDS) {
    assert.deepEqual(rings.getReleaseRingRetirement(id), sourceRings.getReleaseRingRetirement(id));
  }
});
