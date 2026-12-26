import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import test from 'node:test';

import YAML from 'yaml';

import { evaluate } from './releaseConditionsTestkit.mjs';

const workflows = new URL('../../.github/workflows/', import.meta.url);

function loadWorkflow(name) {
  return YAML.parse(readFileSync(new URL(name, workflows), 'utf8'), { prettyErrors: true });
}

test('no workflow can select a usage-billed runner pool', () => {
  for (const entry of readdirSync(workflows, { withFileTypes: true })) {
    if (!entry.isDirectory()) {
      assert.doesNotMatch(readFileSync(new URL(entry.name, workflows), 'utf8'), /blacksmith|runner_pool/iu, entry.name);
    }
  }
});

test('workspace sync has a GitHub-hosted CI job', () => {
  const tests = loadWorkflow('tests.yml');
  assert.equal(tests.jobs['workspace-sync-real']['runs-on'], 'ubuntu-22.04');
  assert.equal(tests.jobs['ui-e2e-wsrepl-lima'], undefined, 'retired WSREPL must not retain a CI owner');
});

test('Stack CI runs every part and collects its integration results after a unit failure', () => {
  const { strategy, steps } = loadWorkflow('tests.yml').jobs.stack;
  assert.equal(strategy['fail-fast'], false);
  const parts = strategy.matrix.part;
  assert.ok(parts.length > 1);
  assert.deepEqual(parts, Array.from({ length: parts.length }, (_, index) => index + 1));
  const unit = steps.find(step => step.name === 'Run unit tests');
  const integration = steps.find(step => step.name === 'Run integration tests');
  const shard = `--shard=\${{ matrix.part }}/${parts.length}`;
  assert.ok(unit.run.includes(`run test:unit ${shard}`));
  assert.ok(integration.run.includes(`run test:integration ${shard}`));
  assert.equal(integration.if, '${{ !cancelled() }}');
  assert.equal(Boolean(unit['continue-on-error'] || integration['continue-on-error']), false);
});

test('the server DB contract checks schema synchronization before running against its disposable Postgres database', () => {
  const serverDbSteps = loadWorkflow('tests.yml').jobs['server-db-contract'].steps;
  const schemaSyncIndex = serverDbSteps.findIndex((step) => step.name === 'Check provider schema synchronization');
  const providerTestIndex = serverDbSteps.findIndex((step) => step.name === 'Run db contract suite (Postgres)');
  assert.ok(schemaSyncIndex >= 0 && schemaSyncIndex < providerTestIndex);
  assert.equal(serverDbSteps[schemaSyncIndex].run, 'pnpm --dir apps/server run schema:sync:check');
  assert.equal(
    serverDbSteps[providerTestIndex].env.HAPPIER_TEST_POSTGRES_DATABASE_URL,
    serverDbSteps[providerTestIndex].env.DATABASE_URL,
    'the Postgres contract job must explicitly identify its disposable provider-test database',
  );
});
test('the server DB contract admits default and explicit selection or a successful Gate request', () => {
  const job = loadWorkflow('tests.yml').jobs['server-db-contract'];
  const install = job.steps.find(step => step.uses === './.github/actions/install-pnpm-dependencies');
  const artifact = install.with['prepared-artifact'].replaceAll('needs.gate-prepare', "needs['gate-prepare']");
  const condition = job.if.replaceAll('needs.gate-prepare', "needs['gate-prepare']");
  for (const [selectExplicitly, selectDb, result, gateRequestsDb, expected] of [
    [false, false, 'skipped', false, true],
    [true, true, 'skipped', false, true],
    [true, false, 'skipped', false, false],
    [true, false, 'success', true, true],
    [true, false, 'success', false, false],
    [true, false, 'failure', true, false],
  ]) {
    const inputs = { select_jobs_explicitly: selectExplicitly, run_server_db_contract: selectDb };
    const needs = { 'gate-prepare': { result, outputs: { server_db_contract: String(gateRequestsDb) } } };
    assert.equal(evaluate(condition, inputs, needs), expected, JSON.stringify({ inputs, needs }));
    if (expected) assert.equal(evaluate(artifact, inputs, needs), result === 'success' ? 'gate-prepared-workspace' : '');
  }
});

test('prepared hotfix branches receive canonical push CI', () => {
  assert.ok(loadWorkflow('tests.yml').on.push.branches.includes('hotfix/**'));
});
