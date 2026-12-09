import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { createAndroidAabFixture } from './fixtures/android-elf.mjs';

for (const alignment of ['4k', '16k']) {
  test(`local Android builds ${alignment === '4k' ? 'reject a 4KB AAB' : 'record a 16KB AAB'}`, (t) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'native-build-page-size-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const { resolveReactNativeAndroidArtifact } = createRequire(import.meta.url)('../../../apps/ui/plugins/withReactNativeAndroidArtifact.js');
    const env = { ...process.env, HAPPIER_REACT_NATIVE_ANDROID_ARTIFACTS_DIR: path.join(dir, 'react-native-artifacts') };
    const cachedArtifact = resolveReactNativeAndroidArtifact({ uiDir: path.resolve(import.meta.dirname, '../../../apps/ui'), env });
    assert.ok(cachedArtifact.key, cachedArtifact.reason);
    // Keep real preparation enabled while isolating the EAS/ELF boundary from generated android/ state.
    const version = cachedArtifact.inputs.reactNativeVersion;
    const versionDir = path.join(cachedArtifact.mavenDir, 'com/facebook/react/react-android', version);
    fs.mkdirSync(versionDir, { recursive: true });
    fs.writeFileSync(path.join(versionDir, `react-android-${version}.module`), '{}');
    fs.writeFileSync(path.join(cachedArtifact.artifactDir, 'artifact.json'), JSON.stringify({ key: cachedArtifact.key }));
    const fixture = createAndroidAabFixture(dir, { alignment });
    const artifact = path.join(dir, 'build.aab');
    const output = path.join(dir, 'build.json');
    // Stub the build tools, then run real artifact verification on a compiled ELF fixture.
    fs.writeFileSync(path.join(dir, 'pnpm'), `#!/bin/sh\nprintf '%s\\n' '{"hash":"${'b'.repeat(40)}","sources":[]}'\n`, { mode: 0o700 });
    fs.writeFileSync(path.join(dir, 'npx'), `#!/bin/sh
if [ -n "\${EAS_LOCAL_BUILD_ARTIFACTS_DIR:-}" ]; then
  cp "$AAB_FIXTURE" "$EAS_LOCAL_BUILD_ARTIFACTS_DIR/build.aab"
  printf apk > "$EAS_LOCAL_BUILD_ARTIFACTS_DIR/build.apk"
  exit 0
fi
while [ "$#" -gt 0 ]; do
  if [ "$1" = '--output' ]; then exec cp "$AAB_FIXTURE" "$2"; fi
  shift
done
exit 1
`, { mode: 0o700 });
    const result = spawnSync(process.execPath, [path.join(import.meta.dirname, 'native-build.mjs'),
      '--platform', 'android', '--profile', 'production', '--build-mode', 'local', '--local-runtime', 'host',
      '--artifact-out', artifact, '--out', output], {
      cwd: path.resolve(import.meta.dirname, '../../..'),
      encoding: 'utf8',
      env: { ...env, PATH: `${dir}:${process.env.PATH}`, CI: 'true', HAPPIER_PIPELINE_STAGE_EAS_LOCAL_BUILD: '0', AAB_FIXTURE: fixture },
    });

    if (alignment === '4k') {
      assert.equal(result.status, 1, result.stdout + result.stderr);
      assert.match(result.stderr, /LOAD alignment 4096/);
      assert.equal(fs.existsSync(output), false);
    } else {
      assert.equal(result.status, 0, result.stdout + result.stderr);
      assert.equal(JSON.parse(fs.readFileSync(output, 'utf8')).artifactPath, artifact);
    }
  });
}
