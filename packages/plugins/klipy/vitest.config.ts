import { defineConfig } from 'vitest/config';

import { workspacePackageSourcesPlugin } from '../../../apps/cli/scripts/vitestWorkspacePackageResolution';
import { resolveVitestWorkers } from '../../../scripts/testing/vitestWorkers';

export default defineConfig({
    plugins: [workspacePackageSourcesPlugin],
    test: { ...resolveVitestWorkers(), environment: 'node', include: ['test/**/*.test.ts'] },
});
