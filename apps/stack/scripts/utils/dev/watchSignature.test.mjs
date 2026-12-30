import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { mkdtemp, mkdir, rename, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import {
  createWatchSourceObserver,
  isDevRuntimeReloadIgnoredPath,
  readDevReloadWatchChangeSignature,
  readDevReloadWatchChangeSignatureAsync,
} from './watchSignature.mjs';
import { createTempFixture } from '../../testkit/core/temp_fixture.mjs';

test('native source observations invalidate retained content on a coarse filesystem clock', async (t) => {
  const fixture = await createTempFixture(t, { prefix: 'hstack-native-source-digest-' });
  const sourceDir = fixture.path('src');
  const nestedDir = join(sourceDir, 'nested');
  const source = join(nestedDir, 'index.ts');
  await mkdir(nestedDir, { recursive: true });
  await writeFile(source, 'export const value = 0;');
  const admittedStat = await fs.lstat(source, { bigint: true });
  const originalLstat = fs.lstat;
  // Only the OS metadata boundary is substituted; file writes and digests are real.
  t.mock.method(fs, 'lstat', async (...args) => args[0] === source ? admittedStat : originalLstat(...args));
  syncBuiltinESMExports();
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
  const observer = createWatchSourceObserver([sourceDir]);
  t.after(() => observer.close());
  let before = await readDevReloadWatchChangeSignatureAsync([sourceDir]);
  for (const [index, event] of [
    { eventType: 'change', watchPath: nestedDir, filename: 'index.ts' },
    { eventType: 'rename', watchPath: sourceDir, filename: 'nested' },
    { eventType: 'change', watchPath: sourceDir, filename: null },
    { eventType: 'recrawl' },
  ].entries()) {
    await writeFile(source, `export const value = ${index + 1};`);
    observer.observe(event);
    const after = await readDevReloadWatchChangeSignatureAsync([sourceDir]);
    assert.notEqual(after, before, `${event.eventType}/${event.filename ?? 'unknown'} must expose changed content`);
    observer.observe(event);
    assert.equal(await readDevReloadWatchChangeSignatureAsync([sourceDir]), after,
      'unchanged content must not cause a false source transition');
    before = after;
  }
});

test('runtime reload ignore matching is separator-safe and limited to canonical test and scratch conventions', () => {
  for (const path of [
    '/repo/packages/protocol/scripts/.schema-library-scratch-3wdouQ/schema.ts',
    'C:\\repo\\packages\\protocol\\scripts\\.schema-library-scratch-3wdouQ\\schema.ts',
    '/repo/packages/protocol/.tmp/generated.ts',
    '/repo/apps/cli/src/testkit/fs/tempDir.ts',
    'C:\\repo\\apps\\cli\\src\\testkit\\fs\\tempDir.ts',
    '/repo/apps/cli/src/agent/tools/trace/testEvents.testkit.ts',
    '/repo/apps/cli/src/vitestSetup.ts',
  ]) {
    assert.equal(isDevRuntimeReloadIgnoredPath(path), true, path);
  }

  for (const path of [
    '/repo/packages/protocol/src/scratch/runtime.ts',
    '/repo/packages/protocol/src/.temporaryRuntime.ts',
    '/repo/apps/cli/src/testkitRuntime.ts',
    '/repo/apps/cli/src/agent/tools/trace/testEvents.testkitConfig.ts',
    '/repo/apps/cli/src/runtime-testkit.ts',
    '/repo/apps/cli/src/runtime_testkit.ts',
    '/repo/apps/cli/src/vitestSetupRuntime.ts',
    '/repo/apps/cli/src/runtime.ts',
  ]) {
    assert.equal(isDevRuntimeReloadIgnoredPath(path), false, path);
  }
});

test('readDevReloadWatchChangeSignature changes when a watched file changes', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'hstack-dev-watch-signature-'));
  t.after(async () => {
    await rm(root, { recursive: true, force: true });
  });

  const srcDir = join(root, 'src');
  const watchedFile = join(srcDir, 'index.ts');
  await mkdir(srcDir, { recursive: true });
  await writeFile(watchedFile, 'export const value = 1;\n', 'utf-8');

  const before = readDevReloadWatchChangeSignature([srcDir]);
  await writeFile(watchedFile, 'export const value = 12345;\n', 'utf-8');
  const after = readDevReloadWatchChangeSignature([srcDir]);

  assert.equal(typeof before, 'string');
  assert.equal(typeof after, 'string');
  assert.notEqual(after, before);
});

test('readDevReloadWatchChangeSignature returns null when no path is observable', () => {
  const signature = readDevReloadWatchChangeSignature(['/tmp/hstack-missing-watch-path-for-test']);
  assert.equal(signature, null);
});

test('readDevReloadWatchChangeSignatureAsync returns null when no path is observable', async () => {
  const signature = await readDevReloadWatchChangeSignatureAsync(['/tmp/hstack-missing-watch-path-for-async-test']);
  assert.equal(signature, null);
});

test('readDevReloadWatchChangeSignatureAsync preserves the deterministic change contract', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'hstack-dev-watch-signature-async-'));
  t.after(async () => {
    await rm(root, { recursive: true, force: true });
  });

  const srcDir = join(root, 'src');
  const watchedFile = join(srcDir, 'index.ts');
  await mkdir(srcDir, { recursive: true });
  await writeFile(watchedFile, 'export const value = 1;\n', 'utf-8');

  const synchronousBefore = readDevReloadWatchChangeSignature([srcDir]);
  const before = await readDevReloadWatchChangeSignatureAsync([srcDir]);
  await writeFile(watchedFile, 'export const value = 12345;\n', 'utf-8');
  const after = await readDevReloadWatchChangeSignatureAsync([srcDir]);

  assert.equal(typeof before, 'string');
  assert.equal(typeof after, 'string');
  assert.equal(before, synchronousBefore, 'async polling must not cause a false startup reload');
  assert.notEqual(after, before);
});

test('sync and async signatures ignore test-only inputs while retaining neighboring runtime files', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'hstack-dev-watch-signature-runtime-inputs-'));
  t.after(async () => {
    await rm(root, { recursive: true, force: true });
  });

  const sourceDir = join(root, 'sources');
  const runtimeFile = join(sourceDir, 'runtime.ts');
  await mkdir(sourceDir, { recursive: true });
  await writeFile(runtimeFile, 'export const runtime = 1;\n', 'utf-8');
  const beforeSync = readDevReloadWatchChangeSignature([sourceDir]);
  const beforeAsync = await readDevReloadWatchChangeSignatureAsync([sourceDir]);

  await writeFile(join(sourceDir, 'session.spec.ts'), 'export const spec = 1;\n', 'utf-8');
  await writeFile(join(sourceDir, 'session.testkit.ts'), 'export const fixture = 1;\n', 'utf-8');
  await writeFile(join(sourceDir, 'vitestSetup.ts'), 'export const setup = 1;\n', 'utf-8');
  await mkdir(join(sourceDir, 'tests'), { recursive: true });
  await writeFile(join(sourceDir, 'tests', 'fixture.ts'), 'export const fixture = 2;\n', 'utf-8');
  await mkdir(join(sourceDir, '.schema-library-scratch-example'), { recursive: true });
  await writeFile(join(sourceDir, '.schema-library-scratch-example', 'generated.ts'), 'scratch\n');

  assert.equal(readDevReloadWatchChangeSignature([sourceDir]), beforeSync);
  assert.equal(await readDevReloadWatchChangeSignatureAsync([sourceDir]), beforeAsync);

  await writeFile(runtimeFile, 'export const runtime = 2;\n', 'utf-8');
  assert.notEqual(readDevReloadWatchChangeSignature([sourceDir]), beforeSync);
  assert.notEqual(await readDevReloadWatchChangeSignatureAsync([sourceDir]), beforeAsync);
});

test('sync and async signatures distinguish same-size edits within one millisecond', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'hstack-dev-watch-signature-nanoseconds-'));
  t.after(async () => {
    await rm(root, { recursive: true, force: true });
  });

  const watchedFile = join(root, 'runtime.ts');
  await writeFile(watchedFile, 'export const value = 1;\n', 'utf-8');
  await utimes(watchedFile, 1, 1.0001);
  const beforeSync = readDevReloadWatchChangeSignature([root]);
  const beforeAsync = await readDevReloadWatchChangeSignatureAsync([root]);

  await writeFile(watchedFile, 'export const value = 2;\n', 'utf-8');
  await utimes(watchedFile, 1, 1.0008);
  const afterSync = readDevReloadWatchChangeSignature([root]);
  const afterAsync = await readDevReloadWatchChangeSignatureAsync([root]);

  assert.equal(beforeSync, beforeAsync);
  assert.equal(afterSync, afterAsync);
  assert.notEqual(afterSync, beforeSync);
});

test('sync and async signatures detect a same-size replacement whose mtime is preserved', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'hstack-dev-watch-signature-preserved-mtime-'));
  t.after(async () => {
    await rm(root, { recursive: true, force: true });
  });

  const watchedFile = join(root, 'runtime.ts');
  await writeFile(watchedFile, 'export const value = 1;\n', 'utf-8');
  await utimes(watchedFile, 1, 1);
  const beforeStat = await stat(watchedFile, { bigint: true });
  const beforeSync = readDevReloadWatchChangeSignature([root]);
  const beforeAsync = await readDevReloadWatchChangeSignatureAsync([root]);

  const replacement = join(root, 'replacement.ts');
  await writeFile(replacement, 'export const value = 2;\n', 'utf-8');
  await utimes(replacement, 1, 1);
  await rename(replacement, watchedFile);
  let afterStat = await stat(watchedFile, { bigint: true });
  // Establish the changed-ctime fixture even on filesystems whose timestamp
  // tick spans several awaited operations; keep mtime fixed throughout.
  while (afterStat.ctimeNs === beforeStat.ctimeNs) {
    await new Promise((resolve) => setImmediate(resolve));
    await utimes(watchedFile, 1, 1);
    afterStat = await stat(watchedFile, { bigint: true });
  }
  const afterSync = readDevReloadWatchChangeSignature([root]);
  const afterAsync = await readDevReloadWatchChangeSignatureAsync([root]);

  assert.equal(afterStat.size, beforeStat.size);
  assert.equal(afterStat.mtimeNs, beforeStat.mtimeNs);
  assert.notEqual(afterStat.ino, beforeStat.ino);
  assert.equal(beforeSync, beforeAsync);
  assert.equal(afterSync, afterAsync);
  assert.notEqual(afterSync, beforeSync);
});

test('sync and async signatures ignore an identical replacement with different filesystem metadata', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'hstack-dev-watch-signature-identical-replacement-'));
  t.after(async () => {
    await rm(root, { recursive: true, force: true });
  });

  const watchedFile = join(root, 'generated.ts');
  const content = 'export const generated = true;\n';
  await writeFile(watchedFile, content, 'utf-8');
  await utimes(watchedFile, 1, 1);
  const beforeStat = await stat(watchedFile, { bigint: true });
  const beforeSync = readDevReloadWatchChangeSignature([root]);
  const beforeAsync = await readDevReloadWatchChangeSignatureAsync([root]);

  await writeFile(watchedFile, content, 'utf-8');
  // Exercise a known metadata change rather than assuming the filesystem clock
  // advances between two writes in the same timestamp tick.
  await utimes(watchedFile, 2, 2);
  const afterStat = await stat(watchedFile, { bigint: true });
  const afterSync = readDevReloadWatchChangeSignature([root]);
  const afterAsync = await readDevReloadWatchChangeSignatureAsync([root]);

  assert.notEqual(afterStat.mtimeNs, beforeStat.mtimeNs);
  assert.equal(beforeSync, beforeAsync);
  assert.equal(afterSync, beforeSync);
  assert.equal(afterAsync, beforeAsync);
});

test('the source observer names the files changed since a process started, without the directories around them', async (t) => {
  const fixture = await createTempFixture(t, { prefix: 'hstack-changed-since-' });
  const sourceDir = fixture.path('src');
  await mkdir(sourceDir, { recursive: true });
  await writeFile(join(sourceDir, 'old.ts'), 'export const old = 0;');
  const observer = createWatchSourceObserver([sourceDir]);
  t.after(() => observer.close());
  assert.equal(await observer.readChangedFiles(0), null, 'an observer that has read nothing cannot name changes');
  await new Promise(resolve => setTimeout(resolve, 20));
  const startedAt = Date.now();
  await writeFile(join(sourceDir, 'edited.ts'), 'export const edited = 1;');
  await readDevReloadWatchChangeSignatureAsync([sourceDir]);
  const edited = join(sourceDir, 'edited.ts');
  assert.deepEqual(await observer.readChangedFiles(startedAt), [edited]);
  const { ctimeMs } = await stat(edited);
  assert.deepEqual(await observer.readChangedFiles(ctimeMs + 5), [edited], 'a file time can lie just before the clock reading');
  assert.deepEqual(await observer.readChangedFiles(ctimeMs + 1_000), []);
});
