import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import * as secrets from './load-secrets.mjs';

const pipeline = new URL('../run.mjs', import.meta.url).pathname;

test('dev secret import reads its overlay and writes a large bundle through stdin without leaking failures', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'release-keychain-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const commonValue = 'fixture-base-secret';
  const devValue = 'fixture-dev-secret-' + 'x'.repeat(6500);
  const calls = join(dir, 'calls');
  const writer = `#!/bin/bash
if [[ "$0" == */security && "$#" == 0 ]]; then exit 0; fi
if [[ "$1" == find-generic-password ]]; then
  echo 'The specified item could not be found in the keychain' >&2
  exit 44
fi
if [[ "$1" == delete-generic-password ]]; then
  printf '%s\n' "$*" >> "$CALLS.deletes"
  exit 44
fi
printf '%s\\n' "$@" >> "$CALLS.argv"
cat > "$CALLS.input"
if [[ "\${FAIL_WRITE:-}" == 1 ]]; then
  cat "$CALLS.input" >&2
  exit 19
fi
cat "$CALLS.input" >> "$CALLS"
printf '\\n' >> "$CALLS"
`;
  writeFileSync(join(dir, 'security'), writer, { mode: 0o755 });
  writeFileSync(join(dir, 'swift'), writer, { mode: 0o755 });
  writeFileSync(join(dir, '.env.pipeline.local'), `BASE_KEY=${commonValue}\n`);
  writeFileSync(join(dir, '.env.pipeline.dev.local'), `DEV_KEY=${devValue}\n`);

  const env = { ...process.env, PATH: `${dir}:${process.env.PATH}`, HAPPIER_PIPELINE_REPO_ROOT: dir, CALLS: calls };
  const args = [pipeline, 'secrets-import', '--env', 'dev', '--cleanup-env-files', 'false'];
  const imported = spawnSync(process.execPath, args, { env, encoding: 'utf8' });
  assert.equal(imported.status, 0, imported.stderr);
  const body = readFileSync(calls, 'utf8');
  assert.ok(body.includes(JSON.stringify({ BASE_KEY: commonValue })));
  assert.ok(body.includes(JSON.stringify({ DEV_KEY: devValue })));
  // Re-imports replace the item through the trusted security CLI, so the Swift writer only ever adds
  // (modifying an item whose ACL trusts only /usr/bin/security would prompt).
  assert.match(readFileSync(`${calls}.deletes`, 'utf8'), /^delete-generic-password -s \S+ -a base$/m);
  const argv = readFileSync(`${calls}.argv`, 'utf8');
  assert.match(argv, /\bdev\b/);
  assert.doesNotMatch(argv, /fixture-(?:base|dev)-secret/);
  assert.doesNotMatch(imported.stdout + imported.stderr, /fixture-(?:base|dev)-secret/);

  const failed = spawnSync(process.execPath, args, { env: { ...env, FAIL_WRITE: '1' }, encoding: 'utf8' });
  assert.notEqual(failed.status, 0);
  assert.match(failed.stderr, /Keychain.*19/);
  assert.doesNotMatch(failed.stdout + failed.stderr, /fixture-(?:base|dev)-secret/);
});

test('release build env is reconstructed from allowed names', () => {
  assert.deepEqual(secrets.allowlistReleaseBuildEnv({
    PATH: '/fixture/bin',
    HOME: '/fixture/home',
    TMPDIR: '/fixture/temp',
    CI: 'true',
    APPLE_API_PRIVATE_KEY: 'fixture-secret',
    GH_TOKEN: 'fixture-token',
    NPM_CONFIG_USERCONFIG: '/fixture/private',
    NODE_OPTIONS: '--require=/fixture/inject',
  }), { PATH: '/fixture/bin', HOME: '/fixture/home', TMPDIR: '/fixture/temp', CI: 'true' });
});

test('wrapped release commands read the dev Keychain overlay only for a trusted invocation', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'release-node-secrets-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const bin = join(dir, 'bin');
  const release = join(dir, 'scripts', 'pipeline', 'release');
  mkdirSync(bin);
  mkdirSync(release, { recursive: true });
  writeFileSync(join(dir, '.env.pipeline.local'), 'FILE_CREDENTIAL=fixture-file\n');
  writeFileSync(join(bin, 'security'), `#!/bin/bash
case "$*" in
  *'-a base') printf '%s' '{"OVERLAY":"secret-base-value","BASE_ONLY":"secret-base-value"}' ;;
  *'-a dev') printf '%s' '{"OVERLAY":"secret-dev-value"}' ;;
esac
`, { mode: 0o755 });
  const child = `
    console.log(JSON.stringify({
      overlay: process.env.OVERLAY, base: process.env.BASE_ONLY, file: process.env.FILE_CREDENTIAL,
    }));
    if (process.env.OVERLAY) process.stderr.write('overlay=' + process.env.OVERLAY);
  `;
  writeFileSync(join(release, 'build-cli-binaries.mjs'), child);
  writeFileSync(join(release, 'publish-manifests.mjs'), child);
  const env = {
    PATH: `${bin}:${process.env.PATH}`,
    HAPPIER_PIPELINE_REPO_ROOT: dir,
  };
  const run = (command, source) => spawnSync(process.execPath, [
    pipeline, command, '--deploy-environment', 'dev', '--secrets-source', source,
  ], { env, encoding: 'utf8' });
  const untrusted = run('release-build-cli-binaries', 'env');
  assert.equal(untrusted.status, 0, untrusted.stderr);
  assert.equal(untrusted.stdout.trim(), '{}');
  const trusted = run('release-publish-manifests', 'keychain');
  assert.equal(trusted.status, 0, trusted.stderr);
  assert.deepEqual(JSON.parse(trusted.stdout.trim().split('\n').at(-1)),
    { overlay: '[REDACTED]', base: '[REDACTED]', file: 'fixture-file' });
  assert.equal(trusted.stderr, 'overlay=[REDACTED]');
});
