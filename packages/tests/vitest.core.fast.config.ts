import { join } from 'node:path';
import { mergeConfig } from 'vitest/config';
import { BaseSequencer, type TestSpecification } from 'vitest/node';

import { CORE_E2E_SLOW_TEST_SUFFIX } from '../../scripts/testing/lib/testFileNames.mjs';
import { loadVitestFileDurations, partitionVitestFilesIntoShards, vitestDurationKey } from '../../scripts/testing/vitestFileDurations.mjs';
import core from './vitest.core.config';
import fastDurations from './vitest.core.fast-durations.json';

class CoreFastSequencer extends BaseSequencer {
  async shard(specs: TestSpecification[]): Promise<TestSpecification[]> {
    const { root, shard } = this.ctx.config;
    if (!shard) return specs;

    const weights = loadVitestFileDurations(join(root, 'vitest.core.fast-durations.json'));
    for (const spec of specs) {
      const key = vitestDurationKey(spec.moduleId, root);
      if (weights.has(key)) continue;
      const project = spec.project.name;
      weights.set(key, project === 'core-journeys'
        ? fastDurations.unmeasuredSeconds['core-journeys']
        : fastDurations.unmeasuredSeconds['core-in-process']);
    }
    const partitions = partitionVitestFilesIntoShards(specs.map(spec => spec.moduleId), shard.count, weights, root);
    const selected = new Set(partitions[shard.index - 1]);
    return specs.filter(spec => selected.has(spec.moduleId));
  }
}

export default mergeConfig(core, {
  test: {
    exclude: [`suites/core-e2e/**/*${CORE_E2E_SLOW_TEST_SUFFIX}`],
    sequence: { sequencer: CoreFastSequencer },
  },
});
