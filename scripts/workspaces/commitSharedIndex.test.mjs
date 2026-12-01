import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import test from 'node:test';
import { syncPublishedIndex } from './commitSharedIndex.mjs';

function repository(t) {
  const root = mkdtempSync(join(tmpdir(), 'happier-index-publication-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const repo = join(root, 'repo');
  mkdirSync(repo);
  const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
  git('init', '-q');
  git('config', 'user.name', 'Fixture');
  git('config', 'user.email', 'fixture@example.invalid');
  git('commit', '--allow-empty', '-qm', 'base');
  const base = git('rev-parse', 'HEAD');
  writeFileSync(join(repo, 'new'), 'new\n');
  git('add', 'new');
  git('commit', '-qm', 'tip');
  const commit = git('rev-parse', 'HEAD');
  git('read-tree', base);
  return { root, repo, base, commit, git };
}

async function startPausedPublisher(t, { root, repo, base, commit }, phase = 'prepare') {
  const bin = join(root, 'bin');
  mkdirSync(bin);
  const realGit = execFileSync('which', ['git'], { encoding: 'utf8' }).trim();
  const marker = join(root, 'git.pid');
  const fixtureGit = join(bin, 'git');
  writeFileSync(fixtureGit, `#!/bin/sh
case "$INDEX_FIXTURE_PHASE:$*" in
  prepare:update-index" "*|publish:"rev-parse --verify HEAD")
    if [ ! -e "$INDEX_FIXTURE_PID" ] &&
       { [ "$INDEX_FIXTURE_PHASE" = prepare ] || [ -e .git/index.lock ]; }; then
      printf '%s %s\\n' "$$" "$PPID" > "$INDEX_FIXTURE_PID"
      read -r _ < "$INDEX_FIXTURE_PIPE"
    fi
    ;;
esac
exec "$REAL_GIT" "$@"
`, { mode: 0o755 });
  const pipe = join(root, 'gate');
  execFileSync('mkfifo', [pipe]);
  const moduleUrl = new URL('./commitSharedIndex.mjs', import.meta.url);
  const child = spawn(process.execPath, ['--input-type=module', '-e',
    `import { syncPublishedIndex } from ${JSON.stringify(moduleUrl.href)};
    await syncPublishedIndex(${JSON.stringify({ repo, base, commit })});`], {
    cwd: repo, env: { ...process.env, PATH: bin + delimiter + process.env.PATH, REAL_GIT: realGit,
      INDEX_FIXTURE_PID: marker, INDEX_FIXTURE_PIPE: pipe, INDEX_FIXTURE_PHASE: phase },
    stdio: ['ignore', 'inherit', 'inherit'],
  });
  let gitPid;
  t.after(() => {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    if (gitPid && isRunning(gitPid)) {
      try { process.kill(gitPid, 'SIGKILL'); }
      catch (error) { if (error.code !== 'ESRCH') throw error; }
    }
  });
  const exited = once(child, 'exit');
  while (!existsSync(marker) || !readFileSync(marker, 'utf8').trim()) {
    await new Promise(resolve => setTimeout(resolve, 20));
    t.signal.throwIfAborted();
    assert.equal(child.exitCode, null, 'publisher exited before index preparation');
  }
  const [pausedGit, ownerPid] = readFileSync(marker, 'utf8').trim().split(' ').map(Number);
  assert.ok(pausedGit > 0 && ownerPid > 0);
  gitPid = pausedGit;
  return { child, exited, gitPid, ownerPid, resume: () => writeFile(pipe, 'continue\n') };
}

function isRunning(pid) {
  // A terminated child can await reaping by init after its original parent dies.
  if (process.platform === 'linux') {
    try { return !readFileSync(`/proc/${pid}/stat`, 'utf8').split(') ').at(-1).startsWith('Z'); }
    catch (error) { if (error.code === 'ENOENT') return false; throw error; }
  }
  const stat = spawnSync('ps', ['-o', 'stat=', '-p', String(pid)], { encoding: 'utf8' });
  assert.ifError(stat.error);
  assert.ok(stat.status === 0 || stat.status === 1, stat.stderr);
  return stat.status === 0 && !stat.stdout.trim().startsWith('Z');
}

for (const phase of ['prepare', 'publish']) test(`killing the publisher during ${phase} stops Git and leaves no index lock`, {
  skip: process.platform === 'win32', timeout: 15_000,
}, async t => {
  const fixture = repository(t);
  const { child, exited, gitPid, ownerPid } = await startPausedPublisher(t, fixture, phase);
  const gitDir = join(fixture.repo, '.git');
  assert.equal(existsSync(join(gitDir, 'index.lock')), phase === 'publish');
  assert.equal(isRunning(gitPid), true);
  child.kill('SIGKILL');
  assert.deepEqual(await exited, [null, 'SIGKILL']);
  let state;
  const deadline = Date.now() + 3_000;
  do {
    state = {
      gitRunning: isRunning(gitPid),
      ownerRunning: isRunning(ownerPid),
      leftovers: readdirSync(gitDir).filter(name => name === 'index.lock' || name.startsWith('index.commit-writer-')),
    };
    if (!state.gitRunning && !state.ownerRunning && !state.leftovers.length) break;
    await new Promise(resolve => setTimeout(resolve, 20));
  } while (Date.now() < deadline);
  assert.deepEqual(state, { gitRunning: false, ownerRunning: false, leftovers: [] });
  assert.equal(fixture.git('ls-files', '--', 'new'), '');
  fixture.git('add', 'new');
});

test('terminating the index worker while it owns the shared lock cleans up before exit', {
  skip: process.platform === 'win32', timeout: 15_000,
}, async t => {
  const fixture = repository(t);
  const { exited, gitPid, ownerPid } = await startPausedPublisher(t, fixture, 'publish');
  const indexLock = join(fixture.repo, '.git', 'index.lock');
  assert.ok(existsSync(indexLock));
  process.kill(ownerPid, 'SIGTERM');
  assert.deepEqual(await exited, [1, null]);
  assert.equal(existsSync(indexLock), false);
  assert.equal(isRunning(gitPid), false);
  assert.deepEqual(readdirSync(join(fixture.repo, '.git')).filter(name => name.startsWith('index.commit-writer-')), []);
  fixture.git('add', 'new');
});

test('queued index publishers recover when the worker holding the Git lock is killed', {
  skip: process.platform === 'win32', timeout: 15_000,
}, async t => {
  const fixture = repository(t);
  const { repo, git } = fixture;
  const foreign = 'foreign stage';
  writeFileSync(join(repo, foreign), 'preserve this stage\n');
  git('add', '--', foreign);
  const stage = git('ls-files', '--stage', '--', foreign);
  const { exited, ownerPid } = await startPausedPublisher(t, fixture, 'publish');
  const lock = join(repo, '.git', 'index.lock');
  const interruptedInode = statSync(lock).ino;
  const queued = Promise.all([syncPublishedIndex(fixture), syncPublishedIndex(fixture)]);
  try {
    process.kill(ownerPid, 'SIGKILL');
    assert.deepEqual(await exited, [1, null]);
    assert.notEqual(statSync(lock, { throwIfNoEntry: false })?.ino, interruptedInode,
      'the dead worker still owns the Git lock');
  } finally {
    // Let the queued fixtures exit even when demonstrating the baseline failure.
    if (statSync(lock, { throwIfNoEntry: false })?.ino === interruptedInode) rmSync(lock);
    assert.deepEqual((await queued).sort(), [0, 1]);
  }
  assert.equal(existsSync(lock), false);
  assert.equal(git('ls-files', '--stage', '--', foreign), stage);
  assert.equal(git('ls-files', '--', 'new'), 'new');
});

test('worker cleanup preserves a lock owned by native Git', {
  skip: process.platform === 'win32', timeout: 15_000,
}, async t => {
  const fixture = repository(t);
  const { repo } = fixture;
  const { exited, ownerPid } = await startPausedPublisher(t, fixture, 'prepare');
  const lock = join(repo, '.git', 'index.lock');
  const gitWriter = spawn('git', ['update-index', '--index-info'], { cwd: repo });
  const gitExited = once(gitWriter, 'exit');
  t.after(() => {
    if (gitWriter.exitCode === null && gitWriter.signalCode === null) gitWriter.kill('SIGKILL');
  });
  while (!existsSync(lock)) {
    await new Promise(resolve => setTimeout(resolve, 20));
    t.signal.throwIfAborted();
    assert.equal(gitWriter.exitCode, null, 'native index writer exited before acquiring its lock');
  }
  const nativeInode = statSync(lock).ino;
  assert.equal(statSync(lock).size, 0);
  process.kill(ownerPid, 'SIGKILL');
  assert.deepEqual(await exited, [1, null]);
  assert.equal(statSync(lock).ino, nativeInode);
  gitWriter.stdin.end();
  assert.deepEqual(await gitExited, [0, null]);
  assert.equal(existsSync(lock), false);
});

test('publication preserves non-UTF-8 index path bytes', { skip: process.platform !== 'linux' }, async t => {
  const { repo, commit: base, git } = repository(t);
  git('read-tree', base);
  const name = Buffer.from([0x66, 0xff]);
  writeFileSync(Buffer.concat([Buffer.from(`${repo}/`), name]), 'binary name\n');
  git('add', '--all');
  git('commit', '-qm', 'binary name');
  const commit = git('rev-parse', 'HEAD');
  git('read-tree', base);

  assert.equal(await syncPublishedIndex({ repo, base, commit }), 1);
  assert.deepEqual(execFileSync('git', ['ls-files', '-z'], { cwd: repo }), Buffer.concat([name, Buffer.from('\0new\0')]));
});

test('staging that arrives during private preparation survives publication', {
  skip: process.platform === 'win32', timeout: 15_000,
}, async t => {
  const fixture = repository(t);
  const { repo, git } = fixture;
  const { exited, resume } = await startPausedPublisher(t, fixture);
  writeFileSync(join(repo, 'foreign'), 'concurrent staging\n');
  git('add', 'foreign');
  await resume();
  assert.deepEqual(await exited, [0, null]);
  assert.equal(git('show', ':foreign'), 'concurrent staging');
  assert.equal(git('show', ':new'), 'new');
});

test('genuinely staged changes survive index publication', async t => {
  const { repo, base, commit, git } = repository(t);
  writeFileSync(join(repo, 'new'), 'staged version\n');
  git('add', 'new');
  assert.equal(await syncPublishedIndex({ repo, base, commit }), 0);
  assert.equal(git('show', ':new'), 'staged version');
});

test('publication catches up a missing index entry after a later private commit without changing foreign staging', async t => {
  const { repo, commit: base, git } = repository(t);
  writeFileSync(join(repo, 'foreign'), 'foreign staged bytes\n');
  git('add', 'foreign');
  const foreign = git('ls-files', '--stage', '--', 'foreign');
  writeFileSync(join(repo, 'new'), 'later committed bytes\n');
  const env = { ...process.env, GIT_INDEX_FILE: join(repo, '.git', 'private-index') };
  const privateGit = (...args) => execFileSync('git', args, { cwd: repo, env, encoding: 'utf8' }).trim();
  privateGit('read-tree', base);
  privateGit('add', 'new');
  const tree = privateGit('write-tree');
  const commit = privateGit('commit-tree', tree, '-p', base, '-m', 'later private commit');
  git('update-ref', 'HEAD', commit, base);

  assert.equal(await syncPublishedIndex({ repo, base, commit }), 1);
  assert.equal(git('rev-parse', ':new'), git('rev-parse', 'HEAD:new'));
  assert.equal(git('ls-files', '--stage', '--', 'foreign'), foreign);
});

test('a missing entry with different disk bytes remains untouched', async t => {
  const { repo, commit: base, git } = repository(t);
  writeFileSync(join(repo, 'new'), 'later committed bytes\n');
  const blob = git('hash-object', '-w', '--', 'new');
  const env = { ...process.env, GIT_INDEX_FILE: join(repo, '.git', 'private-index') };
  const privateGit = (...args) => execFileSync('git', args, { cwd: repo, env, encoding: 'utf8' }).trim();
  privateGit('read-tree', base);
  privateGit('update-index', '--cacheinfo', `100644,${blob},new`);
  const commit = privateGit('commit-tree', privateGit('write-tree'), '-p', base, '-m', 'later');
  git('update-ref', 'HEAD', commit, base);
  writeFileSync(join(repo, 'new'), 'foreign disk bytes\n');
  assert.equal(await syncPublishedIndex({ repo, base, commit }), 0);
  assert.equal(git('ls-files', '--stage', '--', 'new'), '');
  assert.equal(readFileSync(join(repo, 'new'), 'utf8'), 'foreign disk bytes\n');
});
