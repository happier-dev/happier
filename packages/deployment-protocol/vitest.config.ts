import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

import { createWorkspacePackageSourcesPlugin } from '../../scripts/testing/vitestWorkspacePackageResolution';
import { resolveVitestWorkers } from '../../scripts/testing/vitestWorkers';

const packageRoot = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(packageRoot, '../..');

export default defineConfig({
    root: packageRoot,
    plugins: [createWorkspacePackageSourcesPlugin(['protocol', 'plugin-sdk'].map(name => ({
        packageName: `@happier-dev/${name}`,
        packageSourceRoot: resolve(repoRoot, 'packages', name, 'src'),
    })))],
    test: {
        ...resolveVitestWorkers(), environment: 'node',
        include: ['src/**/*.test.ts'], exclude: ['node_modules/**', 'dist/**'],
    },
});
