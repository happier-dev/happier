import { resolveVitestWorkers } from '../../scripts/testing/vitestWorkers';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';
import { createWorkspacePackageSourcesPlugin } from '../../scripts/testing/vitestWorkspacePackageResolution';

export default defineConfig({
  plugins: [createWorkspacePackageSourcesPlugin(['protocol', 'plugin-sdk'].map((name) => ({
    packageName: `@happier-dev/${name}`,
    packageSourceRoot: fileURLToPath(new URL(`../${name}/src`, import.meta.url)),
  })))],
  test: { ...resolveVitestWorkers(), environment: 'jsdom', include: ['src/**/*.test.ts', 'src/**/*.test.tsx', 'dev/*.test.mjs'] },
});
