import assert from 'node:assert/strict';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const require = createRequire(import.meta.url);
const {
  computeReactNativeAndroidArtifactKey,
  resolveReactNativeAndroidArtifact,
  applyReactNativeAndroidArtifactRepository,
} = require('./withReactNativeAndroidArtifact.js');

const INPUTS = {
  reactNativeVersion: '0.83.5',
  patchContents: '+++ b/ReactAndroid/src/main/java/com/facebook/react/modules/core/JavaTimerManager.kt\n+gate\n',
  ndkVersion: '27.1.12297006',
  cmakeVersion: '3.30.5',
  hermesVersion: 'hermes-v0.14.1',
};

test('the artifact key changes with every input that changes the compiled react-android', () => {
  const key = computeReactNativeAndroidArtifactKey(INPUTS);
  assert.equal(computeReactNativeAndroidArtifactKey({ ...INPUTS }), key);
  assert.match(key, /^react-android-0\.83\.5-[0-9a-f]{20}$/);
  for (const [field, value] of [
    ['reactNativeVersion', '0.83.6'],
    ['patchContents', `${INPUTS.patchContents}+one more line\n`],
    ['ndkVersion', '27.2.12479018'],
    ['cmakeVersion', '3.31.0'],
    ['hermesVersion', 'hermes-v0.14.2'],
  ]) {
    assert.notEqual(computeReactNativeAndroidArtifactKey({ ...INPUTS, [field]: value }), key, field);
  }
});

function createWorkspace({ patch = INPUTS.patchContents } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'rn-android-artifact-'));
  const uiDir = join(root, 'apps/ui');
  const rnDir = join(uiDir, 'node_modules/react-native');
  mkdirSync(join(rnDir, 'gradle'), { recursive: true });
  mkdirSync(join(rnDir, 'sdks'), { recursive: true });
  mkdirSync(join(rnDir, 'ReactAndroid'), { recursive: true });
  mkdirSync(join(root, 'patches'), { recursive: true });
  writeFileSync(join(rnDir, 'package.json'), JSON.stringify({ name: 'react-native', version: '0.83.5' }));
  writeFileSync(join(rnDir, 'gradle/libs.versions.toml'), '[versions]\nminSdk = "24"\nndkVersion = "27.1.12297006"\n');
  writeFileSync(join(rnDir, 'sdks/.hermesv1version'), 'hermes-v0.14.1');
  writeFileSync(join(rnDir, 'ReactAndroid/build.gradle.kts'), 'val cmakeVersion = System.getenv("CMAKE_VERSION") ?: "3.30.5"\n');
  writeFileSync(join(root, 'patches/react-native@0.83.5.patch'), patch);
  writeFileSync(join(root, 'pnpm-workspace.yaml'), 'patchedDependencies:\n  react-native@0.83.5: patches/react-native@0.83.5.patch\n');
  const artifactsRoot = join(root, 'artifacts');
  return { uiDir, artifactsRoot, env: { HAPPIER_REACT_NATIVE_ANDROID_ARTIFACTS_DIR: artifactsRoot } };
}

function publishArtifact(artifactsRoot, key, { recordedKey = key } = {}) {
  const versionDir = join(artifactsRoot, key, 'maven/com/facebook/react/react-android/0.83.5');
  mkdirSync(versionDir, { recursive: true });
  writeFileSync(join(versionDir, 'react-android-0.83.5.module'), '{}');
  writeFileSync(join(artifactsRoot, key, 'artifact.json'), JSON.stringify({ key: recordedKey }));
}

test('a build uses only an artifact published for exactly this patch; anything else builds from source', () => {
  const { uiDir, artifactsRoot, env } = createWorkspace();
  const missing = resolveReactNativeAndroidArtifact({ uiDir, env });
  assert.equal(missing.key, computeReactNativeAndroidArtifactKey(INPUTS));
  assert.equal(missing.available, false);

  publishArtifact(artifactsRoot, missing.key, { recordedKey: 'react-android-0.83.5-stale' });
  assert.equal(resolveReactNativeAndroidArtifact({ uiDir, env }).available, false);

  publishArtifact(artifactsRoot, missing.key);
  const hit = resolveReactNativeAndroidArtifact({ uiDir, env });
  assert.equal(hit.available, true);
  assert.equal(hit.mavenDir, join(artifactsRoot, missing.key, 'maven'));

  // Editing the patch moves the key, so the artifact built from the old patch is never used.
  const edited = createWorkspace({ patch: `${INPUTS.patchContents}+edited\n` });
  publishArtifact(edited.artifactsRoot, missing.key);
  assert.equal(resolveReactNativeAndroidArtifact({ uiDir: edited.uiDir, env: edited.env }).available, false);
});

test('the artifact repository is the only source of react-android, whatever repositories precede it', () => {
  const template = "allprojects {\n  repositories {\n    google()\n    mavenCentral()\n  }\n}\n";
  const once = applyReactNativeAndroidArtifactRepository(template, '/cache/rn/key/maven');
  assert.match(once, /exclusiveContent \{/);
  assert.match(once, /forRepository \{ maven \{ url = uri\('file:\/\/\/cache\/rn\/key\/maven\/?'\) \} \}/);
  assert.match(once, /includeModule\('com\.facebook\.react', 'react-android'\)/);
  assert.ok(once.startsWith(template));
  // Prebuild re-runs replace the block instead of stacking a second repository.
  const twice = applyReactNativeAndroidArtifactRepository(once, '/cache/rn/other/maven');
  assert.equal(twice.match(/exclusiveContent/g).length, 1);
  assert.match(twice, /\/cache\/rn\/other\/maven/);
});

function createPublisherWorkspace(t) {
  const workspace = createWorkspace();
  const { uiDir } = workspace;
  const root = join(uiDir, '../..');
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(uiDir, 'scripts'), { recursive: true });
  mkdirSync(join(uiDir, 'plugins'), { recursive: true });
  copyFileSync(fileURLToPath(new URL('../scripts/buildReactNativeAndroidArtifact.mjs', import.meta.url)), join(uiDir, 'scripts/buildReactNativeAndroidArtifact.mjs'));
  symlinkSync(fileURLToPath(new URL('./withReactNativeAndroidArtifact.js', import.meta.url)), join(uiDir, 'plugins/withReactNativeAndroidArtifact.js'));
  const callsFile = join(root, 'process-calls.jsonl');
  const preload = join(root, 'native-process-boundary.mjs');
  // Only Expo/package-manager/Gradle processes are replaced; the script, artifact
  // resolver, key, Maven publication layout and filesystem lifecycle remain real.
  writeFileSync(preload, `
import childProcess from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
const remove = fs.rmSync;
fs.rmSync = (target, options) => {
  if (process.env.TEST_FAIL_CLEANUP === '1' && target === path.join(process.cwd(), 'android')) {
    throw new Error('simulated Android cleanup failure');
  }
  return remove(target, options);
};
childProcess.spawnSync = (command, args, options) => {
  const env = options.env ?? process.env;
  fs.appendFileSync(process.env.TEST_PROCESS_CALLS, JSON.stringify({ command, args, cwd: options.cwd, appEnv: env.APP_ENV }) + '\\n');
  const prebuild = args.includes('prebuild');
  const hooks = args.includes('eas-build-post-install');
  const phase = prebuild ? 'prebuild' : hooks ? 'hooks' : 'gradle';
  if (prebuild) {
    fs.mkdirSync(path.join(options.cwd, 'android'), { recursive: true });
    fs.writeFileSync(path.join(options.cwd, 'android/settings.gradle'), ':packages:react-native:ReactAndroid');
  }
  if (process.env.TEST_FAIL_PHASE === phase) return { status: 9 };
  if (phase === 'gradle') {
    const repo = args.find(arg => arg.startsWith('-Dmaven.repo.local=')).split('=').slice(1).join('=');
    const versionDir = path.join(repo, 'com/facebook/react/react-android/0.83.5');
    fs.mkdirSync(versionDir, { recursive: true });
    fs.writeFileSync(path.join(versionDir, 'react-android-0.83.5.module'), '{}');
  }
  return { status: 0 };
};
syncBuiltinESMExports();
`);
  const run = ({ args = ['--prepare'], failPhase = '', failCleanup = false } = {}) => {
    const result = spawnSync(process.execPath, ['--import', preload, join(uiDir, 'scripts/buildReactNativeAndroidArtifact.mjs'), ...args], {
      cwd: uiDir,
      encoding: 'utf8',
      env: { ...process.env, ...workspace.env, APP_ENV: 'production', TEST_PROCESS_CALLS: callsFile, TEST_FAIL_PHASE: failPhase, TEST_FAIL_CLEANUP: failCleanup ? '1' : '' },
    });
    const calls = existsSync(callsFile) ? readFileSync(callsFile, 'utf8').trim().split('\n').map(line => JSON.parse(line)) : [];
    return { ...result, calls };
  };
  return { ...workspace, run };
}

test('prepare reuses an available artifact without generating a native project or starting a process', t => {
  const { uiDir, artifactsRoot, env, run } = createPublisherWorkspace(t);
  publishArtifact(artifactsRoot, resolveReactNativeAndroidArtifact({ uiDir, env }).key);
  const result = run();
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(result.calls, []);
  assert.equal(existsSync(join(uiDir, 'android')), false);
});

test('prepare publishes the missing artifact with the current profile then removes only its Android project', t => {
  const { uiDir, env, run } = createPublisherWorkspace(t);
  mkdirSync(join(uiDir, 'ios'));
  writeFileSync(join(uiDir, 'ios/keep'), 'existing iOS project');
  const result = run();
  assert.equal(result.status, 0, result.stderr);
  assert.equal(resolveReactNativeAndroidArtifact({ uiDir, env }).available, true);
  assert.equal(existsSync(join(uiDir, 'android')), false);
  assert.equal(readFileSync(join(uiDir, 'ios/keep'), 'utf8'), 'existing iOS project');
  assert.deepEqual(result.calls[0].args, ['exec', 'expo', 'prebuild', '--platform', 'android', '--no-install']);
  assert.ok(result.calls[1].args.includes('eas-build-post-install'));
  assert.equal(result.calls.every(call => call.appEnv === 'production'), true);
  assert.ok(result.calls[2].args.includes(':react-native:packages:react-native:ReactAndroid:publishReleasePublicationToMavenLocal'));
});

for (const failPhase of ['prebuild', 'hooks', 'gradle']) {
  test(`prepare cleans its generated Android project after ${failPhase} fails without publishing an artifact`, t => {
    const { uiDir, env, run } = createPublisherWorkspace(t);
    const result = run({ failPhase });
    assert.notEqual(result.status, 0);
    assert.equal(existsSync(join(uiDir, 'android')), false);
    assert.equal(resolveReactNativeAndroidArtifact({ uiDir, env }).available, false);
    assert.match(result.stderr, new RegExp(failPhase === 'gradle' ? 'gradle exit 9' : `${failPhase}.*9`));
  });
}

test('prepare preserves a preexisting source Android project through successful and failed publication', t => {
  for (const failPhase of ['', 'gradle']) {
    const { uiDir, env, run } = createPublisherWorkspace(t);
    mkdirSync(join(uiDir, 'android'));
    writeFileSync(join(uiDir, 'android/settings.gradle'), ':packages:react-native:ReactAndroid');
    writeFileSync(join(uiDir, 'android/keep'), 'existing Android project');
    const result = run({ failPhase });
    assert.equal(result.status, failPhase ? 1 : 0, result.stderr);
    assert.equal(readFileSync(join(uiDir, 'android/keep'), 'utf8'), 'existing Android project');
    assert.equal(resolveReactNativeAndroidArtifact({ uiDir, env }).available, !failPhase);
    assert.equal(result.calls.length, 1);
  }
});

test('a cleanup failure is reported beside the successful publication or original Gradle failure', t => {
  for (const failPhase of ['', 'gradle']) {
    const { uiDir, env, run } = createPublisherWorkspace(t);
    const result = run({ failPhase, failCleanup: true });
    assert.equal(result.status, failPhase ? 1 : 0, result.stderr);
    assert.equal(resolveReactNativeAndroidArtifact({ uiDir, env }).available, !failPhase);
    assert.match(result.stderr, /simulated Android cleanup failure/);
    if (failPhase) assert.match(result.stderr, /gradle exit 9/);
    else assert.match(result.stdout, /published react-android-/);
  }
});
