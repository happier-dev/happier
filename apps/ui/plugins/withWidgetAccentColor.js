const fs = require('node:fs/promises');
const path = require('node:path');
const { withBaseMod } = require('expo/config-plugins');

// The widget extension's accent: ink (label black in light, white in dark). WidgetKit tints the configuration picker
// ("Choose", row glyphs) with the extension's global accent colour, which is system blue unless the extension names
// one. The colour set goes into the extension's existing asset catalog (expo-widgets' LiveActivityAssets.xcassets,
// already a Resources input of the target) and the build setting names it, so actool writes NSAccentColorName.
const targetName = 'ExpoWidgetsTarget';
const catalog = 'LiveActivityAssets.xcassets';
const colorName = 'AccentColor';

const ink = (red, green, blue) => ({
  'color-space': 'srgb',
  components: { alpha: '1.000', red, green, blue },
});

const accentColorSet = {
  colors: [
    { idiom: 'universal', color: ink('0x00', '0x00', '0x00') },
    {
      idiom: 'universal',
      appearances: [{ appearance: 'luminosity', value: 'dark' }],
      color: ink('0xFF', '0xFF', '0xFF'),
    },
  ],
  info: { author: 'xcode', version: 1 },
};

function setWidgetAccentColor(project) {
  const target = project.findTargetKey(targetName);
  if (!target)
    throw new Error(
      'The widget accent colour requires the Expo widget extension',
    );
  const listId =
    project.pbxNativeTargetSection()[target].buildConfigurationList;
  const list = project.pbxXCConfigurationList()[listId];
  const configurations = project.pbxXCBuildConfigurationSection();
  for (const { value } of list.buildConfigurations) {
    configurations[
      value
    ].buildSettings.ASSETCATALOG_COMPILER_GLOBAL_ACCENT_COLOR_NAME = colorName;
  }
}

module.exports = function withWidgetAccentColor(config) {
  return withBaseMod(config, {
    platform: 'ios',
    mod: 'xcodeproj',
    async action(config) {
      const mod = await config.modRequest.nextMod(config);
      setWidgetAccentColor(mod.modResults);
      if (!mod.modRequest.introspect) {
        const colorSet = path.join(
          mod.modRequest.platformProjectRoot,
          targetName,
          catalog,
          `${colorName}.colorset`,
        );
        await fs.mkdir(colorSet, { recursive: true });
        await fs.writeFile(
          path.join(colorSet, 'Contents.json'),
          `${JSON.stringify(accentColorSet, null, 2)}\n`,
        );
      }
      return mod;
    },
  });
};

module.exports.setWidgetAccentColor = setWidgetAccentColor;
