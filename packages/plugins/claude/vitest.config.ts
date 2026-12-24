import { SOURCE_CONDITION } from '../../cli-common/sourceRuntimeEntries.mjs';
import { resolveVitestWorkers } from '../../../scripts/testing/vitestWorkers';
import { createVitestExpoRouterAliases } from '../../../scripts/testing/vitestExpoRouterAliases';
import { createVitestGestureHandlerAliases } from '../../../scripts/testing/vitestGestureHandlerAliases';
import { resolve } from 'node:path';

import { configDefaults, defineConfig } from 'vitest/config';
import { createWorkspaceHostSourceAlias, createWorkspacePackageSourcesPlugin, readHostWorkspacePackageSpecs } from '../../../scripts/testing/vitestWorkspacePackageResolution';
import { serverWorkspacePackageSourcesPlugin } from '../../../apps/server/vitestWorkspacePackageResolution';

const uiSources = resolve(__dirname, '../../../apps/ui/sources');
const uiDev = (path: string): string => resolve(uiSources, 'dev', path);
const workspacePackages = readHostWorkspacePackageSpecs(resolve(__dirname, '../../..'), resolve(__dirname, '../../../apps/cli'), [
  { packageName: '@happier-dev/plugins-claude', packageSourceRoot: resolve(__dirname, 'src') },
]);

export default defineConfig({
  optimizeDeps: { exclude: workspacePackages.map(spec => spec.packageName) },
  plugins: [createWorkspacePackageSourcesPlugin(workspacePackages), serverWorkspacePackageSourcesPlugin],
  define: {
    __DEV__: false,
  },
  test: {
    ...resolveVitestWorkers(),
    environment: 'node',
    // Claude's own `CLAUDE_CONFIG_DIR` outranks the directories a test sets, so a run started
    // from an Agent Session would read and write that person's real conversations.
    env: { CLAUDE_CONFIG_DIR: '' },
    // The SDK Worker is loaded by Node outside Vitest's source aliases.
    execArgv: [`--conditions=${SOURCE_CONDITION}`],
    hookTimeout: 60_000,
    setupFiles: [uiDev('vitestSetup.ts')],
    exclude: ['**/*.rnw.test.tsx', ...configDefaults.exclude, '**/mcpToolPolicy.contract.test.ts'],
  },
  resolve: {
    alias: [
      { find: /^react-native-svg$/, replacement: uiDev('testkit/mocks/reactNativeSvg.ts') },
      { find: /^(?:.*[\\/])?node_modules[\\/]react-native-svg[\\/](?!lib[\\/]module[\\/](?:xml\.js|utils[\\/]fetchData\.js)$).*$/, replacement: uiDev('testkit/mocks/reactNativeSvg.ts') },
      { find: /^react-native-reanimated(?:\/.*)?$/, replacement: uiDev('reactNativeReanimatedStub.ts') },
      { find: /(?:^|[\\/])node_modules[\\/]react-native-reanimated[\\/].*$/, replacement: uiDev('reactNativeReanimatedStub.ts') },
      { find: /^react-native-keyboard-controller(?:\/.*)?$/, replacement: uiDev('reactNativeKeyboardControllerStub.ts') },
      { find: /(?:^|[\\/])node_modules[\\/]react-native-keyboard-controller[\\/].*$/, replacement: uiDev('reactNativeKeyboardControllerStub.ts') },
      { find: /^react-native\//, replacement: uiDev('reactNativeInternalStub.ts') },
      { find: /^react-native$/, replacement: uiDev('reactNativeStub.ts') },
      { find: 'react-native-safe-area-context', replacement: uiDev('reactNativeSafeAreaContextStub.ts') },
      { find: /expo-modules-core\/src\/index\.ts$/, replacement: uiDev('expoModulesCoreStub.ts') },
      { find: /^expo-modules-core(?:\/.*)?$/, replacement: uiDev('expoModulesCoreStub.ts') },
      { find: 'expo-constants', replacement: uiDev('expoConstantsStub.ts') },
      { find: 'expo-localization', replacement: uiDev('expoLocalizationStub.ts') },
      { find: 'expo-video', replacement: uiDev('expoVideoStub.ts') },
      ...createVitestExpoRouterAliases(uiDev('')),
      ...createVitestGestureHandlerAliases(uiDev('')),
      { find: 'react-native-webview', replacement: uiDev('reactNativeWebviewStub.ts') },
      { find: /^expo$/, replacement: uiDev('expoStub.ts') },
      { find: 'expo-notifications', replacement: uiDev('expoNotificationsStub.ts') },
      { find: 'expo-task-manager', replacement: uiDev('expoTaskManagerStub.ts') },
      { find: 'expo-audio', replacement: uiDev('expoAudioStub.ts') },
      { find: 'expo-speech', replacement: uiDev('expoSpeechStub.ts') },
      { find: 'expo-speech-recognition', replacement: uiDev('expoSpeechRecognitionStub.ts') },
      { find: 'expo-clipboard', replacement: uiDev('expoClipboardStub.ts') },
      { find: 'expo-linear-gradient', replacement: uiDev('expoLinearGradientStub.ts') },
      { find: 'expo-camera', replacement: uiDev('expoCameraStub.ts') },
      { find: 'react-native-device-info', replacement: uiDev('reactNativeDeviceInfoStub.ts') },
      { find: '@sentry/react-native', replacement: uiDev('sentryReactNativeStub.ts') },
      { find: /^@react-native\/virtualized-lists(\/.*)?$/, replacement: uiDev('reactNativeVirtualizedListsStub.ts') },
      { find: /^abort-controller\/polyfill$/, replacement: uiDev('abortControllerPolyfillStub.ts') },
      { find: /^abort-controller\/polyfill\.mjs$/, replacement: uiDev('abortControllerPolyfillStub.ts') },
      { find: 'rn-encryption', replacement: uiDev('rnEncryptionStub.ts') },
      { find: 'react-native-purchases', replacement: uiDev('reactNativePurchasesStub.ts') },
      { find: 'react-native-mmkv', replacement: uiDev('reactNativeMmkvStub.ts') },
      { find: 'react-native-enriched-markdown', replacement: uiDev('reactNativeEnrichedMarkdownStub.tsx') },
      { find: 'posthog-react-native', replacement: uiDev('posthogReactNativeStub.tsx') },
      { find: '@more-tech/react-native-libsodium', replacement: 'libsodium-wrappers' },
      { find: '@/platform/cryptoRandom', replacement: resolve(uiSources, 'platform/cryptoRandom.node.ts') },
      { find: '@/platform/hmacSha512', replacement: resolve(uiSources, 'platform/hmacSha512.node.ts') },
      { find: '@/platform/randomUUID', replacement: resolve(uiSources, 'platform/randomUUID.node.ts') },
      { find: '@/platform/digest', replacement: resolve(uiSources, 'platform/digest.node.ts') },
      createWorkspaceHostSourceAlias(resolve(__dirname, '../../..'), uiSources),
    ],
  },
});
