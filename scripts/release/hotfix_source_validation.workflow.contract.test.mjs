import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { parse } from 'yaml';

const workflow = async () => parse(await readFile(new URL('../../.github/workflows/release-source-validation.yml', import.meta.url), 'utf8'));

test('hotfix excludes every source-suite job and requires exact CI even with a waiver', async () => {
  const source = await workflow();
  for (const id of ['source_contracts', 'mysql', 'platform', 'trust_roots']) {
    assert.match(source.jobs[id].if, /inputs.validation_profile != 'hotfix'/);
  }
  assert.match(source.jobs.ci.if, /inputs.validation_profile == 'hotfix'/);
  const ci = source.jobs.ci.steps.find(step => step.id === 'existing_ci');
  for (const gate of ['mysql', 'platform', 'trust-roots']) assert.ok(ci.run.includes(`--require-${gate}`));
  assert.equal(ci.env.RUN_MYSQL, '${{ needs.source_plan.outputs.run_mysql }}');
  assert.equal(ci.env.RUN_PLATFORM, '${{ needs.source_plan.outputs.run_platform }}');
  assert.equal(ci.env.RUN_TRUST_ROOTS, '${{ needs.source_plan.outputs.run_trust_roots }}');
  assert.ok(source.jobs.results.outputs.source_contracts_production.includes('needs.ci.outputs.source_contracts_production'));
});

test('hotfix result projection consumes admitted exact-CI seam results without rerunning skipped jobs', async t => {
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
  for (const patch of [{ CI_RESULT: 'skipped', WAIVE_CI: 'true' }, { CI_PLATFORM_RESULT: '' }]) {
    const result = spawnSync('bash', ['-c', project.run], { encoding: 'utf8', env: { ...env, ...patch } });
    assert.notEqual(result.status, 0, 'missing admitted CI evidence cannot be waived');
  }
});
