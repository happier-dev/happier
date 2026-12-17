import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { maybeUploadSentryExpoSourceMaps } from './sentry-upload-sourcemaps.mjs';

test('maybeUploadSentryExpoSourceMaps skips when SENTRY_AUTH_TOKEN is missing', async (t) => {
  const uiDir = fs.mkdtempSync(path.join(os.tmpdir(), 'happier-ui-'));
  t.after(() => fs.rmSync(uiDir, { recursive: true, force: true }));
  const res = await maybeUploadSentryExpoSourceMaps({
    dryRun: false,
    uiDir,
    distDir: 'dist',
    env: {},
  });
  assert.equal(res.status, 'skipped');
});

test('maybeUploadSentryExpoSourceMaps skips when dist dir is missing', async (t) => {
  const uiDir = fs.mkdtempSync(path.join(os.tmpdir(), 'happier-ui-'));
  t.after(() => fs.rmSync(uiDir, { recursive: true, force: true }));
  const res = await maybeUploadSentryExpoSourceMaps({
    dryRun: false,
    uiDir,
    distDir: 'dist',
    env: { SENTRY_AUTH_TOKEN: 'token' },
  });
  assert.equal(res.status, 'skipped');
});

test('a pinned Sentry uploader reports an actual upload of the selected directory', async (t) => {
  const uiDir = fs.mkdtempSync(path.join(os.tmpdir(), 'happier-sentry-'));
  t.after(() => fs.rmSync(uiDir, { recursive: true, force: true }));
  const distDir = path.join(uiDir, 'dist');
  fs.mkdirSync(distDir);
  const scripts = path.join(uiDir, 'node_modules/@sentry/react-native/scripts');
  fs.mkdirSync(scripts, { recursive: true });
  fs.writeFileSync(path.join(scripts, 'expo-upload-sourcemaps.js'), `
    if (process.argv[2] !== ${JSON.stringify(distDir)}) process.exit(1);
    console.log('Uploading app bundle and sourcemap...');
    console.log('Uploaded bundles and sourcemaps to Sentry successfully.');
  `);

  const result = await maybeUploadSentryExpoSourceMaps({
    dryRun: false, uiDir, distDir, env: { ...process.env, SENTRY_AUTH_TOKEN: 'fixture' },
  });
  assert.equal(result.status, 'uploaded');
});

test('maybeUploadSentryExpoSourceMaps skips on dryRun when token and dist exist', async (t) => {
  const uiDir = fs.mkdtempSync(path.join(os.tmpdir(), 'happier-ui-'));
  t.after(() => fs.rmSync(uiDir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(uiDir, 'dist'), { recursive: true });

  const res = await maybeUploadSentryExpoSourceMaps({
    dryRun: true,
    uiDir,
    distDir: 'dist',
    env: { SENTRY_AUTH_TOKEN: 'token' },
  });

  assert.equal(res.status, 'skipped');
  assert.equal(res.reason, 'dry run');
});

test('a pinned Sentry uploader exiting zero with no uploads reports an advisory failure', (t) => {
  const uiDir = fs.mkdtempSync(path.join(os.tmpdir(), 'happier-sentry-'));
  t.after(() => fs.rmSync(uiDir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(uiDir, 'dist'));
  const scripts = path.join(uiDir, 'node_modules/@sentry/react-native/scripts');
  fs.mkdirSync(scripts, { recursive: true });
  fs.writeFileSync(path.join(scripts, 'expo-upload-sourcemaps.js'),
    "console.warn('Uploaded 0 of 3 bundles and sourcemaps.');");
  const script = fileURLToPath(new URL('./sentry-upload-sourcemaps.mjs', import.meta.url));
  const result = spawnSync(process.execPath, [script, '--ui-dir', uiDir, '--dist-dir', 'dist'], {
    env: { ...process.env, SENTRY_AUTH_TOKEN: 'fixture' },
    encoding: 'utf8',
  });

  assert.ifError(result.error);
  assert.equal(result.status, 0);
  assert.deepEqual(JSON.parse(result.stdout.trim()), {
    status: 'failed',
    reason: 'no bundles and source maps were uploaded',
  });
});
