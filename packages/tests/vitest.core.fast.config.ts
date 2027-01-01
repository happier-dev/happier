import { mergeConfig } from 'vitest/config';

import { CORE_E2E_SLOW_TEST_SUFFIX } from '../../scripts/testing/lib/testFileNames.mjs';
import core from './vitest.core.config';

export default mergeConfig(core, { test: { exclude: [`suites/core-e2e/**/*${CORE_E2E_SLOW_TEST_SUFFIX}`] } });
