import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import YAML from 'yaml';
const require = createRequire(import.meta.url);
const plugin = require('../../apps/ui/plugins/withAndroidReactNativeArchitectures.js');
const workflow = (name) => YAML.parse(fs.readFileSync(new URL(`../../.github/workflows/${name}`, import.meta.url), 'utf8'));

test('APK ABI splits select arm64 without changing the AAB native architecture property', async (t) => {
  const previous = process.env.HAPPIER_ANDROID_APK_ARCHS;
  const previousBuild = process.env.ORG_GRADLE_PROJECT_reactNativeArchitectures;
  delete process.env.ORG_GRADLE_PROJECT_reactNativeArchitectures;
  t.after(() => { if (previousBuild === undefined) delete process.env.ORG_GRADLE_PROJECT_reactNativeArchitectures; else process.env.ORG_GRADLE_PROJECT_reactNativeArchitectures = previousBuild; });
  t.after(() => { if (previous === undefined) delete process.env.HAPPIER_ANDROID_APK_ARCHS; else process.env.HAPPIER_ANDROID_APK_ARCHS = previous; });
  const applyMod = async (contents, architectures) => {
    process.env.HAPPIER_ANDROID_APK_ARCHS = architectures;
    const config = plugin({ name: 'fixture', slug: 'fixture' });
    const properties = [{ type: 'property', key: 'reactNativeArchitectures', value: 'armeabi-v7a,arm64-v8a,x86,x86_64' }];
    const configured = await config.mods.android.gradleProperties({ ...config, modRequest: { introspect: false }, modResults: properties });
    assert.equal(configured.modResults.find(property => property.key === 'reactNativeArchitectures').value, 'armeabi-v7a,arm64-v8a,x86,x86_64');
    const result = await config.mods.android.appBuildGradle({ ...config, modRequest: { introspect: false }, modResults: { language: 'groovy', contents } });
    return result.modResults.contents;
  };
  const source = 'android { defaultConfig { applicationId "dev.happier.app" } }';
  const result = await applyMod(source, 'arm64-v8a');
  assert.ok(result.includes(source));
  assert.match(result, /android\.splits\.abi/);
  assert.match(result, /include ['"]arm64-v8a['"]/);
  assert.match(result, /universalApk false/);
  assert.equal(await applyMod(result, 'arm64-v8a'), result);
  assert.equal(await applyMod(source, ''), source);
});

test('store releases build and publish APKs independently from APK profiles', () => {
  const ui = workflow('promote-ui.yml').jobs;
  const evaluate = (expression, inputs) => Function('inputs', 'needs', 'cancelled', `return ${expression.replace(/^\$\{\{\s*|\s*\}\}$/g, '')};`)(inputs, {validate_candidate:{result:'success'}}, () => false);
  const fresh = {expo_action:'native_submit', ui_native_ios_complete:false, ui_native_android_complete:false, ui_apk_complete:false};
  assert.equal(evaluate(ui.mobile_apk_release.if, fresh), true);
  assert.equal(evaluate(ui.mobile_apk_release.if, {...fresh, ui_native_android_complete:true}), true);
  assert.equal(evaluate(ui.mobile_apk_release.if, {...fresh, ui_apk_complete:true}), false);
  assert.match(ui.mobile_apk_release.with.profile, /-apk/);
  assert.equal(ui.mobile_native.with.build_android_apk, undefined);
  assert.equal(ui.mobile_native.with.publish_apk_release, 'false');
  const channel = workflow('release-channel.yml').jobs;
  assert.equal(channel.publish_ui_native.with.build_android_apk, undefined);
  assert.doesNotMatch(channel.publish_ui_apk.if, /resume_ui_native_android_complete == 'true'/);
  assert.match(channel.publish_ui_apk.with.profile, /-apk/);
});

test('store profile cloud builds preserve cloud artifact handling', () => {
  const output = execFileSync(process.execPath, [new URL('../pipeline/expo/native-build.mjs', import.meta.url).pathname,
    '--platform', 'android', '--profile', 'production', '--build-mode', 'cloud',
    '--artifact-out', '/tmp/happier-cloud.aab', '--out', '/tmp/happier-cloud.json', '--dry-run'], {
    cwd: new URL('../..', import.meta.url).pathname, env: { ...process.env, EXPO_TOKEN: 'test-token' }, encoding: 'utf8',
  });
  assert.match(output, /mode=cloud/);
});
