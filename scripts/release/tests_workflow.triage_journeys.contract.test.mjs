import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import YAML from 'yaml';

test('plugin and Triage protocol changes select the browser regression lane', async () => {
  const workflow = await readFile(new URL('../../.github/workflows/tests.yml', import.meta.url), 'utf8');
  const browserJob = workflow.split(/^  ui-e2e:\n/m)[1]?.split(/^  [a-zA-Z][\w-]*:/m)[0];
  assert.ok(browserJob, 'the existing browser lane must remain reachable');
  const filters = browserJob.match(/filters: \|\n[\s\S]*?(?=\n      - name:)/)?.[0];
  assert.ok(filters, 'ordinary CI must select browser tests from changed source paths');
  for (const source of ['packages/plugins/**', 'packages/triage-protocol/**']) {
    assert.ok(filters.includes(`'${source}'`), `${source} changes must exercise the mounted plugin journeys`);
  }
});

test('browser jobs can run fixture-owned PostgreSQL alongside the SQLite Home', async () => {
  const text = await readFile(new URL('../../.github/workflows/tests.yml', import.meta.url), 'utf8');
  const checkoutSpec = await readFile(new URL(
    '../../packages/tests/suites/ui-e2e/projects.checkoutNames.offline.spec.ts', import.meta.url,
  ), 'utf8');
  assert.match(checkoutSpec, /dbProvider: 'postgres'/);

  const { jobs } = YAML.parse(text);
  for (const [job, stepName] of [
    ['journey-ui', 'Run selected UI E2E'],
    ['ui-e2e', 'Run UI E2E'],
  ]) {
    const postgres = jobs[job].services?.postgres;
    const runEnv = jobs[job].steps.find((step) => step.name === stepName)?.env;
    assert.ok(postgres?.ports.includes('5432/tcp'), job);
    assert.ok(runEnv?.HAPPIER_E2E_BUILT_HOME_DIR, job);
    assert.match(runEnv.DATABASE_URL, /job\.services\.postgres\.ports\['5432'\]/, job);
    assert.equal(runEnv.HAPPIER_DB_CONTRACT_TEMPLATE_URL, runEnv.DATABASE_URL, job);
    assert.match(runEnv.HAPPIER_DB_CONTRACT_CONTAINER_ID, /job\.services\.postgres\.id/, job);
  }
});
