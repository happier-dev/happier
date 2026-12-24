import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const source = dirname(fileURLToPath(import.meta.url));
const { diagnostics, nearestTests, packagesToCheck, render } = await import('./check.mjs');

// A small real repository whose packages print what a compiler would, checked by the real command in its real unit.
test('names new type errors with the commit that made them, and never calls an unfinished check green', { skip: spawnSync('systemctl', ['--user', 'show-environment']).status !== 0 && 'needs systemd' }, t => {
  const home = mkdtempSync(join(tmpdir(), 'landed-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const repo = join(home, 'repo');
  const write = (path, text) => { mkdirSync(dirname(join(repo, path)), { recursive: true }); writeFileSync(join(repo, path), text); };
  const git = (...args) => execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], { cwd: repo, encoding: 'utf8' });
  const commit = (subject, lane) => { git('add', '-A'); git('commit', '-qm', `${subject}\n\nLane: ${lane}`); };
  const types = () => {
    const run = spawnSync(process.execPath, ['scripts/landed/check.mjs', '--step', 'types'], { cwd: repo, encoding: 'utf8' });
    assert.equal(run.status, 0, run.stderr);
    const { state, events } = JSON.parse(run.stdout);
    return { ...state.types, events, checked: [...run.stderr.matchAll(/errors {2}(\S+)/gu)].map(match => match[1]) };
  };
  const unmeasured = 'types of apps/ui: not measured yet';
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
  assert.deepEqual([first.checked.sort(), first.notRun, first.events], [['packages/a', 'packages/b', 'packages/c'], [unmeasured], []]);

  write('packages/a/src/value.ts', "export const value = '1';\n");
  write('packages/b/messages', "src/use.ts(1,10): error TS2322: Type 'string' is not assignable to type 'number'.\n");
  commit('refactor: make the value a text', 'TWO');
  write('notes.md', 'x\n');
  commit('docs: unrelated', 'THREE');
  const broken = types();
  assert.deepEqual(broken.checked.sort(), ['packages/a', 'packages/b'], 'only what changed and what depends on it');
  const [failure] = Object.values(broken.failures);
  assert.deepEqual([failure.file, failure.by.lane, failure.fresh], ['packages/b/src/use.ts', 'TWO', true]);
  assert.match(broken.events[0], /^NEW types .*TS2322.*make the value a text/u);

  write('packages/b/messages', "src/use.ts(7,10): error TS2322: Type 'string' is not assignable to type 'number'.\n");
  commit('docs: move it down', 'FOUR');
  assert.deepEqual(types().events, [], 'a moved line is not a new failure');

  write('packages/b/package.json', JSON.stringify({ name: 'b', dependencies: { a: 'workspace:*' }, scripts: { typecheck: 'echo no memory; exit 3' } }));
  commit('chore: break the command', 'FIVE');
  const unread = types();
  assert.match(unread.notRun[1], /packages\/b: .*no memory/u);
  assert.equal(Object.keys(unread.failures).length, 1, 'what was known stays open');

  write('packages/b/package.json', JSON.stringify({ name: 'b', dependencies: { a: 'workspace:*' }, scripts: { typecheck } }));
  write('packages/b/messages', '');
  commit('fix: repair both', 'SIX');
  const repaired = types();
  assert.deepEqual([repaired.failures, repaired.notRun], [{}, [unmeasured]]);
  assert.match(repaired.events[0], /^GONE types /u);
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
  assert.match(render({ types: { notRun: ['types: only 7 GB disk free'], at: '2026-01-01T00:00:00Z', seconds: 0 } }, { restart: 'R' }), /types\*\*: not run yet[\s\S]*only 7 GB/u);
  assert.match(render({ tests: { sha: 'a'.repeat(40), at: '2026-01-01T00:00:00Z', seconds: 1, failures: { x: { text: 'x fails', known: false } } } }, { restart: 'R' }), /x fails\n {2}not known whether it was there before/u);
  assert.match(render({ types: { sha: 'a'.repeat(40), at: '2026-01-01T00:00:00Z', seconds: 1, failures: {}, notRun: ['x: no memory'] } }, { restart: 'R' }),
    /types\*\*: NOT COMPLETE[\s\S]*not run: x: no memory/u);
});
