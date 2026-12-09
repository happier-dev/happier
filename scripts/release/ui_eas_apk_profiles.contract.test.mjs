import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const architecturePlugin = require('../../apps/ui/plugins/withAndroidReactNativeArchitectures.js');

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '..', '..');

function readEasJson() {
  const easPath = path.resolve(repoRoot, 'apps', 'ui', 'eas.json');
  return JSON.parse(fs.readFileSync(easPath, 'utf8'));
}

test('EAS apk build profiles use assembleRelease (no interactive prompt in non-interactive builds)', async () => {
  const eas = readEasJson();
  const build = eas?.build ?? {};

  for (const profileName of ['internalpreview-apk', 'publicdev-apk', 'preview-apk', 'production-apk']) {
    const profile = build?.[profileName] ?? {};
    const android = profile?.android ?? {};
    assert.equal(android.buildType, 'apk', `${profileName} should set android.buildType=apk`);

    const gradleCommand = String(android.gradleCommand ?? '');
    assert.ok(gradleCommand, `${profileName} should override android.gradleCommand for apk builds`);
    assert.match(gradleCommand, /assembleRelease/i, `${profileName} gradleCommand should run assembleRelease`);
    assert.doesNotMatch(gradleCommand, /bundle/i, `${profileName} gradleCommand must not include bundleRelease`);
  }
});

test('production APK profiles keep arm64 and release shrinking enabled', () => {
  const eas = readEasJson();
  for (const profileName of ['production-apk', 'production-preview-apk']) {
    const env = eas.build[profileName].env;
    assert.equal(env.HAPPIER_ANDROID_BUILD_ARCHS, 'arm64-v8a', profileName);
    assert.equal(env.HAPPIER_ANDROID_ENABLE_MINIFY, '1', profileName);
    assert.equal(env.HAPPIER_ANDROID_ENABLE_SHRINK_RESOURCES, '1', profileName);
    assert.match(env.HAPPIER_ANDROID_GRADLE_JVMARGS, /-Xmx4096m/, profileName);
  }
});

test('Android release native modules inherit the app NDK and profile architectures', () => {
  for (const relativePath of [
    'packages/sherpa-native/android/build.gradle',
    'apps/ui/modules/happier-crypto-worker/android/build.gradle',
  ]) {
    const gradle = fs.readFileSync(path.join(repoRoot, relativePath), 'utf8');
    assert.match(gradle, /ndkVersion rootProject\.ext\.ndkVersion/, relativePath);
    assert.match(gradle, /project\.findProperty\("reactNativeArchitectures"\)\?\.split\(","\)/, relativePath);
    assert.match(gradle, /abiFilters\(\*reactNativeArchitectures\)/, relativePath);
  }
});

test('store Android profiles build an ARM-only AAB and arm64 APK together', async (t) => {
  const previous = process.env.HAPPIER_ANDROID_BUILD_ARCHS;
  t.after(() => {
    if (previous === undefined) delete process.env.HAPPIER_ANDROID_BUILD_ARCHS;
    else process.env.HAPPIER_ANDROID_BUILD_ARCHS = previous;
  });
  const eas = readEasJson();
  const profileNames = ['production', 'preview', 'production-preview'];
  if (eas.build.alpha) profileNames.push('alpha');
  for (const profileName of profileNames) {
    const profile = eas.build[profileName];
    assert.match(profile.android?.gradleCommand ?? '', /:app:bundleRelease :app:assembleRelease/, profileName);
    assert.equal(profile.android.applicationArchivePath, 'android/app/build/outputs/bundle/release/*.aab', profileName);
    assert.deepEqual(profile.android.buildArtifactPaths, ['android/app/build/outputs/apk/release/*arm64-v8a*.apk'], profileName);
    assert.equal(profile.buildArtifactPaths, undefined, `${profileName}: Android artifacts must not reach iOS`);
    assert.equal(profile.env.HAPPIER_ANDROID_APK_ARCHS, 'arm64-v8a', profileName);
    if (profile.env.HAPPIER_ANDROID_BUILD_ARCHS === undefined) delete process.env.HAPPIER_ANDROID_BUILD_ARCHS;
    else process.env.HAPPIER_ANDROID_BUILD_ARCHS = profile.env.HAPPIER_ANDROID_BUILD_ARCHS;
    const config = architecturePlugin({ name: 'fixture', slug: 'fixture' });
    const result = await config.mods.android.gradleProperties({
      ...config,
      modRequest: { introspect: false },
      modResults: [{ type: 'property', key: 'reactNativeArchitectures', value: 'armeabi-v7a,arm64-v8a,x86,x86_64' }],
    });
    assert.equal(result.modResults.find(property => property.key === 'reactNativeArchitectures').value, 'armeabi-v7a,arm64-v8a', profileName);
    assert.equal(profile.env.HAPPIER_ANDROID_ENABLE_MINIFY, '1', profileName);
    assert.equal(profile.env.HAPPIER_ANDROID_ENABLE_SHRINK_RESOURCES, '1', profileName);
  }
});

test('alpha APK archive selection overrides the inherited store AAB path', () => {
  const eas = readEasJson();
  assert.equal(eas.build['alpha-apk'].android.applicationArchivePath, 'android/app/build/outputs/apk/release/*arm64-v8a*.apk');
  assert.deepEqual(eas.build['alpha-apk'].android.buildArtifactPaths, []);
  assert.equal(eas.build['alpha-apk'].buildArtifactPaths, undefined);
});
