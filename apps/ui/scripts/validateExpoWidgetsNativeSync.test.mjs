import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  assertExpoWidgetsIntrospectionOutput,
  stripAnsiSequences,
} from './validateExpoWidgetsNativeSync.mjs';

test('stripAnsiSequences removes terminal color codes from Expo introspection output', () => {
  const raw = "\u001B[32mname\u001B[39m: 'HappierFocusLiveActivity'";
  assert.equal(stripAnsiSequences(raw), "name: 'HappierFocusLiveActivity'");
});

function introspection({ push = true, widgetName = 'HappierWidgetExtension', includeTarget = true } = {}) {
  return `{
    ios: { bundleIdentifier: 'dev.happier.app.dev.internal' },
    plugins: [
      ['expo-widgets', {
        bundleIdentifier: 'dev.happier.app.dev.internal.ExpoWidgetsTarget',
        enablePushNotifications: ${push},
        widgets: [],
        liveActivity: {
          widgetName: '${widgetName}',
          sourceFiles: [
            './widgets/native/HappierActivityDesign.swift',
            './widgets/native/HappierFocusLiveActivityView.swift',
            './widgets/native/HappierActivityWidgets.swift',
            './widgets/native/HappierWidgetTemplates.swift',
            './widgets/native/HappierWidgetGallery.swift',
          ]
        }
      }]
    ],
    extra: { eas: { build: { experimental: { ios: {
      appExtensions: [${includeTarget ? "{ targetName: 'ExpoWidgetsTarget', bundleIdentifier: 'dev.happier.app.dev.internal.ExpoWidgetsTarget' }" : ''}]
    } } } } }
  }`;
}

test('reads the extension entry from resolved configuration', () => {
  assert.deepEqual(assertExpoWidgetsIntrospectionOutput(introspection()), {
    targetName: 'ExpoWidgetsTarget',
    bundleIdentifier: 'dev.happier.app.dev.internal.ExpoWidgetsTarget',
    enablePushNotifications: true,
    widgetName: 'HappierWidgetExtension',
  });
});

test('rejects configuration with ActivityKit push support disabled', () => {
  assert.throws(() => assertExpoWidgetsIntrospectionOutput(introspection({ push: false })), /push notifications/i);
});

test('rejects configuration missing the extension target', () => {
  assert.throws(() => assertExpoWidgetsIntrospectionOutput(introspection({ includeTarget: false })), /ExpoWidgetsTarget/i);
});

test('rejects configuration using the default activity entry', () => {
  assert.throws(() => assertExpoWidgetsIntrospectionOutput(introspection({ widgetName: 'WidgetLiveActivity' })), /HappierWidgetExtension/i);
});

test('apps/ui package.json exposes a dedicated Expo widgets native-sync validation script', async () => {
  const scriptsDir = dirname(fileURLToPath(import.meta.url));
  const packageRoot = dirname(scriptsDir);
  const raw = await readFile(join(packageRoot, 'package.json'), 'utf8');
  const pkg = JSON.parse(raw);

  assert.equal(
    pkg?.scripts?.['validate:ios:widgets:native-sync'],
    'cross-env EXPO_UNSTABLE_WEB_MODAL=1 node ./scripts/validateExpoWidgetsNativeSync.mjs',
  );
  assert.equal(
    pkg?.scripts?.['validate:ios:widgets:generated-project'],
    'cross-env EXPO_UNSTABLE_WEB_MODAL=1 node ./scripts/validateExpoWidgetsGeneratedProject.mjs',
  );
});

test('apps/ui prebuild validates Expo widgets native sync before deleting generated native directories', async () => {
  const scriptsDir = dirname(fileURLToPath(import.meta.url));
  const packageRoot = dirname(scriptsDir);
  const raw = await readFile(join(packageRoot, 'package.json'), 'utf8');
  const pkg = JSON.parse(raw);

  const steps = pkg.scripts.prebuild.split(/\s*&&\s*/u);
  const validateSource = steps.findIndex((step) => /\brun validate:ios:widgets:native-sync$/u.test(step));
  const removeGenerated = steps.indexOf('rm -rf android ios');
  const prebuild = steps.findIndex((step) => /\bexpo prebuild$/u.test(step));
  const validateGenerated = steps.findIndex((step) => /\brun validate:ios:widgets:generated-project$/u.test(step));
  assert.ok(validateSource >= 0 && validateSource < removeGenerated);
  assert.ok(removeGenerated < prebuild && prebuild < validateGenerated);
});
