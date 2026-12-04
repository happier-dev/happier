import path from 'node:path';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: {
    alias: {
      '@happier-dev/plugins-telemetry/analytics/campaign': path.resolve(
        __dirname,
        '../plugins/telemetry/src/analytics/campaign.ts',
      ),
    },
  },
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts'],
  },
});
