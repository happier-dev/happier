import { defineConfig } from 'vitest/config';

import cliConfig from './vitest.config';
import { CLI_SOURCE_ONLY_TESTS_ENV, readCliSourceOnlyTests } from './scripts/vitestPreparation.mjs';

const exactSourceFiles = readCliSourceOnlyTests(process.env[CLI_SOURCE_ONLY_TESTS_ENV]);

// Source compositions that open no native process need no distribution/custody.
export default defineConfig({
  ...cliConfig,
  test: {
    ...cliConfig.test,
    setupFiles: [...(cliConfig.test?.setupFiles ?? []), './src/vitestSetup.inMemoryWaitFor.ts'],
    ...(exactSourceFiles ? { include: exactSourceFiles } : {}),
    globalSetup: [],
  },
});
