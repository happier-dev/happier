import { fileURLToPath } from 'node:url';

import { defineConfig } from 'vitest/config';

import cliConfig from './vitest.config';
import { CLI_SOURCE_ONLY_TESTS_ENV, readCliSourceOnlyTests } from './scripts/vitestPreparation.mjs';

const exactSourceFiles = readCliSourceOnlyTests(process.env[CLI_SOURCE_ONLY_TESTS_ENV]);

// Source compositions that open no native process need no distribution/custody.
export default defineConfig({
  ...cliConfig,
  test: {
    ...cliConfig.test,
    // Plugin packages reuse this config from their own folders, so the path must not depend on the caller's.
    setupFiles: [...(cliConfig.test?.setupFiles ?? []), fileURLToPath(new URL('./src/vitestSetup.inMemoryWaitFor.ts', import.meta.url))],
    ...(exactSourceFiles ? { include: exactSourceFiles } : {}),
    globalSetup: [],
  },
});
