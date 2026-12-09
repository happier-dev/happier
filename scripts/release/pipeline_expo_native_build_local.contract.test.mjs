import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { androidElfFixture } from '../pipeline/expo/fixtures/android-elf.mjs';

const repoRoot = path.resolve(import.meta.dirname, '..', '..');
const PIPELINE_TEST_TIMEOUT_MS = 120_000;

function writeExecutable(filePath, content) {
  fs.writeFileSync(filePath, content, { encoding: 'utf8', mode: 0o700 });
}

function cachedReactNativeAndroidArtifactEnv(dir) {
  const { resolveReactNativeAndroidArtifact } = createRequire(import.meta.url)('../../apps/ui/plugins/withReactNativeAndroidArtifact.js');
  const env = { ...process.env, HAPPIER_REACT_NATIVE_ANDROID_ARTIFACTS_DIR: path.join(dir, 'react-native-artifacts') };
  const artifact = resolveReactNativeAndroidArtifact({ uiDir: path.join(repoRoot, 'apps/ui'), env });
  assert.ok(artifact.key, artifact.reason);
  // Match the artifact owner's cache-hit fixture, using this checkout's real key.
  // EAS is the process boundary under test; preparation lifecycle tests live at the owner.
  const version = artifact.inputs.reactNativeVersion;
  const versionDir = path.join(artifact.mavenDir, 'com/facebook/react/react-android', version);
  fs.mkdirSync(versionDir, { recursive: true });
  fs.writeFileSync(path.join(versionDir, `react-android-${version}.module`), '{}');
  fs.writeFileSync(path.join(artifact.artifactDir, 'artifact.json'), JSON.stringify({ key: artifact.key }));
  return env;
}

test('expo native-build allows local iOS dry-runs without requiring fastlane or cocoapods', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'happier-pipeline-eas-local-ios-dry-run-'));
  const binDir = path.join(dir, 'bin');
  fs.mkdirSync(binDir, { recursive: true });

  const outJson = path.join(dir, 'out.json');
  const artifactOut = path.join(dir, 'app.ipa');

  const npxPath = path.join(binDir, 'npx');
  writeExecutable(
    npxPath,
    [
      '#!/bin/sh',
      'set -eu',
      'echo "NPX $*"',
      'if printf "%s\\n" "$*" | grep -q "fingerprint:generate"; then',
      '  echo \'{"hash":"fp-local-dry-run-test","sources":[],"fileHookTransformConfig":{}}\'',
      '  exit 0',
      'fi',
      'exit 0',
      '',
    ].join('\n'),
  );

  const stdout = execFileSync(
    process.execPath,
    [
      path.join(repoRoot, 'scripts', 'pipeline', 'expo', 'native-build.mjs'),
      '--platform',
      'ios',
      '--profile',
      'production',
      '--out',
      outJson,
      '--build-mode',
      'local',
      '--artifact-out',
      artifactOut,
      '--dry-run',
    ],
    {
      cwd: repoRoot,
      env: {
        ...process.env,
        PATH: binDir,
        EXPO_TOKEN: 'test-token',
      },
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: PIPELINE_TEST_TIMEOUT_MS,
    },
  );

  assert.match(stdout, /\[pipeline\] expo native build:/);
  assert.doesNotMatch(stdout, /fastlane is required for local iOS builds/i);
  assert.doesNotMatch(stdout, /cocoapods is required for local iOS builds/i);
  assert.match(stdout, /\[dry-run\].*--local/);
});

test('expo native-build preserves a small ZIP artifact when only EAS cleanup fails', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'happier-pipeline-eas-local-cleanup-noise-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const binDir = path.join(dir, 'bin');
  fs.mkdirSync(binDir, { recursive: true });

  const outJson = path.join(dir, 'out.json');
  const artifactOut = path.join(dir, 'app.apk');
  const fixture = path.join(dir, 'fixture.apk');
  // A small ZIP with AndroidManifest.xml: archive length is not a validity contract.
  fs.writeFileSync(fixture, Buffer.from('UEsDBBQAAAAAAOGzXV0W4xE2KQAAACkAAAATAAAAQW5kcm9pZE1hbmlmZXN0LnhtbDxtYW5pZmVzdCBwYWNrYWdlPSJkZXYuaGFwcGllci5maXh0dXJlIi8+UEsBAhQDFAAAAAAA4bNdXRbjETYpAAAAKQAAABMAAAAAAAAAAAAAAIABAAAAAEFuZHJvaWRNYW5pZmVzdC54bWxQSwUGAAAAAAEAAQBBAAAAWgAAAAAA', 'base64'));
  execFileSync('unzip', ['-t', fixture], { stdio: 'pipe' });

  const npxPath = path.join(binDir, 'npx');
  writeExecutable(
    npxPath,
    [
      '#!/usr/bin/env bash',
      'set -euo pipefail',
      'echo "NPX $*"',
      'if printf "%s\\n" "$*" | grep -q "fingerprint:generate"; then',
      '  echo \'{"hash":"fp-local-cleanup-test","sources":[],"fileHookTransformConfig":{}}\'',
      '  exit 0',
      'fi',
      'out=""',
      'for ((i=1;i<=$#;i++)); do',
      '  if [ "${!i}" = "--output" ]; then',
      '    j=$((i+1))',
      '    out="${!j}"',
      '  fi',
      'done',
      'if [ -z "${out}" ]; then echo "missing --output" >&2; exit 1; fi',
      'mkdir -p "$(dirname "${out}")"',
      `cp ${JSON.stringify(fixture)} "\${out}"`,
      "echo \"ENOTEMPTY: directory not empty, rmdir '/tmp/eas-local-build/.git'\" >&2",
      'echo "Error: ENOTEMPTY: directory not empty, rmdir \'/tmp/eas-local-build/.git\'" >&2',
      'exit 1',
      '',
    ].join('\n'),
  );

  const env = {
    ...cachedReactNativeAndroidArtifactEnv(dir),
    PATH: `${binDir}:${process.env.PATH ?? ''}`,
    EXPO_TOKEN: 'test-token',
  };

  const stdout = execFileSync(
    process.execPath,
    [
      path.join(repoRoot, 'scripts', 'pipeline', 'expo', 'native-build.mjs'),
      '--platform',
      'android',
      '--profile',
      'preview-apk',
      '--out',
      outJson,
      '--build-mode',
      'local',
      '--artifact-out',
      artifactOut,
    ],
    { cwd: repoRoot, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: PIPELINE_TEST_TIMEOUT_MS },
  );

  assert.match(stdout, /NPX --yes eas-cli@/);
  assert.ok(fs.existsSync(artifactOut), 'expected local build artifact to be preserved');

  const parsed = JSON.parse(fs.readFileSync(outJson, 'utf8'));
  assert.equal(parsed.mode, 'local');
  assert.equal(parsed.platform, 'android');
  assert.equal(parsed.profile, 'preview-apk');
});

test('local Android exports the AAB and APK separately from one EAS invocation', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'happier-combined-android-'));
  try {
    const bin = path.join(dir, 'bin');
    fs.mkdirSync(bin);
    // EAS 18.0.1 local-build-plugin exports APPLICATION_ARCHIVE and BUILD_ARTIFACTS
    // separately. Its --output overrides both destinations, so it must be omitted.
    writeExecutable(path.join(bin, 'npx'), `#!/usr/bin/env bash
set -eu
if [[ "$*" == *fingerprint:generate* ]]; then
  echo '{"hash":"combined-test","sources":[],"fileHookTransformConfig":{}}'
  exit 0
fi
[[ "$*" != *--output* ]]
[[ -n "\${EAS_LOCAL_BUILD_ARTIFACTS_DIR:-}" ]]
echo invoked >> "$COMBINED_BUILD_LOG"
cp "$AAB_FIXTURE" "$EAS_LOCAL_BUILD_ARTIFACTS_DIR/build-1.aab"
printf apk > "$EAS_LOCAL_BUILD_ARTIFACTS_DIR/build-2.apk"
`);
    const aab = path.join(dir, 'app.aab');
    const apk = path.join(dir, 'app.apk');
    const json = path.join(dir, 'native.json');
    const fixture = path.join(dir, 'fixture.aab');
    fs.writeFileSync(path.join(dir, 'libfixture.so'), androidElfFixture('16k'));
    execFileSync('python3', ['-c', `import sys, zipfile
with zipfile.ZipFile(sys.argv[1], 'w') as archive:
 archive.write(sys.argv[2], 'base/lib/arm64-v8a/libfixture.so')
 archive.writestr('BundleConfig.pb', bytes.fromhex('1206120408011002'))
 archive.writestr('fixture-padding', bytes(2*1024*1024))`, fixture, path.join(dir, 'libfixture.so')]);
    for (const command of ['pnpm', 'yarn']) writeExecutable(path.join(bin, command), `#!/bin/sh\nprintf '%s\\n' '{"hash":"combined-test","sources":[]}'\n`);
    execFileSync(process.execPath, [path.join(repoRoot, 'scripts/pipeline/expo/native-build.mjs'),
      '--platform', 'android', '--profile', 'production', '--out', json,
      '--build-mode', 'local', '--artifact-out', aab, '--apk-artifact-out', apk], {
      cwd: repoRoot, env: { ...cachedReactNativeAndroidArtifactEnv(dir), PATH: `${bin}:${process.env.PATH}`, CI: 'true', HAPPIER_PIPELINE_STAGE_EAS_LOCAL_BUILD: '0', AAB_FIXTURE: fixture, COMBINED_BUILD_LOG: path.join(dir, 'calls') },
      stdio: 'pipe', timeout: PIPELINE_TEST_TIMEOUT_MS,
    });
    assert.deepEqual(fs.readFileSync(aab), fs.readFileSync(fixture));
    assert.equal(fs.readFileSync(apk, 'utf8'), 'apk');
    assert.equal(fs.readFileSync(path.join(dir, 'calls'), 'utf8'), 'invoked\n');
    const result = JSON.parse(fs.readFileSync(json));
    assert.equal(result.artifactPath, aab);
    assert.equal(result.apkArtifactPath, apk);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
