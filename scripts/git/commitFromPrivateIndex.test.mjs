import assert from 'node:assert/strict';
import childProcess, { execFileSync, spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { commitFromPrivateIndex, reconcileExactTreeCheckout } from './commitFromPrivateIndex.mjs';
import { BOARD_PATH, readBoardHeadings } from '../board/postBoardEntry.mjs';
import { finalizeFrozenCommit, runCommitGate } from '../workspaces/commitGate.mjs';


// The commit lock is flock(1); hosts without it (native Windows, stock macOS) run no commit wrapper and take a plain CAS.
const hasFlock = process.platform !== 'win32' && spawnSync('flock', ['--version']).error?.code !== 'ENOENT';

function fixture(t, { initialBranch } = {}) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'private-index-test-'));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const env = { ...process.env };
  delete env.GIT_INDEX_FILE;
  const git = (...args) => execFileSync('git', args, { cwd, env, encoding: 'utf8' });
  const write = (name, value) => fs.writeFileSync(path.join(cwd, name), value);
  git('init', '-q', ...(initialBranch ? ['-b', initialBranch] : []));
  git('config', 'user.name', 'Fixture Author');
  git('config', 'user.email', 'fixture@example.invalid');
  for (const name of ['changed', 'deleted', 'unrelated']) write(name, 'base\n');
  git('add', '--all');
  git('commit', '-qm', 'test: base');
  write('message', 'fix: selected packet\n');
  return { cwd, git, write, messageFile: path.join(cwd, 'message') };
}

test('a queued launcher still kicks rolling checks after a new input export lands', t => {
  const f = fixture(t);
  f.write('changed', 'after\n');
  // Simulate an atomic tooling upgrade at the module loader boundary. The
  // launcher, publication, reconciliation and compiler kick all run for real.
  const launcher = new URL('./commitFromPrivateIndex.mjs', import.meta.url).href;
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', `
    import { registerHooks } from 'node:module';
    const launcher = ${JSON.stringify(launcher)};
    const inputs = new URL('../workspaces/actionDtoCommitInputs.mjs', launcher).href;
    const compiler = new URL('../workspaces/commitPackageTypecheck.mjs', launcher).href;
    let upgraded = false;
    registerHooks({ load(url, context, next) {
      const file = next(url, context);
      if (!upgraded) return file;
      if (url === inputs) return { ...file, source: Buffer.from(file.source).toString() + '\\nexport const newInput = true;' };
      if (url === compiler) return { ...file, source: Buffer.from(file.source).toString() + "\\nimport { newInput } from './actionDtoCommitInputs.mjs';" };
      return file;
    } });
    const { commitFromPrivateIndex } = await import(launcher);
    upgraded = true;
    await commitFromPrivateIndex({ paths: ['changed'], messageFile: 'message' });
  `], { cwd: f.cwd, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(f.git('show', 'HEAD:changed'), 'after\n');
  assert.match(result.stderr, /rolling HEAD typecheck: no packages/, result.stderr);
});

test('the partial CLI replays ordered patches and whole additions and deletions as one packet', t => {
  const f = fixture(t);
  const base = f.git('rev-parse', 'HEAD').trim();
  f.write('unrelated', 'intervening commit\n');
  f.write(' owned', 'another lane\n');
  f.git('add', '--', ' owned');
  f.git('commit', '-qam', 'test: advance');
  const head = f.git('rev-parse', 'HEAD').trim();
  f.write('added', 'new\n');
  fs.unlinkSync(path.join(f.cwd, 'deleted'));
  f.write('list', 'added\ndeleted\n');
  f.write('changed', 'first\n');
  const first = f.git('diff', '--', 'changed');
  f.write('first.patch', first);
  f.write('second.patch', first.replace('-base\n+first', '-first\n+last'));
  const invoke = (list, patches, dry) => spawnSync(process.execPath, [
    fileURLToPath(new URL('./commitFromPrivateIndex.mjs', import.meta.url)), '--partial', 'message', list, ...patches,
  ], { cwd: f.cwd, encoding: 'utf8', env: { ...process.env, DRY: dry, P03_CP_PACKET_BASE: base, P03_COMMIT_KICK: 'true' } });
  f.write('foreign-list', 'changed\n');
  assert.match(invoke('foreign-list', [], '').stderr, /tracked file changed/);
  f.write('foreign-list', ' owned\n');
  assert.match(invoke('foreign-list', [], '').stderr, /tracked file  owned/);
  const reversed = invoke('list', ['second.patch', 'first.patch'], '');
  assert.equal(reversed.status, 1);
  assert.equal(f.git('rev-parse', 'HEAD').trim(), head);
  for (const dry of ['1', '']) {
    const result = invoke('list', ['first.patch', 'second.patch'], dry);
    assert.equal(result.status, 0, result.stderr);
    const [, sha, parent] = /^(?:DRY candidate|COMMITTED) (\w+) parent (\w+)$/m.exec(result.stdout);
    assert.equal(parent, head);
    assert.equal(f.git('rev-parse', 'HEAD').trim(), dry ? head : sha);
    assert.equal(f.git('show', sha + ':changed'), 'last\n');
    assert.equal(f.git('show', sha + ':unrelated'), 'intervening commit\n');
    assert.equal(f.git('show', sha + ':added'), 'new\n');
    assert.equal(f.git('ls-tree', sha, '--', 'deleted'), '');
  }
  const published = f.git('rev-parse', 'HEAD').trim();
  f.git('update-ref', '--no-deref', 'HEAD', published);
  f.write('another', 'another file\n');
  f.write('list', 'another\n');
  assert.equal(invoke('list', [], '1').status, 1);
  assert.equal(f.git('rev-parse', 'HEAD').trim(), published);
});

test('syncs additions, deletions and unusual filenames without changing other staging or disk', async (t) => {
  const f = fixture(t);
  f.write('unrelated', 'foreign staging\n');
  f.git('add', '--', 'unrelated');
  f.write('unrelated', 'foreign disk\n');
  const before = f.git('ls-files', '--stage', '-z', '--', 'unrelated');
  f.write('changed', 'selected\n');
  f.write('new [file]\tname', 'added\n');
  fs.unlinkSync(path.join(f.cwd, 'deleted'));
  const paths = ['changed', 'deleted', 'new [file]\tname'];
  await commitFromPrivateIndex({ ...f, paths });
  assert.equal(f.git('diff', '--cached', '--name-status', '--', ...paths), '');
  assert.equal(f.git('ls-files', '--stage', '-z', '--', 'unrelated'), before);
  assert.equal(fs.readFileSync(path.join(f.cwd, 'unrelated'), 'utf8'), 'foreign disk\n');
  assert.equal(fs.readFileSync(path.join(f.cwd, 'changed'), 'utf8'), 'selected\n');
  assert.equal(fs.existsSync(path.join(f.cwd, 'deleted')), false);
});

test('a private ref publication realigns only untouched index entries for the whole group', async t => {
  const f = fixture(t);
  const { withCommitLock } = await import('../workspaces/commitGate.mjs');
  f.write('intent', '');
  f.git('add', '--', 'intent');
  f.git('commit', '-qm', 'test: empty prior file');
  const base = f.git('rev-parse', 'HEAD').trim();
  const git = (...args) => execFileSync('git', args, { cwd: f.cwd, encoding: 'utf8',
    env: { ...process.env, GIT_INDEX_FILE: path.join(f.cwd, '.git', 'packet') } }).trim();
  const added = 'added [file]\tname';
  git('read-tree', base);
  f.write('changed', 'committed\n');
  f.write('unrelated', 'grouped\n');
  f.write('intent', 'committed content\n');
  f.write(added, 'new\n');
  fs.unlinkSync(path.join(f.cwd, 'deleted'));
  git('add', '--all', '--', 'changed', 'deleted', 'unrelated', 'intent', added);
  const commit = git('commit-tree', git('write-tree'), '-p', base, '-m', 'test: group');
  f.write('unrelated', 'foreign staging\n');
  f.git('add', '--', 'unrelated');
  f.write('changed', 'committed\nfollow-up disk edit\n');
  f.git('rm', '--cached', '--', 'intent');
  f.git('add', '-N', '--', 'intent');
  const foreign = f.git('ls-files', '--stage', '-z', '--', 'unrelated');
  const published = await finalizeFrozenCommit({ repo: f.cwd, candidate: commit });
  assert.equal(published.commit, commit);
  assert.equal(f.git('rev-parse', 'HEAD').trim(), commit);
  assert.equal(f.git('ls-files', '--stage', '-z', '--', 'unrelated'), foreign);
  assert.equal(f.git('diff', '--cached', '--name-status', '--', 'intent'), 'D\tintent\n');
  assert.equal(f.git('diff', '--cached', '--name-status', '--', 'changed', 'deleted', added), '');
  assert.equal(fs.readFileSync(path.join(f.cwd, 'changed'), 'utf8'), 'committed\nfollow-up disk edit\n');
});

test('an exact tree publication reconciles untouched pre-images and preserves foreign edits', async t => {
  const { finalizeCommitTypeCoherence } = await import('../workspaces/checkCommitTypeCoherence.mjs');
  const f = fixture(t);
  const base = f.git('rev-parse', 'HEAD').trim();
  const packet = (...args) => execFileSync('git', args, {
    cwd: f.cwd, encoding: 'utf8',
    env: { ...process.env, GIT_INDEX_FILE: path.join(f.cwd, '.git', 'packet') },
  }).trim();
  packet('read-tree', base);
  f.write('changed', 'committed replacement\n');
  f.write('unrelated', 'committed replacement\n');
  f.write('added', 'new\n');
  fs.unlinkSync(path.join(f.cwd, 'deleted'));
  packet('add', '--all', '--', 'changed', 'unrelated', 'added', 'deleted');
  const tree = packet('write-tree');
  f.write('changed', 'base\n');
  f.write('deleted', 'base\n');
  f.write('unrelated', 'foreign staging\n');
  f.git('add', '--', 'unrelated');
  f.write('unrelated', 'foreign disk\n');
  fs.unlinkSync(path.join(f.cwd, 'added'));
  const foreign = f.git('ls-files', '--stage', '-z', '--', 'unrelated');

  const { commit } = await finalizeCommitTypeCoherence({
    repo: f.cwd, checked: { base, tree }, message: 'fix: publish exact tree\n',
  });

  assert.equal(f.git('rev-parse', 'HEAD').trim(), commit);
  assert.equal(f.git('diff', '--name-status', '--', 'changed', 'deleted', 'added'), '');
  assert.equal(f.git('diff', '--cached', '--name-status', '--', 'changed', 'deleted', 'added'), '');
  assert.equal(fs.readFileSync(path.join(f.cwd, 'changed'), 'utf8'), 'committed replacement\n');
  assert.equal(fs.readFileSync(path.join(f.cwd, 'added'), 'utf8'), 'new\n');
  assert.equal(fs.existsSync(path.join(f.cwd, 'deleted')), false);
  assert.equal(f.git('ls-files', '--stage', '-z', '--', 'unrelated'), foreign);
  assert.equal(fs.readFileSync(path.join(f.cwd, 'unrelated'), 'utf8'), 'foreign disk\n');
});

test('the private-index CLI preserves foreign staging on a path it commits', async t => {
  const f = fixture(t);
  f.write('changed', 'foreign staging\n');
  f.git('add', '--', 'changed');
  const foreign = f.git('ls-files', '--stage', '-z', '--', 'changed');
  f.write('changed', 'selected\n');
  await commitFromPrivateIndex({ ...f, paths: ['changed'] });
  assert.equal(f.git('show', 'HEAD:changed'), 'selected\n');
  assert.equal(f.git('ls-files', '--stage', '-z', '--', 'changed'), foreign);
});

test('refuses missing local imports before landing and reports workspace imports in the exact post-commit tree', async (t) => {
  const f = fixture(t);
  fs.mkdirSync(path.join(f.cwd, 'src'));
  fs.mkdirSync(path.join(f.cwd, 'packages/widget/src'), { recursive: true });
  f.write('tsconfig.json', '{ /* JSONC */ "compilerOptions": { "baseUrl": ".", "paths": { "@/*": ["src/*"] } } }');
  f.write('packages/widget/package.json', JSON.stringify({ name: '@fixture/widget', exports: { '.': { 'happier-source': './src/index.ts', default: './dist/index.js' } } }));
  f.write('packages/widget/src/index.ts', 'export const widget = 1;');
  f.write('src/present.ts', 'export const present = 1;');
  f.write('src/producer.mjs', 'export function shipped() {}');
  f.git('add', '--', 'tsconfig.json', 'src/present.ts', 'src/producer.mjs', 'packages/widget');
  f.git('commit', '-qm', 'test: import basis');
  const before = f.git('rev-parse', 'HEAD');
  // These uncommitted producers must never satisfy the tree-only closure check.
  f.write('src/absent.ts', 'export const absent = 1;');
  f.write('src/present.ts', 'export const present = 1;\nexport const addedLater = 2;');
  f.write('src/producer.mjs', 'export function shipped() {}\nexport function unshipped() {}');
  f.write('src/consumer.ts', `import { absent } from './absent.js';
import { present, addedLater } from '@/present';
import { widget } from '@fixture/widget';
export { missing } from '@fixture/widget/missing';
const lazy = import('@/missing');
// import 'comment-only';
export const value = [absent, present, addedLater, widget, lazy];`);
  f.write('src/script.mjs', "import { shipped, unshipped } from './producer.mjs';\nshipped(); unshipped();");
  const paths = ['src/consumer.ts', 'src/script.mjs'];
  await assert.rejects(commitFromPrivateIndex({ ...f, paths }), error => {
    assert.match(error.message, /local import closure/);
    for (const expected of ['./absent.js', '@/missing', 'addedLater', 'unshipped', '@fixture/widget/missing']) {
      assert.ok(error.message.includes(expected), expected);
    }
    return true;
  });
  assert.equal(f.git('rev-parse', 'HEAD'), before);
  assert.equal(f.git('diff', '--cached', '--name-status'), '');
  f.git('add', '--', ...paths);
  const tree = f.git('write-tree').trim();
  const report = await runCommitGate({ repo: f.cwd, base: before.trim(), tree, phase: 'post-commit' });
  assert.equal(report.check, 'producer closure');
  const findings = report.findings.join('\n');
  for (const expected of ['./absent.js', '@/missing', '@fixture/widget/missing', 'addedLater', 'unshipped']) {
    assert.ok(findings.includes(expected), `report names ${expected}`);
  }
  for (const satisfied of ['comment-only', ' present ', ' shipped ', 'widget }']) assert.ok(!findings.includes(satisfied), satisfied);
  assert.equal(f.git('rev-parse', 'HEAD'), before);
});

test('refuses when a packet drops an export an unchanged importer still reads, even through a barrel', async (t) => {
  const f = fixture(t);
  fs.mkdirSync(path.join(f.cwd, 'src'));
  f.write('src/producer.ts', 'export const kept = 1;\nexport function dropped() {}\nexport interface Shape { id: string }');
  f.write('src/index.ts', "export * from './producer';");
  f.write('src/direct.ts', "import { dropped, kept } from './producer';\nexport const a = [dropped, kept];");
  f.write('src/viaBarrel.ts', "import type { Shape } from './index';\nexport type B = Shape;");
  f.git('add', '--', 'src');
  f.git('commit', '-qm', 'test: producer basis');
  const before = f.git('rev-parse', 'HEAD');
  f.write('src/producer.ts', 'export const kept = 1;');
  const paths = ['src/producer.ts'];
  await assert.rejects(commitFromPrivateIndex({ ...f, paths }), error => {
    assert.match(error.message, /local import closure/);
    assert.match(error.message, /src\/direct\.ts[^\n]*dropped/);
    assert.match(error.message, /src\/viaBarrel\.ts[^\n]*Shape/);
    return true;
  });
  assert.equal(f.git('rev-parse', 'HEAD'), before);
  f.git('add', '--', ...paths);
  const tree = f.git('write-tree').trim();
  const report = await runCommitGate({ repo: f.cwd, base: before.trim(), tree, phase: 'post-commit' });
  const findings = report.findings.join('\n');
  assert.match(findings, /src\/direct\.ts[^\n]*dropped/);
  assert.match(findings, /src\/viaBarrel\.ts[^\n]*Shape/);
  assert.doesNotMatch(findings, /\bkept\b/);
});

test('refuses removing the workspace lockfile from the exact candidate', async (t) => {
  const f = fixture(t);
  f.write('package.json', '{"name":"root"}');
  f.write('pnpm-lock.yaml', "lockfileVersion: '9.0'\n");
  f.git('add', '--', 'package.json', 'pnpm-lock.yaml');
  f.git('commit', '-qm', 'test: lockfile basis');
  const before = f.git('rev-parse', 'HEAD');
  fs.unlinkSync(path.join(f.cwd, 'pnpm-lock.yaml'));
  await assert.rejects(commitFromPrivateIndex({ ...f, paths: ['pnpm-lock.yaml'] }), /removed pnpm-lock.yaml/);
  assert.equal(f.git('rev-parse', 'HEAD'), before);
});

test('refuses a lockfile that names a workspace package whose package.json is untracked', async (t) => {
  const f = fixture(t);
  fs.mkdirSync(path.join(f.cwd, 'packages/ghost'), { recursive: true });
  f.write('package.json', '{"name":"root"}');
  f.write('pnpm-lock.yaml', "lockfileVersion: '9.0'\n\nimporters:\n\n  .:\n    dependencies: {}\n\npackages: {}\n");
  f.git('add', '--', 'package.json', 'pnpm-lock.yaml');
  f.git('commit', '-qm', 'test: lockfile basis');
  const before = f.git('rev-parse', 'HEAD');
  // The importer's manifest exists on disk only, so a clean checkout cannot install the lockfile.
  f.write('packages/ghost/package.json', '{"name":"@fixture/ghost"}');
  f.write('pnpm-lock.yaml', "lockfileVersion: '9.0'\n\nimporters:\n\n  .:\n    dependencies: {}\n\n  packages/ghost:\n    dependencies: {}\n\npackages: {}\n");
  await assert.rejects(commitFromPrivateIndex({ ...f, paths: ['pnpm-lock.yaml'] }), /packages\/ghost/);
  assert.equal(f.git('rev-parse', 'HEAD'), before);
  // Carrying the producer manifest makes the same lockfile commit coherent.
  await commitFromPrivateIndex({ ...f, paths: ['pnpm-lock.yaml', 'packages/ghost/package.json'] });
  assert.match(f.git('show', 'HEAD:pnpm-lock.yaml'), /packages\/ghost/);
});

test('refuses a packet whose changed source does not parse, judged from the packet tree, without advancing HEAD', async (t) => {
  const f = fixture(t);
  fs.mkdirSync(path.join(f.cwd, 'src'));
  // 5346aa3091c (11-17) landed a spec that failed to parse through this path; the wrapper's gate refuses the same packet.
  f.write('src/broken.spec.ts', "describe('x', () => {\n  it('y', () => {});\n  });\n});\n");
  f.write('src/fine.tsx', 'export const View = () => <div/>;');
  const before = f.git('rev-parse', 'HEAD');
  await assert.rejects(commitFromPrivateIndex({ ...f, paths: ['src/broken.spec.ts', 'src/fine.tsx'] }), (error) => {
    assert.match(error.message, /refused/);
    assert.match(error.message, /src\/broken\.spec\.ts:4:/);
    assert.ok(!error.message.includes('src/fine.tsx'));
    return true;
  });
  assert.equal(f.git('rev-parse', 'HEAD'), before);
  await commitFromPrivateIndex({ ...f, paths: ['src/fine.tsx'] });
  assert.match(f.git('show', '--name-only', '--format=', 'HEAD'), /src\/fine\.tsx/);
});

// P03-SPLIT-AUDIT-A P1-1: the wrapper's gate refused an eager import cycle (a TDZ at load), this path committed it.
test('reports a newly landed eager import cycle in the post-commit verifier', async (t) => {
  const f = fixture(t);
  fs.mkdirSync(path.join(f.cwd, 'packages/pkg/src'), { recursive: true });
  f.write('packages/pkg/package.json', JSON.stringify({ name: '@fixture/pkg', type: 'module' }));
  f.write('packages/pkg/src/provenance.ts', 'export const Provenance = { kind: "provenance" };\n');
  f.write('packages/pkg/src/profiles.ts', "import { Provenance } from './provenance.js';\n\nexport const Source = { provenance: Provenance };\n");
  f.git('add', '--', 'packages');
  f.git('commit', '-qm', 'test: cycle basis');
  const before = f.git('rev-parse', 'HEAD');
  f.write('packages/pkg/src/provenance.ts', "import { Source } from './profiles.js';\nexport const Provenance = { kind: \"provenance\" };\nexport function describe() { return Source; }\n");
  const commit = await commitFromPrivateIndex({ ...f, paths: ['packages/pkg/src/provenance.ts'] });
  const result = await runCommitGate({ repo: f.cwd, base: before.trim(), tree: commit, phase: 'post-commit' });
  assert.equal(result.check, 'eager import cycle');
  assert.match(result.findings.join('\n'), /profiles\.ts:3 reads Provenance/);
});

test('refuses a newly imported ignored producer and still lets unchanged imports through', async (t) => {
  const f = fixture(t);
  fs.mkdirSync(path.join(f.cwd, 'src/generated'), { recursive: true });
  f.write('.gitignore', 'src/generated/\n');
  f.write('src/legacy.ts', "import { gone } from './nowhere';\nexport const legacy = gone;");
  f.write('src/legacy-generated.ts', "export { routes } from './generated/routes';");
  f.git('add', '--', '.gitignore', 'src/legacy.ts', 'src/legacy-generated.ts');
  f.git('commit', '-qm', 'test: pre-existing break');
  f.write('src/generated/routes.ts', 'export const routes = [];');
  f.write('src/producer.ts', 'export const made = 1;\nexport type Made = typeof made;');
  f.write('src/consumer.ts', "import { made, type Made } from './producer';\nimport { routes } from './generated/routes';\nexport const value: Made = made; export { routes };");
  f.write('src/legacy.ts', "import { gone } from './nowhere';\nexport const legacy = gone; // touched");
  const paths = ['src/consumer.ts', 'src/producer.ts', 'src/legacy.ts', 'src/legacy-generated.ts'];
  const before = f.git('rev-parse', 'HEAD');
  await assert.rejects(commitFromPrivateIndex({ ...f, paths }), /src\/consumer\.ts -> \.\/generated\/routes/);
  assert.equal(f.git('rev-parse', 'HEAD'), before);
  f.write('src/consumer.ts', "import { made, type Made } from './producer';\nexport const value: Made = made;");
  f.write('src/legacy-generated.ts', "export { routes } from './generated/routes'; // touched");
  const commit = await commitFromPrivateIndex({ ...f, paths });
  assert.equal(f.git('rev-parse', 'HEAD').trim(), commit);
});

test('an @/ alias that no tsconfig maps (a test runner alias) is outside the closure and never refuses', async (t) => {
  const f = fixture(t);
  fs.mkdirSync(path.join(f.cwd, 'packages/plugin/src'), { recursive: true });
  f.write('packages/plugin/tsconfig.json', '{ "compilerOptions": { "strict": true }, "exclude": ["src/**/*.test.ts"] }');
  f.write('packages/plugin/src/history.test.ts', "import { exec } from '@/plugins/runtime/exec';\nexport const value = exec;");
  const commit = await commitFromPrivateIndex({ ...f, paths: ['packages/plugin/tsconfig.json', 'packages/plugin/src/history.test.ts'] });
  assert.equal(f.git('rev-parse', 'HEAD').trim(), commit);
});

test('refuses an unresolved module-scope require and permits relocated createRequire calls', async t => {
  const f = fixture(t);
  fs.mkdirSync(path.join(f.cwd, 'src'));
  f.write('package.json', '{"type":"module"}');
  f.write('metro.config.js', 'export default {};');
  f.write('src/relocated.mjs', `import { createRequire } from 'node:module';
const require = createRequire(new URL('../package.json', import.meta.url));
require('./metro.config.js');`);
  f.write('src/native.cjs', `const { createRequire } = require('node:module');
const { resolve } = require('node:path');
require('./missing.js');
function relocated() {
  const require = createRequire(resolve(__dirname, '../package.json'));
  require('./outside-this-module.js');
}`);
  const paths = ['package.json', 'metro.config.js', 'src/relocated.mjs', 'src/native.cjs'];
  const base = f.git('rev-parse', 'HEAD').trim();
  await assert.rejects(commitFromPrivateIndex({ ...f, paths }), error => {
    assert.match(error.message, /src\/native\.cjs -> \.\/missing\.js/);
    assert.doesNotMatch(error.message, /outside-this-module|metro\.config/);
    return true;
  });
  assert.equal(f.git('rev-parse', 'HEAD').trim(), base);
  f.write('src/native.cjs', `const { createRequire } = require('node:module');
const { resolve } = require('node:path');
function relocated() {
  const require = createRequire(resolve(__dirname, '../package.json'));
  require('./outside-this-module.js');
}`);
  await commitFromPrivateIndex({ ...f, paths });
});

test('waits for an existing index.lock without deleting it', async (t) => {
  const f = fixture(t, { initialBranch: 'v0.3' });
  f.write('message', 'fix: selected packet\n\nLane: FIXTURE-REPLAY\n');
  const index = path.join(f.cwd, '.git', 'index');
  const staged = path.join(f.cwd, '.git', 'foreign-index');
  fs.copyFileSync(index, staged);
  f.write('changed', 'foreign staging\n');
  const stageGit = (...args) => execFileSync('git', args, { cwd: f.cwd, encoding: 'utf8',
    env: { ...process.env, GIT_INDEX_FILE: staged } });
  stageGit('add', '--', 'changed');
  const foreign = stageGit('ls-files', '--stage', '-z', '--', 'changed');
  f.write('changed', 'selected\n');
  f.write('unrelated', 'also selected\n');
  const lock = path.join(f.cwd, '.git', 'index.lock');
  fs.writeFileSync(lock, 'other writer');
  const child = spawn(process.execPath, [fileURLToPath(new URL('./commitFromPrivateIndex.mjs', import.meta.url)), '--message-file', f.messageFile, '--', 'changed', 'unrelated'], { cwd: f.cwd, stdio: ['ignore', 'pipe', 'pipe'] });
  t.after(() => { if (child.exitCode === null) child.kill(); });
  let stderr = '';
  child.stderr.on('data', (data) => { stderr += data; });
  const closed = once(child, 'close');
  // A notification from the real script makes the assertion independent of CPU speed.
  await Promise.race([
    new Promise((resolve) => child.stderr.on('data', () => { if (stderr.includes('Waiting for shared index lock')) resolve(); })),
    closed.then(() => assert.fail('commit exited before waiting for the shared lock')),
  ]);
  assert.equal(fs.readFileSync(lock, 'utf8'), 'other writer');
  assert.equal(child.exitCode, null);
  assert.equal(f.git('show', 'HEAD:changed'), 'selected\n');
  const preparation = path.join(f.cwd, '.git', 'p03-commit-partial.lock.prepare');
  assert.deepEqual(fs.readdirSync(preparation).filter(name => name.startsWith('active-')), [],
    'a published packet must release preparation while waiting for the shared index');
  // Finish the concurrent Git writer's already-locked update.
  fs.copyFileSync(staged, lock);
  fs.renameSync(lock, index);
  const [code] = await closed;
  assert.equal(code, 0, stderr);
  assert.equal(f.git('show', 'HEAD:changed'), 'selected\n');
  assert.equal(f.git('ls-files', '--stage', '-z', '--', 'changed'), foreign);
  assert.equal(f.git('diff', '--cached', '--name-status', '--', 'unrelated'), '');
});

test('normal origin publication reconciles the checkout after ingress scratch disappears while waiting', async t => {
  const f = fixture(t, { initialBranch: 'v0.3' });
  const origin = path.join(f.cwd, 'origin.git');
  f.git('init', '--bare', '-q', origin);
  f.git('remote', 'add', 'origin', origin);
  f.git('push', '-q', '--set-upstream', 'origin', 'v0.3');
  const message = 'fix: publish selected change\n\nSigned-off-by: Fixture Author <fixture@example.invalid>\nLane: FIXTURE-REPLAY\n';
  f.write('message', message);
  f.write('changed', 'landed by packet\n');
  f.write('selected.patch', f.git('diff', '--full-index', '--', 'changed'));
  f.write('changed', 'base\n');
  f.write('unrelated', 'foreign stage\n');
  f.git('add', '--', 'unrelated');
  const foreignStage = f.git('ls-files', '--stage', '--', 'unrelated');
  f.write('unrelated', 'foreign checkout\n');
  const index = path.join(f.cwd, '.git', 'index');
  const lock = `${index}.lock`;
  fs.copyFileSync(index, lock);

  const scratch = path.join(f.cwd, 'owned-scratch');
  fs.mkdirSync(scratch);
  const child = spawn(process.execPath, [fileURLToPath(new URL('./commitFromPrivateIndex.mjs', import.meta.url)),
    '--message-file', f.messageFile, '--patch-file', path.join(f.cwd, 'selected.patch')], {
    cwd: f.cwd, env: { ...process.env, P03_COMMIT_TREE_WORK_DIR: scratch }, stdio: ['ignore', 'ignore', 'pipe'],
  });
  t.after(() => { if (child.exitCode === null && child.signalCode === null) child.kill(); });
  const closed = once(child, 'close');
  let stderr = '';
  await Promise.race([
    new Promise(resolve => child.stderr.on('data', data => {
      stderr += data;
      if (stderr.includes('Waiting for shared index lock')) resolve();
    })),
    closed.then(() => assert.fail(`commit exited before waiting for the shared index lock: ${stderr}`)),
  ]);
  const commit = f.git('rev-parse', 'HEAD').trim();
  assert.equal(f.git('--git-dir', origin, 'rev-parse', 'refs/heads/v0.3').trim(), commit);
  assert.equal(f.git('--git-dir', origin, 'show', '-s', '--format=%B', commit).trimEnd(), message.trimEnd());
  const ingress = fs.readdirSync(scratch, { recursive: true })
    .filter(name => /^(?:happier-commit|commit-scratch)-[a-zA-Z0-9]{6}$/u.test(path.basename(name)));
  for (const directory of ingress) fs.rmdirSync(path.join(scratch, directory));
  fs.renameSync(lock, index);

  const [code] = await closed;
  assert.equal(code, 0, stderr);
  assert.equal(fs.readFileSync(path.join(f.cwd, 'changed'), 'utf8'), 'landed by packet\n', stderr);
  assert.equal(f.git('diff', 'HEAD', '--', 'changed'), '');
  assert.equal(f.git('ls-files', '--stage', '--', 'unrelated'), foreignStage);
  assert.equal(fs.readFileSync(path.join(f.cwd, 'unrelated'), 'utf8'), 'foreign checkout\n');
  assert.deepEqual(ingress, [], 'ingress custody ends before the gate waits');
  assert.doesNotMatch(stderr, /HSTACK_COMMITTED_CHECKOUT_(?:DRIFT|REPORT_FAILED)/u);
});

test('retires ingress scratch before a shared index wait and preserves the foreign lock on SIGTERM', { skip: process.platform === 'win32' }, async t => {
  const f = fixture(t);
  const root = path.join(f.cwd, 'owned-scratch');
  fs.mkdirSync(root);
  f.write('changed', 'selected\n');
  const lock = path.join(f.cwd, '.git', 'index.lock');
  fs.writeFileSync(lock, 'other writer');
  const child = spawn(process.execPath, [fileURLToPath(new URL('./commitFromPrivateIndex.mjs', import.meta.url)),
    '--message-file', f.messageFile, '--', 'changed'], {
    cwd: f.cwd, env: { ...process.env, P03_COMMIT_TREE_WORK_DIR: root }, stdio: ['ignore', 'ignore', 'pipe'],
  });
  t.after(() => { if (child.exitCode === null && child.signalCode === null) child.kill(); });
  const closed = once(child, 'close');
  let stderr = '';
  await Promise.race([
    new Promise(resolve => child.stderr.on('data', data => {
      stderr += data;
      if (stderr.includes('Waiting for shared index lock')) resolve();
    })),
    closed.then(() => assert.fail(`commit exited before waiting for the shared index lock: ${stderr}`)),
  ]);
  assert.doesNotMatch(fs.readdirSync(root, { recursive: true }).join('\n'), /(?:happier-commit|commit-scratch)-/u);
  child.kill('SIGTERM');
  const [code, signal] = await closed;
  assert.ok(code === 143 || signal === 'SIGTERM');
  assert.doesNotMatch(fs.readdirSync(root, { recursive: true }).join('\n'), /(?:happier-commit|commit-scratch)-/u);
  assert.equal(fs.readFileSync(lock, 'utf8'), 'other writer');
});

test('refuses a patch combined with working-tree paths without changing HEAD or the index', t => {
  const f = fixture(t);
  const head = f.git('rev-parse', 'HEAD');
  f.write('changed', 'selected patch\n');
  const patchFile = path.join(f.cwd, 'selected.patch');
  f.write('selected.patch', f.git('diff', '--', 'changed'));
  f.write('unrelated', 'foreign staged change\n');
  f.git('add', '--', 'unrelated');
  const index = f.git('ls-files', '--stage');
  f.write('unrelated', 'foreign working-tree change\n');

  const run = spawnSync(process.execPath, [
    fileURLToPath(new URL('./commitFromPrivateIndex.mjs', import.meta.url)),
    '--message-file', f.messageFile, '--patch-file', patchFile, '--', 'unrelated',
  ], { cwd: f.cwd, encoding: 'utf8' });

  assert.notEqual(run.status, 0, 'mixed input published a commit');
  assert.match(run.stderr, /--patch-file.*working-tree paths/u);
  assert.equal(f.git('rev-parse', 'HEAD'), head);
  assert.equal(f.git('ls-files', '--stage'), index);
  assert.equal(fs.readFileSync(path.join(f.cwd, 'unrelated'), 'utf8'), 'foreign working-tree change\n');
});

test('dry run validates a candidate without moving HEAD or changing the checkout', t => {
  const f = fixture(t);
  const head = f.git('rev-parse', 'HEAD').trim();
  const index = f.git('ls-files', '--stage');
  f.write('changed', 'candidate bytes\n');

  const dryRun = name => spawnSync(process.execPath, [
    fileURLToPath(new URL('./commitFromPrivateIndex.mjs', import.meta.url)),
    '--message-file', f.messageFile, '--dry', '--', name,
  ], { cwd: f.cwd, encoding: 'utf8' });
  f.write('broken.mjs', "import './missing.mjs';\n");
  const refused = dryRun('broken.mjs');
  assert.notEqual(refused.status, 0);
  assert.match(refused.stderr, /local import closure/u);

  const result = dryRun('changed');
  assert.equal(result.status, 0, result.stderr);
  const candidate = result.stdout.trim();
  assert.equal(f.git('show', `${candidate}:changed`), 'candidate bytes\n');
  assert.equal(f.git('rev-parse', 'HEAD').trim(), head);
  assert.equal(f.git('ls-files', '--stage'), index);
  assert.equal(fs.readFileSync(path.join(f.cwd, 'changed'), 'utf8'), 'candidate bytes\n');
});

test('v0.3 READY rejects each missing commit trailer before checking candidate source', t => {
  const f = fixture(t, { initialBranch: 'v0.3' });
  const head = f.git('rev-parse', 'HEAD').trim();
  const index = f.git('ls-files', '--stage');
  const dryRun = (option, name) => spawnSync(process.execPath, [
    fileURLToPath(new URL('./commitFromPrivateIndex.mjs', import.meta.url)),
    '--message-file', f.messageFile, option, '--', name,
  ], { cwd: f.cwd, encoding: 'utf8' });
  f.write('changed', 'candidate bytes\n');
  f.write('broken.mjs', "import './missing.mjs';\n");

  for (const [option, body, missing] of [
    ['--dry', 'Lane: READY-FIXTURE\n', /Security-Review:/u],
    ['--dry', 'Security-Review: none\n', /Lane:/u],
    ['--dry-run', 'Lane: READY-FIXTURE\nSecurity-Review: \n', /Security-Review:/u],
  ]) {
    f.write('message', `fix: selected packet\n\n${body}`);
    const result = dryRun(option, 'broken.mjs');
    assert.notEqual(result.status, 0, result.stdout);
    assert.match(result.stderr, missing);
  }

  f.write('message', 'fix: selected packet\n\nLane: READY-FIXTURE\nSecurity-Review: pending\n');
  const valid = dryRun('--dry-run', 'changed');
  assert.equal(valid.status, 0, valid.stderr);
  assert.equal(f.git('show', `${valid.stdout.trim()}:changed`), 'candidate bytes\n');
  assert.equal(f.git('rev-parse', 'HEAD').trim(), head);
  assert.equal(f.git('ls-files', '--stage'), index);
});

test('patches authored before HEAD advanced replay from their explicit base', t => {
  const f = fixture(t);
  f.write('changed', 'foreign beginning\nline 2\nline 3\nline 4\nline 5\noriginal tail\n');
  f.git('add', '--', 'changed');
  f.git('commit', '-qm', 'test: establish patch context');
  const authoredAt = f.git('rev-parse', 'HEAD').trim();
  f.write('changed', 'foreign beginning\nline 2\nline 3\nline 4\nline 5\npacket tail\n');
  const patchFile = path.join(f.cwd, 'selected.patch');
  f.write('selected.patch', f.git('diff', '--', 'changed'));
  f.write('changed', 'foreign beginning\nline 2\nline 3\nline 4 updated\nline 5\noriginal tail\n');
  f.git('add', '--', 'changed');
  f.git('commit', '-qm', 'test: advance patch context');
  const head = f.git('rev-parse', 'HEAD').trim();

  const result = spawnSync(process.execPath, [
    fileURLToPath(new URL('./commitFromPrivateIndex.mjs', import.meta.url)),
    '--message-file', f.messageFile, '--base', authoredAt, '--patch-file', patchFile,
  ], { cwd: f.cwd, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(f.git('rev-parse', 'HEAD^').trim(), head);
  assert.match(f.git('show', 'HEAD:changed'), /line 4 updated\nline 5\npacket tail\n$/u);
});

test('partial patches preserve excluded work and recovery synchronizes without a second commit', async (t) => {
  const f = fixture(t);
  f.write('changed', 'selected\n');
  const patchFile = path.join(f.cwd, 'selected.patch');
  fs.writeFileSync(patchFile, f.git('diff', '--', 'changed'));
  f.write('changed', 'selected\nexcluded\n');
  const commit = await commitFromPrivateIndex({ ...f, paths: [], patchFile });
  assert.equal(f.git('show', 'HEAD:changed'), 'selected\n');
  assert.equal(fs.readFileSync(path.join(f.cwd, 'changed'), 'utf8'), 'selected\nexcluded\n');
  assert.equal(f.git('diff', '--cached', '--name-status', '--', 'changed'), '');
  f.git('update-index', '--cacheinfo', `100644,${f.git('rev-parse', 'HEAD^:changed').trim()},changed`);
  await commitFromPrivateIndex({ cwd: f.cwd, syncCommit: commit });
  assert.equal(f.git('rev-parse', 'HEAD').trim(), commit);
  assert.equal(f.git('diff', '--cached', '--name-status', '--', 'changed'), '');
});

test('reconciles clean replacements, additions and deletions from the exact parent', async t => {
  const f = fixture(t);
  f.write('changed', 'selected\n');
  f.write('added', 'new committed file\n');
  fs.unlinkSync(path.join(f.cwd, 'deleted'));
  const patchFile = path.join(f.cwd, 'selected.patch');
  const index = path.join(f.cwd, '.git/packet');
  const git = (...args) => execFileSync('git', args, { cwd: f.cwd, encoding: 'utf8',
    env: { ...process.env, GIT_INDEX_FILE: index } });
  git('read-tree', 'HEAD');
  git('add', '-A', '--', 'changed', 'added', 'deleted');
  f.write('selected.patch', git('diff', '--cached', '--binary', '--full-index'));
  f.write('changed', 'base\n');
  fs.unlinkSync(path.join(f.cwd, 'added'));
  f.write('deleted', 'base\n');

  const commit = await commitFromPrivateIndex({ ...f, patchFile });
  assert.equal(f.git('rev-parse', 'HEAD').trim(), commit);
  assert.equal(fs.readFileSync(path.join(f.cwd, 'changed'), 'utf8'), 'selected\n');
  assert.equal(fs.readFileSync(path.join(f.cwd, 'added'), 'utf8'), 'new committed file\n');
  assert.equal(fs.existsSync(path.join(f.cwd, 'deleted')), false);
  assert.equal(f.git('diff', 'HEAD', '--', 'changed', 'added', 'deleted'), '');
});

test('private DBW patches refresh parent exports, telemetry and typed causes alongside a disjoint draft', async t => {
  const f = fixture(t);
  const files = {
    'deploymentReadAdmissionV1.ts': 'export const isEnvironmentIssuesReadAdmissionV1 = true;\n',
    'export.ts': 'export const collectorKeyPins = [];\n',
    'connection.ts': 'export const failureCause = { nativeErrorCode: 42 };\n',
  };
  const draft = 'parallel.ts';
  const base = 'export const previous = true;\n' + '\n'.repeat(8) + '// existing\n';
  for (const name of [...Object.keys(files), draft]) f.write(name, base);
  f.git('add', '--', ...Object.keys(files), draft);
  f.git('commit', '-qm', 'test: shared declarations');
  for (const [name, text] of Object.entries(files)) f.write(name, text + base);
  f.write(draft, files['connection.ts'] + base);
  f.write('dbw.patch', f.git('diff', '--full-index'));
  for (const name of Object.keys(files)) f.write(name, base);
  const foreign = base + '// another lane\n';
  f.write(draft, foreign);
  f.write('message', 'fix: DBW declarations\n\nLane: FIXTURE-REPLAY\n');
  const log = t.mock.method(console, 'error');
  const commit = await commitFromPrivateIndex({ ...f, patchFile: path.join(f.cwd, 'dbw.patch') });
  assert.equal(f.git('diff', commit, '--', ...Object.keys(files)), '');
  assert.equal(fs.readFileSync(path.join(f.cwd, draft), 'utf8'), files['connection.ts'] + foreign);
  const output = log.mock.calls.map(call => String(call.arguments[0]));
  assert.ok(!output.some(line => line.startsWith('WARNING HSTACK_COMMITTED_CHECKOUT_DRIFT ')));
});

test('leaves foreign disk and staging hunks untouched even when a patch could merge', async t => {
  const f = fixture(t);
  const body = 'a\nb\nc\nd\ne\nf\ng\nh\n';
  f.write('changed', 'base\n' + body + 'tail\n');
  f.git('add', '--', 'changed');
  f.git('commit', '-qm', 'test: multi-hunk base');
  const patchFile = path.join(f.cwd, 'selected.patch');
  f.write('changed', 'selected\n' + body + 'tail\n');
  f.write('selected.patch', f.git('diff', '--full-index', '--', 'changed'));
  f.write('changed', 'base\n' + body + 'foreign staging\n');
  f.git('add', '--', 'changed');
  const staged = f.git('ls-files', '--stage', '-z', '--', 'changed');
  f.write('changed', 'base\n' + body + 'foreign disk\n');

  const commit = await commitFromPrivateIndex({ ...f, patchFile });
  assert.equal(f.git('show', commit + ':changed'), 'selected\n' + body + 'tail\n');
  assert.equal(fs.readFileSync(path.join(f.cwd, 'changed'), 'utf8'), 'base\n' + body + 'foreign disk\n');
  assert.equal(f.git('ls-files', '--stage', '-z', '--', 'changed'), staged);
});

function checkoutDrifts(stderr) {
  const prefix = 'WARNING HSTACK_COMMITTED_CHECKOUT_DRIFT ';
  const records = stderr.split('\n').filter(line => line.startsWith(prefix));
  assert.ok(records.length, stderr);
  return records.map(line => JSON.parse(line.slice(prefix.length)));
}

function checkoutDrift(stderr) {
  return checkoutDrifts(stderr)[0];
}

function checkoutDisposition(output) {
  const prefix = 'HAPPIER_COMMIT_PUBLICATION_SEGMENT\t';
  const records = output.filter(line => line.startsWith(prefix)).map(line => JSON.parse(line.slice(prefix.length)));
  const dispositions = records.filter(record => record.segment === 'checkout-reconciliation');
  assert.equal(dispositions.length, 1, output.join('\n'));
  return dispositions[0];
}

test('published Action help reaches a checkout with a different command draft and holds a competing edit', async t => {
  const f = fixture(t);
  // The actual generator uses the CLI package's source aliases, unlike this Git test.
  const output = path.join(f.cwd, 'disjoint.ts');
  execFileSync(process.execPath, ['--conditions=happier-source', '--import', '../../packages/cli-common/registerSourceRuntime.mjs',
    '--input-type=module', '-e', `
      import { writeFileSync } from 'node:fs';
      import { renderCliBundledActionCliHelpAssets } from './scripts/build-owned/bundledPlugins/registry.ts';
      const help = renderCliBundledActionCliHelpAssets({ pluginPackages: [] })
        .find(asset => asset.relativePath.endsWith('/generatedBundledActionCliHelp.ts'));
      writeFileSync(process.argv[1], help.out);
    `, output], { cwd: new URL('../../apps/cli/', import.meta.url) });
  const help = fs.readFileSync(output, 'utf8');
  const titles = [...help.matchAll(/"title":"/gu)];
  assert.ok(titles.length > 1);
  const edit = (source, match, prefix) => {
    const at = match.index + match[0].length;
    return source.slice(0, at) + prefix + source.slice(at);
  };
  const published = edit(help, titles[0], 'published ');
  const draft = edit(help, titles.at(-1), 'draft ');
  const competing = edit(help, titles[0], 'draft ');
  f.write('overlap.ts', help);
  f.git('add', '--', 'disjoint.ts', 'overlap.ts');
  f.git('commit', '-qm', 'test: generated help');
  for (const name of ['disjoint.ts', 'overlap.ts']) f.write(name, published);
  f.git('commit', '-qam', 'test: publish changed help');
  f.write('disjoint.ts', draft);
  f.write('overlap.ts', competing);
  const child = spawn(process.execPath, [fileURLToPath(new URL('./commitFromPrivateIndex.mjs', import.meta.url)),
    '--reconcile-commit', 'HEAD', path.join(f.cwd, '.git')], { cwd: f.cwd, stdio: ['ignore', 'ignore', 'pipe'] });
  let stderr = '';
  child.stderr.setEncoding('utf8').on('data', data => { stderr += data; });
  const [code] = await once(child, 'close');
  assert.equal(code, 0, stderr);
  const matches = (name, expected) => fs.readFileSync(path.join(f.cwd, name), 'utf8') === expected;
  assert.ok(matches('disjoint.ts', edit(draft, titles[0], 'published ')), 'independent published command was lost');
  assert.ok(matches('overlap.ts', competing), 'competing draft was overwritten');
  assert.equal(checkoutDrift(stderr).path, 'overlap.ts');
});

test('held daemon database changes reach the landing lane without replacing local declaration edits', async t => {
  const { renderIndexedBundledDeclaration } = await import('../../apps/cli/src/plugins/projection/registry/builtIn/declarationAssetFormat.mjs');
  const f = fixture(t);
  const boardPath = path.join(f.cwd, BOARD_PATH);
  fs.mkdirSync(path.dirname(boardPath), { recursive: true });
  fs.writeFileSync(boardPath, '# Board\n');
  const root = 'apps/cli/assets/bundled-plugin-manifests';
  fs.mkdirSync(path.join(f.cwd, root), { recursive: true });
  const asset = (title, migrations) => renderIndexedBundledDeclaration({
    summary: { v: 1, declarationDigest: title, canonicalDeclarationDigest: title, inputHintsByActionId: {},
      manifest: { title, contributes: { daemonDatabases: [{ id: 'capture', migrations }] } } },
    inputSchema: { valuesByActionId: {} }, resultSchema: { valuesByActionId: {} },
  });
  const old = [{ version: 1, id: 'initial' }];
  const next = [...old, { version: 2, id: 'member-indexes' }];
  const write = (title, changed, current, other) => {
    f.write(root + '/stale.json', asset(title, changed));
    f.write(root + '/current.json', asset(title, current));
    f.write(root + '/unrelated.json', asset(title, other));
  };
  write('base', old, old, old);
  f.git('add', '--', root);
  f.git('commit', '-qm', 'test: original declarations');
  write('published', next, next, old);
  f.git('add', '--', root);
  f.git('commit', '-qm', 'test: publish migrations\n\nLane: FIXTURE-REPLAY');
  write('local', old, next, next);
  const result = spawnSync(process.execPath, [fileURLToPath(new URL('./commitFromPrivateIndex.mjs', import.meta.url)),
    '--reconcile-commit', 'HEAD', path.join(f.cwd, '.git')], { cwd: f.cwd, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(fs.readFileSync(path.join(f.cwd, root, 'stale.json'), 'utf8'), asset('local', old));
  assert.equal(f.git('show', ':' + root + '/stale.json'), asset('published', next));
  const board = fs.readFileSync(boardPath, 'utf8');
  assert.equal(board, '# Board\n');
  const notice = result.stderr.split('\n').find(line => line.includes('FIXTURE-REPLAY'));
  assert.ok(notice?.includes(root + '/stale.json'), result.stderr);
  assert.doesNotMatch(notice, /(?:current|unrelated)\.json/);
});

test('reconciliation holds a whole file when the checkout inserted its new block elsewhere', t => {
  const f = fixture(t);
  const boardPath = path.join(f.cwd, BOARD_PATH);
  fs.mkdirSync(path.dirname(boardPath), { recursive: true });
  fs.writeFileSync(boardPath, '# Board\n');
  const parent = 'top\na\nb\nc\nd\ne\nbottom\n';
  const first = 'export const value = 42;\n';
  const block = 'begin\n  detail\nend\n';
  for (const name of ['earlier', 'later']) f.write(name, parent);
  f.git('add', '--', 'earlier', 'later');
  f.git('commit', '-qm', 'test: common preimage');
  f.write('earlier', parent.replace('bottom', block + 'bottom'));
  f.write('later', parent.replace('a\n', first + 'a\n') + 'also landed\n');
  f.git('add', '--', 'earlier', 'later');
  f.git('commit', '-qm', 'test: land new blocks\n\nLane: FIXTURE-REPLAY');
  f.write('later', 'foreign staging\n');
  f.git('add', '--', 'later');
  const earlier = parent.replace('a\n', block + 'a\n');
  const later = parent.replace('b\n', 'foreign\n' + first + 'other\nb\n');
  f.write('earlier', earlier);
  f.write('later', later);

  const child = spawnSync(process.execPath, [fileURLToPath(new URL('./commitFromPrivateIndex.mjs', import.meta.url)),
    '--reconcile-commit', 'HEAD', path.join(f.cwd, '.git')], { cwd: f.cwd, encoding: 'utf8' });
  assert.equal(child.status, 0, child.stderr);
  assert.equal(fs.readFileSync(path.join(f.cwd, 'later'), 'utf8'), later);
  assert.equal(fs.readFileSync(path.join(f.cwd, 'earlier'), 'utf8'), earlier);
  assert.equal(f.git('show', ':later'), 'foreign staging\n');
  const records = checkoutDrifts(child.stderr);
  assert.deepEqual(records.map(row => [row.path, row.reason]), [['earlier', 'unproven-preimage'], ['later', 'unproven-preimage']]);
  const board = fs.readFileSync(boardPath, 'utf8');
  assert.equal(board, '# Board\n');
  const notice = child.stderr.split('\n').find(line => line.includes('FIXTURE-REPLAY'));
  assert.match(notice, /"earlier"/);
  assert.match(notice, /"later"/);
});

test('reconciliation still merges disjoint edits sharing punctuation, prior text, partial blocks or replacement lines', t => {
  const f = fixture(t);
  const parent = 'top\nstart\nmiddle\nother\nusage\nend\n';
  const cases = [
    ['punctuation', '}\n', '}\nusage\n'],
    ['repeated', 'middle\n', 'middle\nusage\n'],
    ['partial', 'open\nentry\nclose\n', 'entry\nusage\n'],
    ['replacement', 'result\n', 'result\n'],
  ];
  for (const [name] of cases) f.write(name, parent);
  const names = cases.map(([name]) => name);
  f.git('add', '--', ...names);
  f.git('commit', '-qm', 'test: common preimage');
  for (const [name, added] of cases) f.write(name, parent.replace('start', added + 'start'));
  f.git('add', '--', ...names);
  f.git('commit', '-qm', 'test: disjoint insertions');
  for (const [name, , dirty] of cases) f.write(name, parent.replace('usage\n', dirty));

  const child = spawnSync(process.execPath, [fileURLToPath(new URL('./commitFromPrivateIndex.mjs', import.meta.url)),
    '--reconcile-commit', 'HEAD', path.join(f.cwd, '.git')], { cwd: f.cwd, encoding: 'utf8' });
  assert.equal(child.status, 0, child.stderr);
  for (const [name, added, dirty] of cases) {
    assert.equal(fs.readFileSync(path.join(f.cwd, name), 'utf8'),
      parent.replace('start', added + 'start').replace('usage\n', dirty), name);
  }
});

test('reports a conflicting checkout hunk without overwriting it or failing the committed packet', async t => {
  const f = fixture(t);
  const patchFile = path.join(f.cwd, 'selected.patch');
  f.write('changed', 'selected\n');
  f.write('selected.patch', f.git('diff', '--full-index', '--', 'changed'));
  f.write('changed', 'conflicting foreign edit\n');

  const child = spawn(process.execPath, [fileURLToPath(new URL('./commitFromPrivateIndex.mjs', import.meta.url)),
    '--message-file', f.messageFile, '--patch-file', patchFile], { cwd: f.cwd, stdio: ['ignore', 'pipe', 'pipe'] });
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (data) => { stdout += data; });
  child.stderr.on('data', (data) => { stderr += data; });
  const [code] = await once(child, 'close');
  assert.equal(code, 0, stderr);
  assert.equal(stdout.trim(), f.git('rev-parse', 'HEAD').trim());
  assert.equal(f.git('show', 'HEAD:changed'), 'selected\n');
  const result = checkoutDrift(stderr);
  assert.equal(result.path, 'changed');
  assert.equal(result.reason, 'unproven-preimage');
  assert.deepEqual(result.hunks, [{ oldLine: 1, oldCount: 1, newLine: 1, newCount: 1 }]);
  assert.equal(result.detail.includes('selected'), false, 'drift reports must not copy whole source lines');
  assert.equal(fs.readFileSync(path.join(f.cwd, 'changed'), 'utf8'), 'conflicting foreign edit\n');
});

test('a follow-up removal leaves another lane’s checkout bytes untouched', async t => {
  const f = fixture(t);
  const name = 'changed';
  const onDisk = () => fs.readFileSync(path.join(f.cwd, name));
  const common = 'a\nb\nc\nd\ne\nf\ng\nh\n';
  const earlier = 'lane A start\nlane B text accidentally included\nlane A end\n' + common;
  f.write(name, earlier);
  const first = await commitFromPrivateIndex({ ...f, paths: [name] });
  f.write(name, 'lane A start\nlane A end\n' + common);
  f.write('remove.patch', f.git('diff', '--full-index', '--', name));
  const foreign = Buffer.from(earlier + 'lane B follow-up\r\nwithout terminal newline');
  f.write(name, foreign);
  const child = spawnSync(process.execPath, [fileURLToPath(new URL('./commitFromPrivateIndex.mjs', import.meta.url)),
    '--message-file', f.messageFile, '--patch-file', path.join(f.cwd, 'remove.patch')], { cwd: f.cwd, encoding: 'utf8' });
  assert.equal(child.status, 0, child.stderr);
  assert.equal(f.git('rev-parse', 'HEAD^').trim(), first);
  assert.equal(f.git('show', 'HEAD:changed'), 'lane A start\nlane A end\n' + common);
  assert.deepEqual(onDisk(), foreign);
  const result = checkoutDrift(child.stderr);
  assert.equal(result.path, name);
  assert.equal(result.commit, child.stdout.trim());
  assert.equal(result.reason, 'unproven-deletion');
  assert.deepEqual(result.hunks, [{ oldLine: 2, oldCount: 1, newLine: 1, newCount: 0 }]);
});

for (const merge of [false, true]) test('refuses stale paths before staging after ' + (merge ? 'a merge' : 'an ordinary landing'), async t => {
  const f = fixture(t);
  const laneBase = f.git('rev-parse', 'HEAD').trim();
  f.write('changed', 'base\nlanded by another lane\n');
  f.git('add', '--', 'changed');
  if (merge) {
    const tree = f.git('write-tree').trim();
    const incoming = f.git('commit-tree', tree, '-p', laneBase, '-m', 'origin change').trim();
    const landed = f.git('commit-tree', tree, '-p', laneBase, '-p', incoming, '-m', 'merge origin').trim();
    f.git('update-ref', 'HEAD', landed, laneBase);
    assert.equal(f.git('show', '-s', '--format=%P', 'HEAD').trim(), laneBase + ' ' + incoming);
  } else {
    f.git('commit', '-qm', 'test: land shared hunk');
  }
  const head = f.git('rev-parse', 'HEAD').trim();
  f.write('changed', 'my own edit to the base\n');

  await assert.rejects(commitFromPrivateIndex({ ...f, paths: ['changed'], laneBase }), error => {
    assert.match(error.message, /Stale checkout at changed:2: missing landed hunk/);
    assert.doesNotMatch(error.message, /landed by another lane/);
    return true;
  });
  assert.equal(f.git('rev-parse', 'HEAD').trim(), head);
  assert.equal(f.git('diff', '--cached', '--', 'changed'), '');
  assert.equal(fs.readFileSync(path.join(f.cwd, 'changed'), 'utf8'), 'my own edit to the base\n');
  f.write('changed', 'my own edit to the base\nlanded by another lane\n');
  await commitFromPrivateIndex({ ...f, paths: ['changed'], laneBase });
  assert.equal(f.git('show', 'HEAD:changed'), 'my own edit to the base\nlanded by another lane\n');
});

test('a stale packet cannot restore a landed deletion through a neighboring replacement', async t => {
  const f = fixture(t);
  f.write('changed', 'first\nremoved by another lane\nold neighbor\nlast\n');
  f.git('commit', '-qam', 'test: add neighboring lines');
  const laneBase = f.git('rev-parse', 'HEAD').trim();
  f.write('changed', 'first\nold neighbor\nlast\n');
  f.git('commit', '-qam', 'test: remove one line');
  const landed = f.git('rev-parse', 'HEAD').trim();
  const candidate = 'first\nremoved by another lane\nnew neighbor\nlast\n';
  f.write('changed', candidate);

  await assert.rejects(commitFromPrivateIndex({ ...f, paths: ['changed'], laneBase }), /restored text removed by the landed hunk/);
  assert.equal(f.git('rev-parse', 'HEAD').trim(), landed);
  assert.equal(fs.readFileSync(path.join(f.cwd, 'changed'), 'utf8'), candidate);

  await commitFromPrivateIndex({ ...f, paths: ['changed'], laneBase: landed });
  assert.equal(f.git('show', 'HEAD:changed'), candidate);
});

test('refuses directories and empty packets without advancing HEAD', async (t) => {
  const f = fixture(t);
  const before = f.git('rev-parse', 'HEAD');
  await assert.rejects(commitFromPrivateIndex({ ...f, paths: ['changed'] }), /empty commit/);
  await assert.rejects(commitFromPrivateIndex({ ...f, paths: ['.'] }), /exact files/);
  await assert.rejects(commitFromPrivateIndex({ ...f, paths: ['.project/report.md'] }), /outside .project/);
  assert.equal(f.git('rev-parse', 'HEAD'), before);
});

test('concurrent CLI packets preserve both commits and synchronize their exact paths', async (t) => {
  const f = fixture(t);
  const base = f.git('rev-parse', 'HEAD').trim();
  const names = ['changed', ' parallel\nfile'];
  for (const name of names) f.write(name, `${name}\n`);
  await Promise.all(names.map(async (name) => {
    const child = spawn(process.execPath, [fileURLToPath(new URL('./commitFromPrivateIndex.mjs', import.meta.url)), '--message-file', f.messageFile, '--', name], { cwd: f.cwd, stdio: ['ignore', 'pipe', 'pipe'] });
    let stderr = '';
    child.stderr.on('data', (data) => { stderr += data; });
    const [code] = await once(child, 'close');
    assert.equal(code, 0, stderr);
  }));
  assert.equal(f.git('rev-list', '--count', `${base}..HEAD`).trim(), '2');
  for (const name of names) assert.equal(f.git('show', `HEAD:${name}`), `${name}\n`);
  assert.equal(f.git('diff', '--cached', '--name-status', '--', ...names), '');
});

test('recovery never stages descendants when a later commit replaced a selected file with a directory', async (t) => {
  const f = fixture(t);
  f.write('changed', 'selected\n');
  const commit = await commitFromPrivateIndex({ ...f, paths: ['changed'] });
  fs.unlinkSync(path.join(f.cwd, 'changed'));
  fs.mkdirSync(path.join(f.cwd, 'changed'));
  f.write('changed/child', 'later commit\n');
  f.git('add', '--', 'changed');
  f.git('commit', '-qm', 'test: replace with directory');
  f.write('changed/child', 'other staging\n');
  f.git('add', '--', 'changed/child');
  const before = f.git('ls-files', '--stage', '-z', '--', 'changed/child');
  await commitFromPrivateIndex({ cwd: f.cwd, syncCommit: commit });
  assert.equal(f.git('ls-files', '--stage', '-z', '--', 'changed/child'), before);
});

// P03-GATE-FIX 2026-11-17: this path moved HEAD without the commit wrapper's lock, so DBW-SPINE's packet lost its
// final compare-and-swap after passing under that lock. Every committer serializes its ref update on the same lock.
test('waits for the commit wrapper lock before moving HEAD', { skip: !hasFlock }, async (t) => {
  const f = fixture(t);
  const lock = path.join(f.cwd, '.git', 'p03-commit-partial.lock');
  const released = path.join(f.cwd, 'released');
  // The holder records when it lets go; the commit's ref update is synchronous, so the test reads order, not timers.
  const holder = spawn('flock', ['-x', lock, 'sh', '-c', `sleep 1.5; : > '${released}'`], { stdio: 'ignore' });
  t.after(() => holder.kill());
  while (!fs.existsSync(lock)) await new Promise(resolve => setTimeout(resolve, 20));
  await new Promise(resolve => setTimeout(resolve, 200));
  f.write('changed', 'selected\n');
  const commit = await commitFromPrivateIndex({ ...f, paths: ['changed'] });
  assert.equal(fs.existsSync(released), true, 'HEAD moved while the wrapper held its lock');
  assert.equal(f.git('rev-parse', 'HEAD').trim(), commit);
  assert.match(f.git('reflog', '-1', '--format=%gs', 'HEAD'), /^commitFromPrivateIndex$/m);
});

function runWithCommitLockContender(f, winner, name, { treeGateMode, additionalWinners = [], refuseFinalAdmission = false } = {}) {
  const base = f.git('rev-parse', 'HEAD').trim();
  const lock = path.join(f.cwd, '.git', 'p03-commit-partial.lock');
  const bin = path.join(f.cwd, 'bin');
  const acquisitions = path.join(f.cwd, 'acquisitions');
  const treeGateLocks = path.join(f.cwd, 'tree-gate-locks');
  const finalGrants = path.join(f.cwd, 'final-grants');
  const finalActive = path.join(f.cwd, 'final-active');
  const flock = execFileSync('sh', ['-c', 'command -v flock'], { encoding: 'utf8' }).trim();
  fs.mkdirSync(bin);
  // Advance the real ref under the real lock immediately before the writer's first acquisition.
  fs.writeFileSync(path.join(bin, 'flock'), `#!/bin/sh
set -eu
if [ "$#" -ne 2 ] || [ "$1" != -x ] || [ "$2" != 3 ]; then
  exec "$TEST_FLOCK" "$@"
fi
head=$(git rev-parse HEAD)
printf '%s\\n' "$head" >> "$TEST_ACQUISITIONS"
if [ "$head" = "$TEST_BASE" ]; then
  "$TEST_FLOCK" -x "$TEST_LOCK" git update-ref HEAD "$TEST_WINNER" "$head"
fi
exec "$TEST_FLOCK" "$@"
`, { mode: 0o755 });
  if (additionalWinners.length) {
    const git = execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();
    const moves = additionalWinners.map((next, index) =>
      `${[winner, ...additionalWinners][index]}) "$real_git" update-ref HEAD ${next} "$head" ;;`).join('\n');
    fs.writeFileSync(path.join(bin, 'git'), `#!/bin/sh
set -eu
real_git='${git}'
if [ "$1" = update-ref ] && [ "${'$'}{2-}" = -m ]; then
  head=$("$real_git" rev-parse HEAD)
  case "$head" in
  ${moves}
  esac
fi
exec "$real_git" "$@"
`, { mode: 0o755 });
  }
  const inheritedEnv = { ...process.env };
  delete inheritedEnv.HAPPIER_COMMIT_TREE_GATE;
  const result = spawnSync(process.execPath, [
    fileURLToPath(new URL('./commitFromPrivateIndex.mjs', import.meta.url)), '--message-file', f.messageFile, '--', ...[name].flat(),
  ], {
    cwd: f.cwd, encoding: 'utf8',
    env: { ...inheritedEnv, PATH: `${bin}${path.delimiter}${process.env.PATH}`,
      ...(treeGateMode ? { HAPPIER_COMMIT_TREE_GATE: treeGateMode } : {}), HAPPIER_COMMIT_TYPECHECK_GATE: 'report',
      HAPPIER_COMMIT_TYPECHECK_DIR: path.join(f.cwd, '.git', 'typecheck-state'),
      TEST_TREE_GATE_LOCKS: treeGateLocks, TEST_FINAL_GRANTS: finalGrants, TEST_FINAL_ACTIVE: finalActive,
      TEST_FINAL_DENY: refuseFinalAdmission ? '1' : '0', TEST_FINAL_HEAD: base, TEST_ACQUISITIONS: acquisitions, TEST_BASE: base, TEST_FLOCK: flock, TEST_LOCK: lock, TEST_WINNER: winner },
  });
  assert(!fs.existsSync(finalActive), 'the final entry grant was released');
  return { result, acquisitions: fs.existsSync(acquisitions) ? fs.readFileSync(acquisitions, 'utf8').trim().split('\n') : [], flock, lock,
    finalGrants: fs.existsSync(finalGrants) ? fs.readFileSync(finalGrants, 'utf8').trim().split('\n') : [],
    treeGateLocks: fs.existsSync(treeGateLocks) ? fs.readFileSync(treeGateLocks, 'utf8').trim().split('\n') : [] };
}

test('replays onto a competing commit and lands with one lock acquisition', { skip: !hasFlock }, (t) => {
  const f = fixture(t);
  const base = f.git('rev-parse', 'HEAD').trim();
  f.write('unrelated', 'competitor\n');
  f.git('add', '--', 'unrelated');
  const winner = f.git('commit-tree', f.git('write-tree').trim(), '-p', base, '-m', 'test: competing writer').trim();
  f.git('read-tree', base);
  f.write('changed', 'selected\n');

  const { result, acquisitions } = runWithCommitLockContender(f, winner, 'changed');

  assert.equal(result.status, 0, result.stderr);
  assert.equal(f.git('rev-parse', 'HEAD^').trim(), winner);
  assert.equal(f.git('show', 'HEAD:changed'), 'selected\n');
  assert.equal(f.git('show', 'HEAD:unrelated'), 'competitor\n');
  assert.deepEqual(acquisitions, [base]);
});

for (const merge of [false, true]) test('three-way replay preserves a post-base line with identical context after ' +
  (merge ? 'a merge' : 'an ordinary landing'), { skip: !hasFlock }, t => {
  const f = fixture(t);
  const field = '  workspaceWrites: z.optional(z.enum(["allow", "deny"])),';
  const context = 'attribution\npermissions\nconstraints\n' + field + '\nsession\ncreation\ndefaults\n';
  f.write('changed', 'base marker\n' + context + 'original requester\n');
  f.git('add', '--', 'changed');
  f.git('commit', '-qm', 'test: packet base');
  const base = f.git('rev-parse', 'HEAD').trim();
  f.write('changed', 'new marker\n' + context + 'new requester\nbase marker\n' + context + 'original requester\n');
  f.git('add', '--', 'changed');
  const tree = f.git('write-tree').trim();
  const incoming = f.git('commit-tree', tree, '-p', base, '-m', 'test: add requester').trim();
  const winner = merge
    ? f.git('commit-tree', tree, '-p', base, '-p', incoming, '-m', 'test: merge requester').trim()
    : incoming;
  f.git('read-tree', base);
  f.write('changed', 'base marker\n' + context.replace(field + '\n', '') + 'original requester\n');

  const { result } = runWithCommitLockContender(f, winner, 'changed');

  assert.equal(result.status, 0, result.stderr);
  assert.equal(f.git('rev-parse', 'HEAD^').trim(), winner);
  assert.equal(f.git('show', 'HEAD:changed'),
    'new marker\n' + context + 'new requester\nbase marker\n' + context.replace(field + '\n', '') + 'original requester\n');
});

test('a conflicting generated Action output stays with its author for reconciliation', { skip: !hasFlock }, t => {
  const f = fixture(t);
  const projection = 'apps/cli/action-help.mjs';
  fs.mkdirSync(path.dirname(path.join(f.cwd, projection)), { recursive: true });
  const output = actions => `/** GENERATED by generateBundledPluginEntries.ts; canonical help declarations. */
export const actions = ${JSON.stringify(actions)};
`;
  f.write(projection, output([]));
  f.git('add', '--', projection);
  f.git('commit', '-qm', 'test: Action projection basis');
  const base = f.git('rev-parse', 'HEAD').trim();
  f.write('unrelated', 'first Action\n');
  f.write(projection, output(['first Action']));
  f.git('add', '--', 'unrelated', projection);
  const winner = f.git('commit-tree', f.git('write-tree').trim(), '-p', base, '-m', 'fix: first Action packet').trim();
  f.git('read-tree', base);
  f.write('unrelated', 'foreign checkout bytes\n');
  f.write('changed', 'second Action\n');
  f.write(projection, output(['second Action']));

  const { result } = runWithCommitLockContender(f, winner, ['changed', projection]);

  assert.notEqual(result.status, 0, result.stderr);
  assert.equal(f.git('rev-parse', 'HEAD').trim(), winner);
  assert.match(result.stderr, /stale_base[\s\S]*Patch conflicts with HEAD in: apps\/cli\/action-help\.mjs/u);
  assert.equal(f.git('show', `HEAD:${projection}`), output(['first Action']));
  assert.equal(fs.readFileSync(path.join(f.cwd, 'unrelated'), 'utf8'), 'foreign checkout bytes\n');
  assert.equal(fs.readFileSync(path.join(f.cwd, projection), 'utf8'), output(['second Action']));
});

function approvalProjection(t) {
  const f = fixture(t, { initialBranch: 'v0.3' });
  fs.mkdirSync(path.join(f.cwd, path.dirname(BOARD_PATH)), { recursive: true });
  f.write(BOARD_PATH, '# Board\n');
  f.write('message', 'fix: publish approval schema\n\nLane: FIXTURE-REPLAY\n');
  const source = 'packages/protocol/src/approvals/fixture.ts';
  const projection = 'packages/plugin-sdk/src/actions/dtos/approvalsActionDtos.generated.ts';
  const shapes = 'packages/plugin-sdk/src/actions/dtos/pluginActionDtoShapes.generated.ts';
  const generator = 'packages/plugin-sdk/scripts/generateActionTypeMap.mjs';
  const map = 'packages/plugin-sdk/src/actions/actionTypeMap.generated.ts';
  const policyWriter = 'packages/protocol/scripts/generate-embedded-feature-policies.mjs';
  const runtime = 'packages/cli-common/registerSourceRuntime.mjs';
  const manifests = {
    'packages/cli-common/package.json': '@happier-dev/cli-common',
    'packages/protocol/package.json': '@happier-dev/protocol',
    'packages/plugin-sdk/package.json': '@happier-dev/plugin-sdk',
  };
  const tracked = [source, projection, shapes, map, generator, policyWriter, runtime, ...Object.keys(manifests)];
  for (const name of tracked) fs.mkdirSync(path.dirname(path.join(f.cwd, name)), { recursive: true });
  for (const [manifest, name] of Object.entries(manifests)) f.write(manifest, JSON.stringify({ name }));
  f.write(runtime, 'export {};');
  f.write(policyWriter, 'export function writeEmbeddedFeaturePolicies() {}');
  f.write(map, 'export const version = 1;\n');
  f.write(source, 'export const version = 1;\n');
  const consumer = "export type { Shape1 } from './pluginActionDtoShapes.generated.js';\n";
  const declarations = 'export type Shape1 = string;\n';
  f.write(projection, consumer);
  f.write(shapes, declarations);
  f.write(generator, `
    import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
    import { resolve } from 'node:path';
    const outputs = ['${projection}', '${map}', '${shapes}'].map(path => resolve('..', '..', path));
    const source = readFileSync('../../${source}', 'utf8');
    const version = source.match(/version = (\\d+)/)[1];
    writeFileSync(outputs[0], ${JSON.stringify(consumer)}.replace('Shape1', 'Shape' + version));
    writeFileSync(outputs[1], source);
    writeFileSync(outputs[2], ${JSON.stringify(declarations)}.replace('Shape1', 'Shape' + version));
    mkdirSync('node_modules/.cache', { recursive: true });
    writeFileSync('node_modules/.cache/happier-action-type-map.json',
      JSON.stringify({ version: 1, outputPath: outputs[1], outputDigests: outputs.map(path => [path, 'fixture']) }));
  `);
  f.git('add', '--', ...tracked);
  f.git('commit', '-qm', 'test: paired Action source and projection');
  f.write(source, 'export const version = 2;\n');
  return { f, source, projection, shapes, map, consumer, declarations };
}

test('an approval schema packet lands with its Action DTO projection', { skip: !hasFlock }, async t => {
  const { f, source, projection, shapes, map, consumer, declarations } = approvalProjection(t);
  const commit = await commitFromPrivateIndex({ ...f, paths: [source] });

  assert.equal(f.git('show', `${commit}:${source}`), 'export const version = 2;\n');
  for (const [file, expected] of [[projection, consumer.replace('Shape1', 'Shape2')],
    [shapes, declarations.replace('Shape1', 'Shape2')], [map, 'export const version = 2;\n']]) {
    assert.equal(f.git('show', `${commit}:${file}`), expected);
    assert.equal(fs.readFileSync(path.join(f.cwd, file), 'utf8'), expected);
  }
});

for (const conflict of ['declarations', 'consumer', 'staged consumer']) {
  test(`an approval schema packet keeps the checkout coherent with draft ${conflict}`, { skip: !hasFlock }, async t => {
    const { f, source, projection, shapes, map, consumer, declarations } = approvalProjection(t);
    const draft = conflict === 'declarations' ? shapes : projection;
    const contents = conflict === 'declarations'
      ? 'export type Shape1 = number;\n'
      : "export type { Shape1 as Local } from './pluginActionDtoShapes.generated.js';\n";
    f.write(draft, contents);
    if (conflict === 'staged consumer') {
      f.git('add', '--', draft);
      f.write(draft, consumer);
    }

    const commit = await commitFromPrivateIndex({ ...f, paths: [source] });
    assert.equal(f.git('show', `${commit}:${projection}`), consumer.replace('Shape1', 'Shape2'));
    assert.equal(f.git('show', `${commit}:${shapes}`), declarations.replace('Shape1', 'Shape2'));
    if (conflict === 'staged consumer') assert.equal(f.git('show', ':' + draft), contents);
    const read = file => fs.readFileSync(path.join(f.cwd, file), 'utf8');
    assert.equal(read(shapes), conflict === 'declarations' ? contents : declarations);
    assert.equal(read(projection), conflict === 'consumer' ? contents : consumer);
    assert.equal(read(map), 'export const version = 1;\n');
  });
}

for (const tracked of [true, false]) {
  test(`an approval schema packet preserves the checkout with a draft SDK shard outside its commit (${tracked ? 'tracked' : 'untracked'})`, { skip: !hasFlock }, async t => {
    const { f, source, projection, shapes, map, consumer, declarations } = approvalProjection(t);
    const sibling = 'packages/plugin-sdk/src/actions/dtos/otherActionDtos.generated.ts';
    if (tracked) {
      f.write(sibling, 'export type Unrelated = string;\n');
      f.git('add', '--', sibling);
      f.git('commit', '-qm', 'test: add unchanged Action shard');
    }
    f.write(sibling, consumer);

    const commit = await commitFromPrivateIndex({ ...f, paths: [source] });

    assert.equal(f.git('show', `${commit}:${shapes}`), declarations.replace('Shape1', 'Shape2'));
    for (const [file, contents] of [[shapes, declarations], [sibling, consumer],
      [projection, consumer], [map, 'export const version = 1;\n']]) {
      assert.equal(fs.readFileSync(path.join(f.cwd, file), 'utf8'), contents);
    }
  });
}

test('an SDK projection blocked at apply reports the missing new shard, not its clean sibling', async t => {
  const f = fixture(t);
  const map = 'packages/plugin-sdk/src/actions/actionTypeMap.generated.ts';
  const added = 'packages/plugin-sdk/src/actions/dtos/approvalsActionDtos.generated.ts';
  fs.mkdirSync(path.join(f.cwd, path.dirname(added)), { recursive: true });
  fs.mkdirSync(path.join(f.cwd, path.dirname(BOARD_PATH)), { recursive: true });
  f.write(BOARD_PATH, '# Board\n');
  f.write(map, 'export {};\n');
  f.git('add', '--', map);
  f.git('commit', '-qm', 'test: original SDK map');
  f.write(map, "export * from './dtos/approvalsActionDtos.generated.js';\n");
  f.write(added, 'export type Approval = string;\n');
  f.git('add', '--', map, added);
  f.git('commit', '-qm', 'test: add Action shard\n\nLane: FIXTURE-REPLAY\n');
  f.write(map, 'export {};\n');
  fs.unlinkSync(path.join(f.cwd, added));
  fs.mkdirSync(path.join(f.cwd, added));
  f.write(added + '/occupant', 'keep\n');

  const log = t.mock.method(console, 'error');
  const commit = f.git('rev-parse', 'HEAD').trim();
  await reconcileExactTreeCheckout({ repo: f.cwd, commit });

  const board = fs.readFileSync(path.join(f.cwd, BOARD_PATH), 'utf8');
  assert.ok(board.includes(added), board);
  assert.ok(!board.includes(map), board);
  const disposition = checkoutDisposition(log.mock.calls.map(call => String(call.arguments[0])));
  assert.equal(disposition.commit, commit);
  assert.equal(disposition.verdict, 'landed-with-checkout-holds');
  assert.deepEqual(disposition.paths.map(item => item.path).sort(), [added, map].sort());
  assert.equal(fs.readFileSync(path.join(f.cwd, map), 'utf8'), 'export {};\n');
  assert.equal(fs.readFileSync(path.join(f.cwd, added, 'occupant'), 'utf8'), 'keep\n');
});

function treeGraphReplayFixture(t, { uiGraph = false, winnerInput = 'apps/cli/src/index.mjs' } = {}) {
  const f = fixture(t);
  for (const app of ['cli', 'ui']) {
    fs.mkdirSync(path.join(f.cwd, 'apps', app, 'src'), { recursive: true });
    f.write(`apps/${app}/package.json`, JSON.stringify({ name: `@fixture/${app}`,
      ...(app === 'cli' && uiGraph ? { dependencies: { '@fixture/ui': 'workspace:*' } } : {}) }));
    f.write(`apps/${app}/src/index.mjs`, 'export const value = 0;\n');
  }
  fs.mkdirSync(path.join(f.cwd, 'apps/stack/scripts/perf'), { recursive: true });
  fs.mkdirSync(path.join(f.cwd, 'apps/stack/scripts/build'), { recursive: true });
  fs.mkdirSync(path.join(f.cwd, 'apps/stack/bin'), { recursive: true });
  fs.writeFileSync(path.join(f.cwd, 'apps/stack/bin/hstack-exec'), `#!/bin/sh
case "$1" in --execution-workers-with-memory-floor=*) exit 0;; esac
[ "$1" = --heavyweight-admission ] && [ "$2" = --class=gate-entry-loads ] || exit 91
while [ "$1" != -- ]; do
  case "$1" in --projects=*) export TEST_ENTRY_PROJECTS="\${1#--projects=}" ;; esac
  shift
done
shift
if [ "$3" = --prepare-packet ]; then
  if [ -n "\${TEST_PREPARATION_FINISHED:-}" ]; then
    trap 'touch "$TEST_PREPARATION_FINISHED"' EXIT
    "$@"
    exit "$?"
  fi
  exec "$@"
fi
if ! "$TEST_FLOCK" -n "$TEST_LOCK" true; then
  printf 'Entry load requested admission while the commit lock was held\n' >&2
  exit 92
fi
if [ "$(git rev-parse HEAD)" = "$TEST_FINAL_HEAD" ]; then
  if [ "$TEST_FINAL_DENY" = 1 ]; then exit 93; fi
  printf '%s\n' "$(git rev-parse HEAD)" >> "$TEST_FINAL_GRANTS"
  touch "$TEST_FINAL_ACTIVE"
  trap 'rm -f -- "$TEST_FINAL_ACTIVE"' EXIT
  export TEST_ENTRY_ADMITTED=1
  "$@"
  exit "$?"
fi
export TEST_ENTRY_ADMITTED=1
exec "$@"
`, { mode: 0o755 });
  f.write('apps/stack/scripts/build/source_revision.mjs', 'export async function deriveRevisionGeneratedInputs() {}');
  fs.mkdirSync(path.join(f.cwd, 'packages/cli-common'), { recursive: true });
  f.write('packages/cli-common/registerSourceRuntime.mjs', 'export {};');
  const graphs = (uiGraph ? ['cli', 'ui'] : ['cli']).map(id => ({ id, entry: `apps/${id}/src/index.mjs` }));
  f.write('apps/stack/scripts/perf/entry-graphs.mjs', `export const ENTRY_GRAPHS = ${JSON.stringify(graphs)};`);
  f.write('apps/stack/scripts/perf/entry-load.mjs', `
import { ENTRY_GRAPHS } from './entry-graphs.mjs';
import { spawnSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
export { ENTRY_GRAPHS };
export async function loadEntryGraph(graph) {
  if (process.env.TEST_ENTRY_ADMITTED !== '1') throw new Error('Selected graph reached the harness before admission');
  if (!process.env.TEST_ENTRY_PROJECTS?.split(String.fromCharCode(10)).includes(graph.id)) {
    throw new Error('Selected graph is missing from the broker project set: ' + graph.id);
  }
  const { status } = spawnSync(process.env.TEST_FLOCK, ['-n', process.env.TEST_LOCK, 'true']);
  appendFileSync(process.env.TEST_TREE_GATE_LOCKS, graph.id + ':' + status + String.fromCharCode(10));
  try {
    await import(pathToFileURL(resolve(graph.entry)).href);
    return { graph: graph.id, entry: graph.entry, status: 'passed', elapsedMs: 0 };
  } catch (error) {
    return { graph: graph.id, entry: graph.entry, status: 'failed', elapsedMs: 0, loadError: { message: error.message } };
  }
}
`);
  f.git('add', '--', 'apps', 'packages/cli-common');
  f.git('commit', '-qm', 'test: graph inputs');
  const base = f.git('rev-parse', 'HEAD').trim();
  f.write(winnerInput, 'export const value = 1;\n');
  f.git('add', '--', winnerInput);
  const winner = f.git('commit-tree', f.git('write-tree').trim(), '-p', base, '-m', 'test: competing writer').trim();
  f.git('read-tree', base);
  const packet = 'apps/ui/src/index.mjs';
  f.write(packet, 'export const value = 2;\n');
  return { f, base, winner, packet };
}

test('refuses a duplicate TypeScript import in the committed CLI entry closure before moving HEAD by default', { skip: !hasFlock }, t => {
  const { f } = treeGraphReplayFixture(t);
  f.write('apps/cli/src/index.mjs', "await import('./action.ts');\n");
  const producer = 'apps/cli/src/actionProducer.mjs';
  f.write(producer, 'export const open = () => 42;\n');
  const name = 'apps/cli/src/action.ts';
  const binding = "import { open } from './actionProducer.mjs';\n";
  f.write(name, binding + 'export const value = open();\n');
  f.git('add', '--', 'apps/cli/src');
  f.git('commit', '-qm', 'test: loadable CLI dependency');
  const head = f.git('rev-parse', 'HEAD').trim();
  f.write(name, binding + binding + 'export const value = open();\n');

  const { result } = runWithCommitLockContender(f, head, name);

  assert.notEqual(result.status, 0, result.stdout);
  assert.match(result.stderr, /action\.ts:2:\d+: Duplicate import binding: open/);
  assert.equal(f.git('rev-parse', 'HEAD').trim(), head);
});

test('a runtime-only error lands for asynchronous checking without admitting an entry load', { skip: !hasFlock }, t => {
  const { f, base } = treeGraphReplayFixture(t);
  const entry = 'apps/cli/src/index.mjs';
  f.write(entry, 'throw new Error("Cannot load this CLI");\n');

  const { result, treeGateLocks, finalGrants } = runWithCommitLockContender(f, base, entry, { refuseFinalAdmission: true });

  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(treeGateLocks, []);
  assert.deepEqual(finalGrants, []);
  assert.equal(f.git('rev-parse', 'HEAD^').trim(), base);
  assert.match(f.git('show', `HEAD:${entry}`), /Cannot load this CLI/u);
});

test('a foreign CAS winner is preserved without replaying the gate', { skip: !hasFlock }, t => {
  const { f, base, winner } = treeGraphReplayFixture(t, { winnerInput: 'notes.md' });
  const packet = 'apps/cli/src/index.mjs';
  f.write('notes.txt', 'another writer\n');
  f.git('add', '--', 'notes.txt');
  const casWinner = f.git('commit-tree', f.git('write-tree').trim(), '-p', winner, '-m', 'test: wins CAS').trim();
  f.git('read-tree', base);
  f.write(packet, 'export const packet = true;\n');
  const { result, acquisitions, treeGateLocks } = runWithCommitLockContender(f, winner, packet, { additionalWinners: [casWinner] });
  assert.notEqual(result.status, 0, result.stderr);
  assert.deepEqual(acquisitions, [base]);
  assert.deepEqual(treeGateLocks, []);
  assert.equal(f.git('rev-parse', 'HEAD').trim(), casWinner);
});

test('refuses a replay whose new parent removed its producer', { skip: !hasFlock }, (t) => {
  const f = fixture(t);
  f.write('producer.mjs', 'export const producer = true;\n');
  f.git('add', '--', 'producer.mjs');
  f.git('commit', '-qm', 'test: producer');
  const base = f.git('rev-parse', 'HEAD').trim();
  f.git('update-index', '--force-remove', '--', 'producer.mjs');
  const winner = f.git('commit-tree', f.git('write-tree').trim(), '-p', base, '-m', 'test: remove producer').trim();
  f.git('read-tree', base);
  f.write('consumer.mjs', "export { producer } from './producer.mjs';\n");

  const { result, acquisitions, flock, lock } = runWithCommitLockContender(f, winner, 'consumer.mjs');

  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /local import closure[\s\S]*consumer\.mjs.*producer\.mjs/);
  assert.equal(f.git('rev-parse', 'HEAD').trim(), winner);
  assert.deepEqual(acquisitions, [base, winner]);
  assert.equal(spawnSync(flock, ['-n', lock, 'true']).status, 0);
});

test('uses compare-and-swap when the host has no flock', { skip: process.platform === 'win32' }, (t) => {
  const f = fixture(t);
  const base = f.git('rev-parse', 'HEAD').trim();
  const bin = path.join(f.cwd, 'bin');
  const git = execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();
  fs.mkdirSync(bin);
  fs.symlinkSync(git, path.join(bin, 'git'));
  f.write('changed', 'selected\n');

  const result = spawnSync(process.execPath, [
    fileURLToPath(new URL('./commitFromPrivateIndex.mjs', import.meta.url)), '--message-file', f.messageFile, '--', 'changed',
  ], { cwd: f.cwd, encoding: 'utf8', env: { ...process.env, PATH: bin } });

  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stderr, /no flock on this host/);
  assert.equal(f.git('rev-parse', 'HEAD^').trim(), base);
  assert.equal(f.git('show', 'HEAD:changed'), 'selected\n');
});

test('the commit lock stays held across awaits and another writer in the same process can acquire it', { skip: !hasFlock }, async (t) => {
  const f = fixture(t);
  const { commitGateLockPath, withCommitLock } = await import('../workspaces/commitGate.mjs');
  const repo = f.cwd;
  const lock = commitGateLockPath(repo);
  const entered = Promise.withResolvers();
  const release = Promise.withResolvers();
  const order = [];
  const holder = withCommitLock({ repo }, async () => {
    entered.resolve();
    await release.promise;
    order.push('holder');
  });
  await Promise.race([entered.promise, holder]);
  const contender = withCommitLock({ repo }, () => { order.push('contender'); });
  try {
    assert.equal(spawnSync('flock', ['-n', lock, 'true']).status, 1);
  } finally {
    release.resolve();
    await Promise.all([holder, contender]);
  }
  assert.deepEqual(order, ['holder', 'contender']);
});

test('logs benign unproven-deletion and unproven-preimage overlap locally without posting BOARD.md URGENT', async t => {
  const f = fixture(t);
  const boardPath = path.join(f.cwd, '.project/plans/2026-10-26-implementation/BOARD.md');
  fs.mkdirSync(path.dirname(boardPath), { recursive: true });
  const initialBoard = '# Board\n';
  fs.writeFileSync(boardPath, initialBoard);

  f.write('changed', 'selected\n');
  f.write('preimage.patch', f.git('diff', '--full-index', '--', 'changed'));
  f.write('changed', 'conflicting foreign edit\n');
  const preimageRun = spawnSync(process.execPath, [
    fileURLToPath(new URL('./commitFromPrivateIndex.mjs', import.meta.url)),
    '--message-file', f.messageFile, '--patch-file', path.join(f.cwd, 'preimage.patch'),
  ], { cwd: f.cwd, encoding: 'utf8' });
  assert.equal(preimageRun.status, 0, preimageRun.stderr);
  assert.equal(checkoutDrift(preimageRun.stderr).reason, 'unproven-preimage');
  assert.equal(fs.readFileSync(boardPath, 'utf8'), initialBoard, 'unproven-preimage must not spam BOARD.md URGENT');

  const common = 'a\nb\nc\nd\ne\nf\ng\nh\n';
  const earlier = 'lane A start\nlane B text\nlane A end\n' + common;
  f.write('unrelated', earlier);
  await commitFromPrivateIndex({ ...f, paths: ['unrelated'] });
  f.write('unrelated', 'lane A start\nlane A end\n' + common);
  f.write('deletion.patch', f.git('diff', '--full-index', '--', 'unrelated'));
  f.write('unrelated', earlier + 'lane B follow-up\n');
  const deletionRun = spawnSync(process.execPath, [
    fileURLToPath(new URL('./commitFromPrivateIndex.mjs', import.meta.url)),
    '--message-file', f.messageFile, '--patch-file', path.join(f.cwd, 'deletion.patch'),
  ], { cwd: f.cwd, encoding: 'utf8' });
  assert.equal(deletionRun.status, 0, deletionRun.stderr);
  assert.equal(checkoutDrift(deletionRun.stderr).reason, 'unproven-deletion');
  assert.equal(fs.readFileSync(boardPath, 'utf8'), initialBoard, 'unproven-deletion must not spam BOARD.md URGENT');

  assert.equal(fs.existsSync(path.join(f.cwd, '.git', 'checkout-drift.jsonl')), false);
});

for (const lane of ['FIXTURE-REPLAY', undefined]) {
  test(`mixed patches advance exact preimages and report held paths ${lane ? 'with a lane' : 'without a lane'}`, async t => {
    const f = fixture(t);
    const boardPath = path.join(f.cwd, BOARD_PATH);
    fs.mkdirSync(path.dirname(boardPath), { recursive: true });
    fs.writeFileSync(boardPath, '# Board\n');
    if (lane) f.write('message', `fix: selected packet\n\nLane: ${lane}\n`);
    const names = ['first', 'second', 'dirty', 'staged', 'converted', 'removal', 'competing', 'disjoint'];
    const parent = 'previous\nkeep\nforeign\nend\n';
    f.write('.gitattributes', 'converted text eol=lf\n');
    for (const name of names) f.write(name, parent);
    f.git('add', '--', '.gitattributes', ...names);
    f.git('commit', '-qm', 'test: include foreign work');
    for (const name of names) f.write(name, name === 'removal' ? 'previous\nkeep\nend\n' : 'updated\nkeep\nend\n');
    f.write('competing', 'updated\nkeep\nforeign\nend\n');
    f.write('disjoint', 'updated\nkeep\nforeign\nend\n');
    f.write('mixed.patch', f.git('diff', '--full-index', '--', ...names));
    f.write('staged', 'foreign staging\n');
    f.git('add', '--', 'staged');
    const disk = { competing: 'draft\nkeep\nforeign\nend\n', dirty: parent + 'extra\n', converted: parent.replaceAll('\n', '\r\n') };
    disk.disjoint = parent + 'unpublished\n';
    for (const name of names) f.write(name, disk[name] ?? parent);
    const log = t.mock.method(console, 'error');
    const commit = await commitFromPrivateIndex({ ...f, patchFile: path.join(f.cwd, 'mixed.patch') });
    const output = log.mock.calls.map(call => String(call.arguments[0]));
    assert.equal(f.git('rev-parse', 'HEAD').trim(), commit);
    const advanced = ['first', 'second', 'removal'];
    for (const name of advanced) assert.equal(fs.readFileSync(path.join(f.cwd, name), 'utf8'), f.git('show', commit + ':' + name), name);
    assert.equal(fs.readFileSync(path.join(f.cwd, 'disjoint'), 'utf8'), 'updated\nkeep\nforeign\nend\nunpublished\n');
    const held = names.filter(name => !advanced.includes(name) && name !== 'disjoint');
    for (const name of held) assert.equal(fs.readFileSync(path.join(f.cwd, name), 'utf8'), disk[name] ?? parent, name);
    assert.equal(f.git('show', ':staged'), 'foreign staging\n');
    const records = checkoutDrifts(output.join('\n'));
    assert.deepEqual(records.map(row => row.path).sort(), held.sort());
    const disposition = checkoutDisposition(output);
    assert.equal(disposition.commit, commit);
    assert.equal(disposition.verdict, 'landed-with-checkout-holds');
    assert.deepEqual(disposition.paths.map(item => item.path).sort(), held);
    const board = fs.readFileSync(boardPath, 'utf8');
    if (lane) {
      assert.ok(board.includes(lane) && board.includes('"competing"'), board);
      assert.ok(!board.includes('"disjoint"'), board);
    } else assert.equal(board, '# Board\n');
    const notices = output.filter(line => line.startsWith('WARNING HSTACK_COMMITTED_CHECKOUT_REVIEW '));
    assert.equal(notices.length, lane ? 1 : 0);
    if (lane) {
      const notice = notices[0];
      assert.ok(notice.includes(lane));
      for (const name of held) assert.ok(notice.includes(JSON.stringify(name)), notice);
      assert.doesNotMatch(notice, /"(?:first|second|removal)"/);
    }
  });
}

test('still emits BOARD.md URGENT for genuine missing additions while excluding benign deletion overlap', async t => {
  const f = fixture(t);
  const boardPath = path.join(f.cwd, '.project/plans/2026-10-26-implementation/BOARD.md');
  fs.mkdirSync(path.dirname(boardPath), { recursive: true });
  fs.writeFileSync(boardPath, '# Board\n');

  const index = path.join(f.cwd, '.git/packet-add-del');
  const git = (...args) => execFileSync('git', args, { cwd: f.cwd, encoding: 'utf8',
    env: { ...process.env, GIT_INDEX_FILE: index } });
  f.write('brand-new-addition.txt', 'must land on disk\n');
  f.write('message', 'fix: selected packet\n\nLane: FIXTURE-REPLAY\n');
  f.write('changed', 'previous\nkeep\nforeign\nend\n');
  f.git('add', '--', 'changed');
  f.git('commit', '-qm', 'test: include foreign work');
  f.write('changed', 'updated\nkeep\nend\n');
  fs.unlinkSync(path.join(f.cwd, 'deleted'));
  git('read-tree', 'HEAD');
  git('add', '-A', '--', 'brand-new-addition.txt', 'deleted', 'changed');
  f.write('mixed.patch', git('diff', '--cached', '--binary', '--full-index'));
  f.write('changed', 'previous\nkeep\nforeign\nend\nforeign follow-up\n');
  f.write('deleted', 'base\n');
  fs.unlinkSync(path.join(f.cwd, 'brand-new-addition.txt'));
  fs.mkdirSync(path.join(f.cwd, 'brand-new-addition.txt'));
  fs.writeFileSync(path.join(f.cwd, 'brand-new-addition.txt', 'occupant'), 'block\n');

  const run = spawnSync(process.execPath, [
    fileURLToPath(new URL('./commitFromPrivateIndex.mjs', import.meta.url)),
    '--message-file', f.messageFile, '--patch-file', path.join(f.cwd, 'mixed.patch'),
  ], { cwd: f.cwd, encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
  const board = fs.readFileSync(boardPath, 'utf8');
  assert.match(board, /URGENT — Shared checkout needs landed hunks from/);
  assert.match(board, /"brand-new-addition\.txt"/);
  assert.deepEqual(readBoardHeadings(board).map(entry => entry.entries.map(item => item.base)), [['FIXTURE-REPLAY', 'P03 ORCH']]);
  assert.match(board, /"changed"/);
  assert.doesNotMatch(board, /"deleted"/, 'benign deletion overlap must stay out of BOARD.md URGENT');
});
