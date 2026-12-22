// @happier-test-preparation source-condition
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { writeFile } from 'node:fs/promises';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { createTempFixture } from '../testkit/core/temp_fixture.mjs';
import { canResolveSourceRevisions } from './source_revision.mjs';

test('only committed workspace source gives a checkout revision selection authority', async t => {
  const fixture = await createTempFixture(t);
  const repoDir = fixture.root;
  const git = (...args) => promisify(execFile)('git', ['-C', repoDir, ...args]);
  await git('init', '--quiet');
  await git('config', 'user.email', 'test@example.invalid');
  await git('config', 'user.name', 'test');
  await git('commit', '--quiet', '--allow-empty', '-m', 'Session checkpoint repository');

  // Source sync writes the workspace without updating the worker's local Git history.
  await writeFile(fixture.path('pnpm-workspace.yaml'), 'packages: []\n');
  assert.equal(await canResolveSourceRevisions({ repoDir, env: {} }), false);

  await git('add', 'pnpm-workspace.yaml');
  await git('commit', '--quiet', '-m', 'Commit workspace source');
  assert.equal(await canResolveSourceRevisions({ repoDir, env: {} }), true);
  assert.equal(await canResolveSourceRevisions({ repoDir, env: { HAPPIER_STACK_SOURCE_MIRROR: '1' } }), false);
});
