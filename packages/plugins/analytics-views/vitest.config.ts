import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';
import { createWorkspacePackageSourcesPlugin } from '../../../scripts/testing/vitestWorkspacePackageResolution.js';
import { resolveVitestWorkers } from '../../../scripts/testing/vitestWorkers.js';

export default defineConfig({
    root: fileURLToPath(new URL('.', import.meta.url)),
    plugins: [createWorkspacePackageSourcesPlugin(['database-protocol', 'plugin-sdk', 'protocol'].map(name => ({
        packageName: `@happier-dev/${name}`,
        packageSourceRoot: fileURLToPath(new URL(`../../${name}/src`, import.meta.url)),
    })))],
    test: { ...resolveVitestWorkers(), environment: 'node', include: ['src/**/*.test.ts'] },
});
