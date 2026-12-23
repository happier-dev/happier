// @happier-test-preparation source
import assert from 'node:assert/strict';
import childProcess, { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import fs from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { reconcileExactTreeCheckout } from './commitFromPrivateIndex.mjs';

async function fixture(t) {
  const repo = await fs.mkdtemp(join(tmpdir(), 'happier-exact-reconciliation-'));
  t.after(() => fs.rm(repo, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
  git('init', '-q');
  git('config', 'user.name', 'Fixture Author');
  git('config', 'user.email', 'fixture@example.invalid');
  git('config', 'core.autocrlf', 'false');
  const write = (name, value) => fs.writeFile(join(repo, name), value);
  const read = name => fs.readFile(join(repo, name), 'utf8');
  const commit = () => {
    git('add', '--all');
    git('commit', '-qm', 'test: fixture');
    return git('rev-parse', 'HEAD');
  };
  return { repo, git, write, read, commit };
}

function observeGit(t, before) {
  const exec = childProcess.execFileSync;
  let commands = 0;
  const method = t.mock.method(childProcess, 'execFileSync', (command, args, options) => {
    if (command === 'git' && args[0] === '--no-optional-locks') {
      commands++;
      before?.(args);
    }
    return exec(command, args, options);
  });
  syncBuiltinESMExports();
  t.after(() => { method.mock.restore(); syncBuiltinESMExports(); });
  return () => commands;
}

test('mixed Cloud publication installs 340 edits, 104 additions and 21 deletions in one checked apply', async t => {
  const f = await fixture(t);
  const paths = (kind, count) => Array.from({ length: count }, (_, i) => kind + i);
  const modified = paths('edit', 340);
  const added = paths('new', 104);
  const deleted = paths('remove', 21);
  const parent = () => Promise.all([...modified, ...deleted].map(name => f.write(name, 'parent\n')));
  await parent();
  f.commit();
  await Promise.all([...modified, ...added].map(name => f.write(name, 'published\n')));
  await Promise.all(deleted.map(name => fs.unlink(join(f.repo, name))));
  const commit = f.commit();
  await parent();
  await Promise.all(added.map(name => fs.unlink(join(f.repo, name))));
  let applies = 0;
  const commands = observeGit(t, args => {
    if (args.includes('apply') && args.includes('--index')) applies++;
  });
  const started = performance.now();
  await reconcileExactTreeCheckout({ repo: f.repo, commit });
  t.diagnostic(`340M/104A/21D in ${Math.round(performance.now() - started)}ms, ${commands()} Git calls, ${applies} checked applies`);
  assert.equal(f.git('diff', '--name-only', 'HEAD'), '');
  assert.equal(applies, 1);
});

test('exact checkout reconciles a batch of clean paths and preserves independently held paths', async t => {
  const f = await fixture(t);
  const names = Array.from({ length: 240 }, (_, index) => `entry-${index}.txt`);
  if (process.platform !== 'win32') names.push('tabs\t[brackets].txt', 'new\nline.txt');
  const held = ['disk.txt', 'staged.txt', 'crlf.txt'];
  await f.write('.gitattributes', 'crlf.txt text eol=crlf\n');
  await Promise.all([...names, ...held, 'deleted.txt'].map(name => f.write(name, 'parent\n')));
  f.commit();
  await Promise.all([...names, ...held, 'added.txt'].map(name => f.write(name, 'landed\n')));
  await fs.unlink(join(f.repo, 'deleted.txt'));
  const commit = f.commit();
  await Promise.all(names.map(name => f.write(name, 'parent\n')));
  await f.write('deleted.txt', 'parent\n');
  await fs.unlink(join(f.repo, 'added.txt'));
  await f.write('disk.txt', 'draft on disk\n');
  await f.write('staged.txt', 'draft in index\n');
  f.git('add', 'staged.txt');
  await f.write('staged.txt', 'parent\n');
  await f.write('crlf.txt', 'parent\r\n');
  const index = f.git('ls-files', '--stage', '-z');
  const commands = observeGit(t);
  const warnings = t.mock.method(console, 'error');

  const start = performance.now();
  await reconcileExactTreeCheckout({ repo: f.repo, commit });
  t.diagnostic(`${names.length} clean paths, ${commands()} Git calls, ${Math.round(performance.now() - start)} ms`);

  assert.deepEqual(await Promise.all(names.map(f.read)), names.map(() => 'landed\n'));
  assert.equal(await f.read('added.txt'), 'landed\n');
  await assert.rejects(f.read('deleted.txt'), { code: 'ENOENT' });
  assert.deepEqual(await Promise.all(held.map(f.read)), ['draft on disk\n', 'parent\n', 'parent\r\n']);
  assert.equal(f.git('ls-files', '--stage', '-z'), index);
  const drift = warnings.mock.calls.map(({ arguments: [line] }) => line)
    .filter(line => line.startsWith('WARNING HSTACK_COMMITTED_CHECKOUT_DRIFT '))
    .map(line => JSON.parse(line.slice(line.indexOf('{'))).path);
  assert.deepEqual(drift.sort(), held.sort());
  assert.ok(commands() < names.length, `Git process count must not grow with each regular file: ${commands()}`);
});

test('checkout flags missing landed lines in older drafts without attributing newer edits to the landing', async t => {
  const f = await fixture(t);
  const files = ['older.txt', 'newer.txt', 'present.txt'];
  for (const file of files) await f.write(file, 'original\n');
  f.commit();
  for (const file of files) await f.write(file, 'published\n');
  const commit = f.commit();
  const landedAt = Number(f.git('show', '-s', '--format=%ct', commit));
  for (const file of files) {
    await f.write(file, file === 'present.txt' ? 'published\nlocal\n' : 'draft\n');
    await fs.utimes(join(f.repo, file), landedAt, landedAt + (file === 'newer.txt' ? 10 : -10));
  }
  const warnings = t.mock.method(console, 'error');
  await reconcileExactTreeCheckout({ repo: f.repo, commit });
  const stale = warnings.mock.calls.map(({ arguments: [line] }) => line)
    .filter(line => line.startsWith('WARNING HSTACK_STALE_SHARED_CHECKOUT '))
    .map(line => JSON.parse(line.slice(line.indexOf('{'))));
  assert.deepEqual(stale, [{ commit, paths: ['older.txt'] }]);
  assert.deepEqual(await Promise.all(files.map(f.read)), ['draft\n', 'draft\n', 'published\nlocal\n']);
});

test('exact checkout rechecks HEAD before advancing a batch', async t => {
  const f = await fixture(t);
  await f.write('changed', 'parent\n');
  await f.write('other', 'parent\n');
  f.commit();
  await f.write('changed', 'landed\n');
  await f.write('other', 'landed\n');
  const commit = f.commit();
  await f.write('changed', 'newer\n');
  f.git('add', 'changed');
  const newer = f.git('commit-tree', f.git('write-tree'), '-p', commit, '-m', 'test: newer commit');
  f.git('read-tree', commit);
  await f.write('changed', 'parent\n');
  await f.write('other', 'parent\n');
  let moved = false;
  observeGit(t, args => {
    if (!moved && args.includes(commit) && args.includes('HEAD') && args.includes('diff')) {
      moved = true;
      f.git('update-ref', 'HEAD', newer, commit);
    }
  });
  const warnings = t.mock.method(console, 'error');

  await reconcileExactTreeCheckout({ repo: f.repo, commit });

  assert.ok(moved);
  assert.equal(f.git('rev-parse', 'HEAD'), newer);
  assert.equal(await f.read('changed'), 'parent\n');
  assert.equal(await f.read('other'), 'landed\n');
  assert.ok(warnings.mock.calls.some(({ arguments: [line] }) => line.includes('"path":"changed","reason":"checkout-moved"')));
});

test('exact checkout preserves an edit made after the batch snapshot', async t => {
  const f = await fixture(t);
  const names = ['changed', 'other'];
  await Promise.all(names.map(name => f.write(name, 'parent\n')));
  await f.write('deleted', 'parent\n');
  f.commit();
  await Promise.all(names.map(name => f.write(name, 'landed\n')));
  await f.write('added', 'landed\n');
  await fs.unlink(join(f.repo, 'deleted'));
  const commit = f.commit();
  await fs.unlink(join(f.repo, 'added'));
  await f.write('deleted', 'parent\n');
  await Promise.all(names.map(name => f.write(name, 'parent\n')));
  const index = f.git('ls-files', '--stage', '-z');
  let edited = false;
  observeGit(t, args => {
    if (!edited && args.includes('apply') && args.includes('--index')) {
      edited = true;
      writeFileSync(join(f.repo, 'changed'), 'draft written during reconciliation\n');
      writeFileSync(join(f.repo, 'added'), 'independent creation\n');
      writeFileSync(join(f.repo, 'deleted'), 'edited before deletion\n');
    }
  });
  const warnings = t.mock.method(console, 'error');

  await reconcileExactTreeCheckout({ repo: f.repo, commit });

  assert.ok(edited);
  assert.equal(await f.read('changed'), 'draft written during reconciliation\n');
  assert.equal(await f.read('added'), 'independent creation\n');
  assert.equal(await f.read('deleted'), 'edited before deletion\n');
  assert.equal(await f.read('other'), 'landed\n');
  assert.equal(f.git('ls-files', '--stage', '-z'), index);
  assert.ok(warnings.mock.calls.some(({ arguments: [line] }) => line.includes('"path":"changed","reason":"unproven-preimage"')));
});

test('exact checkout respects attributes added after the batch snapshot', async t => {
  const f = await fixture(t);
  const names = ['converted', 'other'];
  await Promise.all(names.map(name => f.write(name, 'parent\n')));
  f.commit();
  await Promise.all(names.map(name => f.write(name, 'landed\n')));
  const commit = f.commit();
  await Promise.all(names.map(name => f.write(name, 'parent\n')));
  let edited = false;
  observeGit(t, args => {
    if (!edited && args.includes(commit) && args.includes('HEAD') && args.includes('diff')) {
      edited = true;
      writeFileSync(join(f.repo, '.gitattributes'), 'converted text eol=crlf\n');
    }
  });
  const warnings = t.mock.method(console, 'error');

  await reconcileExactTreeCheckout({ repo: f.repo, commit });

  assert.ok(edited);
  assert.equal(await f.read('converted'), 'parent\n');
  assert.equal(await f.read('other'), 'landed\n');
  assert.ok(warnings.mock.calls.some(({ arguments: [line] }) => line.includes('"path":"converted","reason":"unproven-preimage"')));
});

test('a rolling refresh refuses to splice committed text into a different generated output', async t => {
  const f = await fixture(t);
  const api = 'packages/plugin-sdk/API.md';
  await fs.mkdir(join(f.repo, 'packages/plugin-sdk'), { recursive: true });
  const original = 'old\n1\n2\n3\n4\n5\n6\n7\nlast\n';
  await f.write(api, original);
  const base = f.commit();
  await f.write(api, original.replace('old', 'published'));
  const commit = f.commit();
  const draft = original.replace('last', 'pending');
  await f.write(api, draft);
  const warnings = t.mock.method(console, 'error');
  await reconcileExactTreeCheckout({ repo: f.repo, commit, rollingGeneratedOutputs: true });
  assert.equal(await f.read(api), draft);
  assert.ok(warnings.mock.calls.some(({ arguments: [line] }) => line.includes(api) && line.includes(base)));
});

test('a DTO refresh advances the coupled shards past an unrelated map draft and refuses a later conflicting shard', async t => {
  const f = await fixture(t);
  const projection = 'packages/plugin-sdk/src/actions';
  await fs.mkdir(join(f.repo, projection, 'dtos'), { recursive: true });
  const map = `${projection}/actionTypeMap.generated.ts`;
  const consumer = `${projection}/dtos/example.generated.ts`;
  const shapes = `${projection}/dtos/pluginActionDtoShapes.generated.ts`;
  const render = async version => {
    await f.write(shapes, `export type Shape${version} = string;\n`);
    await f.write(consumer, `export type { Shape${version} as Example } from './pluginActionDtoShapes.generated.js';\n`);
  };
  const barrel = "export type { Example } from './dtos/example.generated.js';\n";
  await f.write(map, barrel + 'export type Other = string;\n');
  await render(1);
  f.commit();
  await render(2);
  const commit = f.commit();
  await render(1);
  await f.write(map, barrel);
  const warnings = t.mock.method(console, 'error');

  await reconcileExactTreeCheckout({ repo: f.repo, commit, rollingGeneratedOutputs: true });
  assert.equal(f.git('diff', '--name-only', 'HEAD'), map);
  assert.equal(await f.read(map), barrel);

  await render(1);
  await f.write(shapes, 'export type Pending = number;\n');
  await reconcileExactTreeCheckout({ repo: f.repo, commit, rollingGeneratedOutputs: true });
  assert.equal(await f.read(shapes), 'export type Pending = number;\n');
  assert.equal(await f.read(consumer), f.git('show', commit + '^:' + consumer) + '\n');
  const base = f.git('rev-parse', commit + '^');
  assert.ok(warnings.mock.calls.some(({ arguments: [line] }) => line.includes(shapes) && line.includes(base)));
});

test('exact checkout holds SDK shards together and preserves Git file types', async t => {
  const f = await fixture(t);
  const projection = 'packages/plugin-sdk/src/actions';
  await fs.mkdir(join(f.repo, projection, 'dtos'), { recursive: true });
  const shards = [`${projection}/actionTypeMap.generated.ts`, `${projection}/dtos/example.generated.ts`];
  const ordinary = ['other', 'script'];
  const posix = process.platform !== 'win32';
  const link = join(f.repo, 'link');
  const script = join(f.repo, 'script');
  await Promise.all([...shards, ...ordinary].map(name => f.write(name, 'parent\n')));
  if (posix) {
    f.git('config', 'core.filemode', 'true');
    await fs.chmod(script, 0o644);
    await fs.symlink('old-target', link);
  }
  f.commit();
  await Promise.all([...shards, ...ordinary].map(name => f.write(name, 'landed\n')));
  if (posix) {
    await fs.chmod(script, 0o755);
    await fs.unlink(link);
    await fs.symlink('new-target', link);
  }
  const commit = f.commit();
  await Promise.all([shards[0], ...ordinary].map(name => f.write(name, 'parent\n')));
  await f.write(shards[1], 'draft shard\n');
  if (posix) {
    await fs.chmod(script, 0o644);
    await fs.unlink(link);
    await fs.symlink('old-target', link);
  }
  const warnings = t.mock.method(console, 'error');
  const index = f.git('ls-files', '--stage', '-z');

  await reconcileExactTreeCheckout({ repo: f.repo, commit });

  assert.deepEqual(await Promise.all(shards.map(f.read)), ['parent\n', 'draft shard\n']);
  assert.deepEqual(await Promise.all(ordinary.map(f.read)), ['landed\n', 'landed\n']);
  if (posix) {
    assert.equal((await fs.stat(script)).mode & 0o111, 0o111);
    assert.equal(await fs.readlink(link), 'new-target');
  }
  assert.equal(f.git('ls-files', '--stage', '-z'), index);
  const drift = warnings.mock.calls.map(({ arguments: [line] }) => line)
    .filter(line => line.startsWith('WARNING HSTACK_COMMITTED_CHECKOUT_DRIFT '))
    .map(line => JSON.parse(line.slice(line.indexOf('{'))).path);
  assert.deepEqual(drift.sort(), shards.sort());
});
