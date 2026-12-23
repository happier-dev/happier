// @happier-test-preparation source-condition
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { mkdir, writeFile, utimes, symlink, lstat } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { join } from 'node:path';
import test from 'node:test';
import { createTempFixture } from '../../apps/stack/scripts/testkit/core/temp_fixture.mjs';
import { reclaimToolCachesMain } from './reclaimToolCaches.mjs';
import { reapHistoricalTempRoots } from '../../apps/stack/scripts/utils/dev_targets/historical_temp_roots.mjs';

const present = path => lstat(path).then(() => true, error => { if (error.code === 'ENOENT') return false; throw error; });

test('historical controller sweep reclaims individual trees while the shared container stays current', async t => {
  const { root } = await createTempFixture(t, { prefix: 'hstack-controller-retention-' });
  const temp = join(root, 'tmp'), proc = join(root, 'proc');
  await mkdir(proc);
  const tree = join(temp, 'happier-commit-tree', 'trees', 'tree-abandoned');
  await mkdir(tree, { recursive: true });
  const old = new Date(Date.now() - 49 * 3600000);
  await utimes(tree, old, old);
  await writeFile(join(temp, 'happier-commit-tree', 'report.lock'), 'current');
  const result = await reapHistoricalTempRoots(temp, proc);
  assert.equal(result.reclaimedRoots, 1);
  assert.equal(await present(tree), false);
  assert.equal(await present(join(temp, 'happier-commit-tree', 'report.lock')), true);
});

test('host maintenance expires only unused compile files and abandoned controller scratch', async t => {
  const { root } = await createTempFixture(t, { prefix: 'hstack-compile-retention-' });
  const temp = join(root, 'tmp'), cache = join(root, 'cache'), stacks = join(root, 'stacks'), cli = join(root, 'worker-cli');
  const proc = join(root, 'proc');
  await mkdir(join(proc, '42', 'fd'), { recursive: true });
  await writeFile(join(proc, '42', 'status'), `State:\tS\nUid:\t${Array(4).fill(process.getuid()).join('\t')}\n`);
  for (const name of ['environ', 'cmdline', 'maps']) await writeFile(join(proc, '42', name), '');
  await symlink(root, join(proc, '42', 'cwd'));
  // Procfs is the OS boundary: never inspect real host process environments.
  for (const name of ['readdirSync', 'readFileSync', 'readlinkSync', 'statSync', 'lstatSync', 'realpathSync', 'existsSync']) {
    const original = fs[name];
    t.mock.method(fs, name, (path, ...args) => original(typeof path === 'string' && (path === '/proc' || path.startsWith('/proc/')) ? proc + path.slice(5) : path, ...args));
  }
  syncBuiltinESMExports();
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
  const old = new Date(Date.now() - 49 * 3600000), recent = new Date();
  const file = async (parent, name, accessed = old, modified = old) => {
    await mkdir(parent, { recursive: true });
    const path = join(parent, name);
    await writeFile(path, 'reconstructible');
    await utimes(path, accessed, modified);
    return path;
  };
  const roots = [join(stacks, 'repo-dev', 'cli', 'cache', 'node-compile-cache', 'v24'),
    // Identity homes keep their own default compile cache (nodeCompileCache.ts).
    join(stacks, 'repo-dev', 'cli-identities', 'qa-a', 'cache', 'node-compile-cache', 'v24'),
    join(cli, 'cache', 'node-compile-cache', 'v24'), join(cache, `qa-node-compile-cache-${process.getuid()}`, 'v24'),
    join(temp, `tsx-${process.getuid()}`)];
  const expired = [], retained = [];
  for (const parent of roots) {
    expired.push(await file(parent, 'old'));
    retained.push(await file(parent, 'recent-read', recent), await file(parent, 'recent-write', old, recent));
  }
  const held = await file(roots[0], 'held');
  await symlink(held, join(proc, '42', 'fd', '3'));
  retained.push(held);
  const unrelated = await file(join(cli, 'servers'), 'history');
  const identityCredential = await file(join(stacks, 'repo-dev', 'cli-identities', 'qa-a'), 'access.key');
  // QA beds' regenerable identity tools follow the identity retention owner.
  const qaTools = await file(join(stacks, 'agent-qa-bed', 'cli-identities', 'retired', 'tools', 'browser-chromium'), 'payload');
  const qaHistory = await file(join(stacks, 'agent-qa-bed', 'cli-identities', 'retired', 'sessions'), 'history');
  for (const path of ['tools/browser-chromium/payload', 'sessions/history', 'tools/browser-chromium', 'tools', 'sessions', '']) {
    // Identity retention keeps homes used in the last 72 hours.
    const retired = new Date(Date.now() - 73 * 3600000);
    await utimes(join(stacks, 'agent-qa-bed', 'cli-identities', 'retired', path), retired, retired);
  }
  const foreignCache = await file(join(temp, `tsx-${process.getuid() + 1}`), 'old');
  const linked = await file(join(root, 'linked-data'), 'old');
  await symlink(join(root, 'linked-data'), join(roots[0], 'symlink'));
  const abandoned = join(temp, 'happier-commit-tree', 'trees', 'tree-abandoned');
  const live = join(temp, 'happier-commit-tree', 'trees', 'tree-live');
  const compiler = join(temp, 'happier-typescript-package-build-abandoned');
  const unrelatedTemp = join(temp, 'happier-agent-history');
  for (const path of [abandoned, live, compiler, unrelatedTemp]) {
    await file(path, 'payload');
    await utimes(path, old, old);
  }
  await symlink(join(live, 'payload'), join(proc, '42', 'fd', '4'));
  const scoped = await reclaimToolCachesMain([`--cache-root=${cache}`]);
  assert.equal(scoped.compileCaches.candidateFiles, 1, 'a cache-root override must not widen to host roots');
  assert.equal(scoped.historicalTemp, undefined);
  const environment = { HAPPIER_STACK_CANONICAL_HOME_DIR: root, HAPPIER_STACK_STORAGE_DIR: stacks,
    HAPPIER_HOME_DIR: cli, TMPDIR: temp };
  const previous = Object.fromEntries(Object.keys(environment).map(key => [key, process.env[key]]));
  for (const [key, value] of Object.entries(environment)) process.env[key] = value;
  t.after(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  });
  assert.equal((await reclaimToolCachesMain([])).compileCaches.candidateFiles, expired.length, 'default roots honor their existing environment owners');
  const args = [`--cache-root=${cache}`, `--stacks-root=${stacks}`, `--cli-home=${cli}`, `--temp-root=${temp}`];
  const dry = await reclaimToolCachesMain(args);
  assert.equal(dry.compileCaches.candidateFiles, expired.length);
  assert.equal(dry.compileCaches.removedFiles, 0);
  for (const path of [...expired, abandoned, compiler, qaTools]) assert.equal(await present(path), true);
  const applied = await reclaimToolCachesMain([...args, '--apply']);
  assert.equal(applied.compileCaches.removedFiles, expired.length);
  for (const path of [...expired, abandoned, compiler]) assert.equal(await present(path), false, path);
  assert.deepEqual(applied.qaIdentityPayloads.removed, [join(stacks, 'agent-qa-bed', 'cli-identities', 'retired', 'tools')]);
  assert.equal(await present(qaTools), false);
  for (const path of [...retained, unrelated, identityCredential, qaHistory, unrelatedTemp, linked, foreignCache, live, join(temp, 'happier-commit-tree')]) assert.equal(await present(path), true, path);
  assert.equal((await reclaimToolCachesMain([...args, '--apply'])).compileCaches.removedFiles, 0);
});
