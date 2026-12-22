// @happier-test-preparation source
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { createTempFixture } from '../../testkit/core/temp_fixture.mjs';
import * as pool from './focused_worktree_pool.mjs';

const linux = { skip: process.platform !== 'linux' };
const scope = 'happier-jobs-12-34.scope';

async function fixture(t) {
  const { root } = await createTempFixture(t, { prefix: 'focused-pool-' });
  const repo = join(root, 'git-store');
  const author = join(root, 'author');
  mkdirSync(author);
  const git = (cwd, ...args) => execFileSync('git', args, { cwd, stdio: 'pipe' });
  git(author, 'init', '-q');
  writeFileSync(join(author, 'witness'), 'original source');
  git(author, 'add', 'witness');
  git(author, '-c', 'user.name=Focused Fixture', '-c', 'user.email=focused@example.invalid', 'commit', '-qm', 'seed');
  git(root, 'clone', '-q', '--bare', author, repo);
  function checkout(scratch) {
    mkdirSync(scratch, { mode: 0o700 });
    const source = pool.focusedSourceDirectory(scratch);
    git(repo, 'clone', '-q', '--shared', repo, source);
    copyFileSync(join(source, '.git', 'index'), pool.focusedSourceIndexFile(scratch));
  }
  function publish(scratch, options) {
    writeFileSync(pool.focusedSourceScopeFile(scratch), pool.focusedScopeCompletion(scope, options));
    return pool.publishFocusedWorktree(scratch, scope);
  }
  return { root, repo, checkout, publish };
}

test('dedicated completions are invisible to generic claim and disk cleanup enumeration', linux, async t => {
  const { root, repo, checkout, publish } = await fixture(t);
  const first = join(root, 'first');
  const next = join(root, 'next');
  checkout(first);
  mkdirSync(next, { mode: 0o700 });
  assert.equal(publish(first, { dedicated: true }), true);
  assert.deepEqual(pool.focusedIdleDirectories(root), []);
  assert.equal(pool.claimFocusedWorktree(next, repo), false);
  assert.equal(pool.claimFocusedWorktree(next, repo, { dedicated: true }), true);
  assert.equal(readFileSync(join(pool.focusedSourceDirectory(next), 'witness'), 'utf8'), 'original source');
});

test('a direct run hands its prepared UI assets to the next direct run', linux, async t => {
  const { root, repo, checkout, publish } = await fixture(t);
  const first = join(root, 'first');
  checkout(first);
  const prepared = pool.focusedUiAssetPreparation(first, 'compatible-install');
  mkdirSync(prepared.directory, { mode: 0o700 });
  writeFileSync(join(prepared.directory, 'browser-module'), 'published bytes');
  assert.equal(pool.retainFocusedUiAssets(first, prepared), true);
  assert.equal(publish(first, { retainedUiAssets: true, dedicated: true }), true);

  const next = join(root, 'next');
  mkdirSync(next, { mode: 0o700 });
  assert.equal(pool.claimFocusedWorktree(next, repo, { dedicated: true }), true);
  assert.equal(readFileSync(join(pool.focusedUiAssetPreparation(next).previousDirectory, 'browser-module'), 'utf8'), 'published bytes');
});
