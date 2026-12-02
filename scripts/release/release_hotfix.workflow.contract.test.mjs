import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { parse } from 'yaml';

const workflow = async (name) => parse(await readFile(new URL(`../../.github/workflows/${name}`, import.meta.url), 'utf8'));

test('native store and APK publication start from their own candidate while web and OTA publish in parallel', async () => {
  const { jobs } = await workflow('release-channel.yml');
  for (const id of ['publish_ui_native', 'publish_ui_apk']) {
    assert.equal(jobs[id]?.uses, './.github/workflows/build-ui-mobile-local.yml');
    assert.deepEqual(jobs[id].needs, ['resolve_resume', 'deploy_plan', 'prepare_release_candidate']);
    assert.ok(jobs.release_verify.needs.includes(id));
    assert.ok(jobs.release_status.needs.includes(id));
  }
  assert.match(jobs.publish_ui_native.with.action, /build_and_submit/);
  assert.match(jobs.deploy_ui.with.expo_action, /full.*ota/);
});

 test('hosted hotfix admission projects one effective scope into every channel and OTA uses admitted CI', async () => {
  const {jobs} = await workflow('release.yml');
  assert.ok(jobs.release_preflight.outputs.deploy_targets);
  assert.ok(jobs.release_preflight.outputs.publish_ui_web);
  for (const job of Object.values(jobs).filter((job) => job.uses === './.github/workflows/release-channel.yml')) {
    assert.match(job.with.deploy_targets, /needs.release_preflight.outputs.deploy_targets/);
    assert.match(job.with.ui_expo_action, /needs.release_preflight.outputs.ui_expo_action/);
    assert.match(job.with.publish_ui_web, /needs.release_preflight.outputs.publish_ui_web/);
  }
  const channel = await workflow('release-channel.yml');
  for (const job of Object.values(channel.jobs)) {
    if (job.with?.source_ci_result !== undefined) assert.equal(job.uses, './.github/workflows/promote-ui.yml');
  }
  assert.match(channel.jobs.deploy_ui.with.source_ci_result, /inputs.shared_ci_result/);
  const ui = await workflow('promote-ui.yml');
  assert.equal(ui.env.HAPPIER_RELEASE_SOURCE_CI_RESULT, '${{ inputs.source_ci_result }}');
 });


test('CLI and plugin artifact publishers consume admitted hotfix contracts while release source jobs are skipped', async () => {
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
  for (const id of ['publish_cli_binaries', 'publish_npm']) {
    const job = channel.jobs[id];
    const result = evaluate(job.with.source_contracts_result, {environment: 'production', shared_source_contracts_production: forwarded});
    assert.equal(result, 'success', id);
    const artifact = await workflow(job.uses.split('/').at(-1));
    for (const step of Object.values(artifact.jobs).flatMap(job => job.steps ?? []).filter(step => step.run?.includes('test:release:contracts'))) {
      assert.equal(evaluate(step.if, {source_contracts_result: result}), false, id);
    }
  }
});
