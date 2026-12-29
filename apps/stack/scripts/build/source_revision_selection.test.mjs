// @happier-test-preparation source-condition
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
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

test('a commit of v0.3 without the generated files of its plugins names them and the nearest version that has them', async t => {
  const { reportGeneratedMismatch } = await import('./source_revision_selection.mjs');
  const fixture = await createTempFixture(t);
  const repoDir = fixture.root;
  const git = async (...args) => (await promisify(execFile)('git', ['-C', repoDir, ...args])).stdout.trim();
  await git('init', '--quiet', '-b', 'v0.3');
  await git('config', 'user.email', 'test@example.invalid');
  await git('config', 'user.name', 'test');
  const manifest = plugin => `apps/cli/assets/bundled-plugin-manifests/${plugin}.json`;
  const commit = async (...files) => {
    for (const [path, text] of files) {
      await mkdir(dirname(fixture.path(path)), { recursive: true });
      await writeFile(fixture.path(path), text);
      await git('add', path);
    }
    await git('commit', '--quiet', '--allow-empty', '-m', 'change');
    const revision = await git('rev-parse', 'HEAD');
    await git('update-ref', 'refs/remotes/origin/v0.3', revision);
    return revision;
  };
  // As the check after a landing does it: the tree of a commit with its generated files, beside v0.3.
  let previous;
  const generate = async (source, ...files) => {
    await git('checkout', '--quiet', '--detach', source);
    for (const [path, text] of files) { await writeFile(fixture.path(path), text); await git('add', path); }
    const tree = await git('write-tree');
    previous = await git('commit-tree', tree, '-p', source, ...(previous ? ['-p', previous] : []), '-m', 'generated');
    await git('update-ref', 'refs/p03/generated-current', previous);
    await git('checkout', '--quiet', '--force', 'v0.3');
    return previous;
  };
  const report = async revision => {
    const said = [];
    await reportGeneratedMismatch({ repoDir, revision, log: line => said.push(line) });
    return said.join('\n');
  };

  const first = await commit(['packages/plugins/a/x', '1'], [manifest('a'), '1'], ['packages/plugins/b/x', '1'], [manifest('b'), '1']);
  const firstVersion = await generate(first);
  const changed = await commit(['packages/plugins/a/x', '2']);
  assert.match(await report(changed), new RegExp(`may have no matching generated files for a, .*older than this commit: ${firstVersion}$`, 'u'));

  const secondVersion = await generate(changed, [manifest('a'), '2']);
  assert.match(await report(changed), new RegExp(`has no matching generated files for a, .*nearest version that has them: ${secondVersion}$`, 'u'));
  // Still without them until they land, although nothing in a plugin changed since.
  const later = await commit();
  await commit(['packages/plugins/b/x', '2']);
  const landed = await commit([manifest('a'), '2'], ['other', '1']);
  const thirdVersion = await generate(landed, [manifest('b'), '2']);
  assert.match(await report(later), new RegExp(`files for a, .*${thirdVersion}$`, 'u'));
  assert.match(await report(landed), new RegExp(`files for b, .*${thirdVersion}$`, 'u'));

  const matching = await commit([manifest('b'), '2']);
  for (const revision of [first, firstVersion, thirdVersion, matching]) assert.equal(await report(revision), '');
  // A commit that is not one of v0.3 is somebody's own work.
  await writeFile(fixture.path('packages/plugins/a/x'), '3');
  await git('commit', '--quiet', '-am', 'own');
  assert.equal(await report(await git('rev-parse', 'HEAD')), '');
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
