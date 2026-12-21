import { defineConfig, mergeConfig } from 'vitest/config';

import { resolveVitestFeatureTestExcludeGlobs } from '../../scripts/testing/featureTestGating';
import { CORE_E2E_SLOW_TEST_SUFFIX } from '../../scripts/testing/lib/testFileNames.mjs';
import { createUiProductionHooksVitestConfig } from './vitest.uiProductionHooks';

export default mergeConfig(createUiProductionHooksVitestConfig(), defineConfig({
  test: {
    environment: 'node',
    tags: [{ name: 'decisive' }],
    include: [`suites/core-e2e/**/*${CORE_E2E_SLOW_TEST_SUFFIX}`],
    globalSetup: ['src/testkit/vitest/globalSetup.coreSlow.ts'],
    // The longest of 24 timed passes across eight slow suites took 1,768,408 ms
    // (shared process privacy). Round up to the next whole minute.
    testTimeout: 1_800_000,
    hookTimeout: 180_000,
    globals: false,
    exclude: [...resolveVitestFeatureTestExcludeGlobs()],
    // These suites are process/socket heavy and should run deterministically.
    fileParallelism: false,
    env: {
      HAPPIER_FEATURE_POLICY_ENV: '',
      HAPPIER_E2E_PROVIDER_USE_SERVER_SOURCE_ENTRYPOINT: '1',
    },
  },
}));
