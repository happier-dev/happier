import { defineConfig } from 'vitest/config';

import cliConfig from '../../../../vitest.inMemory.config';

export default defineConfig({
    ...cliConfig,
    cacheDir: '/work/vite',
    test: {
        ...cliConfig.test,
        include: ['src/testkit/engines/weekly/*.probe.ts'],
        exclude: [],
        maxWorkers: 3,
        reporters: ['default'],
    },
});
