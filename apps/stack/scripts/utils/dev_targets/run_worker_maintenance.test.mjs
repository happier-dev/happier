// @happier-test-preparation source-condition
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { lstat, mkdir, open, readdir, utimes, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createTempFixture } from '../../testkit/core/temp_fixture.mjs';

const sourceRuntime = fileURLToPath(new URL('../../../../../packages/cli-common/registerSourceRuntime.mjs', import.meta.url));
const maintenance = fileURLToPath(new URL('./run_worker_maintenance.mjs', import.meta.url));

test('scheduled maintenance applies tool-cache retention even when disk maintenance fails', async t => {
  const { root, path } = await createTempFixture(t);
  const expiredResult = path('cache', 'commit-typecheck', 'worker', 'results', 'expired');
  await mkdir(expiredResult, { recursive: true });
  const expired = new Date(Date.now() - 49 * 60 * 60 * 1000);
  await utimes(expiredResult, expired, expired);

  const result = spawnSync(process.execPath, ['--conditions=happier-source', '--import', sourceRuntime, maintenance], {
    cwd: root,
    env: { ...process.env, HOME: root, HAPPIER_STACK_PM_CACHE_BASE_DIR: '', HAPPIER_STACK_CANONICAL_HOME_DIR: root,
      HAPPIER_STACK_STORAGE_DIR: path('stacks'), HAPPIER_HOME_DIR: path('cli'), TMPDIR: root },
    encoding: 'utf8',
  });

  assert.equal(result.status, 76, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout).typechecks.removed, [expiredResult]);
  await assert.rejects(lstat(expiredResult), { code: 'ENOENT' });
});

test('scheduled worker maintenance retires cold tsx transforms and reports their allocated bytes', {
  skip: process.platform !== 'linux',
}, async t => {
  const { root, path } = await createTempFixture(t);
  const cache = path(`tsx-${process.geteuid()}`);
  const cold = path(`tsx-${process.geteuid()}`, `20000-${'a'.repeat(40)}`);
  const warm = path(`tsx-${process.geteuid()}`, `20000-${'b'.repeat(40)}`);
  await mkdir(cache);
  const allocated = spawnSync('fallocate', ['--length', '257MiB', cold], { encoding: 'utf8' });
  assert.equal(allocated.status, 0, allocated.error ?? allocated.stderr);
  const coldBytes = (await lstat(cold)).blocks * 512;
  assert.ok(coldBytes > 256 * 1024 ** 2);
  const old = new Date(Date.now() - 3 * 60 * 60 * 1000);
  await utimes(cold, old, old);
  await writeFile(warm, 'recent transform');

  const env = { ...process.env, HOME: root, HAPPIER_STACK_PM_CACHE_BASE_DIR: '', HAPPIER_STACK_CANONICAL_HOME_DIR: root,
    HAPPIER_STACK_STORAGE_DIR: path('stacks'), HAPPIER_HOME_DIR: path('cli'), TMPDIR: root };
  const result = spawnSync(process.execPath, ['--conditions=happier-source', '--import', sourceRuntime, maintenance], {
    cwd: root, env, encoding: 'utf8',
  });

  assert.equal(result.status, 76, result.stderr);
  await assert.rejects(lstat(cold), { code: 'ENOENT' });
  assert.ok((await lstat(warm)).isFile());
  const { readWorkerMaintenanceStatus } = await import('./worker_maintenance_record.mjs');
  assert.equal(readWorkerMaintenanceStatus({ env }).reclaimedBytes.tsxTransforms, coldBytes);
});

test('scheduled maintenance records reclaimed bytes and a visible failure; a stopped timer shows stale', async t => {
  const { root, path } = await createTempFixture(t);
  const env = { ...process.env, HOME: root, HAPPIER_STACK_PM_CACHE_BASE_DIR: '', HAPPIER_STACK_CANONICAL_HOME_DIR: root,
    HAPPIER_STACK_STORAGE_DIR: path('stacks'), HAPPIER_HOME_DIR: path('cli'), TMPDIR: root };
  const { readWorkerMaintenanceStatus } = await import('./worker_maintenance_record.mjs');
  assert.equal(readWorkerMaintenanceStatus({ env }).state, 'never');

  const result = spawnSync(process.execPath, ['--conditions=happier-source', '--import', sourceRuntime, maintenance], { cwd: root, env, encoding: 'utf8' });
  assert.notEqual(result.status, 0, 'an incomplete run fails its unit');

  const status = readWorkerMaintenanceStatus({ env });
  assert.equal(status.state, 'failed');
  assert.ok(status.failures.some(failure => failure.startsWith('disk: ') && failure.includes('worker cache owner unavailable')), JSON.stringify(status.failures));
  assert.ok(Number.isSafeInteger(status.reclaimedBytes.typechecks), JSON.stringify(status.reclaimedBytes));
  // Two missed daily runs outrank the last failure.
  const later = Date.parse(status.finishedAt) + 3 * 24 * 60 * 60 * 1000;
  assert.equal(readWorkerMaintenanceStatus({ env, now: later }).state, 'stale');
});

test('scheduled controller maintenance retires only inactive old evidence and preserves custody', {
  skip: process.platform !== 'linux',
}, async t => {
  const { root, path } = await createTempFixture(t);
  const old = new Date(Date.now() - 8 * 24 * 60 * 60 * 1000);
  const fresh = new Date();
  const yesterday = new Date(Date.now() - 24 * 60 * 60 * 1000);
  const board = path('.project/plans/2026-10-26-implementation/BOARD.md');
  const git = (...args) => {
    const result = spawnSync('git', args, { cwd: root, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
  };
  git('init', '--quiet', '--initial-branch=v0.3');
  await writeFile(path('.gitignore'), 'build/\n');
  await writeFile(path('source.txt'), 'landed source\n');
  git('add', '--', '.gitignore', 'source.txt');
  git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.test', 'commit', '--quiet', '-m', 'Fixture basis');
  const nested = '.project/tmp/mixed-worktrees';
  await mkdir(path(nested), { recursive: true });
  for (const tree of ['clean', 'dirty', 'unpublished']) {
    git('clone', '--quiet', '--no-hardlinks', root, path(nested, tree));
  }
  await writeFile(path(nested, 'dirty', 'source.txt'), 'unique local change\n');
  await writeFile(path(nested, 'unpublished', 'source.txt'), 'unique committed change\n');
  git('-C', path(nested, 'unpublished'), 'add', '--', 'source.txt');
  git('-C', path(nested, 'unpublished'), '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.test',
    'commit', '--quiet', '-m', 'Unpublished change');
  for (const file of await readdir(path(nested), { recursive: true })) await utimes(path(nested, file), old, old);
  await mkdir(dirname(board), { recursive: true });
  const date = fresh.toISOString().slice(0, 10);
  const outsideWindow = new Date(Date.now() - 73 * 60 * 60 * 1000).toISOString().slice(0, 16).replace('T', ' ');
  await writeFile(board, [
    `### ${date} 00:00 UTC — active → Ops (act) — CLAIM — Still running`,
    `### ${date} 00:01 UTC — perf-lane → mentioned-only (info) — CLAIM — Profile still running`,
    'Notes mention body-only and terminal-tracking.',
    `### ${outsideWindow} UTC — stale-sender → Ops (info) — CLAIM — Earlier activity`,
  ].join('\n'));
  const archived = path('.project/plans/2026-10-26-implementation/board-archive', `BOARD-before-${date}.md`);
  await mkdir(dirname(archived), { recursive: true });
  await writeFile(archived, `### ${yesterday.toISOString().slice(0, 10)} 00:01 UTC — archived-active → Ops (act) — ASK — Still running\n`);
  await writeFile(path('.project/plans/2026-10-26-implementation/TRACKING.md'), [
    '| Lane | Run | Status | Notes |',
    '|---|---|---|---|',
    '| open-tracking | run_test | ready for handoff | No recent board post |',
    '| terminal-tracking | run_test | **SUPERSEDED** | pending follow-up in another lane |',
  ].join('\n'));

  const evidence = {
    '.project/tmp/closed/REPORT.md': 'DONE\n',
    '.project/tmp/closed/dependencies/node_modules/pkg/output.js': 'generated',
    '.project/tmp/closed/screenshot.png': 'capture',
    '.project/tmp/closed/result.json': '{}',
    '.project/tmp/closed/change.PATCH': 'unique work',
    '.project/tmp/closed/change.diff': 'unique work',
    '.project/tmp/closed/change.bundle': 'unique work',
    '.project/tmp/closed/.msg': 'commit message',
    '.project/tmp/closed/snapshot.sqlite': 'excluded database',
    '.project/tmp/active/REPORT.md': 'DONE\n',
    '.project/tmp/active/screenshot.png': 'capture',
    '.project/tmp/archived-active/REPORT.md': 'DONE\n',
    '.project/tmp/archived-active/screenshot.png': 'capture',
    '.project/tmp/mentioned-only/REPORT.md': 'DONE\n',
    '.project/tmp/mentioned-only/screenshot.png': 'capture',
    '.project/tmp/body-only/REPORT.md': 'DONE\n',
    '.project/tmp/body-only/screenshot.png': 'capture',
    '.project/tmp/stale-sender/REPORT.md': 'DONE\n',
    '.project/tmp/stale-sender/screenshot.png': 'capture',
    '.project/tmp/open-tracking/REPORT.md': 'DONE\n',
    '.project/tmp/open-tracking/screenshot.png': 'capture',
    '.project/tmp/terminal-tracking/screenshot.png': 'capture',
    '.project/tmp/history-lane/screenshot.png': 'capture',
    '.project/tmp/fresh/REPORT.md': 'DONE\n',
    '.project/tmp/fresh/screenshot.png': 'capture',
    '.project/tmp/fresh/recent.json': '{}',
    '.project/tmp/ledger-active/REPORT.md': 'DONE\n',
    '.project/tmp/ledger-active/screenshot.png': 'capture',
    '.project/tmp/unknown/screenshot.png': 'capture',
    '.project/tmp/held/REPORT.md': 'DONE\n',
    '.project/tmp/held/screenshot.png': 'capture',
    '.project/tmp/sessions-held/REPORT.md': 'DONE\n',
    '.project/tmp/sessions-held/opaque/turn.jsonl': 'transcript boundary',
    '.project/tmp/sessions-held/opaque/nearby.png': 'ordinary capture',
    '.project/tmp/sessions-held/sessions/internal.png': 'session attachment',
    '.project/tmp/sessions-held/.codex/internal.png': 'agent state',
    '.project/tmp/sessions-held/screenshot.png': 'capture',
    [`${nested}/clean/build/video.mp4`]: 'landed generated output',
    [`${nested}/dirty/build/video.mp4`]: 'uncommitted tree output',
    [`${nested}/unpublished/build/video.mp4`]: 'unpublished tree output',
    [`${nested}/outside.png`]: 'capture beside worktrees',
    '.project/tmp/worktree-archive-1114/tree/source.tar.zst': 'unaudited archive',
    '.project/tmp/worktree-patches/screenshot.png': 'reserved root',
    '.project/tmp/parked/screenshot.png': 'reserved root',
    '.project/tmp/p03-perf-areas/P03-LEDGER.md': [
      '## Live lanes',
      '- ledger-active | run_test | wip | check',
      '## History (done)',
      '- history-lane | run_test | DONE | follow-up owed from a different lane',
      'Evidence: captures/pointed.png',
    ].join('\n'),
    '.project/tmp/p03-perf-areas/DISK-RECLAIM-OLD.png': 'reclaim list',
    '.project/tmp/p03-perf-areas/captures/pointed.png': 'referenced capture',
    '.project/tmp/p03-perf-areas/captures/other.png': 'expired capture',
    '.project/tmp/p03-perf-areas/captures/new.png': 'new capture',
    '.project/tmp/p03-perf-areas/perf-lane-profile.cpuprofile': 'active lane capture',
    '.happier/design-lab/closed-design/REPORT.md': 'DONE\n',
    '.happier/design-lab/closed-design/video.mp4': 'capture',
    '.happier/design-lab/closed-design/source.png': 'tracked source',
    '.happier/qa/closed-qa/REPORT.md': 'DONE\n',
    '.happier/qa/closed-qa/trace.zip': 'capture',
    '.happier/uploads/screenshot.png': 'server data',
  };
  const directories = new Set();
  for (const [name, content] of Object.entries(evidence)) {
    const file = path(name);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, content);
    await utimes(file, old, name.endsWith('/recent.json') || name.endsWith('/new.png') ? yesterday : old);
    for (let dir = dirname(file); dir !== root; dir = dirname(dir)) directories.add(dir);
  }
  for (const dir of directories) await utimes(dir, old, old);
  git('add', '--', '.happier/design-lab/closed-design/source.png');
  const held = await open(path('.project/tmp/held/screenshot.png'), 'r');
  t.after(() => held.close());

  const result = spawnSync(process.execPath, ['--conditions=happier-source', '--import', sourceRuntime, maintenance], {
    cwd: root,
    env: { ...process.env, HOME: root, HAPPIER_STACK_PM_CACHE_BASE_DIR: '', HAPPIER_STACK_CANONICAL_HOME_DIR: root,
      HAPPIER_STACK_STORAGE_DIR: path('stacks'), HAPPIER_HOME_DIR: path('cli'), TMPDIR: root },
    encoding: 'utf8',
  });
  assert.equal(result.status, 76, result.stderr);
  const removed = new Set([
    '.project/tmp/closed/dependencies/node_modules/pkg/output.js',
    '.project/tmp/closed/screenshot.png',
    '.project/tmp/mentioned-only/screenshot.png',
    '.project/tmp/body-only/screenshot.png',
    '.project/tmp/stale-sender/screenshot.png',
    '.project/tmp/terminal-tracking/screenshot.png',
    '.project/tmp/history-lane/screenshot.png',
    '.project/tmp/unknown/screenshot.png',
    '.project/tmp/sessions-held/opaque/nearby.png',
    '.project/tmp/sessions-held/screenshot.png',
    `${nested}/clean/build/video.mp4`,
    `${nested}/outside.png`,
    '.project/tmp/p03-perf-areas/captures/other.png',
    '.happier/design-lab/closed-design/video.mp4',
    '.happier/qa/closed-qa/trace.zip',
  ]);
  for (const name of removed) await assert.rejects(lstat(path(name)), { code: 'ENOENT' }, name);
  for (const name of Object.keys(evidence)) {
    if (!removed.has(name)) assert.ok((await lstat(path(name))).isFile(), name);
  }
});
