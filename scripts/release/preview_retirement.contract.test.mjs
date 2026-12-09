import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveReleasePromotionIntent } from '../pipeline/release/validate-release-dispatch.mjs';
const root = fileURLToPath(new URL('../..', import.meta.url));
test('public planning refuses retired preview targets and retains dev to stable', () => {
  assert.equal(resolveReleasePromotionIntent({ environment: 'production', confirm: 'release dev to main' }).sourceBranch, 'v0.3');
  for (const [environment, confirm] of [['preview', 'release dev to preview'], ['preview-and-production', 'release dev to preview and main']]) {
    assert.throws(() => resolveReleasePromotionIntent({ environment, confirm }), /no longer receives updates/);
  }
});
test('npm publisher freezes next even when explicitly overridden, retaining dev tag', (t) => {
  const fixture = mkdtempSync(join(tmpdir(), 'preview-retirement-'));
  t.after(() => rmSync(fixture, { recursive: true, force: true }));
  const tarball = join(fixture, 'fixture.tgz');
  writeFileSync(tarball, 'fixture');
  const control = spawnSync(process.execPath, ['scripts/pipeline/npm/publish-tarball.mjs', '--channel', 'preview', '--tag', 'dev', '--tarball', tarball, '--dry-run'], { cwd: root, encoding: 'utf8' });
  assert.equal(control.status, 0, control.stderr);
  assert.match(control.stdout, /--tag dev/);
  for (const args of [['--channel', 'preview'], ['--channel', 'production', '--tag', 'next']]) {
    const result = spawnSync(process.execPath, ['scripts/pipeline/npm/publish-tarball.mjs', ...args, '--tarball', tarball], { cwd: root, encoding: 'utf8' });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /no longer receives updates/);
  }
});
test('standalone publisher metadata refuses preview and keeps dev publication active', () => {
  const run = (channel) => spawnSync(process.execPath, ['scripts/pipeline/release/resolve-public-release-channel-meta.mjs', '--channel', channel], { cwd: root, encoding: 'utf8' });
  assert.equal(run('dev').status, 0);
  assert.match(run('preview').stderr, /no longer receives updates/);
});
test('stable Docker push includes preview alias on the existing build', () => {
  const out = execFileSync(process.execPath, ['scripts/pipeline/docker/publish-images.mjs', '--channel', 'stable', '--sha', '0123456789abcdef0123456789abcdef01234567', '--build-relay', 'true', '--build-dev-box', 'true', '--dry-run'], { cwd: root, encoding: 'utf8' });
  assert.match(out, /--tag happierdev\/relay-server:preview(?: |$)/m);
  assert.match(out, /--tag happierdev\/dev-box:preview(?: |$)/m);
});

for (const [script, args] of [
  ['ota-update.mjs', ['--platform', 'ios', '--runtime-version', '1.2.3', '--message', 'retirement']],
  ['submit.mjs', ['--platform', 'ios', '--id', 'fixture-build']],
  ['publish-apk-release.mjs', ['--target-sha', '0123456789abcdef0123456789abcdef01234567', '--apk-path', '/tmp/fixture.apk']],
]) test(`mobile ${script} refuses retired preview but permits dev`, () => {
  const run = (environment) => spawnSync(process.execPath, [`scripts/pipeline/expo/${script}`, '--environment', environment, ...args, '--dry-run'], {
    cwd: root, encoding: 'utf8', env: { ...process.env, EXPO_TOKEN: 'fixture-token', APPLE_API_PRIVATE_KEY: 'fixture-key' },
  });
  const control = run('dev');
  assert.equal(control.status, 0, control.stderr);
  const preview = run('preview');
  assert.notEqual(preview.status, 0);
  assert.match(preview.stderr, /no longer receives updates/);
});
test('stable hosted Docker images include the retired preview alias without an extra build', () => {
  const out = execFileSync(process.execPath, ['scripts/pipeline/docker/publish-images.mjs', '--channel', 'stable', '--sha', '0123456789abcdef0123456789abcdef01234567', '--registries', 'dockerhub,ghcr', '--hosted-services', 'ui', '--build-relay', 'false', '--build-dev-box', 'false', '--dry-run'], { cwd: root, encoding: 'utf8' });
  assert.match(out, /--tag ghcr.io\/happier-dev\/webapp:preview(?: |$)/m);
  assert.match(out, /--tag happierdev\/webapp:preview(?: |$)/m);
  assert.equal(out.split('\n').filter(line => line.includes('docker buildx build ')).length, 1);
});

// STD-08: retired channels have no executable workflow branches.
test('release graph omits retired preview execution while retaining active issue reconciliation', async () => {
  const { readFile } = await import('node:fs/promises');
  const { parse } = await import('yaml');
  const load = async name => parse(await readFile(join(root, '.github/workflows', name), 'utf8'));
  const release = await load('release.yml');
  const channel = await load('release-channel.yml');
  for (const id of ['snapshot_release_issues', 'advance_release_issues', 'plan_preview']) {
    assert.equal(release.jobs[id], undefined, `retired combined release job ${id}`);
  }
  assert.ok(!Object.keys(release.jobs).some(id => /^prepare_.*_preview$/u.test(id)));
  assert.equal(channel.jobs.promote_preview, undefined);
  assert.equal(channel.on.workflow_call.inputs.combined_preview_production, undefined);
  assert.equal(release.jobs.release_channels.with.confirm, '${{ inputs.confirm }}');
  assert.equal(release.jobs.release_channels.with.plugin_versions, '${{ needs.release_preflight.outputs.plugin_versions }}');
  assert.ok(channel.jobs.snapshot_release_issues);
  assert.ok(channel.jobs.advance_release_issues);
  const snapshot = channel.jobs.snapshot_release_issues.steps.find(step => step.id === 'snapshot');
  assert.equal(snapshot.env.INCLUDE_PREVIEW_STAGE, "${{ inputs.environment == 'production' }}");
});
