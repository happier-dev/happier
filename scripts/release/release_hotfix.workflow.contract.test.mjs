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

 test('hosted hotfix admission projects one effective scope into every channel and OTA uses admitted CI', async () => {
  const {jobs} = await workflow('release.yml');
  assert.ok(jobs.release_preflight.outputs.deploy_targets);
  assert.ok(jobs.release_preflight.outputs.publish_ui_web);
  const release = jobs.release_channels;
  assert.equal(release.uses, './.github/workflows/release-channel.yml');
  // The planner receives the whole admitted scope; the channel then consumes only its plan.
  assert.equal(jobs.plan_production.with.admission_json, '${{ toJSON(needs.release_preflight.outputs) }}');
  assert.match(release.with.shared_plan_json, /needs\[format\('plan_\{0\}', matrix\.channel\)\]\.outputs\.plan_json/);
  const channel = await workflow('release-channel.yml');
  for (const job of Object.values(channel.jobs)) {
    if (job.with?.source_ci_result !== undefined) assert.equal(job.uses, './.github/workflows/promote-ui.yml');
  }
  assert.match(channel.jobs.deploy_ui.with.source_ci_result, /inputs.shared_ci_result/);
  const ui = await workflow('promote-ui.yml');
  assert.equal(ui.env.HAPPIER_RELEASE_SOURCE_CI_RESULT, '${{ inputs.source_ci_result }}');
 });


test('graph artifact publishers consume admitted hotfix contracts while release source jobs are skipped', async () => {
  const evaluate = (expression, inputs, needs = {}) => Function('inputs', 'needs', 'format',
    `return (${expression.replace(/^\$\{\{\s*|\s*\}\}$/gu, '')});`)(inputs, needs,
      (template, ...values) => template.replace(/\{(\d+)\}/gu, (_, index) => values[Number(index)]));
  const source = await workflow('release-source-validation.yml');
  const proof = evaluate(source.jobs.results.outputs.source_contracts_production, {validation_profile: 'hotfix'}, {
    ci: {outputs: {source_contracts_production: 'success'}}, source_contracts: {result: 'skipped', outputs: {}},
    mysql: {result: 'skipped'}, platform: {result: 'skipped'}, trust_roots: {result: 'skipped'},
  });
  assert.equal(proof, 'success');
  const root = await workflow('release.yml');
  const channel = await workflow('release-channel.yml');
  const release = Object.values(root.jobs).find(job => job.uses === './.github/workflows/release-channel.yml');
  const forwarded = evaluate(release.with.shared_source_contracts_production, {}, {source_validation: {outputs: {source_contracts_production: proof}}});
  for (const id of ['release_graph']) {
    const job = channel.jobs[id];
    const result = evaluate(job.with.source_contracts_result, {environment: 'production', shared_source_contracts_production: forwarded});
    assert.equal(result, 'success', id);
    const artifact = await workflow(job.uses.split('/').at(-1));
    for (const step of Object.values(artifact.jobs).flatMap(job => job.steps ?? []).filter(step => step.run?.includes('test:release:contracts'))) {
      assert.equal(evaluate(step.if, {source_contracts_result: result}), false, id);
    }
  }
});
