import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: { conditions: ['happier-source'] },
  ssr: { noExternal: ['@happier-dev/analytics', '@happier-dev/protocol'], resolve: { conditions: ['happier-source'] } },
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts'],
  },
});
