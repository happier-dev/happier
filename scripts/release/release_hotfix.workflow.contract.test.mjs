import { evaluate } from './releaseConditionsTestkit.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { parse } from 'yaml';

const workflow = async (name) => parse(await readFile(new URL(`../../.github/workflows/${name}`, import.meta.url), 'utf8'));

test('native store and APK publication start from their own candidate while web and OTA publish in parallel', async () => {
  const { jobs } = await workflow('release-channel.yml');
  for (const id of ['publish_ui_native', 'publish_ui_apk']) {
    assert.equal(jobs[id]?.uses, './.github/workflows/build-ui-mobile-local.yml');
    assert.deepEqual(jobs[id].needs, ['plan', 'trusted_decisions']);
    assert.ok(jobs.release_verify.needs.includes(id));
    assert.ok(jobs.release_status.needs.includes(id));
  }
  assert.match(jobs.publish_ui_native.with.action, /build_and_submit/);
  assert.match(jobs.deploy_ui.with.expo_action, /full.*ota/);
});

 test('hosted hotfix admission projects one effective scope into every channel and OTA uses admitted CI', async () => {
  const {jobs} = await workflow('release.yml');
  const root = await workflow('release.yml');
  assert.ok(Object.keys(root.on.workflow_dispatch.inputs).length <= 25, 'GitHub dispatch input limit');
  assert.ok(jobs.release_preflight.outputs.deploy_targets);
  assert.ok(jobs.release_preflight.outputs.publish_ui_web);
  for (const job of Object.values(jobs).filter((job) => job.uses === './.github/workflows/release-channel.yml')) {
    assert.match(job.with.ui_expo_action, /needs.release_preflight.outputs.ui_expo_action/);
    assert.match(job.with.deploy_targets, /needs.release_preflight.outputs.deploy_targets/);
  }
  // The planner receives the whole admitted scope; the channel then consumes only its plan.
  for (const job of Object.values(jobs).filter((job) => job.uses === './.github/workflows/release-channel-plan.yml' && job.with.environment === 'production')) {
    assert.equal(job.with.admission_json, '${{ toJSON(needs.release_preflight.outputs) }}');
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
  const candidateRequest = channel.jobs.publish_cli_binaries.steps.find(step => step.id === 'run').env.CLI_RELEASE_REQUEST;
  const contracts = candidateRequest.match(/"sourceContractsResult": \$\{\{ (.+?) \}\}/)[1];
  assert.equal(evaluate(contracts.replace(/^toJSON\((.*)\)$/u, '$1'), {environment: 'production', shared_source_contracts_production: forwarded}), 'success');
  for (const id of ['publish_npm']) {
    const job = channel.jobs[id];
    const result = evaluate(job.with.request.match(/"sourceContractsResult": \$\{\{ toJSON\((.+?)\) \}\}/u)[1], {environment: 'production', shared_source_contracts_production: forwarded});
    assert.equal(result, 'success', id);
    const artifact = await workflow(root.jobs.release_node_npm.uses.split('/').at(-1));
    for (const step of Object.values(artifact.jobs).flatMap(job => job.steps ?? []).filter(step => step.run?.includes('test:release:contracts'))) {
      assert.equal(evaluate(step.if, {source_contracts_result: result}), false, id);
    }
  }
});


test('public SDK comparison consumes admitted stable SHA without repeating hotfix admission', async () => {
  const {jobs} = await workflow('release-channel-plan.yml');
  const step = jobs.plan.steps.find(step => step.id === 'public_sdk_analysis');
  assert.match(step.env.PLAN_BASE_SHA, /fromJSON\(steps.request.outputs.request_json\).base_sha/);
  assert.match(step.env.VALIDATION_PROFILE, /hotfix.*stable/);
});


test('native runtime policy consumes the canonical mobile selection and the affected gate requires its success', async () => {
  const {resolvePreReleaseCheckPlan} = await import('../pipeline/release/resolve-source-validation-plan.mjs');
  const {spawnSync} = await import('node:child_process');
  const {mkdtempSync, rmSync} = await import('node:fs');
  const {tmpdir} = await import('node:os');
  const {join} = await import('node:path');
  const {jobs} = await workflow('tests.yml');
  const condition = jobs['native-runtime-policy'].if.replace(/^\$\{\{\s*|\s*\}\}$/gu, '');
  const selected = paths => resolvePreReleaseCheckPlan({eventName: 'push', changedPaths: paths}).run_mobile_native;
  for (const paths of [['apps/ui/package.json'], ['apps/ui/app.config.js'], ['apps/ui/src/screens/Fix.tsx'], ['scripts/pipeline/expo/project-fingerprint.mjs']]) {
    assert.equal(selected(paths), true);
    const needs = {ci_plan: {outputs: {run_mobile_native: String(selected(paths))}}};
    assert.equal(evaluate(condition, {select_jobs_explicitly: false}, needs, {event_name: 'push'}), true);
  }
  const manual = whole_tree => evaluate(condition, {select_jobs_explicitly: false},
    {ci_plan: {outputs: {run_mobile_native: 'true', whole_tree}}}, {event_name: 'workflow_dispatch'});
  assert.equal(manual('false'), true);
  assert.equal(manual('true'), false, 'a whole-tree run has no earlier source to compare with');
  assert.equal(selected(['apps/server/sources/server.ts']), false);
  assert.equal(jobs.ci_plan.outputs.base_sha, '${{ steps.baseline.outputs.base_sha }}');
  const compareFrom = jobs['native-runtime-policy'].steps.find(step => step.id === 'baseline').env.BASE_SHA.replace(/^\$\{\{\s*|\s*\}\}$/gu, '');
  const baseline = base_sha => Function('needs', 'github', `return (${compareFrom});`)(
    {ci_plan: {outputs: {base_sha}}}, {event: {pull_request: {base: {}}, before: 'superseded-push'}},
  );
  assert.equal(baseline('last-green-push'), 'last-green-push', 'a superseded push must not hide its native change');
  assert.equal(baseline(''), 'superseded-push');
  const gate = jobs.gate.steps.find(step => step.run?.includes('preReleaseSelection'));
  assert.ok(gate, 'affected gate must consume selected checks');
  const script = gate.run.split("<<'NODE'\n")[1].replace(/\nNODE\s*$/u, '');
  const cwd = mkdtempSync(join(tmpdir(), 'native-policy-gate-'));
  try {
    const run = (requested, result, whole_tree = 'false') => spawnSync(process.execPath, ['--input-type=module', '-e', script], {cwd, encoding: 'utf8', env: {...process.env,
      NEEDS_JSON: JSON.stringify({ci_plan: {result: 'success', outputs: {run_mobile_native: requested, whole_tree}}, 'gate-prepare': {result: 'success', outputs: {packages: '["ui"]', metadata_only: 'false'}}, 'native-runtime-policy': {result}}),
    }});
    assert.equal(run('true', 'success').status, 0);
    assert.notEqual(run('true', 'failure').status, 0);
    assert.notEqual(run('true', 'skipped').status, 0);
    assert.equal(run('false', 'skipped').status, 0);
    assert.equal(run('true', 'skipped', 'true').status, 0);
    assert.notEqual(run('true', 'failure', 'true').status, 0);
  } finally { rmSync(cwd, {recursive: true, force: true}); }
});
