const { withBaseMod } = require('@expo/config-plugins');

const mainTargetExpoUiBlock = `  # BEGIN happier-exclude-main-target-expo-ui
  # @expo/ui is only used by ExpoWidgetsTarget (iOS widgets / Live Activities).
  # Keep the ExpoUI pod available as a CocoaPods dependency for ExpoWidgets while
  # excluding @expo/ui from the main app target's ExpoModulesProvider so ExpoUIModule
  # does not run Swift protocol-conformance registration on every app cold start.
  pod 'ExpoUI', :path => Pathname.new(File.join(File.dirname(\`node --print "require.resolve('@expo/ui/package.json')"\`.strip), 'ios')).relative_path_from(Pathname.new(__dir__)).to_s
  use_expo_modules!(exclude: ['@expo/ui'])
  # END happier-exclude-main-target-expo-ui`;

function applyPodfile(contents) {
    if (contents.includes('# BEGIN happier-exclude-main-target-expo-ui')) {
        if (!contents.includes(mainTargetExpoUiBlock)) {
            throw new Error('Incomplete main-target @expo/ui exclusion migration');
        }
        return contents;
    }

    const matches = contents.match(/^  use_expo_modules!\s*$/gm);
    if (matches?.length !== 1) {
        throw new Error('Unrecognized Expo 55 Podfile: expected one main-target use_expo_modules! call');
    }

    return contents.replace(/^  use_expo_modules!\s*$/m, mainTargetExpoUiBlock);
}

function withIosExcludeMainTargetExpoUi(config) {
    return withBaseMod(config, {
        platform: 'ios',
        mod: 'podfile',
        async action(config) {
            const result = await config.modRequest.nextMod(config);
            result.modResults = { ...result.modResults, contents: applyPodfile(result.modResults.contents) };
            return result;
        },
    });
}

withIosExcludeMainTargetExpoUi.applyPodfile = applyPodfile;

module.exports = withIosExcludeMainTargetExpoUi;
