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

test('Android recovery refuses a missing Expo token without printing it', () => {
  const step = prerequisite('retry_android_store_submit', 'EXPO_TOKEN');
  const missing = runCheck(step, { EXPO_TOKEN: '' });
  assert.notEqual(missing.status, 0);
  assert.match(missing.stderr, /EXPO_TOKEN/);
  const token = 'token-$(this-must-not-run)';
  const valid = runCheck(step, { EXPO_TOKEN: token });
  assert.equal(valid.status, 0, valid.stderr);
  assert.equal(`${valid.stdout}${valid.stderr}`.includes(token), false, 'secret material must not be printed');
});

test('Apple prerequisites apply to iOS recovery while Android stays independent', () => {
  const retry = prerequisite('retry_testflight_distribution', 'APPLE_API_PRIVATE_KEY');
  const store = prerequisite('retry_store_publication', 'APPLE_API_PRIVATE_KEY');
  for (const step of [retry, store]) {
    const missing = runCheck(step, { APPLE_API_PRIVATE_KEY: '' });
    assert.notEqual(missing.status, 0);
    assert.match(missing.stderr, /APPLE_API_PRIVATE_KEY/);
    assert.equal(runCheck(step, { APPLE_API_PRIVATE_KEY: 'test-key' }).status, 0);
  }
  assert.equal(Boolean(evaluate(store.if, { platform: 'ios' }, {})), true);
  assert.equal(Boolean(evaluate(store.if, { platform: 'android' }, {})), false);
  assert.equal(workflow.jobs.retry_android_store_submit.steps.some(step => step.name === 'Validate APPLE_API_PRIVATE_KEY'), false);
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
