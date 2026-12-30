import { DATABASE_TEST_TIMEOUT_MS } from '../../scripts/testing/vitestDatabaseTimeout';
import { resolveVitestWorkers } from '../../scripts/testing/vitestWorkers';
import { defineConfig } from 'vitest/config';
import tsconfigPaths from 'vite-tsconfig-paths';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

import { resolveVitestFeatureTestExcludeGlobs } from '../../scripts/testing/featureTestGating';
import { serverWorkspacePackageSourcesPlugin } from './vitestWorkspacePackageResolution';
import { createTestHomeEnvironment } from '../../scripts/testing/testHomeEnvironment.mjs';
import { generatedFilesPlugin } from '../../scripts/testing/vitestGeneratedFiles';
import unitExcludes from './vitest.unit.excludes.json' with { type: 'json' };
import { createWorkspaceHostSourceAlias } from '../../scripts/testing/vitestWorkspacePackageResolution';

const __dirname = dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  resolve: {
    alias: [createWorkspaceHostSourceAlias(resolve(__dirname, '../..'), resolve(__dirname, './sources'))],
  },
  test: {
    ...resolveVitestWorkers(),
    globals: true,
    environment: 'node',
    setupFiles: [resolve(__dirname, '../../scripts/testing/vitestHomeSetup.mjs'), './sources/configureZodLocale.ts', './sources/testkit/reportUnexpectedErrors.ts'],
    sequence: { setupFiles: 'list' },
    testTimeout: DATABASE_TEST_TIMEOUT_MS,
    hookTimeout: 20_000,
    include: ['sources/**/*.test.ts', 'sources/**/*.spec.ts', 'scripts/**/*.test.ts', 'scripts/**/*.spec.ts'],
    exclude: [
      ...unitExcludes,
      ...resolveVitestFeatureTestExcludeGlobs(),
    ],
    // Prevent hoisted module mocks from leaking across test files.
    // Several integration-style tests mock shared modules (e.g. "@/storage/inTx", "@/app/events/eventRouter").
    // Without isolation, those mocks can contaminate other files depending on execution order.
    isolate: true,
    env: {
      ...createTestHomeEnvironment().env,
      HAPPIER_FEATURE_POLICY_ENV: '',
      S3_HOST: 'localhost',
      S3_PORT: '9000',
      S3_USE_SSL: 'false',
      S3_ACCESS_KEY: 'test',
      S3_SECRET_KEY: 'test',
      S3_BUCKET: 'test'
    }
  },
  // Restrict tsconfig resolution to server only.
  // Otherwise vite-tsconfig-paths may scan the repo and attempt to parse Expo tsconfigs.
  plugins: [
    generatedFilesPlugin,
    serverWorkspacePackageSourcesPlugin,
    tsconfigPaths({ projects: [resolve(__dirname, './tsconfig.vitest.json')] }),
  ]
}); 
