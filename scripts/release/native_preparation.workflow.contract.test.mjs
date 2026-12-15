import { planGraph } from '../pipeline/release/release-graph.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import YAML from 'yaml';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const workflow = (name) => YAML.parse(readFileSync(resolve(root, `.github/workflows/${name}.yml`), 'utf8'));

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


test('two-phase desktop preparation uses the existing same-run candidate without signing or compiling twice', () => {
  const desktop = workflow('build-tauri');
  for (const input of ['preparation_only', 'use_prepared']) assert.equal(desktop.on.workflow_call.inputs[input]?.default, false);
  assert.match(desktop.jobs.build.if, /!inputs.use_prepared/);
  for (const job of ['finalize', 'reuse_finalized', 'prepare_assets', 'desktop_setup', 'publish_dev', 'publish_stable_release', 'promote_stable_feed']) assert.match(desktop.jobs[job].if, /!inputs.preparation_only/);
  assert.equal(desktop.jobs.build.permissions.contents, 'read');
  assert.equal(desktop.jobs.build.environment, undefined);
  assert.doesNotMatch(JSON.stringify(desktop.jobs.build), /secrets\./);
  const upload = desktop.jobs.build.steps.find((step) => step.name === 'Upload desktop candidate');
  const download = desktop.jobs.finalize.steps.find((step) => step.name === 'Download desktop candidate');
  assert.equal(download.with.name, upload.with.name);
  assert.equal(download.with['run-id'], undefined);
  const materialize = desktop.jobs.finalize.steps.find((step) => step.name === 'Validate and materialize desktop candidate');
  for (const field of ['source-sha', 'environment', 'ui-version', 'build-version']) assert.match(materialize.run, new RegExp(`--expected-${field}`));
});
