import { defineConfig } from 'vitest/config';

import integrationConfig from './vitest.integration.config';
import sourceConfig from './vitest.config';
import { createUiProductionHooksVitestConfig } from '../../packages/tests/vitest.uiProductionHooks';

// Source integration exercises current workspace providers through the same
// resolver as unit tests. test-setup.integration.ts names the few tests that also
// read built files; only those build something first. vitest.integration.config.ts
// always builds the whole CLI, for the lanes that run the packaged one.
export default defineConfig({
  ...integrationConfig,
  // Cross-package compositions share the unit source resolver and UI platform
  // boundaries; the packaged integration resolver only owns CLI aliases.
  esbuild: sourceConfig.esbuild,
  plugins: [...(createUiProductionHooksVitestConfig().plugins ?? []), ...(sourceConfig.plugins ?? [])],
  resolve: sourceConfig.resolve,
  server: sourceConfig.server,
  test: {
    ...integrationConfig.test,
    server: sourceConfig.test?.server,
    globalSetup: ['./src/test-setup.integration.ts'],
  },
});
