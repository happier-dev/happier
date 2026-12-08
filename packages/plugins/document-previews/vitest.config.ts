import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';
import { createWorkspacePackageSourcesPlugin, readHostWorkspacePackageSpecs } from '../../../scripts/testing/vitestWorkspacePackageResolution';
import { resolveVitestWorkers } from '../../../scripts/testing/vitestWorkers';

const repo = fileURLToPath(new URL('../../../', import.meta.url));
const root = fileURLToPath(new URL('.', import.meta.url));
const sdkRoot = fileURLToPath(new URL('../../plugin-sdk/', import.meta.url));
const packages = readHostWorkspacePackageSpecs(repo, sdkRoot, ['protocol', 'plugin-sdk', 'plugin-ui'].map(name => ({
    packageName: `@happier-dev/${name}`,
    packageSourceRoot: fileURLToPath(new URL(`../../${name}/src`, import.meta.url)),
})));

const requireUi = createRequire(new URL('../../../apps/ui/package.json', import.meta.url));

export default defineConfig({
    resolve: {
        alias: [
            { find: /^react$/u, replacement: requireUi.resolve('react') },
            { find: /^react\/jsx-runtime$/u, replacement: requireUi.resolve('react/jsx-runtime') },
            { find: /^react-dom$/u, replacement: requireUi.resolve('react-dom') },
            { find: /^react-dom\/client$/u, replacement: requireUi.resolve('react-dom/client') },
            { find: /^react-native$/u, replacement: requireUi.resolve('react-native-web/dist/index.js') },
            { find: /^react-native-svg$/u, replacement: requireUi.resolve('react-native-svg/lib/module/elements.web.js') },
        ],
        dedupe: ['react', 'react-dom'],
    },
    root,
    plugins: [createWorkspacePackageSourcesPlugin(packages)],
    test: { ...resolveVitestWorkers(), environment: 'node', include: ['test/**/*.test.{ts,tsx}'] },
});
