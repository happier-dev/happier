import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { defineConfig, mergeConfig } from 'vitest/config';

import { SOURCE_CONDITION } from '../../cli-common/sourceRuntimeEntries.mjs';

import rootConfig from '../../../vitest.config';
import { workspacePackageSourcesPlugin } from '../../../apps/cli/scripts/vitestWorkspacePackageResolution';
import { serverWorkspacePackageSourcesPlugin } from '../../../apps/server/vitestWorkspacePackageResolution';
import { createWorkspaceHostSourceAlias } from '../../../scripts/testing/vitestWorkspacePackageResolution';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const cliSource = fileURLToPath(new URL('../../../apps/cli/src', import.meta.url));
const requireUiDependency = createRequire(new URL('../../../apps/ui/package.json', import.meta.url));
// Native surface tests (`*.rnw.test.tsx`) mount through RNW with the UI package's own React/RNW instances.
const reactNativeWebAliases = [
    { find: /^react$/u, replacement: requireUiDependency.resolve('react') },
    { find: /^react\/jsx-runtime$/u, replacement: requireUiDependency.resolve('react/jsx-runtime') },
    { find: /^react\/jsx-dev-runtime$/u, replacement: requireUiDependency.resolve('react/jsx-dev-runtime') },
    { find: /^react-dom\/client$/u, replacement: requireUiDependency.resolve('react-dom/client') },
    { find: /^react-dom\/server$/u, replacement: requireUiDependency.resolve('react-dom/server') },
    { find: /^react-dom$/u, replacement: requireUiDependency.resolve('react-dom') },
    { find: /^react-native$/u, replacement: requireUiDependency.resolve('react-native-web/dist/index.js') },
    { find: /^react-native-svg$/u, replacement: requireUiDependency.resolve('react-native-svg/lib/module/elements.web.js') },
];

const merged = mergeConfig(rootConfig, defineConfig({
    root: fileURLToPath(new URL('./', import.meta.url)),
    // Signed Panel journeys import the real Home, including its workspace dependencies.
    plugins: [workspacePackageSourcesPlugin, serverWorkspacePackageSourcesPlugin],
    test: {
        // The native Workflow normalizer uses Node's require outside Vite's aliases.
        execArgv: [
            `--conditions=${SOURCE_CONDITION}`,
            '--import', new URL('../../cli-common/registerSourceRuntime.mjs', import.meta.url).href,
        ],
    },
    resolve: {
        conditions: ['development'],
        alias: [...reactNativeWebAliases, createWorkspaceHostSourceAlias(root, cliSource)],
        dedupe: ['react', 'react-dom'],
    },
}));
if (merged.test) {
    merged.test.setupFiles = [fileURLToPath(new URL('./src/testkit/sandboxedFormSubmission.ts', import.meta.url))];
}
export default merged;
