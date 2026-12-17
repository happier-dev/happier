const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

/**
 * Patched React Native Android, compiled once per patch and reused.
 *
 * patches/react-native@<version>.patch edits ReactAndroid Java/Kotlin, so the stock
 * `com.facebook.react:react-android` Maven AAR would ship without it. Building RN from
 * source on every Android build is correct but recompiles ReactAndroid + Hermes for
 * every ABI each time. Instead, `scripts/buildReactNativeAndroidArtifact.mjs` publishes
 * the patched `react-android` once (RN's own maven-publish publication) into
 * `<artifacts root>/<key>/maven`, and every later prebuild resolves it from there.
 *
 * The key covers every input that changes the compiled AAR: RN version, the exact patch
 * bytes, and the NDK/CMake/Hermes versions RN builds it with. Hermes itself is not
 * patched: `hermes-android` keeps coming from Maven Central at the version RN pins
 * (the same `sdks/.hermesv1version` tag the source build compiles).
 *
 * No artifact for the current key (fresh machine, EAS cloud, a patch edit) means the
 * build compiles RN from source, exactly as before. The artifact repository is declared
 * as Gradle exclusive content for react-android, so the build can never fall through
 * to the unpatched Maven Central AAR: a missing or broken artifact fails the build.
 */

const ARTIFACT_LAYOUT_VERSION = 1;
const ARTIFACTS_DIR_ENV = 'HAPPIER_REACT_NATIVE_ANDROID_ARTIFACTS_DIR';
const BLOCK_START = '// @generated begin happier-react-native-android-artifact';
const BLOCK_END = '// @generated end happier-react-native-android-artifact';

function sha256(value) {
  return crypto.createHash('sha256').update(value).digest('hex');
}

function computeReactNativeAndroidArtifactKey({ reactNativeVersion, patchContents, ndkVersion, cmakeVersion, hermesVersion }) {
  const fingerprint = sha256(JSON.stringify({
    layout: ARTIFACT_LAYOUT_VERSION,
    reactNativeVersion,
    patchSha256: sha256(patchContents),
    ndkVersion,
    cmakeVersion,
    hermesVersion,
  }));
  return `react-android-${reactNativeVersion}-${fingerprint.slice(0, 20)}`;
}

function readMatch(filePath, pattern) {
  const match = pattern.exec(fs.readFileSync(filePath, 'utf8'));
  if (!match) throw new Error(`${filePath} does not match ${pattern}`);
  return match[1];
}

function readReactNativePatch(repoRootDir, reactNativeVersion) {
  const { parse } = require('yaml');
  const workspace = parse(fs.readFileSync(path.join(repoRootDir, 'pnpm-workspace.yaml'), 'utf8'));
  for (const [specifier, patchFile] of Object.entries(workspace?.patchedDependencies ?? {})) {
    if (specifier === 'react-native' || specifier === `react-native@${reactNativeVersion}`) {
      return fs.readFileSync(path.resolve(repoRootDir, patchFile), 'utf8');
    }
  }
  return '';
}

function readReactNativeAndroidArtifactInputs({ uiDir, env = process.env }) {
  const reactNativeDir = path.dirname(require.resolve('react-native/package.json', { paths: [uiDir] }));
  const reactNativeVersion = JSON.parse(fs.readFileSync(path.join(reactNativeDir, 'package.json'), 'utf8')).version;
  return {
    reactNativeDir,
    reactNativeVersion,
    patchContents: readReactNativePatch(path.resolve(uiDir, '../..'), reactNativeVersion),
    // ReactAndroid's own catalog: the included source build does not see the app's ndkVersion.
    ndkVersion: readMatch(path.join(reactNativeDir, 'gradle/libs.versions.toml'), /^ndkVersion\s*=\s*"([^"]+)"/m),
    cmakeVersion: env.CMAKE_VERSION
      || readMatch(path.join(reactNativeDir, 'ReactAndroid/build.gradle.kts'), /System\.getenv\("CMAKE_VERSION"\)\s*\?:\s*"([^"]+)"/),
    hermesVersion: fs.readFileSync(path.join(reactNativeDir, 'sdks/.hermesv1version'), 'utf8').trim(),
  };
}

function resolveArtifactsRoot(env) {
  return env[ARTIFACTS_DIR_ENV] || path.join(os.homedir(), '.cache', 'happier', 'react-native-android');
}

function readArtifactRecord(artifactDir) {
  try {
    return JSON.parse(fs.readFileSync(path.join(artifactDir, 'artifact.json'), 'utf8'));
  } catch {
    return null;
  }
}

/**
 * @returns {{ available: boolean, key: string | null, artifactDir: string | null, mavenDir: string | null,
 *   inputs: object | null, reason: string }}
 */
function resolveReactNativeAndroidArtifact({ uiDir, env = process.env }) {
  let inputs;
  try {
    inputs = readReactNativeAndroidArtifactInputs({ uiDir, env });
  } catch (error) {
    return { available: false, key: null, artifactDir: null, mavenDir: null, inputs: null, reason: `artifact inputs unreadable: ${error.message}` };
  }
  const key = computeReactNativeAndroidArtifactKey(inputs);
  const artifactDir = path.join(resolveArtifactsRoot(env), key);
  const mavenDir = path.join(artifactDir, 'maven');
  const version = inputs.reactNativeVersion;
  const moduleFile = path.join(mavenDir, 'com/facebook/react/react-android', version, `react-android-${version}.module`);
  const available = readArtifactRecord(artifactDir)?.key === key && fs.existsSync(moduleFile);
  return {
    available,
    key,
    artifactDir,
    mavenDir,
    inputs,
    reason: available ? `using patched react-android ${key}` : `no patched react-android artifact for ${key} in ${artifactDir}`,
  };
}

function applyReactNativeAndroidArtifactRepository(buildGradle, mavenDir) {
  const start = buildGradle.indexOf(BLOCK_START);
  const base = start === -1 ? buildGradle : buildGradle.slice(0, start).replace(/\n+$/, '\n');
  const url = pathToFileURL(mavenDir).href.replaceAll("'", '%27');
  return `${base}${base.endsWith('\n') ? '' : '\n'}${[
    BLOCK_START,
    'allprojects {',
    '  repositories {',
    '    exclusiveContent {',
    `      forRepository { maven { url = uri('${url}') } }`,
    "      filter { includeModule('com.facebook.react', 'react-android') }",
    '    }',
    '  }',
    '}',
    BLOCK_END,
  ].join('\n')}\n`;
}

/** Wires the artifact resolved by app.config.js; without one, RN builds from source. */
const withReactNativeAndroidArtifact = (config, artifact) => {
  const { withProjectBuildGradle } = require('@expo/config-plugins');
  return withProjectBuildGradle(config, (gradleConfig) => {
    console.log(`[react-native-android] ${artifact.reason}${artifact.available ? '' : '; building React Native from source'}`);
    if (artifact.available) {
      gradleConfig.modResults.contents = applyReactNativeAndroidArtifactRepository(gradleConfig.modResults.contents, artifact.mavenDir);
    }
    return gradleConfig;
  });
};

withReactNativeAndroidArtifact.computeReactNativeAndroidArtifactKey = computeReactNativeAndroidArtifactKey;
withReactNativeAndroidArtifact.resolveReactNativeAndroidArtifact = resolveReactNativeAndroidArtifact;
withReactNativeAndroidArtifact.applyReactNativeAndroidArtifactRepository = applyReactNativeAndroidArtifactRepository;

module.exports = withReactNativeAndroidArtifact;
