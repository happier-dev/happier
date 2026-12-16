import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { parse } from 'yaml';

const read = path => parse(readFileSync(new URL(`../../.github/${path}`, import.meta.url), 'utf8'));
const jobs = name => read(`workflows/${name}.yml`).jobs;

test('Windows CLI source transport tolerates a drive colon in the runner temp path', { skip: process.platform === 'win32' }, () => {
  const step = jobs('release').cli_node_build_native.steps.find(({ name }) => name === 'Materialize candidate source without repository authority');
  const root = mkdtempSync(join(tmpdir(), 'happier-candidate-'));
  try {
    const temp = join(root, 'D:');
    const transport = join(temp, 'cli-source');
    const candidate = join(root, 'candidate');
    const workspace = join(root, 'workspace');
    const bin = join(root, 'bin');
    for (const dir of [transport, workspace, bin, join(candidate, 'apps/cli'), join(candidate, 'scripts/pipeline')]) {
      mkdirSync(dir, { recursive: true });
    }
    writeFileSync(join(candidate, 'apps/cli/package.json'), '{}');
    writeFileSync(join(candidate, 'scripts/pipeline/run.mjs'), '');
    const sha = 'a'.repeat(40);
    const archive = spawnSync('tar', ['-czf', '-', '.'], { cwd: candidate });
    assert.equal(archive.status, 0, String(archive.stderr));
    writeFileSync(join(transport, `cli-source-${sha}.tar.gz`), archive.stdout);
    const realTar = spawnSync('bash', ['-c', 'command -v tar'], { encoding: 'utf8' }).stdout.trim();
    writeFileSync(join(bin, 'tar'), `#!/bin/bash
case "$2" in *:*) echo 'Drive paths are not local archive names' >&2; exit 64;; esac
exec "$REAL_TAR" "$@"
`, { mode: 0o700 });
    const unpack = spawnSync('bash', ['-c', step.run], {
      env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, REAL_TAR: realTar,
        RUNNER_TEMP: temp, SOURCE_SHA: sha, GITHUB_WORKSPACE: workspace },
      encoding: 'utf8',
    });
    assert.equal(unpack.status, 0, unpack.stderr);
    assert.equal(readFileSync(join(workspace, 'apps/cli/package.json'), 'utf8'), '{}');
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});

test('exact-source publishers can tag an older source, with workflow writes scoped to the publisher token', () => {
  const release = jobs('release');
  for (const job of [release.cli_node_publish_or_promote, release.product_node_publish_or_promote,
    jobs('publish-github-release').publish,
    jobs('build-ui-mobile-local').publish_android_apk,
    jobs('build-ui-mobile-local').promote_existing_apk, jobs('build-tauri').promote_stable_feed]) {
    const token = job.steps?.find(step => step.id === 'app_token');
    assert.equal(token?.with['permission-workflows'], 'write');
  }
  assert.equal(release.cli_node_build_native.permissions.contents, undefined);
});

test('packaged CLI restores and saves the exact pinned Node installation with its completion marker', () => {
  const steps = jobs('tests')['pre-release-packaged-cli'].steps;
  const locate = steps.find(step => step.id === 'node_tool');
  const restore = steps.find(step => step.id === 'node_tool_cache');
  const setup = steps.findIndex(step => step.uses?.startsWith('actions/setup-node@'));
  const save = steps.find(step => step.uses?.startsWith('actions/cache/save@') && step.with?.key.includes('node_tool_cache'));
  assert.ok(locate && restore && save);
  assert.ok(steps.indexOf(locate) < steps.indexOf(restore) && steps.indexOf(restore) < setup && setup < steps.indexOf(save));
  assert.equal(restore.with.path, save.with.path);
  assert.match(restore.with.path, /steps\.node_tool\.outputs\.path \}\}\.complete/);
  assert.equal(save.with.key, '${{ steps.node_tool_cache.outputs.cache-primary-key }}');
});

test('CI and release seed one Android download cache after an actual build', () => {
  const ci = jobs('tests')['pre-release-mobile-native'].steps;
  const release = jobs('build-ui-mobile-local').build_android.steps;
  for (const steps of [ci, release]) {
    const restore = steps.find(step => step.id === 'android_native_cache');
    const save = steps.find(step => step.name === 'Save Android native build inputs');
    assert.match(restore?.uses, /\/\.github\/actions\/cache-android-native-inputs$/);
    assert.equal(save?.uses, restore.uses);
    assert.equal(save.with['save-key'], '${{ steps.android_native_cache.outputs.save-key }}');
    assert.doesNotMatch(save.if, /always\(\)/);
    if (steps === release) assert.match(save.if, /steps\.native_build\.outputs\.skipped == 'false'/);
  }
  const action = read('actions/cache-android-native-inputs/action.yml');
  const paths = action.runs.steps.filter(step => step.with?.path).map(step => step.with.path.trim().split('\n'));
  assert.deepEqual(paths, Array(2).fill(['~/.gradle/caches/modules-2', '~/.gradle/wrapper/dists']));
});

test('shared dependency cache writers exclude ephemeral branches and release runners', () => {
  const pnpm = read('actions/install-pnpm-dependencies/action.yml').runs.steps.find(step => step.name === 'Save pnpm store');
  assert.match(pnpm.if, /github\.event_name == 'push'/);
  assert.match(pnpm.if, /refs\/heads\/dev/);
  for (const job of Object.values(jobs('tests'))) {
    for (const step of job.steps ?? []) {
      if (step.uses?.startsWith('oven-sh/setup-bun@')) assert.ok(step.with['no-cache']);
    }
  }
  assert.equal(jobs('build-tauri').build.steps.some(step => step.with?.path?.includes('apps/ui/src-tauri/target')), false);
  const ci = jobs('tests')['pre-release-mobile-native'].steps;
  const iosRestore = ci.find(step => step.id === 'ios_native_cache');
  const iosReleaseRestore = jobs('build-ui-mobile-local').build_ios.steps.find(step => step.id === 'ios_native_cache');
  assert.equal(iosRestore.with.key.replace('ios_native_inputs', 'native_build_inputs'), iosReleaseRestore.with.key);
  assert.equal(iosRestore.with.path, iosReleaseRestore.with.path);
  const iosSave = ci.find(step => step.name === 'Save iOS native build inputs');
  assert.equal(iosSave.with.key, '${{ steps.ios_native_cache.outputs.cache-primary-key }}');
});
