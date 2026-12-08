const { withGradleProperties, withAppBuildGradle } = require('@expo/config-plugins');

function readCsvEnv(name) {
  const raw = String(process.env[name] ?? '').trim();
  if (!raw) return [];
  return raw
    .split(',')
    .map((v) => v.trim())
    .filter(Boolean);
}

function applyReactNativeArchitecturesToGradleProperties(props, archs) {
  if (!Array.isArray(props)) {
    throw new Error('Expected gradle.properties modResults to be an array');
  }
  if (!Array.isArray(archs) || archs.length === 0) {
    return props;
  }

  const key = 'reactNativeArchitectures';
  const value = archs.join(',');

  const existing = props.find((p) => p && p.type === 'property' && p.key === key);
  if (existing) {
    existing.value = value;
    return props;
  }

  props.push({ type: 'property', key, value });
  return props;
}

// APK splits do not restrict the AAB's native library set. Keep its ABIs under
// reactNativeArchitectures; only the direct-download APK selects a single ABI.
function applyApkArchitecturesToAppBuildGradle(contents, archs) {
  const marker = /\n\/\/ Happier APK architectures\nandroid\.splits\.abi \{[\s\S]*?\n\}\n/g;
  const source = contents.replace(marker, '');
  if (archs.length === 0) return source;
  return `${source}\n// Happier APK architectures\nandroid.splits.abi {\n    enable true\n    reset()\n    include ${archs.map((arch) => JSON.stringify(arch)).join(', ')}\n    universalApk false\n}\n`;
}

/**
 * Configure the ABIs that React Native builds into Android artifacts by setting the
 * Gradle project property `reactNativeArchitectures` in `android/gradle.properties`.
 *
 * This is primarily useful for direct-download APK distribution (GitHub artifacts),
 * where shipping a universal APK with x86/x86_64 + 32-bit ARM significantly inflates
 * the download size.
 */
const withAndroidReactNativeArchitectures = (config) => {
  config = withAppBuildGradle(config, (gradleConfig) => {
    const archs = readCsvEnv('HAPPIER_ANDROID_APK_ARCHS');
    gradleConfig.modResults.contents = applyApkArchitecturesToAppBuildGradle(gradleConfig.modResults.contents, archs);
    return gradleConfig;
  });
  return withGradleProperties(config, (propsConfig) => {
    const archs = readCsvEnv('HAPPIER_ANDROID_BUILD_ARCHS');
    if (archs.length === 0) {
      return propsConfig;
    }
    applyReactNativeArchitecturesToGradleProperties(propsConfig.modResults, archs);
    return propsConfig;
  });
};

withAndroidReactNativeArchitectures.applyReactNativeArchitecturesToGradleProperties =
  applyReactNativeArchitecturesToGradleProperties;

module.exports = withAndroidReactNativeArchitectures;
