import { planGraph } from '../pipeline/release/release-graph.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { parse } from 'yaml';

const workflow = async (name) => parse(await readFile(new URL(`../../.github/workflows/${name}`, import.meta.url), 'utf8'));

test('native store, APK and OTA phases consume only their own prepared candidate', () => {
  const graph = planGraph({ environment: 'production', uiExpoAction: 'full' });
  const deps = id => graph.find(node => node.id === id).deps;
  assert.deepEqual(deps('mobile:submit-android'), ['mobile:build-android', 'release-notes:publish']);
  assert.deepEqual(deps('mobile:publish-apk'), ['mobile:build-apk', 'release-notes:publish']);
  assert.deepEqual(deps('mobile:publish-ota'), ['mobile:prepare-ota', 'release-notes:publish']);
});

 test('hosted hotfix admission projects one effective scope into every channel', async () => {
  const {jobs} = await workflow('release.yml');
  assert.ok(jobs.release_preflight.outputs.deploy_targets);
  assert.ok(jobs.release_preflight.outputs.publish_ui_web);
  const release = jobs.release_channels;
  assert.equal(release.uses, './.github/workflows/release-channel.yml');
  // The planner receives the whole admitted scope; the channel then consumes only its plan.
  assert.equal(jobs.plan_production.with.admission_json, '${{ toJSON(needs.release_preflight.outputs) }}');
  assert.match(release.with.shared_plan_json, /needs\[format\('plan_\{0\}', matrix\.channel\)\]\.outputs\.plan_json/);
  const channel = await workflow('release-channel.yml');
  assert.equal(channel.jobs.release_graph.with.request, '${{ needs.plan.outputs.value }}');
});
