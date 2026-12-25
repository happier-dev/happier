import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { parse } from 'yaml';
import { evaluate } from './releaseConditionsTestkit.mjs';

const workflow = async () => parse(await readFile(new URL('../../.github/workflows/release-source-validation.yml', import.meta.url), 'utf8'));

test('hotfix requires exact contracts and runs only selected missing source seams', async () => {
  const source = await workflow();
  assert.match(source.jobs.source_contracts.if, /inputs.validation_profile != 'hotfix'/);
  for (const id of ['mysql', 'platform', 'trust_roots']) {
    const needs = {source_plan: {result: 'success', outputs: {[`run_${id}`]: 'true'}}, ci: {result: 'success', outputs: {}}};
    const inputs = {validation_profile: 'hotfix', dry_run: false, waive_ci: false};
    assert.equal(evaluate(source.jobs[id].if, inputs, needs), true, `${id} must have a fallback`);
    needs.ci.outputs[`${id}_result`] = 'success';
    assert.equal(evaluate(source.jobs[id].if, inputs, needs), false, `${id} must reuse proof`);
    needs.ci.outputs[`${id}_result`] = '';
    needs.source_plan.outputs[`run_${id}`] = 'false';
    assert.equal(evaluate(source.jobs[id].if, inputs, needs), false, `${id} must stay risk selected`);
  }
  assert.match(source.jobs.ci.if, /inputs.validation_profile == 'hotfix'/);
  const ci = source.jobs.ci.steps.find(step => step.id === 'existing_ci');
  assert.doesNotMatch(ci.run, /--require-(mysql|platform|trust-roots)/);
  assert.ok(source.jobs.results.outputs.source_contracts_production.includes('needs.ci.outputs.source_contracts_production'));
});

test('hotfix result projection consumes admitted exact-CI seam results without rerunning skipped jobs', async t => {
  const source = await workflow();
  const project = source.jobs.results.steps.find(step => step.id === 'evidence');
  const root = await mkdtemp(join(tmpdir(), 'happier-hotfix-projection-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const env = { ...process.env, SOURCE_PROFILE: 'hotfix', DRY_RUN: 'false', WAIVE_CI: 'false',
    SOURCE_PLAN_RESULT: 'success', SOURCE_SHA: 'a'.repeat(40), CI_RESULT: 'success',
    SOURCE_CONTRACTS_RESULT: 'skipped', UPGRADE_RESULT: 'success', MYSQL_RESULT: 'skipped', PLATFORM_RESULT: 'skipped', TRUST_ROOTS_RESULT: 'skipped',
    RUN_MYSQL: 'false', RUN_PLATFORM: 'true', RUN_TRUST_ROOTS: 'false',
    CI_MYSQL_RESULT: '', CI_PLATFORM_RESULT: 'success', CI_TRUST_ROOTS_RESULT: '',
    GITHUB_OUTPUT: join(root, 'output') };
  const success = spawnSync('bash', ['-c', project.run], { encoding: 'utf8', env });
  assert.equal(success.status, 0, success.stderr);
  assert.match(await readFile(env.GITHUB_OUTPUT, 'utf8'), /^platform_result=success$/m);
  const fallback = spawnSync('bash', ['-c', project.run], {encoding: 'utf8', env: {...env,
    RUN_MYSQL: 'true', RUN_TRUST_ROOTS: 'true', MYSQL_RESULT: 'success', TRUST_ROOTS_RESULT: 'success'}});
  assert.equal(fallback.status, 0, fallback.stderr);
  const failed = spawnSync('bash', ['-c', project.run], {encoding: 'utf8', env: {...env,
    RUN_MYSQL: 'true', MYSQL_RESULT: 'failure'}});
  assert.notEqual(failed.status, 0);
  for (const patch of [{ CI_RESULT: 'skipped', WAIVE_CI: 'true' }, { CI_PLATFORM_RESULT: '' }]) {
    const result = spawnSync('bash', ['-c', project.run], { encoding: 'utf8', env: { ...env, ...patch } });
    assert.notEqual(result.status, 0, 'missing admitted CI evidence cannot be waived');
  }
});
