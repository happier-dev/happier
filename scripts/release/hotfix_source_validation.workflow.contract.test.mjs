import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { parse } from 'yaml';
import { evaluate } from './releaseConditionsTestkit.mjs';

const workflow = async () => parse(await readFile(new URL('../../.github/workflows/release-source-validation.yml', import.meta.url), 'utf8'));

test('hotfix consumes contracts from exact CI and runs only missing risk seam suites', async () => {
  const source = await workflow();
  assert.match(source.jobs.source_contracts.if, /inputs.validation_profile != 'hotfix'/);
  assert.match(source.jobs.ci.if, /inputs.validation_profile == 'hotfix'/);
  const ci = source.jobs.ci.steps.find(step => step.id === 'existing_ci');
  assert.doesNotMatch(ci.run, /--require-(mysql|platform|trust-roots)/);
  for (const id of ['mysql', 'platform', 'trust_roots']) {
    const inputs = {validation_profile: 'hotfix', dry_run: false, waive_ci: false};
    const needs = {source_plan: {result: 'success', outputs: {[`run_${id}`]: 'true'}}, ci: {result: 'success', outputs: {}}};
    assert.equal(evaluate(source.jobs[id].if, inputs, needs), true, `${id}: missing proof runs the selected suite`);
    needs.ci.outputs[`${id}_result`] = 'success';
    assert.equal(evaluate(source.jobs[id].if, inputs, needs), false, `${id}: successful proof skips the suite`);
    needs.ci.outputs[`${id}_result`] = '';
    needs.source_plan.outputs[`run_${id}`] = 'false';
    assert.equal(evaluate(source.jobs[id].if, inputs, needs), false, `${id}: unrelated seams stay skipped`);
  }
  assert.ok(source.jobs.results.outputs.source_contracts_production.includes('needs.ci.outputs.source_contracts_production'));
});

test('hotfix result projection requires exact CI and consumes either its seam proof or a successful source suite', async t => {
  const source = await workflow();
  const project = source.jobs.results.steps.find(step => step.id === 'evidence');
  const root = await mkdtemp(join(tmpdir(), 'happier-hotfix-projection-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const env = { ...process.env, SOURCE_PROFILE: 'hotfix', DRY_RUN: 'false', WAIVE_CI: 'false',
    SOURCE_PLAN_RESULT: 'success', SOURCE_SHA: 'a'.repeat(40), CI_RESULT: 'success',
    SOURCE_CONTRACTS_RESULT: 'skipped', MYSQL_RESULT: 'skipped', PLATFORM_RESULT: 'skipped', TRUST_ROOTS_RESULT: 'skipped',
    RUN_MYSQL: 'false', RUN_PLATFORM: 'true', RUN_TRUST_ROOTS: 'false',
    CI_MYSQL_RESULT: '', CI_PLATFORM_RESULT: 'success', CI_TRUST_ROOTS_RESULT: '',
    GITHUB_OUTPUT: join(root, 'output') };
  const success = spawnSync('bash', ['-c', project.run], { encoding: 'utf8', env });
  assert.equal(success.status, 0, success.stderr);
  assert.match(await readFile(env.GITHUB_OUTPUT, 'utf8'), /^platform_result=success$/m);
  const completed = spawnSync('bash', ['-c', project.run], {encoding: 'utf8', env: {...env, CI_PLATFORM_RESULT: '', PLATFORM_RESULT: 'success'}});
  assert.equal(completed.status, 0, completed.stderr);
  for (const patch of [{ CI_RESULT: 'skipped', WAIVE_CI: 'true' }, { CI_PLATFORM_RESULT: '' }, { CI_PLATFORM_RESULT: '', WAIVE_CI: 'true' }]) {
    const result = spawnSync('bash', ['-c', project.run], { encoding: 'utf8', env: { ...env, ...patch } });
    assert.notEqual(result.status, 0, 'missing admitted CI evidence cannot be waived');
  }
});
