// @happier-test-preparation source
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { lstat, mkdir, mkdtemp, readFile, rm, utimes, writeFile } from 'node:fs/promises';
import { devNull, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { BOARD_PATH, readBoardEntries } from '../board/postBoardEntry.mjs';
import { runLaneWorktreeCommand } from './laneWorktree.mjs';
import { CONTROLLER_DISK_FLOOR_BYTES as floor } from './commitGateDiskFloor.mjs';
import { postCommitGateDiskAdvisory } from './commitGateDiskAdvisory.mjs';

test('rolling disk advisory publishes ranked producer usage before the refusal floor', { skip: process.platform !== 'linux' }, async t => {
  const repo = await mkdtemp(join(tmpdir(), 'disk-advisory-test-'));
  t.after(() => rm(repo, { recursive: true, force: true }));
  const board = join(repo, BOARD_PATH);
  await mkdir(dirname(board), { recursive: true });
  await writeFile(board, '');
  const scans = [];
  let availableBytes = floor * 2;
  const options = {
    repo,
    home: repo,
    env: { TMPDIR: repo },
    now: new Date('2026-12-06T17:00:00Z'),
    observe: () => ({ device: 'fixture', availableBytes }),
    measure: async (name, path) => {
      scans.push(path);
      if (name === 'source-bundles') throw new Error('test disk scan timeout');
      return name === 'commit-typecheck' ? 100 : 10;
    },
  };
  await postCommitGateDiskAdvisory(options);
  assert.deepEqual(scans, []);
  availableBytes -= 1;
  await postCommitGateDiskAdvisory(options);
  const post = await readFile(board, 'utf8');
  assert.match(post, /Controller commit disk headroom is low/u);
  assert.match(post, /commit-typecheck: 100 bytes/u);
  assert.match(post, /project-scratch: 10 bytes/u);
  assert.match(post, /git-packs: 10 bytes/u);
  assert.match(post, /source-bundles: unavailable/u);
  assert.ok(post.indexOf('commit-typecheck: 100') < post.indexOf('workspace-package-output: 10'));
  const scanned = scans.length;
  await postCommitGateDiskAdvisory(options);
  assert.equal(scans.length, scanned);
  assert.equal(await readFile(board, 'utf8'), post);
});

test('disk advisory measures the configured gate cache on the scratch filesystem', {
  skip: process.platform !== 'linux',
}, async t => {
  const repo = await mkdtemp(join(tmpdir(), 'disk-advisory-scan-'));
  t.after(() => rm(repo, { recursive: true, force: true }));
  const board = join(repo, BOARD_PATH);
  const gate = join(repo, 'configured-gate-cache');
  await mkdir(dirname(board), { recursive: true });
  await mkdir(gate);
  await writeFile(board, '');
  const payload = join(gate, 'result');
  await writeFile(payload, Buffer.alloc(65536));
  const stats = await lstat(payload);
  const observe = () => ({ device: String(stats.dev), availableBytes: floor - 1 });
  await postCommitGateDiskAdvisory({
    repo,
    home: repo,
    env: { TMPDIR: repo, P03_GATE_CACHE: gate },
    observe,
    writerSampling: { procRoot: repo, pause: async () => {} },
  });
  const result = await readFile(board, 'utf8');
  const bytes = Number(/p03-commit-gate: (\d+) bytes/u.exec(result)?.[1]);
  assert.ok(bytes >= stats.blocks * 512, result);
  assert.match(result, /source-bundles: unavailable \(ENOENT\)/u);
});

test('daily disk growth compares measured allocations only on the same device even as headroom increases', {
  skip: process.platform !== 'linux',
}, async t => {
  const repo = await mkdtemp(join(tmpdir(), 'disk-advisory-growth-'));
  t.after(() => rm(repo, { recursive: true, force: true }));
  const board = join(repo, BOARD_PATH);
  await mkdir(dirname(board), { recursive: true });
  await writeFile(board, '');
  const report = async (day, device, allocations, gate = 'first') => {
    await postCommitGateDiskAdvisory({
      repo, home: repo, env: { TMPDIR: repo, P03_GATE_CACHE: join(repo, gate) },
      now: new Date(`2026-12-${day}T17:00:00Z`),
      observe: () => ({ device, availableBytes: floor - 100 + day }),
      writerSampling: { procRoot: repo, pause: async () => {} },
      measure: async producer => {
        if (!(producer in allocations)) throw new Error('test disk scan timeout');
        return allocations[producer];
      },
    });
    return readBoardEntries(await readFile(board, 'utf8'))[0].body.join('\n');
  };
  await report(10, 'first', { dependencies: 500, 'git-packs': 0, 'project-scratch': 10, 'source-bundles': 40 });
  const next = await report(11, 'first', { dependencies: 400, 'git-packs': 25, 'project-scratch': 80, 'dev-targets': 30 });
  assert.match(next, /since 2026-12-10 17:00 UTC/u);
  assert.deepEqual(next.match(/[\w-]+: [+-]\d+ bytes/gu), [
    'project-scratch: +70 bytes', 'git-packs: +25 bytes', 'dependencies: -100 bytes',
  ]);
  assert.match(next, /source-bundles: unavailable/u);
  const other = await report(12, 'second', { dependencies: 1000, 'p03-commit-gate': 65536 });
  assert.doesNotMatch(other, /dependencies: [+-]\d+ bytes/u);
  const switched = await report(13, 'second', { dependencies: 1100, 'p03-commit-gate': 0 }, 'different');
  assert.match(switched, /dependencies: \+100 bytes/u);
  assert.doesNotMatch(switched, /p03-commit-gate: [+-]\d+ bytes/u);
});

test('disk advisory identifies a linked worktree by path and directory age', {
  skip: process.platform !== 'linux',
}, async t => {
  const repo = await mkdtemp(join(tmpdir(), 'disk-advisory-worktree-'));
  t.after(() => rm(repo, { recursive: true, force: true }));
  const env = {
    PATH: process.env.PATH,
    TMPDIR: repo,
    GIT_CONFIG_GLOBAL: devNull,
    GIT_CONFIG_NOSYSTEM: '1',
  };
  const git = (...args) => execFileSync('git', args, { cwd: repo, env, stdio: 'pipe' });
  git('init', '-q');
  git('-c', 'user.name=Disk Fixture', '-c', 'user.email=disk-fixture@example.invalid',
    'commit', '-qm', 'fixture', '--allow-empty');
  const lane = join(repo, 'private lane with spaces');
  git('worktree', 'add', '-q', '--detach', lane);
  const now = new Date();
  const old = new Date(now.getTime() - 181 * 60 * 1000);
  await utimes(lane, old, old);
  const board = join(repo, BOARD_PATH);
  await mkdir(dirname(board), { recursive: true });
  await writeFile(board, '');
  await postCommitGateDiskAdvisory({
    repo,
    home: repo,
    env,
    now,
    observe: () => ({ device: 'fixture', availableBytes: floor - 1 }),
    measure: async () => 0,
  });

  const post = await readFile(board, 'utf8');
  assert.match(post, /1 linked worktree/u);
  assert.ok(post.includes(`- ${JSON.stringify(lane)} (directory mtime age 3 h)`), post);
});

async function createLaneRegistryFixture(t) {
  const parent = await mkdtemp(join(tmpdir(), 'disk-advisory-lanes-'));
  const originalPath = process.env.PATH;
  t.after(async () => {
    process.env.PATH = originalPath;
    await rm(parent, { recursive: true, force: true });
  });
  const repo = join(parent, 'repo');
  const bin = join(parent, 'bin');
  await Promise.all([mkdir(repo), mkdir(bin)]);
  // The advisory needs an idle lane. The lane owner's tests exercise real open handles.
  await Promise.all([
    writeFile(join(bin, 'lsof'), '#!/bin/sh\nexit 1\n', { mode: 0o755 }),
    writeFile(join(bin, 'sudo'), '#!/bin/sh\n[ "$1 $2 $3" = "-n -- lsof" ] || exit 2\nshift 2\nexec "$@"\n', { mode: 0o755 }),
  ]);
  process.env.PATH = `${bin}:${originalPath}`;
  const env = { PATH: originalPath, TMPDIR: repo, GIT_CONFIG_GLOBAL: devNull, GIT_CONFIG_NOSYSTEM: '1' };
  const git = (...args) => execFileSync('git', args, { cwd: repo, env, stdio: 'pipe' });
  git('init', '-q');
  git('-c', 'user.name=Disk Fixture', '-c', 'user.email=disk-fixture@example.invalid', 'commit', '-qm', 'fixture', '--allow-empty');
  return { repo, env, git };
}

test('continuing disk pressure processes an explicit release after the daily warning', {
  skip: process.platform !== 'linux',
}, async t => {
  const { repo, env } = await createLaneRegistryFixture(t);
  const observe = () => ({ device: 'fixture', availableBytes: floor - 1 });
  const lane = await runLaneWorktreeCommand({ args: ['create', 'P03-DISK-FIXTURE'], repo, env, observe, write() {} });
  const board = join(repo, BOARD_PATH);
  await mkdir(dirname(board), { recursive: true });
  await writeFile(board, '');
  const options = { repo, home: repo, env, now: new Date(), observe, measure: async () => 0 };

  await postCommitGateDiskAdvisory(options);
  assert.match(await readFile(board, 'utf8'), /P03-DISK-FIXTURE.*registered/u);
  await lstat(lane.path);
  await runLaneWorktreeCommand({ args: ['release', lane.path], repo, env, write() {}, isInUse: async () => true });
  await postCommitGateDiskAdvisory(options);

  const post = await readFile(board, 'utf8');
  await assert.rejects(lstat(lane.path), { code: 'ENOENT' });
  assert.equal(post.match(/Controller commit disk headroom is low/gu)?.length, 1);
  assert.match(post, /Released P03 worktrees reclaimed/u);
  assert.match(post, /P03-DISK-FIXTURE.*[0-9]+ bytes.*archived/u);
});


test('healthy disk advisories sweep released lanes even without a board', {
  skip: process.platform !== 'linux',
}, async t => {
  const { repo, env, git } = await createLaneRegistryFixture(t);
  const observe = () => ({ device: 'fixture', availableBytes: 80 * 1024 ** 3 });
  const run = (...args) => runLaneWorktreeCommand({ args, repo, env, observe, write() {}, isInUse: async () => true });
  const board = join(repo, BOARD_PATH);
  await mkdir(dirname(board), { recursive: true });
  await writeFile(board, '');
  const arbitrary = join(repo, 'unregistered');
  git('worktree', 'add', '--detach', arbitrary);
  for (const withBoard of [true, false]) {
    if (!withBoard) await rm(board);
    const lane = await run('create', `P03-HEALTHY-${withBoard}`);
    await run('release', lane.path);
    await postCommitGateDiskAdvisory({ repo, home: repo, env,
      observe,
      measure: async () => { throw new Error('healthy disk must not scan producer sizes'); },
      writerSampling: { procRoot: repo, pause: async () => {} },
    });
    await assert.rejects(lstat(lane.path), { code: 'ENOENT' });
    await lstat(arbitrary);
  }
});
