import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';
import workbenchTestConfig from '../database-workbench/vitest.config.js';

// The Workbench test owner compiles its native SQLite worker from current source.
export default defineConfig({
    ...workbenchTestConfig,
    root: fileURLToPath(new URL('.', import.meta.url)),
});
