import { defineConfig } from 'vitest/config';

export default defineConfig({
    test: {
        include: ['src/declarationClosureIdentity.test.ts'],
        pool: 'forks',
        maxWorkers: 1,
        fileParallelism: false,
        isolate: false,
    },
});
