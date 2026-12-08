import { describe, expect, it, vi } from 'vitest';
import { join } from 'node:path';

import { createProbeTempDir, writeExecutableScript } from '@/capabilities/probes/agentModelsProbe.testkit';
import { createEnvKeyScope } from '@/testkit/env/envScope';

describe('detectCliSnapshotOnDaemonPath (provider probe environment)', () => {
  it('runs the version probe with the environment the provider entry declares for background probes', async () => {
    vi.resetModules();
    vi.doMock('@/backends/catalog', async () => ({ AGENTS: { agy: (await import('@/backends/agy')).agent } }));

    const fixture = await createProbeTempDir('happier-cliSnapshot-probe-env');
    const envScope = createEnvKeyScope(['HAPPIER_AGY_PATH', 'AGY_CLI_DISABLE_AUTO_UPDATE']);
    try {
      // The version probe is ambient; agy must not start its self-updater for it ("1" is ignored).
      const agyPath = join(fixture.dir, 'agy.cjs');
      await writeExecutableScript(agyPath, `
if (process.argv[2] === '--version' && process.env.AGY_CLI_DISABLE_AUTO_UPDATE === 'true') process.stdout.write('1.5.25\\n');
process.exit(0);
`.trimStart());
      envScope.patch({ HAPPIER_AGY_PATH: agyPath, AGY_CLI_DISABLE_AUTO_UPDATE: '1' });

      const { detectCliSnapshotOnDaemonPath } = await import('./cliSnapshot');
      const snapshot = await detectCliSnapshotOnDaemonPath({ includeLoginStatus: false });

      expect(snapshot.clis.agy.version).toBe('1.5.25');
    } finally {
      envScope.restore();
      await fixture.cleanup();
      vi.doUnmock('@/backends/catalog');
    }
  });
});
