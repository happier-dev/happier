import { planGraph } from '../pipeline/release/release-graph.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';


test('native store, APK and OTA phases consume only their own prepared candidate', () => {
  const graph = planGraph({ environment: 'production', uiExpoAction: 'full' });
  const deps = id => graph.find(node => node.id === id).deps;
  assert.deepEqual(deps('mobile:submit-android'), ['mobile:build-android', 'issues:snapshot', 'release-notes:publish']);
  assert.deepEqual(deps('mobile:publish-apk'), ['mobile:build-apk', 'issues:snapshot', 'release-notes:publish']);
  assert.deepEqual(deps('mobile:publish-ota'), ['mobile:prepare-ota', 'issues:snapshot', 'release-notes:publish']);
});
