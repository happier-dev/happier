import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { catchUp, land } from './commitFromPrivateIndex.mjs';

const tool = fileURLToPath(new URL('./commitFromPrivateIndex.mjs', import.meta.url));
const numbered = Array.from({ length: 30 }, (_, i) => `line ${i + 1}\n`).join('');

function setup(t, files) {
  const dir = mkdtempSync(join(tmpdir(), 'land-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  git(dir, 'init', '--quiet', '--bare', '-b', 'v0.3', 'origin');
  const checkout = name => {
    git(dir, 'clone', '--quiet', 'origin', name);
    const root = join(dir, name);
    git(root, 'config', 'user.name', 'A Person');
    git(root, 'config', 'user.email', 'person@example.com');
    const write = (path, text) => { mkdirSync(dirname(join(root, path)), { recursive: true }); writeFileSync(join(root, path), text); };
    return {
      root, write, git: (...args) => git(root, ...args), read: path => readFileSync(join(root, path), 'utf8'),
      land: (paths, options = {}) => {
        const messageFile = join(dir, 'message');
        writeFileSync(messageFile, options.message ?? 'fix: change\n\nLane: TEST\n');
        return land({ cwd: root, paths, messageFile, ...options });
      },
    };
  };
  const a = checkout('a');
  for (const [path, text] of Object.entries(files)) a.write(path, text);
  a.git('checkout', '--quiet', '-B', 'v0.3');
  a.git('add', '.');
  a.git('commit', '--quiet', '-m', 'start');
  a.git('push', '--quiet', 'origin', 'v0.3');
  const b = checkout('b');
  const landed = path => git(join(dir, 'origin'), 'show', `v0.3:${path}`);
  return { dir, a, b, landed };
}

test('lands only the named files, with additions and deletions, and leaves every other edit open', t => {
  const { a, landed } = setup(t, { 'one.txt': 'one\n', 'two.txt': 'two\n', 'gone.txt': 'gone\n', 'staged.txt': 'staged\n' });
  a.write('one.txt', 'one changed\n');
  a.write('two.txt', 'two changed\n');
  a.write('new/file.txt', 'new\n');
  a.write('staged.txt', 'staged changed\n');
  a.git('add', 'staged.txt');
  rmSync(join(a.root, 'gone.txt'));
  const commit = a.land(['one.txt', 'new/file.txt', 'gone.txt']);
  assert.equal(a.git('rev-parse', 'HEAD', 'origin/v0.3'), `${commit}\n${commit}\n`);
  assert.equal(landed('two.txt'), 'two\n');
  assert.equal(a.git('status', '--short'), 'M  staged.txt\n M two.txt\n');
  assert.deepEqual(a.git('show', '--format=', '--name-status', 'HEAD').trim().split('\n'), ['D\tgone.txt', 'A\tnew/file.txt', 'M\tone.txt']);
});

test('merges with changes landed elsewhere and keeps open edits in both checkouts', t => {
  const { a, b, landed } = setup(t, { 'shared.txt': numbered, 'other.txt': 'other\n', 'open.txt': numbered });
  b.write('shared.txt', numbered.replace('line 2\n', 'line 2 from b\n'));
  b.write('open.txt', numbered.replace('line 3\n', 'line 3 from b\n'));
  b.land(['shared.txt', 'open.txt']);
  a.write('shared.txt', numbered.replace('line 28\n', 'line 28 from a\n'));
  a.write('open.txt', numbered.replace('line 20\n', 'line 20 draft\n'));
  a.land(['shared.txt']);
  const both = numbered.replace('line 2\n', 'line 2 from b\n').replace('line 28\n', 'line 28 from a\n');
  assert.equal(landed('shared.txt'), both);
  assert.equal(a.read('shared.txt'), both);
  assert.equal(a.read('open.txt'), numbered.replace('line 3\n', 'line 3 from b\n').replace('line 20\n', 'line 20 draft\n'));
  assert.equal(catchUp(b.root), true);
  assert.equal(b.read('shared.txt'), both);
  assert.equal(b.git('status', '--short'), '');
});

test('never undoes a landed line: a conflicting file is kept, refused, and lands after the author merged it', t => {
  const { a, b, landed } = setup(t, { 'file.txt': numbered, 'other.txt': 'other\n' });
  b.write('file.txt', numbered.replace('line 5\n', 'line 5 from b\n'));
  b.land(['file.txt']);
  const draft = numbered.replace('line 5\n', 'line 5 from a\n');
  a.write('file.txt', draft);
  a.write('other.txt', 'other changed\n');
  assert.throws(() => a.land(['file.txt', 'other.txt']), /also changed in v0\.3[\s\S]*file\.txt/u);
  a.land(['other.txt']);
  assert.equal(a.read('file.txt'), draft);
  // HEAD now has b's line, so Git alone would show and land its removal.
  assert.throws(() => a.land(['file.txt']), /--merged/u);
  a.git('diff', '--output=../held.patch', '--', 'file.txt');
  assert.throws(() => a.land([], { patchFile: join(a.root, '../held.patch') }), /--merged/u);
  a.write('file.txt', numbered.replace('line 5\n', 'line 5 from a and b\n'));
  a.land(['file.txt'], { merged: ['file.txt'] });
  assert.equal(landed('file.txt'), a.read('file.txt'));
  a.write('file.txt', a.read('file.txt') + 'more\n');
  a.land(['file.txt']);
});

test('a landed deletion stays deleted when a draft has the removed line in another form', t => {
  for (const [change, landing] of [['one\nthree\n', 'removed'], ['one\nnew\n', 'fewer lines']]) {
    const { a, b, landed } = setup(t, { 'file.txt': 'one\ntwo\nthree\n', 'far.txt': numbered, 'other.txt': 'x\n' });
    b.write('file.txt', change);
    b.write('far.txt', numbered.replace('line 5\n', ''));
    b.land(['file.txt', 'far.txt']);
    const draft = landing === 'removed' ? 'one\ntwo EDIT\nthree\n' : 'one\nnew\ntwo EDIT\n';
    a.write('file.txt', draft);
    a.write('far.txt', `${numbered}line 31\n`);
    assert.throws(() => a.land(['file.txt']), /also changed in v0\.3/u, landing);
    catchUp(a.root);
    assert.equal(a.read('file.txt'), draft);
    assert.throws(() => a.land(['file.txt']), /--merged/u, landing);
    a.land(['far.txt']);
    assert.equal(landed('far.txt'), `${numbered.replace('line 5\n', '')}line 31\n`);
    assert.equal(landed('file.txt'), change);
  }
});

test('a patch lands part of a file and the rest stays open, also right beside it', t => {
  const { a, landed } = setup(t, { 'file.txt': numbered });
  const part = numbered.replace('line 5\n', 'line 5 mine\n');
  a.write('file.txt', part);
  a.git('diff', '--output=../part.patch');
  const all = part.replace('line 6\n', 'line 6 not yet\n').replace('line 25\n', '');
  a.write('file.txt', all);
  a.land([], { patchFile: join(a.root, '../part.patch') });
  assert.equal(landed('file.txt'), part);
  assert.equal(a.read('file.txt'), all);
  a.land(['file.txt']);
  assert.equal(landed('file.txt'), all);
});

test('an untracked file at a path that lands elsewhere keeps its bytes', t => {
  const { a, b } = setup(t, { 'file.txt': 'x\n' });
  b.write('new.txt', 'from b\n');
  b.land(['new.txt']);
  a.write('new.txt', 'from a\n');
  catchUp(a.root);
  assert.equal(a.read('new.txt'), 'from a\n');
  assert.throws(() => a.land(['new.txt']), /also changed/u);
});

test('refuses what must never land', t => {
  const migration = 'apps/server/prisma/migrations/20260101000000_first/migration.sql';
  const { a, landed } = setup(t, { [migration]: 'select 1;\n', 'src/a.ts': 'export {};\n', '.gitignore': 'ignored.ts\n' });
  const refuses = (path, text, reason, options) => {
    a.write(path, text);
    assert.throws(() => a.land([path], options), reason);
  };
  refuses(migration, 'select 2;\n', /landed migration does not change/u);
  a.write(migration, 'select 1;\n');
  refuses('.project/note.md', 'x\n', /never landed/u);
  refuses('src/key.ts', `const key = '${'gh' + 'p_'}${'a1B2'.repeat(9)}';\n`, /real key or token/u);
  refuses('src/key.ts', 'x\n', /names an AI/u, { message: 'fix: x\n\nCo-Authored-By: Claude <x@example.com>\n' });
  a.write('src/forgotten.ts', 'export const x = 1;\n');
  a.write('src/ignored.ts', 'export const y = 1;\n');
  refuses('src/a.ts', "import { x } from './forgotten.js';\nimport { y } from './ignored';\n", /src\/forgotten\.ts: imported by src\/a\.ts/u);
  assert.throws(() => a.land(['src']), /not the folder/u);
  assert.throws(() => a.land(['src/none.ts']), /no such file/u);
  a.land(['src/a.ts', 'src/forgotten.ts']);
  assert.equal(landed('src/forgotten.ts'), 'export const x = 1;\n');
  assert.equal(existsSync(join(a.root, 'src/key.ts')), true);
});

test('a new dependency lands only with its lockfile entry', t => {
  const { a } = setup(t, { 'packages/a/package.json': '{"name":"a"}\n', 'pnpm-lock.yaml': 'importers:\n\n  packages/a: {}\n\npackages:\n' });
  a.write('packages/a/package.json', '{"name":"a","dependencies":{"@x/y":"1"}}\n');
  assert.throws(() => a.land(['packages/a/package.json']), /@x\/y is missing in pnpm-lock/u);
  a.write('packages/b/package.json', '{"name":"b"}\n');
  assert.throws(() => a.land(['packages/b/package.json']), /does not know this package/u);
  a.write('pnpm-lock.yaml', "importers:\n\n  packages/a:\n    dependencies:\n      '@x/y':\n        specifier: '1'\n        version: 1.0.0\n\n  packages/b: {}\n\npackages:\n");
  a.land(['packages/a/package.json', 'packages/b/package.json', 'pnpm-lock.yaml']);
});

test('landings at the same time from two checkouts all arrive, one after the other', async t => {
  const { dir, a, b, landed } = setup(t, { 'file.txt': 'x\n' });
  writeFileSync(join(dir, 'message'), 'fix: at once\n');
  const runs = [a, b].flatMap((checkout, c) => [0, 1, 2].map(i => {
    const name = `from-${c}-${i}.txt`;
    checkout.write(name, name);
    return new Promise(resolve => {
      const child = spawn(process.execPath, [tool, '--message-file', join(dir, 'message'), '--', name], { cwd: checkout.root });
      let errors = '';
      child.stderr.on('data', data => { errors += data; });
      child.on('close', code => resolve({ name, code, errors }));
    });
  }));
  for (const { name, code, errors } of await Promise.all(runs)) {
    assert.equal(code, 0, errors);
    assert.equal(landed(name), name);
  }
});
