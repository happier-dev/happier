import { resolveVitestWorkers } from '../../scripts/testing/vitestWorkers';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { defineConfig } from 'vitest/config';

import { resolveVitestFeatureTestExcludeGlobs } from '../../scripts/testing/featureTestGating';
import {
    createWorkspacePackageSourcesPlugin,
    type WorkspacePackageSpec,
} from '../../scripts/testing/vitestWorkspacePackageResolution';

const packageRoot = fileURLToPath(new URL('.', import.meta.url));

const workspacePackages: readonly WorkspacePackageSpec[] = [
    {
        packageName: '@happier-dev/protocol',
        packageSourceRoot: resolve(packageRoot, '../protocol/src'),
    },
    {
        packageName: '@happier-dev/agents',
        packageSourceRoot: resolve(packageRoot, 'src'),
    },
] as const;

export default defineConfig({
    test: {
        ...resolveVitestWorkers(),
        globals: false,
        environment: 'node',
        env: {
            HAPPIER_FEATURE_POLICY_ENV: '',
        },
        include: [
            'src/**/*.{spec,test}.ts',
            'src/**/*.{spec,test}.tsx',
        ],
        exclude: [
            '**/.project/**',
            '**/.worktrees/**',
            '**/.dev/**',
            '**/output/**',
            '**/node_modules/**',
            '**/dist/**',
            ...resolveVitestFeatureTestExcludeGlobs(),
        ],
    },
    plugins: [
        createWorkspacePackageSourcesPlugin(workspacePackages),
    ],
});
