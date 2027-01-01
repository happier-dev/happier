import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import url from 'node:url';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';

const require = createRequire(import.meta.url);

function readRepoFile(relPath) {
  const here = path.dirname(url.fileURLToPath(import.meta.url));
  const repoRoot = path.resolve(here, '..', '..', '..');
  return fs.readFileSync(path.join(repoRoot, relPath), 'utf8');
}

function loadUiFingerprintConfig() {
  const here = path.dirname(url.fileURLToPath(import.meta.url));
  const repoRoot = path.resolve(here, '..', '..', '..');
  const abs = path.join(repoRoot, 'apps', 'ui', 'fingerprint.config.js');
  // Ensure this path exists so failures are explicit in tests.
  assert.ok(fs.existsSync(abs), `Expected UI fingerprint config at ${abs}`);
  // eslint-disable-next-line import/no-dynamic-require
  return require(abs);
}

test('patched React Native artifact transport does not change the native fingerprint', async t => {
  const { tmpdir } = await import('node:os');
  const repoRoot = path.resolve(import.meta.dirname, '../../..');
  const uiDir = path.join(repoRoot, 'apps/ui');
  const uiRequire = createRequire(path.join(uiDir, 'package.json'));
  const fingerprintRoot = path.dirname(uiRequire.resolve('@expo/fingerprint/package.json'));
  const { getExpoConfigSourcesAsync } = require(path.join(fingerprintRoot, 'build/sourcer/Expo.js'));
  const { normalizeOptionsAsync } = require(path.join(fingerprintRoot, 'build/Options.js'));
  const { createFingerprintFromSourcesAsync } = require(path.join(fingerprintRoot, 'build/hash/Hash.js'));
  const artifactOwner = require(path.join(uiDir, 'plugins/withReactNativeAndroidArtifact.js'));
  const temporary = fs.mkdtempSync(path.join(tmpdir(), 'native-artifact-fingerprint-'));
  const previous = { APP_ENV: process.env.APP_ENV, HAPPIER_REACT_NATIVE_ANDROID_ARTIFACTS_DIR: process.env.HAPPIER_REACT_NATIVE_ANDROID_ARTIFACTS_DIR };
  t.after(() => {
    for (const [name, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    fs.rmSync(temporary, { recursive: true, force: true });
  });
  process.env.APP_ENV = 'publicdev';
  const options = await normalizeOptionsAsync(uiDir, { platforms: ['android'] });
  // Fingerprinting and EAS prebuild run in different processes. Load each config
  // afresh so app-config module caching cannot hide cold-to-warm transport changes.
  const readConfig = () => JSON.parse(execFileSync(process.execPath, ['-e',
    "console.log(JSON.stringify(require('expo/config').getConfig(process.cwd())))",
  ], { cwd: uiDir, env: process.env, encoding: 'utf8' }).trim().split('\n').at(-1));
  const fingerprint = async config => {
    const sources = await getExpoConfigSourcesAsync(uiDir, config, [], options);
    return createFingerprintFromSourcesAsync(sources.filter(source => source.id === 'expoConfig'), uiDir, options);
  };
  process.env.HAPPIER_REACT_NATIVE_ANDROID_ARTIFACTS_DIR = path.join(temporary, 'cold-cache');
  const cold = await fingerprint(readConfig());
  let warmConfig;
  let warmArtifact;
  for (const cacheName of ['cold-cache', 'different-machine-cache']) {
    process.env.HAPPIER_REACT_NATIVE_ANDROID_ARTIFACTS_DIR = path.join(temporary, cacheName);
    const artifact = artifactOwner.resolveReactNativeAndroidArtifact({ uiDir });
    warmArtifact = artifact;
    assert.ok(artifact.key, artifact.reason);
    const version = artifact.inputs.reactNativeVersion;
    const versionDir = path.join(artifact.mavenDir, 'com/facebook/react/react-android', version);
    fs.mkdirSync(versionDir, { recursive: true });
    fs.writeFileSync(path.join(versionDir, `react-android-${version}.module`), '{}');
    fs.writeFileSync(path.join(artifact.artifactDir, 'artifact.json'), JSON.stringify({ key: artifact.key }));
    warmConfig = readConfig();
    const warm = await fingerprint(warmConfig);
    assert.equal(warm.hash, cold.hash, `artifact availability/cache location changed expoConfig fingerprint (${cacheName})`);
  }
  // Artifact identity is native input even though availability and local paths are not.
  const changed = structuredClone(warmConfig);
  const descriptor = changed.exp.plugins.find(plugin => Array.isArray(plugin) && plugin[1]?.key?.startsWith('react-android-'));
  assert.ok(descriptor, 'actual app config must carry the artifact owner descriptor');
  descriptor[1].key = artifactOwner.computeReactNativeAndroidArtifactKey({
    ...warmArtifact.inputs,
    patchContents: `${warmArtifact.inputs.patchContents}\n+native source changed\n`,
  });
  assert.notEqual((await fingerprint(changed)).hash, cold.hash);
});

test('UI fingerprint config canonicalizes eas.json by APP_ENV', () => {
  const config = loadUiFingerprintConfig();
  assert.equal(typeof config?.fileHookTransform, 'function', 'Expected fingerprint.config.js to export fileHookTransform');

  const easJson = readRepoFile('apps/ui/eas.json');

  const originalAppEnv = process.env.APP_ENV;
  try {
    process.env.APP_ENV = 'publicdev';
    const out = config.fileHookTransform(
      { type: 'file', filePath: 'eas.json' },
      Buffer.from(easJson, 'utf8'),
      true,
      'utf8',
    );
    assert.equal(typeof out, 'string', 'Expected eas.json transform to return a string at EOF');
    const parsed = JSON.parse(out);
    const keys = Object.keys(parsed?.build ?? {});
    assert.ok(keys.includes('base'), 'Expected canonical eas.json to keep build.base');
    assert.ok(keys.includes('publicdev'), 'Expected canonical eas.json to keep publicdev build profile');
    assert.ok(keys.includes('publicdev-apk'), 'Expected canonical eas.json to keep publicdev-apk build profile');
    assert.ok(!keys.includes('internaldev'), 'Expected canonical eas.json to drop unrelated internaldev build profile');
    assert.ok(!keys.includes('preview'), 'Expected canonical eas.json to drop unrelated preview build profile');
    assert.ok(!keys.includes('production'), 'Expected canonical eas.json to drop unrelated production build profile');
  } finally {
    if (originalAppEnv === undefined) delete process.env.APP_ENV;
    else process.env.APP_ENV = originalAppEnv;
  }
});

test('UI fingerprint config keeps inherited profiles (e.g. canary extends internalpreview) when APP_ENV matches', () => {
  const config = loadUiFingerprintConfig();
  const easJson = readRepoFile('apps/ui/eas.json');

  const originalAppEnv = process.env.APP_ENV;
  try {
    process.env.APP_ENV = 'internalpreview';
    const out = config.fileHookTransform(
      { type: 'file', filePath: 'eas.json' },
      Buffer.from(easJson, 'utf8'),
      true,
      'utf8',
    );
    assert.equal(typeof out, 'string', 'Expected eas.json transform to return a string at EOF');
    const parsed = JSON.parse(out);
    const keys = Object.keys(parsed?.build ?? {});
    assert.ok(keys.includes('internalpreview'), 'Expected canonical eas.json to keep internalpreview build profile');
    assert.ok(keys.includes('canary'), 'Expected canonical eas.json to keep canary build profile (inherits internalpreview APP_ENV)');
    assert.ok(keys.includes('canary-apk'), 'Expected canonical eas.json to keep canary-apk build profile (inherits internalpreview APP_ENV)');
  } finally {
    if (originalAppEnv === undefined) delete process.env.APP_ENV;
    else process.env.APP_ENV = originalAppEnv;
  }
});

test('UI fingerprint config canonicalizes appVariantConfig.cjs by APP_ENV', () => {
  const config = loadUiFingerprintConfig();
  assert.equal(typeof config?.fileHookTransform, 'function', 'Expected fingerprint.config.js to export fileHookTransform');

  const variantSrc = readRepoFile('apps/ui/appVariantConfig.cjs');

  const originalAppEnv = process.env.APP_ENV;
  try {
    process.env.APP_ENV = 'publicdev';
    const out = config.fileHookTransform(
      { type: 'file', filePath: 'appVariantConfig.cjs' },
      Buffer.from(variantSrc, 'utf8'),
      true,
      'utf8',
    );
    assert.equal(typeof out, 'string', 'Expected appVariantConfig.cjs transform to return a string at EOF');
    assert.match(out, /publicdev/i, 'Expected canonical variant representation to mention publicdev');
    assert.ok(!out.toLowerCase().includes('internalpreview'), 'Expected canonical variant representation to avoid unrelated variants');
  } finally {
    if (originalAppEnv === undefined) delete process.env.APP_ENV;
    else process.env.APP_ENV = originalAppEnv;
  }
});

test('UI fingerprint config is a no-op when APP_ENV is missing', () => {
  const config = loadUiFingerprintConfig();
  const easJson = readRepoFile('apps/ui/eas.json');

  const originalAppEnv = process.env.APP_ENV;
  try {
    delete process.env.APP_ENV;
    const out = config.fileHookTransform(
      { type: 'file', filePath: 'eas.json' },
      Buffer.from(easJson, 'utf8'),
      true,
      'utf8',
    );
    // We intentionally allow pass-through in this case so local tooling is not surprised.
    assert.equal(out.toString(), easJson);
  } finally {
    if (originalAppEnv === undefined) delete process.env.APP_ENV;
    else process.env.APP_ENV = originalAppEnv;
  }
});

test('UI fingerprint config strips volatile extra.app keys from expoConfig contents', () => {
  const config = loadUiFingerprintConfig();
  assert.equal(typeof config?.fileHookTransform, 'function', 'Expected fingerprint.config.js to export fileHookTransform');

  const expoConfigA = {
    name: 'Happier (dev)',
    runtimeVersion: { policy: 'fingerprint' },
    extra: {
      app: {
        variant: 'preview',
        identityVariant: 'publicdev',
        postHogKey: 'phc_abc',
        revenueCatAppleKey: 'rc_apple_1',
        revenueCatGoogleKey: 'rc_google_1',
        voiceVadAssetDirectory: 'assets/voice-vad/web-release-1',
      },
    },
  };
  const expoConfigB = {
    ...expoConfigA,
    extra: {
      ...expoConfigA.extra,
      app: {
        ...expoConfigA.extra.app,
        postHogKey: 'phc_def',
        revenueCatAppleKey: 'rc_apple_2',
        revenueCatGoogleKey: 'rc_google_2',
        voiceVadAssetDirectory: 'assets/voice-vad/web-release-2',
      },
    },
  };

  const originalAppEnv = process.env.APP_ENV;
  try {
    process.env.APP_ENV = 'publicdev';
    const outA = config.fileHookTransform(
      { type: 'contents', id: 'expoConfig' },
      Buffer.from(JSON.stringify(expoConfigA), 'utf8'),
      true,
      'utf8',
    );
    const outB = config.fileHookTransform(
      { type: 'contents', id: 'expoConfig' },
      Buffer.from(JSON.stringify(expoConfigB), 'utf8'),
      true,
      'utf8',
    );

    assert.equal(typeof outA, 'string', 'Expected expoConfig transform to return a string at EOF');
    assert.equal(typeof outB, 'string', 'Expected expoConfig transform to return a string at EOF');

    assert.equal(outA, outB, 'Expected volatile keys to be removed so output stays stable across env value changes');

    const parsed = JSON.parse(outA);
    assert.equal(parsed?.extra?.app?.variant, 'preview');
    assert.equal(parsed?.extra?.app?.identityVariant, 'publicdev');
    assert.equal('postHogKey' in (parsed?.extra?.app ?? {}), false);
    assert.equal('revenueCatAppleKey' in (parsed?.extra?.app ?? {}), false);
    assert.equal('revenueCatGoogleKey' in (parsed?.extra?.app ?? {}), false);
  } finally {
    if (originalAppEnv === undefined) delete process.env.APP_ENV;
    else process.env.APP_ENV = originalAppEnv;
  }
});

test('UI fingerprint config defines ignorePaths for EAS-managed prebuild output and volatile native artifacts', () => {
  const config = loadUiFingerprintConfig();

  // When EAS runs `expo prebuild`, it generates `android/` and `ios/` directories during the build.
  // The fingerprint runtimeVersion policy must stay stable between the machine that schedules the build
  // and the EAS worker that performs the build.
  assert.ok(Array.isArray(config?.ignorePaths), 'Expected fingerprint.config.js to export ignorePaths[]');

  const ignorePaths = config.ignorePaths.map((p) => String(p));

  // Ignore the generated native directories (both the dir source and its contents).
  assert.ok(ignorePaths.includes('android'), 'Expected ignorePaths to ignore the android dir source');
  assert.ok(
    ignorePaths.includes('android/**/*') || ignorePaths.includes('android/**'),
    'Expected ignorePaths to ignore android prebuild output',
  );
  assert.ok(ignorePaths.includes('ios'), 'Expected ignorePaths to ignore the ios dir source');
  assert.ok(ignorePaths.includes('ios/**/*') || ignorePaths.includes('ios/**'), 'Expected ignorePaths to ignore ios prebuild output');

  // Ignore libsodium build outputs which can differ across environments (macOS vs Linux).
  assert.ok(
    ignorePaths.some((p) => p.includes('react-native-libsodium') && p.includes('libsodium') && p.includes('build')),
    'Expected ignorePaths to ignore react-native-libsodium libsodium/build outputs',
  );
  assert.ok(
    ignorePaths.some((p) => p.includes('react-native-enriched-markdown') && p.includes('/generated')),
    'Expected ignorePaths to ignore react-native-enriched-markdown generated native code',
  );
  assert.ok(
    ignorePaths.some((p) => p.includes('react-native-unistyles') && p.includes('nitrogen/generated')),
    'Expected ignorePaths to ignore react-native-unistyles generated native code',
  );

  const terminalGeneratedDestinations = [
    'node_modules/@happier-dev/terminal-native/ios/Vendor/GhosttyKit.xcframework',
    'node_modules/@happier-dev/terminal-native/ios/Vendor/GhosttyKit.xcframework/**/*',
    'node_modules/@happier-dev/terminal-native/ios/Vendor/GhosttyKit.xcframework.zip',
    'node_modules/@happier-dev/terminal-native/android/termux/vendor',
    'node_modules/@happier-dev/terminal-native/android/termux/vendor/**/*',
  ];
  for (const destination of terminalGeneratedDestinations) {
    assert.ok(ignorePaths.includes(destination), `Expected fingerprint to ignore generated terminal input destination ${destination}`);
  }
  assert.equal(
    ignorePaths.some((p) => p === 'node_modules/@happier-dev/terminal-native' || p === '**/node_modules/@happier-dev/terminal-native'),
    false,
    'Terminal native policy, materializer, and Expo plugin source must remain fingerprinted.',
  );
  for (const sourcePath of [
    'node_modules/@happier-dev/terminal-native/native-renderers.json',
    'node_modules/@happier-dev/terminal-native/scripts/materializeNativeBuildInputs.mjs',
    'plugins/withTerminalNativeBuildInputs.js',
  ]) {
    assert.equal(ignorePaths.includes(sourcePath), false, `Expected ${sourcePath} to remain fingerprinted.`);
  }
});

test('store fingerprint ignores release labels and counters while retaining native configuration', async () => {
  const { createRequire } = await import('node:module');
  const require = createRequire(import.meta.url);
  const config = require('../../../apps/ui/fingerprint.config.js');
  const original = process.env.APP_ENV;
  process.env.APP_ENV = 'production';
  try {
    const transform = (value) => config.fileHookTransform({ type: 'contents', id: 'expoConfig' }, Buffer.from(JSON.stringify(value)), true, 'utf8');
    const baseline = { version: '0.2.25', runtimeVersion: 'runtime-a', ios: { buildNumber: '1' }, android: { versionCode: 1 }, plugins: ['native-a'] };
    assert.equal(transform(baseline), transform({ ...baseline, version: '0.2.28', runtimeVersion: 'runtime-b', ios: { buildNumber: '2' }, android: { versionCode: 2 } }));
    assert.notEqual(transform(baseline), transform({ ...baseline, plugins: ['native-b'] }));
  } finally {
    if (original === undefined) delete process.env.APP_ENV; else process.env.APP_ENV = original;
  }
});

test('native autolinking fingerprints ignore dependency discovery order', () => {
  const config = loadUiFingerprintConfig();
  const previous = process.env.APP_ENV;
  process.env.APP_ENV = 'publicdev';
  try {
    const transform = (contents) => config.fileHookTransform({ type: 'contents', id: 'rncoreAutolinkingConfig:ios' }, Buffer.from(JSON.stringify(contents)), true);
    assert.equal(transform({ a: { version: '1' }, b: { version: '2' } }), transform({ b: { version: '2' }, a: { version: '1' } }));
    assert.notEqual(transform({ a: { version: '1' } }), transform({ a: { version: '2' } }));
  } finally {
    if (previous === undefined) delete process.env.APP_ENV;
    else process.env.APP_ENV = previous;
  }
});

test('build-only Android packaging does not change compatibility while native inputs still do', () => {
  const config = loadUiFingerprintConfig();
  const original = process.env.APP_ENV;
  process.env.APP_ENV = 'production';
  try {
    const transform = (filePath, value) => config.fileHookTransform({ type: 'file', filePath }, Buffer.from(value), true);
    const eas = { build: { production: { env: { APP_ENV: 'production' } } } };
    const packaging = structuredClone(eas);
    Object.assign(packaging.build.production.env, { ORG_GRADLE_PROJECT_reactNativeArchitectures: 'armeabi-v7a,arm64-v8a', HAPPIER_ANDROID_ENABLE_MINIFY: '1', HAPPIER_ANDROID_ENABLE_SHRINK_RESOURCES: '1', HAPPIER_ANDROID_GRADLE_JVMARGS: '-Xmx4096m' });
    assert.equal(transform('eas.json', JSON.stringify(eas)), transform('eas.json', JSON.stringify(packaging)));
    packaging.build.production.env.EXPO_APP_BUNDLE_ID = 'other.app';
    assert.notEqual(transform('eas.json', JSON.stringify(eas)), transform('eas.json', JSON.stringify(packaging)));
    const gradlePath = 'modules/happier-crypto-worker/android/build.gradle';
    const gradle = 'android {\n  namespace "dev.happier.cryptoworker"\n  defaultConfig {\n    externalNativeBuild { cmake { cppFlags "-O2" } }\n  }\n}\n';
    const buildOnly = 'def reactNativeArchitectures = project.findProperty("reactNativeArchitectures")?.split(",")\n\n' + gradle.replace('android {', 'android {\n  ndkVersion rootProject.ext.ndkVersion').replace('  defaultConfig {', '  defaultConfig {\n    if (reactNativeArchitectures) {\n      ndk {\n        abiFilters(*reactNativeArchitectures)\n      }\n    }\n');
    assert.equal(transform(gradlePath, gradle), transform(gradlePath, buildOnly));
    assert.notEqual(transform(gradlePath, gradle), transform(gradlePath, buildOnly.replace('cppFlags "-O2"', 'cppFlags "-DNEW_ABI"')));
  } finally {
    if (original === undefined) delete process.env.APP_ENV; else process.env.APP_ENV = original;
  }
});
