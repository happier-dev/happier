import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { parse } from 'yaml';
import { evaluate } from './releaseConditionsTestkit.mjs';

const repoRoot = path.resolve(import.meta.dirname, '..', '..');
const workflow = parse(fs.readFileSync(path.join(repoRoot, '.github/workflows/build-ui-mobile-local.yml'), 'utf8'));

function prerequisite(job, secret) {
  const step = workflow.jobs[job].steps.find(step => step.name === `Validate ${secret}`);
  assert.ok(step?.run, `${job} must validate ${secret} in its consumer job`);
  assert.equal(workflow.jobs[job].environment, 'release-shared');
  assert.equal((step.env ?? workflow.jobs[job].env)?.[secret], `\${{ secrets.${secret} }}`);
  assert.equal(workflow.jobs[job].steps.indexOf(step) < workflow.jobs[job].steps.findIndex(step => step.uses?.startsWith('actions/checkout@')), true,
    'missing prerequisites must refuse before checking out or executing candidate source');
  return step;
}

function runCheck(step, env) {
  return spawnSync('bash', ['-c', step.run], { encoding: 'utf8', env: { ...process.env, ...env } });
}

test('build-ui-mobile-local workflow passes APPLE_API_PRIVATE_KEY for iOS submit', () => {
  const src = fs.readFileSync(path.join(repoRoot, '.github', 'workflows', 'build-ui-mobile-local.yml'), 'utf8');
  assert.match(src, /workflow_call:[\s\S]*?secrets:[\s\S]*?APPLE_API_PRIVATE_KEY:/);
  assert.match(src, /build_ios:[\s\S]*?env:/);
  assert.match(src, /APPLE_API_PRIVATE_KEY:\s*\$\{\{\s*secrets\.APPLE_API_PRIVATE_KEY\s*\}\}/);
});

test('Expo consumers refuse missing tokens in release-shared without separate validation jobs', () => {
  for (const id of ['build_android', 'build_ios', 'retry_android_store_submit', 'ota_update']) {
    const step = prerequisite(id, 'EXPO_TOKEN');
    const missing = runCheck(step, { EXPO_TOKEN: '' });
    assert.notEqual(missing.status, 0, `${id} must refuse a missing Expo token`);
    assert.match(missing.stderr, /EXPO_TOKEN/);
    const token = 'token-$(this-must-not-run)';
    const valid = runCheck(step, { EXPO_TOKEN: token });
    assert.equal(valid.status, 0, valid.stderr);
    assert.equal(`${valid.stdout}${valid.stderr}`.includes(token), false, 'secret material must not be printed');
  }
  for (const id of ['validate_expo_token', 'validate_apple_api_private_key']) {
    assert.equal(workflow.jobs[id], undefined, `${id} must be folded into consumers`);
    for (const job of Object.values(workflow.jobs)) {
      assert.equal((job.needs ?? []).includes(id), false);
      assert.equal(job.if?.includes(`needs.${id}.result`) ?? false, false);
    }
  }
});

test('Apple prerequisites apply to iOS submission and recovery while Android and build-only work stay independent', () => {
  const build = prerequisite('build_ios', 'APPLE_API_PRIVATE_KEY');
  const retry = prerequisite('retry_testflight_distribution', 'APPLE_API_PRIVATE_KEY');
  const store = prerequisite('retry_store_publication', 'APPLE_API_PRIVATE_KEY');
  for (const step of [build, retry, store]) {
    const missing = runCheck(step, { APPLE_API_PRIVATE_KEY: '' });
    assert.notEqual(missing.status, 0);
    assert.match(missing.stderr, /APPLE_API_PRIVATE_KEY/);
    assert.equal(runCheck(step, { APPLE_API_PRIVATE_KEY: 'test-key' }).status, 0);
  }
  for (const environment of ['dev', 'preview', 'production', 'internalpreview']) {
    for (const action of ['build_only', 'build_and_submit']) {
      assert.equal(Boolean(evaluate(build.if, { action, environment }, {})),
        action === 'build_and_submit' && environment !== 'internalpreview');
    }
  }
  assert.equal(Boolean(evaluate(store.if, { platform: 'ios' }, {})), true);
  assert.equal(Boolean(evaluate(store.if, { platform: 'android' }, {})), false);
  for (const id of ['build_android', 'retry_android_store_submit', 'ota_update']) {
    assert.equal(workflow.jobs[id].steps.some(step => step.name === 'Validate APPLE_API_PRIVATE_KEY'), false);
  }
  assert.equal(workflow.jobs.build_ios['continue-on-error'], '${{ inputs.ios_best_effort }}');
});

test('TestFlight prerequisite best effort skips distribution while real distribution failure remains hard', () => {
  const job = workflow.jobs.retry_testflight_distribution;
  const step = prerequisite('retry_testflight_distribution', 'APPLE_API_PRIVATE_KEY');
  assert.equal(step['continue-on-error'], '${{ inputs.ios_best_effort }}');
  assert.ok(step.id);
  const distribution = job.steps.find(step => step.run?.includes('testflight-distribute.mjs'));
  assert.equal(job['continue-on-error'] ?? false, false);
  assert.equal(distribution['continue-on-error'] ?? false, false);
  for (const outcome of ['success', 'failure']) {
    assert.equal(Boolean(evaluate(distribution.if, {}, {}, {}, { [step.id]: { outcome } })), outcome === 'success');
  }
  assert.match(distribution.run, /if \[ -n "\$RETRY_TESTFLIGHT_EAS_BUILD_ID" \]; then[\s\S]*?\[ -n "\$EXPO_TOKEN" \]/);
  assert.equal(job.steps.some(step => step.name === 'Validate EXPO_TOKEN'), false,
    'build-number/version recovery must not acquire an Expo prerequisite');
});


test('mobile consumers inherit admitted dev schedules while standalone work retains guards', () => {
  const base = { repository: 'happier-dev/happier', event_name: 'schedule', ref: 'refs/heads/dev', actor: 'release-owner', triggering_actor: 'release-owner', workflow_ref: 'happier-dev/happier/.github/workflows/release.yml@refs/heads/dev' };
  const needs = Object.fromEntries(Object.keys(workflow.jobs).map(id => [id, { result: 'skipped', outputs: {} }]));
  needs.resolve_existing_apk = { result: 'success', outputs: { retry_version: '' } };
  needs.build_android = { result: 'success', outputs: { has_apk: 'true' } };
  const cases = [
    ['resolve_existing_apk', {}],
    ['build_android', { action: 'build_only', platform: 'android' }],
    ['build_ios', { action: 'build_only', platform: 'ios' }],
    ['publish_android_apk', { action: 'build_only', platform: 'android' }],
    ['retry_android_store_submit', { action: 'retry_android_store_submit' }],
    ['retry_testflight_distribution', { action: 'retry_testflight_distribution' }],
    ['retry_store_publication', { action: 'retry_store_publication', platform: 'ios' }],
    ['ota_update', { action: 'ota' }],
    ['promote_existing_apk', { retry_version: '1.2.3', platform: 'android' }],
  ];
  for (const [id, selected] of cases) {
    const inputs = { retry_version: '', ...selected };
    assert.equal(Boolean(evaluate(workflow.jobs[id].if, inputs, needs, base)), true, id);
    for (const changed of [
      { repository: 'fork/happier' }, { triggering_actor: 'another-person' },
      { ref: 'refs/heads/main', workflow_ref: 'happier-dev/happier/.github/workflows/release.yml@refs/heads/main' },
      { workflow_ref: 'happier-dev/happier/.github/workflows/other.yml@refs/heads/dev' },
    ]) assert.equal(Boolean(evaluate(workflow.jobs[id].if, inputs, needs, { ...base, ...changed })), false, `${id}: ${JSON.stringify(changed)}`);
  }
  assert.equal(Boolean(evaluate(workflow.jobs.release_actor_guard.if, {}, {}, base)), false);
  assert.equal(Boolean(evaluate(workflow.jobs.trusted_ref_guard.if, {}, {}, base)), false);
  const standalone = { ...base, event_name: 'workflow_dispatch', workflow_ref: 'happier-dev/happier/.github/workflows/build-ui-mobile-local.yml@refs/heads/dev' };
  assert.equal(Boolean(evaluate(workflow.jobs.release_actor_guard.if, {}, {}, standalone)), true);
  assert.equal(Boolean(evaluate(workflow.jobs.trusted_ref_guard.if, {}, {}, standalone)), true);
});
