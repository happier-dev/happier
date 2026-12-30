import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

import { createWorkspaceHostSourceAlias, createWorkspacePackageSourcesPlugin } from '../../../scripts/testing/vitestWorkspacePackageResolution';

const repoRoot = fileURLToPath(new URL('../../..', import.meta.url));
const requireUi = createRequire(new URL('../../../apps/ui/package.json', import.meta.url));
// The mounted page resolves the same React and React Native Web as the App's own tests.
const alias = (find: RegExp, target: string) => ({ find, replacement: requireUi.resolve(target) });

export default defineConfig({
    resolve: {
        alias: [
            alias(/^react$/u, 'react'),
            alias(/^react\/jsx-runtime$/u, 'react/jsx-runtime'),
            alias(/^react\/jsx-dev-runtime$/u, 'react/jsx-dev-runtime'),
            alias(/^react-dom$/u, 'react-dom'),
            alias(/^react-dom\/client$/u, 'react-dom/client'),
            alias(/^react-native$/u, 'react-native-web/dist/index.js'),
            alias(/^react-native-svg$/u, 'react-native-svg/lib/module/elements.web.js'),
            createWorkspaceHostSourceAlias(repoRoot, fileURLToPath(new URL('../../../apps/cli/src', import.meta.url))),
        ],
        dedupe: ['react', 'react-dom'],
    },
    plugins: [createWorkspacePackageSourcesPlugin(['plugin-sdk', 'plugin-ui', 'cli-common', 'protocol', 'agents'].map(name => ({
        packageName: `@happier-dev/${name}`,
        packageSourceRoot: fileURLToPath(new URL(`../../${name}/src`, import.meta.url)),
    })), undefined, { exportConditions: ['happier-source'] })],
    test: { include: ['src/**/*.test.ts', 'src/**/*.test.tsx'] },
});
