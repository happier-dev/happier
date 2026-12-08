import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const require = createRequire(import.meta.url);
const { getConfig } = require('expo/config');
const xcode = require('xcode');
const projectRoot = fileURLToPath(new URL('../../', import.meta.url));

// Runs the configured SDK chain (podfile properties, then xcodeproj) over Expo 55.0.11's real template project.
async function configuredWidgetTarget() {
    const config = getConfig(projectRoot, { isModdedConfig: true }).exp;
    const request = {
        projectRoot, platformProjectRoot: `${projectRoot}/ios`, projectName: 'HelloWorld',
        platform: 'ios', introspect: false,
    };
    const properties = await config.mods.ios.podfileProperties({
        ...config, modRawConfig: config, modResults: {},
        modRequest: { ...request, modName: 'podfileProperties' },
    });
    const project = xcode.project(fileURLToPath(new URL('./fixtures/expo55/project.pbxproj', import.meta.url)));
    project.parseSync();
    const result = await config.mods.ios.xcodeproj({
        ...config, modRawConfig: config, modResults: project,
        modRequest: { ...request, modName: 'xcodeproj' },
    });
    const configurations = Object.values(result.modResults.pbxXCBuildConfigurationSection())
        .filter(value => typeof value === 'object' && value.buildSettings?.INFOPLIST_FILE === 'ExpoWidgetsTarget/Info.plist');
    return { properties, configurations };
}

test('configured widget target can import pods compiled at the canonical deployment floor', async () => {
    // No target-generation or floor decisions are mocked.
    const { properties, configurations } = await configuredWidgetTarget();
    assert.ok(configurations.length > 0, 'The real widget plugin must generate its target');
    assert.deepEqual(
        [...new Set(configurations.map(value => value.buildSettings.IPHONEOS_DEPLOYMENT_TARGET.replaceAll('"', '')))],
        [properties.modResults['ios.deploymentTarget']],
    );
});

test('the widget extension names an ink accent colour, so the configuration picker is not system blue', async () => {
    const { configurations } = await configuredWidgetTarget();
    assert.ok(configurations.length > 0, 'The real widget plugin must generate its target');
    assert.deepEqual(
        [...new Set(configurations.map(value => value.buildSettings.ASSETCATALOG_COMPILER_GLOBAL_ACCENT_COLOR_NAME))],
        ['AccentColor'],
    );
    const colorSet = `${projectRoot}/ios/ExpoWidgetsTarget/LiveActivityAssets.xcassets/AccentColor.colorset/Contents.json`;
    assert.ok(existsSync(colorSet), 'The accent colour set must sit in the extension asset catalog');
    const { colors } = JSON.parse(readFileSync(colorSet, 'utf8'));
    assert.deepEqual(colors.map(({ appearances, color }) => [appearances?.[0]?.value ?? 'any', color.components.red]),
        [['any', '0x00'], ['dark', '0xFF']]);
});
