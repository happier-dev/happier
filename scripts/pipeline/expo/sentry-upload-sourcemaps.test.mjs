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

test('a pinned uploader exiting successfully with zero uploads reports failure', (t) => {
  const uiDir = fs.mkdtempSync(path.join(os.tmpdir(), 'happier-ui-'));
  t.after(() => fs.rmSync(uiDir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(uiDir, 'dist'));
  const scripts = path.join(uiDir, 'node_modules/@sentry/react-native/scripts');
  fs.mkdirSync(scripts, { recursive: true });
  fs.writeFileSync(path.join(scripts, 'expo-upload-sourcemaps.js'), `console.warn('⚠️  Uploaded 0 of 322 bundles and sourcemaps.')`);
  const result = spawnSync(process.execPath, [fileURLToPath(new URL('./sentry-upload-sourcemaps.mjs', import.meta.url)),
    '--ui-dir', uiDir, '--dist-dir', 'dist'], { env: { ...process.env, SENTRY_AUTH_TOKEN: 'fixture' }, encoding: 'utf8' });
  assert.equal(result.status, 0, 'a Sentry problem is advisory');
  assert.equal(JSON.parse(result.stdout.trim()).status, 'failed');
  assert.match(result.stderr, /no bundles and source maps were uploaded/i);
});

test('maybeUploadSentryExpoSourceMaps skips on dryRun when token and dist exist', async (t) => {
  const uiDir = fs.mkdtempSync(path.join(os.tmpdir(), 'happier-ui-'));
  fs.mkdirSync(path.join(uiDir, 'dist'), { recursive: true });

  t.after(() => fs.rmSync(uiDir, { recursive: true, force: true }));
  const res = await maybeUploadSentryExpoSourceMaps({
    dryRun: true,
    uiDir,
    distDir: 'dist',
    env: { SENTRY_AUTH_TOKEN: 'token' },
    run: (cmd, args, extra) => calls.push({ cmd, args, extra }),
  });

  assert.equal(res.status, 'skipped');
  assert.equal(res.reason, 'dry run');
});
