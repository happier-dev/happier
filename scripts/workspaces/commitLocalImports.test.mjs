import assert from 'node:assert/strict';
import childProcess, { execFileSync, spawnSync } from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { createRevisionViewReader, rootsDependingOnSources } from './commitProducerClosure.mjs';

async function fixture(t) {
  const repo = await mkdtemp(join(tmpdir(), 'happier-local-imports-'));
  t.after(() => rm(repo, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
  const write = async (path, content) => {
    await mkdir(dirname(join(repo, path)), { recursive: true });
    await writeFile(join(repo, path), content);
  };
  const commit = (...paths) => {
    git('add', '--', ...paths);
    git('commit', '-qm', 'fixture');
    return git('rev-parse', 'HEAD');
  };
  git('init', '-q');
  git('config', 'user.name', 'Local import fixture');
  git('config', 'user.email', 'fixture@example.invalid');
  await write('apps/ui/tsconfig.json', JSON.stringify({ compilerOptions: {
    module: 'esnext', moduleResolution: 'bundler', paths: { '@/*': ['./sources/*'] },
  } }));
  return { repo, write, commit };
}

const hook = 'apps/ui/sources/useMachinePresets.ts';
const presets = 'apps/ui/sources/machinePresetsResource.ts';
const query = 'apps/ui/sources/usageQueryResource.ts';
const failure = 'apps/ui/sources/usageReadFailure.ts';

test('generator and plugin walks share runtime imports but follow different edges on the same tree', async t => {
  const { repo, write, commit } = await fixture(t);
  await write(hook, "import './machinePresetsResource.js';\n");
  await write(presets, "import './usageQueryResource.js';\n");
  await write(query, "import './usageReadFailure.js';\n");
  await write(failure, 'export const value = true;\n');
  const files = new Set();
  const read = createRevisionViewReader(repo, { trackedOnly: true, observe: { files, missingDirectories: new Set() } });
  const view = read(commit('apps/ui'));
  const options = { view, changed: [failure], runtimeOnly: true };
  assert.deepEqual(rootsDependingOnSources({ ...options, roots: [hook], follow: path => path !== query }), []);
  assert.ok(files.has(presets));
  files.clear();
  assert.deepEqual(rootsDependingOnSources({ ...options, roots: [presets] }), [presets]);
  assert.ok(files.has(failure));
  assert.equal(files.has(presets), false, 'already resolved shared source was read again');
  await write(presets, 'export const value = true;\n');
  assert.deepEqual(rootsDependingOnSources({ ...options, roots: [presets], view: read(commit(presets)) }), []);
});

test('post-commit producer closure can scan more source than fits as simultaneous ASTs', async t => {
  const { repo, write, commit } = await fixture(t);
  const base = commit('apps/ui');
  await write('apps/ui/sources/shared.ts', 'export const shared = 1;\n');
  const sources = Array.from({ length: 72 }, (_, i) => write(`apps/ui/sources/shard${i}.ts`, [
    "import { shared } from './shared.js';",
    `export const shard = ${i};`,
    ...Array.from({ length: 1400 }, (_, row) => `const row${row} = { left: shared + ${row}, right: [${row}, shared] };`),
  ].join('\n')));
  await Promise.all(sources);
  const tree = commit('apps/ui');
  // A small child heap exercises the retained ASTs without a multi-GiB unit test.
  const owner = new URL('./commitProducerClosure.mjs', import.meta.url).href;
  const script = `import { commitProducerClosure } from ${JSON.stringify(owner)};
    console.log(JSON.stringify(commitProducerClosure(${JSON.stringify({ repo, base, tree })}).findings));`;
  const result = spawnSync(process.execPath, ['--max-old-space-size=96', '--input-type=module', '-e', script],
    { cwd: repo, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), []);
});

test('revision export lookups reuse the complete result of recurring names across star barrels', async t => {
  const { repo, write, commit } = await fixture(t);
  const dir = 'apps/ui/sources';
  const root = dir + '/root.ts';
  const branch = dir + '/branch.ts';
  const leaf = dir + '/leaf.ts';
  await write(root, "export * from './branch.js';\nexport * from './leaf.js';\n");
  await write(branch, "export * from './root.js';\nexport * from 'unknown-exports';\n");
  await write(leaf, 'export const present = 1;\n');
  const tree = commit('apps/ui');
  // Count actual Git blob reads across both views, including batched manifests.
  const reads = [];
  const run = childProcess.execFileSync;
  const probe = t.mock.method(childProcess, 'execFileSync', (command, args, options) => {
    if (command === 'git' && args[0] === 'cat-file') {
      if (args[1] === '--batch') reads.push(...options.input.toString().trim().split('\n'));
      if (args[1] === 'blob') reads.push(args[2]);
    }
    return run(command, args, options);
  });
  syncBuiltinESMExports();
  t.after(() => { probe.mock.restore(); syncBuiltinESMExports(); });
  const tracked = new Set();
  const readRevision = createRevisionViewReader(repo, { trackedOnly: true, observe: { files: tracked } });
  const view = readRevision(tree);

  assert.equal(view.exportsName(root, 'present'), true);
  assert.equal(view.exportsName(branch, 'present'), true, 'the nested lookup used a different cycle boundary');
  assert.equal(view.exportsName(root, 'unknown'), undefined);
  const clean = view.exportsName(leaf, 'absent');
  assert.equal(clean, false);
  assert.ok(tracked.has(leaf));

  tracked.clear();
  assert.equal(view.exportsName(root, 'present'), true);
  assert.equal(view.exportsName(root, 'unknown'), undefined);
  assert.equal(view.exportsName(leaf, 'absent'), false);
  assert.equal(tracked.size, 0, 'completed queries must not revisit immutable producer source');

  await write(leaf, 'export const replacement = 2;\n');
  const moved = readRevision(commit(leaf));
  assert.equal(moved.exportsName(root, 'replacement'), true);
  assert.equal(moved.exportsName(leaf, 'present'), false);
  assert.ok(tracked.has(leaf), 'a changed tree must resolve the name from its own blob');
  assert.equal(view.exportsName(leaf, 'present'), true);
  assert.equal(reads.length, new Set(reads).size, 'one Git read per distinct blob across parent and candidate');
});

test('a missing batch object stays unreadable until it arrives, unlike an empty blob', async t => {
  const { repo } = await fixture(t);
  const git = (input, ...args) => execFileSync('git', args, { cwd: repo, input, encoding: 'utf8' }).trim();
  const text = 'export const present = true;\n';
  const pending = git(text, 'hash-object', '--stdin');
  const empty = git('', 'hash-object', '-w', '--stdin');
  const files = `100644 blob ${pending}\tpending.ts\n100644 blob ${empty}\tempty.ts\n`;
  const readRevision = createRevisionViewReader(repo);
  const before = readRevision(git(files, 'mktree', '--missing'));
  before.prefetch(['pending.ts', 'empty.ts']);
  assert.equal(before.read('empty.ts'), '');
  assert.throws(() => before.read('pending.ts'), { status: 128 });

  git(text, 'hash-object', '-w', '--stdin');
  const after = readRevision(git(files + `100644 blob ${empty}\tother.ts\n`, 'mktree'));
  assert.equal(after.read('pending.ts'), text);
});

test('a revision view lists every tracked blob for import-cycle environment hashing', async t => {
  const { repo, write, commit } = await fixture(t);
  await write('apps/ui/sources/a.ts', 'export const a = 1;\n');
  const tree = commit('apps/ui');
  const view = createRevisionViewReader(repo, { trackedOnly: true })(tree);
  const listed = execFileSync('git', ['ls-tree', '-r', tree], { cwd: repo, encoding: 'utf8' })
    .trim().split('\n').map(line => [line.split('\t')[1], line.split('\t')[0].split(' ')[2]]);

  assert.deepEqual([...view.blobs].sort(), listed.sort());
  assert.deepEqual([...view.blobs.keys()].sort(), listed.map(([path]) => path).sort());
});

test('a shadowed or locally declared call does not search the producer barrel', async t => {
  const { repo, write, commit } = await fixture(t);
  const dir = 'apps/ui/sources';
  const source = dir + '/consumer.ts';
  const barrel = dir + '/producer.ts';
  const leaf = dir + '/export.ts';
  await write(source, [
    "import * as producer from './producer.js';",
    'const local = () => producer;',
    'export function read(shadowed: () => void) { shadowed(); return local(); }',
  ].join('\n'));
  await write(barrel, "export * from './export.js';\n");
  await write(leaf, 'export const local = () => 1, shadowed = () => 2;\n');
  const tree = commit('apps/ui');
  const files = new Set();
  const view = createRevisionViewReader(repo, { trackedOnly: true, observe: { files } })(tree);

  assert.deepEqual([...view.findings([source], { localOnly: true, changed: new Set([barrel]) })], []);
  assert.equal(files.has(leaf), false);
});
