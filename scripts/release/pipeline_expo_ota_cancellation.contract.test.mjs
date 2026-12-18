import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { once } from 'node:events';

const root = path.resolve(import.meta.dirname, '../..');

for (const operatorArgs of [
  ['expo-ota', '--message', 'cancellation fixture'],
  ['ui-mobile-release', '--action', 'ota', '--release-message', 'cancellation fixture'],
]) {
  test(`cancelling ${operatorArgs[0]} retires the signed publisher and removes its temporary signing directory`, {
    skip: process.platform === 'win32' && 'uses POSIX operator signals',
    timeout: 15_000,
  }, async (t) => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'signed-ota-cancel-'));
    const readyPath = path.join(tmp, 'ready');
    const stoppedPath = path.join(tmp, 'stopped');
    const bin = path.join(tmp, 'bin');
    fs.mkdirSync(bin);
    fs.writeFileSync(path.join(bin, 'pnpm'), `#!/usr/bin/env node
  if (process.argv.includes('config')) console.log(JSON.stringify({
    runtimeVersion: process.env.HAPPIER_EXPO_RUNTIME_VERSION,
    updates: {
      codeSigningCertificate: './certs/updates.pem',
      codeSigningMetadata: { keyid: 'main', alg: 'rsa-v1_5-sha256' },
    },
  }));
  `, { mode: 0o700 });
    fs.writeFileSync(path.join(bin, 'npx'), `#!/usr/bin/env node
  const fs = require('node:fs');
  process.on('SIGTERM', () => {
    fs.writeFileSync(process.env.OTA_STOPPED, '');
    process.exit(143);
  });
  const signingPath = process.argv[process.argv.indexOf('--private-key-path') + 1];
  const stagingPath = process.env.OTA_READY + '.tmp';
  fs.writeFileSync(stagingPath, JSON.stringify({ pid: process.pid, signingPath }));
  fs.renameSync(stagingPath, process.env.OTA_READY);
  setTimeout(() => process.exit(1), 15_000);
  `, { mode: 0o700 });
    const watch = fs.watch(tmp);
    const ready = new Promise((resolve) => {
      watch.on('change', (_event, file) => {
        if (file === 'ready') resolve();
      });
    });
    const child = spawn(process.execPath, [path.join(root, 'scripts/pipeline/run.mjs'), ...operatorArgs,
      '--environment', 'production-preview', '--platform', 'ios', '--interactive', 'false',
      '--secrets-source', 'env'], {
      cwd: root,
      env: {
        ...process.env,
        PATH: `${bin}${path.delimiter}${process.env.PATH ?? ''}`,
        npm_execpath: path.join(bin, 'pnpm'),
        TMPDIR: tmp,
        CI: 'true',
        GITHUB_ACTIONS: '',
        EXPO_TOKEN: 'process-boundary-fixture',
        EXPO_UPDATES_CODE_SIGNING_PRIVATE_KEY: 'synthetic signing input',
        POSTHOG_API_KEY: 'phc_test',
        SENTRY_DSN: `https://${'0'.repeat(32)}@sentry.example.test/1`,
        SENTRY_AUTH_TOKEN: '',
        HAPPIER_RELEASE_SOURCE_CI_RESULT: 'success',
        OTA_READY: readyPath,
        OTA_STOPPED: stoppedPath,
      },
      stdio: ['ignore', 'ignore', 'pipe'],
    });
    let publisher;
    t.after(() => {
      watch.close();
      child.kill('SIGKILL');
      if (publisher && !fs.existsSync(stoppedPath)) {
        try { process.kill(publisher.pid, 'SIGTERM'); } catch (error) {
          if (error.code !== 'ESRCH') throw error;
        }
      }
      fs.rmSync(tmp, { recursive: true, force: true });
    });
    let stderr = '';
    child.stderr.setEncoding('utf8').on('data', (data) => { stderr += data; });
    const exited = once(child, 'exit');
    const closed = once(child, 'close');
    const earlyExit = await Promise.race([ready.then(() => null), exited]);
    assert.equal(earlyExit, null, stderr);
    publisher = JSON.parse(fs.readFileSync(readyPath, 'utf8'));
    assert.ok(fs.existsSync(publisher.signingPath));
    assert.ok(child.kill('SIGTERM'));
    const [code, signal] = await exited;
    assert.ok(signal || code !== 0, 'cancelled publication must fail');
    assert.equal(fs.existsSync(path.dirname(publisher.signingPath)), false);
    assert.equal(fs.existsSync(stoppedPath), true);
    await closed;
    assert.match(stderr, /publication outcome unknown/i);
  });
}
