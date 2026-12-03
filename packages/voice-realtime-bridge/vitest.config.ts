import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';
import { createWorkspacePackageSourcesPlugin } from '../../scripts/testing/vitestWorkspacePackageResolution';

export default defineConfig({
  root: fileURLToPath(new URL('.', import.meta.url)),
  resolve: { conditions: ['happier-source'] },
  plugins: [createWorkspacePackageSourcesPlugin([{
    packageName: '@happier-dev/protocol',
    packageSourceRoot: fileURLToPath(new URL('../protocol/src', import.meta.url)),
  }])],
  test: { include: ['src/**/*.test.ts'], environment: 'node' },
});
