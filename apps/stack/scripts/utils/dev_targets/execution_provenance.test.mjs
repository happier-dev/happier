// @happier-test-preparation source
import assert from 'node:assert/strict';
import fsPromises from 'node:fs/promises';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import {
  EXECUTION_PROVENANCE_SCHEMA_VERSION,
  appendExecutionProvenance,
} from './execution_provenance.mjs';

test('duration p99 uses successful completed records of the requested class without a fallback threshold', async t => {
  const { readExecutionDurationP99 } = await import('./execution_provenance.mjs');
  const root = await mkdtemp(join(tmpdir(), 'happier-duration-history-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  assert.equal(await readExecutionDurationP99(root, 'targeted-validation'), null);
  for (let durationMs = 1; durationMs <= 100; durationMs++) {
    await appendExecutionProvenance(root, { phase: 'completed', commandClass: 'targeted-validation', exitCode: 0, durationMs });
  }
  await appendExecutionProvenance(root, { phase: 'completed', commandClass: 'source-search', exitCode: 0, durationMs: 99999 });
  await appendExecutionProvenance(root, { phase: 'completed', commandClass: 'targeted-validation', exitCode: 1, durationMs: 99999 });
  await appendExecutionProvenance(root, { phase: 'completed', commandClass: 'targeted-validation', exitCode: 0, durationMs: 0 });
  assert.equal(await readExecutionDurationP99(root, 'targeted-validation'), 99);
  assert.equal(await readExecutionDurationP99(root, 'unknown-class'), null);
});

test('duration p99 is per worker: a slow worker projects its queue with its own run times', async t => {
  const { readExecutionDurationP99, readExecutionDurationMedianByTarget } = await import('./execution_provenance.mjs');
  const root = await mkdtemp(join(tmpdir(), 'happier-duration-target-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const durationMs of [50, 60, 70]) {
    await appendExecutionProvenance(root, { phase: 'completed', target: 'fast', commandClass: 'targeted-validation', exitCode: 0, durationMs: 1000, runMs: durationMs });
  }
  await appendExecutionProvenance(root, { phase: 'completed', target: 'slow', commandClass: 'targeted-validation', exitCode: 0, durationMs: 1000, runMs: 400 });
  assert.equal(await readExecutionDurationP99(root, 'targeted-validation', 'fast'), 70);
  assert.equal(await readExecutionDurationP99(root, 'targeted-validation', 'slow'), 400);
  // A worker without its own history uses the class history of every worker.
  assert.equal(await readExecutionDurationP99(root, 'targeted-validation', 'new'), 400);
  assert.equal(await readExecutionDurationP99(root, 'targeted-validation'), 400);
  assert.deepEqual(await readExecutionDurationMedianByTarget(root, 'targeted-validation'), { fast: 60, slow: 400 });
});

test('placement compares workers by their median run time, not a rare long tail', async t => {
  // 2026-12-14 19:17 UTC: nl3's full-validation p99 was 4,751,122 ms (median
  // 145,580) and nl1's 2,417,554 (median 33,012), so a 32-minute earlier start
  // on nl3 lost to nl1's 112-deep queue.
  const { readExecutionDurationMedianByTarget } = await import('./execution_provenance.mjs');
  const root = await mkdtemp(join(tmpdir(), 'happier-duration-median-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const runMs of [30_000, 30_000, 30_000, 4_800_000]) {
    await appendExecutionProvenance(root, { phase: 'completed', target: 'tail', commandClass: 'full-validation', exitCode: 0, durationMs: runMs, runMs });
  }
  assert.deepEqual(await readExecutionDurationMedianByTarget(root, 'full-validation'), { tail: 30_000 });
});

test('duration p99 remains available beyond the whole-file string boundary', async t => {
  const { readExecutionDurationP99 } = await import('./execution_provenance.mjs');
  const root = await mkdtemp(join(tmpdir(), 'happier-duration-stream-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const durationMs of [70, 700, 7]) {
    await appendExecutionProvenance(root, { phase: 'completed', commandClass: 'targeted-validation', exitCode: 0, durationMs });
  }
  const path = join(root, 'dev-target-command-load-native', 'provenance.jsonl');
  const readWholeFile = fsPromises.readFile;
  // The real ~1.9m-record development history throws this platform error.
  // Substitute only that filesystem boundary; streamed reads still use real bytes.
  t.mock.method(fsPromises, 'readFile', async (input, ...args) => {
    if (input === path) throw new RangeError('Invalid string length');
    return await readWholeFile(input, ...args);
  });
  syncBuiltinESMExports();
  try {
    assert.equal(await readExecutionDurationP99(root, 'targeted-validation'), 700);
  } finally {
    t.mock.restoreAll();
    syncBuiltinESMExports();
  }
});

test('duration lookup reads only one compact projection and never opens audit history', async t => {
  const { readExecutionDurationP99 } = await import('./execution_provenance.mjs');
  const root = await mkdtemp(join(tmpdir(), 'happier-duration-cost-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await appendExecutionProvenance(root, { phase: 'completed', commandClass: 'validation', exitCode: 0, durationMs: 70 });
  const history = join(root, 'dev-target-command-load-native', 'provenance.jsonl');
  // A directory fails both streaming and whole-file reads, without allocating a huge log.
  await rm(history);
  await mkdir(history);
  let reads = 0, bytes = 0;
  const original = fsPromises.readFile;
  t.mock.method(fsPromises, 'readFile', async (...args) => {
    assert.notEqual(String(args[0]), history, 'dispatch must never read audit history');
    const result = await original(...args); reads++; bytes += result.length; return result;
  });
  syncBuiltinESMExports();
  try {
    assert.equal(await readExecutionDurationP99(root, 'validation'), 70);
    assert.equal(reads, 1);
    assert.ok(bytes < 1024, 'one observation has a compact projection');
  } finally { t.mock.restoreAll(); syncBuiltinESMExports(); }
});

test('execution provenance preserves existing observations past the former rotation cap without command arguments', async (t) => {
  const stackBaseDir = await mkdtemp(join(tmpdir(), 'happier-execution-provenance-'));
  t.after(async () => rm(stackBaseDir, { recursive: true, force: true }));
  const path = join(stackBaseDir, 'dev-target-command-load-native', 'provenance.jsonl');
  await mkdir(join(stackBaseDir, 'dev-target-command-load-native'));
  const existing = JSON.stringify({ schemaVersion: 1, phase: 'completed', executionId: 'historical', target: 'x'.repeat(1024 * 1024) });
  await writeFile(path, `${existing}\n`);

  await appendExecutionProvenance(stackBaseDir, {
    phase: 'admitted',
    executionId: 'exec-12345678',
    timestamp: 123,
    target: 'linux',
    commandClass: 'targeted-validation',
    syncStatus: 'watching',
    syncSuccessfulCycles: 7,
    commandArgs: ['secret', '--token=value'],
  });

  const lines = (await readFile(path, 'utf8')).trim().split('\n');
  assert.ok(lines[0] === existing, 'the existing observation remains in the active log');
  const entry = JSON.parse(lines.at(-1));
  assert.deepEqual(entry, {
    schemaVersion: EXECUTION_PROVENANCE_SCHEMA_VERSION,
    phase: 'admitted',
    executionId: 'exec-12345678',
    timestamp: 123,
    target: 'linux',
    commandClass: 'targeted-validation',
    syncStatus: 'watching',
    syncSuccessfulCycles: 7,
  });
});

test('the audit log seals at the UTC day boundary, recent rows stay readable across the seal, and days past retention expire', async t => {
  const { readExecutionProvenanceSince } = await import('./execution_provenance.mjs');
  const root = await mkdtemp(join(tmpdir(), 'happier-provenance-rotation-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const directory = join(root, 'dev-target-command-load-native');
  const day = 86_400_000;
  const start = Date.UTC(2026, 10, 18);
  const admit = (timestamp, executionId) => appendExecutionProvenance(root,
    { phase: 'admitted', executionId, timestamp, target: 'nl3', commandClass: 'targeted-validation' });
  const reports = [];
  t.mock.method(process.stderr, 'write', chunk => { reports.push(String(chunk)); return true; });
  t.after(() => t.mock.restoreAll());
  const segments = async () => (await readdir(directory)).filter(name => name.startsWith('provenance')).sort();

  await admit(start + 10 * 3_600_000, 'morning');
  await admit(start + day - 60_000, 'late');
  assert.deepEqual(await segments(), ['provenance.jsonl'], 'rows of one UTC day share the active log');
  await admit(start + day + 60_000, 'after-midnight');
  assert.equal((await segments()).length, 2, 'the first row of a new day seals the previous active log');
  const active = (await readFile(join(directory, 'provenance.jsonl'), 'utf8')).trim().split('\n');
  assert.deepEqual(active.map(line => JSON.parse(line).executionId), ['after-midnight']);
  assert.deepEqual((await readExecutionProvenanceSince(directory, start + day - 3_600_000)).map(row => row.executionId),
    ['late', 'after-midnight'], 'a window that spans the seal reads the sealed segment too');
  assert.ok(reports.some(line => /sealed provenance\.\d{13}\.\d+\.jsonl/.test(line)), 'sealing is reported');

  // Every row of the first segment is now older than the retention window; the second still holds recent rows.
  await admit(start + 9 * day, 'next-week');
  assert.deepEqual((await readExecutionProvenanceSince(directory, 0)).map(row => row.executionId),
    ['after-midnight', 'next-week']);
  assert.equal((await segments()).length, 2);
  assert.ok(reports.some(line => /expired provenance\.\d{13}\.\d+\.jsonl/.test(line)), 'expiry is reported');
});
