import { evaluate as evaluateCondition, createAdmittedDevPlan } from './releaseConditionsTestkit.mjs';
import { everyTruthyPathRequires } from './guardAdmissionTestkit.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { parse } from 'yaml';

const workflow = parse(readFileSync(new URL('../../.github/workflows/release-channel.yml', import.meta.url), 'utf8'));
const evaluate = (expression, needs, environment = 'production') => evaluateCondition(expression, { dry_run: false, resume_run_id: '', environment }, needs);


test('one shared verification preserves each product promotion despite sibling failures', () => {
  for (const [product, publisher] of [['server', 'server_runtime'], ['ui_web', 'ui_web'], ['cli', 'cli_binaries'], ['stack', 'hstack_binaries']]) {
    const verifier = workflow.jobs.verify_candidates;
    assert.ok(verifier, `${product} is included in shared verification`);
    assert.equal(verifier.uses, './.github/workflows/release-verify.yml');
    assert.ok(verifier.needs.includes(`publish_${publisher}`));
    assert.ok(verifier.needs.includes('plan'));
    assert.match(verifier.with[`candidate_${product}_version`], new RegExp(`needs\\.publish_${publisher}\\.outputs\\.version`));
    const promotion = workflow.jobs[`promote_${publisher}`];
    assert.ok(promotion.needs.includes('verify_candidates'));
    assert.ok(promotion.needs.includes(`publish_${publisher}`));
    for (const sibling of ['server_runtime', 'ui_web', 'cli_binaries', 'hstack_binaries', 'runner_binaries']) {
      if (sibling !== publisher) assert.ok(!promotion.needs.includes(`promote_${sibling}`));
    }
    const needs = Object.fromEntries(Object.keys(workflow.jobs).map((id) => [id, { result: 'failure', outputs: {} }]));
    needs.plan.result = 'success';
    needs.verify_candidates.outputs[`${product}_verified`] = 'true';
    needs[`publish_${publisher}`] = { result: 'success', outputs: { version: '1.2.3-preview.4' } };
    assert.equal(evaluate(verifier.if, needs), true, `${product} verifies despite sibling failure`);
    needs[`publish_${publisher}`].result = 'failure';
    assert.equal(evaluate(verifier.if, needs), false, 'no successful candidate starts no suite union');
    assert.equal(evaluate(promotion.if, needs), false, `${product} requires its own complete publication`);
    needs[`publish_${publisher}`].result = 'success';
    assert.equal(evaluate(promotion.if, needs), true, `${product} survives sibling failure`);
    needs.verify_candidates.outputs[`${product}_verified`] = 'false';
    assert.equal(evaluate(promotion.if, needs), false, `${product} refuses its own failed signature/platform verification`);
    needs.verify_candidates.outputs[`${product}_verified`] = 'true';
    needs.plan.outputs.value = JSON.stringify({ ...JSON.parse(needs.plan.outputs.value || '{}'), [`resume_${product}_rolling_complete`]: 'true' });
    assert.equal(evaluate(promotion.if, needs), false, `${product} does not republish completed work`);
  }
});

test('web deployment has no native/CLI candidate barrier and aggregate acquires no artifacts', () => {
  for (const job of ['deploy_ui', 'deploy_docs', 'deploy_website']) {
    assert.ok(!workflow.jobs[job].needs.includes('verify_release_candidates'));
  }
  assert.equal(workflow.jobs.verify_resume_candidates, undefined);
  assert.equal(workflow.jobs.verify_release_candidates.uses, undefined);
  assert.ok(workflow.jobs.release_status.needs.includes('verify_candidates'));
});


test('web deployment requires its signed candidate while unrelated products may fail', () => {
  const needs = Object.fromEntries(Object.keys(workflow.jobs).map((id) => [id, { result: 'failure', outputs: {} }]));
  needs.plan.result = 'success';
  needs.prepare_ui.result = 'skipped';
  needs.finalize_ui.result = 'skipped';
  needs.plan.outputs = { value: JSON.stringify({ deploy_ui_requested: 'true', deploy_ui_web: 'true', deploy_ui_desktop_mode: 'none' }) };
  for (const result of ['false', '']) {
    needs.verify_candidates.outputs.ui_web_verified = result;
    assert.equal(evaluate(workflow.jobs.deploy_ui.if, needs), false, `web deployment refuses ${result} signature/identity verification`);
  }
  needs.verify_candidates.outputs.ui_web_verified = 'true';
  assert.equal(evaluate(workflow.jobs.deploy_ui.if, needs), true, 'verified web can deploy despite failed siblings');
  assert.ok(workflow.jobs.deploy_ui.needs.includes('verify_candidates'));
  needs.plan.outputs.value = JSON.stringify({ ...JSON.parse(needs.plan.outputs.value || '{}'), deploy_ui_web: 'false' });
  needs.verify_candidates.outputs.ui_web_verified = '';
  assert.equal(evaluate(workflow.jobs.deploy_ui.if, needs), true, 'native-only promotion needs no web artifact');
  assert.ok(everyTruthyPathRequires(workflow.jobs.deploy_ui.if, (atom) => atom === '!cancelled()'),
    'cancellation blocks both web-only and desktop publication');
  needs.plan.outputs.value = JSON.stringify({ ...JSON.parse(needs.plan.outputs.value), deploy_ui_desktop_mode: 'build_and_publish' });
  needs.finalize_ui.result = 'success';
  assert.equal(evaluate(workflow.jobs.deploy_ui.if, needs), false, 'desktop publication still waits for candidate verification');
  needs.verify_candidates.result = 'success';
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
  for (const [product, publisher] of [['cli', 'cli_binaries'], ['stack', 'hstack_binaries'], ['server', 'server_runtime'], ['ui_web', 'ui_web']]) {
    needs[`publish_${publisher}`] = { result: 'success', outputs: { version: '1.2.3-dev.4' } };
    needs.verify_candidates.outputs[`${product}_verified`] = 'true';
    const promotion = workflow.jobs[`promote_${publisher}`];
    assert.equal(evaluateCondition(promotion.if, inputs, needs), true, `${product} survives failed siblings on dev`);
    assert.equal(evaluateCondition(promotion.with.channel, inputs, needs), 'dev');
    assert.equal(evaluateCondition(promotion.with.allow_stable, inputs, needs), false);
    needs.verify_candidates.outputs[`${product}_verified`] = 'false';
    assert.equal(evaluateCondition(promotion.if, inputs, needs), false);
    needs[`publish_${publisher}`].result = 'failure';
  }
  needs.verify_candidates.result = 'success';
  needs.finalize_ui.result = 'success';
  needs.prepare_ui.result = 'success';
  for (const id of ['promote_main', 'sync_dev', 'promote_github_latest', 'prepare_ui', 'publish_ui_native', 'publish_ui_apk', 'deploy_ui', 'deploy_server', 'deploy_website', 'deploy_docs', 'publish_homebrew_tap']) {
    assert.equal(evaluateCondition(workflow.jobs[id].if, inputs, needs), false, `${id} must be standard-only`);
  }
  assert.equal(evaluateCondition(workflow.jobs.publish_npm.with.npm_tag, inputs, needs), 'dev');
  assert.equal(evaluateCondition(workflow.jobs.publish_docker.with.channel, inputs, needs), 'dev');
  assert.equal(evaluateCondition(workflow.jobs.publish_docker.with.push_latest, inputs, needs), false);
  assert.equal(workflow.jobs.publish_ui_mobile.uses, './.github/workflows/publish-ui-mobile-dev.yml');
  assert.equal(workflow.jobs.publish_ui_desktop.uses, './.github/workflows/build-tauri.yml');
  assert.equal(workflow.jobs.publish_ui_desktop.with.environment, 'dev');
  assert.ok(workflow.jobs.release_verify.needs.includes('publish_ui_mobile'));
  assert.ok(workflow.jobs.release_verify.needs.includes('publish_ui_desktop'));
});


test('desktop finalization overlaps verification and only verified CLI candidates reach dev publication', () => {
  const finalize = workflow.jobs.finalize_ui;
  const publish = workflow.jobs.publish_ui_desktop;
  const needs = Object.fromEntries(Object.keys(workflow.jobs).map((id) => [id, { result: 'failure', outputs: {} }]));
  const devPlan = JSON.stringify(createAdmittedDevPlan());
  needs.plan = { result: 'success', outputs: { value: devPlan } };
  needs.prepare_ui.result = 'skipped';
  needs.publish_cli_binaries = { result: 'success', outputs: { version: '1.2.3-dev.4' } };
  needs.verify_candidates.result = 'pending';
  const inputs = { environment: 'dev', dry_run: false, shared_desktop_prepared: true };
  assert.equal(evaluateCondition(finalize.if, inputs, needs), true, 'dev signs and notarizes while its candidates verify, despite unrelated failures');
  assert.ok(!finalize.needs.includes('verify_candidates'));
  assert.equal(evaluateCondition(finalize.with.candidate_cli_version, inputs, needs), '1.2.3-dev.4');
  for (const [label, change, undo] of [
    ['unsigned preparation failed', () => inputs.shared_desktop_prepared = false, () => inputs.shared_desktop_prepared = true],
    ['CLI publication failed', () => needs.publish_cli_binaries.result = 'failure', () => needs.publish_cli_binaries.result = 'success'],
    ['source admission failed', () => needs.plan.result = 'failure', () => needs.plan.result = 'success'],
    ['dry run', () => inputs.dry_run = true, () => inputs.dry_run = false],
    ['desktop already published on the resumed run', () => needs.plan.outputs.value = JSON.stringify({ ...JSON.parse(devPlan), resume_desktop_complete: 'true' }), () => needs.plan.outputs.value = devPlan],
  ]) {
    change(); assert.equal(evaluateCondition(finalize.if, inputs, needs), false, label); undo();
  }
  needs.finalize_ui.result = 'success';
  needs.verify_candidates.outputs.cli_verified = 'true';
  assert.equal(evaluateCondition(publish.if, inputs, needs), true, 'dev desktop survives unrelated artifact failures after its CLI verifies');
  for (const job of Object.values(workflow.jobs).filter(job => job.uses === './.github/workflows/build-tauri.yml')) {
    assert.ok(!(job.with.resume_run_id && job.with.resume_source_sha), 'build-tauri refuses a resume that names both a run and its forwarded evidence');
  }
  assert.equal(publish.with.publication_only, true, 'publication consumes the finalized bytes instead of signing them again');
  assert.equal(publish.with.publish_release, true);
  needs.verify_candidates.outputs.cli_verified = 'false';
  assert.equal(evaluateCondition(publish.if, inputs, needs), false, 'CLI identity or signature failed');
  needs.verify_candidates.outputs.cli_verified = 'true';
  for (const result of ['failure', 'skipped', 'cancelled']) {
    needs.finalize_ui.result = result;
    assert.equal(evaluateCondition(publish.if, inputs, needs), false, `finalization ${result}`);
  }
  inputs.environment = 'production';
  inputs.shared_desktop_prepared = false;
  needs.plan.outputs.value = JSON.stringify({ deploy_ui_desktop_mode: 'build_and_publish', publish_cli_binaries_needed: 'true' });
  needs.prepare_ui.result = 'success';
  needs.verify_candidates.outputs.cli_verified = 'false';
  const standardDesktop = workflow.jobs.finalize_ui;
  assert.equal(evaluateCondition(standardDesktop.if, inputs, needs), true, 'standard signs before its existing later verification/publication barrier');
  assert.equal(standardDesktop.with.publish_release, false, 'standard leaves publication at its existing owner');
  assert.ok(!standardDesktop.needs.includes('verify_candidates'), 'standard finalization overlaps candidate verification');
  needs.prepare_ui.result = 'failure';
  assert.equal(evaluateCondition(standardDesktop.if, inputs, needs), false, 'standard preparation still required');
});
