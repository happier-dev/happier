import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { once } from 'node:events';
import { dirname, join, relative } from 'node:path';
import { createRequire } from 'node:module';
import { createInterface } from 'node:readline';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

const source = dirname(fileURLToPath(import.meta.url));
const tooling = join(source, '../..');
const { diagnostics, importersOf, lastChecked, nextCommit, packagesToCheck, render, untried } = await import('./check.mjs');
const { madeByScript, refusedPlugins, whyFailed } = await import('./generated.mjs');
const { resolveGeneratorHostProjectionOutPaths } = await import('../../apps/cli/scripts/build-owned/bundledPlugins/projectionPaths.mjs');

const skip = spawnSync('systemctl', ['--user', 'show-environment']).status !== 0 && 'needs systemd';

/** A small real repository, checked by the real command in its real unit. */
function repository(t) {
  const home = mkdtempSync(join(tmpdir(), 'landed-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const repo = join(home, 'repo');
  const write = (path, text) => { mkdirSync(dirname(join(repo, path)), { recursive: true }); writeFileSync(join(repo, path), text); };
  const git = (...args) => execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], { cwd: repo, encoding: 'utf8' });
  const commit = (subject, lane) => { git('add', '-A'); git('commit', '-qm', `${subject}\n\nLane: ${lane}`); };
  write('package.json', JSON.stringify({ private: true }));
  cpSync(source, join(repo, 'scripts/landed'), { recursive: true });
  const paths = 'apps/stack/scripts/utils/test/test_paths.mjs';
  write(paths, readFileSync(join(tooling, paths)));
  write('pnpm-workspace.yaml', 'packages: [packages/*]\n');
  write('.gitignore', 'node_modules\nstarted\nasked\n');
  // In place of a worker the launcher uses a copy of the revision.
  write('apps/stack/bin/hstack-exec', `#!/bin/sh
echo '[hstack-exec] every worker is full; waiting' >&2
echo '[hstack-exec] running on right' >&2
echo run >>started; echo "$*" >>asked
base=\${1#--base=} cwd=\${2#--cwd=}; while [ "$1" != -- ]; do shift; done; shift
copy=$(mktemp -d); copy=$copy/run/runs/large-1; mkdir -p "$copy"; trap 'rm -rf "\${copy%/run/runs/*}"' EXIT
git archive "$base" | tar -x -C "$copy"
if [ -e node_modules/vitest ]; then
  mkdir -p "$copy/node_modules/.bin"; ln -s "$PWD/node_modules/vitest" "$copy/node_modules/vitest"
  printf '#!/bin/sh\\nexec node %s/node_modules/vitest/vitest.mjs "$@"\\n' "$PWD" >"$copy/node_modules/.bin/vitest"; chmod +x "$copy/node_modules/.bin/vitest"
fi
unset NODE_TEST_CONTEXT
cd "$copy/$cwd" && TMPDIR=$copy PATH="$copy/node_modules/.bin:$PATH" "$@"
`);
  chmodSync(join(repo, 'apps/stack/bin/hstack-exec'), 0o755);
  const start = () => {
    execFileSync('pnpm', ['install', '--lockfile-only', '--offline'], { cwd: repo });
    git('init', '-q');
    commit('feat: start', 'ONE');
  };
  // Each reading goes on with what the one before had finished.
  const entry = { failures: {} };
  const types = async () => {
    const check = await import(pathToFileURL(join(repo, 'scripts/landed/check.mjs')));
    const [events, checked] = [[], []];
    const notes = {};
    for (const large of [...check.LARGE, undefined]) await check.types({ entry, large, sha: git('rev-parse', 'HEAD').trim(), tell: message => {
      events.push(...message.events ?? []);
      Object.assign(notes, message.notes);
      if (message.now?.length) checked.push(...message.now);
    } });
    return { ...structuredClone(entry), events, checked, notes };
  };
  return { repo, write, commit, start, types, entry };
}

test('reads the small packages in one run, and one that ends early loses only what it had not begun', async t => {
  const { repo, write, commit, start, types } = repository(t);
  for (const folder of ['packages/a', 'packages/b', 'packages/c', 'apps/cli', 'apps/server']) write(`${folder}/package.json`, JSON.stringify({ name: folder.split('/')[1], scripts: { typecheck: `echo "src/own.ts(1,1): error TS1: One"; exit 1` } }));
  write('packages/a/src/own.ts', "import 'node:fs';\n");
  start();
  const launcher = readFileSync(join(repo, 'apps/stack/bin/hstack-exec'), 'utf8');
  const runs = () => { const count = readFileSync(join(repo, 'started'), 'utf8').split('run').length - 1; rmSync(join(repo, 'started')); return count; };
  // The connection ends while b is read.
  writeFileSync(join(repo, 'apps/stack/bin/hstack-exec'), `${launcher.trimEnd()} | sed '/^{"start":1}/q'\n`);
  const cut = await types();
  assert.deepEqual([runs(), cut.checked], [3, ['apps/server', 'apps/cli', 'packages/a', 'packages/b']]);
  assert.deepEqual(['a', 'b', 'c'].map(name => [Boolean(cut.packages[`packages/${name}`].sha), Boolean(cut.packages[`packages/${name}`].tried)]), [[true, true], [false, true], [false, false]]);
  assert.equal(Object.keys(cut.failures).length, 3);
  writeFileSync(join(repo, 'apps/stack/bin/hstack-exec'), launcher);
  assert.deepEqual((await types()).checked, ['packages/c'], 'goes on with the rest');
  write('packages/a/new.ts', '');
  commit('feat: add a file', 'ONE');
  const last = await types();
  assert.deepEqual(last.checked, ['packages/a', 'packages/b'], 'what ended a run comes last');
  assert.equal(Object.keys(last.failures).length, 5);
  // The loops look every minute. In the real repository each reading of all imports takes a gigabyte of memory.
  const trace = join(repo, 'trace');
  process.env.GIT_TRACE = trace;
  try { await types(); } finally { delete process.env.GIT_TRACE; }
  assert.doesNotMatch(readFileSync(trace, 'utf8'), /git grep/u, 'nothing landed, so no file is read again');
});

// Its packages print what a compiler would.
test('who builds is told the last commit at which the command line and all packages were clean', () => {
  const entry = { sha: 'x', failures: {}, packages: Object.fromEntries(['apps/cli', 'apps/ui', 'packages/protocol', 'packages/tests', 'packages/a'].map(folder => [folder, {}])) };
  const read = (large, newest) => { // one turn of a loop: the commit it takes, and that it was read
    const sha = nextCommit(entry, large, newest, `v-${newest}`);
    for (const [folder, one] of Object.entries(entry.packages)) if (large ? folder === large : folder === 'packages/a') Object.assign(one, { sha, tried: sha, read: 1 });
    return sha;
  };
  assert.equal(read('packages/protocol', 'one'), 'one');
  assert.equal(read('packages/protocol', 'two'), 'two', 'a quick one does not wait for the others');
  assert.deepEqual(['apps/cli', undefined].map(large => read(large, 'two')), ['one', 'one']);
  assert.equal(read('apps/ui', 'three'), 'three', 'an app that nobody builds from here reads its newest');
  assert.match(lastChecked(entry), /^# last clean of refs\/p03\/generated-current,.*: none yet\n/u);
  entry.failures.ui = { folder: 'apps/ui', file: 'apps/ui/a.ts' };
  entry.failures.test = { folder: 'packages/a', file: 'packages/a/src/a.test.ts' };
  for (const large of ['apps/cli', undefined, 'apps/cli']) read(large, 'four');
  assert.match(lastChecked(entry), /: one, made of v-one\n/u);
  assert.equal(read('packages/protocol', 'five'), 'four');
  entry.failures.a = { folder: 'packages/a', file: 'packages/a/src/a.ts' };
  entry.packages['packages/protocol'].sha = 'one'; // its reading was interrupted
  for (const large of ['packages/protocol', undefined, 'apps/cli']) read(large, 'six');
  assert.match(lastChecked(entry), /: one, made of v-one\. The newest that was read whole is not clean: four, made of v-four, errors in packages\/protocol not read, packages\/a 1\n/u);
});

test('names new type errors with the commit that made them, and never calls an unfinished check green', async t => {
  const { repo, write, commit, start, types } = repository(t);
  const typecheck = 'cat messages; test ! -s messages';
  for (const [name, dependencies] of [['a', {}], ['b', { a: 'workspace:*' }], ['c', {}]]) {
    write(`packages/${name}/package.json`, JSON.stringify({ name, dependencies, scripts: { typecheck } }));
    write(`packages/${name}/messages`, '');
  }
  write('packages/a/src/value.ts', 'export const value = 1;\n');
  write('packages/b/src/use.ts', "import { value } from '@happier-dev/a/value';\n");
  start();
  write('.project/tmp/TWO/FROM-P03.md', '- an older word\n');
  const told = () => readFileSync(join(repo, '.project/tmp/TWO/FROM-P03.md'), 'utf8').trim().split('\n');
  const first = await types();
  assert.deepEqual([first.checked.sort(), first.events, first.stopped], [['packages/a', 'packages/b', 'packages/c'], [], undefined]);

  write('packages/a/src/value.ts', "export const value = '1';\n");
  write('packages/b/messages', "src/use.ts(1,10): error TS2322: Type 'string' is not assignable to type 'number'.\n");
  commit('refactor: make the value a text', 'TWO');
  write('packages/a/src/value.generated.ts', "export const shape = 'text';\n");
  commit('chore(generated): refresh generated files', 'LANDED-CHECK');
  write('notes.md', 'x\n');
  commit('docs: unrelated', 'THREE');
  const broken = await types();
  assert.deepEqual(broken.checked.sort(), ['packages/a', 'packages/b'], 'only what changed and what depends on it');
  const [failure] = Object.values(broken.failures);
  assert.deepEqual([failure.file, failure.by.lane, failure.known], ['packages/b/src/use.ts', 'TWO', true]);
  assert.match(broken.events[0], /^NEW types .*TS2322.*make the value a text/u);
  assert.equal(told().length, 2);
  assert.match(told()[1], /make the value a text.*packages\/b\/src\/use\.ts.*TS2322/u);

  write('packages/b/messages', "src/use.ts(7,10): error TS2322: Type 'string' is not assignable to type 'number'.\n");
  commit('docs: move it down', 'FOUR');
  assert.deepEqual((await types()).events, [], 'a moved line is not a new failure');
  assert.equal(told().length, 2, 'a Lane hears of an error once');

  write('packages/b/package.json', JSON.stringify({ name: 'b', dependencies: { a: 'workspace:*' }, scripts: { typecheck: 'echo no memory; exit 3' } }));
  commit('chore: break the command', 'FIVE');
  const unread = await types();
  assert.match(render({ types: unread }, { restart: 'R' }), /types\*\*: NOT COMPLETE at [^\n]*(?:\n  - [^\n]*)*, 1 errors[\s\S]*not run: types of packages\/b: .*no memory/u);
  assert.equal(Object.keys(unread.failures).length, 1, 'what was known stays open');

  write('packages/b/package.json', JSON.stringify({ name: 'b', dependencies: { a: 'workspace:*' }, scripts: { typecheck } }));
  write('packages/b/messages', '');
  commit('fix: repair both', 'SIX');
  const repaired = await types();
  assert.deepEqual([repaired.failures, repaired.packages['packages/b'].reason], [{}, undefined]);
  assert.match(repaired.events[0], /^GONE types /u);
  assert.match(render({ types: repaired }, { restart: 'R' }), /\| TWO \| 1 → 0 \| 0 \|/u, 'a Lane sees what its repairs did');

  write('packages/a/src/value.ts', 'export const value = 2;\n');
  write('packages/c/src/own.ts', 'export const own = 2;\n');
  commit('feat: change two of the three', 'SIX');
  assert.deepEqual((await types()).checked, ['packages/c', 'packages/a', 'packages/b'], 'packages with a change of their own come before those that only depend on one, and the one read longest ago first');

});

test('names what only the build of a package finds with the commit that made it, and builds only what a landing reaches', async t => {
  const { repo, write, commit, start, entry } = repository(t);
  // In place of the build command. Several packages build at once, so what they print comes before how each of them ended.
  write('scripts/workspaces/ensureWorkspacePackagesBuiltCli.mjs', `import { spawnSync } from 'node:child_process';
const made = process.argv.slice(3).map(name => [name, spawnSync('sh', ['build.sh'], { cwd: 'packages/' + name, encoding: 'utf8' })]);
const failed = made.filter(([, { status }]) => status);
for (const [, { stdout }] of made) process.stdout.write(stdout);
for (const [name, { status }] of made) if (name !== 'reader' || !failed.some(([one]) => one === 'b')) console.log('[workspace-build] ' + name + ': ' + (status ? 'failed' : 'rebuilt') + '; work=1ms queue=0ms');
if (failed.length) { console.error('WorkspacePackageBuildError: pnpm failed (code=1, sig=null)\\n' + failed[0][1].stdout); process.exitCode = 1; }
`);
  for (const [name, dependencies] of [['a', {}], ['b', {}], ['other', {}], ['reader', { b: 'workspace:*' }]]) {
    write(`packages/${name}/package.json`, JSON.stringify({ name, dependencies, scripts: { build: 'sh build.sh' } }));
    write(`packages/${name}/build.sh`, 'echo made\n');
    write(`packages/${name}/src/${name}.ts`, 'export const value = 1;\n');
  }
  start();
  write('.project/tmp/TWO/FROM-P03.md', '- an older word\n');
  const told = () => readFileSync(join(repo, '.project/tmp/TWO/FROM-P03.md'), 'utf8').trim().split('\n').slice(1);
  const asked = () => { const text = existsSync(join(repo, 'asked')) ? readFileSync(join(repo, 'asked'), 'utf8') : ''; rmSync(join(repo, 'asked'), { force: true }); assert.ok(!text || text.includes('--large --queue-first '), text); return [...text.matchAll(/--skip-plugin-publication (.*)/gu)].map(([, names]) => names); };
  const check = await import(pathToFileURL(join(repo, 'scripts/landed/check.mjs')));
  const builds = async () => {
    const events = [];
    await check.builds({ entry, sha: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repo, encoding: 'utf8' }).trim(), tell: message => events.push(...message.events ?? []) });
    return events;
  };
  assert.deepEqual([await builds(), entry.failures, entry.unbuilt, asked()], [[], {}, undefined, ['a b other reader']]);
  assert.deepEqual([await builds(), asked()], [[], []], 'nothing landed');

  write('packages/a/build.sh', "echo \"src/a.ts(3,1): error TS2883: No name without '$TMPDIR/tmp/happier-workspace-capture.1.2/repo/packages/b'.\"; echo '[workspace-build] a: undeclared; the JavaScript is new, 1 declarations could not be written: src/a.ts'\n");
  write('packages/a/src/a.ts', 'export const value = 2;\n');
  write('packages/b/build.sh', 'echo "Error: no page was made"; echo "- one file is missing"; echo two; echo three; echo four; exit 1\n');
  commit('feat: break two builds', 'TWO');
  const events = await builds();
  assert.deepEqual(asked(), ['a b reader']);
  assert.match(events[0], /^NEW types packages\/a\/src\/a\.ts\(3\): TS2883: No name without 'packages\/b'\. <- .*break two builds/u);
  assert.match(events[1], /^NEW types packages\/b\/: it does not build: .*no page was made.*one file is missing.* <- .*break two builds/u);
  assert.equal(events.length, 2);
  assert.equal(told().length, 2);
  assert.match(entry.unbuilt, /^the build of 1 packages, they need one that failed: packages\/reader$/u);

  write('packages/other/src/other.ts', 'export const value = 2;\n');
  write('packages/other/build.sh', 'exit 137\n');
  commit('feat: go on', 'TWO');
  const launcher = readFileSync(join(repo, 'apps/stack/bin/hstack-exec'), 'utf8');
  writeFileSync(join(repo, 'apps/stack/bin/hstack-exec'), `${launcher}exit 137\n`);
  assert.deepEqual([await builds(), entry.unbuilt.includes('packages/other')], [[], true], 'what was killed is no result');
  assert.doesNotMatch(entry.unbuilt, /need one that failed/u);
  writeFileSync(join(repo, 'apps/stack/bin/hstack-exec'), launcher);

  for (const name of ['a', 'b', 'other']) write(`packages/${name}/build.sh`, 'echo made\n');
  commit('fix: build all of them', 'TWO');
  assert.deepEqual((await builds()).map(event => event.slice(0, 27)), ['GONE types packages/a/src/a', 'GONE types packages/b/: it ']);
  assert.deepEqual([entry.failures, entry.unbuilt], [{}, undefined]);

  // Many use b. Its own build comes at once, theirs in turns, those that waited longest first.
  asked();
  for (let i = 10; i < 25; i += 1) {
    write(`packages/r${i}/package.json`, JSON.stringify({ name: `r${i}`, dependencies: { b: 'workspace:*' }, scripts: { build: 'sh build.sh' } }));
    write(`packages/r${i}/build.sh`, 'echo made\n');
  }
  commit('feat: use b in many places', 'TWO');
  await builds();
  assert.match(entry.unbuilt, /^the build of 3 more packages that use a changed one: they come in the next rounds$/u);
  await builds();
  assert.equal(entry.unbuilt, undefined);
  assert.equal(new Set(asked().join(' ').split(' ')).size, 15);
  write('packages/b/src/b.ts', 'export const value = 3;\n');
  commit('feat: change b', 'TWO');
  await builds();
  const [first] = asked();
  assert.match(first, /^b /u);
  assert.equal(first.split(' ').length, 13);
});

test('the same message in many files is one letter, to the Lane of the commit they all name or to that of the check', async t => {
  const { repo, write, commit, start, types } = repository(t);
  const typecheck = 'cat messages; test ! -s messages';
  for (const name of ['a', 'b']) write(`packages/${name}/package.json`, JSON.stringify({ name, scripts: { typecheck } }));
  const files = Array.from({ length: 20 }, (_, i) => `src/f${i}.ts`);
  const change = (name, list, value) => { for (const path of list) write(`packages/${name}/${path}`, `export const value = ${value};\n`); };
  for (const name of ['a', 'b']) { write(`packages/${name}/messages`, ''); change(name, files, 1); }
  start();
  for (const lane of ['TWO', 'THREE', 'LANDED-CHECK']) write(`.project/tmp/${lane}/FROM-P03.md`, '');
  const told = lane => readFileSync(join(repo, `.project/tmp/${lane}/FROM-P03.md`), 'utf8').split('\n').filter(Boolean);
  await types();
  change('a', files.slice(0, 10), 2);
  commit('feat: change ten', 'TWO');
  change('a', files.slice(10), 2);
  const missing = files.map((path, i) => `${path}(1,1): error TS2741: Property 'MODE' is missing in type '{ n: ${i} }' but required in type 'Env'.\n`).join('');
  write('packages/a/messages', `${missing}src/f0.ts(2,1): error TS2322: Type 'string' is not assignable to type 'number'.\n`);
  commit('feat: change the other ten', 'THREE');
  assert.equal(Object.keys((await types()).failures).length, 21);
  assert.deepEqual([told('TWO').length, told('THREE').length, told('LANDED-CHECK').length], [1, 0, 1]);
  assert.match(told('TWO')[0], /change ten: .*TS2322/u, 'an error of its own still goes to its Lane');
  assert.match(told('LANDED-CHECK')[0], /20 times in 20 files: .*TS2741: Property 'MODE'/u);

  change('b', files, 2);
  write('packages/b/messages', missing);
  commit('feat: change all of them', 'TWO');
  await types();
  assert.deepEqual([told('TWO').length, told('LANDED-CHECK').length], [2, 1]);
  assert.match(told('TWO')[1], /change all of them, 20 times in 20 files/u);
});

test('an interrupted reading leaves the one before as it was, and says so until the next complete one', async t => {
  const { write, commit, start, types, entry } = repository(t);
  const says = (messages, ending = '') => {
    write('apps/ui/messages', messages.map(([file, error]) => `${file}(1,1): error TS1: ${error}\n`).join('') + ending);
    write('apps/ui/package.json', JSON.stringify({ name: 'ui', scripts: { typecheck: 'cat messages; test ! -s messages' } }));
  };
  says([['src/one.ts', 'One']]);
  start();
  const complete = structuredClone((await types()).packages['apps/ui']);
  says([['src/two.ts', 'Two'], ['src/three.ts', 'Three']], '[typecheck-failure] compiler: exit=unavailable signal=SIGTERM reason=compiler-signal project=tsconfig.source.json\n');
  commit('feat: go on', 'TWO');
  const cut = await types();
  write('notes.md', 'x\n');
  commit('docs: unrelated', 'THREE');
  const later = await types();
  for (const now of [cut, later]) {
    const page = render({ types: now }, { restart: 'R' });
    const own = now.packages['apps/ui'];
    assert.deepEqual(Object.values(now.failures).map(({ text }) => text), ['apps/ui/src/one.ts(1): TS1: One']);
    assert.deepEqual([own.sha, own.seconds, own.projects], [complete.sha, complete.seconds, complete.projects]);
    assert.match(page, new RegExp(`\\| apps/ui \\| 1 \\| 0 \\| [^\\n]*\\| ${complete.sha.slice(0, 11)}, tried ${now.sha.slice(0, 11)} and interrupted, see below`, 'u'));
    assert.match(page, new RegExp(`- not run: types of apps/ui: tried ${now.sha.slice(0, 11)}, interrupted after \\d+ s on right, 2 errors seen until then: [^\\n]*SIGTERM`, 'u'));
  }
  write('apps/ui/package.json', JSON.stringify({ name: 'ui', scripts: { typecheck: 'echo building package b; exit 124' } }));
  commit('fix: take too long', 'FOUR');
  assert.match((await types()).packages['apps/ui'].reason, /stopped after \d+ minutes; it said last: [^\n]*building package b/u);
  says([]);
  commit('fix: repair all', 'FIVE');
  const repaired = await types();
  assert.deepEqual([repaired.failures, repaired.packages['apps/ui'].reason], [{}, undefined]);
  assert.doesNotMatch(render({ types: repaired }, { restart: 'R' }), /tried|SIGTERM/u);
});

test('an error that another package\'s check reports is left out, until the own check reports it or if there is none', async t => {
  const { write, commit, start, types } = repository(t);
  const typecheck = 'cat messages; test ! -s messages';
  for (const name of ['a', 'b', 'without']) {
    write(`packages/${name}/package.json`, JSON.stringify({ name, scripts: name === 'without' ? {} : { typecheck } }));
    write(`packages/${name}/messages`, '');
  }
  write('packages/a/src/value.ts', "import '@/own';\n");
  start();
  await types();
  const error = "error TS2307: Cannot find module '@/own'.\n";
  write('packages/b/messages', `../a/src/value.ts(1,1): ${error}src/use.ts(1,1): ${error}../without/x.ts(1,1): ${error}`);
  write('packages/b/src/use.ts', "import '../../a/src/value.ts';\n");
  write('packages/without/x.ts', '');
  commit('test: import the source of a', 'TWO');
  const page = render({ types: await types() }, { restart: 'R' });
  assert.match(page, /\| packages\/b \| 1 \| 0 \|/u);
  assert.doesNotMatch(page, /\| packages\/a \||a\/src\/value\.ts/u);
  assert.match(page, /### TWO \(2\)(?=[^#]*b\/src\/use\.ts)(?=[^#]*without\/x\.ts)/u);
  assert.match(page, /Left out, [^\n]*: 1 in files of packages\/a from the check of packages\/b\./u);
  write('packages/a/messages', `src/value.ts(1,1): ${error}`);
  write('packages/a/src/value.ts', "import '@/own'; // again\n");
  commit('refactor: lose the module', 'THREE');
  const own = await types();
  assert.deepEqual(Object.values(own.failures).filter(({ file }) => file.includes('/a/')).map(({ folder, by }) => [folder, by.lane]), [['packages/a', 'THREE']]);
  assert.match(render({ types: own }, { restart: 'R' }), /\| packages\/a \| 1 \| 0 \|/u);
});

test('reads each large package in a run of its own, before no other run, and all of them whenever they change', async t => {
  const { repo, write, commit, start, types, entry } = repository(t);
  for (const folder of ['apps/ui', 'apps/cli', 'packages/a', 'packages/tests']) {
    write(`${folder}/package.json`, JSON.stringify({ name: folder.split('/')[1], scripts: { typecheck: 'true' } }));
    write(`${folder}/src/own.ts`, "import 'node:fs';\nexport const own = 1;\n");
  }
  write('apps/ui/package.json', JSON.stringify({ name: 'ui', scripts: { typecheck: 'echo "src/own.ts(1,1): error TS1: One"; exit 1' } }));
  write('apps/cli/package.json', JSON.stringify({ name: 'cli', scripts: { typecheck: 'echo "[typecheck-failure] preparation:CYCLE"; echo "[typecheck-reference-cycle] one.json -> two.json -> one.json"; exit 3' } }));
  start();
  const first = await types();
  assert.match(first.packages['apps/cli'].reason, /one\.json -> two\.json/u);
  assert.match(lastChecked(first), new RegExp(`^# apps/ui: last checked \\d{4}[^\n]* UTC at ${first.sha.slice(0, 11)}$`, 'mu'));
  assert.deepEqual([first.checked, Object.keys(first.failures).length, first.events], [['apps/ui', 'apps/cli', 'packages/tests', 'packages/a'], 1, []], 'a first reading is where counting starts, not news');
  const asked = readFileSync(join(repo, 'asked'), 'utf8').trim().split('\n');
  assert.ok(asked.every(line => line.includes('--queue-first=always ')), 'the readings of the types go before all runs that wait');
  assert.deepEqual(Object.keys(first.notes), ['apps/ui'], 'what did not get to its end has no counts');
  assert.match(first.notes['apps/ui'], new RegExp(`^1 different errors in product code, 0 in tests at ${first.sha.slice(0, 11)}.*LANDED-types\\.txt.*apps/ui/`, 'u'));
  for (const folder of ['apps/ui', 'apps/cli', 'packages/a']) write(`${folder}/src/own.ts`, "import 'node:fs';\nexport const own = 2;\n");
  commit('feat: change both', 'ONE');
  const second = await types();
  assert.deepEqual([...second.checked].sort(), ['apps/cli', 'apps/ui', 'packages/a']);
});

test('Server, App, CLI and Protocol each have a turn of their own', async t => {
  const { repo, write, start, entry } = repository(t);
  const apps = ['apps/server', 'apps/ui', 'apps/cli'];
  for (const folder of [...apps, 'packages/protocol', 'packages/a']) write(`${folder}/package.json`, JSON.stringify({ name: folder.split('/')[1], scripts: { typecheck: 'true' } }));
  start();
  const check = await import(pathToFileURL(join(repo, 'scripts/landed/check.mjs')));
  const sha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repo, encoding: 'utf8' }).trim();
  const turns = [];
  for (const large of check.LARGE) {
    const started = [];
    await check.types({ entry, sha, large, tell: ({ now }) => started.push(...now ?? []) });
    turns.push(started);
  }
  assert.deepEqual(turns, [...apps.map(folder => [folder]), [], ['packages/protocol']]);
});

test('names a regular expression that the setup package refuses, with file, line and Lane, until it is escaped', async t => {
  const { repo, write, commit, start, types } = repository(t);
  // The own check of the package build, and the esbuild it runs behind.
  for (const name of ['sourceRuntimeEntries', 'sourceRuntimeDependencies', 'cliRuntimeSidecars']) cpSync(join(tooling, `packages/cli-common/${name}.mjs`), join(repo, `packages/cli-common/${name}.mjs`));
  mkdirSync(join(repo, 'node_modules'));
  symlinkSync(realpathSync(createRequire(join(tooling, 'packages/cli-common/package.json')).resolve('esbuild/package.json').replace(/\/package\.json$/u, '')), join(repo, 'node_modules/esbuild'));
  write('packages/a/package.json', JSON.stringify({ name: 'a', scripts: { typecheck: 'true' } }));
  write('packages/a/src/one.ts', 'export const one: string = "\u00e9"; // \u00e9\n');
  write('scripts/testing/migrations/lib/extensionImportBoundaries.ts', 'export const validateExtensionImportBoundaries = () => ({ violations: [] });\n');
  start();
  await types();
  const rule = "// \u03c2\nexport const word = '\u03c2';\nexport const rule: RegExp = /\u03c2/gu;\n";
  write('packages/a/src/one.ts', rule);
  write('packages/a/src/one.test.ts', rule);
  write('packages/plugins/b/src/ui/page.ts', rule);
  commit('feat: a rule', 'TWO');
  const red = await types();
  assert.deepEqual(Object.values(red.failures).map(({ text, by }) => [text.replace(/: byte.*/u, ''), by.lane]), [['packages/a/src/one.ts(3): a regular expression with a character that is not ASCII; the setup package and the installer refuse it, write it as \\u....', 'TWO']]);
  assert.match(red.events.join('\n'), /NEW types packages\/a\/src\/one\.ts\(3\)/u);
  write('packages/a/notes.md', 'a note\n');
  commit('docs: add a note', 'THREE');
  assert.equal(Object.keys((await types()).failures).length, 1);
  write('packages/a/src/one.ts', "export const rule: RegExp = /\\u03c2/gu;\n");
  commit('fix: escape it', 'TWO');
  assert.deepEqual((await types()).failures, {});
});

test('names a forbidden import that a landing brings into a plugin, and none that was there before', async t => {
  const { write, commit, start, types } = repository(t);
  write('packages/a/package.json', JSON.stringify({ name: 'a', scripts: { typecheck: 'true' } }));
  const checker = 'scripts/testing/migrations/lib/extensionImportBoundaries.ts';
  write(checker, `export const validateExtensionImportBoundaries = ({ inventory }) => ({ violations: inventory.flatMap(({ filePath, content }) =>
    [...content.matchAll(/'(@happier-dev\\/protocol[^']*)'/gu)].map(([, specifier]) => ({ filePath, specifier, kind: 'forbidden', details: 'use the SDK' }))) });`);
  const plugin = 'packages/plugins/b/src/own.ts';
  write(plugin, "import '@happier-dev/protocol/old';\n");
  start();
  await types();
  write(plugin, "import '@happier-dev/protocol/old';\nimport '@happier-dev/protocol/new';\n");
  write('packages/plugins/b/src/own.test.ts', "import '@happier-dev/protocol/new';\n");
  commit('feat: import more', 'TWO');
  const named = ({ failures }) => Object.values(failures).map(({ text, by }) => [text, by.lane]);
  const expected = [[`${plugin}: forbidden @happier-dev/protocol/new: use the SDK`, 'TWO']];
  assert.deepEqual(named(await types()), expected);
  write('packages/a/notes.md', 'a note\n');
  commit('docs: add a note', 'THREE');
  assert.deepEqual(named(await types()), expected);
  write(plugin, "import '@happier-dev/protocol/old';\n");
  commit('fix: import less', 'TWO');
  assert.deepEqual(named(await types()), []);
});

test('reads first what was never read and changed lately', async t => {
  const { write, commit, start, types } = repository(t);
  const add = folder => { write(`${folder}/package.json`, JSON.stringify({ name: folder.split('/')[1], scripts: { typecheck: 'true' } })); write(`${folder}/src/own.ts`, "import 'node:fs';\n"); };
  for (const folder of ['packages/a', 'packages/protocol']) add(folder);
  start();
  await types();
  write('packages/a/src/own.ts', "import 'node:os';\n");
  add('packages/z');
  commit('feat: add one, change one', 'ONE');
  assert.deepEqual((await types()).checked, ['packages/z', 'packages/a']);
});
test('the times of a reading survive an error line that comes in pieces, the last after the command has ended', async t => {
  const { write, start, types } = repository(t);
  const measured = JSON.stringify({ project: 'source-tsconfig.core.json', maxRssKiB: 1048576, elapsedMs: 100 });
  write('apps/cli/package.json', JSON.stringify({ name: 'cli', scripts: { typecheck: 'sh check.sh' } }));
  write('apps/cli/check.sh', `sleep 1; printf 'src/own.ts(1,1): error '; sleep 0.3; echo '[typescript] ${measured}' >&2; { sleep 0.6; echo 'TS1: One'; } & exit 1\n`);
  write('apps/cli/src/own.ts', "import 'node:fs';\n");
  start();
  const { failures, packages: { 'apps/cli': one } } = await types();
  assert.deepEqual(Object.values(failures).map(({ text }) => text), ['apps/cli/src/own.ts(1): TS1: One']);
  assert.deepEqual([one.projects, one.waited, one.prepared >= 1], [['core 1.0 GB 0 s'], 0, true]);
});

test('without the database clients a reading is no result, whatever its compiler says', async t => {
  const { repo, write, commit, start, types } = repository(t);
  write('packages/a/package.json', JSON.stringify({ name: 'a', scripts: { typecheck: 'cat messages; exit 1' } }));
  write('packages/a/messages', 'src/value.ts(1,1): error TS1: No client\n');
  write('packages/a/src/value.ts', "import 'node:fs';\n");
  start();
  const launcher = readFileSync(join(repo, 'apps/stack/bin/hstack-exec'), 'utf8');
  write('apps/stack/bin/hstack-exec', launcher.replace('running on right', 'the database clients could not be generated'));
  commit('fix: break the clients', 'ONE');
  const without = await types();
  assert.deepEqual(without.failures, {});
  assert.match(render({ types: without }, { restart: 'R' }), /not run: types of packages\/a: tried \w{11}, interrupted after \d+ s: the database clients could not be generated/u);
});

test('a reading whose projects do not list the files they read is no result', async t => {
  const { write, commit, start, types } = repository(t);
  write('packages/a/package.json', JSON.stringify({ name: 'a', scripts: { typecheck: 'cat messages; exit 1' } }));
  write('packages/a/messages', 'src/value.ts(1,1): error TS1: One\n');
  write('packages/a/src/value.ts', "import 'node:fs';\n");
  start();
  const before = await types();
  write('packages/a/messages', "src/value.ts(3,1): error TS6307: File 'src/other.ts' is not listed within the file list of project 'tsconfig.json'. Projects must list all files.\n");
  commit('fix: divide the files wrongly', 'ONE');
  const after = await types();
  assert.deepEqual(after.failures, before.failures);
  assert.match(render({ types: after }, { restart: 'R' }), /not run: types of packages\/a: tried \w{11}, interrupted after \d+ s[^\n]*value\.ts\(3\): TS6307/u);
});

test('a file without a declaration is named once, by its own error, and by those who import it only if it has none', () => {
  const root = '/home/one/.happier-stack/run/runs/large-1/';
  const follows = (from, file) => `${from}(1,1): error TS6305: Output file '${root}out/${file}.d.ts' has not been built from source file '${root}packages/a/${file}.ts'.`;
  const output = [follows('src/one.ts', 'src/broken'), follows('src/two.ts', 'src/outdated'), 'src/broken.ts(2,1): error TS4058: No name.'].join('\n');
  assert.deepEqual([...diagnostics(output, 'packages/a').values()].map(({ file }) => file), ['packages/a/src/two.ts', 'packages/a/src/broken.ts']);
});

test('an error stays the same one on another worker', () => {
  const at = root => [...diagnostics(`${root}packages/a/src/x.ts(1,1): error TS2322: Type 'import("${root}node_modules/.pnpm/zod/index").Z' is not assignable.`, 'packages/a')];
  assert.deepEqual(at('/home/one/.happier-stack/run/runs/large-1/'), at('/srv/two/.happier-stack/run/runs/large-3/'));
  const shared = root => [...diagnostics(`src/x.ts(1,1): error TS2322: Type 'import("${root}/node_modules/.pnpm/zod/index").Z' is not assignable.`, 'packages/a').keys()];
  assert.deepEqual(shared('/home/one/.happier-stack/run/mirrors/a-1/installed-12-3'), shared('/srv/two/.happier-stack/run/mirrors/b-2/installed-45-6'));
  assert.equal(at('/home/one/.happier-stack/run/runs/large-1/')[0][1].file, 'packages/a/src/x.ts');
  const cut = (place, path) => [...diagnostics(`x.ts(1,2): error TS1: Type '{ a: typeof import("/home/one/.happier-stack/run/runs/${place}/${path}...' is wrong\n`, 'packages/a').keys()];
  assert.deepEqual(cut('large-9', 'packages'), cut('large-10', 'package'));
});

function landingRepository(t) {
  const home = mkdtempSync(join(tmpdir(), 'landed-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const repo = join(home, 'repo');
  const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' });
  const write = (path, text) => writeFileSync(join(repo, path), text);
  execFileSync('git', ['init', '-q', '--bare', '-b', 'v0.3', join(home, 'origin')]);
  execFileSync('git', ['clone', '-q', join(home, 'origin'), repo], { stdio: 'ignore' });
  for (const [key, value] of [['user.name', 'Test'], ['user.email', 'test@example.com']]) git('config', key, value);
  git('switch', '-qc', 'v0.3');
  cpSync(source, join(repo, 'scripts/landed'), { recursive: true });
  const paths = 'apps/stack/scripts/utils/test/test_paths.mjs';
  cpSync(join(tooling, paths), join(repo, paths));
  cpSync(join(tooling, 'scripts/git/commitFromPrivateIndex.mjs'), join(repo, 'scripts/git/commitFromPrivateIndex.mjs'));
  // What generated.mjs imports.
  for (const path of ['packages/plugin-sdk/scripts/apiSurface.mjs', 'scripts/api-governance']) cpSync(join(tooling, path), join(repo, path), { recursive: true });
  const push = (subject, lane = 'ONE') => { git('add', '-A'); git('commit', '-qm', `${subject}\n\nLane: ${lane}`); git('push', '-q', 'origin', 'v0.3'); };
  return { home, repo, git, write, push };
}

test('lands generated files unless somebody changed them since, and points the ref at the source they were made from', async t => {
  const { home, repo, git, write, push } = landingRepository(t);
  for (const name of ['a', 'b', 'c']) write(`${name}.json`, name === 'c' ? 'old\n' : 'kept\nold\n');
  push('feat: start');
  const sha = git('rev-parse', 'HEAD').trim();
  for (const name of ['a', 'b', 'c']) write(`${name}.json`, name === 'c' ? 'made\n' : 'kept\nmade\n');
  const patches = Object.fromEntries(['a.json', 'b.json', 'c.json'].map(path => [path, git('diff', '--binary', '--', path)]));
  write('a.json', 'kept\nold\n');
  write('c.json', 'old\n');
  write('b.json', 'by hand\n');
  push('fix: change it by hand');
  const { land } = await import(pathToFileURL(join(repo, 'scripts/landed/check.mjs')).href);
  const current = () => [join(home, 'origin'), repo].map(at => execFileSync('git', ['for-each-ref', '--format=%(objectname)', 'refs/p03/generated-current'], { cwd: at, encoding: 'utf8' }).trim());
  const at = (...args) => git('rev-parse', ...args).trim();
  await land({}, sha, home);
  const [first] = current();
  assert.equal(at(`${first}^{tree}`), at(`${sha}^{tree}`), 'nothing out of date: the checked source');
  await land({}, sha, home);
  await land({ 'a.json': 'broken' }, sha, home);
  await land(patches, sha, home, false);
  assert.deepEqual(current(), [first, first], 'the same files again, a patch that does not apply, and a trial leave it');
  assert.match(await land(patches, sha, home), /^2 generated files made at \w+, without 1 that changed since, or the others of their script: landed/u);
  assert.deepEqual(['a.json', 'b.json', 'c.json'].map(path => git('show', `origin/v0.3:${path}`)), ['kept\nmade\n', 'by hand\n', 'made\n']);
  assert.match(readFileSync(join(home, 'generated.message'), 'utf8'), /Lane: LANDED-CHECK/u);
  const landed = at('origin/v0.3');
  const [made, there] = current();
  assert.equal(there, made);
  assert.deepEqual(['a.json', 'b.json', 'c.json'].map(path => git('show', `${made}:${path}`)), ['kept\nmade\n', 'kept\nmade\n', 'made\n'], 'all files as they were made, and nothing that landed since');
  assert.deepEqual([at(`${made}^1`), at(`${made}^2`)], [sha, first], 'after its source and after the one before, so that Git only moves it forward');
  assert.match(execFileSync('git', ['reflog', 'show', 'refs/p03/generated-current'], { cwd: repo, encoding: 'utf8' }), new RegExp(made.slice(0, 7), 'u'), 'its reader watches the reflog');
  assert.match(await land({}, landed, home, true, { needed: ['plugins.ts'], site: [] }), /generated-current stays: not every generator ran/u);
  assert.match(await land({}, landed, home, true, { needed: [], site: ['route-meta.mjs'] }), /generated-current is at \w+, made of \w+, with older files of route-meta\.mjs$/u);
  assert.equal(at(`${current()[0]}^1`), landed, 'a website text holds up no package');
});

test('files of one script land together or not at all', async t => {
  const { home, repo, git, write, push } = landingRepository(t);
  const folder = 'apps/ui/sources/components/terminal/xterm/webview';
  const [assets, helpers] = ['Assets', 'Helpers'].map(part => `${folder}/xtermWebView${part}.generated.ts`);
  mkdirSync(join(repo, folder), { recursive: true });
  for (const name of [assets, helpers, 'other.json']) write(name, 'old\n');
  push('feat: start');
  const sha = git('rev-parse', 'HEAD').trim();
  for (const name of [assets, helpers, 'other.json']) write(name, 'made\n');
  const patches = Object.fromEntries([assets, helpers, 'other.json'].map(path => [path, git('diff', '--binary', '--', path)]));
  for (const name of [helpers, 'other.json']) write(name, 'old\n');
  write(assets, 'landed since\n');
  push('fix: change one of the two');
  const { land } = await import(pathToFileURL(join(repo, 'scripts/landed/check.mjs')).href);
  await land(patches, sha, home);
  assert.deepEqual([assets, helpers, 'other.json'].map(path => git('show', `origin/v0.3:${path}`)), ['landed since\n', 'old\n', 'made\n']);
});

test('keeps the failed generated landing visible at the same revision', async t => {
  const { home, repo, git, write, push } = landingRepository(t);
  write('made.json', 'old\n');
  push('feat: start');
  const sha = git('rev-parse', 'HEAD').trim();
  const worker = join(home, 'worker');
  mkdirSync(worker);
  execFileSync('git', ['clone', '-q', join(home, 'origin'), join(worker, 'repo')]);
  writeFileSync(join(worker, 'repo/scripts/landed/generated.mjs'), `
    import { writeFileSync } from 'node:fs';
    export function writeGenerated() {
      writeFileSync('made.json', 'made\\n');
      return { changed: ['made.json'], failed: [] };
    }`);
  mkdirSync(join(worker, 'repo/node_modules'));
  writeFileSync(join(worker, 'repo/node_modules/.modules.yaml'), '');
  const workerState = join(worker, 'state.json');
  writeFileSync(workerState, JSON.stringify({ installed: sha, generated: { failures: {} } }));
  for (const [name, value] of Object.entries({ Steps: 'generated', Worker: 'here', WorkerDir: worker, Lands: 'generated' })) {
    git('config', `happier.landed${name}`, value);
  }
  const hook = join(home, 'origin/hooks/update');
  writeFileSync(hook, '#!/bin/sh\nif [ "$1" = refs/heads/v0.3 ]; then echo "delivery refused" >&2; exit 1; fi\n', { mode: 0o755 });
  const out = join(home, 'out');
  const pageFile = join(out, 'LANDED.md');
  const round = async () => {
    rmSync(pageFile, { force: true });
    const follower = spawn(process.execPath, ['scripts/landed/check.mjs', '--follow', out], {
      cwd: repo, env: { ...process.env, LANDED_CHECK_LIMITED: '1' }, stdio: 'inherit',
    });
    const closed = once(follower, 'close');
    try {
      for (let i = 0; i < 100; i += 1) {
        await new Promise(next => setTimeout(next, 100));
        if (!existsSync(pageFile)) continue;
        const page = readFileSync(pageFile, 'utf8');
        if (!page.includes('Running now:')) return page;
      }
      assert.fail('the generated round did not finish');
    } finally {
      follower.kill();
      await closed;
    }
  };

  const failure = (await round()).match(/^  - .*NOT landed[^\n]*delivery refused[^\n]*/mu)?.[0];
  assert.ok(failure, 'the first round reports the push failure');
  assert.equal(git('rev-parse', 'origin/v0.3').trim(), sha);
  assert.equal(JSON.parse(readFileSync(workerState, 'utf8')).generated.sha, sha);

  rmSync(hook);
  const page = await round();
  assert.equal(git('show', 'origin/v0.3:made.json'), 'old\n');
  assert.ok(page.includes(failure), 'the second round retains the original landing failure');
  assert.match(page, /standing still[^\n]*delivery refused/u);

  write('source.txt', 'new source\n');
  push('fix: change the source');
  git('-C', join(worker, 'repo'), 'pull', '--ff-only');
  const recovered = await round();
  assert.equal(git('show', 'origin/v0.3:made.json'), 'made\n');
  assert.match(recovered, /generated\*\*: green/u);
  assert.doesNotMatch(recovered, /standing still|delivery refused/u);

  // The same for the state that others build from, although the files themselves landed.
  writeFileSync(join(worker, 'repo/scripts/landed/generated.mjs'), `
    import { readFileSync, writeFileSync } from 'node:fs';
    export function writeGenerated() {
      writeFileSync('made.json', readFileSync('source.txt'));
      return { changed: ['made.json'], failed: [] };
    }`);
  const newSource = text => {
    write('source.txt', text);
    push('fix: change the source again');
    writeFileSync(join(worker, 'repo/made.json'), git('-C', join(worker, 'repo'), 'show', 'HEAD:made.json'));
    git('-C', join(worker, 'repo'), 'pull', '--ff-only');
  };
  writeFileSync(hook, '#!/bin/sh\nif [ "$1" = refs/p03/generated-current ]; then echo "state refused" >&2; exit 1; fi\n', { mode: 0o755 });
  newSource('second\n');
  assert.match(await round(), /standing still[^\n]*state refused/u);
  assert.equal(git('show', 'origin/v0.3:made.json'), 'second\n');
  rmSync(hook);
  assert.match(await round(), /standing still[^\n]*state refused/u, 'a round without new source keeps it');
  newSource('third\n');
  assert.doesNotMatch(await round(), /standing still|state refused/u);

  // A generator that fails is named with its message. After a quarter of an hour the line asks the coordinator.
  const note = join(out, 'NOW.md');
  writeFileSync(note, '# Now\n');
  writeFileSync(join(worker, 'repo/scripts/landed/generated.mjs'), `
    export const writeGenerated = () => ({ changed: [], failed: [{ name: 'plugins.ts', writes: ['made.json'], reason: "Error: Plugin 'notes' changed 'list'" }] });`);
  newSource('newer source\n');
  await round();
  assert.match(readFileSync(note, 'utf8'), /generated files: standing still[^\n]*plugins\.ts: Error: Plugin 'notes' changed 'list'/u);
  const stateFile = join(out, 'landed-state.json');
  const state = JSON.parse(readFileSync(stateFile, 'utf8'));
  state.still.since -= 16 * 60_000;
  writeFileSync(stateFile, JSON.stringify(state));
  await round();
  assert.match(readFileSync(note, 'utf8'), /generated files: NEEDS P03: standing still[^\n]*plugins\.ts/u);

  // On 28 December 2026 nobody told the Lane whose plugin stopped every Stack.
  const told = join(repo, '.project/tmp/NOTES/FROM-P03.md');
  mkdirSync(dirname(told), { recursive: true });
  writeFileSync(join(repo, '.git/info/exclude'), '.project\n');
  writeFileSync(told, '- an older word\n');
  writeFileSync(join(worker, 'repo/scripts/landed/generated.mjs'), `
    export const writeGenerated = () => ({ changed: [], failed: [{ name: 'plugins.ts', writes: ['made.json'], file: 'packages/plugins/notes/', reason: 'notes: a role is missing' }] });`);
  mkdirSync(join(repo, 'packages/plugins/notes'), { recursive: true });
  write('packages/plugins/notes/role.ts', 'export {};\n');
  push('feat: add a role', 'NOTES');
  write('source.txt', 'newest source\n');
  push('fix: something else', 'OTHER');
  git('-C', join(worker, 'repo'), 'pull', '--ff-only');
  await round();
  await round();
  const words = readFileSync(told, 'utf8').trim().split('\n');
  assert.equal(words.length, 2, 'one word, once');
  assert.match(words[1], /add a role: generator plugins\.ts: notes: a role is missing/u);

  // What the feature policies' script writes is ignored by Git, but the packages read it.
  writeFileSync(join(worker, 'repo/scripts/landed/generated.mjs'), `
    export const writeGenerated = () => ({ changed: [], failed: [{ name: 'policies.mjs', writes: [], reason: 'Error: no policy' }, { name: 'route-meta.mjs', writes: ['apps/website/src/a.json'], reason: 'Error: no route' }] });`);
  write('source.txt', 'source without a policy\n');
  push('fix: change the source once more', 'OTHER');
  git('-C', join(worker, 'repo'), 'pull', '--ff-only');
  await round();
  assert.deepEqual(JSON.parse(readFileSync(workerState, 'utf8')).generated.missing, { needed: ['policies.mjs'], site: ['route-meta.mjs'] });
});

// On 30 December 2026 a new file of the plugins' writer was missing in the list, so the Home kept its first version.
test('every file that the plugins\' writer makes is in the list of generated files', () => {
  const files = Object.values(resolveGeneratorHostProjectionOutPaths(tooling)).map(path => relative(tooling, path));
  assert.deepEqual(files.filter(file => !madeByScript(file)), []);
});

test('an unknown argument, also --help, starts no generator', () => {
  const run = spawnSync(process.execPath, [join(source, 'generated.mjs'), '--help'], { encoding: 'utf8', timeout: 20_000 });
  assert.equal(run.status, 1);
  assert.match(run.stderr, /^Usage: /u);
});

test('names each plugin that a generator refused', () => {
  const output = 'starting\n{"checked":["@x/plugins-a","@x/plugins-b"],"failures":[{"packageName":"@x/plugins-a","pluginId":"x.a","diagnostic":{"code":"invalid","message":"No [role]"}},{"packageName":"@x/plugins-b","pluginId":"x.b","diagnostic":{"code":"invalid","message":"No title"}}]}\n';
  assert.deepEqual(refusedPlugins(output), [{ file: 'packages/plugins/a/', reason: '@x/plugins-a: No [role]' }, { file: 'packages/plugins/b/', reason: '@x/plugins-b: No title' }]);
  assert.deepEqual(refusedPlugins('Error: no\n'), []);
});

test('names a failed generator by its error, not by the line of code that threw it', () => {
  const output = "/x/manifestAssets.ts:82\n      throw new Error(`Plugin '${id}' changed '${name}' `\n            ^\n\nError: Plugin 'notes' changed 'list' at its published version 3\n    at check (/x/manifestAssets.ts:82:13)\n\nNode.js v24\n";
  assert.equal(whyFailed(output, null, 1), "Error: Plugin 'notes' changed 'list' at its published version 3");
  assert.equal(whyFailed('2 files are stale\ndone\n', null, 1), '2 files are stale');
  assert.equal(whyFailed('FAILED  Bundled plugins: no text for notes\nwrote host-actions.mdx\n', null, 1), 'FAILED  Bundled plugins: no text for notes');
  assert.equal(whyFailed('', 'SIGKILL', null), 'SIGKILL');
  assert.equal(whyFailed('', null, 1), 'exit 1');
  assert.equal(whyFailed('Error: reading the routes failed:\nSyntaxError: a is not exported\n  at x\n', null, 1), 'Error: reading the routes failed: SyntaxError: a is not exported');
  assert.match(whyFailed(`Error: no title for ${'a, '.repeat(900)}`, null, 1), /^Error: no title for a, /u);
});

test('the types of the small packages do not hold up the ordinary tests', async t => {
  const { home, repo, git, write, push } = landingRepository(t);
  write('package.json', JSON.stringify({ private: true }));
  write('pnpm-workspace.yaml', 'packages: [packages/*]\n');
  mkdirSync(join(repo, 'packages/a'), { recursive: true });
  write('packages/a/package.json', JSON.stringify({ name: 'a', version: '1.0.0', scripts: { typecheck: 'true' } }));
  // In place of the launcher: it says when a run begins and ends, and takes a while.
  const log = join(home, 'runs');
  mkdirSync(join(repo, 'apps/stack/bin'), { recursive: true });
  writeFileSync(join(repo, 'apps/stack/bin/hstack-exec'), `#!/bin/sh\ncase "$*" in *--types*) what=types ;; *) what=tests ;; esac\necho "$what begins" >>${log}; sleep 4; echo "$what ends" >>${log}\n`, { mode: 0o755 });
  execFileSync('pnpm', ['install', '--lockfile-only', '--offline'], { cwd: repo });
  push('feat: start');
  const sha = git('rev-parse', 'HEAD').trim();
  write('packages/a/one.test.ts', '');
  push('test: add one');
  git('push', '-q', 'origin', 'HEAD:refs/p03/generated-current');
  const out = join(home, 'out');
  mkdirSync(out);
  writeFileSync(join(out, 'landed-state.json'), JSON.stringify({ tests: { sha, failures: {} } }));
  git('config', 'happier.landedSteps', 'types tests');
  const follower = spawn(process.execPath, ['scripts/landed/check.mjs', '--follow', out], { cwd: repo, env: { ...process.env, LANDED_CHECK_LIMITED: '1' }, stdio: 'inherit' });
  const closed = once(follower, 'close');
  t.after(async () => { follower.kill(); await closed; });
  const said = () => existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n') : [];
  for (let i = 0; i < 300 && said().length < 4; i += 1) await new Promise(next => setTimeout(next, 100));
  assert.equal(said().length, 4, readFileSync(join(out, 'LANDED.md'), 'utf8'));
  assert.deepEqual(said().slice(0, 2).sort(), ['tests begins', 'types begins'], said().join(', '));
});

test('the page tells what a worker says, and that its files did not land', async t => {
  const { home, repo, git, write } = landingRepository(t);
  // The empty local origin deterministically refuses the fixture's revision.
  mkdirSync(join(repo, 'apps/stack/bin'), { recursive: true });
  write('apps/stack/bin/hstack-exec', '#!/bin/sh\n[ "$1" = --target=nowhere ] || exit 2\necho "[hstack-exec] fixture worker unavailable" >&2\nexit 1\n');
  chmodSync(join(repo, 'apps/stack/bin/hstack-exec'), 0o755);
  mkdirSync(join(home, 'worker/repo/scripts/landed'), { recursive: true });
  // The worker hands over a file it made, at a revision nobody can land from. Before it, a line that was cut off when a connection ended.
  writeFileSync(join(home, 'worker/repo/scripts/landed/check.mjs'), `if (!process.argv.includes('newest')) throw new Error('?'); console.log('{"state":{"gen'); console.log(JSON.stringify({ state: { generated: { sha: 'right', failures: { x: { text: 'generator two: broke' } } } }, patches: { 'packages/a/made.json': 'x' } }));`);
  mkdirSync(join(home, 'out'));
  writeFileSync(join(home, 'out/NOW.md'), '# Now\n- one\n');
  const settings = { Steps: 'generated tests', Worker: 'here', WorkerDir: join(home, 'worker'), Note: 'Types pause.', Sweeps: 'nowhere' };
  for (const [name, value] of Object.entries(settings)) git('config', `happier.landed${name}`, value);
  const follower = spawn(process.execPath, ['scripts/landed/check.mjs', '--follow', join(home, 'out')], { cwd: repo, stdio: 'inherit', detached: true });
  const closed = once(follower, 'close');
  try {
    const pageFile = join(home, 'out/LANDED.md');
    const logFile = join(home, 'out/LANDED.log');
    const sweep = /disk of nowhere: \[hstack-exec\] fixture worker unavailable/u;
    let page = '';
    let log = '';
    for (let i = 0; i < 300; i += 1) {
      if (follower.exitCode !== null || follower.signalCode !== null) assert.fail('the follower exited before reporting its round');
      if (existsSync(pageFile)) page = readFileSync(pageFile, 'utf8');
      if (existsSync(logFile)) log = readFileSync(logFile, 'utf8');
      if (/files NOT landed[\s\S]*not run: tests(?: of [^:\n]+)?:/u.test(page) && sweep.test(log)) break;
      await new Promise(next => setTimeout(next, 100));
    }
    assert.match(log, sweep, 'the hourly sweep of a worker says how it went');
    assert.match(readFileSync(join(home, 'out/NOW.md'), 'utf8'), /^# Now\n- [^\n]*standing still since[^\n]*NOT landed[^\n]*\n- one\n$/u);
    assert.match(page, /tests\n\n\*\*Generated files: standing still since \d{4}[^\n]* UTC\*\*, generated files NOT landed[^\n]*\n\nTypes pause\.\n[\s\S]*\*\*generated\*\*: NOT LANDED, 1 failures at right\n  - generated files NOT landed[^\n]*packages\/a\/made\.json\)\n  - generator two: broke\n[\s\S]*not run: tests(?: of [^:\n]+)?:/u);
  } finally {
    if (follower.exitCode === null && follower.signalCode === null && follower.pid !== undefined) process.kill(-follower.pid);
    await closed;
  }
});

test('a program keeps one line of its own in the note others share, for as long as it has something to say', async t => {
  const { writeOwnLine } = await import('./ownLine.mjs');
  const home = mkdtempSync(join(tmpdir(), 'landed-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const shared = () => readFileSync(join(home, 'NOW.md'), 'utf8');
  const tell = text => writeOwnLine(join(home, 'NOW.md'), 'LOOP (writes this line itself):', text);
  tell('no disk');
  assert.equal(existsSync(join(home, 'NOW.md')), false, 'it does not start the note');
  writeFileSync(join(home, 'NOW.md'), '# Now\n- one\n- two\n');
  tell('only 7 GB\r\nfree\r'); // as ssh writes it
  assert.match(shared(), /^# Now\n- \d\d:\d\dZ LOOP \(writes this line itself\): only 7 GB \| free\n- one\n- two\n$/u);
  writeFileSync(join(home, 'NOW.md'), shared().replace('# Now\n', '# Now\n- newer\n'));
  tell('only 6 GB');
  assert.match(shared(), /^# Now\n- newer\n- [^\n]* only 6 GB\n- one\n- two\n$/u);
  tell(undefined);
  assert.equal(shared(), '# Now\n- newer\n- one\n- two\n');
});

test('ends a generator that runs while the disk falls below the floor', { skip }, t => {
  const { repo, write, start } = repository(t);
  write('scripts/landed/generated.mjs', `import { execFile } from 'node:child_process'; import fs from 'node:fs'; import { syncBuiltinESMExports } from 'node:module';
    export const writeGenerated = () => new Promise(done => {
      fs.statfsSync = () => ({ bavail: 0, bsize: 1 }); syncBuiltinESMExports();
      execFile('sleep', ['50'], done);
    });\n`);
  start();
  // A long state, as generated files make it: the step has to finish sending it before it stops.
  writeFileSync(join(repo, '../state.json'), JSON.stringify({ generated: { failures: {}, notes: ['x'.repeat(5e6)] } }));
  const run = spawnSync(process.execPath, ['scripts/landed/check.mjs', '--step', 'generated'], { cwd: repo, encoding: 'utf8', maxBuffer: 2 ** 30, env: { ...process.env, LANDED_DISK: '1' } });
  const { generated } = JSON.parse(run.stdout.trim().split('\n').at(-1)).state;
  assert.match(generated.stopped, /^stopped: disk/u);
  assert.equal(generated.sha, undefined, 'the next round makes them');
});

/** The same repository with tests that the real Vitest runs. */
async function repositoryWithTests(t) {
  const made = repository(t);
  const { repo, write, start } = made;
  write('packages/a/package.json', JSON.stringify({ name: 'a' }));
  write('packages/a/vitest.config.ts', "export default { test: { exclude: ['**/*.integration.test.ts'] } };\n");
  write('packages/a/src/value.ts', 'export const value = 1;\n');
  const vitest = realpathSync(dirname(createRequire(import.meta.url).resolve('vitest/package.json')));
  mkdirSync(join(repo, 'node_modules'), { recursive: true });
  symlinkSync(vitest, join(repo, 'node_modules/vitest'));
  const own = join(repo, 'scripts/landed/check.mjs');
  start();
  const check = await import(pathToFileURL(own));
  const entry = { failures: {} };
  const tests = async options => {
    await check.tests({ entry, sha: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repo, encoding: 'utf8' }).trim(), tell: () => {}, ...options });
    return { ...entry, page: render({ tests: entry }, { restart: 'R' }) };
  };
  await tests(); // the first run only remembers the revision
  const file = (name, body) => write(`packages/a/src/${name}.test.ts`, `import { describe, expect, it } from 'vitest';\nimport { value } from './value';\n${body}\n`);
  return { ...made, entry, file, tests };
}

test('integration tests run with the setups the package names for them, and what none of them takes is named', async t => {
  const { write, commit, file, tests } = await repositoryWithTests(t);
  write('packages/a/package.json', JSON.stringify({ name: 'a', scripts: { 'test:integration:local': 'vitest run -c one.config.ts && vitest run --isolate --config two.config.ts' } }));
  for (const name of ['one', 'two']) write(`packages/a/${name}.config.ts`, `export default { test: { include: ['src/${name}.*'] } };\n`);
  for (const name of ['one', 'two', 'three']) file(`${name}.integration`, `it('is ${name}', () => expect(value).toBe(${name === 'two' ? 2 : 1}));`);
  commit('test: add three', 'TWO');
  const { failures, page } = await tests();
  assert.deepEqual(Object.keys(failures), ['packages/a/src/two.integration.test.ts is two'], 'the second setup ran');
  assert.match(page, /- the configuration leaves [^\n]*\n  - packages\/a: src\/three\.integration\.test\.ts/u);
  assert.doesNotMatch(page, /src\/one/u);
});

test('contracts of the Server with its database run through the command that starts one', async t => {
  const { repo, write, commit, tests, entry } = await repositoryWithTests(t);
  // In place of the command: it reports what it was asked to run.
  write('packages/tests/scripts/run-extended-db-docker.mjs', `import { writeFileSync } from 'node:fs';
    const value = name => process.argv.flatMap((one, i) => one === name ? [process.argv[i + 1]] : []);
    const files = value('--contract-file');
    const testResults = files.map(file => { if (file.includes('beside')) return { name: process.cwd() + '/apps/server/' + file, status: 'failed', message: 'Command failed: docker exec\\n' + (file.includes('later') ? 'FATAL:  the database system is not yet accepting connections' : 'This probably means the server terminated abnormally'), assertionResults: file.includes('late') ? [] : [{ status: 'failed', fullName: 'fails first', failureMessages: ['broke by itself'] }, { status: 'failed', fullName: 'loses the server', failureMessages: ['the server terminated abnormally'] }, { status: 'failed', fullName: 'comes after', failureMessages: ['no connection'] }] }; const status = file.includes('own') ? 'failed' : 'passed'; return { name: process.cwd() + '/apps/server/' + file, status, assertionResults: [{ status, fullName: value('--db') + ' ' + value('--mode'), failureMessages: ['broke, 1 of ' + files.length] }] }; });
    writeFileSync(value('--contract-report')[0], JSON.stringify({ numTotalTestSuites: 1, testResults }) + '\\n'); process.exit(1);\n`);
  write('apps/server/src/own.dbcontract.spec.ts', "import './own';\n");
  commit('test: add a contract', 'TWO');
  assert.deepEqual(Object.values((await tests()).failures).map(({ text }) => text), ['apps/server/src/own.dbcontract.spec.ts: postgres contract: broke, 1 of 1']);
  // One that breaks the server takes the files with it that run beside it. Nobody's change did that: they run again.
  const crashed = ['beside', 'beside.later'].map(name => `apps/server/src/${name}.dbcontract.spec.ts`);
  for (const file of crashed) write(file, "import './own';\n");
  commit('test: add two beside', 'BESIDE');
  const { failures: rows, open } = await tests();
  assert.deepEqual([Object.keys(rows).filter(key => key.includes('beside')), crashed.map(file => open[file]?.next)], [[`${crashed[0]} fails first`], ['round', 'round']], 'what failed before that did fail');
  for (const file of crashed) rmSync(join(repo, file));
  commit('test: remove them', 'BESIDE');
  // Such a test reaches far more code than its name says: all of them run again once a night, in one run.
  const others = Array.from({ length: 6 }, (_, i) => `apps/server/src/other${i}.dbcontract.spec.ts`);
  for (const other of others) write(other, "import './own';\n");
  commit('test: add six', 'TWO');
  const { sha: first } = await tests();
  write('apps/server/src/far/away.ts', 'export {};\n');
  commit('fix: change code elsewhere', 'TWO');
  await tests();
  assert.deepEqual(others.map(file => entry.ran[file]), others.map(() => first), 'the same day nothing runs again');
  write('apps/server/src/own.ts', 'export {};\n');
  commit('fix: change code beside them', 'TWO');
  const { sha: beside } = await tests();
  assert.deepEqual(others.map(file => entry.ran[file]), others.map(() => beside));
  write('apps/server/src/far/away.ts', 'export const more = 1;\n');
  commit('fix: change code elsewhere again', 'TWO');
  entry.night = '2026-12-28';
  const { sha, failures } = await tests();
  assert.deepEqual(others.map(file => entry.ran[file]), others.map(() => sha));
  assert.match(Object.values(failures)[0].text, /broke, 1 of 7$/u);
});

test('tests that were stopped are named and not green', async t => {
  const { write, commit, file, tests } = await repositoryWithTests(t);
  file('one', "it('is one', () => expect(value).toBe(1));");
  write('packages/a/vitest.config.ts', "throw new Error('no such setup');\n");
  commit('test: add one', 'TWO');
  const { page } = await tests();
  assert.match(page, /\*\*tests\*\*: NOT COMPLETE at /u);
  assert.match(page, /not run: tests of packages\/a[^\n]*no such setup[^\n]*: src\/one\.test\.ts/u);
});

test('when the preparation of all tests breaks off, their files are tried again and not called left out', async t => {
  const { write, commit, file, tests } = await repositoryWithTests(t);
  write('packages/a/prepare.mjs', "export default () => { throw new Error('the build broke off'); };\n");
  write('packages/a/one.config.ts', "export default { test: { include: ['src/one.*'], globalSetup: ['./prepare.mjs'] } };\n");
  write('packages/a/package.json', JSON.stringify({ name: 'a', scripts: { 'test:integration:local': 'vitest run -c one.config.ts' } }));
  file('one.integration', "it('is one', () => expect(value).toBe(1));");
  commit('test: add one', 'TWO');
  const { open, page } = await tests();
  assert.equal(open['packages/a/src/one.integration.test.ts']?.next, 'round');
  assert.match(page, /not run: tests of packages\/a: no test ran[^\n]*the build broke off/u);
});

test('only a file that ran and passed is green: skipped ones and those the configuration leaves out are named', async t => {
  const { repo, commit, file, tests } = await repositoryWithTests(t);
  file('one', "it('is one', () => expect(value).toBe(2));");
  commit('test: add one', 'TWO');
  assert.equal(Object.keys((await tests()).failures).length, 1);

  file('one', "describe.skip('later', () => { it('is one', () => expect(value).toBe(2)); });");
  file('two.integration', "it('is two', () => expect(value).toBe(2));");
  file('three', "it('is one', () => expect(value).toBe(1));");
  commit('test: skip one, add two and three', 'THREE');
  const open = await tests();
  assert.equal(Object.keys(open.failures).length, 1, 'a failure stays until its file ran green');
  assert.match(open.page, /\*\*tests\*\*: NOT GREEN at [^\n]*\n  - at this commit: 1 test files run, 0 red\n  - at older commits: 1 test files, 1 red [^\n]*\n  - not open here: 2 test files/u);
  assert.match(open.page, /- skipped, [^\n]*\n  - packages\/a: src\/one\.test\.ts/u);
  assert.match(open.page, /- the configuration leaves [^\n]*\n  - packages\/a: src\/two\.integration\.test\.ts/u);
  assert.doesNotMatch(open.page, /three/u);

  file('one', "it('is one', () => expect(value).toBe(1));");
  rmSync(join(repo, 'packages/a/src/two.integration.test.ts'));
  commit('test: repair one, remove two', 'FOUR');
  const green = await tests();
  assert.deepEqual(green.failures, {});
  assert.match(green.page, /\*\*tests\*\*: green/u);
});

test('a revision that selects no tests keeps the previous results at their own revision', async t => {
  const { write, commit, file, tests } = await repositoryWithTests(t);
  file('one', "it('is one', () => expect(value).toBe(1));");
  commit('test: add one', 'TWO');
  const passed = await tests();
  assert.match(passed.page, /\*\*tests\*\*: green at /u);

  write('notes.md', 'a note only\n');
  commit('docs: add a note', 'THREE');
  const { page, sha } = await tests();
  assert.notEqual(sha, passed.sha);
  assert.match(page, /at this commit: 0 test files run, 0 red/u);
  assert.ok(page.includes(`at older commits: 1 test files, 0 red (${passed.sha.slice(0, 11)}: 1 test files, 0 red)`));
  assert.doesNotMatch(page, /\*\*tests\*\*: green at /u);
  assert.match(page, /not run: tests: no edited test files/u);
});

test('a file with cases that ran and cases that were skipped ran in part, and does not wait for another turn', async t => {
  const { commit, file, write, tests } = await repositoryWithTests(t);
  file('one', "it('is one', () => expect(value).toBe(1)); it.skip('is two', () => expect(value).toBe(2));");
  commit('test: add one', 'TWO');
  const open = await tests();
  assert.match(open.page, /\*\*tests\*\*: green at [^\n]*\n  - at this commit: 1 test files run, 1 of them in part, 0 red\n  - not open here: 1 test files, listed below with who runs the rest\n/u);
  assert.doesNotMatch(open.page, /not run: tests of packages\/a/u);
  assert.match(open.page, /## Not open here[^\n]*\n(?:[^#][^\n]*\n|\n)*- ran in part, some of its cases did not run: [^\n]*\n  - packages\/a: src\/one\.test\.ts/u);
  assert.doesNotMatch(open.page, /waiting to be checked/u);
  write('notes.md', 'x\n');
  commit('docs: note', 'THREE');
  assert.equal(Object.values((await tests()).ran)[0], open.sha, 'a source-only landing leaves the partial result at its tested revision');
});

test('a case that needs a built package did not run, and an older failure of it stays until it does', async t => {
  const { commit, file, tests } = await repositoryWithTests(t);
  const start = path => `it('starts', () => { expect(() => execFileSync(process.execPath, ['--input-type=module', '-e', "import '${path}'"], { encoding: 'utf8', stdio: 'pipe' })).not.toThrow(); }); it('is one', () => expect(value).toBe(1));`;
  const imports = "import { execFileSync } from 'node:child_process';\n";
  file('one', imports + start('/src/gone.js'));
  commit('test: add one', 'TWO');
  assert.equal(Object.keys((await tests()).failures).length, 1, 'a missing source file stays red');
  file('one', imports + start('/a/dist/index.js'));
  commit('test: start the built one', 'THREE');
  const open = await tests();
  assert.deepEqual(Object.keys(open.failures), ['packages/a/src/one.test.ts starts'], 'nothing showed that it is repaired');
  assert.match(open.page, /ran in part, some of its cases did not run: [^\n]*\n  - packages\/a: src\/one\.test\.ts/u);
  file('one', imports + start('node:path'));
  commit('test: start one that is there', 'STARTS');
  assert.deepEqual((await tests()).failures, {});
  file('two', "it('uses a helper program', () => { throw new Error('tests require native preparation of the target artifacts (missing)'); }); it('is one', () => expect(value).toBe(1));");
  commit('test: use a helper program', 'FOUR');
  assert.deepEqual((await tests()).failures, {});
  file('released', "it('sees the released version', () => { throw new Error('The released checkout was not found beside this one.'); }); it('is one', () => expect(value).toBe(1));");
  commit('test: compare with the released version', 'RELEASED');
  assert.deepEqual((await tests()).failures, {});
  const without = ["ENOENT: no such file or directory, open '/a/dist/index.d.ts'", "ENOENT: no such file or directory, lstat '/a/dist'",
    "example.ts(1,30): error TS2307: Cannot find module '@happier-dev/plugin-sdk' or its type declarations.", 'Could not resolve "@happier-dev/plugin-sdk"',
    'Build failed with 1 error:\n__happier-author-source/src/a.ts:1:7: ERROR: Could not resolve "@happier-dev-canonical-workspace/triage-protocol/v1"', 'Real built SDK closure is missing storage',
    'this browser ignored minimumFontSize (1px); use a full Chrome via HAPPIER_TEST_CHROMIUM_PATH', 'browserType.launch: Host system is missing dependencies to run browsers.',
    'Missing DATABASE_URL for HAPPIER_E2E_DB_PROVIDER=postgres', 'A preinstalled pinned managed browser is required: expected false to be true',
    'Command failed: docker run x:alpine\ndocker: Error response from daemon: No such image: x:alpine', 'Command failed: git rev-parse HEAD'];
  file('without', without.map((text, at) => `it('lacks ${at}', () => { throw new Error(${JSON.stringify(text)}); });`).join(' '));
  commit('test: read what a worker does not have', 'WITHOUT');
  assert.deepEqual((await tests()).failures, {});
  file('whole', "import '/a/dist/index.js'; it('is one', () => expect(value).toBe(1));");
  commit('test: import what a worker does not have', 'WHOLE');
  const whole = await tests();
  assert.deepEqual(whole.failures, {});
  assert.match(whole.page, /needs something that the workers do not have: GitHub runs them[^\n]*\n  - packages\/a: src\/whole\.test\.ts/u);
  // Each case answers for itself: what really fails beside it stays red.
  file('beside', `${imports}${start('/a/dist/index.js')} it('is two', () => expect(value).toBe(2)); it('names a folder', () => { throw new Error('wrote to dist/ twice'); });`);
  commit('test: fail beside the built one', 'BESIDE');
  const beside = await tests();
  assert.deepEqual(Object.keys(beside.failures), ['packages/a/src/beside.test.ts is two', 'packages/a/src/beside.test.ts names a folder']);
  assert.equal(beside.open['packages/a/src/beside.test.ts'].next, 'part');
  file('beside', "it('is one', () => expect(value).toBe(1));");
  commit('test: repair it', 'REPAIRED');
  assert.deepEqual((await tests()).failures, {});
  // The same when no case of the file is left that ran.
  const only = path => imports + start(path).replace(/ it\('is one'.*$/u, '');
  file('three', only('/src/gone.js'));
  commit('test: add three', 'FIVE');
  assert.equal(Object.keys((await tests()).failures).length, 1);
  file('three', only('/a/dist/index.js'));
  commit('test: start the built one', 'SIX');
  assert.deepEqual(Object.keys((await tests()).failures), ['packages/a/src/three.test.ts starts']);
});

test('what goes wrong outside a test is named at its file, and hides neither a failed test nor a good file', async t => {
  const { commit, file, tests } = await repositoryWithTests(t);
  const late = "it('is one', () => { setTimeout(() => { throw new Error('too late'); }, 5); return new Promise(done => setTimeout(done, 50)); });";
  file('good', "it('is good', () => expect(value).toBe(1));");
  file('late', late);
  commit('test: add two', 'TWO');
  const alone = await tests();
  assert.deepEqual(Object.values(alone.failures).map(({ text }) => text), ['packages/a/src/late.test.ts: outside its tests: Error: too late']);
  assert.deepEqual(Object.keys(alone.ran).sort(), ['packages/a/src/good.test.ts', 'packages/a/src/late.test.ts']);

  file('end', "import { afterAll } from 'vitest';\nit('is wrong', () => expect(value).toBe(2)); afterAll(() => { throw new Error('cannot close'); });");
  file('dead', "it('dies', () => { process.kill(process.pid, 'SIGKILL'); return new Promise(() => {}); });");
  file('late', `${late}\n`);
  commit('test: add two more', 'THREE');
  const { failures, ran } = await tests();
  const said = Object.values(failures).map(({ text }) => text).sort();
  assert.equal(said.length, 4, said.join('\n'));
  assert.match(said[0], /dead\.test\.ts: outside its tests: .*Worker exited unexpectedly with signal SIGKILL/u);
  assert.match(said[1], /end\.test\.ts: is wrong: AssertionError/u);
  assert.match(said[2], /end\.test\.ts: outside its tests: cannot close$/u);
  assert.match(said[3], /late\.test\.ts: outside its tests: Error: too late$/u);
  assert.ok(ran['packages/a/src/end.test.ts']);
});

test('a run that is cut off keeps the files that had passed', async t => {
  const { commit, file, tests } = await repositoryWithTests(t);
  file('was', "it('was red', () => expect(value).toBe(2));");
  commit('test: add one', 'TWO');
  await tests();
  file('was', "it('was red', () => expect(value).toBe(1));");
  file('part', "it('is good', () => {});\nit.skip('is left out', () => {});");
  file('stuck', "it('ends the run', async () => { await new Promise(done => setTimeout(done, 2_000)); process.kill(process.ppid, 'SIGKILL'); }, 9_000);");
  commit('test: change one, add two', 'THREE');
  const { ran, open, failures, sha, page } = await tests();
  assert.deepEqual([ran['packages/a/src/was.test.ts'], Object.keys(failures)], [sha, []], page);
  assert.deepEqual(Object.keys(open).sort(), ['packages/a/src/part.test.ts', 'packages/a/src/stuck.test.ts']);
  assert.match(open['packages/a/src/part.test.ts'].reason, /^finished, but their run did not/u);
  // The file that was still running is the one to look at.
  assert.match(page, /not run: tests of packages\/a: (?!finished)[^\n]*: src\/stuck\.test\.ts\n/u);
});

test('a report that is cut in half ends its own run and nothing else', async t => {
  const { repo, write, commit, file, tests } = await repositoryWithTests(t);
  const launcher = readFileSync(join(repo, 'apps/stack/bin/hstack-exec'), 'utf8');
  write('apps/stack/bin/hstack-exec', launcher.replace('unset NODE_TEST_CONTEXT', `bin=$copy/node_modules/.bin
printf '#!/bin/sh\\nhead -c 100 "$1"\\n' >"$bin/cat"; chmod +x "$bin/cat"
unset NODE_TEST_CONTEXT`));
  file('one', "it('is one', () => expect(value).toBe(2));");
  commit('test: add one', 'TWO');
  const { open, ran } = await tests();
  assert.equal(ran['packages/a/src/one.test.ts'], undefined);
  assert.match(open['packages/a/src/one.test.ts'].reason, /its report is cut in half/u);
});

test('a run of Node tests that is cut off keeps the files that had passed', async t => {
  const { write, commit, tests } = await repositoryWithTests(t);
  write('packages/cli-common/registerSourceRuntime.mjs', '');
  write('scripts/workspaces/ensureWorkspacePackagesBuiltCli.mjs', "import { writeFileSync } from 'node:fs'; writeFileSync('built.txt', process.argv.slice(2).join(' '));");
  write('scripts/release/a.test.mjs', "import test from 'node:test'; import { readFileSync } from 'node:fs'; test('is good, with its package built', () => { if (readFileSync('built.txt', 'utf8') !== '@happier-dev/release-runtime') throw new Error('not built'); });");
  write('scripts/release/b.test.mjs', "import test from 'node:test'; test('is good', () => {}); test('is left out', { skip: true }, () => {});");
  write('scripts/release/c.test.mjs', "import test from 'node:test'; test('ends the run', async () => { await new Promise(done => setTimeout(done, 2_000)); process.kill(process.ppid, 'SIGKILL'); });");
  commit('test: add three', 'TWO');
  const { ran, open, sha, page } = await tests();
  assert.deepEqual([ran, Object.keys(open).sort()], [{ 'scripts/release/a.test.mjs': sha }, ['scripts/release/b.test.mjs', 'scripts/release/c.test.mjs']], page);
});

test('a run that lost a part to memory keeps what was known, adds what failed, and says so', async t => {
  const { repo, write, commit, file, tests } = await repositoryWithTests(t);
  file('was', "it('was red', () => expect(value).toBe(2));");
  file('good', "it('is good', () => expect(value).toBe(1));");
  commit('test: add two', 'TWO');
  await tests();
  const launcher = readFileSync(join(repo, 'apps/stack/bin/hstack-exec'), 'utf8');
  write('apps/stack/bin/hstack-exec', launcher.replace('exec node', 'node').replace(`"$@"\\n'`, `"$@"; echo OUT OF MEMORY; exit 137\\n'`));
  file('was', "it('was red', () => expect(value).toBe(1));");
  file('good', "it('is good', () => expect(value).toBe(3));");
  file('other', "it('is other', () => expect(value).toBe(1));");
  commit('test: change three', 'THREE');
  const lost = await tests();
  assert.deepEqual(Object.keys(lost.failures).sort(), ['packages/a/src/good.test.ts is good', 'packages/a/src/was.test.ts was red'], lost.page);
  assert.equal(lost.ran['packages/a/src/other.test.ts'], undefined);
  assert.match(lost.page, /not run: tests of packages\/a: a part of the run was killed: [^\n]*OUT OF MEMORY/u);

  write('apps/stack/bin/hstack-exec', launcher);
  commit('test: more memory', 'THREE');
  assert.deepEqual(Object.keys((await tests()).failures), ['packages/a/src/good.test.ts is good']);
});

for (const failing of [false, true]) {
  test(`a runner error ${failing ? 'named outside the group' : 'without a file'} leaves file results intact`, async t => {
    const { write, commit, file, tests } = await repositoryWithTests(t);
    write('packages/a/vitest.config.ts', `export default { plugins: [{
      name: 'broken-reporter',
      configureVitest({ vitest }) {
        vitest.config.reporters.push({
          onTestCaseResult(test) {
            if (test.name !== 'is good') return;
            const error = new Error('cannot send results to https://private.example/results');
            ${failing ? "error.VITEST_TEST_PATH = process.cwd() + '/src/elsewhere.test.ts';" : ''}
            throw error;
          }
        });
      }
    }] };`);
    file('good', "it('is good', () => expect(value).toBe(1));");
    file('other', `it('is other', () => expect(value).toBe(${failing ? 2 : 1}));`);
    commit('test: run with a broken reporter', 'TWO');
    const { failures, page, ran, sha } = await tests();
    assert.deepEqual(ran, { 'packages/a/src/good.test.ts': sha, 'packages/a/src/other.test.ts': sha }, page);
    assert.deepEqual(Object.keys(failures), failing ? ['packages/a/src/other.test.ts is other'] : []);
    assert.match(page, /\*\*tests\*\*: NOT COMPLETE at /u);
    assert.deepEqual(page.match(/^.*cannot send results.*$/gmu), ['- not run: tests of packages/a: Error: cannot send results to [address]']);
  });
}

test('a test file whose own command fails is named with what that command said, without addresses', async t => {
  const { commit, file, tests } = await repositoryWithTests(t);
  const says = 'echo "reading $0"; echo "ERROR: the template is in use" >&2; echo "DETAIL: at postgres://me:secret@10.0.0.7:5432/x" >&2; exit 1';
  file('one', `(await import('node:child_process')).execFileSync('sh', ['-c', ${JSON.stringify(says)}], { stdio: 'pipe' });\nit('is one', () => expect(value).toBe(1));`);
  commit('test: add one', 'TWO');
  const [{ text }] = Object.values((await tests()).failures);
  assert.match(text, /does not load: Command failed: sh .* \| ERROR: the template is in use \| DETAIL: at \[address\]$/u);
  assert.doesNotMatch(text, /secret|10\.0\.0\.7/u);
});

test('a loop takes the next files while another still runs its own, and leaves those alone', async t => {
  const { repo, write, commit, file, tests } = await repositoryWithTests(t);
  const [seen, go] = ['seen', 'go'].map(name => JSON.stringify(join(repo, name)));
  const body = (name, wait = '') => `import { appendFileSync, existsSync } from 'node:fs';\nit('is ${name}', async () => { appendFileSync(${seen}, '${name}\\n'); ${wait} }, 60_000);`;
  file('slow', body('slow', `while (!existsSync(${go})) await new Promise(next => setTimeout(next, 20));`));
  write('apps/stack/scripts/perf/entry-load.mjs', `import { appendFileSync } from 'node:fs'; appendFileSync(${seen}, 'start files\\n');`);
  commit('test: add a slow one', 'TWO');
  const busy = new Set();
  const first = tests({ busy });
  file('next', body('next'));
  file('slow', body('slow, edited'));
  commit('test: add the next, and edit the slow one while it runs', 'THREE');
  const { ran } = await tests({ busy });
  assert.deepEqual(Object.keys(ran), ['packages/a/src/next.test.ts']);
  writeFileSync(join(repo, 'go'), '');
  const { open } = await first;
  const slow = 'packages/a/src/slow.test.ts';
  assert.deepEqual([open[slow]?.reason, open[slow]?.tried, busy.size], ['waits for its turn', undefined, 0], 'the edit keeps its turn');
  const lines = () => readFileSync(join(repo, 'seen'), 'utf8').trim().split('\n').sort();
  assert.deepEqual(lines(), ['next', 'slow', 'start files']);
  assert.equal((await tests({ busy })).open[slow], undefined);
  assert.deepEqual(lines(), ['next', 'slow', 'slow, edited', 'start files', 'start files'], 'once for each revision');
});

test('ordinary tests of many packages share a run', async t => {
  const { repo, write, commit, file, tests } = await repositoryWithTests(t);
  file('one', "it('is one', () => expect(value).toBe(1));");
  write('packages/b/package.json', JSON.stringify({ name: 'b' }));
  write('packages/b/vitest.config.ts', 'export default {};\n');
  write('packages/b/src/two.test.ts', "import { expect, it } from 'vitest';\nit('is two', () => expect(1).toBe(2));\n");
  const others = ['c', 'd', 'e', 'f', 'g', 'h'].map(name => {
    write(`packages/${name}/package.json`, JSON.stringify({ name }));
    write(`packages/${name}/vitest.config.ts`, 'export default {};\n');
    write(`packages/${name}/src/other.test.ts`, "import { it } from 'vitest';\nit('is there', () => {});\n");
    return `packages/${name}/src/other.test.ts`;
  });
  commit('test: add one in each', 'TWO');
  const { failures, ran } = await tests();
  assert.deepEqual([Object.keys(failures), Object.keys(ran).sort()], [['packages/b/src/two.test.ts is two'], ['packages/a/src/one.test.ts', 'packages/b/src/two.test.ts', ...others]]);
  assert.equal(readFileSync(join(repo, 'started'), 'utf8'), 'run\n');
});

test('a round takes the tests of Runs, the last landed files and some of the oldest, the others keep their turn through a restart', async t => {
  const { entry, write, commit, tests } = await repositoryWithTests(t);
  const add = (name, count) => { for (let i = 0; i < count; i += 1) write(`packages/a/src/${name}${i}.test.ts`, "import { it } from 'vitest';\nit('is there', () => {});\n"); };
  add('first', 45);
  commit('test: add some', 'TWO');
  const run = 'apps/ui/sources/components/sessions/runs/open.test.ts';
  write('apps/ui/package.json', '{"name":"@x/ui"}');
  write('apps/ui/vitest.config.ts', 'export default {};\n');
  write(run, "import { it } from 'vitest';\nit('is there', () => {});\n");
  commit('test: add one of Runs', 'THREE');
  add('early', 39);
  commit('test: add many', 'FOUR');
  add('late', 3);
  commit('test: add three', 'FIVE');
  const first = await tests();
  const late = [0, 1, 2].map(i => `packages/a/src/late${i}.test.ts`);
  assert.ok(late.every(file => first.ran[file] === first.sha), 'the last landing is not behind the others');
  assert.ok(first.ran['packages/a/src/first9.test.ts'], 'the one that waits longest has its turn');
  assert.ok(first.ran[run], 'a changed test of Runs does not wait for its turn');
  assert.equal(Object.keys(first.ran).length, 80);
  assert.match(first.page, /^Red now: 0 type errors, 0 tests\. Waiting to be checked: 8 test files that never ran, 0 changed since their last run, 0 whose last run gave no result, 0 scheduled repeats\.$/mu);
  assert.match(first.page, /not run: tests: 8 edited test files are waiting to be checked, [^\n]*; the oldest landed \d{4}-[^\n]* UTC/u);
  assert.match(untried(first), /^8 edited test files /u);
  // What a restart reads is what the follower wrote.
  const kept = JSON.parse(JSON.stringify(entry));
  for (const key of Object.keys(entry)) delete entry[key];
  Object.assign(entry, kept);
  assert.equal(Object.keys((await tests()).ran).length, 88);
});

test('ordinary tests whose run lacked time or memory come again in smaller runs, and only one that lacks memory alone gets a large one', async t => {
  const { repo, entry, write, commit, file, tests } = await repositoryWithTests(t);
  // A run of several files never ends in time, and one file needs more memory than an ordinary run may use.
  const launcher = readFileSync(join(repo, 'apps/stack/bin/hstack-exec'), 'utf8');
  write('apps/stack/bin/hstack-exec', launcher.replace('unset NODE_TEST_CONTEXT', `unset NODE_TEST_CONTEXT
printf '#!/bin/sh\\ncase "$3 $*" in 15m*.test.*.test.*) exit 124 ;; 15m*heavy*) echo OUT OF MEMORY; exit 137 ;; esac\\nshift 3; exec "$@"\\n' >"$copy/node_modules/.bin/timeout"; chmod +x "$copy/node_modules/.bin/timeout"`));
  for (const name of ['one', 'two', 'heavy']) file(name, `it('is ${name}', () => expect(value).toBe(1));`);
  commit('test: add three', 'TWO');
  const [one, two, heavy] = ['one', 'two', 'heavy'].map(name => `packages/a/src/${name}.test.ts`);
  assert.deepEqual(Object.keys((await tests()).ran), []);
  assert.ok([one, two, heavy].every(file => !entry.open[file].large), 'lack of time is no lack of memory');
  const second = await tests();
  assert.deepEqual(Object.keys(second.ran).sort(), [one, two], second.page);
  assert.equal(entry.open[heavy].large, true);
  const last = await tests();
  assert.ok(last.ran[heavy], last.page);
  assert.match(readFileSync(join(repo, 'asked'), 'utf8').trim().split('\n').at(-1), /--large --queue-first /u, 'before the runs that wait');
});

test('ordinary tests have one place in the line, the others wait in the same line, scheduled repeats behind it, and what needs more memory runs again with more', async t => {
  const { repo, entry, write, commit, file, tests } = await repositoryWithTests(t);
  const launcher = readFileSync(join(repo, 'apps/stack/bin/hstack-exec'), 'utf8');
  write('apps/stack/bin/hstack-exec', launcher.replace('echo run', 'case "$2 $*" in --cwd=packages/a*--large*) ;; --cwd=packages/a*) echo "$*" >>asked; echo OUT OF MEMORY; exit 137 ;; esac\necho run'));
  write('packages/a/package.json', JSON.stringify({ name: 'a', scripts: { 'test:integration:local': 'vitest run -c one.config.ts' } }));
  write('packages/a/one.config.ts', "export default { test: { include: ['src/big.*'] } };\n");
  file('one', "it('is one', () => expect(value).toBe(1));");
  file('big.integration', "it('is big', () => expect(value).toBe(1));");
  commit('test: add an ordinary one and one that needs more', 'TWO');
  const { ran, page } = await tests();
  assert.deepEqual(Object.keys(ran).sort(), ['packages/a/src/big.integration.test.ts', 'packages/a/src/one.test.ts'], page);
  const lines = () => readFileSync(join(repo, 'asked'), 'utf8').trim().split('\n').map(line => line.split(' -- ')[0]);
  const asked = lines();
  assert.deepEqual(asked.map(line => (line.match(/--(?:queue-\w+|large)/gu) ?? []).join(' ')).sort(), ['', '', '--large --queue-first']);
  entry.open['packages/a/src/big.integration.test.ts'] = { reason: 'they run again, as each night or after a change beside them', next: 'round', tried: 1 };
  assert.match((await tests()).page, /^Red now/mu);
  assert.match(lines()[asked.length], / --queue-last/u);
});

test('the tests of the engines and of Runs run again after a change beside them, and all of them at night', async t => {
  const { entry, write, commit, file, tests } = await repositoryWithTests(t);
  const engine = 'apps/cli/src/testkit/engines/one.composed.test.ts';
  const run = 'apps/cli/src/agent/runtime/bridges/executionRun/two.test.ts';
  const waiting = () => Object.entries(entry.open).filter(([, { next }]) => next === 'round').map(([path]) => path).sort();
  write('apps/cli/package.json', JSON.stringify({ name: 'cli' }));
  write('apps/cli/vitest.config.ts', 'export default {};\n');
  for (const path of [engine, run]) write(path, "import { it } from 'vitest';\nit('is there', () => {});\n");
  commit('test: add both', 'TWO');
  const first = await tests();
  assert.deepEqual(Object.keys(first.ran).sort(), [run, engine]);
  file('one', "it('is one', () => expect(value).toBe(1));");
  commit('test: add one elsewhere', 'THREE');
  assert.equal((await tests()).ran[engine], first.sha);
  write('packages/plugins/x/src/index.ts', 'export const x = 1;\n');
  commit('feat: change a plugin', 'FOUR');
  assert.equal((await tests()).ran[engine], first.sha);
  write('apps/cli/src/testkit/engines/claude.ts', 'export const x = 1;\n');
  commit('feat: change what lies beside one', 'FIVE');
  const beside = await tests();
  assert.deepEqual([beside.ran[engine], beside.ran[run]], [beside.sha, first.sha]);
  entry.night = '2026-12-28';
  file('one', "it('is one again', () => expect(value).toBe(1));");
  commit('test: change the one elsewhere', 'SIX');
  const after = await tests();
  assert.deepEqual([after.ran[engine], after.ran[run], waiting()], [after.sha, after.sha, []]);
  assert.doesNotMatch(after.page, /no tests ran/u);
});

test('the slow tests have a loop of their own, and a file that lands again while it runs keeps its turn', async t => {
  const { repo, entry, write, commit, file, tests } = await repositoryWithTests(t);
  write('packages/a/package.json', JSON.stringify({ name: 'a', scripts: { 'test:integration:local': 'vitest run -c one.config.ts' } }));
  write('packages/a/one.config.ts', "export default { test: { include: ['src/slow.*'] } };\n");
  file('one', "it('is one', () => expect(value).toBe(1));");
  file('slow.integration', "it('is slow', () => expect(value).toBe(1));");
  commit('test: add an ordinary and a slow one', 'TWO');
  const { tests: round } = await import(pathToFileURL(join(repo, 'scripts/landed/check.mjs')));
  const sha = () => execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repo, encoding: 'utf8' }).trim();
  await round({ entry, sha: sha(), tell: () => {}, only: 'ordinary' });
  assert.deepEqual(Object.keys(entry.ran), ['packages/a/src/one.test.ts']);
  const old = sha();
  file('slow.integration', "it('is slow', () => expect(value).toBe(2));");
  commit('test: change the slow one', 'THREE');
  const running = round({ entry, sha: old, tell: () => {}, only: 'integration' });
  await round({ entry, sha: sha(), tell: () => {}, only: 'ordinary' });
  await running;
  assert.equal(entry.open['packages/a/src/slow.integration.test.ts'].next, 'round');
  const { failures } = await tests();
  assert.deepEqual(Object.keys(failures), ['packages/a/src/slow.integration.test.ts is slow']);
});

test('a test that waits for Docker holds up no other kind, and nothing runs twice', async t => {
  const { repo, entry, write, commit, file } = await repositoryWithTests(t);
  const launcher = readFileSync(join(repo, 'apps/stack/bin/hstack-exec'), 'utf8');
  write('apps/stack/bin/hstack-exec', launcher.replace('echo run', 'case "$*" in *tools=docker*) echo "$*" >>asked; while [ ! -e free ]; do sleep 0.05; done; exit 1 ;; esac\necho run'));
  write('packages/a/package.json', JSON.stringify({ name: 'a', scripts: { 'test:integration:local': 'vitest run -c one.config.ts' } }));
  write('packages/a/one.config.ts', "export default { test: { include: ['src/*.integration.*'] } };\n");
  write('apps/server/package.json', JSON.stringify({ name: 'server' }));
  write('apps/server/sources/rows.dbcontract.spec.ts', "import { it } from 'vitest';\nit('has rows', () => {});\n");
  file('one.integration', "it('is one', () => expect(value).toBe(1));");
  commit('test: add one for a database and one other', 'TWO');
  const { tests: round } = await import(pathToFileURL(join(repo, 'scripts/landed/check.mjs')));
  const one = only => round({ entry, sha: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repo, encoding: 'utf8' }).trim(), tell: () => {}, only });
  const waiting = one('database');
  await one('integration');
  file('two.integration', "it('is two', () => expect(value).toBe(1));");
  commit('test: add another', 'THREE');
  await one('integration');
  assert.deepEqual(Object.keys(entry.ran).sort(), ['packages/a/src/one.integration.test.ts', 'packages/a/src/two.integration.test.ts']);
  write('free', '');
  await waiting;
  assert.deepEqual(Object.keys(entry.open), ['apps/server/sources/rows.dbcontract.spec.ts']);
  assert.equal(readFileSync(join(repo, 'asked'), 'utf8').match(/^--base=/gmu).length, 3);
});

test('a green result from GitHub counts for what landed before it and did not change since, and takes older red rows along', async t => {
  const { repo, entry, commit, file } = await repositoryWithTests(t);
  const { credit } = await import(pathToFileURL(join(repo, 'scripts/landed/check.mjs')));
  const path = name => `packages/a/src/${name}.test.ts`;
  for (const name of ['same', 'edited', 'red', 'late', 'repaired', 'broken']) file(name, "it('is there', () => expect(value).toBe(1));");
  commit('test: add six', 'TWO');
  const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
  const [sha, time] = git('show', '-s', '--format=%H %ct', 'HEAD').split(' ');
  file('edited', "it('is there', () => expect(value).toBe(2));");
  commit('test: change one', 'THREE');
  const waits = since => ({ reason: 'waits for its turn', next: 'round', since });
  const [older, newer] = [git('rev-parse', 'HEAD~2'), git('rev-parse', 'HEAD')];
  const row = name => ({ file: path(name), text: `${name} is red` });
  Object.assign(entry, { sha: newer, ran: { [path('repaired')]: older, [path('broken')]: newer }, failures: { repaired: row('repaired'), broken: row('broken') }, open: { [path('same')]: waits(time * 1000), [path('edited')]: waits(time * 1000), [path('red')]: waits(time * 1000), [path('late')]: waits(time * 1000 + 1) } });
  assert.deepEqual(credit(entry, sha, { green: ['same', 'edited', 'late', 'never', 'repaired', 'broken'].map(path), red: [path('red')] }), [`1 test files off the list, green on GitHub at ${sha.slice(0, 11)}`, 'GONE tests repaired is red']);
  assert.deepEqual(entry.ran, { [path('same')]: sha, [path('repaired')]: sha, [path('broken')]: newer });
  assert.deepEqual([Object.keys(entry.open).sort(), entry.open[path('red')].tried, Object.keys(entry.failures)], [['edited', 'late', 'red'].map(path), 1, ['broken']]);
});

test('a log of GitHub gives the files it names as finished, each in its folder', async () => {
  const { resultsOf } = await import('./github.mjs');
  const log = ['\u001b[1m RUN \u001b[22m v4.0.1 /home/runner/work/x/x/apps/ui', ' ✓ |unit| sources/a.test.ts (3 tests) 5ms', ' ❯ sources/b.test.tsx (2 tests | 1 failed) 9ms', ' ✓ sources/c.test.ts (1 test) 1ms', ' FAIL  sources/c.test.ts > is there', ' ✓ sources/cut.test.ts > one case', ' ✓ @x/b src/d.spec.ts (1 test) 2ms',
    ' ✓ sources/part.test.tsx (18 tests | 1 skipped) 684ms', ' ❯ sources/both.test.ts (3 tests | 1 failed | 1 skipped) 7ms'];
  assert.deepEqual(resultsOf(log.map(line => `2026-12-28T03:24:16.1234567Z ${line}`).join('\n'), new Map([['@x/b', 'packages/b']])),
    { green: ['apps/ui/sources/a.test.ts', 'packages/b/src/d.spec.ts'], red: ['apps/ui/sources/b.test.tsx', 'apps/ui/sources/c.test.ts', 'apps/ui/sources/both.test.ts'] });
});

test('a file of which GitHub skipped a case stays on the list, with the failures it had', async t => {
  const { repo, entry, commit, file } = await repositoryWithTests(t);
  const { credit } = await import(pathToFileURL(join(repo, 'scripts/landed/check.mjs')));
  const { resultsOf } = await import('./github.mjs');
  const path = name => `packages/a/src/${name}.test.ts`;
  const names = ['part', 'whole', 'edited'];
  for (const name of names) file(name, "it('is there', () => expect(value).toBe(1));");
  commit('test: add three', 'TWO');
  const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
  const [sha, time] = git('show', '-s', '--format=%H %ct', 'HEAD').split(' ');
  file('edited', "it('is there', () => expect(value).toBe(2));");
  commit('test: change one', 'THREE');
  const state = { sha: git('rev-parse', 'HEAD'), ran: {},
    failures: Object.fromEntries(names.map(name => [name, { file: path(name), text: `${name} is red`, since: git('rev-parse', 'HEAD~2') }])),
    open: Object.fromEntries(['part', 'whole'].map(name => [path(name), { reason: 'waits for its turn', next: 'round', since: time * 1000 }])) };
  Object.assign(entry, state);
  const log = [' RUN  v4.0.1 /home/runner/work/x/x/packages/a', ' ✓ src/part.test.ts (18 tests | 1 skipped) 684ms', ' ✓ src/whole.test.ts (3 tests) 5ms', ' ✓ src/edited.test.ts (3 tests) 5ms'].join('\n');
  credit(entry, sha, resultsOf(log, new Map()));
  assert.deepEqual([Object.keys(entry.open), Object.keys(entry.ran), Object.keys(entry.failures).sort()], [[path('part')], [path('whole')], ['edited', 'part']]);
});

test('runs edited tests and retries red and interrupted files without a new landing', async t => {
  const { entry, repo, file, write, commit, tests } = await repositoryWithTests(t);
  file('untouched', "it('has the original input', () => expect(value).toBe(1));");
  const browser = 'packages/tests/suites/ui-e2e/journey.spec.ts'; // Playwright's, on GitHub
  write(browser, "import { test } from '@playwright/test';\n");
  commit('test: add untouched', 'TWO');
  const first = await tests();
  assert.equal(first.ran['packages/a/src/untouched.test.ts'], first.sha);
  assert.deepEqual([first.open[browser], first.ran[browser], Object.keys(first.failures)], [undefined, undefined, []]);
  write('packages/a/src/value.ts', 'export const value = 2;');
  file('red', "it('is red', () => expect(value).toBe(1));");
  commit('test: change the shared input and one test', 'THREE');
  const red = await tests();
  assert.deepEqual(Object.keys(red.failures), ['packages/a/src/red.test.ts is red']);
  assert.equal(red.ran['packages/a/src/untouched.test.ts'], first.sha);

  const launcher = readFileSync(join(repo, 'apps/stack/bin/hstack-exec'), 'utf8');
  write('apps/stack/bin/hstack-exec', '#!/bin/sh\nexit 124\n');
  file('retry', "it('is green', () => expect(value).toBe(2));");
  commit('test: add interrupted test', 'FOUR');
  const interrupted = await tests();
  assert.equal(interrupted.ran['packages/a/src/retry.test.ts'], undefined);
  write('apps/stack/bin/hstack-exec', launcher);
  const retried = await tests();
  assert.equal(retried.ran['packages/a/src/retry.test.ts'], interrupted.sha);
  assert.equal(retried.ran['packages/a/src/red.test.ts'], interrupted.sha);
  assert.deepEqual(Object.keys(retried.failures), ['packages/a/src/red.test.ts is red']);
});

for (const { only, folder, repeats, setup } of [
  { only: 'integration', folder: 'packages/a/src', repeats: 3, setup: write => {
    write('packages/a/package.json', JSON.stringify({ name: 'a', scripts: { 'test:integration:local': 'vitest run -c one.config.ts' } }));
    write('packages/a/one.config.ts', "export default { test: { include: ['src/*.integration.test.ts'] } };\n");
  } },
  { only: 'core', folder: 'packages/tests/suites/core-e2e', repeats: 1, setup: write => {
    write('packages/tests/package.json', JSON.stringify({ name: '@happier-dev/tests', scripts: { 'test:core:fast': 'vitest run --config fast.config.ts' } }));
    write('packages/tests/fast.config.ts', "export default { test: { include: ['suites/**/*'] } };\n");
  } },
]) test(`red files and interrupted ones take turns when their repeats have few places (${only})`, async t => {
  const { write, commit, tests } = await repositoryWithTests(t);
  const path = name => `${folder}/${name}.integration.test.ts`;
  const add = (name, value) => write(path(name), `import { expect, it } from 'vitest';\nit('is one', () => expect(${value}).toBe(1));\n`);
  setup(write);
  const reds = Array.from({ length: repeats }, (_, i) => `red${i}`);
  for (const name of reds) add(name, 2);
  add('cut', 1);
  commit('test: add red ones and a green one', 'TWO');
  let now = await tests({ only });
  assert.equal(Object.keys(now.failures).length, repeats, now.page);
  // As a run leaves a file that it had begun when it was stopped.
  now.open[path('cut')] = { from: null, reason: 'stopped after 45 minutes', next: 'round', since: 1, tried: Date.now() };
  for (let round = 0; round < 2; round += 1) now = await tests({ only });
  assert.equal(now.open[path('cut')], undefined, 'the one that was stopped had its turn');
  assert.equal(Object.keys(now.failures).length, repeats, 'what is red stays visible');
  const before = Object.values(now.failures).map(({ ranAt }) => ranAt);
  for (let round = 0; round < 2; round += 1) now = await tests({ only });
  assert.ok(Object.values(now.failures).every(({ ranAt }, i) => ranAt > before[i]), 'red ones run again');
});

test('runs changed Stack and repository Node tests in the ordinary batch and retries failed or unfinished files', async t => {
  const { repo, write, commit, file, tests, entry } = await repositoryWithTests(t);
  const stack = 'apps/stack/scripts/example.test.mjs';
  const integration = 'apps/stack/scripts/example.integration.test.mjs';
  const tooling = 'scripts/git/example.test.mjs';
  const unfinished = 'apps/stack/tests/unfinished.test.mjs';
  const cut = 'apps/stack/tests/cut.test.mjs';
  // The worker has no built Stack packages. Keep its Node execution real.
  // Like the real one it runs two batches, here by folder, each with a report of its own.
  write('apps/stack/scripts/test_ci.mjs', `import { spawnSync } from 'node:child_process';
    for (const folder of ['tests/', 'scripts/']) {
      const files = process.argv.slice(2).filter(file => file.startsWith(folder));
      const { status = 0 } = files.length ? spawnSync(process.execPath, ['--test', '--test-concurrency=1', ...files], { stdio: 'inherit' }) : {};
      process.exitCode ||= status ?? 1;
    }`);
  write('packages/cli-common/registerSourceRuntime.mjs', '');
  write(stack, "import test from 'node:test'; test('is red', () => { throw new Error('wanted another value'); });");
  write(integration, "throw new Error('needs integration setup');");
  write(tooling, "import test from 'node:test'; test('runs', () => {});");
  write(unfinished, "throw new Error('cannot initialize fixture');");
  write(cut, "import test from 'node:test'; test('is cut', () => process.kill(process.pid, 'SIGKILL'));");
  file('one', "it('runs', () => expect(value).toBe(1));");
  commit('test: add Node and Vitest files', 'TWO');
  const first = await tests();
  assert.deepEqual(Object.keys(first.failures), [`${stack} is red`], first.page);
  assert.equal(first.failures[`${stack} is red`].by.lane, 'TWO');
  assert.match(first.failures[`${stack} is red`].text, /wanted another value/u);
  for (const passed of ['packages/a/src/one.test.ts', tooling, stack]) assert.equal(first.ran[passed], first.sha);
  assert.equal(first.ran[integration], undefined);
  for (const interrupted of [unfinished, cut]) {
    assert.equal(first.ran[interrupted], undefined);
    assert.equal(first.open[interrupted].next, 'round');
  }
  assert.equal(first.open[integration].next, 'change');
  assert.equal(readFileSync(join(repo, 'started'), 'utf8'), 'run\n');

  const retried = await tests();
  assert.deepEqual(Object.keys(retried.failures), [`${stack} is red`]);
  assert.equal(retried.ran[unfinished], undefined);
  assert.equal(readFileSync(join(repo, 'started'), 'utf8'), 'run\n'.repeat(2));
  const askedAgain = readFileSync(join(repo, 'asked'), 'utf8').trim().split('\n').at(-1);
  for (const retried of [stack, cut, unfinished]) assert.ok(askedAgain.includes(retried.replace('apps/stack/', '')));
  for (const excluded of [tooling, integration]) assert.ok(!askedAgain.includes(excluded));

  // One that needs more memory gets a run of its own.
  write(stack, "import test from 'node:test'; test('runs', () => {});");
  commit('test: repair the Stack test', 'THREE');
  Object.assign(entry.open, { [stack]: { reason: 'memory', next: 'round', large: true } });
  entry.sha = first.sha;
  const large = await tests();
  assert.deepEqual([large.ran[stack], large.failures], [large.sha, {}], large.page);
});

test('runs core journeys with their own configuration and leaves the slow ones to GitHub', async t => {
  const { repo, write, commit, tests } = await repositoryWithTests(t);
  // Some of them start a container, and not every worker has Docker.
  const launcher = readFileSync(join(repo, 'apps/stack/bin/hstack-exec'), 'utf8');
  write('apps/stack/bin/hstack-exec', launcher.replace('#!/bin/sh\n', '#!/bin/sh\ncase "$*" in *tools=docker*) ;; *core.fast.config*) echo "spawn docker ENOENT"; exit 1 ;; esac\n'));
  write('packages/tests/package.json', JSON.stringify({ name: '@happier-dev/tests', scripts: {
    'test:core:fast': 'node scripts/run-vitest-with-heartbeat.mjs --config vitest.core.fast.config.ts',
  } }));
  write('packages/tests/vitest.config.ts', "export default { test: { exclude: ['**/*'] } };");
  write('packages/tests/vitest.core.fast.config.ts', "export default { test: { include: ['suites/core-layer/**/*'] } };");
  write('packages/tests/suites/core-layer/example.composed.test.ts', "import { it } from 'vitest'; it('runs', () => {});");
  write('packages/tests/suites/core-e2e/example.slow.e2e.test.ts', "import { it } from 'vitest'; it('runs', () => {});");
  commit('test: add fast and slow core journeys', 'TWO');
  const { ran, open, sha, page } = await tests();
  assert.deepEqual([ran, open].map(list => list['packages/tests/suites/core-e2e/example.slow.e2e.test.ts']), [undefined, undefined], page);
  assert.equal(ran['packages/tests/suites/core-layer/example.composed.test.ts'], sha, page);
});

test('a red test names a commit only when that is the only one since it was green', async t => {
  const { repo, write, commit, file, tests } = await repositoryWithTests(t);
  const { row } = await import(pathToFileURL(join(repo, 'scripts/landed/check.mjs')));
  const cause = ({ failures }, name) => row(failures[`packages/a/src/${name}.test.ts is one`]).split('\t').slice(1);
  file('value', "it('is one', () => expect(value).toBe(1));");
  file('old.integration', "it('is one', () => expect(value).toBe(2));");
  commit('test: add two', 'TWO');
  await tests();
  write('packages/a/src/value.ts', 'export const value = 3;\n');
  file('value', "// Count.\nit('is one', () => expect(value).toBe(1));");
  commit('feat: count to three', 'THREE');
  const only = await tests();
  assert.match(cause(only, 'value').join(), /^new in a test,\w{11} feat: count to three \[[^\]]*\],THREE$/u);

  write('packages/a/src/value.ts', 'export const value = 1;\n');
  commit('fix: count to one', 'FOUR');
  assert.deepEqual((await tests()).failures, {});
  write('packages/a/src/value.ts', 'export const value = 4;\n');
  commit('feat: count to four', 'FIVE');
  file('value', "// Explain it.\nit('is one', () => expect(value).toBe(1));");
  file('old.integration', "// Explain it.\nit('is one', () => expect(value).toBe(2));");
  write('packages/a/vitest.config.ts', 'export default {};\n');
  commit('test: explain it and include the old one', 'SIX');
  for (const { failures, page } of [await tests(), await tests()]) {
    assert.match(cause({ failures }, 'value').join(), /^new in a test,cause unknown: one of 2 commits \w{11}\.\.\w{11},no Lane$/u);
    assert.match(cause({ failures }, 'old.integration').join(), /^first look,cause unknown: red the first time it ran here,no Lane$/u);
    assert.match(page, /Tests that were red the first time they ran here \(1 files\)/u);
    assert.doesNotMatch(page, /FIVE|SIX/u);
  }
});

test('a start file that no longer loads is a failure of the change since it last loaded', async t => {
  const { write, commit, tests } = await repositoryWithTests(t);
  const starts = (status, end = '') => write('apps/stack/scripts/perf/entry-load.mjs', `import 'node:fs'; ${end}
    console.log(JSON.stringify({ graph: 'cli', entry: 'apps/cli/src/index.ts', status: 'passed' }));
    console.log(JSON.stringify({ graph: 'server', entry: 'apps/server/main.ts', status: '${status}', firstFailingModule: process.cwd() + '/packages/a/src/value.ts', loadError: { message: 'no export' } }));
    process.exitCode = ${Number(status === 'failed')};`);
  starts('passed');
  commit('feat: add start files', 'TWO');
  assert.match((await tests()).page, /NOT COMPLETE at [^\n]*\n(?:  - [^\n]*\n)*  - all 2 start files load\n/u);

  write('packages/a/src/value.ts', 'export const other = 1;\n');
  starts('failed');
  commit('refactor: rename the value', 'THREE');
  const red = await tests();
  assert.match(red.page, /start files that do not load: 1\n/u);
  assert.doesNotMatch(red.page, /start files load/u, 'one sentence about them, not two');
  assert.deepEqual(Object.values(red.failures).map(({ file, text, known, by }) => [file, text, known, by.lane]), [['packages/a/src/value.ts', 'apps/server/main.ts does not load: packages/a/src/value.ts: no export', true, 'THREE']]);

  starts('passed', "throw new Error('out of memory');");
  commit('test: break the check', 'FOUR');
  const open = await tests();
  assert.equal(Object.keys(open.failures).length, 1, 'a check without a result says nothing about the old failure');
  assert.match(open.page, /not run: whether every start file loads:[^\n]*out of memory/u);
});

test('a change voids only the packages it can reach', () => {
  const texts = {
    'apps/cli/src/start.ts': "import { size } from '@/size'", 'apps/cli/src/size.ts': '',
    'apps/server/sources/api.ts': "import { shared } from './shared'", 'apps/server/sources/shared.ts': '', 'apps/server/sources/own.ts': '',
    'apps/cli/src/composed.test.ts': "import { api } from '../../server/sources/api'",
    'apps/ui/sources/view.ts': "import { a } from '@happier-dev/a'", 'packages/a/src/index.ts': '',
    'packages/tests/run.test.ts': "import { start } from '@/start'",
  };
  const uses = { 'apps/ui': ['@happier-dev/a'] };
  const packages = ['apps/cli', 'apps/server', 'apps/ui', 'apps/website', 'packages/a', 'packages/tests'].map(folder => ({ folder, name: folder.replace('packages/', '@happier-dev/'), uses: uses[folder] ?? [] }));
  const after = (...changed) => [...packagesToCheck(packages, changed, importersOf(Object.keys(texts), file => texts[file]))];
  assert.deepEqual(after('docs/x.md', 'apps/website/copy.md'), ['apps/website'], 'a text');
  assert.deepEqual(after('apps/ui/sources/view.ts'), ['apps/ui', 'packages/tests'], 'a source of one app, and the one package whose imports cannot be followed');
  assert.deepEqual(after('apps/server/sources/own.ts'), ['apps/server', 'packages/tests']);
  assert.deepEqual(after('apps/server/sources/shared.ts'), ['apps/cli', 'apps/server', 'packages/tests'], 'the CLI imports it across the apps, through one more file');
  assert.deepEqual(after('apps/server/tsconfig.json'), ['apps/cli', 'apps/server', 'packages/tests'], 'a setting may reach whatever reads that app');
  assert.deepEqual(after('packages/a/src/index.ts'), ['apps/ui', 'packages/a', 'packages/tests']);
  for (const all of ['pnpm-lock.yaml', 'scripts/workspaces/runTypeScriptCli.mjs']) assert.equal(after(all).length, packages.length, 'the toolchain');
});

test('counts an error at the package its file lives in, and sorts what is open by Lane with product code first', () => {
  const at = (file, lane, times) => ({ file, text: `${file}(1): TS1`, times, folder: 'apps/cli', since: 'old', by: { sha: 'abc', lane, why: 'changed this file' } });
  const page = render({ types: { sha: 'new', packages: { 'apps/cli': { sha: 'new', seconds: 900, projects: ['core 3.7 GB 600 s'], waited: 120, prepared: 100, worker: 'right' }, 'apps/server': { sha: 'new', seconds: 900, projects: ['one project 1.5 GB 12 s'] } },
    failures: { a: at('apps/cli/src/a.ts', 'ONE', 3), b: at('apps/cli/src/a.test.ts', 'TWO', 1), c: at('apps/server/sources/s.ts', 'TWO', 1) } } }, { restart: 'R' });
  assert.match(page, /\| apps\/cli \| 1 \(in 3 places\) \| 1 \| 900 \| waiting for a place 120 s, copying and preparing 100 s, core 3\.7 GB 600 s, other work 80 s, on right \|/u);
  assert.match(page, /\| one project 1\.5 GB 12 s, not split 888 s \|/u, 'a reading from before the parts were kept');
  assert.match(page, /types\*\*: [^\n]*at new, which is a commit of v0\.3 with its generated files/u);
  const unread = { sha: 'new', packages: { 'apps/cli': { sha: 'new' }, 'apps/server': {} }, failures: { c: at('apps/server/sources/s.ts', 'TWO', 1) } };
  assert.match(render({ types: unread }, { restart: 'R' }), /\| apps\/server \|  \|  \|/u, 'what another check found there is not its result');
  const changed = { sha: 'new', failures: { a: at('apps/cli/src/a.ts', 'ONE') }, packages: { 'apps/cli': { sha: 'new', change: { before: { ONE: [5, 0], TWO: [0, 2] }, fresh: { ONE: [1, 0] } } } } };
  assert.match(render({ types: changed }, { restart: 'R' }), /\| ONE \| 5 → 1, new 1 \| 0 \|\n\| TWO \| 0 \| 2 → 0 \|/u);
  assert.match(page, /\| Lane \| in product code \| in tests \|\n\|---\|---\|---\|\n\| ONE \| 1 \| 0 \|\n\| TWO \| 0 \| 1 \|/u);
  assert.match(page, /### ONE \(1\)\n- apps\/cli\/src\/a\.ts/u);
  assert.doesNotMatch(page, /- apps\/cli\/src\/a\.test\.ts/u);
});

test('says apart what was read at this commit, what at an older one and what never, without what one check found in the files of another', () => {
  const error = (file, folder) => ({ file, folder, text: `${file} is wrong`, since: 'x' });
  const types = render({ types: { sha: 'new', packages: { 'packages/a': { sha: 'new' }, 'packages/b': { sha: 'old1' }, 'packages/c': { sha: 'old1' }, 'packages/d': { sha: 'old2' }, 'packages/e': {} },
    failures: { a: error('packages/a/x.ts', 'packages/a'), b: error('packages/b/x.ts', 'packages/b'), c: error('packages/b/y.ts', 'packages/c') } } }, { restart: 'R' });
  assert.match(types, /types\*\*: NOT COMPLETE at new[^\n]*\n  - at this commit: 1 of 5 packages read, 1 errors\n  - at older commits: 3 packages, 1 errors \(old1: 2 packages, 1 errors; old2: 1 packages, 0 errors\)\n  - never read: 1 packages \(packages\/e\)\n/u);
  const tests = render({ tests: { sha: 'before', at: 'new', startsLoaded: { sha: 'before', count: 13 }, ran: { 'packages/a/x.test.ts': 'new', 'packages/a/y.test.ts': 'before' }, failures: { x: error('packages/a/y.test.ts'), z: error('packages/a/y.test.ts') } } }, { restart: 'R' });
  assert.doesNotMatch(tests, /start files|never run:/u);
  assert.match(tests, /tests\*\*: NOT GREEN at new[^\n]*\n  - at this commit: 1 test files run, 0 red\n  - at older commits: 1 test files, 2 red \(before: 1 test files, 2 red\)\n/u);
});

test('reads messages with and without a file and shows what did not run', () => {
  assert.deepEqual([...diagnostics("../b/x.ts(1,2): error TS1: One\nerror TS2: Two\n  more\n", 'packages/a').keys()], ['packages/b/x.ts TS1 One', 'packages/a/tsconfig.json TS2 Two']);
  assert.deepEqual([...diagnostics(`x.ts(1,2): error TS1: from "/home/x/run/runs/large-1/packages/b/y"\n`, 'packages/a').keys()], ['packages/a/x.ts TS1 from "packages/b/y"']);
  const made = landed => render({ generated: { sha: 'new', landed, failures: {}, notes: ['13 generated files were out of date'] } }, { restart: 'R' });
  assert.match(made('old'), /generated\*\*: NOT LANDED, made at new \(13[^\n]*\n  - what was out of date at new is not on v0\.3 yet/u, 'also when nobody could say why');
  assert.match(made('new'), /generated\*\*: green at new/u);
  assert.match(render({ types: { failures: {}, stopped: 'only 7 GB disk free' } }, { restart: 'R' }), /types\*\*: not run yet[\s\S]*only 7 GB/u);
  assert.match(render({ tests: { sha: 'new', failures: { x: { text: 'x fails', known: true, since: 'new' }, y: { file: 'apps/a/b/c/d/e/f.ts', text: 'y fails', since: 'new' } } } }, { restart: 'R' }),
    /New at this revision \(1\)\n\n### no Lane \(1\)\n- x fails[\s\S]*\n- 1 apps\/a\/b\/c\/d\n/u);
  assert.match(render({ types: { sha: 'new', failures: {}, packages: { 'packages/a': { sha: 'old' } } } }, { running: { types: { now: new Map([['packages/a', 0]]) }, generated: { since: 0 } }, restart: 'R' }),
    /Running now: types of packages\/a since 1970-01-01 00:00 UTC[\s\S]*types\*\*: NOT COMPLETE[\s\S]*1 packages at this revision/u);
});
