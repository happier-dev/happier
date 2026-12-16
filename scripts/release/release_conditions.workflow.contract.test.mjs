import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { parse } from 'yaml';

const workflow = parse(readFileSync(new URL('../../.github/workflows/release-channel.yml', import.meta.url), 'utf8'));
const ci = parse(readFileSync(new URL('../../.github/workflows/tests.yml', import.meta.url), 'utf8'));

import { evaluate } from './releaseConditionsTestkit.mjs';

function context({ waive_ci = false, resume = false, dry_run = false } = {}) {
  const needs = Object.fromEntries(Object.keys(workflow.jobs).map(id => [id, { result: 'success', outputs: {} }]));
  Object.assign(needs.plan.outputs, {
    publish_server_runtime_needed: 'true', publish_ui_web_needed: 'true',
    publish_cli_binaries_needed: 'true', publish_stack: 'true',
    publish_docker_needed: 'true', publish_npm_needed: 'true', publish_homebrew_tap_needed: 'true',
    publish_runner_binaries_needed: 'true', publish_cli: 'true', publish_server: 'true', changed_cli: 'true',
    publish_plugin_sdk: 'false', publish_sdk: 'false', publish_plugins: '[]',
    npm_publish_cli_needed: 'true', npm_publish_stack_needed: 'true', npm_publish_server_needed: 'true',
  });
  Object.assign(needs.verify_candidates.outputs, { cli_verified: 'true', stack_verified: 'true', server_verified: 'true' });
  needs.plan.outputs.deploy_ui_expo_action = 'native_submit';
  needs.publish_cli_binaries.outputs.version = '0.3.0-alpha.1';
  return { needs, inputs: { waive_ci, resume_run_id: resume ? '46757004913' : '', dry_run,
    shared_ci_result: waive_ci ? 'skipped' : 'success', environment: 'production' } };
}

test('admission reaches its CI decision owner and requested publishers run for fresh, waived, and resumed releases', () => {
  const publishers = Object.entries(workflow.jobs).filter(([id]) => id.startsWith('publish_') && !['publish_ui_mobile', 'publish_ui_desktop'].includes(id));
  assert.ok(publishers.length > 0);
  for (const waive_ci of [false, true]) for (const resume of [false, true]) for (const dry_run of [false, true]) {
    const { inputs, needs } = context({ waive_ci, resume, dry_run });
    const scenario = JSON.stringify({ waive_ci, resume, dry_run });
    const admission = workflow.jobs.trusted_decisions.steps.find(step => step.run?.includes('admit-release.mjs'));
    const admitted = evaluate(admission.if ?? '${{ true }}', inputs, needs);
    if (!dry_run) assert.equal(admitted, true, `admission must reach admit-release.mjs: ${scenario}`);
    needs.plan.result = admitted || dry_run ? 'success' : 'failure';
    for (const [id, job] of publishers) assert.equal(evaluate(job.if, inputs, needs), !dry_run || id === 'publish_cli_binaries', `${id}: ${scenario}`);
  }
});

test('admission owns failed or skipped CI results instead of its job condition re-deciding them', () => {
  for (const shared_ci_result of ['failure', 'cancelled', 'skipped']) {
    const { inputs, needs } = context();
    inputs.shared_ci_result = shared_ci_result;
    const admission = workflow.jobs.trusted_decisions.steps.find(step => step.run?.includes('admit-release.mjs'));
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
    needs.plan.outputs['resume_' + output] = 'true';
    assert.equal(evaluate(workflow.jobs[id].if, inputs, needs), false, id);
  }
});

test('resumed npm completion does not suppress requested 0.3 SDK or plugin publications', () => {
  for (const requested of ['publish_plugin_sdk', 'publish_sdk', 'publish_plugins']) {
    const { inputs, needs } = context({ resume: true, waive_ci: true });
    needs.plan.outputs.resume_npm_complete = 'true';
    needs.plan.outputs.publish_cli = 'false';
    needs.plan.outputs.publish_stack = 'false';
    needs.plan.outputs.publish_server = 'false';
    needs.plan.outputs[requested] = requested === 'publish_plugins' ? '["@happier-dev/plugin-terminal"]' : 'true';
    assert.equal(evaluate(workflow.jobs.publish_npm.if, inputs, needs), true, requested);
  }
});

test('workflow changes run the condition contract before the v0.3 package and compiler gates', () => {
  assert.ok(Object.hasOwn(ci.on, 'push'));
  assert.ok(Object.hasOwn(ci.on, 'pull_request'));
  assert.equal(ci.on.push?.paths, undefined);
  assert.equal(ci.on.pull_request?.paths, undefined);
  const prepare = ci.jobs['gate-prepare'];
  const index = prepare.steps.findIndex(step => step.run?.includes('node --test scripts/release/release_conditions.workflow.contract.test.mjs'));
  assert.ok(index >= 0, 'workflow-only changes must not rely on the conditional compiler job for condition checks');
  const dependencyIndex = prepare.steps.findIndex(step => step.id === 'dependencies');
  const buildIndex = prepare.steps.findIndex(step => step.id === 'workspace-build');
  assert.ok(index > dependencyIndex);
  assert.ok(index < buildIndex);
  assert.equal(prepare.steps[index].if, undefined);
  assert.notEqual(prepare.steps[index]['continue-on-error'], true);
  const admitted = Function('inputs', 'github', `const startsWith = (value, prefix) => value.startsWith(prefix); return (${prepare.if.replace(/^\$\{\{\s*|\s*\}\}$/g, '')});`);
  for (const [event_name, ref_name, base_ref] of [['push', 'v0.3', ''], ['push', 'hotfix/0.3.1', ''], ['pull_request', '', 'v0.3']]) {
    assert.equal(admitted({}, { event_name, ref_name, base_ref }), true);
  }
  assert.ok(ci.jobs['release-contracts'].steps.some(step => step.run?.includes('test:release:contracts')));
});
