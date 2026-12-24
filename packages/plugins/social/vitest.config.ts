import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { defineConfig } from 'vitest/config';
import { createWorkspaceHostSourceAlias, createWorkspacePackageSourcesPlugin } from '../../../scripts/testing/vitestWorkspacePackageResolution';
import { resolveVitestWorkers } from '../../../scripts/testing/vitestWorkers';

const repoRoot = resolve(import.meta.dirname, '../../..');
const requireUiDependency = createRequire(
  new URL('../../../apps/ui/package.json', import.meta.url),
);

// Mounted RNW surface tests (src/ui/**) resolve the same React/RNW instances as the UI package's own test project.
const reactNativeWebAliases = [
  { find: /^react$/u, replacement: requireUiDependency.resolve('react') },
  {
    find: /^react\/jsx-runtime$/u,
    replacement: requireUiDependency.resolve('react/jsx-runtime'),
  },
  {
    find: /^react\/jsx-dev-runtime$/u,
    replacement: requireUiDependency.resolve('react/jsx-dev-runtime'),
  },
  {
    find: /^react-dom\/client$/u,
    replacement: requireUiDependency.resolve('react-dom/client'),
  },
  {
    find: /^react-dom$/u,
    replacement: requireUiDependency.resolve('react-dom'),
  },
  {
    find: /^react-native$/u,
    replacement: requireUiDependency.resolve('react-native-web/dist/index.js'),
  },
  {
    find: /^react-native-svg$/u,
    replacement: requireUiDependency.resolve(
      'react-native-svg/lib/module/elements.web.js',
    ),
  },
];

export default defineConfig({
  root: import.meta.dirname,
  resolve: { alias: [...reactNativeWebAliases, createWorkspaceHostSourceAlias(repoRoot, resolve(repoRoot, 'apps/cli/src'))], dedupe: ['react', 'react-dom'] },
  plugins: [
    createWorkspacePackageSourcesPlugin([
      { packageName: '@happier-dev/plugins-social', packageSourceRoot: resolve(import.meta.dirname, 'src') },
      ...['plugin-sdk', 'plugin-ui', 'cli-common', 'protocol', 'agents', 'seo-protocol', 'analytics'].map(
        (name) => ({
          packageName: `@happier-dev/${name}`,
          packageSourceRoot: resolve(import.meta.dirname, '../..', name, 'src'),
        }),
      ),
    ]),
  ],
  test: {
    ...resolveVitestWorkers(),
    environment: 'node',
    include: ['src/**/*.test.ts', 'src/**/*.test.tsx'],
  },
});
