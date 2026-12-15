import { planGraph } from '../pipeline/release/release-graph.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';

test('mobile OTA and desktop builds start from the graph without unrelated products', () => {
  const nodes = planGraph({ environment: 'production', uiExpoAction: 'ota', desktopMode: 'build_and_publish' });
  const prepare = nodes.filter(({ id }) => id === 'mobile:prepare-ota' || id.startsWith('desktop:build-'));
  assert.equal(prepare.length, 5);
  for (const node of prepare) {
    assert.equal(node.trusted, false);
    assert.deepEqual(node.deps, []);
  }
  assert.deepEqual(nodes.find(({ id }) => id === 'mobile:publish-ota').deps, ['mobile:prepare-ota', 'issues:snapshot', 'release-notes:publish']);
});


test('web-only UI release selects no mobile or desktop graph phases', () => {
  assert.deepEqual(planGraph({ environment: 'production', uiExpoAction: 'none', desktopMode: 'none' }), []);
});
