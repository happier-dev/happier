// Runs the real launcher with real Git, rsync and pnpm. `ssh` leads to a second home directory on this host.
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { chmodSync, closeSync, existsSync, linkSync, mkdirSync, mkdtempSync, openSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, symlinkSync, truncateSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

const launcher = fileURLToPath(new URL('../bin/hstack-exec', import.meta.url));
const awk = execFileSync('sh', ['-c', 'command -v awk'], { encoding: 'utf8' }).trim();
const skip = process.platform !== 'linux' && 'uses flock and /proc';

function checkout(t, { separateWorkerHomes = false } = {}) {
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
  write('packages/a/package.json', '{"name":"@happier-dev/a","version":"1.0.0","main":"src/index.js"}');
  write('packages/a/src/index.js', 'module.exports = "committed";\n');
  write('packages/c/package.json', '{"name":"plain-name","version":"1.0.0","main":"src/index.js"}');
  write('packages/c/src/index.js', 'module.exports = "linked";\n');
  write('packages/b/package.json', JSON.stringify({ name: '@happier-dev/b', version: '1.0.0',
    dependencies: { '@happier-dev/a': 'workspace:*', 'plain-name': 'workspace:*' }, scripts: { greet: 'node -p "process.argv.slice(1).join()"', 'typecheck:local': 'echo checked' } }));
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
printf '%s\\n' "$*" >>${join(base, 'ssh-args')}
while [ $# -gt 0 ]; do case "$1" in -F|-o|-l) shift 2 ;; -*) shift ;; *) break ;; esac; done
echo "$1" >>${join(base, 'asked')}
worker_home="${worker}${separateWorkerHomes ? '/$1' : ''}"
shift; export HOME="$worker_home" PATH="${join(base, 'worker-bin')}:$PATH"; cd; bash -c "$*"; status=$?
[ ! -e lost ] || exit 255
exit $status
`);
  chmodSync(join(base, 'bin/ssh'), 0o755);
  // What a launcher reads as free memory. The host of the tests can be short of it, and every run would wait then.
  writeFileSync(join(base, 'bin/awk'), `#!/bin/bash
case "$*" in *MemAvailable*|*memory.max*) echo 64 ;; *) exec ${awk} "$@" ;; esac
`, { mode: 0o755 });
  mkdirSync(join(base, 'worker-bin'));
  writeFileSync(join(base, 'worker-bin/hostname'), '#!/bin/sh\necho worker\n', { mode: 0o755 });
  // Use a known load for both the local launcher and the worker.
  writeFileSync(join(base, 'bin/cut'), `#!/bin/sh
case "$*" in *loadavg*) echo 1 ;; *) PATH="\${PATH#*:}"; exec cut "$@" ;; esac
`, { mode: 0o755 });
  // The outer worker owns its scratch. This checkout launches independent test runs.
  // NODE_OPTIONS: the test runner's own source loader doesn't know the packages of this small repository.
  const { CI, NODE_OPTIONS, GOMEMLIMIT, HSTACK_RUNNING, HAPPIER_DEV_TARGET_EXECUTION, HAPPIER_STACK_TEST_ISOLATED_ROOT, HAPPIER_E2E_SERVER_LIGHT_TEMPLATE_CACHE_DIR, ...env } = process.env;
  env.PATH = `${join(base, 'bin')}:${env.PATH}`;
  // Keep the worker's files separate from the real home.
  env.HOME = join(base, 'home');
  mkdirSync(env.HOME);
  const args = [join(repo, 'apps/stack/bin/hstack-exec')];
  return {
    base, repo, worker, write, env, launcher: args[0],
    // A run that never starts fails its test instead of holding up all of them.
    run: (...options) => spawnSync(args[0], options, { cwd: repo, env, encoding: 'utf8', timeout: 120_000 }),
    start: (...options) => spawn(args[0], options, { cwd: repo, env, stdio: ['ignore', 'pipe', 'inherit'] }),
  };
}

/** A lane: a linked checkout that holds only package b and an edited package a, without node_modules. */
function lane({ repo, base }) {
  const path = join(base, 'lane');
  const git = (...args) => execFileSync('git', args, { cwd: path, stdio: 'ignore' });
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@localhost', 'commit', '-qm', 'all'], { cwd: repo });
  execFileSync('git', ['worktree', 'add', '-q', '--no-checkout', '--detach', path], { cwd: repo });
  git('sparse-checkout', 'set', '--no-cone', 'package.json', 'pnpm-*.yaml', '.gitignore', 'packages/*/package.json', 'packages/a', 'packages/b');
  git('checkout', '-q');
  writeFileSync(join(path, 'packages/a/src/index.js'), 'module.exports = "edited in the lane";\n');
  return path;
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

test('unknown launcher options report the replacement command syntax in one line', () => {
  const result = spawnSync(launcher, ['--class=retired'], { encoding: 'utf8' });
  assert.equal(result.status, 64);
  assert.equal(result.stdout, '');
  const lines = result.stderr.trim().split('\n');
  assert.equal(lines.length, 1, result.stderr);
  assert.match(lines[0], /unknown option --class=retired/);
  assert.match(lines[0], /--target=NAME.*--large.*--base=COMMIT.*after --/);
});

test('with --repo a command keeps its folder inside that checkout, and starts at its top from elsewhere', t => {
  const { base, repo, env, launcher: path } = checkout(t);
  const folder = (cwd, ...options) => spawnSync(path, [`--repo=${repo}`, ...options, '--', 'pwd', '-P'], { cwd, env, encoding: 'utf8' }).stdout.trim();
  const other = join(repo, 'packages/b/other');
  execFileSync('git', ['init', '-q', other]);
  assert.deepEqual([folder(join(repo, 'packages/b')), folder(join(repo, 'packages/b'), '--cwd=packages/a'), folder(base), folder(other)],
    [join(repo, 'packages/b'), join(repo, 'packages/a'), repo, repo]);
});

// It fails only here with the `cat` of uutils, not with that of GNU.
test('both outputs in one file lose nothing', { skip }, t => {
  const { base, repo, env, launcher: path } = checkout(t);
  const both = join(base, 'both');
  const { status } = spawnSync('bash', ['-c', `"${path}" --target=w -- sh -c 'seq 1000000 1300000 & seq 2000000 2100000 >&2; wait' >"${both}" 2>&1`], { cwd: repo, env, timeout: 120_000 });
  assert.equal(status, 0);
  // A line of one can stand within a line of the other, so what counts is the bytes.
  const digits = readFileSync(both, 'utf8').replace(/^\[hstack-exec\].*\n/gmu, '').length;
  assert.equal(digits, (300001 + 100001) * 8);
});

// ssh makes its error output non-blocking. Shared with ours, as in `2>&1`, a slow reader would end the run's output.
test('a slow reader of both streams together gets all of the output', { skip }, t => {
  const { base, repo, env, launcher: path } = checkout(t);
  const ssh = readFileSync(join(base, 'bin/ssh'), 'utf8');
  writeFileSync(join(base, 'bin/ssh'), ssh.replace('\n', '\nperl -MFcntl -e "fcntl STDERR, F_SETFL, O_WRONLY | O_NONBLOCK"\n'));
  const { stdout } = spawnSync('bash', ['-c', `"${path}" --target=w -- sh -c 'head -c 3000000 /dev/zero; echo said >&2' 2>&1 | (sleep 8; tr -cd '\\0' | wc -c)`],
    { cwd: repo, env, encoding: 'utf8', timeout: 120_000 });
  assert.equal(Number(stdout), 3_000_000);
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

test('a run leaves no temporary folder when its whole process group is killed, at its end or on the way', { skip }, async t => {
  const { base, repo, env, launcher: path } = checkout(t);
  execFileSync('git', ['config', 'happier.directTests', 'true'], { cwd: repo });
  execFileSync('git', ['config', 'happier.directTestFreeMemory', '0'], { cwd: repo });
  const own = join(base, 'tmp');
  mkdirSync(own);
  const start = (...options) => spawn(path, options, { cwd: repo, env: { ...env, TMPDIR: own }, stdio: ['ignore', 'pipe', 'inherit'], detached: true });
  const killGroup = child => { try { process.kill(-child.pid, 'SIGKILL'); } catch (error) { assert.equal(error.code, 'ESRCH'); } };
  const removed = async folder => { for (let i = 0; i < 100 && existsSync(folder); i++) await sleep(100); return !existsSync(folder); };
  // An agent's shell kills what is left of the group as soon as the command has ended.
  for (const [when, last] of [['exit', ''], ['stdout', '; sleep 300']]) {
    const child = start('--local', '--', 'sh', '-c', `echo "$TMPDIR"; touch "$TMPDIR/left"${last}`, '--test');
    const ended = once(child, 'exit');
    const [folder] = await once(child.stdout, 'data');
    if (when === 'exit') await ended;
    killGroup(child);
    assert.match(String(folder).trim(), /^\/tmp\/hs\.[^/]+$/);
    assert.equal(await removed(String(folder).trim()), true, when);
  }
  writeFileSync(join(base, 'bin/ssh'), '#!/bin/sh\nexec sleep 300\n');
  const sending = start('--target=w', '--', 'true');
  while (!readdirSync(own).length) await sleep(50, null, { signal: t.signal });
  const [folder] = readdirSync(own);
  await sleep(500);
  killGroup(sending);
  assert.equal(await removed(join(own, folder)), true, 'sending');
});

test('a Stack test run keeps the temporary folder that its runner protects', { skip }, t => {
  const { run, repo, base, env } = checkout(t);
  execFileSync('git', ['config', 'happier.directTests', 'true'], { cwd: repo });
  Object.assign(env, { HAPPIER_STACK_TEST_ISOLATED_ROOT: base, TMPDIR: base });
  assert.equal(run('--', 'sh', '-c', 'echo "$TMPDIR"', '--test').stdout.trim(), base);
});

test('a run ends the programs left in its folders, also those in a scope of their own, and no others', { skip }, async t => {
  const { run, base, repo } = checkout(t);
  const leave = (name, folder, ignore = '') => `(mkdir -p "${folder}" && cd "${folder}" && $own sh -c '${ignore} echo $$ >${base}/${name}; exec sleep 300' &) >/dev/null 2>&1 </dev/null; while [ ! -s ${base}/${name} ]; do sleep 0.1; done; `;
  const own = 'if systemctl --user show-environment >/dev/null 2>&1; then own="systemd-run --user --scope --quiet --collect --expand-environment=no"; else own=setsid; fi; ';
  const pid = name => Number(readFileSync(join(base, name), 'utf8'));
  const alive = name => { try { process.kill(pid(name), 0); return true; } catch { return false; } };
  const ended = async names => { for (let i = 0; i < 100 && names.some(alive); i++) await sleep(100); return names.filter(alive); };
  t.after(() => { for (const name of ['deaf', 'plain', 'next', 'temporary', 'checkout']) if (existsSync(join(base, name)) && alive(name)) process.kill(pid(name), 'SIGKILL'); });
  const there = run('--target=w', '--', 'sh', '-c', own + leave('deaf', '$PWD', 'trap "" TERM;') + leave('plain', '$PWD/packages')
    + leave('next', '${PWD}0') + 'echo done');
  assert.equal(there.stdout, 'done\n', there.stderr);
  assert.deepEqual(await ended(['deaf', 'plain']), []);
  assert.equal(alive('next'), true, 'small-10 is not small-1');
  execFileSync('git', ['config', 'happier.directTests', 'true'], { cwd: repo });
  execFileSync('git', ['config', 'happier.directTestFreeMemory', '0'], { cwd: repo });
  // A test gets a temporary folder of its own.
  const here = run('--', 'sh', '-c', own + leave('temporary', '$TMPDIR/home') + leave('checkout', '$PWD/packages') + 'echo done', '--test');
  assert.equal(here.stdout, 'done\n', here.stderr);
  assert.deepEqual(await ended(['temporary']), []);
  assert.equal(alive('checkout'), true);
});

test('a run gives its place back before its files are removed', { skip }, async t => {
  const { run, base, worker } = checkout(t);
  writeFileSync(join(base, 'workers.json'), JSON.stringify({ targets: [{ name: 'w', ssh: 'w', places: 1 }] }));
  const rm = execFileSync('sh', ['-c', 'command -v rm'], { encoding: 'utf8' }).trim();
  writeFileSync(join(base, 'bin/rm'), `#!/bin/sh\nfor last; do :; done\ncase "$last" in */run/runs/*|runs/*) [ ! -e "$last/package.json" ] || sleep 4 ;; esac\nexec ${rm} "$@"\n`, { mode: 0o755 });
  const own = '(cd "$TMPDIR" && exec sleep 300 >/dev/null 2>&1 </dev/null &); echo $PWD';
  const [first, second] = [run('--target=w', '--', 'sh', '-c', own), run('--target=w', '--', 'pwd')];
  assert.equal(second.stdout, first.stdout, second.stderr);
  assert.doesNotMatch(second.stderr, /places for large runs are taken/);
  const runs = join(worker, '.happier-stack/run/runs');
  while (readdirSync(runs).length) await sleep(100, null, { signal: t.signal });
});

test('a worker gets the files as they are now and keeps nothing of the run', { skip }, async t => {
  const { run, start, write, repo, worker } = checkout(t);
  const show = ['--cwd=packages/b', '--target=w', '--', 'sh', '-c',
    'node -p "require(\'@happier-dev/a\')"; node -p "require(\'plain-name\')"; ls ../../gone.txt; git ls-files ../a | wc -l; echo changed > ../a/package.json; exit 3'];
  const first = run(...show);
  assert.equal(first.status, 3, first.stderr);
  assert.deepEqual(first.stdout.split('\n'), ['committed', 'linked', '../../gone.txt', '2', '']);
  write('packages/a/src/index.js', 'module.exports = require("./new");\n');
  write('packages/a/src/new.js', 'module.exports = "edited";\n');
  // Left by a command with a mistake in it. No program may take such a name for an option.
  for (const name of ['--help', '-.rej']) write(name, '');
  rmSync(join(repo, 'gone.txt'));
  const second = run(...show);
  assert.deepEqual(second.stdout.split('\n'), ['edited', 'linked', '3', ''], second.stderr);
  assert.doesNotMatch(second.stderr, /installing dependencies|unrecognized option/);
  for (const name of ['--help', '-.rej']) rmSync(join(repo, name));

  // Tests leave folders behind that nobody may write to.
  const locked = run('--target=w', '--', 'sh', '-c', 'ls node_modules/.installed/node_modules >/dev/null || exit 9; mkdir -p left/locked; ln packages/a/src/index.js left/locked/; chmod 555 left/locked packages/a');
  assert.equal(locked.status, 0, locked.stderr);

  const marker = 200_000 + process.pid;
  const child = start('--target=w', '--', 'sh', '-c', `echo started; sleep ${marker}`);
  await new Promise(resolve => child.stdout.once('data', resolve));
  child.kill('SIGKILL');
  await gone(marker);
  const runs = join(worker, '.happier-stack/run/runs');
  for (let i = 0; i < 50 && readdirSync(runs).length; i++) await sleep(200);
  assert.deepEqual(readdirSync(runs), []);
  const kept = text => {
    const id = createHash('sha1').update(`blob ${Buffer.byteLength(text)}\0${text}`).digest('hex');
    return join(worker, '.happier-stack/run/files', id.slice(0, 2), id);
  };
  // Kept read-only for runs that are no tests.
  const file = `${kept('module.exports = require("./new");\n')}.test`;
  assert.equal(readFileSync(file, 'utf8'), 'module.exports = require("./new");\n');
  assert.equal(statSync(file).mode & 0o777, 0o444);
  assert.match(readFileSync(kept(readFileSync(join(repo, 'packages/a/package.json'), 'utf8')), 'utf8'), /1\.0\.0/);
});

test('a place keeps the sources for its next run, and nothing that the last one wrote', { skip }, async t => {
  const { base, run, write, repo, worker } = checkout(t);
  // The next run waits for this place while it is still being cleared.
  writeFileSync(join(base, 'workers.json'), JSON.stringify({ targets: [{ name: 'w', ssh: 'w', smallPlaces: 1 }] }));
  write('packages/a/src/replaced.js', 'committed'); write('packages/a/src/deleted.js', 'committed');
  write('packages/a/src/moved/one.js', 'committed'); write('packages/a/src/later', 'a file'); write('a name.txt', 'committed');
  write('probe.test.mjs', `import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
    import { execFileSync } from 'node:child_process';
    const read = path => existsSync(path) ? statSync(path).isDirectory() ? readdirSync(path).join() : readFileSync(path, 'utf8') : 'none';
    console.log(JSON.stringify({ folder: statSync('packages/a/src').ino, texts: ['packages/a/src/replaced.js', 'packages/a/src/deleted.js', 'packages/a/src/moved',
      'packages/a/src/later', 'a name.txt', 'left', 'packages/a/node_modules', 'packages/b/node_modules/left'].map(read), files: execFileSync('git', ['ls-files'], { encoding: 'utf8' }) }));
    for (const path of ['packages/a/src/replaced.js', 'packages/a/src/deleted.js']) rmSync(path);
    writeFileSync('packages/a/src/replaced.js', 'by the run');
    mkdirSync('left/deep', { recursive: true }); writeFileSync('left/deep/file', ''); chmodSync('left', 0o755);
    mkdirSync('packages/a/node_modules', { recursive: true }); writeFileSync('packages/b/node_modules/left', '');
    if (process.argv[2]) chmodSync('packages/a/src', 0o555);`);
  const probe = (...more) => { const result = run('--target=w', '--', 'node', 'probe.test.mjs', ...more); assert.equal(result.status, 0, result.stderr); return JSON.parse(result.stdout); };
  const same = ['committed', 'committed', 'one.js', 'a file', 'committed', 'none', 'none', 'none'];
  const first = probe();
  assert.deepEqual(first.texts, same);
  const left = join(worker, '.happier-stack/run/runs/small-1');
  assert.equal(existsSync(join(left, 'packages/a/src/index.js')), true, 'the sources stay');
  // It is cleared after the caller has the result.
  while (existsSync(join(left, 'left')) || existsSync(join(left, 'node_modules'))) await sleep(50, null, { signal: t.signal });
  const second = probe();
  assert.deepEqual(second, first, 'the same folder with the same files');
  // The first run made the installation, which must not bring that run's list of files to later ones.
  for (const text of ['edited', 'committed', 'edited']) { write('a name.txt', text); assert.equal(probe().texts[4], text); }
  rmSync(join(repo, 'packages/a/src/moved'), { recursive: true }); rmSync(join(repo, 'packages/a/src/later'));
  write('packages/a/src/later/two.js', 'now a folder'); write('a name.txt', 'edited');
  const third = probe('close');
  assert.deepEqual(third.texts, ['committed', 'committed', 'none', 'two.js', 'edited', 'none', 'none', 'none']);
  assert.equal(third.folder, first.folder);
  assert.match(third.files, /^a name\.txt$/mu);
  // The run closed a folder: all of them are made anew.
  assert.deepEqual(probe().texts, third.texts);
  // Another kind of run writes into its sources, so it gets copies in a folder of its own.
  const copies = run('--target=w', '--', 'sh', '-c', 'pwd; echo changed >packages/a/src/index.js');
  assert.match(copies.stdout, /small-1\.own$|large-1\.own$/mu);
  assert.equal(readFileSync(join(left, 'packages/a/src/index.js'), 'utf8'), 'module.exports = "committed";\n');
  // Its test files are the kept ones all the same, and writing into one doesn't reach another run.
  const tests = run('--target=w', '--', 'sh', '-c', `pwd; stat -c %h probe.test.mjs; node -e 'require("fs").appendFileSync("probe.test.mjs", "changed")' 2>&1
    echo own >new; mv new probe.test.mjs; cat probe.test.mjs`);
  assert.match(tests.stdout, /\.own\n[2-9]\n[^]*EACCES[^]*\nown\n$/, tests.stderr);
  // So is all code of a run that only builds, except what generators write and fixtures.
  write('packages/a/src/x.generated.js', 'old'); write('packages/a/list.json', 'old'); write('packages/a/fixtures/one.mjs', 'old');
  write('packages/a/make.mjs', `import { appendFileSync, readFileSync, statSync } from 'node:fs';
    for (const path of ['packages/a/src/index.js', 'packages/a/src/x.generated.js', 'packages/a/list.json', 'packages/a/fixtures/one.mjs']) {
      try { appendFileSync(path, '+'); } catch (error) { console.log(error.code, statSync(path).nlink > 1); continue; }
      console.log(readFileSync(path, 'utf8'));
    }
    console.log(process.env.HAPPIER_WORKSPACE_CHECKOUT_ONCE, process.cwd());`);
  const built = run('--target=w', '--', 'sh', '-c', 'node packages/a/make.mjs build 2>&1 | tail -n 9');
  assert.match(built.stdout, /^EACCES true\nold\+\nold\+\nold\+\n1 \S+\.own\n$/, built.stderr);
  // A command that also edits by itself keeps its copies.
  assert.equal(run('--target=w', '--', 'sh', '-c', 'echo build >packages/a/src/index.js; cat packages/a/src/index.js').stdout, 'build\n');
  assert.deepEqual(probe().texts, third.texts);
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
  mkdirSync(join(runs, 'large-1.own/old'), { recursive: true });
  chmodSync(runs, 0o555);
  const result = run('--target=w', '--', 'echo', 'started');
  chmodSync(runs, 0o755);
  assert.equal(result.status, 75, result.stderr);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /could not remove \S+\/runs\/large-1\.own on /);
});

test('a lost connection is not reported as the result of the command', { skip }, t => {
  const { run, base } = checkout(t);
  const completed = run('--target=w', '--', 'printf', 'completed');
  assert.equal(completed.stdout, 'completed', completed.stderr);
  const sessions = readFileSync(join(base, 'ssh-args'), 'utf8').split('\n')
    .filter(args => args.includes('ServerAliveCountMax='));
  assert.ok(sessions.length > 0);
  for (const args of sessions) {
    assert.match(args, /-o ControlPath=none /);
    assert.match(args, /-o ServerAliveInterval=[1-9]\d* -o ServerAliveCountMax=[1-9]\d* /);
  }
  assert.notEqual(run('--target=w', '--', 'sh', '-c', 'exit 255').status, 75);
  const result = run('--target=w', '--', 'sh', '-c', 'touch "$HOME/lost"');
  assert.equal(result.status, 75, result.stderr);
  assert.match(result.stderr, /lost the connection to w/);
});

test('a script goes to a worker from a checkout whose runs wait for memory, and stays here with --local', { skip }, t => {
  const { run, repo, base, write } = checkout(t);
  execFileSync('git', ['config', 'happier.directTests', 'true'], { cwd: repo });
  execFileSync('git', ['config', 'happier.directTestFreeMemory', '0'], { cwd: repo });
  write('packages/tests/package.json', '{"name":"tests","scripts":{"typecheck:local":"echo checked"}}');
  const there = run('--cwd=packages/b', '--script=greet', 'x');
  assert.equal(there.stdout.trim(), 'x', there.stderr);
  assert.match(there.stderr, /running on w/);
  // People wait for the types of one package before they land.
  const types = run('--cwd=packages/b', '--script=typecheck:local');
  assert.equal(types.stdout.trim(), 'checked', types.stderr);
  assert.doesNotMatch(types.stderr, /running on/);
  assert.match(run('--cwd=packages/tests', '--script=typecheck:local').stderr, /running on w/);
  // Only the workers listed for it take part in the automatic choice.
  assert.doesNotMatch(readFileSync(join(base, 'asked'), 'utf8'), /resting/);
  const here = run('--cwd=packages/b', '--local', '--local-reason=measures this host', '--script=greet', 'x');
  assert.equal(here.stdout.trim(), 'x', here.stderr);
  assert.doesNotMatch(here.stderr, /running on/);
});

test('a lane cannot start a whole type check of the CLI, the App or the Server; checks after landing and runs by name can', { skip }, t => {
  const { run, repo, env } = checkout(t);
  mkdirSync(join(repo, 'apps/cli'), { recursive: true });
  const refused = result => result.status === 64 && /ONE-LOOP\.md/.test(result.stderr);
  for (const app of ['cli', 'ui', 'server']) assert.ok(refused(run('--worker', '--', 'pnpm', '--dir', `apps/${app}`, 'run', 'typecheck')), app);
  assert.ok(refused(run('--cwd=apps/cli', '--script=typecheck:local')));
  assert.ok(refused(run('--worker', '--', 'sh', '-c', 'cd apps/ui; pnpm run typecheck:local')));
  assert.ok(refused(run('--', 'node', 'scripts/workspaces/runTypeScriptCli.mjs', '-p', 'apps/server/tsconfig.json')));
  // One package's own types, a test file of an app, a worker chosen by name, and the check after landing (CI) still start.
  assert.ok(!refused(run('--', 'echo', 'pnpm', '--dir', 'packages/protocol', 'run', 'typecheck')));
  assert.ok(!refused(run('--', 'echo', 'apps/cli/src/a.test.ts')));
  assert.ok(!refused(run('--target=w', '--', 'echo', 'pnpm', '--dir', 'apps/cli', 'run', 'typecheck')));
  assert.ok(!refused(spawnSync(join(repo, 'apps/stack/bin/hstack-exec'), ['--env=CI=true', '--', 'echo', 'pnpm', '--dir', 'apps/ui', 'run', 'typecheck'], { cwd: repo, env, encoding: 'utf8', timeout: 120_000 })));
});

test('a run that names more than three test files goes to a worker, and stays here with --local', { skip }, t => {
  const { run, repo } = checkout(t);
  const files = ['a.test.ts', 'b.spec.tsx', 'c.test.mjs', 'd.test.ts'];
  const where = (...options) => {
    const result = run(...options);
    assert.equal(result.status, 0, result.stderr);
    return /running on w/.test(result.stderr) ? 'worker' : 'here';
  };
  assert.equal(where('--', 'echo', ...files), 'here', 'a checkout without the setting');
  execFileSync('git', ['config', 'happier.directTests', 'true'], { cwd: repo });
  execFileSync('git', ['config', 'happier.directTestFreeMemory', '0'], { cwd: repo });
  assert.equal(where('--', 'echo', ...files.slice(1), '--maxWorkers=2'), 'here');
  assert.equal(where('--', 'echo', ...files), 'worker');
  assert.equal(where('--local', '--', 'echo', ...files), 'here');
  // The quick type check reads them all in one process.
  assert.equal(where('--', 'echo', 'apps/cli/scripts/typesOfFiles.mjs', ...files), 'here');
  assert.equal(where('--worker', '--', 'echo', 'apps/cli/scripts/typesOfFiles.mjs', 'apps/cli/src/a.ts'), 'here');
  // --worker names no computer, so the same rule holds for it.
  assert.equal(where('--worker', '--', 'echo', files[0]), 'here');
  assert.equal(where('--target=w', '--', 'echo', files[0]), 'worker');
  assert.equal(where('--worker', '--', 'echo', ...files), 'worker');
  assert.equal(where('--worker', '--', 'echo', 'no-test-file'), 'worker');
  assert.equal(where('--worker', '--', 'echo', 'a.browser.test.ts'), 'worker');
  assert.equal(where('--', 'echo', 'no-test-file'), 'here');
  // On a busy host even one named test file goes to a worker.
  execFileSync('git', ['config', 'happier.directTestMaxLoad', '0'], { cwd: repo });
  assert.equal(where('--', 'echo', files[0]), 'worker');
  assert.equal(where('--worker', '--', 'echo', files[0]), 'worker');
  assert.equal(where('--', 'echo', 'no-test-file'), 'here');
  // A patch keeps such a run off this computer. It goes on as asked, and says once what the shorter way is.
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@localhost', 'commit', '-qam', 'all'], { cwd: repo });
  const hints = (...options) => {
    const result = run('--base=HEAD', ...options);
    assert.match(result.stderr, /running on w/);
    return result.stderr.match(/Without --base and --patch it runs here now/g)?.length ?? 0;
  };
  assert.equal(hints('--', 'echo', files[0]), 0, 'a busy host takes none');
  execFileSync('git', ['config', '--unset', 'happier.directTestMaxLoad'], { cwd: repo });
  assert.equal(hints('--', 'echo', ...files.slice(1)), 1);
  assert.equal(hints('--worker', '--', 'echo', 'apps/cli/scripts/typesOfFiles.mjs', ...files), 1);
  assert.equal(hints('--', 'echo', 'apps/cli/scripts/typesOfFiles.mjs', 'apps/cli/src/a.ts'), 1);
  assert.equal(hints('--', 'echo', ...files), 0);
  assert.equal(hints('--target=w', '--', 'echo', files[0]), 0);
  assert.equal(hints('--', 'echo', 'a.browser.test.ts'), 0);
  assert.equal(where('--local', '--', 'echo', files[0]), 'here');
});

test('a worker gets the files that a partial checkout leaves out, from its commit', { skip }, t => {
  const fixture = checkout(t);
  const path = lane(fixture);
  fixture.write('packages/c/src/index.js', 'module.exports = "edited in the main checkout";\n');
  const show = () => fixture.run(`--repo=${path}`, '--target=w', '--cwd=packages/b', '--', 'sh', '-c',
    'node -p "require(\'@happier-dev/a\') + require(\'plain-name\')"; cat ../../gone.txt');
  const first = show();
  assert.equal(first.stdout, 'edited in the lanelinked\nhere', first.stderr);
  writeFileSync(join(path, 'packages/a/src/index.js'), 'module.exports = "edited again";\n');
  // The main checkout uses the same copy on the worker in between.
  const main = fixture.run('--target=w', '--cwd=packages/b', '--', 'node', '-p', 'require("@happier-dev/a") + require("plain-name")');
  assert.equal(main.stdout, 'committededited in the main checkout\n', main.stderr);
  const second = show();
  assert.equal(second.stdout, 'edited againlinked\nhere', second.stderr);
});

/** A second repository, as another version of this one has it: without settings of its own. */
function otherRepository({ repo, base }) {
  const path = join(base, 'other');
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@localhost', 'commit', '-qm', 'all'], { cwd: repo });
  execFileSync('git', ['clone', '-q', repo, path]);
  return path;
}

test('a checkout installed with yarn is not sent to a worker', t => {
  const fixture = checkout(t);
  const other = otherRepository(fixture);
  rmSync(join(other, 'pnpm-lock.yaml'));
  writeFileSync(join(other, 'yarn.lock'), '');
  for (const option of ['--worker', '--target=w', '--base=HEAD']) {
    const result = fixture.run(`--repo=${other}`, option, '--', 'echo', 'started');
    assert.deepEqual([result.status, result.stdout], [64, '']);
    assert.equal(result.stderr, '[hstack-exec] 0.2 runs only on this computer, large groups on GitHub; leave out --worker, --target and --base\n');
  }
  assert.equal(existsSync(join(fixture.base, 'asked')), false, 'no worker was asked');
  assert.equal(existsSync(join(other, '.git/direct-tests')), false);
  assert.equal(fixture.run(`--repo=${other}`, '--', 'echo', 'started').stdout, 'started\n');
});

test('a run in a checkout without settings has the memory limit of the checkout its launcher is in', { skip }, t => {
  const fixture = checkout(t);
  const other = otherRepository(fixture);
  execFileSync('git', ['config', 'happier.directTests', 'true'], { cwd: fixture.repo });
  const result = fixture.run(`--repo=${other}`, '--', 'sh', '-c', 'cat "/sys/fs/cgroup$(sed -n "s/^0:://p" /proc/self/cgroup)/memory.max"');
  assert.equal(result.stdout.trim(), String(8 * 2 ** 30), result.stderr);
});

test('a command for a phone runs on the named host without a copy of the files', t => {
  const { run, worker, base, repo } = checkout(t);
  writeFileSync(join(base, 'worker-bin/adb'), '#!/bin/sh\nprintf "<%s>" "$@"; exit 4\n', { mode: 0o755 });
  writeFileSync(join(base, 'others.json'), JSON.stringify({ targets: [{ name: 'mac-host', ssh: 'mac' }] }));
  const result = run(`--workers=${join(base, 'others.json')}`, '--target=mac-host', '--', 'adb', 'shell', 'a b', '$HOME');
  assert.equal(result.stdout, '<shell><a b><$HOME>', result.stderr);
  assert.equal(result.status, 4);
  assert.equal(existsSync(join(worker, '.happier-stack')), false);
  const unknown = run('--target=elsewhere', '--', 'true');
  assert.equal(unknown.status, 1);
  assert.match(unknown.stderr, /no worker is called elsewhere/);
  execFileSync('git', ['config', 'happier.workerConfig', join(base, 'none.json')], { cwd: repo });
  writeFileSync(join(base, 'none.json'), '{"commandExecution":{"targets":[]},"targets":[]}');
  assert.equal(run('--worker', '--', 'true').status, 1);
});

test('a worker runs a patch on a commit, without the open edits of the checkout and without a checkout of its own', { skip }, t => {
  const { run, write, repo, base, env } = checkout(t);
  const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' });
  git('-c', 'user.name=t', '-c', 'user.email=t@localhost', 'commit', '-qm', 'all');
  write('packages/a/src/index.js', 'module.exports = "patched";\n');
  write('packages/a/src/new.txt', 'new');
  git('add', '-N', 'packages/a/src/new.txt');
  writeFileSync(join(base, 'try.patch'), git('diff'));
  write('packages/a/src/index.js', 'module.exports = "an open edit";\n');
  write('packages/c/src/index.js', 'module.exports = "another open edit";\n');
  rmSync(join(repo, 'packages/a/src/new.txt'));
  const before = git('status', '--short');
  const show = (...options) => run('--target=w', '--cwd=packages/b', ...options, '--', 'sh', '-c',
    'node -p "require(\'@happier-dev/a\') + require(\'plain-name\')"; ls ../a/src');
  const patched = show('--base=HEAD', `--patch=${join(base, 'try.patch')}`);
  assert.equal(patched.stdout, 'patchedlinked\nindex.js\nnew.txt\n', patched.stderr);
  assert.equal(show('--base=HEAD').stdout, 'committedlinked\nindex.js\n');
  // A whole checkout is 1.7 GB, and a run can take hours.
  mkdirSync(join(base, 'tmp'));
  env.TMPDIR = join(base, 'tmp');
  write('packages/a/src/later.txt', 'later');
  git('add', '-N', 'packages/a/src/later.txt');
  writeFileSync(join(base, 'later.patch'), git('diff', '--', 'packages/a/src/later.txt'));
  git('rm', '-q', '--cached', '-f', 'packages/a/src/later.txt');
  rmSync(join(repo, 'packages/a/src/later.txt'));
  const during = run('--target=w', '--base=HEAD', `--patch=${join(base, 'later.patch')}`, '--', 'sh', '-c',
    `cat packages/a/src/later.txt; echo; find ${env.TMPDIR} -name later.txt`);
  assert.equal(during.stdout, 'later\n', during.stderr);
  assert.equal(show().stdout, 'an open editanother open edit\nindex.js\n');
  assert.equal(git('status', '--short'), before);
  writeFileSync(join(base, 'old.patch'), readFileSync(join(base, 'try.patch'), 'utf8').replace('committed', 'something else'));
  const refused = show(`--patch=${join(base, 'old.patch')}`);
  assert.equal(refused.status, 1);
  assert.equal(refused.stdout, '');
  assert.match(refused.stderr, /old\.patch does not apply/);
});

test('a run that names its test files does not wait for a large one', { skip }, async t => {
  const { start, run, write, repo } = checkout(t);
  write('a.test.js', 'console.log(process.cwd())');
  write('apps/cli/scripts/typesOfFiles.mjs', 'console.log(process.cwd())');
  const plain = run('--target=w', '--cwd=packages/b', '--', 'node', '../../a.test.js', '--config', 'vitest.integration.config.ts');
  assert.match(plain.stdout, /\/runs\/small-1\//, plain.stderr);
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@localhost', 'commit', '-qm', 'all'], { cwd: repo });
  const types = run('--target=w', '--base=HEAD', '--', 'sh', '-c', 'pwd; : typecheck');
  assert.match(types.stdout, /\/runs\/large-1(?:\.own)?\n/, types.stderr);
  // The types of one package take 2 GB, those of an app many times that.
  for (const [folder, size] of [['packages/b', 'small'], ['apps/cli', 'large']]) {
    const own = run('--target=w', '--base=HEAD', '--', 'sh', '-c', `pwd; : --dir ${folder} typecheck`);
    assert.match(own.stdout, new RegExp(`/runs/${size}-1(?:\\.own)?\n`), own.stderr);
  }
  // The checks of the documentation take less than 3 GB; an open checkout is no reason for a large place.
  for (const command of ['pnpm --dir apps/docs run types:check', 'pnpm --dir apps/docs run check:content', 'pnpm run tsc -p packages/b/tsconfig.json --noEmit',
    'node scripts/workspaces/runTypeScriptCli.mjs --noEmit -p packages/b/tsconfig.json']) {
    const docs = run('--target=w', '--', 'sh', '-c', `pwd; : ${command}`);
    assert.match(docs.stdout, /\/runs\/small-\d(?:\.own)?\n/, docs.stderr);
  }
  const all = run('--target=w', '--', 'sh', '-c', 'pwd; : pnpm run tsc -p packages/tests/tsconfig.json');
  assert.match(all.stdout, /\/runs\/large-\d(?:\.own)?\n/, all.stderr);
  // Asked for a large one by habit, they waited behind what needs it.
  write('packages/protocol/package.json', JSON.stringify({ scripts: { build: 'pwd', 'typecheck:local': 'pwd' } }));
  for (const script of ['build', 'typecheck:local']) {
    const own = run('--target=w', '--large', '--', 'pnpm', '--dir', 'packages/protocol', 'run', script);
    assert.match(own.stdout, /\/runs\/small-1(?:\.own)?\//, own.stderr);
  }
  // Journeys run one after the other, also beside other tests in a script.
  const journeys = run('--target=w', '--base=HEAD', '--', 'sh', '-c', 'pwd; : vitest run suites/a.slow.e2e.test.ts suites/b.slow.e2e.test.ts; : src/c.test.ts');
  assert.match(journeys.stdout, /\/runs\/small-1(?:\.own)?\n/, journeys.stderr);
  const files = run('--target=w', '--large', '--', 'node', './apps/cli/scripts/typesOfFiles.mjs', 'src/a.slow.e2e.test.ts');
  assert.match(files.stdout, /\/runs\/small-1(?:\.own)?\n/, files.stderr);
  // So does a script that only sorts what this check says; one that also builds does not.
  for (const [before, size] of [['', 'small'], ['pnpm --version; ', 'large']]) {
    const sorted = run('--target=w', '--large', '--', 'bash', '-c', `${before}node ./apps/cli/scripts/typesOfFiles.mjs "$@" | tail -n 1`, 'x', 'src/a.slow.e2e.test.ts');
    assert.match(sorted.stdout, new RegExp(`/runs/${size}-1(?:\\.own)?\n`), sorted.stderr);
  }
  const marker = 300_000 + process.pid;
  const large = start('--target=w', '--', 'sh', '-c', `echo started; sleep ${marker}`);
  await new Promise(resolve => large.stdout.once('data', resolve));
  const small = run('--target=w', '--', 'node', 'a.test.js');
  assert.match(small.stdout, /\/runs\/small-1(?:\.own)?\n/, small.stderr);
  large.kill('SIGKILL');
  await gone(marker);
});

test('a run is red when a test file it names was left out, or no test has the name asked for', { skip }, t => {
  const { repo, write, run } = checkout(t);
  const main = join(dirname(launcher), '../../..');
  write('scripts/landed/namedTests.mjs', readFileSync(join(main, 'scripts/landed/namedTests.mjs'), 'utf8'));
  write('a.test.mjs', "import { test } from 'vitest'; test('works', () => {});");
  write('b.integration.test.mjs', "import { test } from 'vitest'; test('works', () => {});");
  write('package.json', JSON.stringify({ name: 'root', private: true, scripts: { 'test:integration:local': 'vitest run --config other.config.mjs' } }));
  write('vitest.config.mjs', "export default { test: { exclude: ['**/*.integration.*', '**/node_modules/**'] } };");
  symlinkSync(realpathSync(join(main, 'node_modules/vitest')), join(repo, 'node_modules/vitest'));
  write('tools/vitest', `#!/bin/sh\nexec node "${join(repo, 'node_modules/vitest/vitest.mjs')}" "$@"\n`, 0o755);
  execFileSync('git', ['config', 'happier.directTests', 'true'], { cwd: repo });
  const vitest = (...args) => run('--', 'tools/vitest', 'run', ...args);
  const shell = (...args) => run('--', 'bash', '-c', `tools/vitest run ${args.join(' ')}`);
  for (const go of [vitest, shell]) {
    const left = go('a.test.mjs', 'b.integration.test.mjs');
    assert.equal(left.status, 1, left.stderr);
    assert.match(left.stderr, /NOT RUN: b\.integration\.test\.mjs: .*--config other\.config\.mjs/u);
    const nobody = go('a.test.mjs', '-t', 'nothing-like-it');
    assert.equal(nobody.status, 1, nobody.stderr);
    assert.match(nobody.stderr, /NOT RUN: no test .*nothing-like-it/u);
    for (const args of [['a.test.mjs'], ['a.test.mjs', '-t', 'works'], []]) {
      const good = go(...args);
      assert.equal(good.status, 0, good.stderr);
      assert.match(good.stdout, /1 passed/u);
    }
  }
  write('normalize.meta.test.mjs', "import { test } from 'vitest'; test('works', () => {});");
  const other = vitest('meta.test.mjs');
  assert.equal(other.status, 1, other.stderr);
  assert.match(other.stderr, /NOT RUN: meta\.test\.mjs/u, 'a file whose name only ends the same');
});

test('a named test run of a branch with Vitest 3 still prints its results', async t => {
  const root = mkdtempSync(join(tmpdir(), 'hstack-exec-vitest-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'node_modules/vitest'), { recursive: true });
  // What Vitest 3.2.4 exports: no names in the defaults, and the reporters in an entry of their own.
  for (const [name, text] of Object.entries({
    'package.json': '{"name":"vitest","type":"module","exports":{"./config":"./config.js","./node":"./node.js","./reporters":"./reporters.js"}}',
    'config.js': 'export const configDefaults = { reporters: [] };', 'node.js': 'export const version = "3.2.4";',
    'reporters.js': 'export class DefaultReporter { onInit(vitest) { this.vitest = vitest; } } export const ReportersMap = { default: DefaultReporter };',
  })) writeFileSync(join(root, 'node_modules/vitest', name), text);
  const { default: NamedTests } = await import('../../../scripts/landed/namedTests.mjs');
  const { DefaultReporter } = await import(pathToFileURL(join(root, 'node_modules/vitest/reporters.js')).href);
  const reporter = new NamedTests();
  const vitest = { config: { root }, reporters: [reporter] };
  await reporter.onInit(vitest);
  assert.ok(vitest.reporters[1] instanceof DefaultReporter);
  assert.equal(vitest.reporters[1].vitest, vitest);
});

test('a worker job passes the landing runner OOM preference to its children', { skip }, t => {
  const { run } = checkout(t);
  const result = run('--worker', '--', 'sh', '-c', 'systemctl --user show-environment >/dev/null 2>&1 || exit 77; cat /proc/self/oom_score_adj');
  if (result.status === 77) return t.skip('no systemd user scope');
  assert.equal(result.status, 0, result.stderr);
  assert.ok(Number(result.stdout) >= 800, result.stdout);
});

test('a run that lost a process to its memory limit says so instead of failing like a test', { skip }, t => {
  const { run, repo } = checkout(t);
  execFileSync('git', ['config', 'happier.directTests', 'true'], { cwd: repo });
  execFileSync('git', ['config', 'happier.directTestFreeMemory', '0'], { cwd: repo });
  execFileSync('git', ['config', 'happier.directTestMemory', '200M'], { cwd: repo });
  const result = run('--', 'sh', '-c', 'node -e "Buffer.alloc(6e8, 1)"; echo "1 failed"; exit 1');
  assert.equal(result.status, 137, result.stderr);
  assert.match(result.stderr, /OUT OF MEMORY: this run may use 200M .* not a test result\. With --large it may use more\.\n/);
  assert.doesNotMatch(run('--', 'sh', '-c', 'exit 1').stderr, /OUT OF MEMORY/);
  assert.equal(run('--large', '--', 'node', '-e', 'Buffer.alloc(6e8, 1)').status, 0, 'a large run may use more');
});

test('a local run waits at the worker load limit and resumes above one task per core', { skip, timeout: 30_000 }, async t => {
  const { base, repo, env, launcher } = checkout(t);
  execFileSync('git', ['config', 'happier.directTests', 'true'], { cwd: repo });
  writeFileSync(join(base, 'bin/nproc'), '#!/bin/sh\necho 4\n', { mode: 0o755 });
  writeFileSync(join(base, 'bin/cut'), `#!/bin/sh
case "$*" in *loadavg*) cat ${base}/load ;; *) PATH="\${PATH#*:}"; exec cut "$@" ;; esac
`, { mode: 0o755 });
  writeFileSync(join(base, 'load'), '10');
  const child = spawn(launcher, ['--local', '--', 'echo', 'a.test.ts'], { cwd: repo, env });
  t.after(() => child.kill());
  const ended = once(child, 'close');
  let out = '', err = '';
  child.stdout.on('data', data => { out += data; });
  child.stderr.on('data', data => {
    err += data;
    if (err.includes('load 10')) writeFileSync(join(base, 'load'), '6');
  });
  assert.deepEqual(await ended, [0, null], err);
  assert.match(err, /load 10/);
  assert.equal(out, 'a.test.ts\n');
});

test('local runs with room start at once, and those that waited one after another', { skip, timeout: 60_000 }, async t => {
  const { base, repo, env, launcher } = checkout(t);
  execFileSync('git', ['config', 'happier.directTests', 'true'], { cwd: repo });
  writeFileSync(join(base, 'bin/nproc'), '#!/bin/sh\necho 4\n', { mode: 0o755 });
  writeFileSync(join(base, 'bin/cut'), `#!/bin/sh
case "$*" in '-d. '*loadavg) cut -d/ -f1 ${base}/now ;; *loadavg) cat ${base}/now ;; *) PATH="\${PATH#*:}"; exec cut "$@" ;; esac
`, { mode: 0o755 });
  const three = () => [1, 2, 3].map(() => {
    const child = spawn(launcher, ['--local', '--', 'sh', '-c', 'date +%s%N', 'a.test.ts'], { cwd: repo, env });
    t.after(() => child.kill());
    const run = { ended: once(child, 'close'), printed: '' };
    child.stdout.on('data', data => { run.printed += data; });
    run.waits = new Promise(resolve => child.stderr.on('data', data => { if (/load 12\b/.test(data)) resolve(); }));
    return run;
  });
  const startsOf = async runs => {
    for (const run of runs) assert.deepEqual(await run.ended, [0, null]);
    return runs.map(run => Number(run.printed) / 1e9).sort((a, b) => a - b);
  };
  writeFileSync(join(base, 'now'), '9/900');
  const free = await startsOf(three());
  assert.ok(free[2] - free[0] < 2, free.join(' '));
  writeFileSync(join(base, 'now'), '12/900');
  const runs = three();
  for (const run of runs) await run.waits;
  // A command that tests and builds nothing waits for nobody.
  assert.equal(execFileSync(launcher, ['--local', '--', 'echo', 'ran'], { cwd: repo, env, encoding: 'utf8' }), 'ran\n');
  assert.deepEqual(runs.map(run => run.printed), ['', '', '']);
  writeFileSync(join(base, 'now'), '9/900');
  const starts = await startsOf(runs);
  assert.ok(starts[1] - starts[0] > 0.8 && starts[2] - starts[1] > 0.8, starts.join(' '));
});

test('local runs of both sizes start as soon as memory is free beyond the reserve', { skip, timeout: 60_000 }, async t => {
  const { repo, base, env, launcher: command } = checkout(t);
  for (const [name, value] of [['directTests', 'true'], ['directTestFreeMemory', '10']]) {
    execFileSync('git', ['config', `happier.${name}`, value], { cwd: repo });
  }
  writeFileSync(join(base, 'free'), '10');
  writeFileSync(join(base, 'bin/awk'), `#!/bin/bash
case "$*" in *MemAvailable*/proc/meminfo) cat ${join(base, 'free')} ;; *) PATH="\${PATH#*:}" exec awk "$@" ;; esac
`, { mode: 0o755 });
  const runs = [['--large'], ['--local']].map(size => {
    const child = spawn(command, [...size, '--', 'echo', 'a.test.ts'], { cwd: repo, env });
    t.after(() => child.kill());
    const run = { ended: once(child, 'close'), printed: '', said: '' };
    child.stdout.on('data', data => { run.printed += data; });
    run.waits = new Promise(resolve => child.stderr.on('data', data => { run.said += data; if (run.said.includes('waiting for memory')) resolve(); }));
    return run;
  });
  for (const run of runs) await run.waits;
  assert.deepEqual(runs.map(run => run.printed), ['', '']);
  writeFileSync(join(base, 'free'), '11');
  for (const run of runs) {
    assert.deepEqual(await run.ended, [0, null], run.said);
    assert.equal(run.printed, 'a.test.ts\n');
  }
});

test('a worker uses the pnpm set up for it, and one without pnpm says so before anything is copied', {
  skip: skip || (existsSync('/usr/bin/pnpm') && 'this host has a system pnpm'),
}, t => {
  const { base, worker, run } = checkout(t);
  const pnpm = execFileSync('sh', ['-c', 'command -v pnpm'], { encoding: 'utf8' }).trim();
  symlinkSync(process.execPath, join(base, 'worker-bin/node'));
  symlinkSync('../nowhere/pnpm.js', join(base, 'worker-bin/pnpm'));
  writeFileSync(join(base, 'workers.json'), JSON.stringify({ commandExecution: { targets: ['w'] },
    targets: [{ name: 'w', ssh: 'w', places: 1, remotePath: [join(base, 'worker-bin')] }] }));
  const missing = run('--target=w', '--', 'node', '-p', '"ran"');
  assert.notEqual(missing.status, 0);
  assert.match(missing.stderr, /worker has no pnpm/);
  assert.doesNotMatch(missing.stderr, /no connection|running on/);
  assert.ok(!existsSync(join(worker, '.happier-stack/run/mirrors')));
  // The folder is one level deeper on some workers.
  for (const [folder, choice] of [['w', '--target=w'], ['w/0.3', '--worker']]) {
    const bin = join(worker, '.happier/dev-targets', folder, 'cache/pnpm-toolchain/bin');
    mkdirSync(bin, { recursive: true });
    writeFileSync(join(bin, 'pnpm'), `#!/bin/sh\nexec '${pnpm}' "$@"\n`, { mode: 0o755 });
    const result = run(choice, '--', 'sh', '-c', 'command -v pnpm');
    assert.equal(result.stdout, `${join(bin, 'pnpm')}\n`, result.stderr);
    rmSync(join(worker, '.happier/dev-targets'), { recursive: true });
  }
});

test('only focused isolated tests can use the controller as an automatic worker', { skip }, t => {
  const { base, repo, run, worker } = checkout(t, { separateWorkerHomes: true });
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@localhost', 'commit', '-qm', 'base'], { cwd: repo });
  const host = execFileSync('hostname', { encoding: 'utf8' }).trim();
  const pnpm = dirname(execFileSync('sh', ['-c', 'command -v pnpm'], { encoding: 'utf8' }).trim());
  const targets = ['controller', 'remote'].map((name, i) => {
    const bin = join(base, name);
    mkdirSync(bin);
    mkdirSync(join(worker, name));
    writeFileSync(join(bin, 'hostname'), `#!/bin/sh\necho ${i ? 'worker' : host}\n`, { mode: 0o755 });
    writeFileSync(join(bin, 'awk'), `#!/bin/sh\ncase "$*" in *MemAvailable*|*memory.max*) echo ${i ? 30 : 64} ;; *) exec ${awk} "$@" ;; esac\n`, { mode: 0o755 });
    writeFileSync(join(bin, 'vitest'), `#!/bin/sh\necho ${name}\n`, { mode: 0o755 });
    return { name, ssh: name, smallPlaces: 4, remotePath: [bin, join(base, 'worker-bin'), join(base, 'bin'), pnpm, dirname(process.execPath)] };
  });
  writeFileSync(join(base, 'workers.json'), JSON.stringify({ targets }));
  const where = (...args) => {
    const result = run('--worker', ...args);
    assert.equal(result.status, 0, result.stderr);
    return result.stderr.match(/running on (\w+)/)?.[1];
  };
  const one = ['--', 'vitest', 'run', 'one.test.ts'];
  assert.equal(where('--base=HEAD', ...one), 'controller');
  assert.equal(where(...one), 'remote');
  assert.equal(where('--base=HEAD', ...one, 'b.test.ts', 'c.test.ts', 'd.test.ts'), 'remote');
  assert.equal(where('--base=HEAD', '--', 'vitest', 'run', 'a.browser.test.ts'), 'remote');
  // Nearly all tests fit a small place. A script that may build keeps the large one it asks for.
  assert.equal(where('--base=HEAD', '--large', ...one), 'controller');
  assert.equal(where('--base=HEAD', '--large', '--', 'pnpm', 'exec', 'vitest', 'run', 'one.test.ts'), 'controller');
  assert.equal(where('--base=HEAD', '--large', ...one, 'b.test.ts', 'c.test.ts', 'd.test.ts'), 'remote');
  assert.equal(where('--base=HEAD', '--large', '--', 'sh', '-c', 'echo vitest run one.test.ts'), 'remote');
  assert.equal(where('--base=HEAD', '--', 'echo', 'build', 'one.test.ts'), 'remote');
  targets[0].smallPlaces = 0;
  writeFileSync(join(base, 'workers.json'), JSON.stringify({ targets }));
  assert.equal(where('--base=HEAD', ...one), 'remote');
  // With large places it also takes type checks, but no browser, container or package build.
  targets[0].places = 1;
  writeFileSync(join(base, 'workers.json'), JSON.stringify({ targets }));
  assert.equal(where('--base=HEAD', '--', 'sh', '-c', 'echo packages/tests typecheck'), 'controller');
  assert.equal(where('--base=HEAD', '--', 'vitest', 'run', 'suites/a.slow.e2e.test.ts'), 'remote');
  assert.equal(where('--base=HEAD', '--large', '--', 'vitest', 'run', 'suites/a.browser.slow.e2e.test.ts'), 'remote');
  assert.equal(where('--base=HEAD', '--large', '--', 'sh', '-c', 'echo run build vitest'), 'remote');
});

test('runs on a worker share the empty databases they make, for a day', { skip }, t => {
  const { run } = checkout(t);
  const command = ['sh', '-c', 'cd "$HAPPIER_E2E_SERVER_LIGHT_TEMPLATE_CACHE_DIR" 2>/dev/null || { mkdir -p "$HAPPIER_E2E_SERVER_LIGHT_TEMPLATE_CACHE_DIR/new" "$HAPPIER_E2E_SERVER_LIGHT_TEMPLATE_CACHE_DIR/old"; touch -d "25 hours ago" "$HAPPIER_E2E_SERVER_LIGHT_TEMPLATE_CACHE_DIR/old"; exit; }; ls'];
  assert.equal(run('--worker', '--', ...command).status, 0);
  assert.equal(run('--worker', '--', ...command).stdout, 'new\n');
});

test('of several workers that fit, the one with the most free memory is taken', { skip }, t => {
  const { base, run, worker } = checkout(t, { separateWorkerHomes: true });
  const pnpm = execFileSync('sh', ['-c', 'command -v pnpm'], { encoding: 'utf8' }).trim();
  const fake = (name, freeGb, dockerStatus, type) => {
    const bin = join(base, name);
    mkdirSync(bin);
    mkdirSync(join(worker, name));
    symlinkSync(pnpm, join(bin, 'pnpm'));
    writeFileSync(join(bin, 'awk'), `#!/bin/sh\ncase "$*" in *MemAvailable*|*memory.max*) echo ${freeGb} ;; *) exec ${awk} "$@" ;; esac\n`, { mode: 0o755 });
    writeFileSync(join(bin, 'docker'), `#!/bin/sh\nexit ${dockerStatus}\n`, { mode: 0o755 });
    writeFileSync(join(bin, 'sysctl'), `#!/bin/sh\necho ${dockerStatus}\n`, { mode: 0o755 });
    writeFileSync(join(bin, 'uname'), `#!/bin/sh\n[ "$1" != -m ] || { echo ${type}; exit; }\nexec /usr/bin/uname "$@"\n`, { mode: 0o755 });
    return { name, ssh: name, places: 1, remotePath: [bin, join(base, 'worker-bin'), join(base, 'bin'), dirname(process.execPath)] };
  };
  const launch = (names, command = [], options = []) => {
    writeFileSync(join(base, 'workers.json'), JSON.stringify({ commandExecution: { targets: names },
      targets: [fake(names[0], 64, 1, 'aarch64'), fake(names[1], 30, 0, 'x86_64')] }));
    return run('--worker', ...options, '--', 'true', ...command);
  };
  const order = (...args) => launch(...args).stderr.match(/running on (\w+)/)?.[1];
  // The names must not decide.
  assert.equal(order(['a', 'b']), 'a');
  assert.equal(order(['d', 'c']), 'd');
  // A journey waits in the same line as any other run. The few that need Docker say so, as below.
  assert.equal(order(['e', 'f'], ['suites/a.slow.e2e.test.ts']), 'e');
  // What is compiled for one type of computer is no use when the other type made it.
  assert.equal(order(['g', 'h'], [], ['--arch=x64']), 'h');
  assert.equal(order(['i', 'j'], [], ['--arch=arm64']), 'i');
  // The first of the two does not let browsers start with their sandbox. On 31 December 2026 a run was lost there after 50 minutes.
  assert.equal(order(['w', 'x'], ['--config', 'playwright.ui.config.mjs']), 'x');
  assert.equal(order(['ba', 'bb'], ['suites/core-e2e/reviewTryItLedger.slow.e2e.test.ts']), 'bb');
  assert.equal(order(['bc', 'bd'], ['src/daemon/browser/sidecar/productSource.slow.test.ts']), 'bd');
  assert.match(launch(['y', 'z'], ['suites/ui-e2e/a.spec.ts'], ['--target=y']).stderr, /cannot start with their sandbox/);
  // A run can say itself that it needs Docker. A worker chosen by name refuses what it cannot do.
  assert.equal(order(['k', 'l'], [], ['--required-tools=docker']), 'l');
  assert.equal(order(['m', 'n'], [], ['--required-tools=docker', '--arch=x64']), 'n');
  for (const [names, options, why] of [
    [['o', 'p'], ['--target=o'], /Docker does not answer/],
    [['q', 'r'], ['--target=r', '--arch=arm64'], /its type is x86_64, needs aarch64/],
    [['s', 't'], ['--required-tools=docker,go'], /only docker/],
  ]) {
    const { status, stderr } = launch(names, [], ['--required-tools=docker', ...options]);
    assert.ok(status > 0, stderr);
    assert.match(stderr, why);
    assert.doesNotMatch(stderr, /running on/);
  }
  assert.equal(order(['u', 'v'], [], ['--required-tools=docker', '--target=v']), 'v');
});

test('a large run starts on a worker with as little free memory as a small one needs', { skip }, t => {
  const { base, run } = checkout(t);
  writeFileSync(join(base, 'worker-bin/awk'), `#!/bin/sh
case "$*" in *MemAvailable*/proc/meminfo) echo >>${base}/reads; [ "$(wc -l <${base}/reads)" -gt 1 ] && echo 64 || echo 12 ;; *MemTotal*/proc/meminfo) echo 64 ;; *memory.max*) ;; *) exec ${awk} "$@" ;; esac
`, { mode: 0o755 });
  const { stdout, stderr } = run('--worker', '--', 'echo', 'ran');
  assert.equal(stdout, 'ran\n', stderr);
  assert.doesNotMatch(stderr, /waiting/);
});

test('a worker resumes just above the emergency floor unless its CPU is overloaded', { skip, timeout: 60_000 }, async t => {
  const { base, repo, env, launcher } = checkout(t);
  const has = (free, cores) => {
    writeFileSync(join(base, 'worker-bin/awk'), `#!/bin/sh
case "$*" in *MemAvailable*/proc/meminfo) echo ${free} ;; *MemTotal*/proc/meminfo) echo 250 ;; *memory.max*) ;; *) exec ${awk} "$@" ;; esac
`, { mode: 0o755 });
    writeFileSync(join(base, 'worker-bin/nproc'), `#!/bin/sh\necho ${cores}\n`, { mode: 0o755 });
  };
  has(10, 1000);
  const child = spawn(launcher, ['--worker', '--', 'echo', 'ran', 'a.test.mjs'], { cwd: repo, env });
  t.after(() => child.kill());
  let said = '';
  for (const stream of [child.stdout, child.stderr]) stream.on('data', data => { said += data; });
  const says = async text => { while (!said.includes(text)) { assert.doesNotMatch(said, /^ran/mu); await sleep(50, null, { signal: t.signal }); } };
  await says('w: 0 GB of memory free beyond the 10 that stay free');
  assert.doesNotMatch(said, /needs 8/);
  has(11, 0);
  await says('takes runs below 0');
  has(11, 1000);
  assert.deepEqual(await once(child, 'close'), [0, null], said);
});

for (const size of ['small', 'large']) test(`a ${size} run waits if actual free memory falls during dispatch`, { skip, timeout: 60_000 }, async t => {
  const { base, repo, env, launcher } = checkout(t);
  writeFileSync(join(base, 'workers.json'), JSON.stringify({ targets: [{ name: 'w', ssh: 'w', places: 3, smallPlaces: 3 }] }));
  // Between the first reading and admission the host runs out of available memory.
  const df = execFileSync('sh', ['-c', 'command -v df'], { encoding: 'utf8' }).trim();
  writeFileSync(join(base, 'worker-bin/df'), `#!/bin/sh
[ ! -e ${base}/read ] || touch ${base}/other
exec ${df} "$@"
`, { mode: 0o755 });
  const free = gb => writeFileSync(join(base, 'worker-bin/awk'), `#!/bin/sh
case "$*" in *MemAvailable*/proc/meminfo) if [ -e ${base}/other ]; then echo ${gb}; else echo 9; fi; touch ${base}/read ;; *MemTotal*/proc/meminfo) echo 64 ;; *memory.max*) ;; *) exec ${awk} "$@" ;; esac
`, { mode: 0o755 });
  free(0);
  const child = spawn(launcher, ['--target=w', ...(size === 'large' ? ['--large'] : []), '--', 'echo', 'ran', 'a.test.mjs'], { cwd: repo, env });
  t.after(() => child.kill());
  let said = '';
  for (const stream of [child.stdout, child.stderr]) stream.on('data', data => { said += data; });
  while (!said.includes('too little memory')) { assert.doesNotMatch(said, /^ran/mu); await sleep(50, null, { signal: t.signal }); }
  free(12);
  assert.deepEqual(await once(child, 'close'), [0, null], said);
});

test('a run that waits keeps no copy of the list of all files', { skip, timeout: 60_000 }, async t => {
  const { base, repo, env, start } = checkout(t);
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@localhost', 'commit', '-qm', 'all'], { cwd: repo });
  writeFileSync(join(base, 'workers.json'), JSON.stringify({ targets: [{ name: 'w', ssh: 'w', places: 1, smallPlaces: 1 }] }));
  const marker = 700_000 + process.pid;
  const first = start('--target=w', '--large', '--', 'sh', '-c', `echo started; sleep ${marker}`);
  t.after(() => first.kill('SIGKILL'));
  await once(first.stdout, 'data');
  mkdirSync(join(base, 'tmp'));
  const second = spawn(join(repo, 'apps/stack/bin/hstack-exec'), ['--target=w', '--large', '--base=HEAD', '--', 'node', '-p', "require('./packages/a')"],
    { cwd: repo, env: { ...env, TMPDIR: join(base, 'tmp') } });
  t.after(() => second.kill('SIGKILL'));
  let stderr = '', stdout = '';
  second.stdout.on('data', data => { stdout += data; });
  second.stderr.on('data', data => { stderr += data; });
  const ended = once(second, 'close');
  while (!stderr.includes('are taken')) await sleep(50, null, { signal: t.signal });
  const [folder] = readdirSync(join(base, 'tmp'));
  assert.equal(existsSync(join(base, 'tmp', folder, 'git-index')), false);
  first.kill('SIGKILL');
  await gone(marker);
  assert.deepEqual(await ended, [0, null], stderr);
  assert.equal(stdout, 'committed\n');
});

test('a run waits while the slice of all runs is full, also when the host has memory left', { skip, timeout: 60_000 }, async t => {
  const { base, repo, env, launcher: command } = checkout(t);
  mkdirSync(join(base, 'slice'));
  const slice = (limit, used) => {
    for (const [name, text] of [['max', limit], ['current', used * 2 ** 30],
      ['stat', `active_file ${9 * 2 ** 30}\ninactive_file ${2 ** 31}\nslab_reclaimable ${2 ** 30}`]]) {
      writeFileSync(join(base, 'slice/memory.' + name), `${text}\n`);
    }
  };
  // The host has 64 GB of free memory.
  for (const bin of ['bin', 'worker-bin']) writeFileSync(join(base, bin, 'awk'), `#!/bin/bash
case "$*" in *MemAvailable*/proc/meminfo|*MemTotal*/proc/meminfo) echo 64 ;; *) exec ${awk} "\${@/#*happier-jobs.slice/${base}/slice}" ;; esac
`, { mode: 0o755 });
  for (const [name, value] of [['directTests', 'true'], ['directTestFreeMemory', '0']]) {
    execFileSync('git', ['config', `happier.${name}`, value], { cwd: repo });
  }
  for (const [where, ...said] of [['--worker', 'no worker has room for this run now', 'w: 0 GB left for jobs'], ['--local', 'waiting for memory', '(0 GB left for jobs']]) {
    slice(48 * 2 ** 30, 51);
    const waiting = spawn(command, [where, '--large', '--', 'echo', 'ran'], { cwd: repo, env });
    t.after(() => waiting.kill());
    let stderr = '', stdout = '';
    waiting.stdout.on('data', data => { stdout += data; });
    waiting.stderr.on('data', data => { stderr += data; });
    const ended = once(waiting, 'close');
    while (!said.every(text => stderr.includes(text))) {
      assert.equal(stdout, '', `${where} started: ${stderr}`);
      await sleep(50, null, { signal: t.signal });
    }
    slice(...(where === '--worker' ? [48 * 2 ** 30, 20] : ['max', 47]));
    assert.deepEqual(await ended, [0, null], stderr);
    assert.equal(stdout, 'ran\n');
  }
});

test('a worker takes as many small runs at once as its list entry says', { skip }, async t => {
  const { base, start, run } = checkout(t);
  writeFileSync(join(base, 'workers.json'), JSON.stringify({ targets: [{ name: 'w', ssh: 'w', places: 1, smallPlaces: 1 }] }));
  const marker = 400_000 + process.pid;
  const first = start('--target=w', '--', 'sh', '-c', `echo started; sleep ${marker}`, 'a.test.js');
  await new Promise(resolve => first.stdout.once('data', resolve));
  const second = start('--target=w', '--', 'sh', '-c', 'pwd', 'a.test.js');
  const output = new Promise(resolve => { let text = ''; second.stdout.on('data', chunk => { text += chunk; }); second.once('close', () => resolve(text)); });
  // A large run has a place of its own. It takes longer than the second one needs to find a free place.
  assert.match(run('--target=w', '--', 'pwd').stdout, /\/runs\/large-1\.own\n/);
  first.kill('SIGKILL');
  assert.match(await output, /\/runs\/small-1\n/);
  await gone(marker);
});

test('a run that waits for a worker by name takes a place added meanwhile, and stays when all are taken away for a moment', { skip, timeout: 60_000 }, async t => {
  const { base, repo, env, launcher, start } = checkout(t);
  const places = smallPlaces => writeFileSync(join(base, 'workers.json'), JSON.stringify({ targets: [{ name: 'w', ssh: 'w', places: 1, smallPlaces }] }));
  places(1);
  const first = start('--target=w', '--', 'sh', '-c', `echo started; sleep ${800_000 + process.pid}`, 'a.test.js');
  t.after(() => first.kill('SIGKILL'));
  await once(first.stdout, 'data');
  const second = spawn(launcher, ['--target=w', '--', 'sh', '-c', 'pwd', 'a.test.js'], { cwd: repo, env });
  t.after(() => second.kill());
  let said = '';
  for (const stream of [second.stdout, second.stderr]) stream.on('data', data => { said += data; });
  const ended = once(second, 'close');
  while (!said.includes('are taken')) await sleep(50, null, { signal: t.signal });
  places(0);
  await sleep(6000);
  assert.equal(second.exitCode, null, said);
  places(2);
  assert.deepEqual(await Promise.race([ended, sleep(20_000, 'still waiting')]), [0, null], said);
  assert.match(said, /\/runs\/small-2\n/);
});

test('a large run is refused at once by a worker without a place for one, also by name', { skip }, t => {
  const { base, run } = checkout(t);
  writeFileSync(join(base, 'workers.json'), JSON.stringify({ commandExecution: { targets: ['x', 'y'] },
    targets: [{ name: 'w', ssh: 'w', places: 0, smallPlaces: 1 }, { name: 'x', ssh: 'x' }, { name: 'y', ssh: 'y' }] }));
  const refused = run('--target=w', '--', 'pwd');
  assert.equal(refused.status, 64);
  assert.match(refused.stderr, /w takes no large runs.*--worker.*x, y/);
  assert.match(run('--target=w', '--', 'sh', '-c', 'pwd', 'a.test.js').stdout, /\/runs\/small-1\n/);
});

test('a named test that needs more memory than a small run gets a large place with --large', { skip }, t => {
  const { run } = checkout(t);
  const place = (...options) => run('--worker', ...options, '--', 'sh', '-c', 'pwd', 'a.test.mjs').stdout.match(/runs\/(\w+)-/)?.[1];
  assert.equal(place(), 'small');
  assert.equal(place('--large'), 'large');
  // The compiler leaves the programs beside it their share of the run's memory.
  const compiler = (...options) => run('--worker', ...options, '--', 'sh', '-c', 'echo "$GOMEMLIMIT"', 'a.test.mjs').stdout.trim();
  assert.deepEqual([compiler(), compiler('--large')], ['5GiB', '7GiB']);
  // What runs without systemd has no limit.
  const limit = (...options) => run('--worker', ...options, '--', 'sh', '-c',
    'systemctl --user show-environment >/dev/null 2>&1 || { echo none; exit; }; cat "/sys/fs/cgroup$(sed -n s/^0:://p /proc/self/cgroup)/memory.max"').stdout.trim();
  for (const options of [[], ['--large']]) assert.match(limit(...options), new RegExp(`^(${20 * 2 ** 30}|none)$`));
});

test('a test file gets a large place once a small run of it was stopped for memory', { skip }, t => {
  const { base, run, write, repo } = checkout(t);
  writeFileSync(join(base, 'workers.json'), JSON.stringify({ targets: ['w', 'v'].map(name => ({ name, ssh: name, places: 1, smallPlaces: 1 })) }));
  write('run-vitest-with-heartbeat.mjs', 'console.log(process.cwd()); process.exit(process.argv.includes("full") ? 137 : 1);');
  const place = (files, ...more) => run('--worker', '--large', '--', 'env', 'HAPPIER_E2E_A=1', 'node', 'run-vitest-with-heartbeat.mjs', ...files, ...more).stdout.match(/runs\/(\w+)-/)?.[1];
  const journey = ['suites/a.slow.e2e.test.ts'], other = ['suites/b.slow.e2e.test.ts'];
  assert.equal(place(journey), 'small');
  assert.equal(place(journey), 'small', 'a red test is no reason');
  assert.equal(place([...journey, ...other]), 'small', 'one after the other');
  // Once: a second time there is no larger place.
  write('suites/e.slow.e2e.test.ts', '');
  const full = run('--worker', '--large', '--env=HAPPIER_E2E_A=b c', '--cwd=suites', '--', 'sh', '-c', `[ "$HAPPIER_E2E_A" = "b c" ] && pwd; exit $(pwd | grep -q small && echo 137)`, '../run-vitest-with-heartbeat.mjs', 'e.slow.e2e.test.ts');
  assert.deepEqual([full.status, full.stdout.match(/runs\/\w+(?=-\d+\/suites\n)/g)], [0, ['runs/small', 'runs/large']], full.stderr);
  assert.equal(full.stderr.match(/8 GB/g).length, 1, full.stderr);
  assert.doesNotMatch(full.stderr, /killed|OUT OF MEMORY/);
  assert.equal(run('--worker', '--', 'node', 'run-vitest-with-heartbeat.mjs', ...journey, 'full').status, 137);
  assert.equal(place(journey), 'large');
  assert.equal(place([...other, ...journey]), 'large');
  const script = file => run('--worker', '--', 'sh', '-c', `pwd; cd suites 2>/dev/null; : vitest run "${file}"`).stdout.match(/runs\/(\w+)-/)?.[1];
  assert.deepEqual([script('a.slow.e2e.test.ts'), script('b.slow.e2e.test.ts')], ['large', 'small'], 'inside a script');
  assert.equal(place(other), 'small');
  assert.equal(place(['tools/a.slow.e2e.test.ts']), 'small', 'another file of that name');
  // Which one of several files needed the memory is not known.
  assert.equal(place(['suites/c.test.ts', 'suites/d.test.ts'], 'full'), 'small');
  assert.equal(place(['suites/c.test.ts', 'tools/c.test.ts'], 'full'), 'small');
  assert.equal(place(['suites/c.test.ts']), 'small');
  assert.deepEqual(readdirSync(join(repo, '.git/direct-tests/stopped-at-8GB'), { recursive: true }), ['suites', 'suites/a.slow.e2e.test.ts']);
  // A few of its cases often need less than the whole file, until they don't either.
  assert.equal(place(journey, '-t', 'one case'), 'small');
  assert.equal(place(journey, '-t', 'one case', 'full'), 'small');
  assert.equal(place(journey, '-t', 'one case'), 'large');
  // The same file, named from a folder.
  write('suites/a.slow.e2e.test.ts', '');
  const from = run('--worker', '--cwd=suites', '--', 'node', '../run-vitest-with-heartbeat.mjs', './a.slow.e2e.test.ts');
  assert.match(from.stdout, /runs\/large-/u);
  // On a database in a container a journey starts from source like the others.
  write('run-extended-db-docker.mjs', 'console.log(process.cwd());');
  const database = (mode, file) => run('--worker', '--large', '--', 'node', 'run-extended-db-docker.mjs', '--db', 'postgres', '--mode', mode, `--${mode}-file`, file).stdout;
  assert.match(database('e2e', 'suites/b.slow.e2e.test.ts'), /runs\/small-/u);
  assert.match(database('ui', 'suites/b.spec.ts'), /runs\/large-/u);
});

test('package builds of a run know whether it only executes tests', { skip }, t => {
  const { run } = checkout(t);
  const told = command => run('--worker', '--', 'sh', '-c', `echo "for tests: $HAPPIER_WORKSPACE_BUILD_FOR_TESTS."; : ${command}`).stdout.match(/for tests: (\d*)\./)?.[1];
  assert.equal(told('pnpm --dir apps/cli build:shared; pnpm exec vitest run src/a.test.ts'), '1');
  // The types of a package, a package build of its own and the tests of the build scripts read the declarations too.
  for (const command of ['pnpm --dir packages/b typecheck; vitest run a.test.ts', 'pnpm --dir packages/b build', 'node --test scripts/a.test.mjs']) assert.equal(told(command), '', command);
  // Only the published command line needs its declarations. A caller that asks for them gets them.
  const mode = (command, ...options) => run('--worker', ...options, '--', 'sh', '-c', `echo "mode: $HAPPIER_WORKSPACE_BUILD_MODE."; : ${command}`).stdout.match(/mode: ([\w-]*)\./)?.[1];
  assert.deepEqual([mode('pnpm --dir apps/cli run build; echo'), mode('vitest run a.test.ts'), mode('pnpm --dir packages/b build')], ['source-dev', 'source-dev', '']);
  assert.equal(mode('pnpm --dir apps/cli run build', '--env=HAPPIER_WORKSPACE_BUILD_MODE=strict'), 'strict');
});

test('a worker with memory for it takes one more large run, however many it has', { skip, timeout: 60_000 }, async t => {
  const { base, start, worker } = checkout(t);
  writeFileSync(join(base, 'workers.json'), JSON.stringify({ targets: [{ name: 'w', ssh: 'w' }] }));
  writeFileSync(join(base, 'worker-bin/awk'), `#!/bin/sh
case "$*" in *MemAvailable*/proc/meminfo) echo 60 ;; *MemTotal*/proc/meminfo) echo 250 ;; *memory.max*) ;; *) exec ${awk} "$@" ;; esac
`, { mode: 0o755 });
  mkdirSync(join(worker, '.happier-stack/run/places'), { recursive: true });
  for (let place = 1; place <= 8; place += 1) {
    const holder = spawn('flock', ['-F', join(worker, `.happier-stack/run/places/large-${place}`), 'sleep', '50'], { stdio: 'ignore' });
    t.after(() => holder.kill());
  }
  await sleep(1000);
  const child = start('--target=w', '--large', '--', 'echo', 'started');
  t.after(() => child.kill());
  assert.equal(await Promise.race([new Promise(resolve => child.once('close', resolve)), sleep(20_000, 'still waiting')]), 0);
});

test('a test in a small place may fill as much memory of its own as on GitHub', { skip, timeout: 60_000 }, t => {
  const { run } = checkout(t);
  const shown = run('--target=w', '--', 'node', '-p', 'Math.round(require("v8").getHeapStatistics().heap_size_limit / 2 ** 30)', 'a.test.js');
  assert.equal(shown.stdout, '4\n', shown.stderr);
});

test('a large run leaves the memory of Node to the command, which may set more only where nothing is set', { skip, timeout: 60_000 }, t => {
  const { run } = checkout(t);
  const shown = run('--target=w', '--large', '--', 'node', '-p', 'process.env.NODE_OPTIONS || "not set"');
  assert.equal(shown.stdout, 'not set\n', shown.stderr);
});

for (const [size, usual, options, file] of [['small', 3, [], 'a.test.js'], ['large', 7, ['--large'], 'b']]) test(`${size} runs that just started count with the memory they have not taken yet`, { skip, timeout: 90_000 }, async t => {
  const { base, start } = checkout(t);
  writeFileSync(join(base, 'workers.json'), JSON.stringify({ targets: [{ name: 'w', ssh: 'w' }] }));
  writeFileSync(join(base, 'worker-bin/df'), '#!/bin/sh\necho head; echo disk 0 0 500000000 0% /\n', { mode: 0o755 });
  // On a busy worker runs that come together see each other for longer. They must not step back together for ever.
  writeFileSync(join(base, 'worker-bin/find'), '#!/bin/sh\nsleep 0.25\nexec /usr/bin/find "$@"\n', { mode: 0o755 });
  // Beyond the 10 GB that stay free: enough for two with what one usually takes.
  const taken = gb => writeFileSync(join(base, 'worker-bin/awk'), `#!/bin/sh
case "$*" in *MemAvailable*/proc/meminfo) echo ${10 + 2 * usual} ;; *MemTotal*/proc/meminfo) echo 250 ;; *size=${size}*) echo ${gb} ;; *size=*) echo 0 ;; *memory.max*) ;; *) exec ${awk} "$@" ;; esac
`, { mode: 0o755 });
  taken(0);
  const started = new Set();
  for (const name of ['a', 'b', 'c']) {
    const child = start('--target=w', ...options, '--', 'sh', '-c', `echo ${name}; sleep 60`, file);
    child.stdout.on('data', () => started.add(name));
    t.after(() => child.kill());
  }
  for (let i = 0; i < 450 && started.size < 2; i++) await sleep(100);
  await sleep(6000);
  assert.equal(started.size, 2);
  // What they take now is in the free memory already.
  taken(2 * usual);
  for (let i = 0; i < 200 && started.size < 3; i++) await sleep(100);
  assert.equal(started.size, 3);
});

test('runs go in the order they came; a single test file counts as ten minutes earlier, --queue-first as an hour, --queue-last as an hour later, and always goes before all', { skip, timeout: 120_000 }, async t => {
  const { base, start, worker } = checkout(t);
  writeFileSync(join(base, 'workers.json'), JSON.stringify({ targets: [{ name: 'w', ssh: 'w', places: 1, smallPlaces: 1 }] }));
  mkdirSync(join(worker, '.happier-stack/run/places'), { recursive: true });
  const holder = spawn('flock', ['-F', join(worker, '.happier-stack/run/places/small-1'), 'sleep', '50'], { stdio: 'ignore' });
  t.after(() => holder.kill());
  const order = [];
  const small = (word, ...options) => {
    const child = start('--worker', ...options, '--', 'echo', word, '1.test.mjs', ...word === 'one' ? [] : ['2.test.mjs', '3.test.mjs', '4.test.mjs']);
    t.after(() => child.kill());
    child.stdout.on('data', data => order.push(String(data).split(' ')[0]));
    return new Promise(resolve => child.once('close', resolve));
  };
  const runs = [small('last', '--queue-last')];
  await sleep(1500);
  runs.push(small('earlier'));
  await sleep(1500);
  runs.push(small('one'));
  await sleep(1500);
  runs.push(small('later', '--queue-first'));
  await sleep(1500);
  runs.push(small('always', '--queue-first=always'));
  await sleep(3000);
  holder.kill();
  assert.deepEqual(await Promise.all(runs), [0, 0, 0, 0, 0]);
  assert.deepEqual(order, ['always', 'later', 'one', 'earlier', 'last']);
});

test('a run that wants one worker by name or a type of computer waits in the same order, and of several files of one patch only the first gets ahead', { skip, timeout: 180_000 }, async t => {
  const { base, repo, start, worker } = checkout(t);
  writeFileSync(join(base, 'workers.json'), JSON.stringify({ targets: [{ name: 'w', ssh: 'w', places: 1, smallPlaces: 1 }] }));
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@localhost', 'commit', '-qam', 'all'], { cwd: repo });
  writeFileSync(join(base, 'mine.patch'), 'diff --git a/new.txt b/new.txt\nnew file mode 100644\n--- /dev/null\n+++ b/new.txt\n@@ -0,0 +1 @@\n+new\n');
  mkdirSync(join(worker, '.happier-stack/run/places'), { recursive: true });
  const holder = spawn('flock', ['-F', join(worker, '.happier-stack/run/places/small-1'), 'sleep', '50'], { stdio: 'ignore' });
  t.after(() => holder.kill());
  const order = [], runs = [];
  const add = async (word, files, ...options) => {
    const child = start(...options, '--', 'echo', word, ...files);
    t.after(() => child.kill());
    child.stdout.on('data', data => order.push(String(data).split(' ')[0]));
    runs.push(new Promise(resolve => child.once('close', resolve)));
    await sleep(1500);
  };
  const group = ['1.test.mjs', '2.test.mjs', '3.test.mjs', '4.test.mjs'], patch = `--patch=${join(base, 'mine.patch')}`;
  await add('first', group, '--worker');
  await add('type', group, '--worker', `--arch=${process.arch}`);
  await add('name', group, '--target=w');
  await add('next', group, '--worker');
  await add('one', ['1.test.mjs'], '--worker', patch);
  await add('two', ['2.test.mjs'], '--worker', patch);
  await sleep(2000);
  holder.kill();
  assert.deepEqual(await Promise.all(runs), [0, 0, 0, 0, 0, 0]);
  assert.deepEqual(order, ['one', 'first', 'type', 'name', 'next', 'two']);
});

test('the journal line of a run says when somebody asked for it', { skip }, t => {
  const { repo, run } = checkout(t);
  execFileSync('git', ['config', 'happier.directTests', 'true'], { cwd: repo });
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@localhost', 'commit', '-qam', 'all'], { cwd: repo });
  const before = Math.floor(Date.now() / 1000);
  for (const [options, tree] of [[['--worker', '--base=HEAD'], '[0-9a-f]{40}'], [['--local'], '']]) {
    const { stdout, stderr } = run(...options, '--', 'sh', '-c', 'systemctl --user show-environment >/dev/null 2>&1 || echo none; tr "\\0" "\\n" </proc/$PPID/cmdline');
    if (stdout.startsWith('none')) return t.skip('systemd does not answer here');
    const asked = Number(stdout.match(new RegExp(`^hstack-run ${tree}@(\\d+) `, 'm'))?.[1]);
    assert.ok(asked >= before && asked <= Date.now() / 1000, stdout + stderr);
  }
});

test('launchers that wait for the same worker share its answers, and one of them takes a free place', { skip, timeout: 90_000 }, async t => {
  const { base, repo, env, worker, launcher: command } = checkout(t);
  const list = places => writeFileSync(join(base, 'workers.json'), JSON.stringify({ targets: [{ name: 'w', ssh: 'w', places }] }));
  const lines = name => existsSync(join(base, name)) ? readFileSync(join(base, name), 'utf8').trim().split('\n') : [];
  const until = async check => { while (!check()) await sleep(50, null, { signal: t.signal }); };
  list(1);
  mkdirSync(join(worker, '.happier-stack/run/places'), { recursive: true });
  const holder = spawn('flock', ['-F', join(worker, '.happier-stack/run/places/large-1'), 'sleep', '80'], { stdio: 'ignore' });
  writeFileSync(join(base, 'hold'), '');
  const said = {}, ended = [], children = [];
  t.after(() => { for (const child of [holder, ...children]) child.kill(); });
  const wait = (name, ...options) => {
    const child = spawn(command, ['--worker', ...options, '--', 'sh', '-c', `echo ${name} >>${base}/ran; while [ -e ${base}/hold ]; do sleep 0.1; done`], { cwd: repo, env });
    children.push(child); said[name] = '';
    child.stderr.on('data', data => { said[name] += data; });
    ended.push(once(child, 'close'));
    return until(() => /w: all 1 places for large runs are taken|came earlier/.test(said[name]));
  };
  // One that is killed while it asks keeps nobody waiting.
  const ssh = readFileSync(join(base, 'bin/ssh'), 'utf8');
  writeFileSync(join(base, 'bin/ssh'), `#!/bin/bash\ntouch ${base}/asks; exec sleep 80\n`);
  const killed = spawn(command, ['--worker', '--', 'true'], { cwd: repo, env, detached: true, stdio: 'ignore' });
  await until(() => existsSync(join(base, 'asks')));
  process.kill(-killed.pid, 'SIGKILL');
  writeFileSync(join(base, 'bin/ssh'), ssh);
  const node = execFileSync('sh', ['-c', 'command -v node'], { encoding: 'utf8' }).trim();
  writeFileSync(join(base, 'bin/node'), `#!/bin/sh\necho x >>${base}/tries; exec ${node} "$@"\n`, { mode: 0o755 });
  const names = ['a', 'b', 'c', 'd', 'e', 'f'];
  await Promise.all(names.map(name => wait(name)));
  assert.ok(lines('asked').length <= 2, `${lines('asked').length} logins for one question of six launchers`);
  await wait('urgent', '--queue-first');
  holder.kill();
  await until(() => lines('ran').length);
  assert.deepEqual(lines('ran'), ['urgent']);
  const words = Object.values(said).join('');
  assert.match(words, /no worker has room/);
  // The others go on waiting, again with one question for all of them.
  const before = lines('asked').length;
  // Only the one at the front reads the list of workers and asks; the others start next to nothing.
  const tries = lines('tries').length;
  await sleep(12_000);
  assert.ok(lines('tries').length - tries <= 2, `${lines('tries').length - tries} tries while six launchers waited`);
  assert.ok(lines('asked').length - before <= 4, `${lines('asked').length - before} logins while six launchers waited`);
  assert.deepEqual(lines('ran'), ['urgent']);
  rmSync(join(base, 'hold'));
  list(3);
  for (const [status] of await Promise.all(ended)) assert.equal(status, 0);
  assert.deepEqual(lines('ran').sort(), [...names, 'urgent']);
});

test('runs that wait take all places that get free, not one after the other', { skip, timeout: 90_000 }, async t => {
  const { base, repo, env, worker, launcher: command } = checkout(t);
  writeFileSync(join(base, 'workers.json'), JSON.stringify({ targets: [{ name: 'w', ssh: 'w', smallPlaces: 4 }] }));
  mkdirSync(join(worker, '.happier-stack/run/places'), { recursive: true });
  const children = [1, 2, 3, 4].map(place =>
    spawn('flock', ['-F', join(worker, `.happier-stack/run/places/small-${place}`), 'sleep', '80'], { stdio: 'ignore' }));
  t.after(() => { for (const child of children) child.kill(); });
  const holders = [...children];
  // An answer that another launcher takes away while this one reads them.
  mkdirSync(join(repo, '.git/direct-tests/answers-13'), { recursive: true });
  symlinkSync('taken', join(repo, '.git/direct-tests/answers-13/w.small.-.1'));
  const runs = await Promise.all(['a', 'b', 'c', 'd'].map(async name => {
    // Each keeps its place, so that all four are needed.
    const child = spawn(command, ['--worker', '--', 'sh', '-c', `echo ${name} >>${base}/ran; while [ $(wc -l <${base}/ran) -lt 4 ]; do sleep 0.1; done`, 'x.test.mjs'], { cwd: repo, env });
    children.push(child);
    const ended = once(child, 'close');
    await new Promise(resolve => child.stderr.on('data', data => { if (/places for small runs are taken|came earlier/.test(data)) resolve(); }));
    return { ended };
  }));
  for (const holder of holders) holder.kill();
  const started = performance.now();
  for (const { ended } of runs) assert.deepEqual(await ended, [0, null]);
  const seconds = Math.round((performance.now() - started) / 1000);
  assert.ok(seconds < 25, `four free places were taken after ${seconds} s`);
});

test('of the runs that wait for a worker, the one that has waited longest goes first, unless it was killed', { skip, timeout: 60_000 }, async t => {
  const { base, repo, env, worker, launcher: command } = checkout(t);
  mkdirSync(join(worker, '.happier-stack/run/places'), { recursive: true });
  const holder = spawn('flock', ['-F', join(worker, '.happier-stack/run/places/large-1'), 'sleep', '50'], { stdio: 'ignore' });
  t.after(() => holder.kill());
  const order = [];
  const wait = name => {
    const child = spawn(command, ['--worker', '--', 'echo', name], { cwd: repo, env, detached: true });
    t.after(() => { try { process.kill(-child.pid, 'SIGKILL'); } catch {} });
    child.stdout.on('data', data => order.push(String(data).trim()));
    return { child, ended: once(child, 'close'), full: new Promise(resolve => child.stderr.on('data', data => { if (/places for large runs are taken|came earlier/.test(data)) resolve(); })) };
  };
  const killed = wait('killed');
  await killed.full;
  const long = wait('long');
  await long.full;
  process.kill(-killed.child.pid, 'SIGKILL');
  await killed.ended;
  holder.kill();
  // The newcomer asks the worker itself and hears of the free place while the other one still sleeps.
  const answers = join(repo, '.git/direct-tests/answers-13');
  for (const file of readdirSync(answers, { withFileTypes: true })) if (file.isFile()) rmSync(join(answers, file.name));
  const late = wait('late');
  assert.deepEqual((await Promise.all([long.ended, late.ended])).map(([status]) => status), [0, 0]);
  assert.deepEqual(order, ['long', 'late']);
});

test('a run names the waiting one that has the same command and a patch from the same folder', { skip, timeout: 60_000 }, async t => {
  const { base, repo, env, worker, launcher: command } = checkout(t);
  writeFileSync(join(base, 'workers.json'), JSON.stringify({ targets: [{ name: 'w', ssh: 'w', smallPlaces: 1 }] }));
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@localhost', 'commit', '-qam', 'all'], { cwd: repo });
  mkdirSync(join(worker, '.happier-stack/run/places'), { recursive: true });
  const holder = spawn('flock', ['-F', join(worker, '.happier-stack/run/places/small-1'), 'sleep', '50'], { stdio: 'ignore' });
  t.after(() => holder.kill());
  const patch = name => {
    mkdirSync(dirname(join(base, name)), { recursive: true });
    writeFileSync(join(base, name), `diff --git a/new.txt b/new.txt\nnew file mode 100644\n--- /dev/null\n+++ b/new.txt\n@@ -0,0 +1 @@\n+${name}\n`);
    return `--patch=${join(base, name)}`;
  };
  const wait = async (file, word) => {
    const child = spawn(command, ['--worker', patch(file), '--', 'echo', word], { cwd: repo, env, detached: true });
    t.after(() => { try { process.kill(-child.pid, 'SIGKILL'); } catch {} });
    let said = '';
    await new Promise(resolve => child.stderr.on('data', data => { said += data; if (/are taken|came earlier/.test(said)) resolve(); }));
    return { pid: child.pid, said };
  };
  const first = await wait('mine/1.patch', 'a');
  assert.doesNotMatch(first.said, /already waits/);
  assert.match((await wait('mine/2.patch', 'a')).said, new RegExp(`already waits .*: kill ${first.pid} `));
  // Its mark stays when it is killed, and its number may go to another program.
  const marks = join(repo, '.git/direct-tests/answers-13/turn.small.-');
  const mark = readdirSync(marks).find(name => name.endsWith(`.${first.pid}`));
  writeFileSync(join(marks, `1.${process.pid}`), readFileSync(join(marks, mark)));
  assert.doesNotMatch((await wait('mine/2.patch', 'a')).said, new RegExp(`kill .*\\b${process.pid}\\b`));
  // Another person's patch, and another command.
  assert.doesNotMatch((await wait('theirs/2.patch', 'a')).said, /already waits/);
  assert.doesNotMatch((await wait('mine/3.patch', 'b')).said, /already waits/);
});

test('a run behind another one waits without asking again, and goes on as soon as that one leaves', { skip, timeout: 90_000 }, async t => {
  const { base, repo, env, worker, launcher: command } = checkout(t);
  mkdirSync(join(worker, '.happier-stack/run/places'), { recursive: true });
  const holder = spawn('flock', ['-F', join(worker, '.happier-stack/run/places/large-1'), 'sleep', '80'], { stdio: 'ignore' });
  t.after(() => holder.kill());
  // Each ten-second pause of a launcher is written down: hundreds of waiting runs that look again every ten seconds kept a computer busy.
  const realSleep = execFileSync('bash', ['-c', 'command -v sleep'], { encoding: 'utf8' }).trim();
  writeFileSync(join(base, 'bin/sleep'), `#!/bin/bash
[ "$1" != 10 ] || echo "\${MARK-} $1" >>${join(base, 'slept')}
exec ${realSleep} "$@"
`, { mode: 0o755 });
  const wait = name => {
    const child = spawn(command, ['--worker', '--', 'echo', name], { cwd: repo, env: { ...env, MARK: name }, detached: true });
    t.after(() => { try { process.kill(-child.pid, 'SIGKILL'); } catch {} });
    let said = '';
    const heard = (pattern, times = 1) => new Promise(resolve => { const look = () => (said.match(pattern) ?? []).length >= times && resolve(); child.stderr.on('data', data => { said += data; look(); }); look(); });
    return { child, ended: once(child, 'close'), heard };
  };
  const front = wait('front');
  await front.heard(/places for large runs are taken/g);
  const behind = wait('behind');
  // It asks the worker once, and then waits behind the first one.
  await behind.heard(/places for large runs are taken/g);
  await sleep(12_000);
  const slept = () => (existsSync(join(base, 'slept')) ? readFileSync(join(base, 'slept'), 'utf8') : '').split('\n').filter(line => line.startsWith('behind ')).length;
  assert.equal(slept(), 1);
  process.kill(-front.child.pid, 'SIGKILL');
  await front.ended;
  const left = performance.now();
  await behind.heard(/places for large runs are taken/g, 2);
  assert.ok(performance.now() - left < 5000, 'the run behind went on only after a pause');
  holder.kill();
  assert.deepEqual(await behind.ended, [0, null]);
});

// On 28 December 2026 two hundred waiting runs all looked again each time one left, and started 2,000 processes a second.
test('when the first of many waiting runs leaves, those further behind sleep on', { skip, timeout: 90_000 }, async t => {
  const { base, repo, env, worker, launcher: command } = checkout(t);
  mkdirSync(join(worker, '.happier-stack/run/places'), { recursive: true });
  const holder = spawn('flock', ['-F', join(worker, '.happier-stack/run/places/large-1'), 'sleep', '80'], { stdio: 'ignore' });
  t.after(() => holder.kill());
  const flock = execFileSync('bash', ['-c', 'command -v flock'], { encoding: 'utf8' }).trim();
  writeFileSync(join(base, 'bin/flock'), `#!/bin/bash
[ "$1 $2" != "-s 5" ] || echo "$MARK" >>${join(base, 'waits')}
exec ${flock} "$@"
`, { mode: 0o755 });
  const waits = () => (existsSync(join(base, 'waits')) ? readFileSync(join(base, 'waits'), 'utf8') : '').split('\n').filter(Boolean);
  const runs = [];
  for (let i = 0; i < 6; i++) {
    const child = spawn(command, ['--worker', '--', 'echo', 'done'], { cwd: repo, env: { ...env, MARK: String(i) }, detached: true, stdio: 'ignore' });
    t.after(() => { try { process.kill(-child.pid, 'SIGKILL'); } catch {} });
    runs.push(child);
    // The next one comes when this one has its place in the line.
    while (i ? !waits().includes(String(i)) : !existsSync(join(base, 'asked'))) await sleep(50, null, { signal: t.signal });
  }
  const before = waits().length;
  process.kill(-runs[0].pid, 'SIGKILL');
  await sleep(5000);
  assert.ok(waits().length - before <= 1, `looked again: ${waits().slice(before)}`);
});

test('a run does not wait for a killed one whose number another program has now', { skip }, t => {
  const { repo, env, launcher: command } = checkout(t);
  const marks = join(repo, '.git/direct-tests/answers-13/turn.large.-');
  mkdirSync(marks, { recursive: true });
  writeFileSync(join(marks, `1000000000000000000.${process.pid}`), '');
  const behind = spawnSync(command, ['--worker', '--', 'echo', 'behind'], { cwd: repo, env, encoding: 'utf8', timeout: 25_000 });
  assert.equal(behind.stdout.trim(), 'behind', behind.stderr);
  assert.deepEqual(readdirSync(marks), []);
});

test('a run whose place another one took meanwhile asks again and starts', { skip }, t => {
  const { base, repo, env, launcher: command } = checkout(t);
  // The launcher sorts the answers before it takes a place. Here another one asks the worker again at that moment.
  const sort = execFileSync('bash', ['-c', 'command -v sort'], { encoding: 'utf8' }).trim();
  writeFileSync(join(base, 'bin/sort'), `#!/bin/bash
[ -e ${base}/late ] || { touch ${base}/late; for one in ${repo}/.git/direct-tests/answers-13/w.large.*; do
  case $one in *.lock) ;; *) sed -i "1s/.*/$(($(date +%s) + 1))/" "$one" ;; esac; done; }
exec ${sort} "$@"
`, { mode: 0o755 });
  const late = spawnSync(command, ['--worker', '--', 'echo', 'started'], { cwd: repo, env, encoding: 'utf8', timeout: 25_000 });
  assert.equal(late.stdout.trim(), 'started', late.stderr);
  assert.ok(existsSync(join(base, 'late')));
});

test('only a single named file goes ahead of batches and package typechecks', { skip, timeout: 60_000 }, async t => {
  const { base, repo, env, worker, launcher: command } = checkout(t);
  writeFileSync(join(base, 'workers.json'), JSON.stringify({ targets: [{ name: 'w', ssh: 'w', smallPlaces: 1 }], commandExecution: { targets: ['w'] } }));
  mkdirSync(join(worker, '.happier-stack/run/places'), { recursive: true });
  const holder = spawn('flock', ['-F', join(worker, '.happier-stack/run/places/small-1'), 'sleep', '50'], { stdio: 'ignore' });
  t.after(() => holder.kill());
  const order = [];
  const wait = (text, ...options) => {
    const child = spawn(command, ['--worker', ...options, '--', 'sh', '-c', `echo done; : ${text}`], { cwd: repo, env, detached: true });
    t.after(() => { try { process.kill(-child.pid, 'SIGKILL'); } catch {} });
    child.stdout.on('data', () => order.push(text));
    return { ended: once(child, 'close'), full: new Promise(resolve => child.stderr.on('data', data => { if (/are taken|came earlier/.test(data)) resolve(); })) };
  };
  const many = wait('1.test.mjs 2.test.mjs 3.test.mjs 4.test.mjs');
  await many.full;
  const tests = wait('x.test.mjs z.test.mjs');
  await tests.full;
  const types = wait('--dir packages/b typecheck');
  await types.full;
  const one = wait('a.test.mjs');
  await one.full;
  holder.kill();
  await Promise.all([many.ended, tests.ended, types.ended, one.ended]);
  assert.deepEqual(order, ['a.test.mjs', '1.test.mjs 2.test.mjs 3.test.mjs 4.test.mjs', 'x.test.mjs z.test.mjs', '--dir packages/b typecheck']);
});

test('local runs keep what Vitest translated when one of our own packages comes, and not with other foreign versions', { skip }, t => {
  const { repo, run, write } = checkout(t);
  execFileSync('git', ['config', 'happier.directTests', 'true'], { cwd: repo });
  execFileSync('git', ['config', 'happier.directTestFreeMemory', '0'], { cwd: repo });
  const cache = (own, foreign) => {
    write('node_modules/.pnpm/lock.yaml', `lockfileVersion: '9.0'\n\nimporters:\n\n  ${own}: {}\n\npackages:\n\n  ${foreign}: {}\n`);
    return run('--local', '--', 'sh', '-c', 'echo "$VITEST_FS_MODULE_CACHE_PATH"').stdout;
  };
  const kept = cache('packages/a', 'react@1');
  assert.match(kept, /\/cache\/\d+-\d+\n$/u);
  assert.equal(cache('packages/b', 'react@1'), kept);
  assert.notEqual(cache('packages/b', 'react@2'), kept);
});

test('all runs on a worker share what Vitest translated, and a run has few threads', { skip }, async t => {
  const { repo, run, worker, write } = checkout(t);
  const locked = readFileSync(join(repo, 'pnpm-lock.yaml'), 'utf8');
  const lock = (own, foreign) => write('pnpm-lock.yaml', `${locked.replace('importers:', `$&\n  # ${own}`)}# ${foreign}\n`);
  lock('.', 1); write('patches/vitest@5.patch', '+process.env.VITEST_FS_MODULE_CACHE_FOLDERS');
  const command = ['sh', '-c', 'run=$PWD; cd "$VITEST_FS_MODULE_CACHE_PATH" && ls && echo made >module && echo "$PWD" && echo "$VITEST_FS_MODULE_CACHE_FOLDERS" "[\\"$run\\",\\"$(readlink "$run/node_modules/.installed")\\"]" "${VITEST_FS_MODULE_CACHE-on} $RAYON_NUM_THREADS $TOKIO_WORKER_THREADS $MIMALLOC_ALLOW_THP"'];
  const cache = () => {
    const { stdout, stderr } = run('--worker', '--', ...command); assert.ok(stdout, stderr);
    const lines = stdout.trim().split('\n'), [folders, real, ...rest] = lines.pop().split(' ');
    assert.equal(folders, real); assert.deepEqual(rest, ['on', '8', '4', '0']);
    return { path: lines.pop(), kept: lines };
  };
  // The folder in place of _metadata.json stops Vitest from emptying the cache when a test runs a Vitest of its own.
  const { path, kept } = cache();
  assert.deepEqual(kept, ['_metadata.json']);
  assert.deepEqual(cache(), { path, kept: ['_metadata.json', 'module'] });
  // It goes when there is more than a worker keeps.
  const cached = join(path, 'module');
  truncateSync(cached, 13e9);
  rmSync(join(worker, '.happier-stack/run/trimmed-cache'), { force: true });
  assert.equal(run('--worker', '--', 'echo', 'ran').stdout, 'ran\n');
  for (let i = 0; existsSync(cached) && i < 50; i++) await sleep(100);
  assert.equal(existsSync(cached), false);
  cache();
  // Another installation shares it, one with other versions of foreign packages does not: they may translate differently.
  write('packages/a/package.json', JSON.stringify({ name: '@happier-dev/a', version: '1.0.1', main: 'src/index.js' })); lock('packages/a', 1);
  assert.deepEqual(cache(), { path, kept: ['_metadata.json', 'module'] });
  // In an installation from before `nested` foreign packages lie elsewhere, and a translation names its files.
  const mirrors = join(worker, '.happier-stack/run/mirrors');
  for (const one of readdirSync(mirrors, { recursive: true })) if (/^[^/]+\/installed-[\d-]+$/u.test(one)) rmSync(join(mirrors, one, 'nested'), { recursive: true, force: true });
  const plain = cache().path;
  for (const one of readdirSync(mirrors, { recursive: true })) if (/^[^/]+\/installed-[\d-]+$/u.test(one)) mkdirSync(join(mirrors, one, 'nested'));
  assert.notEqual(cache().path, plain);
  lock('packages/a', 2);
  assert.deepEqual(cache().kept, ['_metadata.json']);
  // A checkout from before our patch would keep the folders of this run in it.
  write('patches/vitest@5.patch', 'other');
  assert.equal(run('--worker', '--', 'sh', '-c', 'echo "$VITEST_FS_MODULE_CACHE"').stdout, 'false\n');
});

test('programs that a run starts from source find on a worker what an earlier run translated', { skip }, t => {
  const { run, write } = checkout(t);
  const command = ['sh', '-c', 'cd "$HAPPIER_SOURCE_RUNTIME_TRANSFORM_DIR" && ls && echo made >module && echo "$PWD $HAPPIER_SOURCE_RUNTIME_ONE_SHOT" && dirname "$HAPPIER_UI_METRO_CACHE_ROOT" && echo "$HAPPIER_UI_PLUGIN_INPUT_CACHE"'];
  const [first, second] = [1, 2].map(() => { const { stdout, stderr } = run('--worker', '--', ...command); assert.ok(stdout, stderr); return stdout; });
  assert.match(first, /^((\S*\/cache)\/large-1)\/sources 1\n\1\n\2\/plugin-ui\n$/);
  assert.equal(second, `module\n${first}`);
  // With our patch to the loader the folder of the run is not in it, and all places share it.
  write('patches/tsx@4.patch', 'HAPPIER_TSX_FILE_CACHE_ROOT');
  const shared = size => run('--worker', '--', 'sh', '-c', `${command[2]} # ${size}`).stdout;
  assert.match(shared('echo'), /^(\S*\/cache)\/sources 1\n\1\/large-1\n/);
  assert.match(shared('a.test.mjs'), /^module\n(\S*\/cache)\/sources 1\n\1\/small-1\n/);
});

test('a worker uses live memory even while another run is starting', { skip, timeout: 60_000 }, async t => {
  const { base, start, run } = checkout(t);
  writeFileSync(join(base, 'workers.json'), JSON.stringify({ targets: [{ name: 'w', ssh: 'w', places: 3, smallPlaces: 3 }] }));
  const free = gb => writeFileSync(join(base, 'worker-bin/awk'), `#!/bin/sh
case "$*" in *MemAvailable*/proc/meminfo) echo ${gb} ;; *MemTotal*/proc/meminfo) echo 64 ;; *memory.max*) ;; *) exec ${awk} "$@" ;; esac
`, { mode: 0o755 });
  writeFileSync(join(base, 'worker-bin/df'), '#!/bin/sh\necho head; echo disk 0 0 500000000 0% /\n', { mode: 0o755 });
  free(20);
  const first = start('--worker', '--', 'sh', '-c', 'echo runs; sleep 6; echo ended');
  let said = '';
  first.stdout.on('data', data => { said += data; });
  t.after(() => first.kill());
  while (!said.includes('runs')) await sleep(50, null, { signal: t.signal });
  const second = run('--worker', '--', 'echo', 'second');
  assert.doesNotMatch(second.stderr, /waiting|no worker has room/);
  assert.equal(second.stdout, 'second\n', second.stderr);
  const small = start('--worker', '--', 'sh', '-c', 'echo small; sleep 30', 'a.test.mjs');
  small.stdout.on('data', data => { said += data; });
  t.after(() => small.kill());
  while (!said.includes('small')) await sleep(50, null, { signal: t.signal });
  free(9);
  const next = run('--worker', '--', 'echo', 'b.test.mjs');
  assert.doesNotMatch(next.stderr, /waiting|no worker has room/);
  assert.equal(next.stdout, 'b.test.mjs\n', next.stderr);
});

test('a run that may not write into the waiting folder stops and names it', { skip, timeout: 30_000 }, t => {
  const { repo, run } = checkout(t);
  assert.equal(run('--worker', '--', 'echo', 'first').stdout, 'first\n');
  const folder = join(repo, '.git/direct-tests/answers-13');
  chmodSync(folder, 0o555);
  const stopped = run('--worker', '--', 'echo', 'second');
  chmodSync(folder, 0o755);
  assert.equal(stopped.status, 73, stopped.stderr);
  assert.ok(stopped.stderr.includes(folder), stopped.stderr);
});

test('a run that waits says of each worker why it cannot take it', { skip, timeout: 60_000 }, async t => {
  const { base, repo, launcher: command, worker, env } = checkout(t);
  for (const [name, bytes] of [['disk', 13_400_000], ['taken', 500_000_000]]) {
    mkdirSync(join(base, name));
    writeFileSync(join(base, name, 'df'), `#!/bin/sh\necho head; echo disk 0 0 ${bytes} 0% /\n`, { mode: 0o755 });
  }
  const pnpm = dirname(execFileSync('sh', ['-c', 'command -v pnpm'], { encoding: 'utf8' }).trim());
  const target = (name, folder) => ({ name, ssh: name, places: 1, remotePath: [folder, join(base, 'worker-bin'), join(base, 'bin'), pnpm, dirname(process.execPath)] });
  writeFileSync(join(base, 'workers.json'), JSON.stringify({ commandExecution: { targets: ['full', 'taken', 'gone'] },
    targets: [target('full', join(base, 'disk')), target('taken', join(base, 'taken')), target('gone', join(base, 'taken'))] }));
  writeFileSync(join(base, 'bin/ssh'), readFileSync(join(base, 'bin/ssh'), 'utf8').replace('shift; export', '[ "$1" != gone ] || exit 255\nshift; export'));
  mkdirSync(join(worker, '.happier-stack/run/places'), { recursive: true });
  const holder = spawn('flock', [join(worker, '.happier-stack/run/places/large-1'), 'sleep', '50'], { stdio: 'ignore' });
  t.after(() => holder.kill());
  const waiting = spawn(command, ['--worker', '--', 'true'], { cwd: repo, env });
  t.after(() => waiting.kill());
  let said = '';
  await new Promise(resolve => waiting.stderr.on('data', chunk => { said += chunk; if (/taken: .*\n/.test(said)) resolve(); }));
  assert.match(said, /full: 13 GB of disk free, needs 14\n/);
  assert.match(said, /gone: no answer\n/);
  assert.match(said, /taken: all 1 places for large runs are taken\n/);
  // When a reason changes, it says so again; other numbers alone are no news.
  writeFileSync(join(base, 'disk/df'), '#!/bin/sh\necho head; echo disk 0 0 500000000 0% /\n', { mode: 0o755 });
  while (!/full: all 1 places for large runs are taken\n/.test(said)) await sleep(50, null, { signal: t.signal });
  // The list is read again at each try: this run goes to a worker that was added while it waited, not to one taken off.
  writeFileSync(join(base, 'workers.json'), JSON.stringify({ commandExecution: { targets: ['added'] },
    targets: [target('full', join(base, 'taken')), { ...target('added', join(base, 'taken')), places: 2 }] }));
  writeFileSync(join(base, 'asked'), '');
  assert.equal(await new Promise(resolve => waiting.once('close', resolve)), 0);
  assert.deepEqual([...new Set(readFileSync(join(base, 'asked'), 'utf8').trim().split('\n'))], ['added']);
});

test('the module cache keeps what was read last, also when that was not the first time', { skip }, async t => {
  const { run, repo } = checkout(t);
  for (const [name, value] of [['directTests', 'true'], ['directTestFreeMemory', '0']]) {
    execFileSync('git', ['config', `happier.${name}`, value], { cwd: repo });
  }
  const state = join(repo, '.git/direct-tests');
  const cache = join(state, 'cache');
  mkdirSync(cache, { recursive: true });
  // Tests started without the launcher use this one.
  const direct = join(repo, 'node_modules/.vitest-cache');
  mkdirSync(direct);
  const at = name => join(name === 'cold' ? direct : cache, name);
  // Empty files that claim 2.5 GB each; three of them are more than the limit.
  const read = async name => { await sleep(50); execFileSync('head', ['-c', '1', at(name)]); await sleep(50); };
  const add = async name => {
    writeFileSync(at(name), '');
    truncateSync(at(name), 2.5e9);
    await read(name);
  };
  const trim = async done => {
    rmSync(join(state, 'trimmed-cache'), { force: true });
    const before = Date.now();
    run('--', 'true');
    for (let tries = 0; !done(before) && tries < 50; tries += 1) await sleep(100);
  };
  await add('hot');
  // A second name takes no room.
  linkSync(at('hot'), at('hot2'));
  await add('cold');
  await trim(before => ['hot', 'cold'].every(name => statSync(at(name)).ctimeMs >= before));
  await read('hot');
  await add('new');
  // A folder of an earlier lockfile goes once its files are gone: 40 empty ones held 0.7 GB on 30 December 2026.
  for (const name of ['empty-1', 'kept-1']) mkdirSync(join(cache, name, '_metadata.json'), { recursive: true });
  writeFileSync(join(cache, 'kept-1/module'), '');
  for (const name of ['empty-1', 'kept-1']) utimesSync(join(cache, name), 0, 0);
  await trim(() => !existsSync(at('cold')) || !existsSync(at('hot')));
  assert.deepEqual(readdirSync(cache).filter(name => name.length < 5).sort(), ['hot', 'hot2', 'new']);
  assert.deepEqual(readdirSync(direct), []);
  for (let tries = 0; existsSync(at('empty-1')) && tries < 50; tries += 1) await sleep(100);
  assert.deepEqual(readdirSync(cache).filter(name => name.endsWith('-1')), ['kept-1']);
  assert.deepEqual(readdirSync(at('kept-1')).sort(), ['_metadata.json', 'module']);
});

test('a file deleted while files are copied is gone on the worker too', { skip }, t => {
  const { run, write, base, repo } = checkout(t);
  const real = execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();
  writeFileSync(join(base, 'bin/git'), `#!/bin/sh
case "$*" in *--stdin-paths*) while read -r file; do rm -f "$file"; done <${base}/delete; : >${base}/delete ;; esac
exec ${real} "$@"\n`, { mode: 0o755 });
  const files = ['packages/a/kept.test.js', 'packages/a/named.test.js', 'packages/a/other.txt'];
  const all = ['--target=w', '--', 'sh', '-c', 'cat packages/a/*.t*'];
  // The worker holds a copy; then every file changes, so that all are sent again, and one goes away meanwhile.
  const second = (gone, ...command) => {
    writeFileSync(join(base, 'delete'), '');
    for (const file of files) write(file, 'old\n');
    assert.equal(run(...all).stdout, 'old\nold\nold\n');
    for (const file of files) write(file, 'new text\n');
    writeFileSync(join(base, 'delete'), `${join(repo, gone)}\n`);
    return run(...command);
  };
  const unrelated = second(files[2], ...all);
  assert.equal(unrelated.stdout, 'new text\nnew text\n', unrelated.stderr);
  assert.equal(unrelated.status, 0);
  // The same for a file Git knows; a run of a commit still has it.
  const git = (...args) => execFileSync('git', args, { cwd: repo });
  for (const file of files) write(file, 'committed\n');
  git('add', '.'); git('-c', 'user.name=t', '-c', 'user.email=t@localhost', 'commit', '-qm', 'all');
  const tracked = second(files[1], ...all);
  assert.equal(tracked.stdout, 'new text\nnew text\n', tracked.stderr);
  const commit = run('--base=HEAD', ...all);
  assert.equal(commit.stdout, 'committed\ncommitted\ncommitted\n', commit.stderr);
});

test('a folder whose files are gone here is gone in the next run too, whichever copy it is in', { skip }, t => {
  const { run, write, repo, worker } = checkout(t);
  const folders = () => run('--target=w', '--', 'sh', '-c', 'ls packages/a').stdout.split('\n').filter(Boolean);
  write('packages/a/first/deep/file.sql', '1');
  // The copy of the installed packages is made now, and the second folder arrives after it.
  assert.deepEqual(folders(), ['first', 'package.json', 'src']);
  write('packages/a/second/deep/file.sql', '2');
  assert.deepEqual(folders(), ['first', 'package.json', 'second', 'src']);
  rmSync(join(repo, 'packages/a/first'), { recursive: true });
  rmSync(join(repo, 'packages/a/second'), { recursive: true });
  assert.deepEqual(folders(), ['package.json', 'src']);
});

test('a worker installs again only for what an installation reads, and keeps the copies of versions that take turns', { skip }, t => {
  const { run, write } = checkout(t);
  const manifest = (change = {}) => write('packages/a/package.json', JSON.stringify({ name: '@happier-dev/a', version: '1.0.0', main: 'src/index.js', ...change }));
  const installs = () => {
    const result = run('--target=w', '--', 'node', '-p', 'JSON.stringify(require("./packages/a/package.json"))');
    assert.equal(result.status, 0, result.stderr);
    return [/installing dependencies/.test(result.stderr), JSON.parse(result.stdout)];
  };
  const versions = [1, 2, 3, 5, 6, 7, 8, 4].map(last => `1.0.${last}`);
  for (const version of versions) { manifest({ version }); assert.equal(installs()[0], true); }
  for (const version of versions) { manifest({ version }); assert.equal(installs()[0], false, version); }
  manifest({ version: '1.0.4', scripts: { check: 'true' }, exports: { './*': './src/*' }, sideEffects: false });
  const [again, seen] = installs();
  assert.equal(again, false);
  assert.deepEqual([seen.scripts, seen.exports], [{ check: 'true' }, { './*': './src/*' }]);
  manifest({ version: '1.0.4', scripts: { postinstall: 'true' } });
  assert.equal(installs()[0], true);
});

test('a run that brings a generated file along does not take it from those that share its installation', { skip }, t => {
  const { run, write, base, repo } = checkout(t), made = 'packages/a/src/made.generated.js';
  write('.gitignore', 'node_modules\n*.generated.js\n');
  write('package.json', JSON.stringify({ name: 'root', private: true, scripts: { postinstall: `echo installed >${made}` } }));
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@localhost', 'commit', '-qam', 'all'], { cwd: repo });
  writeFileSync(join(base, 'made.patch'), `diff --git a/${made} b/${made}\nnew file mode 100644\n--- /dev/null\n+++ b/${made}\n@@ -0,0 +1 @@\n+sent\n`);
  const read = (...options) => run('--target=w', ...options, '--', 'cat', made).stdout;
  assert.equal(read(`--patch=${join(base, 'made.patch')}`), 'sent\n');
  assert.equal(read(), 'installed\n');
});

test('an installation that writes a .wasm file again in place leaves the shared one alone', { skip }, t => {
  const { run, write } = checkout(t);
  write('public/a.wasm', 'sent');
  write('package.json', JSON.stringify({ name: 'root', private: true, scripts: { postinstall: 'printf installed >public/a.wasm' } }));
  for (const time of ['first', 'again']) {
    const result = run('--target=w', '--', 'sh', '-c', 'vitest() { :; }; vitest run; cat public/a.wasm');
    assert.equal(result.stdout, 'sent', `${time} ${result.stderr}`);
    assert.doesNotMatch(result.stderr, /wrote into/);
  }
});

test('a place keeps what the installation made until a run changes it or another installation makes it differently', { skip }, t => {
  const { base, run, write } = checkout(t);
  writeFileSync(join(base, 'workers.json'), JSON.stringify({ targets: [{ name: 'w', ssh: 'w', smallPlaces: 1 }] }));
  write('.gitignore', 'node_modules\nmade/\n');
  write('probe.test.mjs', `import { readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
    console.log(JSON.stringify(readdirSync('made').map(name => [name, readFileSync('made/' + name, 'utf8'), statSync('made/' + name).ino])));
    if (process.argv[2]) writeFileSync('made/client.js', process.argv[2]);`);
  const installs = (text, file) => write('package.json', JSON.stringify({ name: 'root', private: true, scripts: { postinstall: `mkdir -p made; printf ${text} >made/${file}` } }));
  const probe = (...more) => { const result = run('--target=w', '--', 'node', 'probe.test.mjs', ...more); assert.equal(result.status, 0, result.stderr); return JSON.parse(result.stdout); };
  installs('one', 'client.js');
  const first = probe();
  assert.deepEqual(first.map(([name, text]) => [name, text]), [['client.js', 'one']]);
  assert.deepEqual(probe('two'), first, 'the same file is still there');
  assert.equal(probe()[0][1], 'one', 'a write reaches no later run');
  installs('six', 'client.js');
  assert.equal(probe()[0][1], 'six');
  installs('six', 'other.js');
  assert.deepEqual(probe().map(([name, text]) => [name, text]), [['other.js', 'six']]);
});

test('runs share the large database clients, and making one anew reaches no other run', { skip }, t => {
  const { base, run, write } = checkout(t);
  write('.gitignore', 'node_modules\napps/server/generated/\n');
  write('package.json', JSON.stringify({ name: 'root', private: true, scripts: {
    postinstall: 'mkdir -p apps/server/generated; cd apps/server/generated; for one in index.js query_compiler.js; do head -c 1100000 /dev/zero >$one; done; cd ../../..; mkdir -p node_modules/.prisma/client; echo types >node_modules/.prisma/client/index.d.ts' } }));
  write('probe.test.mjs', `import { rmSync, statSync, writeFileSync } from 'node:fs';
    const at = name => { const { ino, mode, size } = statSync('apps/server/generated/' + name); return [ino, mode & 0o222, size]; };
    console.log(JSON.stringify([at('index.js'), at('query_compiler.js'), at('../../../node_modules/.prisma/client/index.d.ts')]));
    writeFileSync('apps/server/generated/query_compiler.js', 'mine'); rmSync('apps/server/generated/index.js'); writeFileSync('apps/server/generated/index.js', 'mine');`);
  const probe = () => { const { status, stdout, stderr } = run('--target=w', '--', 'node', 'probe.test.mjs'); assert.equal(status, 0, stderr); return JSON.parse(stdout); };
  const [client, engine, types] = probe();
  assert.deepEqual([client.slice(1), engine.slice(2)], [[0, 1_100_000], [1_100_000]]);
  const again = probe();
  assert.deepEqual(again[0], client, 'the same file');
  assert.deepEqual(again[2], [types[0], 0, 6], 'the types too');
  assert.equal(again[1][2], 1_100_000);
  // The cp of macOS says so and ends with 1 when both names are the same file already.
  const cp = execFileSync('sh', ['-c', 'command -v cp'], { encoding: 'utf8' }).trim();
  writeFileSync(join(base, 'worker-bin/cp'), `#!/bin/sh
case "$1" in --version) exit 1 ;; -Rpcn) shift; ${cp} -Rp --update=none "$@"; echo "cp: $2/./index.js and $1/./index.js are identical (not copied)." >&2; exit 1 ;; esac
exec ${cp} "$@"
`, { mode: 0o755 });
  assert.deepEqual(probe()[0], client, 'also on macOS');
});

test('large files that two installations make alike take room once', { skip }, t => {
  const { run, write, worker } = checkout(t);
  write('.gitignore', 'node_modules\nmade/\n');
  const installs = text => {
    write('package.json', JSON.stringify({ name: 'root', private: true, scripts: {
      postinstall: `mkdir -p made; head -c 300000 /dev/zero >made/same; (echo ${text}; cat made/same) >made/own` } }));
    const result = run('--target=w', '--', 'head', '-n', '1', 'made/own');
    assert.equal(result.stdout, `${text}\n`, result.stderr);
  };
  installs('one'); installs('two');
  const mirrors = join(worker, '.happier-stack/run/mirrors');
  const files = readdirSync(mirrors, { recursive: true }).filter(one => /\/installed-[\d-]+\/files\/made\/\w+$/u.test(one));
  const room = name => new Set(files.filter(one => one.endsWith(name)).map(one => statSync(join(mirrors, one)).ino)).size;
  assert.deepEqual([files.length, room('/same'), room('/own')], [4, 1, 2]);
});

test('an installation that fails or is broken off leaves no folder on the worker', { skip }, t => {
  const { run, write, base, worker } = checkout(t);
  const show = () => run('--target=w', '--', 'cat', 'gone.txt');
  assert.equal(show().stdout, 'here');
  const mirrors = join(worker, '.happier-stack/run/mirrors');
  const mirror = join(mirrors, readdirSync(mirrors)[0]);
  const folders = () => readdirSync(mirror, { withFileTypes: true })
    .filter(entry => entry.isDirectory() && entry.name.startsWith('installed-')).map(entry => entry.name).sort();
  const [good] = folders();
  writeFileSync(join(base, 'worker-bin/pnpm'), '#!/bin/sh\necho "the lockfile is outdated"; exit 1\n', { mode: 0o755 });
  write('packages/a/package.json', '{"name":"@happier-dev/a","version":"1.0.1"}');
  const failed = show();
  assert.equal(failed.status, 1);
  assert.match(failed.stderr, /the lockfile is outdated/);
  assert.deepEqual(folders(), [good]);
  // A killed installation has no mark. One that still runs has none either, but holds its lock.
  for (const name of ['installed-killed', 'installed-running']) mkdirSync(join(mirror, name, 'files'), { recursive: true });
  const lock = openSync(join(mirror, 'installed-running.lock'), 'w');
  t.after(() => closeSync(lock));
  execFileSync('flock', ['-n', '3'], { stdio: ['ignore', 'inherit', 'inherit', lock] });
  write('packages/a/package.json', '{"name":"@happier-dev/a","version":"1.0.0","main":"src/index.js"}');
  assert.equal(show().stdout, 'here');
  assert.deepEqual(folders(), [good, 'installed-running'].sort());
});

test('a run on a worker finds the Session holder, the Iroh addon and the database clients, made once for all installations, or hears that they are missing', { skip }, t => {
  const { run, write, base, worker } = checkout(t);
  const iroh = 'packages/iroh-native';
  for (const file of ['scripts/build-node-addon.mjs', 'scripts/ensure-rust-toolchain.mjs', 'rust-toolchain.toml']) {
    write(`${iroh}/${file}`, readFileSync(new URL(`../../../${iroh}/${file}`, import.meta.url)));
  }
  write('.gitignore', 'node_modules\nnative/\n.project/\nunpacked/\ngenerated/\n');
  write('packages/cli-common/registerSourceRuntime.mjs', '');
  // Stands for the CLI's own preparation, which builds the holder with the same script.
  write('apps/cli/src/test-setup.ts', `import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
    export const prepareNativeCustody = async () => {
      if (existsSync('apps/cli/.project/tmp/holder-publication.json')) return;
      await (await import(process.cwd() + '/${iroh}/scripts/build-node-addon.mjs')).buildSessionHolder();
      mkdirSync('apps/cli/.project/tmp', { recursive: true }); mkdirSync('apps/cli/tools/unpacked', { recursive: true });
      writeFileSync('apps/cli/tools/unpacked/happier-process-custody', ''); writeFileSync('apps/cli/.project/tmp/holder-publication.json', '');
    };`);
  const tools = join(worker, '.cargo/bin');
  mkdirSync(tools, { recursive: true });
  writeFileSync(join(tools, 'rustup'), '#!/bin/sh\n', { mode: 0o755 });
  writeFileSync(join(tools, 'cargo'), `#!/bin/sh
case "$*" in *happier-session-holder*) name=happier-session-holder ;; *) name=libhappier_iroh_node.so; [ ! -e ${base}/broken ] || exit 1 ;; esac
echo "$name" >>${base}/compiled
while [ "$1" != --target ]; do shift; done
mkdir -p "$CARGO_TARGET_DIR/$2/release"; echo "$name" >"$CARGO_TARGET_DIR/$2/release/$name"
`, { mode: 0o755 });
  // Stands for the generator of the database clients, which keeps those that fit.
  write('apps/server/package.json', JSON.stringify({ name: 'server', scripts: { 'generate:providers':
    `[ -f generated/client ] && [ -f ../../node_modules/.prisma/client ] || { echo clients >>${base}/compiled; mkdir -p generated ../../node_modules/.prisma; touch generated/client ../../node_modules/.prisma/client; }` } }));
  const show = () => run('--target=w', '--', 'sh', '-c', `cat ${iroh}/native/*`);
  const found = show();
  assert.equal(found.stdout, 'libhappier_iroh_node.so\nhappier-session-holder\n', found.stderr);
  assert.equal(readFileSync(join(base, 'compiled'), 'utf8'), 'clients\nhappier-session-holder\nlibhappier_iroh_node.so\n');
  assert.doesNotMatch(found.stderr, /native helpers could not/);
  // Another lockfile, the same native sources: the programs are taken over.
  write('packages/a/package.json', '{"name":"@happier-dev/a","version":"1.0.1"}');
  const taken = show();
  assert.match(taken.stderr, /installing dependencies/);
  assert.equal(taken.stdout, found.stdout, taken.stderr);
  assert.equal(readFileSync(join(base, 'compiled'), 'utf8'), 'clients\nhappier-session-holder\nlibhappier_iroh_node.so\n');
  writeFileSync(join(base, 'broken'), '');
  write(`${iroh}/rust/lib.rs`, '// changed');
  const without = show();
  assert.equal(without.stdout, 'happier-session-holder\n', without.stderr);
  assert.match(without.stderr, /the native helpers could not be built/);
});

test('runs with an installed copy do not wait for the installation of another run', { skip }, async t => {
  const { run, start, write, base, worker } = checkout(t);
  const pnpm = execFileSync('sh', ['-c', 'command -v pnpm'], { encoding: 'utf8' }).trim();
  writeFileSync(join(base, 'worker-bin/pnpm'),
    `#!/bin/sh\n[ "$1" != install ] || [ ! -e ${base}/hold ] || { touch ${base}/held; while [ -e ${base}/hold ]; do sleep 0.1; done; }\nexec '${pnpm}' "$@"\n`, { mode: 0o755 });
  const show = ['--target=w', '--', 'sh', '-c', 'cat gone.txt; node -p "require(\'./packages/b/node_modules/@happier-dev/a\')"'];
  assert.equal(run(...show).stdout, 'herecommitted\n');
  const manifest = readFileSync(join(base, 'repo/packages/c/package.json'), 'utf8');
  writeFileSync(join(base, 'hold'), '');
  write('packages/c/package.json', manifest.replace('"version":"1.0.0"', '"version":"1.0.1"'));
  write('gone.txt', 'with the new installation ');
  const installing = start(...show);
  let output = '';
  installing.stdout.on('data', chunk => { output += chunk; });
  const ended = new Promise(resolve => installing.once('close', resolve));
  for (let i = 0; i < 300 && !existsSync(join(base, 'held')); i++) await sleep(100);
  assert.equal(existsSync(join(base, 'held')), true);
  // The checkout goes back to the first state and changes another file meanwhile.
  write('packages/c/package.json', manifest);
  write('gone.txt', 'later ');
  const other = spawnSync('timeout', ['30', ...[join(base, 'repo/apps/stack/bin/hstack-exec'), ...show, 'a.test.js']],
    { cwd: join(base, 'repo'), env: { ...process.env, CI: '', HSTACK_RUNNING: '', HAPPIER_DEV_TARGET_EXECUTION: '', PATH: `${join(base, 'bin')}:${process.env.PATH}` }, encoding: 'utf8' });
  rmSync(join(base, 'hold'));
  await ended;
  assert.equal(other.stdout, 'later committed\n', other.stderr);
  assert.equal(output, 'with the new installation committed\n');
  const places = readdirSync(join(worker, '.happier-stack/run/places'), { withFileTypes: true }).filter(entry => entry.isDirectory());
  assert.deepEqual(places, [], 'the lists of the files are gone');
});

test('runs that waited for the same installation run side by side once it is there', { skip, timeout: 60_000 }, async t => {
  const { run, base, worker, repo, env, launcher } = checkout(t);
  writeFileSync(join(base, 'workers.json'), JSON.stringify({ targets: [{ name: 'w', ssh: 'w', places: 2 }] }));
  assert.equal(run('--target=w', '--', 'cat', 'gone.txt').stdout, 'here');
  const mirrors = join(worker, '.happier-stack/run/mirrors');
  const mirror = join(mirrors, readdirSync(mirrors)[0]);
  const mark = join(mirror, readdirSync(mirror).find(name => name.endsWith('.ok')));
  // A run that still reads the installation, whose mark is gone.
  const lock = openSync(mark.replace(/ok$/u, 'lock'), 'r');
  execFileSync('flock', ['-s', '3'], { stdio: ['ignore', 'inherit', 'inherit', lock] });
  rmSync(mark);
  const runs = ['one', 'two'].map((name, i) => {
    const child = spawn(launcher, ['--target=w', '--', 'sh', '-c',
      `touch ${base}/${name}; for i in $(seq 100); do [ ! -e ${base}/${['two', 'one'][i]} ] || exit 0; sleep 0.1; done; exit 9`], { cwd: repo, env, stdio: ['ignore', 'ignore', 'pipe'] });
    let said = '';
    child.stderr.on('data', chunk => { said += chunk; });
    return { waits: () => said.includes('another run is installing'), ended: new Promise(resolve => child.once('close', resolve)) };
  });
  for (let i = 0; i < 300 && !runs.every(one => one.waits()); i++) await sleep(100);
  assert.ok(runs.every(one => one.waits()));
  writeFileSync(mark, '');
  closeSync(lock);
  assert.deepEqual(await Promise.all(runs.map(one => one.ended)), [0, 0]);
});

test('runs send each content once, side by side', { skip, timeout: 90_000 }, async t => {
  const { base, run, write, worker } = checkout(t);
  const files = join(worker, '.happier-stack/run/files');
  const count = () => readdirSync(files, { recursive: true, withFileTypes: true }).filter(entry => entry.isFile()).length;
  const show = () => run('--target=w', '--', 'sh', '-c', 'cat gone.txt').stdout;
  assert.equal(show(), 'here');
  const first = count();
  write('gone.txt', 'new'); assert.equal(show(), 'new');
  assert.equal(count(), first + 1);
  write('gone.txt', 'here'); assert.equal(show(), 'here');
  assert.equal(count(), first + 1);
  // A content that was damaged on the way is not kept.
  const git = execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();
  writeFileSync(join(base, 'bin/git'), `#!/bin/sh\ncase "$*" in *--batch*) ${git} "$@" | sed s/other/OTHER/ ;; *) exec ${git} "$@" ;; esac\n`, { mode: 0o755 });
  write('gone.txt', 'other');
  const damaged = run('--target=w', '--', 'sh', '-c', 'cat gone.txt');
  assert.notEqual(damaged.status, 0);
  assert.match(damaged.stderr, /arrived damaged/);
  assert.equal(damaged.stdout, '');
  rmSync(join(base, 'bin/git'));
  assert.equal(show(), 'other');
});

test('a worker whose disk gets short removes the contents that no run used for hours', { skip }, async t => {
  const { base, env, repo, run, write, worker } = checkout(t);
  env.TMPDIR = base;
  write('gone.txt', 'used once');
  const id = execFileSync('git', ['hash-object', join(repo, 'gone.txt')], { encoding: 'utf8' }).trim();
  const kept = join(worker, '.happier-stack/run/files', id.slice(0, 2), id);
  assert.equal(run('--target=w', '--', 'true').status, 0);
  assert.ok(existsSync(kept));
  write('gone.txt', 'something else');
  // Where the disk of these tests is short itself, the first run has already looked.
  rmSync(join(worker, '.happier-stack/run/trimmed-files'), { force: true });
  // What test computers compiled goes two days after it was read last.
  const compiled = join(worker, '.happier-stack/cache/qa-node-compile-cache-1/v1');
  const loaded = join(base, `tsx-${process.getuid()}`), translated = [compiled, loaded];
  for (const folder of translated) {
    mkdirSync(folder, { recursive: true });
    for (const [name, days] of [['old', 3], ['new', 1]]) {
      writeFileSync(join(folder, name), ''); utimesSync(join(folder, name), Date.now() / 1000 - days * 86_400, 0);
    }
  }
  // The time of the last use can't be set, so the look for it is turned around: what was used within an hour goes.
  writeFileSync(join(base, 'worker-bin/df'), '#!/bin/sh\necho head; echo disk 0 0 50000000 0% /\n', { mode: 0o755 });
  writeFileSync(join(base, 'worker-bin/find'), '#!/bin/sh\nPATH="${PATH#*:}"\ncase "$*" in "files -type f -links 1 -cmin +60 -delete") exec find files -type f -links 1 -cmin -60 -delete ;; esac\nexec find "$@"\n', { mode: 0o755 });
  const { status, stderr } = run('--target=w', '--', 'true'); assert.equal(status, 0, stderr);
  for (let tries = 0; tries < 50 && (existsSync(kept) || translated.some(folder => existsSync(join(folder, 'old')))); tries += 1) await new Promise(resolve => setTimeout(resolve, 100));
  assert.ok(!existsSync(kept));
  assert.deepEqual(translated.map(folder => readdirSync(folder)), [['new'], ['new']]);
});

test('a worker with little disk left keeps only the newest of what runs translated', { skip }, async t => {
  const { base, run, worker } = checkout(t);
  const state = join(worker, '.happier-stack/run'), kept = join(state, 'cache/kept');
  assert.equal(run('--target=w', '--', 'true').status, 0);
  mkdirSync(join(state, 'cache'), { recursive: true });
  writeFileSync(kept, ''); truncateSync(kept, 11e9);
  for (const [free, stays] of [[50, true], [37, true], [34, false]]) {
    writeFileSync(join(base, 'worker-bin/df'), `#!/bin/sh\necho head; echo disk 0 0 ${free}000000 0% /\n`, { mode: 0o755 });
    rmSync(join(state, 'trimmed-cache'), { force: true });
    const { status, stderr } = run('--target=w', '--', 'sh', '-c', 'sleep 1'); assert.equal(status, 0, stderr);
    for (let tries = 0; tries < 50 && existsSync(kept) && !stays; tries += 1) await new Promise(resolve => setTimeout(resolve, 100));
    assert.equal(existsSync(kept), stays);
  }
});

test('a worker with too little disk for a run still removes what runs kept', { skip, timeout: 60_000 }, async t => {
  const { base, run, start, worker } = checkout(t);
  const kept = join(worker, '.happier-stack/run/cache/kept');
  assert.equal(run('--target=w', '--', 'true').status, 0);
  mkdirSync(dirname(kept), { recursive: true });
  writeFileSync(kept, ''); truncateSync(kept, 5e9);
  rmSync(join(worker, '.happier-stack/run/trimmed-cache'), { force: true });
  writeFileSync(join(base, 'worker-bin/df'), '#!/bin/sh\necho head; echo disk 0 0 13000000 0% /\n', { mode: 0o755 });
  const waiting = start('--worker', '--', 'true');
  t.after(() => waiting.kill());
  while (existsSync(kept)) await sleep(50, null, { signal: t.signal });
});

test('a worker needs more free disk the more runs are at work on it', { skip, timeout: 60_000 }, async t => {
  const { base, repo, env, launcher, worker } = checkout(t);
  writeFileSync(join(base, 'worker-bin/df'), '#!/bin/sh\necho head; echo disk 0 0 17500000 0% /\n', { mode: 0o755 });
  const places = join(worker, '.happier-stack/run/places');
  for (let place = 2; place < 26; place += 1) mkdirSync(join(places, `small-${place}.list`), { recursive: true });
  const waiting = spawn(launcher, ['--worker', '--', 'true'], { cwd: repo, env });
  t.after(() => waiting.kill());
  let said = '';
  await new Promise(resolve => waiting.stderr.on('data', chunk => { said += chunk; if (/needs 18\n/.test(said)) resolve(); }));
  // With only the last of them still at work it starts.
  for (let place = 3; place < 26; place += 1) rmSync(join(places, `small-${place}.list`), { recursive: true });
  assert.deepEqual(await once(waiting, 'close'), [0, null], said);
});

test('runs that come together to a worker without the files receive each content once', { skip, timeout: 90_000 }, async t => {
  const { base, start, write } = checkout(t);
  writeFileSync(join(base, 'workers.json'), JSON.stringify({ targets: [{ name: 'w', ssh: 'w', places: 1, smallPlaces: 3 }] }));
  write('gone.txt', 'here');
  const git = execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();
  writeFileSync(join(base, 'bin/git'), `#!/bin/sh\ncase "$*" in *--batch*) tee -a ${base}/sent | ${git} "$@" ;; *) exec ${git} "$@" ;; esac\n`, { mode: 0o755 });
  await Promise.all([1, 2, 3].map(() => new Promise(resolve => {
    const child = start('--target=w', '--', 'cat', 'gone.txt', 'packages/a/a.test.js');
    t.after(() => child.kill());
    child.once('close', resolve);
  })));
  const sent = readFileSync(join(base, 'sent'), 'utf8').trim().split('\n');
  assert.ok(sent.length > 5);
  assert.equal(new Set(sent).size, sent.length);
});

test('runs do not wait while another one copies all its files', { skip, timeout: 90_000 }, async t => {
  const { base, repo, run, start } = checkout(t);
  assert.equal(run('--target=w', '--', 'echo', 'installed').stdout, 'installed\n');
  const cp = execFileSync('sh', ['-c', 'command -v cp'], { encoding: 'utf8' }).trim();
  writeFileSync(join(base, 'worker-bin/cp'),
    `#!/bin/sh\ncase "$*" in *runs/large-1*) touch ${base}/held; while [ -e ${base}/hold ]; do sleep 0.1; done ;; esac\nexec ${cp} "$@"\n`, { mode: 0o755 });
  writeFileSync(join(base, 'hold'), '');
  const waiting = () => readdirSync(join(repo, '.git/direct-tests/answers-13/turn.large.-')).length;
  const copying = start('--worker', '--', 'sh', '-c', 'echo copied');
  t.after(() => copying.kill());
  const ended = new Promise(resolve => copying.stdout.on('data', chunk => resolve(String(chunk))));
  while (!existsSync(join(base, 'held'))) await sleep(50, null, { signal: t.signal });
  assert.equal(waiting(), 0, 'a run with a place has left the line');
  const other = start('--worker', '--', 'echo', 'other', 'a.test.js');
  t.after(() => other.kill());
  assert.equal(await Promise.race([new Promise(resolve => other.stdout.once('data', chunk => resolve(String(chunk)))), sleep(30_000, 'still waiting')]), 'other a.test.js\n');
  rmSync(join(base, 'hold'));
  assert.equal(await ended, 'copied\n');
});

test('a run shares the files it cannot write in place, and copies the sources only where its command writes into them', { skip }, t => {
  const { run, write } = checkout(t);
  write('packages/a/logo.png', 'picture');
  const count = 'stat -c %h packages/a/src/index.js packages/a/logo.png';
  const shared = (...command) => {
    const result = run('--target=w', '--', ...command);
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim().split('\n').map(links => Number(links) > 1);
  };
  const inShell = script => shared('sh', '-c', `vitest() { :; }; ${script}; ${count}`);
  assert.deepEqual(shared(...count.split(' ')), [true, true]);
  assert.deepEqual(inShell('X=1 vitest run >"$TMPDIR/log" 2>&1; rm -f "$TMPDIR/log"; vitest run src/build.test.js'), [true, true]);
  // A build gets the sources as read-only links: see the test of what a place keeps.
  assert.deepEqual(inShell(': generate:all; vitest run'), [true, true]);
  const place = script => run('--target=w', '--', 'sh', '-c', `vitest() { :; }; ${script}; pwd`).stdout.trim();
  for (const reads of ['set -eu; vitest run', 'node -e 1; vitest run', 'vitest run >new.txt']) assert.deepEqual(inShell(reads), [true, true], reads);
  write('scripts/check.mjs', '');
  assert.doesNotMatch(place('set -u; node scripts/check.mjs; vitest run <package.json'), /\.own$/, 'as without a shell');
  write('scripts/generate-all.mjs', '');
  assert.match(place('node scripts/generate-all.mjs; vitest run'), /\.own$/);
  for (const writes of ['vitest run; echo 1 >>packages/a/new.js', 'vitest run; cp packages/a/logo.png packages/a/new.png']) {
    assert.deepEqual(inShell(writes), [false, true], writes);
  }
});

test('a command that writes into a source file changes it for itself only', { skip }, async t => {
  const { base, run, start, write, worker } = checkout(t);
  write('a.test.js', `const fs = require('fs'); console.log('started');
    const wait = setInterval(() => { if (!fs.existsSync('${base}/go')) return; clearInterval(wait); console.log(require('./packages/a')); }, 50);\n`);
  const reading = start('--target=w', '--', 'node', 'a.test.js');
  t.after(() => reading.kill());
  let output = '';
  await new Promise(resolve => reading.stdout.on('data', chunk => { output += chunk; resolve(); }));
  const ended = new Promise(resolve => reading.once('close', resolve));
  const writing = run('--target=w', '--', 'sh', '-c', 'echo "module.exports = 1;" >> packages/a/src/index.js; node -p "require(\'./packages/a\')"');
  assert.equal(writing.stdout, '1\n', writing.stderr);
  writeFileSync(join(base, 'go'), '');
  await ended;
  assert.equal(output, 'started\ncommitted\n');
  // A test that writes into a source file reaches the kept one by its link. The next run gets the file as it was.
  let said = '';
  const show = () => { const next = run('--target=w', '--', 'node', '-p', 'require("./packages/a")', 'a.test.js'); said = next.stderr; return next.stdout; };
  assert.equal(show(), 'committed\n');
  write('b.test.js', 'require("fs").appendFileSync("packages/a/src/index.js", "module.exports = 2;"); console.log("written");');
  assert.equal(run('--target=w', '--', 'node', 'b.test.js').stdout, 'written\n');
  assert.equal(show(), 'committed\n');
  assert.match(said, /a run on this worker wrote into packages\/a\/src\/index\.js at \d{4}-\d\d-\d\dT[\d:.]+Z; runs beside it saw that/);
  show();
  assert.doesNotMatch(said, /wrote into/, 'said once');
});
