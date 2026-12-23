import { createRequire } from 'node:module';
import { resolveVitestWorkers } from '../../scripts/testing/vitestWorkers';
import { resolve as resolvePath } from 'node:path';
import { fileURLToPath } from 'node:url';

import { defineConfig } from 'vitest/config';

import { resolveVitestFeatureTestExcludeGlobs } from '../../scripts/testing/featureTestGating';
import {
  createWorkspacePackageSourcesPlugin,
  type WorkspacePackageSpec,
} from '../../scripts/testing/vitestWorkspacePackageResolution';

const requireUiDependency = createRequire(new URL('../../apps/ui/package.json', import.meta.url));
const requirePackageDependency = createRequire(new URL('./package.json', import.meta.url));

const packageRoot = fileURLToPath(new URL('.', import.meta.url));
const resolve = (...paths: string[]) => resolvePath(packageRoot, ...paths);

const workspacePackages: readonly WorkspacePackageSpec[] = [
  { packageName: '@happier-dev/deployment-protocol', packageSourceRoot: resolve('../deployment-protocol/src') },
  // Source tests must exercise the current declaration owner, not the SDK's vendored copy.
  { packageName: '@happier-dev/protocol', packageSourceRoot: resolve('../protocol/src') },
  { packageName: '@happier-dev/agents', packageSourceRoot: resolve('../agents/src') },
  { packageName: '@happier-dev/cli-common', packageSourceRoot: resolve('../cli-common/src') },
  { packageName: '@happier-dev/triage-protocol', packageSourceRoot: resolve('../triage-protocol/src') },
  {
    packageName: '@happier-dev/plugin-sdk',
    packageSourceRoot: resolve('../../packages/plugin-sdk/src'),
  },
  {
    // The public authoring examples import this package by its published
    // specifier. Without this the package's own tests would exercise a stale
    // `dist/`, so a source change would silently not be under test.
    packageName: '@happier-dev/plugin-ui',
    packageSourceRoot: resolve('src'),
  },
] as const;

const sharedExclude = [
  '**/.project/**',
  '**/.worktrees/**',
  '**/.dev/**',
  '**/output/**',
  '**/node_modules/**',
  '**/dist/**',
  ...resolveVitestFeatureTestExcludeGlobs(),
];

const reactNativeWebAlias = { find: /^react-native$/u, replacement: requireUiDependency.resolve('react-native-web/dist/index.js') };

/**
 * The React copy every module in a project must agree on.
 *
 * `react-test-renderer` and `react-dom` are CommonJS inside `node_modules`, so
 * Vite never rewrites their internal `require('react')`. Each therefore pins the
 * project to the React instance that sits next to it on disk, and mixing them in
 * one project produces a null hook dispatcher. That physical constraint — not a
 * preference — is why this package runs two projects out of one config.
 */
const packageLocalReactAliases = [
  // Host barrels can reach presentation. Native unit tests supply their own platform mocks.
  reactNativeWebAlias,
  { find: /^react$/u, replacement: requirePackageDependency.resolve('react') },
  { find: /^react\/jsx-runtime$/u, replacement: requirePackageDependency.resolve('react/jsx-runtime') },
  { find: /^react\/jsx-dev-runtime$/u, replacement: requirePackageDependency.resolve('react/jsx-dev-runtime') },
  { find: /^react-test-renderer$/u, replacement: requirePackageDependency.resolve('react-test-renderer') },
];

/**
 * React Native Web is the real RNW runtime this monorepo ships to browsers
 * (`apps/ui`), so a `react-native` import in a presentation module resolves to
 * the same implementation a web build would use.
 *
 * This mount is SUPPORTING EVIDENCE ONLY. §7 layer 6 excludes jsdom, so it can
 * never close the EU-7 component gate — the packed-candidate browser QA and the
 * Maestro device lane own that. It exists so a component defect is caught in the
 * package's own RED/GREEN loop instead of only in a multi-minute packed lane.
 */
const reactNativeWebAliases = [
  { find: /^react$/u, replacement: requireUiDependency.resolve('react') },
  { find: /^react\/jsx-runtime$/u, replacement: requireUiDependency.resolve('react/jsx-runtime') },
  { find: /^react\/jsx-dev-runtime$/u, replacement: requireUiDependency.resolve('react/jsx-dev-runtime') },
  { find: /^react-dom\/client$/u, replacement: requireUiDependency.resolve('react-dom/client') },
  { find: /^react-dom$/u, replacement: requireUiDependency.resolve('react-dom') },
  reactNativeWebAlias,
  // Native/Metro chooses this web implementation by platform extension; Vite does not.
  { find: /^react-native-svg$/u, replacement: requireUiDependency.resolve('react-native-svg/lib/module/elements.web.js') },
  { find: /^.*\/lib\/resolveAssetUri$/u, replacement: requireUiDependency.resolve('react-native-svg/lib/module/lib/resolveAssetUri.web.js') },
  { find: /^@react-native\/assets-registry\/registry$/u, replacement: requireUiDependency.resolve('react-native-web/dist/modules/AssetRegistry/index.js') },
  // The same external author proof also has a source-only inner loop; package preparation
  // and loaded-platform certification remain owned by their integrated lanes.
  { find: '@external-authoring/plugin', replacement: resolve('fixtures/external-authoring/src/index.ts') },
  { find: '@external-authoring/semantic-surface', replacement: resolve('fixtures/external-authoring/src/semanticSurface.tsx') },
  { find: '@external-authoring/targeted-surface', replacement: resolve('../plugin-sdk/fixtures/external-targeted-packages/target/src/surface.tsx') },
  { find: '@external-authoring/targeted-contributor', replacement: resolve('../plugin-sdk/fixtures/external-targeted-packages/contributor/src/index.ts') },
];

export default defineConfig({
  test: {
    ...resolveVitestWorkers(),
    projects: [
      {
        resolve: { alias: packageLocalReactAliases },
        plugins: [createWorkspacePackageSourcesPlugin(workspacePackages)],
        test: {
          name: 'package',
          root: packageRoot,
          globals: false,
          environment: 'node',
          setupFiles: ['./src/testSetup.ts'],
          env: { HAPPIER_FEATURE_POLICY_ENV: '' },
          include: ['src/**/*.{spec,test}.ts', 'src/**/*.{spec,test}.tsx'],
          exclude: [...sharedExclude, 'src/**/*.rnw.test.tsx'],
        },
      },
      {
        resolve: { alias: reactNativeWebAliases, dedupe: ['react', 'react-dom'] },
        plugins: [createWorkspacePackageSourcesPlugin(workspacePackages)],
        test: {
          name: 'rnw',
          root: packageRoot,
          globals: false,
          environment: 'jsdom',
          // React's dev/prod CJS build is chosen by NODE_ENV, and only the dev
          // build exports `act`. Pin it so an exported production NODE_ENV in a
          // contributor shell cannot fail every mount test at once.
          env: { HAPPIER_FEATURE_POLICY_ENV: '', NODE_ENV: 'test' },
          setupFiles: ['./src/rnwTestSetup.ts'],
          include: ['src/**/*.rnw.test.tsx', 'scripts/externalAuthoringSemanticProof.rnw.test.tsx'],
          exclude: sharedExclude,
        },
      },
    ],
  },
});
