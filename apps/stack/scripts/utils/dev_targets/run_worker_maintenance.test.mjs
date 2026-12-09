// @happier-test-preparation source-condition
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { lstat, mkdir, open, utimes, writeFile } from 'node:fs/promises';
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
    env: { ...process.env, HAPPIER_STACK_PM_CACHE_BASE_DIR: '', HAPPIER_STACK_CANONICAL_HOME_DIR: root,
      HAPPIER_STACK_STORAGE_DIR: path('stacks'), HAPPIER_HOME_DIR: path('cli'), TMPDIR: root },
    encoding: 'utf8',
  });

  assert.equal(result.status, 76, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout).typechecks.removed, [expiredResult]);
  await assert.rejects(lstat(expiredResult), { code: 'ENOENT' });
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
  git('init', '--quiet');
  await mkdir(dirname(board), { recursive: true });
  const date = fresh.toISOString().slice(0, 10);
  await writeFile(board, [
    `### ${date} 00:00 UTC — active → Ops (act) — CLAIM — Still running`,
    `### ${date} 00:01 UTC — Ops → perf-lane (act) — ASK — Profile still running`,
  ].join('\n'));
  const archived = path('.project/plans/2026-10-26-implementation/board-archive', `BOARD-before-${date}.md`);
  await mkdir(dirname(archived), { recursive: true });
  await writeFile(archived, `### ${yesterday.toISOString().slice(0, 10)} 00:01 UTC — Ops → archived-active (act) — ASK — Still running\n`);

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
    '.project/tmp/sessions-held/screenshot.png': 'capture',
    '.project/tmp/worktree-archive-1114/tree/source.tar.zst': 'unaudited archive',
    '.project/tmp/worktree-patches/screenshot.png': 'reserved root',
    '.project/tmp/parked/screenshot.png': 'reserved root',
    '.project/tmp/p03-perf-areas/P03-LEDGER.md': '- ledger-active | run_test | wip | check\nEvidence: captures/pointed.png\n',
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
    env: { ...process.env, HAPPIER_STACK_PM_CACHE_BASE_DIR: '', HAPPIER_STACK_CANONICAL_HOME_DIR: root,
      HAPPIER_STACK_STORAGE_DIR: path('stacks'), HAPPIER_HOME_DIR: path('cli'), TMPDIR: root },
    encoding: 'utf8',
  });
  assert.equal(result.status, 76, result.stderr);
  const removed = new Set([
    '.project/tmp/closed/dependencies/node_modules/pkg/output.js',
    '.project/tmp/closed/screenshot.png',
    '.project/tmp/p03-perf-areas/captures/other.png',
    '.happier/design-lab/closed-design/video.mp4',
    '.happier/qa/closed-qa/trace.zip',
  ]);
  for (const name of removed) await assert.rejects(lstat(path(name)), { code: 'ENOENT' }, name);
  for (const name of Object.keys(evidence)) {
    if (!removed.has(name)) assert.ok((await lstat(path(name))).isFile(), name);
  }
});
