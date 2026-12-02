import { fileURLToPath } from 'node:url';
import { defineConfig, mergeConfig } from 'vitest/config';

import rootConfig from '../../../vitest.config';
import { workspacePackageSourcesPlugin } from '../../../apps/cli/scripts/vitestWorkspacePackageResolution';
import { createWorkspaceHostSourceAlias } from '../../../scripts/testing/vitestWorkspacePackageResolution';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const cliSource = fileURLToPath(new URL('../../../apps/cli/src', import.meta.url));

const merged = mergeConfig(rootConfig, defineConfig({
    root: fileURLToPath(new URL('./', import.meta.url)),
    plugins: [workspacePackageSourcesPlugin],
    test: {
        environmentMatchGlobs: [
            ['src/**/*.test.tsx', 'jsdom'],
            ['src/render/renderDesignFrame.test.ts', 'jsdom'],
            ['src/render/designFrameQueries.test.ts', 'jsdom'],
        ],
    },
    resolve: {
        conditions: ['development'],
        alias: [createWorkspaceHostSourceAlias(root, cliSource)],
    },
}));
if (merged.test) {
    merged.test.setupFiles = [];
}
export default merged;
