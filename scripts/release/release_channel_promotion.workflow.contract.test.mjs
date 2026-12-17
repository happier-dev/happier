import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { parse } from 'yaml';

const { jobs } = parse(readFileSync(new URL('../../.github/workflows/release-channel.yml', import.meta.url), 'utf8'));
const evaluate = (expression, needs, environment) => Function('needs', 'inputs', 'always', 'cancelled', 'contains', `return (${expression.replace(/^\$\{\{\s*|\s*\}\}$/g, '').replaceAll('needs.*.result', 'Object.values(needs).map(job => job.result)')});`)(needs, { dry_run: false, environment }, () => true, () => false, (items, value) => items.includes(value));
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
  const effects = Object.keys(jobs).filter((id) => /^(publish_|deploy_)/.test(id)
    && id !== 'deploy_plan' && id !== 'publish_ui_desktop');
  for (const [id, environment] of [['promote_main', 'production']]) {
    const dependencies = ancestors(id);
    for (const effect of effects) {
      assert.ok(dependencies.has(effect), `${id} must wait for ${effect}`);
    }
    assert.ok(!ancestors('plan').has(id), 'candidate publication must precede channel promotion');
    const needs = Object.fromEntries(Object.keys(jobs).map((name) => [name, { result: 'success', outputs: {} }]));
    needs.verify_candidates.outputs.cli_verified = 'true';
    assert.equal(evaluate(jobs.publish_ui_desktop.if, needs, 'dev'), true);
    assert.equal(evaluate(jobs.publish_ui_desktop.if, needs, environment), false);
    delete needs.publish_ui_desktop;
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
  for (const id of ['promote_main', 'promote_github_latest']) assert.ok(jobs.release_status.needs.includes(id));
});

test('terminal release gates wait for OTA and APK publication without waiting for best-effort iOS', () => {
  // Reusable callers settle only after every nested job, even best-effort jobs.
  assert.equal(jobs.publish_ui_mobile.with.submit_ios_testflight, false);
  assert.equal(jobs.publish_ui_mobile.with.publish_ota, true);
  assert.equal(jobs.publish_ui_mobile.with.publish_android_apk, true);
  for (const id of ['release_verify', 'release_status', 'promote_main', 'promote_github_latest', 'advance_release_issues']) {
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

test('dev iOS runs separately from the release and receives the exact verified candidate', () => {
  const ios = jobs.ios_testflight;
  assert.equal(ios.uses, undefined, 'a nested build would hold the channel until iOS finishes');
  assert.equal(ios.if, jobs.publish_ui_mobile.if, 'same verified candidate and resume admission');
  assert.deepEqual(ios.needs, jobs.publish_ui_mobile.needs);
  assert.deepEqual(ios.permissions, { actions: 'write' });
  const step = ios.steps.find(item => item.run?.includes('gh workflow run'));
  assert.equal(step.env.SOURCE_SHA, jobs.publish_ui_mobile.with.source_ref);

  // Run the real command against a recording gh and check it against the target workflow's own contract.
  const scratch = mkdtempSync(join(tmpdir(), 'release-ios-dispatch-'));
  try {
    const log = join(scratch, 'args');
    writeFileSync(join(scratch, 'gh'), '#!/usr/bin/env bash\nprintf \'%s\\0\' "$@" > "$GH_LOG"\n', { mode: 0o755 });
    const message = 'Notes with `$(touch pwned)` and "quotes"\nsecond line';
    const result = spawnSync('bash', ['-c', step.run], { cwd: scratch, encoding: 'utf8', env: { ...process.env,
      PATH: `${scratch}:${process.env.PATH}`, GH_LOG: log, GITHUB_REPOSITORY: 'happier-dev/happier', GITHUB_REF_NAME: 'dev',
      SOURCE_SHA: 'a'.repeat(40), RELEASE_MESSAGE: message, GITHUB_STEP_SUMMARY: join(scratch, 'summary') } });
    assert.equal(result.status, 0, result.stderr);
    const args = readFileSync(log, 'utf8').split('\0').slice(0, -1);
    assert.deepEqual(args.slice(0, 7), ['workflow', 'run', 'build-ui-mobile-local.yml', '--repo', 'happier-dev/happier', '--ref', 'dev']);
    const fields = Object.fromEntries(args.slice(7).filter(arg => arg !== '-f').map(arg => [arg.slice(0, arg.indexOf('=')), arg.slice(arg.indexOf('=') + 1)]));
    assert.equal(fields.source_ref, 'a'.repeat(40));
    assert.equal(fields.platform, 'ios');
    assert.equal(fields.environment, 'dev');
    assert.equal(fields.action, 'build_and_submit');
    assert.equal(fields.release_message, message);
    const owner = parse(readFileSync(new URL('../../.github/workflows/build-ui-mobile-local.yml', import.meta.url), 'utf8'));
    const declared = owner.on.workflow_dispatch.inputs;
    for (const [name, value] of Object.entries(fields)) {
      assert.ok(declared[name], `${name} is not a dispatch input`);
      if (declared[name].options) assert.ok(declared[name].options.includes(value), `${name}=${value} is not an accepted choice`);
    }
    const build = owner.jobs.build_ios;
    const control = build.steps.find(item => item.with?.path === '.testflight-control');
    assert.equal(control.with.repository, '${{ job.workflow_repository }}');
    assert.equal(control.with.ref, '${{ job.workflow_sha }}');
    const submit = build.steps.find(item => item.run?.includes('--testflight-distribution-mode deferred'));
    assert.match(submit.run, /node \.testflight-control\/scripts\/pipeline\/run\.mjs/);
    assert.ok(build.steps.some(item => item.run?.includes('dispatch-testflight-reconciliation.mjs')));
  } finally { rmSync(scratch, { recursive: true, force: true }); }
});
