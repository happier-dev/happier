import { join } from 'node:path';
import { defineConfig, mergeConfig } from 'vitest/config';
import { BaseSequencer, type TestSpecification } from 'vitest/node';

import { resolveVitestFeatureTestExcludeGlobs } from '../../scripts/testing/featureTestGating';
import { CORE_E2E_SLOW_TEST_SUFFIX } from '../../scripts/testing/lib/testFileNames.mjs';
import { loadVitestFileDurations, partitionVitestFilesIntoShards } from '../../scripts/testing/vitestFileDurations.mjs';
import { createUiProductionHooksVitestConfig } from './vitest.uiProductionHooks';

class CoreSlowSequencer extends BaseSequencer {
  async shard(specs: TestSpecification[]): Promise<TestSpecification[]> {
    const { root, shard } = this.ctx.config;
    if (!shard) return specs;

    // Vitest supplies the collected files after applying its include and exclude rules.
    const weights = loadVitestFileDurations(join(root, 'vitest.core.slow-durations.json'));
    const files = specs.map(spec => spec.moduleId);
    const partitions = partitionVitestFilesIntoShards(files, shard.count, weights, root);
    const selected = new Set(partitions[shard.index - 1]);
    return specs.filter(spec => selected.has(spec.moduleId));
  }
}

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
    sequence: { sequencer: CoreSlowSequencer },
    env: {
      HAPPIER_FEATURE_POLICY_ENV: '',
      HAPPIER_E2E_PROVIDER_USE_SERVER_SOURCE_ENTRYPOINT: '1',
    },
  },
}));
