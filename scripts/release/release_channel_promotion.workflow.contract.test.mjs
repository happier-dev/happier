import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { parse } from 'yaml';

const { jobs } = parse(readFileSync(new URL('../../.github/workflows/release-channel.yml', import.meta.url), 'utf8'));
const evaluate = (expression, needs, environment) => Function('needs', 'inputs', 'always', 'contains', `return (${expression.replace(/^\$\{\{\s*|\s*\}\}$/g, '').replaceAll('needs.*.result', 'Object.values(needs).map(job => job.result)')});`)(needs, { dry_run: false, environment }, () => true, (items, value) => items.includes(value));
function ancestors(id, seen = new Set(), visiting = new Set()) {
  assert.ok(jobs[id], `unknown dependency ${id}`);
  assert.ok(!visiting.has(id), `dependency cycle at ${id}`);
  visiting.add(id);
  for (const parent of jobs[id].needs ?? []) {
    if (seen.has(parent)) continue;
    ancestors(parent, seen, visiting);
    seen.add(parent);
  }
  visiting.delete(id);
  return seen;
}
for (const id of Object.keys(jobs)) ancestors(id);

test('channel branches move only after every selected publication and deployment settles successfully', () => {
  const effects = Object.keys(jobs).filter((id) => /^(publish_|deploy_)/.test(id) && id !== 'deploy_plan');
  for (const [id, environment] of [['promote_main', 'production'], ['promote_preview', 'preview']]) {
    const dependencies = ancestors(id);
    for (const effect of effects) {
      assert.ok(dependencies.has(effect), `${id} must wait for ${effect}`);
    }
    assert.ok(!ancestors('plan').has(id), 'candidate publication must precede channel promotion');
    const needs = Object.fromEntries(Object.keys(jobs).map((name) => [name, { result: 'success', outputs: {} }]));
    assert.equal(evaluate(jobs[id].if, needs, environment), true);
    needs.publish_cli_binaries.result = 'failure';
    needs.release_verify.result = 'skipped';
    assert.equal(evaluate(jobs[id].if, needs, environment), false, 'failed CLI finalization cannot advance the channel');
    needs.publish_cli_binaries.result = 'success';
    needs.release_verify.result = 'success';
    for (const effect of effects) {
      needs[effect].result = 'failure';
      assert.equal(evaluate(jobs.release_verify.if, needs, environment), false, `${effect} failure cannot pass channel verification`);
      needs.release_verify.result = 'skipped';
      assert.equal(evaluate(jobs[id].if, needs, environment), false, `${effect} failure cannot advance the channel`);
      needs.release_verify.result = 'success';
      needs[effect].result = 'skipped';
      assert.equal(evaluate(jobs[id].if, needs, environment), true, `${effect} may be unselected or completed on resume`);
      needs[effect].result = 'success';
    }
  }
});

test('GitHub Latest is promoted only after the production channel and final status observes it', () => {
  assert.ok(jobs.promote_github_latest, 'Latest has a post-channel promotion step');
  assert.ok(ancestors('promote_github_latest').has('promote_main'));
  const needs = Object.fromEntries(Object.keys(jobs).map((id) => [id, { result: 'success', outputs: {} }]));
  assert.equal(evaluate(jobs.promote_github_latest.if, needs, 'production'), true);
  for (const result of ['failure', 'skipped', 'cancelled']) {
    needs.promote_main.result = result;
    assert.equal(evaluate(jobs.promote_github_latest.if, needs, 'production'), false);
  }
  needs.promote_main.result = 'success';
  assert.equal(evaluate(jobs.promote_github_latest.if, needs, 'preview'), false, 'prereleases cannot be GitHub Latest');
  for (const id of ['promote_main', 'promote_preview', 'promote_github_latest']) assert.ok(jobs.release_status.needs.includes(id));
});

test('terminal release gates wait for OTA and APK publication without waiting for best-effort iOS', () => {
  // Reusable callers settle only after every nested job, even best-effort jobs.
  assert.equal(jobs.publish_ui_mobile.with.submit_ios_testflight, false);
  assert.equal(jobs.publish_ui_mobile.with.publish_ota, true);
  assert.equal(jobs.publish_ui_mobile.with.publish_android_apk, true);
  for (const id of ['release_verify', 'release_status', 'promote_main', 'promote_preview', 'promote_github_latest', 'advance_release_issues']) {
    const dependencies = ancestors(id);
    assert.ok(dependencies.has('publish_ui_mobile'), `${id} must retain OTA/APK gating`);
    assert.ok(!dependencies.has('ios_testflight'), `${id} must not wait for best-effort iOS`);
    for (const parent of dependencies) {
      assert.notEqual(jobs[parent].with?.ios_best_effort, true, `${id} reaches a nested best-effort iOS build via ${parent}`);
    }
  }
  // Store publication remains required on channels that select it.
  assert.ok(ancestors('release_verify').has('publish_ui_native'));
  assert.notEqual(jobs.publish_ui_native.with.ios_best_effort, true);
});

test('independent TestFlight build keeps exact candidate admission and trusted recovery control', () => {
  const ios = jobs.ios_testflight;
  assert.ok(ios, 'best-effort iOS remains a visible independent caller job');
  assert.equal(ios.uses, './.github/workflows/build-ui-mobile-local.yml');
  assert.equal(ios.with.source_ref, jobs.publish_ui_mobile.with.source_ref);
  assert.match(ios.with.source_ref, /source_sha/);
  assert.equal(ios.if, jobs.publish_ui_mobile.if, 'same verified candidate and resume admission');
  assert.deepEqual(ios.needs, jobs.publish_ui_mobile.needs);
  assert.equal(ios.with.platform, 'ios');
  assert.equal(ios.with.action, 'build_and_submit');
  assert.equal(ios.with.ios_best_effort, true);
  assert.equal(ios.permissions.actions, 'write');
  assert.equal(ios.secrets, 'inherit');
  const owner = parse(readFileSync(new URL('../../.github/workflows/build-ui-mobile-local.yml', import.meta.url), 'utf8'));
  const build = owner.jobs.build_ios;
  assert.equal(build['continue-on-error'], '${{ inputs.ios_best_effort }}');
  const control = build.steps.find(step => step.with?.path === '.testflight-control');
  assert.equal(control.with.repository, '${{ job.workflow_repository }}');
  assert.equal(control.with.ref, '${{ job.workflow_sha }}');
  const submit = build.steps.find(step => step.run?.includes('--testflight-distribution-mode deferred'));
  assert.match(submit.run, /node \.testflight-control\/scripts\/pipeline\/run\.mjs/);
  assert.ok(build.steps.some(step => step.run?.includes('dispatch-testflight-reconciliation.mjs')));
});
