import { resolveVitestWorkers } from '../../scripts/testing/vitestWorkers';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';
import { createWorkspacePackageSourcesPlugin } from '../../scripts/testing/vitestWorkspacePackageResolution';

export default defineConfig({
  plugins: [createWorkspacePackageSourcesPlugin([
    { packageName: '@happier-dev/protocol', packageSourceRoot: fileURLToPath(new URL('../protocol/src', import.meta.url)) },
  ])],
  test: { ...resolveVitestWorkers(), environment: 'jsdom', include: ['src/**/*.test.ts', 'src/**/*.test.tsx', 'dev/*.test.mjs'] },
});
