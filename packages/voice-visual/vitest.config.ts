import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

import { createWorkspacePackageSourcesPlugin } from '../../scripts/testing/vitestWorkspacePackageResolution';
import { resolveVitestWorkers } from '../../scripts/testing/vitestWorkers';

export default defineConfig({
    root: fileURLToPath(new URL('.', import.meta.url)),
    plugins: [createWorkspacePackageSourcesPlugin([{
        packageName: '@happier-dev/protocol',
        packageSourceRoot: fileURLToPath(new URL('../protocol/src', import.meta.url)),
    }])],
    test: { ...resolveVitestWorkers(), environment: 'node', include: ['src/**/*.test.ts'] },
});
