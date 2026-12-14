import assert from 'node:assert/strict';
import test from 'node:test';
import { defersSharedBundledPluginRender, isRollingDeferredPluginOutput } from './commitTreeEntryLoads.mjs';

test('emergency fallback applies only to shared source without plugin or product edits', () => {
  const shared = 'packages/agents/src/manifest.ts';
  const plugin = 'packages/plugins/codex/src/manifest.ts';
  const manifest = 'apps/cli/assets/bundled-plugin-manifests/codex.json';
  assert.equal(defersSharedBundledPluginRender([shared]), true);
  assert.equal(defersSharedBundledPluginRender([shared, plugin]), false);
  assert.equal(defersSharedBundledPluginRender([shared, manifest]), false);
  assert.equal(defersSharedBundledPluginRender(['apps/cli/src/index.ts']), false);
  assert.equal(isRollingDeferredPluginOutput(manifest), true);
  assert.equal(isRollingDeferredPluginOutput(plugin), false);
});
