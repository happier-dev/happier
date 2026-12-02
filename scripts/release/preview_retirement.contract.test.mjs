import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveReleasePromotionIntent } from '../pipeline/release/validate-release-dispatch.mjs';
const root = fileURLToPath(new URL('../..', import.meta.url));
test('notice-first planning keeps final preview publication admitted', () => {
  assert.equal(resolveReleasePromotionIntent({ environment: 'production', confirm: 'release dev to main' }).sourceBranch, 'dev');
  for (const [environment, confirm] of [['preview', 'release dev to preview'], ['preview-and-production', 'release dev to preview and main']]) {
    assert.equal(resolveReleasePromotionIntent({ environment, confirm }).sourceBranch, 'dev');
  }
});
test('notice-first npm publisher keeps next available for the final notice release', (t) => {
  const fixture = mkdtempSync(join(tmpdir(), 'preview-retirement-'));
  t.after(() => rmSync(fixture, { recursive: true, force: true }));
  const tarball = join(fixture, 'fixture.tgz');
  writeFileSync(tarball, 'fixture');
  const control = spawnSync(process.execPath, ['scripts/pipeline/npm/publish-tarball.mjs', '--channel', 'preview', '--tag', 'dev', '--tarball', tarball, '--dry-run'], { cwd: root, encoding: 'utf8' });
  assert.equal(control.status, 0, control.stderr);
  assert.match(control.stdout, /--tag dev/);
  for (const args of [['--channel', 'preview'], ['--channel', 'production', '--tag', 'next']]) {
    const result = spawnSync(process.execPath, ['scripts/pipeline/npm/publish-tarball.mjs', ...args, '--tarball', tarball, '--dry-run'], { cwd: root, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /--tag next/);
  }
});
test('notice-first standalone metadata keeps preview and dev publication active', () => {
  const run = (channel) => spawnSync(process.execPath, ['scripts/pipeline/release/resolve-public-release-channel-meta.mjs', '--channel', channel], { cwd: root, encoding: 'utf8' });
  assert.equal(run('dev').status, 0);
  const preview = run('preview');
  assert.equal(preview.status, 0, preview.stderr);
});
test('notice-first stable Docker push leaves preview tags for their final release', () => {
  const out = execFileSync(process.execPath, ['scripts/pipeline/docker/publish-images.mjs', '--channel', 'stable', '--sha', '0123456789abcdef0123456789abcdef01234567', '--build-relay', 'true', '--build-dev-box', 'true', '--dry-run'], { cwd: root, encoding: 'utf8' });
  assert.doesNotMatch(out, /--tag happierdev\/relay-server:preview(?: |$)/m);
  assert.doesNotMatch(out, /--tag happierdev\/dev-box:preview(?: |$)/m);
});

for (const [script, args] of [
  ['ota-update.mjs', ['--platform', 'ios', '--runtime-version', '1.2.3', '--message', 'retirement']],
  ['submit.mjs', ['--platform', 'ios', '--id', 'fixture-build']],
  ['publish-apk-release.mjs', ['--target-sha', '0123456789abcdef0123456789abcdef01234567', '--apk-path', '/tmp/fixture.apk']],
]) test(`notice-first mobile ${script} keeps preview and dev publication admitted`, () => {
  const run = (environment) => spawnSync(process.execPath, [`scripts/pipeline/expo/${script}`, '--environment', environment, ...args, '--dry-run'], {
    cwd: root, encoding: 'utf8', env: { ...process.env, EXPO_TOKEN: 'fixture-token', APPLE_API_PRIVATE_KEY: 'fixture-key' },
  });
  const control = run('dev');
  assert.equal(control.status, 0, control.stderr);
  const preview = run('preview');
  assert.equal(preview.status, 0, preview.stderr);
});
test('notice-first stable hosted Docker images preserve existing tag ownership', () => {
  const out = execFileSync(process.execPath, ['scripts/pipeline/docker/publish-images.mjs', '--channel', 'stable', '--sha', '0123456789abcdef0123456789abcdef01234567', '--registries', 'dockerhub,ghcr', '--hosted-services', 'ui', '--build-relay', 'false', '--build-dev-box', 'false', '--dry-run'], { cwd: root, encoding: 'utf8' });
  assert.doesNotMatch(out, /--tag ghcr.io\/happier-dev\/webapp:preview(?: |$)/m);
  assert.doesNotMatch(out, /--tag happierdev\/webapp:preview(?: |$)/m);
  assert.equal(out.split('\n').filter(line => line.includes('docker buildx build ')).length, 1);
});
