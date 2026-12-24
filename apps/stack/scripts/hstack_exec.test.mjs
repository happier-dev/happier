// Runs the real launcher with real Git, rsync and pnpm. `ssh` leads to a second home directory on this host.
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, truncateSync, writeFileSync } from 'node:fs';
import { freemem, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const launcher = fileURLToPath(new URL('../bin/hstack-exec', import.meta.url));
const skip = process.platform !== 'linux' ? 'uses flock and /proc'
  : freemem() < 26 * 2 ** 30 && 'a worker starts a run only with 24 GB of free memory';

function checkout(t) {
  const base = mkdtempSync(join(tmpdir(), 'hx-'));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const repo = join(base, 'repo');
  const worker = join(base, 'worker');
  mkdirSync(worker);
  const write = (path, text, mode) => {
    mkdirSync(dirname(join(repo, path)), { recursive: true });
    writeFileSync(join(repo, path), text, { mode });
  };
  write('package.json', '{"name":"root","private":true}');
  write('pnpm-workspace.yaml', 'packages: [packages/*]\nnodeLinker: hoisted\n');
  write('packages/a/package.json', '{"name":"@happier-dev/a","version":"1.0.0","main":"index.js"}');
  write('packages/a/index.js', 'module.exports = "committed";\n');
  write('packages/c/package.json', '{"name":"plain-name","version":"1.0.0","main":"index.js"}');
  write('packages/c/index.js', 'module.exports = "linked";\n');
  write('packages/b/package.json', JSON.stringify({ name: '@happier-dev/b', version: '1.0.0',
    dependencies: { '@happier-dev/a': 'workspace:*', 'plain-name': 'workspace:*' }, scripts: { greet: 'node -p "process.argv.slice(1).join()"' } }));
  write('gone.txt', 'here');
  write('.gitignore', 'node_modules\n');
  mkdirSync(join(repo, 'apps/stack/bin'), { recursive: true });
  symlinkSync(launcher, join(repo, 'apps/stack/bin/hstack-exec'));
  execFileSync('pnpm', ['install', '--offline'], { cwd: repo, stdio: 'ignore' });
  execFileSync('git', ['init', '-q'], { cwd: repo });
  execFileSync('git', ['add', '.'], { cwd: repo });
  writeFileSync(join(base, 'workers.json'), JSON.stringify({ commandExecution: { targets: ['w'] },
    targets: [{ name: 'resting', ssh: 'resting', places: 1 }, { name: 'w', ssh: 'w', places: 1 }] }));
  execFileSync('git', ['config', 'happier.workerConfig', join(base, 'workers.json')], { cwd: repo });
  mkdirSync(join(base, 'bin'));
  writeFileSync(join(base, 'bin/ssh'), `#!/bin/bash
while [ $# -gt 0 ]; do case "$1" in -F|-o|-l) shift 2 ;; -*) shift ;; *) break ;; esac; done
echo "$1" >>${join(base, 'asked')}
shift; export HOME="${worker}" PATH="${join(base, 'worker-bin')}:$PATH"; cd; bash -c "$*"; status=$?
[ ! -e lost ] || exit 255
exit $status
`);
  chmodSync(join(base, 'bin/ssh'), 0o755);
  mkdirSync(join(base, 'worker-bin'));
  writeFileSync(join(base, 'worker-bin/hostname'), '#!/bin/sh\necho worker\n', { mode: 0o755 });
  const { CI, HSTACK_RUNNING, HAPPIER_DEV_TARGET_EXECUTION, HAPPIER_HSTACK_EXECUTION, ...env } = process.env;
  env.PATH = `${join(base, 'bin')}:${env.PATH}`;
  const args = [join(repo, 'apps/stack/bin/hstack-exec')];
  return {
    base, repo, worker, write, env, launcher: args[0],
    run: (...options) => spawnSync(args[0], options, { cwd: repo, env, encoding: 'utf8' }),
    start: (...options) => spawn(args[0], options, { cwd: repo, env, stdio: ['ignore', 'pipe', 'inherit'] }),
  };
}

const alive = marker => spawnSync('pgrep', ['-f', `^sleep ${marker}$`]).status === 0;
async function gone(marker) {
  for (let i = 0; i < 100 && alive(marker); i++) await sleep(200);
  assert.equal(alive(marker), false);
}

test('runs the command here, in its folder, with its variables and exit code', t => {
  const { run, repo } = checkout(t);
  const plain = run('--cwd=packages/a', '--env=WORD=a b', '--', 'sh', '-c', 'echo "$WORD" "$PWD"; exit 7');
  assert.equal(plain.stdout, `a b ${join(repo, 'packages/a')}\n`);
  assert.equal(plain.status, 7);
  assert.equal(run('--cwd=packages/b', '--script=greet', 'x', 'y').stdout.trim(), 'x,y');
  assert.equal(run('--').status, 64);
});

test('a run that waited for its turn ends with everything it started when its caller is killed', { skip }, async t => {
  const { run, start, repo } = checkout(t);
  execFileSync('git', ['config', 'happier.directTests', 'true'], { cwd: repo });
  execFileSync('git', ['config', 'happier.directTestFreeMemory', '0'], { cwd: repo });
  assert.equal(run('--', 'sh', '-c', 'exit 5').status, 5);
  const marker = 100_000 + process.pid;
  const child = start('--', 'sh', '-c', `echo started; setsid sleep ${marker} & sleep ${marker}`);
  await new Promise(resolve => child.stdout.once('data', resolve));
  child.kill('SIGKILL');
  await gone(marker);
});

test('a worker gets the files as they are now and keeps nothing of the run', { skip }, async t => {
  const { run, start, write, repo, worker } = checkout(t);
  const show = ['--cwd=packages/b', '--target=w', '--', 'sh', '-c',
    'node -p "require(\'@happier-dev/a\')"; node -p "require(\'plain-name\')"; ls ../../gone.txt; git ls-files ../a | wc -l; echo changed > ../a/package.json; exit 3'];
  const first = run(...show);
  assert.equal(first.status, 3, first.stderr);
  assert.deepEqual(first.stdout.split('\n'), ['committed', 'linked', '../../gone.txt', '2', '']);
  write('packages/a/index.js', 'module.exports = require("./new");\n');
  write('packages/a/new.js', 'module.exports = "edited";\n');
  rmSync(join(repo, 'gone.txt'));
  const second = run(...show);
  assert.deepEqual(second.stdout.split('\n'), ['edited', 'linked', '3', ''], second.stderr);
  assert.doesNotMatch(second.stderr, /installing dependencies/);

  // Tests leave folders behind that nobody may write to.
  const locked = run('--target=w', '--', 'sh', '-c', 'mkdir -p left/locked; ln packages/a/index.js left/locked/; chmod 555 left/locked packages/a');
  assert.equal(locked.status, 0, locked.stderr);

  const marker = 200_000 + process.pid;
  const child = start('--target=w', '--', 'sh', '-c', `echo started; sleep ${marker}`);
  await new Promise(resolve => child.stdout.once('data', resolve));
  child.kill('SIGKILL');
  await gone(marker);
  const runs = join(worker, '.happier-stack/run/runs');
  for (let i = 0; i < 50 && readdirSync(runs).length; i++) await sleep(200);
  assert.deepEqual(readdirSync(runs), []);
  const [mirror] = readdirSync(join(worker, '.happier-stack/run/mirrors'));
  const copy = join(worker, '.happier-stack/run/mirrors', mirror, 'src');
  assert.equal(existsSync(join(copy, 'gone.txt')), false);
  assert.equal(readFileSync(join(copy, 'packages/a/index.js'), 'utf8'), 'module.exports = require("./new");\n');
  assert.equal(statSync(join(copy, 'packages/a/index.js')).mode, statSync(join(repo, 'packages/a/index.js')).mode);
  assert.match(readFileSync(join(copy, 'packages/a/package.json'), 'utf8'), /1\.0\.0/);
});

test('the bytes that arrive on a worker are those of the last edit', { skip }, t => {
  const { run, write, repo } = checkout(t);
  const at = (path, time) => execFileSync('touch', ['-h', '-d', `@${time}`, join(repo, path)]);
  const link = target => { rmSync(join(repo, 'link'), { force: true }); symlinkSync(target, join(repo, 'link')); at('link', '1700000000.5'); };
  write('same-second.txt', 'one'); at('same-second.txt', '1700000000.1');
  write('set-back.txt', 'one'); at('set-back.txt', '1700000000.5');
  write('older.txt', 'one');
  write('one.txt', '1'); write('two.txt', '2'); link('one.txt');
  const seen = () => {
    const result = run('--target=w', '--', 'sh', '-c',
      'for f in same-second.txt set-back.txt older.txt gone.txt; do echo "$f $(cat $f 2>/dev/null || echo missing)"; done; echo "link $(readlink link) $(cat link)"');
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim().split('\n');
  };
  assert.deepEqual(seen(), ['same-second.txt one', 'set-back.txt one', 'older.txt one', 'gone.txt here', 'link one.txt 1']);

  write('same-second.txt', 'two'); at('same-second.txt', '1700000000.9');
  write('set-back.txt', 'two'); at('set-back.txt', '1700000000.5');
  write('older.txt', 'two'); at('older.txt', '1600000000');
  rmSync(join(repo, 'gone.txt')); link('two.txt');
  assert.deepEqual(seen(), ['same-second.txt two', 'set-back.txt two', 'older.txt two', 'gone.txt missing', 'link two.txt 2']);
});

test('a run stops when the folder of an earlier one cannot be removed', { skip: skip || (process.getuid() === 0 && 'root may remove everything') }, t => {
  const { run, worker } = checkout(t);
  const runs = join(worker, '.happier-stack/run/runs');
  mkdirSync(join(runs, '1/old'), { recursive: true });
  chmodSync(runs, 0o555);
  const result = run('--target=w', '--', 'echo', 'started');
  chmodSync(runs, 0o755);
  assert.equal(result.status, 75, result.stderr);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /could not remove \S+\/runs\/1 on /);
});

test('a lost connection is not reported as the result of the command', { skip }, t => {
  const { run } = checkout(t);
  assert.notEqual(run('--target=w', '--', 'sh', '-c', 'exit 255').status, 75);
  const result = run('--target=w', '--', 'sh', '-c', 'touch "$HOME/lost"');
  assert.equal(result.status, 75, result.stderr);
  assert.match(result.stderr, /lost the connection to w/);
});

test('a script goes to a worker from a checkout whose runs wait for memory, and stays here with --local', { skip }, t => {
  const { run, repo, base } = checkout(t);
  execFileSync('git', ['config', 'happier.directTests', 'true'], { cwd: repo });
  execFileSync('git', ['config', 'happier.directTestFreeMemory', '0'], { cwd: repo });
  const there = run('--cwd=packages/b', '--script=greet', 'x');
  assert.equal(there.stdout.trim(), 'x', there.stderr);
  assert.match(there.stderr, /running on w/);
  // Only the workers listed for it take part in the automatic choice.
  assert.doesNotMatch(readFileSync(join(base, 'asked'), 'utf8'), /resting/);
  const here = run('--cwd=packages/b', '--local', '--local-reason=measures this host', '--script=greet', 'x');
  assert.equal(here.stdout.trim(), 'x', here.stderr);
  assert.doesNotMatch(here.stderr, /running on/);
});

test('the module cache keeps what was read last, also when that was not the first time', { skip }, async t => {
  const { run, repo } = checkout(t);
  for (const [name, value] of [['directTests', 'true'], ['directTestFreeMemory', '0']]) {
    execFileSync('git', ['config', `happier.${name}`, value], { cwd: repo });
  }
  const state = join(repo, '.git/direct-tests');
  const cache = join(state, 'cache');
  mkdirSync(cache, { recursive: true });
  // Empty files that claim 2.5 GB each; three of them are more than the limit.
  const read = async name => { await sleep(50); execFileSync('head', ['-c', '1', join(cache, name)]); await sleep(50); };
  const add = async name => {
    writeFileSync(join(cache, name), '');
    truncateSync(join(cache, name), 2.5e9);
    await read(name);
  };
  const trim = async done => {
    rmSync(join(state, 'trimmed-cache'), { force: true });
    const before = Date.now();
    run('--', 'true');
    for (let tries = 0; !done(before) && tries < 50; tries += 1) await sleep(100);
  };
  await add('hot');
  await add('cold');
  await trim(before => ['hot', 'cold'].every(name => statSync(join(cache, name)).ctimeMs >= before));
  await read('hot');
  await add('new');
  await trim(() => !existsSync(join(cache, 'cold')) || !existsSync(join(cache, 'hot')));
  assert.deepEqual(readdirSync(cache).filter(name => name.length < 5).sort(), ['hot', 'new']);
});
