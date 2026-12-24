import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const source = dirname(fileURLToPath(import.meta.url));
const { diagnostics, nearestTests, packagesToCheck, render } = await import('./check.mjs');

// A small real repository whose packages print what a compiler would, checked by the real command in its real unit.
test('names new type errors with the commit that made them, and never calls an unfinished check green', { skip: spawnSync('systemctl', ['--user', 'show-environment']).status !== 0 && 'needs systemd' }, async t => {
  const home = mkdtempSync(join(tmpdir(), 'landed-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const repo = join(home, 'repo');
  const write = (path, text) => { mkdirSync(dirname(join(repo, path)), { recursive: true }); writeFileSync(join(repo, path), text); };
  const git = (...args) => execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], { cwd: repo, encoding: 'utf8' });
  const commit = (subject, lane) => { git('add', '-A'); git('commit', '-qm', `${subject}\n\nLane: ${lane}`); };
  const command = ['scripts/landed/check.mjs', '--step', 'types'];
  const types = () => {
    const run = spawnSync(process.execPath, command, { cwd: repo, encoding: 'utf8' });
    assert.equal(run.status, 0, run.stderr);
    const messages = run.stdout.trim().split('\n').map(line => JSON.parse(line));
    return { ...messages.at(-1).state.types, events: messages.flatMap(({ events = [] }) => events), checked: [...new Set(messages.flatMap(({ now }) => now ?? []))] };
  };
  const typecheck = 'cat messages; test ! -s messages';
  write('package.json', JSON.stringify({ private: true }));
  for (const [name, dependencies] of [['a', {}], ['b', { a: 'workspace:*' }], ['c', {}]]) {
    write(`packages/${name}/package.json`, JSON.stringify({ name, dependencies, scripts: { typecheck } }));
    write(`packages/${name}/messages`, '');
  }
  write('packages/a/src/value.ts', 'export const value = 1;\n');
  write('packages/b/src/use.ts', "import { value } from '@happier-dev/a/value';\n");
  cpSync(source, join(repo, 'scripts/landed'), { recursive: true });
  write('pnpm-workspace.yaml', 'packages: [packages/*]\n');
  write('.gitignore', 'node_modules\n');
  execFileSync('pnpm', ['install', '--lockfile-only', '--offline'], { cwd: repo });
  git('init', '-q');
  commit('feat: start', 'ONE');
  const first = types();
  assert.deepEqual([first.checked.sort(), first.events, first.stopped], [['packages/a', 'packages/b', 'packages/c'], [], undefined]);

  write('packages/a/src/value.ts', "export const value = '1';\n");
  write('packages/b/messages', "src/use.ts(1,10): error TS2322: Type 'string' is not assignable to type 'number'.\n");
  commit('refactor: make the value a text', 'TWO');
  write('notes.md', 'x\n');
  commit('docs: unrelated', 'THREE');
  const broken = types();
  assert.deepEqual(broken.checked.sort(), ['packages/a', 'packages/b'], 'only what changed and what depends on it');
  const [failure] = Object.values(broken.failures);
  assert.deepEqual([failure.file, failure.by.lane, failure.known], ['packages/b/src/use.ts', 'TWO', true]);
  assert.match(broken.events[0], /^NEW types .*TS2322.*make the value a text/u);

  write('packages/b/messages', "src/use.ts(7,10): error TS2322: Type 'string' is not assignable to type 'number'.\n");
  commit('docs: move it down', 'FOUR');
  assert.deepEqual(types().events, [], 'a moved line is not a new failure');

  write('packages/b/package.json', JSON.stringify({ name: 'b', dependencies: { a: 'workspace:*' }, scripts: { typecheck: 'echo no memory; exit 3' } }));
  commit('chore: break the command', 'FIVE');
  const unread = types();
  assert.match(render({ types: unread }, { restart: 'R' }), /types\*\*: NOT COMPLETE, 1 failures[\s\S]*not run: types of packages\/b: .*no memory/u);
  assert.equal(Object.keys(unread.failures).length, 1, 'what was known stays open');

  write('packages/b/package.json', JSON.stringify({ name: 'b', dependencies: { a: 'workspace:*' }, scripts: { typecheck } }));
  write('packages/b/messages', '');
  commit('fix: repair both', 'SIX');
  const repaired = types();
  assert.deepEqual([repaired.failures, repaired.packages['packages/b'].reason], [{}, undefined]);
  assert.match(repaired.events[0], /^GONE types /u);

  write('packages/a/messages', 'src/value.ts(1,1): error TS1: One\n');
  write('packages/b/package.json', JSON.stringify({ name: 'b', dependencies: { a: 'workspace:*' }, scripts: { typecheck: 'test -e ../../node_modules/go || sleep 60' } }));
  commit('chore: interrupted while the second package runs', 'SEVEN');
  const interrupted = spawn(process.execPath, command, { cwd: repo, stdio: ['ignore', 'pipe', 'ignore'] });
  for await (const line of createInterface({ input: interrupted.stdout })) if (JSON.parse(line).now?.includes('packages/b')) break;
  write('node_modules/go', '');
  const resumed = types();
  assert.deepEqual([resumed.checked, Object.keys(resumed.failures).length], [['packages/b'], 1], 'the finished package stays, the interrupted one runs again');
});

test('checks Protocol, the CLI, Server and App first, and everything after a change of the compiler setup', () => {
  const packages = ['packages/a', 'apps/server', 'apps/ui', 'packages/b'].map(folder => ({ folder, name: folder, uses: folder === 'packages/b' ? ['packages/a'] : [] }));
  const folders = changed => packagesToCheck(packages, changed).map(({ folder }) => folder);
  assert.deepEqual(folders(['packages/b/x.ts']), ['apps/server', 'apps/ui', 'packages/b']);
  assert.deepEqual(folders(['packages/a/x.ts']), ['apps/server', 'apps/ui', 'packages/a', 'packages/b']);
  assert.deepEqual(folders(['docs/x.md']), []);
  for (const all of [undefined, ['pnpm-lock.yaml'], ['scripts/workspaces/runTypeScriptCli.mjs']]) assert.equal(folders(all).length, 4);
});

test('reads messages with and without a file, takes the nearest tests first, shows what did not run', () => {
  assert.deepEqual([...diagnostics("../b/x.ts(1,2): error TS1: One\nerror TS2: Two\n  more\n", 'packages/a').keys()], ['packages/b/x.ts TS1 One', 'packages/a/tsconfig.json TS2 Two']);
  const text = { 'apps/ui/sources/a.ts': '', 'apps/ui/sources/b.ts': "import '@/a'", 'apps/ui/sources/b.test.ts': "import './b'",
    'apps/ui/sources/a.test.ts': "import { a } from './a'", 'apps/ui/sources/c.test.ts': "import './c'" };
  assert.deepEqual(nearestTests(['apps/ui/sources/a.ts'], Object.keys(text), path => text[path]), ['apps/ui/sources/a.test.ts', 'apps/ui/sources/b.test.ts']);
  assert.match(render({ types: { failures: {}, stopped: 'only 7 GB disk free' } }, { restart: 'R' }), /types\*\*: not run yet[\s\S]*only 7 GB/u);
  assert.match(render({ tests: { sha: 'new', failures: { x: { text: 'x fails', known: true, since: 'new' }, y: { file: 'apps/a/b/c/d/e/f.ts', text: 'y fails', since: 'new' } } } }, { restart: 'R' }),
    /New at this revision \(1\)\n\n### no Lane \(1\)\n- x fails[\s\S]*\n- 1 apps\/a\/b\/c\/d\n/u);
  assert.match(render({ types: { sha: 'new', failures: {}, packages: { 'packages/a': { sha: 'old' } } } }, { running: { name: 'types', now: new Map([['packages/a', 0]]) }, restart: 'R' }),
    /Running now: types of packages\/a since 1970-01-01 00:00 UTC[\s\S]*types\*\*: NOT COMPLETE[\s\S]*1 packages at this revision/u);
});
