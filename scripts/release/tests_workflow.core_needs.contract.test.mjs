import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import YAML from 'yaml';

test('Core waits for the selected plan, its own prepared workspace and the built Home', async () => {
  const { jobs } = YAML.parse(await readFile(new URL('../../.github/workflows/tests.yml', import.meta.url), 'utf8'));
  assert.ok(jobs['journey-select'].needs.includes('gate-prepare'));
  assert.deepEqual(jobs['e2e-core'].needs, ['ci_plan', 'journey-select', 'e2e-core-prepare', 'journey-home-prepare']);
  assert.match(jobs['e2e-core'].if, /!failure\(\)/);
  assert.deepEqual(jobs['e2e-core-slow'].needs, ['ci_plan', 'e2e-core-prepare', 'journey-home-prepare']);
});
