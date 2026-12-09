import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { parse } from 'yaml';

const workflow = parse(readFileSync(new URL('../../.github/workflows/release-channel.yml', import.meta.url), 'utf8'));
const ci = parse(readFileSync(new URL('../../.github/workflows/tests.yml', import.meta.url), 'utf8'));

import { evaluate, createAdmittedDevPlan } from './releaseConditionsTestkit.mjs';

function context({ waive_ci = false, resume = false, dry_run = false } = {}) {
  const needs = Object.fromEntries(Object.keys(workflow.jobs).map(id => [id, { result: 'success', outputs: {} }]));
  needs.plan.outputs.value = JSON.stringify({ ...JSON.parse(needs.plan.outputs.value || '{}'), ...{
    publish_server_runtime_needed: 'true', publish_ui_web_needed: 'true',
    resume_ui_native_android_complete: 'true', resume_ui_native_ios_complete: 'false',
    publish_cli_binaries_needed: 'true', publish_stack: 'true',
    publish_docker_needed: 'true', publish_npm_needed: 'true', publish_homebrew_tap_needed: 'true',
    npm_publish_cli_needed: 'true', npm_publish_stack_needed: 'true', npm_publish_server_needed: 'true',
  } });
  Object.assign(needs.verify_candidates.outputs, { cli_verified: 'true', stack_verified: 'true', server_verified: 'true' });
  needs.plan.outputs.value = JSON.stringify({ ...JSON.parse(needs.plan.outputs.value || '{}'), deploy_ui_expo_action: 'native_submit' });
  needs.publish_cli_binaries.outputs.version = '0.2.27';
  return { needs, inputs: { waive_ci, resume_run_id: resume ? '46757004913' : '', dry_run,
    shared_ci_result: waive_ci ? 'skipped' : 'success', environment: 'production' } };
}

test('admission reaches its CI decision owner and requested publishers run for fresh, waived, and resumed releases', () => {
  const publishers = Object.entries(workflow.jobs).filter(([id]) => id.startsWith('publish_'));
  assert.ok(publishers.length > 0);
  for (const waive_ci of [false, true]) for (const resume of [false, true]) for (const dry_run of [false, true]) {
    const { inputs, needs } = context({ waive_ci, resume, dry_run });
    const scenario = JSON.stringify({ waive_ci, resume, dry_run });
    const admission = workflow.jobs.plan.steps.find(step => step.run?.includes('admit-release.mjs'));
    const admitted = evaluate(admission.if ?? '${{ true }}', inputs, needs);
    if (!dry_run) assert.equal(admitted, true, `admission must reach admit-release.mjs: ${scenario}`);
    needs.plan.result = admitted || dry_run ? 'success' : 'failure';
    for (const [id, job] of publishers) assert.equal(evaluate(job.if, inputs, needs), !['publish_ui_mobile', 'publish_ui_desktop'].includes(id) && !dry_run, `${id}: ${scenario}`);
  }
});

test('dev publication consumes prepared products while store, APK and Homebrew paths remain excluded', () => {
  const { inputs, needs } = context();
  needs.plan.outputs.value = JSON.stringify(createAdmittedDevPlan());
  Object.assign(inputs, { environment: 'dev', shared_dev_mobile_prepared: true, shared_desktop_prepared: true, shared_prepared_cli_version: '0.2.0-dev.1', shared_prepared_stack_version: '0.2.0-dev.1', shared_prepared_server_version: '0.2.0-dev.1', shared_prepared_ui_web_version: '0.2.0-dev.1' });
  for (const [id, job] of Object.entries(workflow.jobs).filter(([id]) => id.startsWith('publish_'))) assert.equal(Boolean(evaluate(job.if, inputs, needs)), !['publish_ui_native', 'publish_ui_apk', 'publish_homebrew_tap'].includes(id), id);
  for (const [product, publisher] of [['cli', 'publish_cli_binaries'], ['stack', 'publish_hstack_binaries'], ['server', 'publish_server_runtime'], ['ui_web', 'publish_ui_web']]) assert.equal(Boolean(evaluate(workflow.jobs[publisher].if, { ...inputs, [`shared_prepared_${product}_version`]: '' }, needs)), false, `${publisher} requires its unsigned candidate`);
  assert.equal(Boolean(evaluate(workflow.jobs.publish_ui_mobile.if, { ...inputs, shared_dev_mobile_prepared: false }, needs)), false);
});

test('admission owns failed or skipped CI results instead of its job condition re-deciding them', () => {
  for (const shared_ci_result of ['failure', 'cancelled', 'skipped']) {
    const { inputs, needs } = context();
    inputs.shared_ci_result = shared_ci_result;
    const admission = workflow.jobs.plan.steps.find(step => step.run?.includes('admit-release.mjs'));
    assert.equal(evaluate(admission.if ?? '${{ true }}', inputs, needs), true, shared_ci_result);
  }
  const { inputs, needs } = context();
  needs.plan.result = 'failure';
  needs.verify_candidates = { result: 'skipped', outputs: {} };
  for (const [id, job] of Object.entries(workflow.jobs).filter(([id]) => id.startsWith('publish_'))) assert.equal(evaluate(job.if, inputs, needs), false, id);
});

test('completed npm and Docker resume work is skipped while unfinished work remains eligible', () => {
  const { inputs, needs } = context({ resume: true, waive_ci: true });
  for (const [id, output] of [['publish_npm', 'npm_complete'], ['publish_docker', 'docker_complete']]) {
    assert.equal(evaluate(workflow.jobs[id].if, inputs, needs), true, id);
    needs.plan.outputs.value = JSON.stringify({ ...JSON.parse(needs.plan.outputs.value || '{}'), ['resume_' + output]: 'true' });
    assert.equal(evaluate(workflow.jobs[id].if, inputs, needs), false, id);
  }
});

test('every workflow change selects the CI release contracts lane', () => {
  assert.ok(ci.on.push);
  assert.ok(ci.on.pull_request);
  assert.equal(ci.on.push.paths, undefined);
  assert.equal(ci.on.pull_request.paths, undefined);
  const filter = ci.jobs.ci_plan.steps.find(step => step.id === 'changes');
  assert.ok(parse(filter.with.filters).release_contracts.includes('.github/**'));
  const job = ci.jobs['release-contracts'];
  const admitted = Function('inputs', 'needs', `return (${job.if.replace(/^\$\{\{\s*|\s*\}\}$/g, '')});`);
  assert.equal(admitted({}, { ci_plan: { outputs: { run_release_contracts: 'true' } } }), true);
  assert.ok(job.steps.some(step => step.run?.includes('test:release:contracts')));
});
