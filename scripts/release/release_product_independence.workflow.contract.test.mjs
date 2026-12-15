import { evaluate as evaluateCondition, createAdmittedDevPlan } from './releaseConditionsTestkit.mjs';
import { everyTruthyPathRequires } from './guardAdmissionTestkit.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { parse } from 'yaml';

const workflow = parse(readFileSync(new URL('../../.github/workflows/release-channel.yml', import.meta.url), 'utf8'));
const evaluate = (expression, needs, environment = 'production') => evaluateCondition(expression, { dry_run: false, resume_run_id: '', environment }, needs);


test('web deployment has no native/CLI candidate barrier and aggregate acquires no artifacts', () => {
  for (const job of ['deploy_ui', 'deploy_docs', 'deploy_website']) {
    assert.ok(!workflow.jobs[job].needs.includes('verify_release_candidates'));
  }
  assert.equal(workflow.jobs.verify_resume_candidates, undefined);
  assert.ok(workflow.jobs.release_status.needs.includes('release_graph'));
});


test('web deployment requires its signed candidate while unrelated products may fail', () => {
  const needs = Object.fromEntries(Object.keys(workflow.jobs).map((id) => [id, { result: 'failure', outputs: {} }]));
  needs.plan.result = 'success';
  needs.prepare_ui.result = 'skipped';
  needs.finalize_ui.result = 'skipped';
  needs.plan.outputs = { value: JSON.stringify({ deploy_ui_requested: 'true', deploy_ui_web: 'true', deploy_ui_desktop_mode: 'none' }) };
  for (const result of ['false', '']) {
    needs.release_graph.outputs.products = JSON.stringify({ ui_web: { verified: result === 'true' } });
    assert.equal(evaluate(workflow.jobs.deploy_ui.if, needs), false, `web deployment refuses ${result} signature/identity verification`);
  }
  needs.release_graph.outputs.products = JSON.stringify({ ui_web: { verified: true } });
  assert.equal(evaluate(workflow.jobs.deploy_ui.if, needs), true, 'verified web can deploy despite failed siblings');
  assert.ok(workflow.jobs.deploy_ui.needs.includes('release_graph'));
  needs.plan.outputs.value = JSON.stringify({ ...JSON.parse(needs.plan.outputs.value || '{}'), deploy_ui_web: 'false' });
  needs.release_graph.outputs.products = JSON.stringify({ ui_web: { verified: false } });
  assert.equal(evaluate(workflow.jobs.deploy_ui.if, needs), true, 'native-only promotion needs no web artifact');
  assert.ok(everyTruthyPathRequires(workflow.jobs.deploy_ui.if, (atom) => atom === '!cancelled()'),
    'cancellation blocks both web-only and desktop publication');
  needs.plan.outputs.value = JSON.stringify({ ...JSON.parse(needs.plan.outputs.value), deploy_ui_desktop_mode: 'build_and_publish' });
  needs.finalize_ui.result = 'success';
  assert.equal(evaluate(workflow.jobs.deploy_ui.if, needs), false, 'desktop publication still waits for candidate verification');
  needs.release_graph.outputs.candidates_verified = 'true';
  assert.equal(evaluate(workflow.jobs.deploy_ui.if, needs), true, 'verified desktop publication consumes its finalized assets');
  needs.finalize_ui.result = 'failure';
  assert.equal(evaluate(workflow.jobs.deploy_ui.if, needs), false, 'failed desktop finalization prevents publication');
});


test('dev publishes each verified sibling with dev references and no standard side effects', () => {
  const needs = Object.fromEntries(Object.keys(workflow.jobs).map((id) => [id, { result: 'failure', outputs: {} }]));
  needs.plan.result = 'success';
  const plan = createAdmittedDevPlan();
  for (const key of ['deploy_ui_requested', 'deploy_server_requested', 'deploy_website_requested', 'deploy_docs_requested', 'deploy_ui_web', 'publish_homebrew_tap_needed']) assert.equal(plan[key], 'false', `${key} is decided by the planner`);
  assert.equal(plan.deploy_ui_expo_action, 'none');
  assert.equal(plan.deploy_ui_desktop_mode, 'none');
  needs.plan.outputs.value = JSON.stringify(plan);
  const inputs = { dry_run: false, environment: 'dev', shared_desktop_prepared: false, shared_dev_mobile_prepared: false };
  needs.release_graph.outputs.candidates_verified = 'true';
  needs.release_graph.outputs.products = JSON.stringify({ server: { verified: true } });
  needs.finalize_ui.result = 'success';
  needs.prepare_ui.result = 'success';
  for (const id of ['promote_main', 'sync_dev', 'promote_github_latest', 'prepare_ui', 'publish_ui_native', 'publish_ui_apk', 'deploy_ui', 'deploy_server', 'deploy_website', 'deploy_docs', 'publish_homebrew_tap']) {
    assert.equal(evaluateCondition(workflow.jobs[id].if, inputs, needs), false, `${id} must be standard-only`);
  }
  assert.equal(evaluateCondition(workflow.jobs.publish_docker.with.channel, inputs, needs), 'dev');
  assert.equal(evaluateCondition(workflow.jobs.publish_docker.with.push_latest, inputs, needs), false);
  assert.equal(workflow.jobs.publish_ui_mobile.uses, './.github/workflows/publish-ui-mobile-dev.yml');
  assert.equal(workflow.jobs.publish_ui_desktop['runs-on'], 'ubuntu-24.04');
  assert.ok(workflow.jobs.release_verify.needs.includes('publish_ui_mobile'));
  assert.ok(workflow.jobs.release_verify.needs.includes('publish_ui_desktop'));
});


// Dev desktop dispatch is covered by dev_desktop_optional.contract.test.mjs.
test('standard desktop finalization retains preparation and later publication barriers', () => {
  const needs = Object.fromEntries(Object.keys(workflow.jobs).map((id) => [id, { result: 'failure', outputs: {} }]));
  const inputs = { environment: 'production', dry_run: false, shared_desktop_prepared: false };
  needs.plan = { result: 'success', outputs: { value: JSON.stringify({ deploy_ui_desktop_mode: 'build_and_publish', publish_cli_binaries_needed: 'true' }) } };
  needs.release_graph = { result: 'success', outputs: { version: '1.2.3' } };
  needs.prepare_ui.result = 'success';
  const standardDesktop = workflow.jobs.finalize_ui;
  assert.equal(evaluateCondition(standardDesktop.if, inputs, needs), true);
  assert.equal(standardDesktop.with.publish_release, false);
  assert.ok(standardDesktop.needs.includes('release_graph'));
  needs.prepare_ui.result = 'failure';
  assert.equal(evaluateCondition(standardDesktop.if, inputs, needs), false);
});
