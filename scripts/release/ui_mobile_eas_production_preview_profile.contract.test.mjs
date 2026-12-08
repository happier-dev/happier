import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const repoRoot = path.resolve(import.meta.dirname, '..', '..');

test('apps/ui/eas.json defines production-preview profiles (preview runtime variant with production bundle id)', () => {
  const easPath = path.join(repoRoot, 'apps', 'ui', 'eas.json');
  const raw = fs.readFileSync(easPath, 'utf8');
  const eas = JSON.parse(raw);

  const build = eas?.build ?? null;
  assert.equal(typeof build, 'object');

  const prodPreview = build?.['production-preview'] ?? null;
  assert.equal(typeof prodPreview, 'object');
  assert.equal(prodPreview.extends, 'base');
  assert.equal(prodPreview.environment, 'production');
  assert.equal(prodPreview.channel, 'preview');

  // Native identity stays production so production-only native config (domains/intents) remains enabled.
  assert.equal(prodPreview?.env?.APP_ENV, 'production');
  assert.equal(prodPreview?.env?.HAPPIER_APP_VARIANT_OVERRIDE, 'preview');
  assert.equal(prodPreview?.env?.EXPO_UPDATES_CHANNEL, 'preview');
  assert.equal(prodPreview?.env?.EXPO_APP_BUNDLE_ID, 'dev.happier.app');

  const prodPreviewApk = build?.['production-preview-apk'] ?? null;
  assert.equal(typeof prodPreviewApk, 'object');
  assert.equal(prodPreviewApk.extends, 'base');
  assert.equal(prodPreviewApk.environment, 'production');
  assert.equal(prodPreviewApk.channel, 'preview');
  assert.equal(prodPreviewApk.distribution, 'internal');
  assert.equal(prodPreviewApk?.android?.buildType, 'apk');

  assert.equal(prodPreviewApk?.env?.APP_ENV, 'production');
  assert.equal(prodPreviewApk?.env?.HAPPIER_APP_VARIANT_OVERRIDE, 'preview');
  assert.equal(prodPreviewApk?.env?.EXPO_UPDATES_CHANNEL, 'preview');
  assert.equal(prodPreviewApk?.env?.EXPO_APP_BUNDLE_ID, 'dev.happier.app');
});

test('apps/ui/eas.json keeps canonical preview and production profiles on matching channels', () => {
  const easPath = path.join(repoRoot, 'apps', 'ui', 'eas.json');
  const raw = fs.readFileSync(easPath, 'utf8');
  const eas = JSON.parse(raw);

  const build = eas?.build ?? null;
  assert.equal(typeof build, 'object');

  const preview = build?.preview ?? null;
  assert.equal(typeof preview, 'object');
  assert.equal(preview.environment, 'preview');
  assert.equal(preview.channel, 'preview');
  assert.equal(preview.distribution, 'store');
  assert.equal(preview?.env?.APP_ENV, 'preview');
  assert.equal(preview?.env?.HAPPIER_APP_VARIANT_OVERRIDE ?? undefined, undefined);

  const previewApk = build?.['preview-apk'] ?? null;
  assert.equal(typeof previewApk, 'object');
  assert.equal(previewApk.environment, 'preview');
  assert.equal(previewApk.channel, 'preview');
  assert.equal(previewApk.distribution, 'internal');
  assert.equal(previewApk?.android?.buildType, 'apk');
  assert.equal(previewApk?.env?.APP_ENV, 'preview');
  assert.equal(previewApk?.env?.HAPPIER_APP_VARIANT_OVERRIDE ?? undefined, undefined);

  const production = build?.production ?? null;
  assert.equal(typeof production, 'object');
  assert.equal(production.environment, 'production');
  assert.equal(production.channel, 'production');
  assert.equal(production?.android?.resourceClass, 'large');
  assert.equal(production?.env?.APP_ENV, 'production');
  assert.equal(production?.env?.HAPPIER_APP_VARIANT_OVERRIDE ?? undefined, undefined);

  const productionApk = build?.['production-apk'] ?? null;
  assert.equal(typeof productionApk, 'object');
  assert.equal(productionApk.environment, 'production');
  assert.equal(productionApk.channel, 'production');
  assert.equal(productionApk.distribution, 'internal');
  assert.equal(productionApk?.android?.buildType, 'apk');
  assert.equal(productionApk?.env?.APP_ENV, 'production');
  assert.equal(productionApk?.env?.HAPPIER_APP_VARIANT_OVERRIDE ?? undefined, undefined);
});

test('Android release profiles materialize a Gradle daemon heap above the Expo template default', () => {
  const easPath = path.join(repoRoot, 'apps', 'ui', 'eas.json');
  const appConfigPath = path.join(repoRoot, 'apps', 'ui', 'app.config.js');
  const eas = JSON.parse(fs.readFileSync(easPath, 'utf8'));
  const appConfig = fs.readFileSync(appConfigPath, 'utf8');

  assert.match(eas?.build?.base?.env?.HAPPIER_ANDROID_GRADLE_JVMARGS ?? '', /-Xmx(?:4\d{3}|[4-9]g)/i);
  assert.match(
    appConfig,
    /shouldUseAndroidReleaseShrinkerPlugin\s*=\s*[^;]*androidGradleJvmArgsOverride/,
    'the app config must materialize the heap override into generated android/gradle.properties',
  );
});

test('apps/ui/eas.json has no duplicate keys that would silently drop build settings', () => {
  const raw = fs.readFileSync(path.join(repoRoot, 'apps', 'ui', 'eas.json'), 'utf8');
  // JSON.parse keeps the last duplicate; scan each object's own keys instead.
  const duplicates = [];
  const stack = [];
  for (const match of raw.matchAll(/[{}]|"((?:[^"\\]|\\.)*)"\s*:/g)) {
    if (match[0] === '{') stack.push(new Set());
    else if (match[0] === '}') stack.pop();
    else if (stack.length) {
      const keys = stack[stack.length - 1];
      if (keys.has(match[1])) duplicates.push(match[1]);
      keys.add(match[1]);
    }
  }
  assert.deepEqual(duplicates, []);
  assert.equal(JSON.parse(raw).build.production.android.resourceClass, 'large');
});
