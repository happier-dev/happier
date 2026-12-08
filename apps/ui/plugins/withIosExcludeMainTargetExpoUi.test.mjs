import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const uiDir = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const repoRoot = path.resolve(uiDir, '../..');

const SAMPLE_EXPO_55_PODFILE = `platform :ios, podfile_properties['ios.deploymentTarget'] || '15.1'

prepare_react_native_project!

target 'Happierinternaldev' do
  use_expo_modules!

  use_react_native!(
    :path => config[:reactNativePath],
  )
end

require File.join(File.dirname(\`node --print "require.resolve('expo-widgets/package.json')"\`), "scripts/autolinking")
target "ExpoWidgetsTarget" do
    use_expo_modules_widgets!
end
`;

test('withIosExcludeMainTargetExpoUi excludes @expo/ui from the main target provider while keeping ExpoUI pod for ExpoWidgetsTarget', () => {
    const { applyPodfile } = require('./withIosExcludeMainTargetExpoUi.js');
    const updated = applyPodfile(SAMPLE_EXPO_55_PODFILE);

    assert.match(updated, /# BEGIN happier-exclude-main-target-expo-ui/);
    assert.match(updated, /pod 'ExpoUI', :path => Pathname\.new\(File\.join\(File\.dirname\(`node --print "require\.resolve\('@expo\/ui\/package\.json'\)"`\.strip\), 'ios'\)\)\.relative_path_from\(Pathname\.new\(__dir__\)\)\.to_s/);
    assert.match(updated, /use_expo_modules!\(exclude: \['@expo\/ui'\]\)/);
    assert.match(updated, /target "ExpoWidgetsTarget" do\n    use_expo_modules_widgets!/);
    assert.doesNotMatch(updated, /^\s*use_expo_modules!\s*$/m);

    // Idempotent on repeated prebuild runs.
    assert.equal(applyPodfile(updated), updated);

    // Fails closed if Podfile template no longer matches expected anchor.
    assert.throws(() => applyPodfile('target "App" do\nend\n'), /Unrecognized Expo 55 Podfile/);
});

test('apps/ui/package.json excludes @expo/ui from Android autolinking and drops compose coreFeature', () => {
    const pkg = JSON.parse(readFileSync(path.join(uiDir, 'package.json'), 'utf8'));
    assert.ok(
        Array.isArray(pkg.expo?.autolinking?.android?.exclude)
            && pkg.expo.autolinking.android.exclude.includes('@expo/ui'),
        'expo.autolinking.android.exclude must include @expo/ui',
    );

    const raw = execFileSync(
        process.execPath,
        [
            '--no-warnings',
            '--eval',
            "require('expo/bin/autolinking')",
            'expo-modules-autolinking',
            'resolve',
            '--platform',
            'android',
            '--project-root',
            uiDir,
            '--json',
        ],
        { cwd: uiDir, encoding: 'utf8' },
    );
    const resolved = JSON.parse(raw);
    assert.equal(
        resolved.modules.find((mod) => mod.packageName === '@expo/ui'),
        undefined,
        'Android autolinking must not include @expo/ui',
    );
    assert.equal(
        (resolved.coreFeatures ?? []).includes('compose'),
        false,
        'Android autolinking must not enable compose coreFeature when @expo/ui is excluded',
    );
});
