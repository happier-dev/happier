import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';
import { spawnSync } from 'node:child_process';
import { evaluate } from './releaseConditionsTestkit.mjs';

const repoRoot = path.resolve(import.meta.dirname, '..', '..');

test('dev local native builds share the stable host workflow and preserve rolling publication', () => {
  const workflow = YAML.parse(fs.readFileSync(path.join(repoRoot, '.github/workflows/publish-ui-mobile-dev.yml'), 'utf8'));
  for (const [id, platform] of [['android_local', 'android'], ['ios_local', 'ios']]) {
    const job = workflow.jobs[id];
    assert.equal(job?.uses, './.github/workflows/build-ui-mobile-local.yml');
    assert.equal(job.with.environment, '${{ inputs.environment }}');
    assert.equal(job.with.platform, platform);
    assert.equal(job.with.fingerprint_mode, 'if-changed');
    assert.equal(job.with.source_ref, "${{ inputs.source_ref || (inputs.environment == 'alpha' && 'v0.3' || 'dev') }}");
    assert.match(job.if, /eas_local/);
    assert.equal(job.secrets, 'inherit');
    assert.deepEqual(job.permissions, { actions: 'write', contents: 'write' }, 'reusable caller grants the full native workflow permission contract, including skipped jobs');
  }
  assert.equal(workflow.jobs.android_local.with.profile, '${{ inputs.environment }}-apk');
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
  assert.deepEqual(owner.jobs.build_ios.permissions, { actions: 'write', contents: 'read' });
  assert.deepEqual(owner.jobs.publish_android_apk.permissions, { contents: 'write' });
  assert.match(owner.jobs.build_android.if, /needs.release_actor_guard.result == 'success'/);
  assert.match(owner.jobs.build_ios.if, /needs.release_actor_guard.result == 'success'/);
  assert.ok(owner.jobs.publish_android_apk.needs.includes('trusted_ref_guard'));
  assert.ok(owner.jobs.publish_android_apk.needs.includes('release_actor_guard'));
  assert.match(owner.jobs.publish_android_apk.if, /needs.trusted_ref_guard.result == 'success'/);
  assert.match(owner.jobs.publish_android_apk.if, /needs.release_actor_guard.result == 'success'/);
});

test('cloud APK publication keeps its existing pipeline owner and token', () => {
  const workflow = YAML.parse(fs.readFileSync(path.join(repoRoot, '.github/workflows/publish-ui-mobile-dev.yml'), 'utf8'));
  const build = workflow.jobs.publish.steps.find(step => step.run?.includes('--native-build-mode cloud'));
  assert.ok(build);
  assert.equal(build.env.GH_TOKEN, '${{ github.token }}');
  assert.doesNotMatch(build.run, /--publish-apk-release false/);
});


test('mobile OTA preparation and publication consume one exact-source artifact without native side effects', () => {
  const workflow = YAML.parse(fs.readFileSync(path.join(repoRoot, '.github/workflows/publish-ui-mobile-dev.yml'), 'utf8'));
  for (const key of ['preparation_only', 'use_prepared']) {
    assert.equal(workflow.on.workflow_call.inputs[key]?.default, false);
    assert.equal(workflow.on.workflow_call.inputs[key]?.type, 'boolean');
    assert.equal(workflow.on.workflow_dispatch.inputs[key], undefined);
  }
  const inputs = { preparation_only: false, use_prepared: false, publish_ota: true, publish_android_apk: true, submit_ios_testflight: true, eas_builder: 'eas_local' };
  const needs = { release_actor_guard: { result: 'success' }, prepare_ota: { result: 'skipped' } };
  assert.equal(Boolean(evaluate(workflow.jobs.prepare_ota.if, { ...inputs, preparation_only: true }, needs)), true);
  assert.equal(Boolean(evaluate(workflow.jobs.prepare_ota.if, { ...inputs, use_prepared: true }, needs)), false);
  assert.equal(Boolean(evaluate(workflow.jobs.publish_ota.if, { ...inputs, preparation_only: true }, needs)), false);
  assert.equal(Boolean(evaluate(workflow.jobs.publish_ota.if, { ...inputs, use_prepared: true }, needs)), true);
  assert.equal(Boolean(evaluate(workflow.jobs.publish_ota.if, inputs, needs)), false);
  needs.prepare_ota.result = 'success';
  assert.equal(Boolean(evaluate(workflow.jobs.publish_ota.if, inputs, needs)), true);
  needs.prepare_ota.result = 'failure';
  assert.equal(Boolean(evaluate(workflow.jobs.publish_ota.if, { ...inputs, use_prepared: true }, needs)), false);
  for (const id of ['publish', 'ios_cloud', 'android_local', 'ios_local']) for (const eas_builder of ['eas_local', 'eas_cloud']) {
    assert.equal(Boolean(evaluate(workflow.jobs[id].if, { ...inputs, preparation_only: true, eas_builder }, needs)), false, id);
  }
  const publish = workflow.jobs.publish_ota;
  const download = publish.steps.find(step => step.uses?.startsWith('actions/download-artifact@'));
  assert.equal(download.with.name, "ui-mobile-${{ inputs.environment }}-ota-${{ inputs.use_prepared && inputs.source_ref || needs.prepare_ota.outputs.source_sha }}");
  for (const step of publish.steps.filter(step => step.run?.includes('--phase publish'))) {
    assert.equal(step.env.SOURCE_SHA, '${{ inputs.use_prepared && inputs.source_ref || needs.prepare_ota.outputs.source_sha }}');
    assert.match(step.run, /--expected-source-sha "\$SOURCE_SHA"/);
  }
  assert.doesNotMatch(JSON.stringify(workflow.jobs.prepare_ota), /secrets\.|release-shared|--phase publish/);
});

test('same-run mobile preparation validates exact SHA and one phase before candidate execution', () => {
  const workflow = YAML.parse(fs.readFileSync(path.join(repoRoot, '.github/workflows/publish-ui-mobile-dev.yml'), 'utf8'));
  const step = workflow.jobs.release_actor_guard.steps.find(step => step.name === 'Validate same-run OTA preparation input');
  assert.ok(step?.run);
  for (const [source, prepare, consume, valid] of [
    ['dev', false, false, true], ['dev', true, false, false], ['dev', false, true, false],
    ['a'.repeat(40), true, false, true], ['a'.repeat(40), false, true, true], ['a'.repeat(40), true, true, false],
  ]) {
    const result = spawnSync('bash', ['-c', step.run], { encoding: 'utf8', env: { ...process.env,
      SOURCE_REF: source, PREPARATION_ONLY: String(prepare), USE_PREPARED: String(consume) } });
    assert.equal(result.status === 0, valid, `${source}/${prepare}/${consume}: ${result.stderr}`);
  }
});

test('mobile OTA inherits admitted dev schedule once and preserves standalone admission', () => {
  const workflow = YAML.parse(fs.readFileSync(path.join(repoRoot, '.github/workflows/publish-ui-mobile-dev.yml'), 'utf8'));
  const inherited = { repository: 'happier-dev/happier', event_name: 'schedule', ref: 'refs/heads/dev', actor: 'owner', triggering_actor: 'owner', workflow_ref: 'happier-dev/happier/.github/workflows/release.yml@refs/heads/dev' };
  const needs = { trusted_ref_guard: { result: 'skipped' } };
  const authorize = workflow.jobs.release_actor_guard.steps.find(step => step.uses === './.github/actions/release-actor-guard');
  assert.equal(Boolean(evaluate(workflow.jobs.trusted_ref_guard.if, {}, {}, inherited)), false);
  assert.equal(Boolean(evaluate(workflow.jobs.release_actor_guard.if, {}, needs, inherited)), true);
  assert.equal(Boolean(evaluate(authorize.if, {}, {}, inherited)), false);
  for (const changed of [{ repository: 'fork/repo' }, { triggering_actor: 'other' }, { ref: 'refs/heads/main' }, { workflow_ref: 'happier-dev/happier/.github/workflows/other.yml@refs/heads/dev' }]) {
    const github = { ...inherited, ...changed };
    assert.equal(Boolean(evaluate(workflow.jobs.trusted_ref_guard.if, {}, {}, github)), true);
    assert.equal(Boolean(evaluate(workflow.jobs.release_actor_guard.if, {}, needs, github)), false);
  }
  const standalone = { ...inherited, event_name: 'workflow_dispatch', workflow_ref: 'happier-dev/happier/.github/workflows/publish-ui-mobile-dev.yml@refs/heads/dev' };
  assert.equal(Boolean(evaluate(workflow.jobs.trusted_ref_guard.if, {}, {}, standalone)), true);
  assert.equal(Boolean(evaluate(workflow.jobs.release_actor_guard.if, {}, { trusted_ref_guard: { result: 'success' } }, standalone)), true);
  assert.equal(Boolean(evaluate(authorize.if, {}, {}, standalone)), true);
});
