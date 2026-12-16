import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import YAML from 'yaml';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '..', '..');

async function loadWorkflow(name) {
  return readFile(join(repoRoot, '.github', 'workflows', name), 'utf8');
}

test('server graph build is reusable and leaves channel refs to their existing deploy owner', async () => {
  const raw = await loadWorkflow('release-build-server.yml');

  assert.equal(YAML.parse(raw).on.workflow_dispatch, undefined);
  assert.match(raw, /workflow_call:/);

  assert.doesNotMatch(raw, /deploy\//, 'server runtime publish must not push deploy/* branches');
  assert.doesNotMatch(raw, /Promote source ref to deploy branch/i);
});


test('publish-server-runtime installs target-native packages on each native candidate runner', async () => {
  const raw = await loadWorkflow('release-build-server.yml');
  const parsed = YAML.parse(raw);
  const install = parsed.jobs.build_native.steps.find((step) => step.name === 'Install dependencies');

  assert.doesNotMatch(install.with.args, /(?:^|\s)--ignore-platform(?:\s|$)/);
  assert.equal(install.with['cross-target-optionals'], 'true');
  assert.equal(parsed.jobs.build_native.strategy.matrix.include.length, 5);
});
