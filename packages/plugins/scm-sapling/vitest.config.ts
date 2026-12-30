import { defineConfig } from 'vitest/config';

import { workspacePackageSourcesPlugin } from '../../../apps/cli/scripts/vitestWorkspacePackageResolution';
import { resolveVitestWorkers } from '../../../scripts/testing/vitestWorkers';

// Consume the current SDK and Protocol sources, not a stale built copy.
export default defineConfig({
    plugins: [workspacePackageSourcesPlugin],
    test: {
        ...resolveVitestWorkers(),
        environment: 'node',
        include: ['src/**/*.test.ts'],
    },
});
