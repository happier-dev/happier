const path = require('path');

function parseBooleanEnv(name, defaultValue) {
  const value = String(process.env[name] ?? '').trim().toLowerCase();
  if (!value) return defaultValue;
  if (value === '1' || value === 'true' || value === 'yes' || value === 'on') return true;
  if (value === '0' || value === 'false' || value === 'no' || value === 'off') return false;
  return defaultValue;
}

const babelPresetExpo = require('babel-preset-expo');
const englishBootCopy = require('./scripts/englishBootCopy.cjs');
const nativeDynamicImportRejection = require('./scripts/nativeDynamicImportRejection.cjs');
const objectRestSpreadPlugin = require(require.resolve('@babel/plugin-transform-object-rest-spread', {
  paths: [path.dirname(require.resolve('babel-preset-expo/package.json'))],
}));

/**
 * babel-preset-expo lowers object spread on every non-Hermes engine with
 * `object-rest-spread { loose }`. That turns `{ ...base, get x() {} }` into
 * `Object.assign`, which calls the getter once and copies the value, so lazy
 * getters run eagerly and live getters go stale. The web build already relies
 * on newer native syntax (optional chaining, nullish coalescing), so on web the
 * engine runs object spread and rest natively with spec semantics.
 */
function babelPresetExpoWithNativeWebObjectSpread(api, options) {
  const preset = babelPresetExpo(api, options);
  if (api.caller((caller) => caller?.platform) !== 'web') return preset;
  return {
    ...preset,
    plugins: preset.plugins.filter((plugin) => (Array.isArray(plugin) ? plugin[0] : plugin) !== objectRestSpreadPlugin),
  };
}

function stampOfficialController({ types }) {
  return {
    visitor: {
      ReferencedIdentifier(identifier) {
        if (identifier.node.name === '__HAPPIER_CONTROLLER_BUILD_ORIGIN__') {
          identifier.replaceWith(types.stringLiteral('official'));
        }
      },
    },
  };
}

module.exports = function (api) {
  if (api && typeof api.cache === 'function') {
    if (typeof api.cache.using === 'function') {
      api.cache.using(() => String(process.env.HAPPIER_UI_WORKLETS_BUNDLE_MODE ?? ''));
      api.cache.using(() => process.env.HAPPIER_CONTROLLER_BUILD_ORIGIN === 'official');
    } else {
      api.cache(true);
    }
  }

  // Determine which worklets plugin to use based on installed versions
  // Reanimated v4+ uses react-native-worklets/plugin
  // Reanimated v3.x uses react-native-reanimated/plugin
  let workletsPlugin = 'react-native-worklets/plugin';
  try {
    const reanimatedVersion = require('react-native-reanimated/package.json').version;
    const majorVersion = parseInt(reanimatedVersion.split('.')[0], 10);

    // For Reanimated v3.x, use the old plugin
    if (majorVersion < 4) {
      workletsPlugin = 'react-native-reanimated/plugin';
    }
  } catch (e) {
    // If reanimated isn't installed, default to newer plugin
    // This won't cause issues since the plugin won't be needed anyway
  }

  const workletsBundleMode = parseBooleanEnv('HAPPIER_UI_WORKLETS_BUNDLE_MODE', false);
  const workletsPluginConfig = workletsPlugin === 'react-native-worklets/plugin'
    ? [
      workletsPlugin,
      {
        bundleMode: workletsBundleMode,
        ...(workletsBundleMode ? { strictGlobal: true } : {}),
        workletizableModules: ['remend'],
      },
    ]
    : workletsPlugin;

  return {
    // Metro emits scripts on every platform. Dependencies such as zip.js use
    // import.meta even when their worker URL is not needed on native/Hermes.
    presets: [[babelPresetExpoWithNativeWebObjectSpread, { unstable_transformImportMeta: true }]],
    // Metro evaluates English copy only; the locale producer builds the other locales from the
    // untransformed sources (scripts/englishBootCopy.cjs).
    overrides: [
      ...(process.env.HAPPIER_CONTROLLER_BUILD_ORIGIN === 'official' ? [{
        test: (filename) => /[/\\]managedGuestCliSupplier\.[jt]s$/.test(filename ?? ''),
        plugins: [stampOfficialController],
      }] : []),
      { test: englishBootCopy.appliesTo, plugins: [englishBootCopy] },
      { test: nativeDynamicImportRejection.appliesTo, plugins: [nativeDynamicImportRejection] },
    ],
    env: {
      production: {
        plugins: ["transform-remove-console"],
      },
    },
    plugins: [
      [
        'module-resolver',
        {
          cwd: 'babelrc',
          alias: {
            '@': './sources',
          },
        },
      ],
      [
        'react-native-unistyles/plugin',
        {
          root: 'sources',
          // Unistyles only rewrites `react-native` host imports in files under
          // `root`. Shared Happier UI primitives (Text, Pressable, StatusDot,
          // Spinner, InfoState) now live in `@happier-dev/plugin-ui` and are
          // rendered INSIDE the core app tree by the adapters in
          // `sources/components/ui/**`, which style them with Unistyles
          // entries. Without this path those files keep the raw react-native
          // components, which silently drop every `unistyles_*` style — the
          // whole app's text typography collapses to react-native-web's
          // 14px/400 default. Forward slashes are correct on every platform:
          // the plugin maps them to the host separator (`toPlatformPath`).
          autoProcessPaths: ['packages/plugin-ui/src'],
        },
      ],
      workletsPluginConfig // Must be last - automatically selects correct plugin for version
    ],
  };
};
