const { withBaseMod, withSettingsGradle } = require('@expo/config-plugins');

const mainTargetExpoUiBlock = (excludedModules) => `  # BEGIN happier-exclude-main-target-expo-ui
  # @expo/ui is only used by ExpoWidgetsTarget (iOS widgets / Live Activities).
  # Keep the ExpoUI pod available as a CocoaPods dependency for ExpoWidgets while
  # excluding @expo/ui from the main app target's ExpoModulesProvider so ExpoUIModule
  # does not run Swift protocol-conformance registration on every app cold start.
  pod 'ExpoUI', :path => Pathname.new(File.join(File.dirname(\`node --print "require.resolve('@expo/ui/package.json')"\`.strip), 'ios')).relative_path_from(Pathname.new(__dir__)).to_s
  use_expo_modules!(exclude: [${['@expo/ui', ...excludedModules].map((name) => `'${name}'`).join(', ')}])
  # END happier-exclude-main-target-expo-ui`;

function applyPodfile(contents, excludedModules = []) {
    const block = mainTargetExpoUiBlock(excludedModules);
    const managedBlock = /^  # BEGIN happier-exclude-main-target-expo-ui\n[\s\S]*?^  # END happier-exclude-main-target-expo-ui$/m;
    if (managedBlock.test(contents)) {
        return contents.replace(managedBlock, block);
    }

    const matches = contents.match(/^  use_expo_modules![ \t]*$/gm);
    if (matches?.length !== 1) {
        throw new Error('Unrecognized Expo Podfile: expected one main-target use_expo_modules! call');
    }

    return contents.replace(/^  use_expo_modules![ \t]*$/m, block);
}

function applySettingsGradle(contents, excludedModules) {
    const useExpoModules = /^(?:expoAutolinking\.exclude = [^\n]*\n)?expoAutolinking\.useExpoModules\(\)[ \t]*$/gm;
    if (contents.match(useExpoModules)?.length !== 1) {
        throw new Error('Unrecognized Expo settings.gradle: expected one expoAutolinking.useExpoModules() call');
    }
    const exclusion = excludedModules.length === 0 ? '' : `expoAutolinking.exclude = ${JSON.stringify(excludedModules)}\n`;
    return contents.replace(useExpoModules, `${exclusion}expoAutolinking.useExpoModules()`);
}

function withNativeModuleAutolinking(config, { excludedModules = [] } = {}) {
    config = withSettingsGradle(config, (result) => {
        if (result.modResults.language !== 'groovy') {
            throw new Error('Expected Groovy settings.gradle for Expo autolinking exclusions');
        }
        result.modResults.contents = applySettingsGradle(result.modResults.contents, excludedModules);
        return result;
    });
    return withBaseMod(config, {
        platform: 'ios',
        mod: 'podfile',
        async action(config) {
            const result = await config.modRequest.nextMod(config);
            result.modResults = { ...result.modResults, contents: applyPodfile(result.modResults.contents, excludedModules) };
            return result;
        },
    });
}

withNativeModuleAutolinking.applyPodfile = applyPodfile;

module.exports = withNativeModuleAutolinking;
