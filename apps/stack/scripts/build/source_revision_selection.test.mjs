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

test('implicit shared source follows the generated cut and explicit pins keep their revision', async t => {
  const { resolveSourceRevisionIdentity } = await import('./source_revision.mjs');
  const { root: repoDir } = await createTempFixture(t);
  const git = async (...args) => (await promisify(execFile)('git', ['-C', repoDir, ...args])).stdout.trim();
  await git('init', '--quiet');
  await git('config', 'user.email', 'test@example.invalid');
  await git('config', 'user.name', 'test');
  await git('commit', '--quiet', '--allow-empty', '-m', 'Verified generated inputs');
  const generated = await git('rev-parse', 'HEAD');
  await git('update-ref', 'refs/p03/generated-current', generated);
  await git('commit', '--quiet', '--allow-empty', '-m', 'Unrendered origin');
  const origin = await git('rev-parse', 'HEAD');
  await git('update-ref', 'refs/remotes/origin/v0.3', origin);
  const logs = [];
  const options = { repoDir, generatedFallbackRef: 'refs/remotes/origin/v0.3', log: message => logs.push(message) };

  assert.equal((await resolveSourceRevisionIdentity({ repoDir })).revision, origin);
  assert.equal((await resolveSourceRevisionIdentity(options)).revision, generated);
  assert.equal((await resolveSourceRevisionIdentity({ ...options, rev: origin })).revision, origin);
  assert.equal(logs.length, 0);

  await git('update-ref', '-d', 'refs/p03/generated-current');
  assert.equal((await resolveSourceRevisionIdentity(options)).revision, origin);
  assert.match(logs.at(-1), /generated-current.*absent.*refs\/remotes\/origin\/v0\.3/u);
  assert.equal(await resolveSourceRevisionIdentity({ ...options, generatedFallbackRef: null }), null);
});
