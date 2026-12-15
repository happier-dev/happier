import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '..', '..');

async function loadWorkflow(name) {
  return readFile(join(repoRoot, '.github', 'workflows', name), 'utf8');
}

test('mobile reusable concurrency separates channel and deliverable lanes without canceling in-flight work', async () => {
  const parsed = parse(await loadWorkflow('build-ui-mobile-local.yml'));
  const group = String(parsed?.concurrency?.group ?? '');
  assert.equal(parsed?.concurrency?.['cancel-in-progress'], false);
  assert.match(group, /inputs\.source_ref/);
  assert.match(group, /inputs\.environment/);
  assert.match(group, /inputs\.platform/);
  assert.match(group, /inputs\.profile/);
  assert.match(group, /inputs\.action/);
  assert.doesNotMatch(group, /^build-ui-mobile-local-\$\{\{ github\.ref \}\}$/);
});
