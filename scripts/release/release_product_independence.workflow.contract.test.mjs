import { evaluate as evaluateCondition } from './releaseConditionsTestkit.mjs';
import { everyTruthyPathRequires } from './guardAdmissionTestkit.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { parse } from 'yaml';

const workflow = parse(readFileSync(new URL('../../.github/workflows/release-channel.yml', import.meta.url), 'utf8'));
const evaluate = (expression, needs, environment = 'preview') => evaluateCondition(expression, { dry_run: false, resume_run_id: '', environment }, needs);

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
  needs.promote_preview.result = 'success';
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
