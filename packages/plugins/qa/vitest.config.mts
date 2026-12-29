import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

import { createWorkspacePackageSourcesPlugin } from '../../../scripts/testing/vitestWorkspacePackageResolution';

export default defineConfig({
    plugins: [createWorkspacePackageSourcesPlugin([{
        packageName: '@happier-dev/plugin-sdk',
        packageSourceRoot: fileURLToPath(new URL('../../plugin-sdk/src', import.meta.url)),
    }], undefined, { exportConditions: ['happier-source'] })],
    test: { include: ['src/**/*.test.ts'] },
});
