import { resolveVitestWorkers } from '../../scripts/testing/vitestWorkers';
import { defineConfig, mergeConfig } from 'vitest/config';

import { resolveVitestFeatureTestExcludeGlobs } from '../../scripts/testing/featureTestGating';
import { CORE_E2E_SLOW_TEST_SUFFIX } from '../../scripts/testing/lib/testFileNames.mjs';
import { createUiProductionHooksVitestConfig } from './vitest.uiProductionHooks';

export default mergeConfig(createUiProductionHooksVitestConfig(), defineConfig({
  test: {
    ...resolveVitestWorkers(),
    environment: 'node',
    include: [
      'suites/contracts/**/*.test.ts',
      // In-process layer suites. They were reachable only through `test:core`, which no CI job and
      // no root CI-shaped script invokes, so 9 tests — including the agent approval-floor security
      // assertions and the only automated coverage of QA scenarios L2/L7 — executed nowhere.
      'suites/core-layer/**/*.test.ts',
      'suites/core-e2e/**/*.test.ts',
      'suites/runtime-unification/**/*.test.ts',
      'src/testkit/**/*.{test,spec}.ts',
      'src/testkit/liveQa/databaseWorkbenchFindingReceipt.test.mjs',
      'src/testkit/tls/strictHomeGateway.test.mjs',
    ],
    globalSetup: ['src/testkit/vitest/globalSetup.coreFast.ts'],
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
