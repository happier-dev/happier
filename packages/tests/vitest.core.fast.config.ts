import { resolveVitestWorkers } from '../../scripts/testing/vitestWorkers';
import { defineConfig, mergeConfig } from 'vitest/config';

import { resolveVitestFeatureTestExcludeGlobs } from '../../scripts/testing/featureTestGating';
import { CORE_E2E_SLOW_TEST_SUFFIX } from '../../scripts/testing/lib/testFileNames.mjs';
import { createUiProductionHooksVitestConfig } from './vitest.uiProductionHooks';

export default mergeConfig(createUiProductionHooksVitestConfig(), defineConfig({
  test: {
    ...resolveVitestWorkers(),
    environment: 'node',
    projects: [
      {
        extends: true,
        test: {
          name: 'core-in-process',
          // These tests create their own build fixtures; CI prepared only the journey workspace.
          env: {
            HAPPIER_E2E_PROVIDER_SKIP_CLI_SHARED_DEPS_BUILD: '0',
            HAPPIER_E2E_PROVIDER_SKIP_SERVER_SHARED_DEPS_BUILD: '0',
          },
          include: [
            'suites/contracts/**/*.test.ts',
            'suites/runtime-unification/**/*.test.ts',
            'src/testkit/**/*.{test,spec}.ts',
            'src/testkit/liveQa/databaseWorkbenchFindingReceipt.test.mjs',
            'src/testkit/tls/strictHomeGateway.test.mjs',
          ],
        },
      },
      {
        extends: true,
        test: {
          name: 'core-journeys',
          include: [
            'suites/core-layer/**/*.test.ts',
            'suites/core-e2e/**/*.test.ts',
          ],
          globalSetup: ['src/testkit/vitest/globalSetup.coreFast.ts'],
        },
      },
    ],
    exclude: [`suites/core-e2e/**/*${CORE_E2E_SLOW_TEST_SUFFIX}`, ...resolveVitestFeatureTestExcludeGlobs()],
    testTimeout: 180_000,
    hookTimeout: 180_000,
    globals: false,
    env: {
      HAPPIER_FEATURE_POLICY_ENV: '',
      HAPPIER_E2E_PROVIDER_USE_SERVER_SOURCE_ENTRYPOINT: '1',
    },
  },
}));
