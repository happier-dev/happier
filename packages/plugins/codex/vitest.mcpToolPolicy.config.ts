import { defineConfig } from 'vitest/config';
import inMemoryConfig from '../../../apps/cli/vitest.inMemory.config';
export default defineConfig({ ...inMemoryConfig,
  // Each case starts real server bridge processes; the two-server case took 42 s on a loaded host.
  test: { ...inMemoryConfig.test, testTimeout: 120_000, include: ['src/agent/mcpToolPolicy.contract.test.ts'] } });
