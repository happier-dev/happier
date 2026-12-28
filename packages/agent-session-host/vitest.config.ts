import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';
import { resolveVitestWorkers } from '../../scripts/testing/vitestWorkers';
import { createWorkspacePackageSourcesPlugin } from '../../scripts/testing/vitestWorkspacePackageResolution';

export default defineConfig({
  test: { ...resolveVitestWorkers(), include: ['src/**/*.test.ts'], environment: 'node' },
  plugins: [createWorkspacePackageSourcesPlugin(['protocol', 'agents', 'cli-common', 'plugin-sdk'].map(name => ({
    packageName: `@happier-dev/${name}`, packageSourceRoot: fileURLToPath(new URL(`../${name}/src`, import.meta.url)),
  })))],
});
