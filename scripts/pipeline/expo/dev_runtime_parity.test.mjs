import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const root = path.resolve(import.meta.dirname, '../../..');

for (const environment of ['publicdev', 'internaldev']) {
  test(`${environment} native builds and prepared OTA use the same canonical fingerprint`, (t) => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dev-runtime-parity-'));
    t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
    const bin = path.join(tmp, 'bin');
    fs.mkdirSync(bin);
    const sourceSha = 'a'.repeat(40);
    // Replace external tooling so the real build and OTA entry points can run without EAS or a Git checkout.
    fs.writeFileSync(path.join(bin, 'git'), `#!/bin/sh\n[ "$*" = 'rev-parse HEAD' ] || exit 1\nprintf '%s\\n' '${sourceSha}'\n`, { mode: 0o700 });
    const stub = `#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');
const args = process.argv.slice(2);
if (args.includes('fingerprint:generate')) {
  console.log('Fingerprint inputs resolved');
  console.log(JSON.stringify({ hash: 'b'.repeat(40), sources: [{ type: 'contents', id: 'native', hash: process.env.APP_ENV }] }));
} else if (args.includes('build:list')) {
  console.log('[]');
} else if (args.includes('build')) {
  fs.writeFileSync(process.env.PARITY_CAPTURE, JSON.stringify({
    runtime: process.env.HAPPIER_EXPO_RUNTIME_VERSION,
    fingerprint: process.env.EXPO_UPDATES_FINGERPRINT_OVERRIDE,
  }));
  console.log(JSON.stringify([{ id: 'scheduled', platform: 'ios', status: 'IN_QUEUE' }]));
} else if (args.includes('export')) {
  const out = args[args.indexOf('--output-dir') + 1];
  fs.mkdirSync(out, { recursive: true });
  fs.writeFileSync(path.join(out, 'bundle.js'), 'prepared bundle');
} else if (args.includes('update')) {
  fs.writeFileSync(process.env.PARITY_CAPTURE, process.env.HAPPIER_EXPO_RUNTIME_VERSION);
}
`;
    for (const name of ['pnpm', 'npx']) fs.writeFileSync(path.join(bin, name), stub, { mode: 0o700 });
    const env = {
      ...process.env,
      PATH: `${bin}:${process.env.PATH}`,
      npm_execpath: path.join(bin, 'pnpm'),
      CI: 'true',
      EXPO_TOKEN: '',
      SENTRY_AUTH_TOKEN: '',
      HAPPIER_RELEASE_SOURCE_CI_RESULT: 'success',
      PARITY_CAPTURE: path.join(tmp, 'native-runtime.json'),
      HAPPIER_EXPO_RUNTIME_VERSION: 'stale-runtime',
      EXPO_UPDATES_FINGERPRINT_OVERRIDE: 'stale-fingerprint',
    };
    const run = (file, args, extraEnv = {}) => execFileSync(process.execPath,
      [path.join(root, 'scripts/pipeline/expo', file), ...args], { cwd: root, env: { ...env, ...extraEnv }, stdio: 'pipe' });

    const preparedDir = path.join(tmp, 'ota');
    run('ota-update.mjs', ['--phase', 'prepare', '--environment', environment, '--platform', 'ios',
      '--source-sha', sourceSha, '--input-dir', preparedDir]);
    const { runtimeVersion } = JSON.parse(fs.readFileSync(path.join(preparedDir, 'happier-ota-prepared.json'), 'utf8'));
    assert.match(runtimeVersion, /^[0-9a-f]{40}$/);
    assert.notEqual(runtimeVersion, 'b'.repeat(40), 'the runtime uses the normalized fingerprint, not Expo’s raw hash');

    for (const fingerprintMode of ['always', 'if-changed']) {
      run('native-build.mjs', ['--platform', 'ios', '--profile', environment, '--out', path.join(tmp, 'native.json'),
        '--build-mode', 'cloud', '--fingerprint-mode', fingerprintMode, '--wait', 'false', '--dump-view', 'false'],
      { EXPO_TOKEN: 'boundary-fixture' });
      assert.deepEqual(JSON.parse(fs.readFileSync(env.PARITY_CAPTURE, 'utf8')), { runtime: runtimeVersion, fingerprint: runtimeVersion });
    }

    run('ota-update.mjs', ['--phase', 'publish', '--environment', environment, '--platform', 'ios',
      '--expected-source-sha', sourceSha, '--input-dir', preparedDir, '--message', 'runtime parity test'],
    { EXPO_TOKEN: 'boundary-fixture' });
    assert.equal(fs.readFileSync(env.PARITY_CAPTURE, 'utf8'), runtimeVersion);
  });
}
