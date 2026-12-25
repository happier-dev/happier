/**
 * Canonical specifier list for modules supplied by the app while evaluating a
 * universal plugin UI CommonJS artifact. The SDK compiler externalizes this
 * list plus the generated Protocol subpaths (`hostModuleAdmission.ts`),
 * and the app evaluator resolves each `require()` from its same-realm host module map.
 */

export const PLUGIN_UI_HOST_RUNTIME_EXTERNAL_SPECIFIERS = Object.freeze([
    'react',
    'react/jsx-runtime',
    'react/jsx-dev-runtime',
    'react-native',
    'react-native-web',
    '@react-navigation/native',
    '@react-navigation/native-stack',
    'react-native-reanimated',
    'expo/fetch',
    '@happier-dev/plugin-ui',
    '@happier-dev/plugin-ui/components',
    '@happier-dev/plugin-ui/hostApi',
    '@happier-dev/plugin-ui/data',
    '@happier-dev/plugin-ui/declarative',
    '@happier-dev/plugin-ui/environment',
    '@happier-dev/plugin-ui/advanced',
    '@happier-dev/plugin-ui/ansi',
    '@happier-dev/plugin-sdk/machine-provisioners',
    '@happier-dev/plugin-sdk/ui/client',
    '@happier-dev/plugin-sdk',
    '@happier-dev/plugin-sdk/access-providers',
    '@happier-dev/plugin-sdk/actions',
    '@happier-dev/plugin-sdk/actions/external-action-limits',
    '@happier-dev/plugin-sdk/agents',
    '@happier-dev/plugin-sdk/async',
    '@happier-dev/plugin-sdk/automations',
    '@happier-dev/plugin-sdk/collections',
    '@happier-dev/plugin-sdk/connected-accounts',
    '@happier-dev/plugin-sdk/contributions',
    '@happier-dev/plugin-sdk/database',
    '@happier-dev/plugin-sdk/deployment-targets',
    '@happier-dev/plugin-sdk/errors',
    '@happier-dev/plugin-sdk/events',
    '@happier-dev/plugin-sdk/manifest',
    '@happier-dev/plugin-sdk/protocol',
    '@happier-dev/plugin-sdk/resources',
    '@happier-dev/plugin-sdk/reviews',
    '@happier-dev/plugin-sdk/scm',
    '@happier-dev/plugin-sdk/scm/hosting',
    '@happier-dev/plugin-sdk/sessions',
    '@happier-dev/plugin-sdk/storage',
    '@happier-dev/plugin-sdk/ui',
    '@happier-dev/plugin-sdk/webhooks',
    'zod',
    'zod/mini',
    'zod/v4/core',
    'zod/v4/locales/en.js',
] as const);

export type PluginUiHostRuntimeExternalSpecifierV1 =
    typeof PLUGIN_UI_HOST_RUNTIME_EXTERNAL_SPECIFIERS[number];

/**
 * The direct evaluator map. Keys are derived from the exhaustive Protocol
 * specifier list so the host map cannot omit an externalized module.
 */
export type PluginUiHostRuntimeExternalModulesV1 = Readonly<
    Record<PluginUiHostRuntimeExternalSpecifierV1, unknown>
>;
