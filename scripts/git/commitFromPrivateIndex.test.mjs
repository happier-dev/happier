import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs, { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { row } from '../landed/check.mjs';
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
  execFileSync('git', ['commit', '--quiet', '-m', 'start'], { cwd: a.root, env: { ...process.env, GIT_COMMITTER_DATE: '2026-01-01T00:00:00Z' } });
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

test('a landing names the new type errors that its Lane has open in product code', t => {
  const { a } = setup(t, { 'one.txt': 'one\n' });
  const said = [];
  t.mock.method(console, 'error', line => said.push(line));
  const change = text => { a.write('one.txt', text); a.land(['one.txt']); return said.splice(0).join('\n'); };
  assert.doesNotMatch(change('no list yet\n'), /type error/u);
  a.write('.project/tmp/P03-ASSESS-1223/LANDED-types.txt', [
    ['src/mine.ts', 'TEST', true], ['src/old.ts', 'TEST', false], ['src/theirs.ts', 'OTHERS', true], ['src/a.test.ts', 'TEST', true],
  ].map(([file, lane, known]) => `${row({ file, text: `${file}(1): TS1: Wrong.`, known, by: { sha: 'abc', subject: 'fix: a', why: 'changed this file', lane } })}\n`).join(''));
  const told = change('changed\n');
  assert.match(told, /src\/mine\.ts\(1\): TS1: Wrong\. <- abc fix: a/u);
  assert.doesNotMatch(told, /old\.ts|theirs\.ts|a\.test\.ts/u);
});

test('a landing names the unedited tests that import what it landed, nearest first, with the command that runs them', t => {
  const importing = (from, runner = 'vitest') => `import { test } from '${runner}';\nimport { one } from '${from}';\n`;
  const { a } = setup(t, {
    'apps/ui/vitest.config.ts': '', 'apps/ui/sources/a/one.ts': 'export const one = 1;\n', 'apps/ui/sources/a/index.ts': 'export const one = 1;\n', 'apps/ui/sources/alone.ts': 'export const one = 1;\n',
    'apps/ui/sources/z/far.test.tsx': importing('@/a/one'), 'apps/ui/sources/a/near.test.ts': importing('./one'),
    'apps/ui/sources/a/edited.test.ts': importing('./one'), 'apps/ui/sources/b/one.test.ts': importing('./one'), 'apps/ui/sources/b/one.ts': 'export const one = 1;\n',
    'apps/ui/sources/a/one.integration.test.ts': importing('./one'), 'apps/ui/sources/a/one.dbcontract.spec.ts': importing('./one'), 'apps/ui/sources/y/folder.spec.ts': importing('../a'),
    'packages/kit/src/kit.ts': 'export const one = 1;\n', 'packages/kit/src/kit.test.ts': importing('./kit.js'),
    'scripts/tool.mjs': 'export const one = 1;\n', 'scripts/tool.test.mjs': importing('./tool.mjs', 'node:test'),
  });
  const said = [];
  t.mock.method(console, 'error', line => said.push(line));
  const change = (...paths) => { for (const path of paths) a.write(path, `${a.read(path)}// changed\n`); a.land(paths); return said.splice(0).slice(1).join('\n'); };
  assert.equal(change('apps/ui/sources/alone.ts'), '');
  assert.equal(change('apps/ui/sources/a/one.ts', 'apps/ui/sources/a/edited.test.ts'), `2 test file(s) import what you landed and weren't part of it:
  apps/stack/bin/hstack-exec --cwd=apps/ui -- pnpm exec vitest run sources/a/near.test.ts sources/z/far.test.tsx`);
  assert.equal(change('apps/ui/sources/a/index.ts', 'packages/kit/src/kit.ts', 'scripts/tool.mjs'), `3 test file(s) import what you landed and weren't part of it:
  apps/stack/bin/hstack-exec --cwd=packages/kit -- pnpm exec vitest run --config ../../vitest.config.ts src/kit.test.ts
  apps/stack/bin/hstack-exec -- node --test scripts/tool.test.mjs
  apps/stack/bin/hstack-exec --cwd=apps/ui -- pnpm exec vitest run sources/y/folder.spec.ts`);
  const many = Array.from({ length: 11 }, (_, i) => `apps/ui/sources/z/many${i + 10}.test.ts`);
  for (const path of many) a.write(path, importing('../alone'));
  a.land(many);
  said.length = 0;
  const told = change('apps/ui/sources/alone.ts');
  assert.match(told, /^11 test file\(s\).*The 10 nearest, and 1 more:/u);
  assert.equal(told.match(/many/gu).length, 10);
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

test('a name that a landing and a draft both added is not in the open file twice', t => {
  const start = "import { one } from './one.js';\n\nimport { two } from './two.js';\n\n" + numbered.replaceAll('line', '// line');
  const { a, b } = setup(t, { 'import.ts': start, 'declared.ts': start });
  const said = [];
  t.mock.method(console, 'error', line => said.push(line));
  const open = "import { hex, bytes } from './hex.js';\n" + start;
  a.write('import.ts', open);
  const draft = start.replace('// line 5\n', '// line 5\nexport const mine = 1;\nfunction same() {}\n');
  a.write('declared.ts', draft);
  b.write('import.ts', start.replace("'./two.js';\n", "'./two.js';\nimport { hex, text } from './hex.js';\n").replace('// line 20\n', '// line 20\nhex(text);\n'));
  b.write('declared.ts', start.replace('// line 25\n', '// line 25\nfunction same() {}\nexport const landed = 1;\n'));
  b.land(['import.ts', 'declared.ts']);
  catchUp(a.root);
  assert.equal(a.read('import.ts'), open.replace("'./two.js';\n", "'./two.js';\nimport { text } from './hex.js';\n").replace('// line 20\n', '// line 20\nhex(text);\n'));
  // Two whole declarations may differ, so their author decides; the open file stays as it was and is named.
  assert.equal(a.read('declared.ts'), draft);
  assert.match(said.join('\n'), /declared\.ts: does not export landed yet/u);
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
  a.land(['file.txt'], { merged: [`file.txt@${a.git('rev-parse', 'HEAD').trim()}`] });
  assert.equal(landed('file.txt'), a.read('file.txt'));
  a.write('file.txt', a.read('file.txt') + 'more\n');
  a.land(['file.txt']);
});

test('a held file still takes what lands at its other lines, and stays held for the clash', t => {
  const { a, b, landed } = setup(t, { 'file.txt': numbered });
  const theirs = numbered.replace('line 5\n', 'line 5 from b\n');
  const draft = numbered.replace('line 5\n', 'line 5 from a\n');
  a.write('file.txt', draft);
  b.write('file.txt', theirs);
  b.land(['file.txt']);
  catchUp(a.root);
  assert.equal(a.read('file.txt'), draft);
  const change = text => text.replace('line 15\n', 'line 15 landed\n').replace('line 25\n', 'line 25\nadded\n');
  b.write('file.txt', theirs.replace('line 15\n', 'line 15 landed\n'));
  b.land(['file.txt']);
  b.write('file.txt', change(theirs));
  b.land(['file.txt']);
  catchUp(a.root);
  assert.equal(a.read('file.txt'), change(draft));
  // Line 5 from b is still missing here, so landing this file must not take it away.
  assert.throws(() => a.land(['file.txt']), /--merged/u);
  b.write('file.txt', change(theirs).replace('line 5 from b\n', 'line 5 from b again\n'));
  b.land(['file.txt']);
  catchUp(a.root);
  assert.equal(a.read('file.txt'), change(draft));
  assert.throws(() => a.land(['file.txt']), /--merged/u);
  assert.equal(landed('file.txt'), b.read('file.txt'));
});

test('a held file that its author made equal to v0.3 again follows v0.3 and takes patches', t => {
  const { a, b, landed } = setup(t, { 'file.txt': numbered, 'other.txt': 'other\n' });
  a.write('file.txt', numbered.replace('line 5\n', 'line 5 from a\n'));
  const theirs = numbered.replace('line 5\n', 'line 5 from b\n');
  b.write('file.txt', theirs);
  b.land(['file.txt']);
  a.write('other.txt', 'other changed\n');
  a.land(['other.txt']);
  a.write('file.txt', theirs);
  const patched = theirs.replace('line 5 from b\n', 'line 5 patched\n');
  a.write('file.txt', patched);
  a.git('diff', '--output=../next.patch', '--', 'file.txt');
  a.write('file.txt', theirs);
  a.land([], { patchFile: join(a.root, '../next.patch') });
  assert.equal(landed('file.txt'), patched);
  assert.equal(a.read('file.txt'), patched);
});

test('a clash in a file that only a script writes takes the landed version, a file people edit keeps the draft', t => {
  const made = 'apps/cli/assets/bundled-plugin-manifests/example.json';
  const edited = 'packages/protocol/package.json';
  const { a, b } = setup(t, { [made]: '{"v":1}\n', [edited]: '{"v":1}\n', 'other.txt': 'other\n' });
  a.write(made, '{"v":"an older build"}\n');
  a.write(edited, '{"v":"draft"}\n');
  b.write(made, '{"v":2}\n');
  b.write(edited, '{"v":2}\n');
  b.land([made, edited]);
  a.write('other.txt', 'other changed\n');
  a.land(['other.txt']);
  assert.equal(a.read(made), '{"v":2}\n');
  assert.equal(a.read(edited), '{"v":"draft"}\n');
  // A clash kept from before is settled too, also when nothing new has landed.
  a.write(made, '{"v":"an older build"}\n');
  const holds = join(a.root, '.git/p03-checkout-holds');
  mkdirSync(holds, { recursive: true });
  const hold = join(holds, createHash('sha256').update(made).digest('hex'));
  writeFileSync(hold, JSON.stringify({ path: made, from: a.git('rev-list', '--max-parents=0', 'HEAD').trim(), to: 'HEAD' }));
  catchUp(a.root);
  assert.equal(a.read(made), '{"v":2}\n');
  assert.equal(existsSync(hold), false);
  assert.equal(a.read(edited), '{"v":"draft"}\n');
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

/** Runs `action` once, right after (or instead of) the first call of a file function whose arguments match. */
function interrupt(t, name, matches, action) {
  const real = fs[name];
  let hit = false;
  const restore = () => { fs[name] = real; syncBuiltinESMExports(); };
  t.after(restore);
  fs[name] = (...args) => {
    if (hit || !matches(...args.map(String))) return real(...args);
    hit = true;
    if (action.before) return action.before();
    const result = real(...args);
    action.after();
    return result;
  };
  syncBuiltinESMExports();
  return () => { restore(); assert.equal(hit, true); };
}
const aside = name => (from, to) => to.includes('p03-swap') && from.endsWith(`/${name}`);

/** Puts a `git` first in PATH that saves a file when the checkout is about to move on. */
function lateSave(t, dir, command) {
  const real = execFileSync('which', ['git'], { encoding: 'utf8' }).trim();
  const bin = join(dir, 'bin');
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, 'git'), `#!/bin/sh
if [ "$1" = checkout-index ] && [ ! -e '${dir}/saved' ]; then : > '${dir}/saved'; ${command}; fi
exec '${real}' "$@"
`, { mode: 0o755 });
  const path = process.env.PATH;
  process.env.PATH = `${bin}:${path}`;
  t.after(() => { process.env.PATH = path; });
}

for (const how of ['by rename', 'in place']) {
  for (const moves of ['landing', 'catch-up']) {
    test(`a file saved ${how} in the middle of a ${moves} keeps that edit and gets the landed one`, t => {
      const { dir, a, b } = setup(t, { 'file.txt': numbered, 'gone.txt': 'gone\n', 'mine.txt': 'mine\n' });
      b.write('file.txt', numbered.replace('line 5\n', 'line 5 from b\n'));
      rmSync(join(b.root, 'gone.txt'));
      b.write('fresh.txt', 'from b\n');
      b.land(['file.txt', 'gone.txt', 'fresh.txt']);
      a.write('mine.txt', 'mine changed\n');
      writeFileSync(join(dir, 'late'), numbered.replace('line 25\n', 'line 25 late\n'));
      const save = how === 'by rename' ? `mv '${dir}/late' '${a.root}/file.txt'` : `cat '${dir}/late' > '${a.root}/file.txt'`;
      lateSave(t, dir, `${save}; echo late > '${a.root}/gone.txt'; echo mine > '${a.root}/fresh.txt'`);
      if (moves === 'landing') a.land(['mine.txt']); else catchUp(a.root);
      assert.equal(existsSync(join(dir, 'saved')), true);
      assert.equal(a.read('file.txt'), numbered.replace('line 5\n', 'line 5 from b\n').replace('line 25\n', 'line 25 late\n'));
      assert.equal(a.read('gone.txt'), 'late\n');
      assert.equal(a.read('fresh.txt'), 'mine\n');
      assert.throws(() => a.land(['gone.txt']), /also changed/u);
      assert.throws(() => a.land(['fresh.txt']), /also changed/u);
    });
  }
}

test('a file saved while its old version lies aside is not written over', t => {
  const { a, b } = setup(t, { 'file.txt': numbered, 'twice.txt': 'x\n' });
  const late = numbered.replace('line 25\n', 'line 25 late\n');
  const landed = numbered.replace('line 5\n', 'line 5 from b\n');
  b.write('file.txt', landed);
  b.land(['file.txt']);
  let done = interrupt(t, 'renameSync', aside('file.txt'), { after: () => a.write('file.txt', late) });
  catchUp(a.root);
  done();
  assert.equal(a.read('file.txt'), landed.replace('line 25\n', 'line 25 late\n'));
  // Saved before the move and again after it: both versions stay.
  b.write('twice.txt', 'from b\n');
  b.land(['twice.txt']);
  done = interrupt(t, 'renameSync', aside('twice.txt'), { before: () => {
    a.write('twice.txt', 'first\n');
    mkdirSync(join(a.root, '.git/p03-swap/old'), { recursive: true });
    renameSync(join(a.root, 'twice.txt'), join(a.root, '.git/p03-swap/old/twice.txt'));
    a.write('twice.txt', 'second\n');
  } });
  catchUp(a.root);
  done();
  assert.equal(a.read('twice.txt'), 'second\n');
  assert.equal(a.read('twice.txt.saved-1'), 'first\n');
});

test('an interruption loses no file: the next run puts it back and moves on', t => {
  const { a, b } = setup(t, { 'one.txt': numbered, 'two.txt': 'two\n', 'gone.txt': 'gone\n' });
  const landed = numbered.replace('line 5\n', 'line 5 from b\n');
  b.write('one.txt', landed);
  b.write('two.txt', 'two from b\n');
  rmSync(join(b.root, 'gone.txt'));
  b.land(['one.txt', 'two.txt', 'gone.txt']);
  a.write('one.txt', `${numbered}open\n`);
  for (const name of ['gone.txt', 'one.txt', 'two.txt']) {
    const crash = () => { throw new Error('crash'); };
    const done = interrupt(t, 'renameSync', aside(name), { after: crash });
    assert.throws(() => catchUp(a.root), /crash/u);
    done();
    assert.equal(existsSync(join(a.root, name)), false);
  }
  catchUp(a.root);
  assert.equal(a.read('one.txt'), `${landed}open\n`);
  assert.equal(a.git('status', '--short'), ' M one.txt\n');
  assert.equal(existsSync(join(a.root, '.git/p03-swap')), false);
  assert.deepEqual(readdirSync(a.root).sort(), ['.git', 'one.txt', 'two.txt']);
});

test('a linked landing leaves the interrupted draft for the following checkout', t => {
  const { dir, a, b } = setup(t, { 'one.txt': numbered, 'two.txt': 'two\n' });
  const linked = join(dir, 'linked');
  a.git('worktree', 'add', '--quiet', '--detach', linked, 'HEAD');
  const landed = numbered.replace('line 5\n', 'line 5 from b\n');
  b.write('one.txt', landed);
  b.land(['one.txt']);
  const draft = `${numbered}open\n`;
  a.write('one.txt', draft);
  const done = interrupt(t, 'renameSync', aside('one.txt'), { after: () => { throw new Error('crash'); } });
  assert.throws(() => catchUp(a.root), /crash/u);
  done();

  const saved = join(a.root, '.git/p03-swap/old/one.txt');
  assert.equal(readFileSync(saved, 'utf8'), draft);
  const messageFile = join(dir, 'message');
  writeFileSync(join(linked, 'two.txt'), 'two from linked\n');
  land({ cwd: linked, paths: ['two.txt'], messageFile, dry: true });
  assert.equal(existsSync(join(linked, 'one.txt.saved-1')), false, 'the draft never enters the linked checkout');
  assert.equal(readFileSync(saved, 'utf8'), draft, 'the owner still has its swap to recover');

  catchUp(a.root);
  assert.equal(a.read('one.txt'), `${landed}open\n`);
  assert.equal(existsSync(join(a.root, '.git/p03-swap')), false);
});

test('a linked landing starts from its own version when the following checkout holds a draft', t => {
  const { dir, a, b } = setup(t, { 'one.txt': numbered });
  b.write('one.txt', numbered.replace('line 5\n', 'line 5 from b\n'));
  b.land(['one.txt']);
  const draft = numbered.replace('line 5\n', 'line 5 from a\n');
  a.write('one.txt', draft);
  catchUp(a.root);
  assert.throws(() => a.land(['one.txt']), /--merged/u);

  const linked = join(dir, 'linked');
  a.git('worktree', 'add', '--quiet', '--detach', linked, 'HEAD');
  const change = numbered.replace('line 5\n', 'line 5 from b, edited in linked\n');
  writeFileSync(join(linked, 'one.txt'), change);
  const commit = land({ cwd: linked, paths: ['one.txt'], messageFile: join(dir, 'message'), dry: true });
  assert.equal(a.git('show', `${commit}:one.txt`), change);
  assert.equal(a.read('one.txt'), draft);
  assert.throws(() => a.land(['one.txt']), /--merged/u);
});

test('a folder becomes a file, a file a folder, and a link a folder', t => {
  const { a, b } = setup(t, { 'dir/deep/x.txt': 'x\n', 'plain': 'p\n', 'real/y.txt': 'y\n' });
  fs.symlinkSync('real', join(b.root, 'link'));
  b.land(['link']);
  catchUp(a.root);
  assert.equal(a.read('link/y.txt'), 'y\n');
  rmSync(join(b.root, 'dir'), { recursive: true });
  rmSync(join(b.root, 'plain'));
  rmSync(join(b.root, 'link'));
  b.write('dir', 'file now\n');
  b.write('plain/z.txt', 'z\n');
  b.write('link/y.txt', 'own y\n');
  b.git('add', '-A');
  b.git('diff', '--cached', '--no-renames', '--output=../moves.patch');
  b.land([], { patchFile: join(b.root, '../moves.patch') });
  // A folder with somebody's own file in it stays.
  a.write('dir/mine.txt', 'mine\n');
  catchUp(a.root);
  assert.equal(a.read('dir/mine.txt'), 'mine\n');
  assert.equal(a.read('plain/z.txt'), 'z\n');
  assert.equal(a.read('link/y.txt'), 'own y\n');
  assert.equal(a.read('real/y.txt'), 'y\n');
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

test('refuses a second patch instead of leaving the first one out', t => {
  const { dir, a } = setup(t, { 'file.txt': 'x\n' });
  assert.throws(() => execFileSync(process.execPath, [tool, '--message-file', join(dir, 'none'), '--patch-file', 'one.patch', '--patch-file', 'two.patch'], { cwd: a.root, stdio: 'pipe' }), /Usage/u);
});

/** What `git diff HEAD` gives for older copies of files: also the reverse of all that landed since. */
function stalePatch(checkout, start, own, paths = []) {
  const env = { ...process.env, GIT_INDEX_FILE: join(checkout.root, '../stale-index') };
  const git = (args, input) => execFileSync('git', args, { cwd: checkout.root, env, input, encoding: 'utf8' });
  git(['read-tree', start]);
  for (const [path, text] of Object.entries(own)) {
    git(['update-index', '--add', '--cacheinfo', `100644,${git(['hash-object', '-w', '--stdin'], text).trim()},${path}`]);
  }
  const file = join(checkout.root, '../stale.patch');
  writeFileSync(file, git(['diff', '--cached', '--binary', 'HEAD', '--', ...paths]));
  return file;
}
const others = { message: 'fix: theirs\n\nLane: OTHERS\n' };

test('refuses a patch made from an older tree, and shows whose lines it would undo', t => {
  const { a, b, landed } = setup(t, { 'mine.txt': numbered, 'theirs.txt': numbered, 'added.txt': numbered, 'gone.txt': 'gone\n', 'image.bin': 'a\0a' });
  const start = a.git('rev-parse', 'HEAD').trim();
  const theirs = numbered.replace('line 7\n', 'line 7 landed\n');
  b.write('theirs.txt', theirs);
  b.write('added.txt', numbered.replace('line 7\n', 'line 7\nonly added\n'));
  b.write('image.bin', 'b\0b');
  b.write('new.txt', 'new\n');
  rmSync(join(b.root, 'gone.txt'));
  const first = b.land(['theirs.txt', 'added.txt', 'image.bin', 'new.txt', 'gone.txt'], others);
  // A later landing in the same file must not hide the earlier one.
  b.write('theirs.txt', theirs.replace('line 12\n', 'line 12 later\n'));
  const tip = b.land(['theirs.txt'], others);
  catchUp(a.root);
  const mine = numbered.replace('line 2\n', 'line 2 mine\n');
  const own = { 'mine.txt': mine, 'added.txt': numbered.replace('line 20\n', 'line 20 mine\n') };
  assert.throws(() => a.land([], { patchFile: stalePatch(a, start, own) }), error => {
    for (const name of ['theirs.txt', 'added.txt', 'image.bin', 'new.txt', 'gone.txt']) assert.match(error.message, new RegExp(`^  ${name}$`, 'mu'));
    assert.doesNotMatch(error.message, /mine\.txt/u);
    for (const part of [first.slice(0, 7), tip.slice(0, 7), 'OTHERS', 'lost: +line 7 landed$', 'back: +line 7$', 'lost: +only added$']) assert.match(error.message, new RegExp(part, 'mu'));
    return true;
  });
  assert.equal(b.git('ls-remote', 'origin', 'refs/heads/v0.3').split('\t')[0], tip);
  a.land([], { patchFile: stalePatch(a, 'HEAD', { 'mine.txt': mine }) });
  assert.equal(landed('mine.txt'), mine);
  assert.equal(landed('theirs.txt'), theirs.replace('line 12\n', 'line 12 later\n'));
});

test('refuses a named file that somebody wrote over with an older copy', t => {
  const { a, b, landed } = setup(t, { 'file.txt': numbered });
  const theirs = numbered.replace('line 7\n', 'line 7 landed\n');
  b.write('file.txt', theirs);
  b.land(['file.txt'], others);
  catchUp(a.root);
  const stale = numbered.replace('line 20\n', 'line 20 mine\n');
  a.write('file.txt', stale);
  assert.throws(() => a.land(['file.txt']), /line 7 landed/u);
  assert.equal(landed('file.txt'), theirs);
  a.land(['file.txt'], { merged: [`file.txt@${a.git('rev-parse', 'HEAD').trim()}`] });
  assert.equal(landed('file.txt'), stale);
});

test('--merged covers only what had landed when the author merged', t => {
  const { a, b, landed } = setup(t, { 'file.txt': numbered });
  b.write('file.txt', numbered.replace('line 7\n', 'line 7 landed\n'));
  const seen = b.land(['file.txt'], others);
  a.write('file.txt', numbered.replace('line 7\n', 'line 7 mine\n'));
  assert.throws(() => a.land(['file.txt']), new RegExp(`--merged <file>@${seen.slice(0, 11)}`, 'u'));
  // The author puts both in the file. Meanwhile somebody else lands in it.
  const both = numbered.replace('line 7\n', 'line 7 landed, and mine\n');
  a.write('file.txt', both);
  b.write('file.txt', b.read('file.txt').replace('line 20\n', 'line 20 later\n'));
  b.land(['file.txt'], others);
  a.git('fetch', '--quiet');
  assert.throws(() => a.land(['file.txt'], { merged: ['file.txt'] }), /--merged file\.txt@<commit>/u);
  a.land(['file.txt'], { merged: [`file.txt@${seen}`] });
  const all = both.replace('line 20\n', 'line 20 later\n');
  assert.equal(landed('file.txt'), all);
  assert.equal(a.read('file.txt'), all);
  assert.equal(a.git('status', '--short'), '');
  // The same for a patch: it may take back what the author has seen, and nothing newer.
  catchUp(b.root);
  b.write('file.txt', all.replace('line 25\n', 'line 25 newest\n'));
  b.land(['file.txt'], others);
  catchUp(a.root);
  const patchFile = stalePatch(a, 'HEAD', { 'file.txt': numbered });
  assert.throws(() => a.land([], { patchFile, merged: [`file.txt@${seen}`] }), new RegExp(`git diff ${seen.slice(0, 11)} `, 'u'));
  a.land([], { patchFile, merged: [`file.txt@${a.git('rev-parse', 'HEAD').trim()}`] });
  assert.equal(landed('file.txt'), numbered);
});

test('a dry run waits for no landing, and asks Git no more often when more has landed', t => {
  const { dir, a, b } = setup(t, { 'file.txt': numbered });
  const lock = spawn('flock', [join(a.root, '.git/p03-commit-partial.lock'), 'sleep', '30'], { stdio: 'ignore', detached: true });
  t.after(() => process.kill(-lock.pid));
  while (!existsSync(join(a.root, '.git/p03-commit-partial.lock'))) execFileSync('sleep', ['0.05']);
  writeFileSync(join(dir, 'message'), 'fix: change\n\nLane: TEST\n');
  const calls = landings => {
    for (let i = 0; i < landings; i += 1) { b.write('file.txt', `${b.read('file.txt')}more\n`); b.land(['file.txt'], others); }
    a.git('fetch', '--quiet');
    const seen = a.git('rev-parse', 'origin/v0.3').trim();
    a.write('file.txt', `first\n${b.read('file.txt')}`);
    const trace = join(dir, `trace-${landings}`);
    execFileSync(process.execPath, [tool, '--message-file', join(dir, 'message'), '--dry-run', '--merged', `file.txt@${seen}`, '--', 'file.txt'],
      { cwd: a.root, timeout: 20_000, stdio: 'pipe', env: { ...process.env, GIT_TRACE2_EVENT: trace } });
    return readFileSync(trace, 'utf8').split('"event":"start"').length;
  };
  assert.equal(calls(1), calls(4));
});

test('lands changes of lines others landed, and lets a Lane take back its own', t => {
  const { a, b, landed } = setup(t, { 'file.txt': numbered });
  const theirs = numbered.replace('line 7\n', 'line 7 landed\nand more\n');
  b.write('file.txt', theirs);
  b.land(['file.txt'], others);
  catchUp(a.root);
  const edited = theirs.replace('line 7 landed\n', 'line 7 again\n').replace('and more\n', '');
  a.write('file.txt', edited);
  a.land(['file.txt']);
  assert.equal(landed('file.txt'), edited);
  a.write('file.txt', theirs);
  a.land(['file.txt']);
  assert.equal(landed('file.txt'), theirs);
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
  refuses('src/a.ts.rej', '--- src/a.ts\n', /a\.ts\.rej: left behind by patch/u);
  a.write('apps/ui/sources/a.ts', 'export const a = 1;\n');
  a.land(['apps/ui/sources/a.ts']);
  const usesApp = "import { a } from '../../ui/sources/a';\n";
  refuses('apps/server/sources/one.integration.spec.ts', usesApp, /one\.integration\.spec\.ts: a Server test .* that imports App code needs \.composed\./u);
  a.write('apps/server/sources/one.composed.integration.spec.ts', usesApp);
  a.land(['apps/server/sources/one.composed.integration.spec.ts']);
  const helperUsesApp = "await import('../../../apps/ui/sources/a');\n";
  refuses('apps/cli/src/harness.testkit.ts', helperUsesApp, /harness\.testkit\.ts: .* that imports App code needs \.composed\./u);
  a.write('apps/cli/src/harness.composed.testkit.ts', helperUsesApp);
  a.land(['apps/cli/src/harness.composed.testkit.ts']);
  a.write('src/forgotten.ts', 'export const x = 1;\n');
  a.write('src/ignored.ts', 'export const y = 1;\n');
  refuses('src/a.ts', "import { x } from './forgotten.js';\nimport { y } from './ignored';\n", /src\/forgotten\.ts: imported by src\/a\.ts/u);
  assert.throws(() => a.land(['src']), /not the folder/u);
  assert.throws(() => a.land(['src/none.ts']), /no such file/u);
  a.land(['src/a.ts', 'src/forgotten.ts']);
  assert.equal(landed('src/forgotten.ts'), 'export const x = 1;\n');
  assert.equal(existsSync(join(a.root, 'src/key.ts')), true);
});

test('a name that a landed file imports is exported by what is landed', t => {
  const { a, landed } = setup(t, {
    'apps/server/sources/b.ts': 'export const old = 1, second = 2;\n',
    'apps/server/sources/all.ts': "export type * from './b';\nexport { old as renamed } from './b';\n",
  });
  const from = 'apps/server/sources/a.ts';
  const refuses = (text, reason) => { a.write(from, text); assert.throws(() => a.land([from]), reason); };
  a.write('apps/server/sources/b.ts', 'export const old = 1, second = 2;\nexport async function fresh() {}\n');
  refuses("import {\n  type old, // kept\n  fresh as f,\n} from './b.js';\n", /sources\/b\.ts: .*a\.ts imports fresh, which is only in the open edit/u);
  refuses("import { fresh } from '@/b';\n", /only in the open edit/u);
  refuses("export { nowhere } from './b';\n", /a\.ts: imports nowhere from .*b\.ts, which does not export it/u);
  a.write(from, "import { old, second } from './b';\nimport { followed } from './all';\n// @ts-expect-error gone\nimport type { gone } from './b';\n");
  a.land([from]);
  a.write(from, "import { fresh } from './b';\n");
  a.land([from, 'apps/server/sources/b.ts']);
  assert.match(landed(from), /fresh/u);
});

test('a name that other files still import does not go away', t => {
  const { a, landed } = setup(t, {
    'apps/ui/sources/route.ts': 'export function readRoute() {}\nexport const used = 1;\nexport const unused = 2;\n',
    'apps/ui/sources/page.tsx': "import { readRoute } from '@/route';\n",
    'apps/ui/sources/deep/other.ts': "import { used } from '../route';\n// unused\n",
    'apps/ui/sources/unrelated.ts': "import { unused, readRoute } from './somewhere';\n",
  });
  const route = 'apps/ui/sources/route.ts';
  a.write(route, 'export const used = 1;\n');
  assert.throws(() => a.land([route]), error => /page\.tsx: still imports readRoute, which this landing takes out of .*route\.ts/u.test(error.message) && !/other|unrelated/u.test(error.message));
  a.write('apps/ui/sources/page.tsx', 'export {};\n');
  a.land([route, 'apps/ui/sources/page.tsx']);
  assert.equal(landed(route), 'export const used = 1;\n');
  rmSync(join(a.root, route));
  assert.throws(() => a.land([route]), /deep\/other\.ts: still imports used/u);
  a.write('apps/ui/sources/route/index.ts', 'export const used = 1;\n');
  a.land([route, 'apps/ui/sources/route/index.ts']);
});

test('lands the message and patch read at the start, also when their files change while landing', t => {
  const { a, b, dir, landed } = setup(t, { 'one.txt': 'one\n' });
  const hook = join(dir, 'origin/hooks/pre-receive');
  const patchFile = join(dir, 'change.patch');
  // Somebody else's landing arrives first, and both files are written over meanwhile.
  execFileSync('git', ['commit', '--quiet', '--allow-empty', '-m', 'first'], { cwd: b.root });
  writeFileSync(hook, `#!/bin/sh\nrm '${hook}'\nunset GIT_QUARANTINE_PATH GIT_OBJECT_DIRECTORY GIT_ALTERNATE_OBJECT_DIRECTORIES\nprintf 'not mine\\n' | tee '${join(dir, 'message')}' > '${patchFile}'\ncd '${b.root}' && env -u GIT_DIR git push --quiet origin HEAD:v0.3\nexit 1\n`, { mode: 0o755 });
  a.write('one.txt', 'changed\n');
  writeFileSync(patchFile, a.git('diff'));
  a.land([], { patchFile, message: 'fix: mine\n' });
  assert.equal(a.git('log', '-2', '--format=%s'), 'fix: mine\nfirst\n');
  assert.equal(landed('one.txt'), 'changed\n');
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

test('a commit made in the checkout stops landings, and the refusal says how to land it', t => {
  const { dir, a, landed } = setup(t, { 'one.txt': 'one\n', 'two.txt': 'two\n' });
  a.write('one.txt', 'one changed\n');
  a.git('commit', '--quiet', '-a', '-m', 'fix: made here');
  a.write('two.txt', 'two changed\n');
  let refusal;
  assert.throws(() => a.land(['two.txt']), error => { refusal = error.message; return /not on origin \(\w{11} fix: made here\)/u.test(refusal); });
  assert.throws(() => catchUp(a.root), error => error.message === refusal);
  const patchFile = join(dir, 'PATCH');
  for (const command of refusal.split('\n').filter(line => line.startsWith('  git '))) execFileSync('sh', ['-c', command.replace('> PATCH', `> ${patchFile}`)], { cwd: a.root });
  a.land([], { patchFile });
  a.land(['two.txt']);
  assert.deepEqual([landed('one.txt'), landed('two.txt'), a.git('status', '--short')], ['one changed\n', 'two changed\n', '']);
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
