import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { sweepE2eRunLogs } from './evidenceRetention.mjs';

const now = Date.now();
const old = new Date(now - 49 * 60 * 60 * 1000);
function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'happier-evidence-retention-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const put = (name, time = old) => {
    const path = join(root, name);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, 'evidence');
    utimesSync(path, time, time);
    return path;
  };
  return { root, put };
}

test('48-hour run retention observes nested writes, keeps the boundary and never follows links', t => {
  const { root, put } = fixture(t);
  put('expired/out.log');
  put('active/out.log', new Date(now));
  put('boundary/out.log', new Date(now - 48 * 60 * 60 * 1000));
  for (const name of ['expired', 'active', 'boundary']) utimesSync(join(root, name), old, old);
  const external = join(root, 'outside');
  mkdirSync(external);
  symlinkSync(external, join(root, 'linked'), process.platform === 'win32' ? 'junction' : 'dir');
  const preview = sweepE2eRunLogs(root, { now, dryRun: true });
  assert.deepEqual(preview.removed, [join(root, 'expired')]);
  assert.ok(existsSync(join(root, 'expired/out.log')));
  const result = sweepE2eRunLogs(root, { now });
  assert.deepEqual(result.removed, preview.removed);
  assert.equal(existsSync(join(root, 'expired')), false);
  for (const name of ['active/out.log', 'boundary/out.log', 'linked']) assert.ok(existsSync(join(root, name)), name);
  assert.deepEqual(sweepE2eRunLogs(join(root, 'linked'), { now }).removed, []);
});

test('expired E2E runs retain databases and agent transcripts', t => {
  const { root, put } = fixture(t);
  const protectedPaths = [
    'with-db/data/state.sqlite-wal', 'with-db/data/state.sqlite',
    'with-postgres/data/PG_VERSION', 'with-transcript/home/.codex/sessions/rollout-1.jsonl',
    'with-session-log/logs/session.log',
  ];
  for (const path of [...protectedPaths, 'test-only/results.log']) {
    let directory = dirname(put(path));
    while (directory !== root) {
      utimesSync(directory, old, old);
      directory = dirname(directory);
    }
  }
  assert.deepEqual(sweepE2eRunLogs(root, { now, dryRun: true }).removed, [join(root, 'test-only')]);
  assert.deepEqual(sweepE2eRunLogs(root, { now }).removed, [join(root, 'test-only')]);
  for (const path of protectedPaths) assert.ok(existsSync(join(root, path)), path);
});

test('expired E2E runs can remove owned read-only tool directories', {
  skip: process.platform === 'win32' || process.getuid?.() === 0,
}, t => {
  const { root, put } = fixture(t);
  const tools = dirname(put('expired/tools/payload'));
  const run = dirname(tools);
  chmodSync(tools, 0o555);
  utimesSync(tools, old, old);
  utimesSync(run, old, old);
  try {
    assert.deepEqual(sweepE2eRunLogs(root, { now }).removed, [run]);
  } finally {
    if (existsSync(tools)) chmodSync(tools, 0o755);
  }
  assert.equal(existsSync(run), false);
});

test('the E2E operator command defaults to preview and applies only to its run log root', t => {
  const { root, put } = fixture(t);
  const screenshot = put('.project/tmp/old.png');
  const failureLog = put('.project/logs/e2e/old-run/failure.log');
  utimesSync(dirname(failureLog), old, old);
  const invoke = (...args) => {
    const result = spawnSync(process.execPath,
      [fileURLToPath(new URL('./evidenceRetention.mjs', import.meta.url)), `--repo=${root}`, ...args], { encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout);
  };
  const preview = invoke('--kind=e2e');
  assert.equal(preview.dryRun, true);
  assert.deepEqual(preview.removed, [dirname(failureLog)]);
  assert.ok(existsSync(failureLog));
  assert.deepEqual(invoke('--kind=e2e', '--apply').removed, preview.removed);
  assert.ok(existsSync(screenshot));
  assert.equal(existsSync(failureLog), false);
});
