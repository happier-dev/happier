import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import YAML from 'yaml';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '..', '..');

async function loadWorkflow(name) {
  return readFile(join(repoRoot, '.github', 'workflows', name), 'utf8');
}


test('web build receives the admitted channel policy and the stable production app settings', async () => {
   const graph = YAML.parse(await loadWorkflow('release-build-ui-web.yml'));
   assert.equal(graph.on.workflow_dispatch, undefined);
   const build = graph.jobs.build_candidate;
   const exportStep = build.steps.find(step => step.name === 'Build unsigned UI-web archive');
   for (const [key, output] of [['APP_ENV', 'webEnv.APP_ENV'], ['EXPO_UPDATES_CHANNEL', 'webEnv.EXPO_UPDATES_CHANNEL'],
     ['EXPO_APP_SCHEME', 'appScheme'], ['HAPPIER_EMBEDDED_POLICY_ENV', 'embeddedPolicy']]) {
     assert.equal(exportStep.env[key], `\${{ fromJSON(inputs.request).${output} }}`);
   }
   assert.deepEqual(build.permissions, {});
   assert.doesNotMatch(JSON.stringify(build), /secrets\./);
 });

test('the trusted product writer uploads source maps from the exact web archive before publishing', async () => {
   const graph = YAML.parse(await loadWorkflow('release.yml'));
   const job = graph.jobs.product_node_publish_or_promote;
   assert.equal(job.environment, 'release-shared');
   const stage = job.steps.findIndex(step => step.run?.includes('release-node.mjs --stage'));
   const sourcemaps = job.steps.findIndex(step => step.name === 'Upload exact UI-web source maps to Sentry');
   const write = job.steps.findIndex(step => step.name === 'Publish or promote the admitted product');
   assert.ok(stage >= 0 && stage < sourcemaps && sourcemaps < write);
   assert.match(job.steps[sourcemaps].if, /ui-web:publish/);
   assert.match(job.steps[sourcemaps].run, /sentry-upload-sourcemaps\.mjs/);
   assert.equal(job.steps[sourcemaps].env.VERSION, '${{ fromJSON(needs.admit_cli_graph_node.outputs.request).version }}');
   assert.equal(job.steps[write].env.GH_TOKEN, '${{ steps.app_token.outputs.token }}');
 });
