import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';

const repoRoot = path.resolve(import.meta.dirname, '..', '..');

test('dev local native builds share the stable host workflow and preserve rolling publication', () => {
  const workflow = YAML.parse(fs.readFileSync(path.join(repoRoot, '.github/workflows/publish-ui-mobile-dev.yml'), 'utf8'));
  for (const [id, platform] of [['android_local', 'android'], ['ios_local', 'ios']]) {
    const job = workflow.jobs[id];
    assert.equal(job?.uses, './.github/workflows/build-ui-mobile-local.yml');
    assert.equal(job.with.environment, 'dev');
    assert.equal(job.with.platform, platform);
    assert.equal(job.with.fingerprint_mode, 'if-changed');
    assert.equal(job.with.source_ref, '${{ inputs.source_ref }}');
    assert.match(job.if, /eas_local/);
    assert.match(job.if, /!inputs.preparation_only/);
    assert.equal(job.secrets, 'inherit');
    assert.deepEqual(job.permissions, { actions: 'write', contents: 'write' }, 'reusable caller grants the full native workflow permission contract, including skipped jobs');
  }
  assert.equal(workflow.jobs.android_local.with.profile, 'dev-apk');
  assert.equal(workflow.jobs.android_local.with.publish_apk_release, 'true');
  assert.equal(workflow.jobs.ios_local.with.action, 'build_and_submit');
  assert.equal(workflow.jobs.ios_local.with.ios_best_effort, true);
  assert.equal(workflow.jobs.ios_local.permissions.actions, 'write');
  assert.match(workflow.jobs.publish.if, /eas_cloud/);
  assert.doesNotMatch(JSON.stringify(workflow), /dagger-for-github|native-local-runtime dagger/);
});

// Owner approval 2026-12-08: callers grant the complete reusable graph;
// source jobs keep their narrower scopes and publication stays trusted.
test('dev native callers preserve admission and exact per-job permission scopes', () => {
  const load = name => YAML.parse(fs.readFileSync(path.join(repoRoot, '.github/workflows', name), 'utf8'));
  const dev = load('publish-ui-mobile-dev.yml');
  const owner = load('build-ui-mobile-local.yml');
  for (const id of ['android_local', 'ios_local']) {
    assert.deepEqual(dev.jobs[id]?.needs, ['release_actor_guard']);
    assert.deepEqual(dev.jobs[id]?.permissions, { actions: 'write', contents: 'write' });
    for (const [jobId, job] of Object.entries(owner.jobs)) {
      for (const [scope, level] of Object.entries(job.permissions ?? owner.permissions)) {
        const rank = { none: 0, read: 1, write: 2 };
        assert.ok(rank[level] <= (rank[dev.jobs[id].permissions[scope]] ?? 0), `${id} must admit ${jobId}.${scope}`);
      }
    }
  }
  assert.deepEqual(owner.jobs.build_android.permissions, { contents: 'read' });
  assert.deepEqual(owner.jobs.build_ios.permissions, { actions: 'write', contents: 'write' });
  assert.deepEqual(owner.jobs.publish_android_apk.permissions, { contents: 'write' });
  assert.match(owner.jobs.build_android.if, /needs.release_actor_guard.result == 'success'/);
  assert.match(owner.jobs.build_ios.if, /needs.release_actor_guard.result == 'success'/);
  assert.ok(owner.jobs.publish_android_apk.needs.includes('trusted_ref_guard'));
  assert.ok(owner.jobs.publish_android_apk.needs.includes('release_actor_guard'));
  assert.match(owner.jobs.publish_android_apk.if, /needs.trusted_ref_guard.result == 'success'/);
  assert.match(owner.jobs.publish_android_apk.if, /needs.release_actor_guard.result == 'success'/);
});

test('cloud APK publication remains after its build with a fresh write token', () => {
  const workflow = YAML.parse(fs.readFileSync(path.join(repoRoot, '.github/workflows/publish-ui-mobile-dev.yml'), 'utf8'));
  const steps = workflow.jobs.publish.steps;
  const build = steps.find(step => step.run?.includes('--native-build-mode cloud'));
  const token = steps.find(step => step.id === 'apk_token');
  const publish = steps.find(step => step.run?.includes('publish-apk-release.mjs'));
  assert.ok(build && token && publish);
  assert.match(build.run, /--publish-apk-release false/);
  assert.equal(token.with['permission-contents'], 'write');
  assert.ok(steps.indexOf(token) > steps.indexOf(build));
  assert.ok(steps.indexOf(publish) > steps.indexOf(token));
  assert.equal(publish.env.GH_TOKEN, '${{ steps.apk_token.outputs.token }}');
  assert.match(publish.run, /--target-sha "\$AUTHORIZED_SHA"/);
});
