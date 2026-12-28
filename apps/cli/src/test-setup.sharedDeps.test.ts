import { afterEach, describe, expect, it, vi } from 'vitest';
import type { TestProject } from 'vitest/node';

const setupMock = vi.hoisted(() => vi.fn(async () => undefined));

vi.mock('./test-setup', () => ({
  setup: setupMock,
}));

import globalSetup from './test-setup.unit';

const projectOf = (...files: string[]) => ({
  config: { root: '/repo/apps/cli' },
  vitest: { state: { getPaths: () => files.map(file => `/repo/apps/cli/${file}`) } },
}) as unknown as TestProject; // Vitest hands over the whole run; the setup reads only its files.

describe('CLI shared deps test setup', () => {
  const originalSkipBuild = process.env.HAPPIER_CLI_TEST_SKIP_BUILD;

  afterEach(() => {
    if (typeof originalSkipBuild === 'string') {
      process.env.HAPPIER_CLI_TEST_SKIP_BUILD = originalSkipBuild;
    } else {
      delete process.env.HAPPIER_CLI_TEST_SKIP_BUILD;
    }
    vi.restoreAllMocks();
    vi.resetModules();
  });

  it('uses source-only setup without a full CLI dist build', async () => {
    await globalSetup(projectOf('src/daemon/run.test.ts'));

    expect(setupMock).toHaveBeenCalledWith({ buildMode: 'none' });
  });

  it('builds the packages whose built files a named test reads', async () => {
    await globalSetup(projectOf('src/daemon/run.test.ts', 'scripts/__tests__/bundleWorkspaceDeps.test.ts'));

    expect(setupMock).toHaveBeenLastCalledWith({ buildMode: ['@happier-dev/cli-common'] });
  });
});
