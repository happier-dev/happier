import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';
import { createWorkspacePackageSourcesPlugin, readHostWorkspacePackageSpecs } from '../../../scripts/testing/vitestWorkspacePackageResolution';

const repo = fileURLToPath(new URL('../../../', import.meta.url));
const sdk = fileURLToPath(new URL('../../plugin-sdk/', import.meta.url));
const packages = readHostWorkspacePackageSpecs(repo, sdk, ['protocol', 'plugin-sdk'].map(name => ({
    packageName: '@happier-dev/' + name,
    packageSourceRoot: fileURLToPath(new URL(`../../${name}/src`, import.meta.url)),
})));

export default defineConfig({
    plugins: [createWorkspacePackageSourcesPlugin(packages)],
    root: fileURLToPath(new URL('.', import.meta.url)),
    resolve: {
        conditions: ['happier-source', 'node'],
        alias: { '@': fileURLToPath(new URL('../../../apps/cli/src/', import.meta.url)) },
    },
    test: { include: ['test/**/*.test.ts'] },
});
