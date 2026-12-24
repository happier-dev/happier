// @happier-test-preparation source
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { createTempFixture } from '../../testkit/core/temp_fixture.mjs';
import * as pool from './focused_worktree_pool.mjs';
import { prepareExactGateWorktree } from '../../../../../scripts/workspaces/commitPackageTypecheck.mjs';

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

test('a warm checkout keeps the built native helpers and nothing else the last run left', linux, async t => {
  const { root, repo, checkout, publish } = await fixture(t);
  const git = (...args) => execFileSync('git', args, { cwd: join(root, 'author'), encoding: 'utf8' }).trim();
  const target = { ref: git('rev-parse', 'HEAD'), tree: git('rev-parse', 'HEAD^{tree}') };
  const kept = ['apps/cli/tools/unpacked/happier-process-custody', 'apps/cli/tools/unpacked/targets/happier-process-custody.linux-x64',
    'apps/cli/.project/tmp/process-custody-publication.json', 'packages/iroh-native/native/happier-session-holder.linux-x64',
    'packages/iroh-native/native/targets/happier-session-holder.linux-x64-musl'];
  const removed = ['apps/cli/tools/unpacked/rg', 'apps/cli/.project/tmp/state.json', 'packages/iroh-native/native/index.node', 'apps/cli/dist/index.mjs'];
  const first = join(root, 'first');
  checkout(first);
  const write = path => {
    const file = join(pool.focusedSourceDirectory(first), path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, 'left by the last run');
  };
  [...kept, ...removed].forEach(write);
  assert.equal(publish(first, { dedicated: true }), true);
  const scratch = join(root, 'next');
  mkdirSync(scratch, { mode: 0o700 });
  const state = pool.focusedSourceDirectory(scratch);
  assert.equal((await prepareExactGateWorktree({ repo, state, ...target, focusedScratch: scratch, dedicated: true })).reused, true);
  assert.deepEqual([...kept, ...removed].filter(path => existsSync(join(state, path))), kept);
});

test('a warm checkout survives line-ending rules that write the same bytes', linux, async t => {
  const { root, repo, checkout, publish } = await fixture(t);
  const author = join(root, 'author');
  const git = (...args) => execFileSync('git', args, { cwd: author, encoding: 'utf8' }).trim();
  const commit = rule => {
    writeFileSync(join(author, '.gitattributes'), rule);
    git('add', '.gitattributes');
    git('-c', 'user.name=Focused Fixture', '-c', 'user.email=focused@example.invalid', 'commit', '-qm', rule);
    git('push', '-q', repo, `HEAD:refs/heads/${rule.length}`);
    return { ref: git('rev-parse', 'HEAD'), tree: git('rev-parse', 'HEAD^{tree}') };
  };
  const lf = commit('witness text eol=lf\n');
  const crlf = commit('witness text eol=crlf\n');
  checkout(join(root, 'first'));
  assert.equal(publish(join(root, 'first'), { dedicated: true }), true);
  for (const [name, target, reused] of [['same-bytes', lf, true], ['converted', crlf, false]]) {
    const scratch = join(root, name);
    mkdirSync(scratch, { mode: 0o700 });
    const state = pool.focusedSourceDirectory(scratch);
    const prepared = await prepareExactGateWorktree({ repo, state, ...target, focusedScratch: scratch, dedicated: true });
    assert.equal(prepared.reused, reused, name);
    copyFileSync(join(state, '.git', 'index'), pool.focusedSourceIndexFile(scratch));
    assert.equal(publish(scratch, { dedicated: true }), true);
  }
});
