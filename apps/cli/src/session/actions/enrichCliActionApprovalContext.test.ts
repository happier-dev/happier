import { stat } from 'node:fs/promises';
import { FeaturesResponseSchema } from '@happier-dev/protocol';
import { expect, it, vi } from 'vitest';
import { reloadConfiguration } from '@/configuration';
import { updateMachineRegistration } from '@/daemon/machineIdentity/machineRegistrationStore';
import type { CliServerFeaturesSnapshot } from '@/features/serverFeaturesClient';
import { createDeferred } from '@/testkit/async/deferred';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { withTempDir } from '@/testkit/fs/tempDir';
import { enrichCliActionApprovalContext } from './enrichCliActionApprovalContext';

vi.mock('node:fs/promises', async importOriginal => {
  const fs = await importOriginal<typeof import('node:fs/promises')>();
  return { ...fs, stat: vi.fn(fs.stat) };
});

it('starts the local Machine registration read while authenticated Home features are pending', async () => {
  await withTempDir('approval-routing-', async homeDir => {
    const env = createEnvKeyScope(['HAPPIER_HOME_DIR']);
    try {
      env.patch({ HAPPIER_HOME_DIR: homeDir });
      reloadConfiguration();
      await updateMachineRegistration(() => ({ machineId: 'machine-installed', confirmedByServer: true }));
      vi.mocked(stat).mockClear();
      const features = createDeferred<CliServerFeaturesSnapshot>();
      const pending = enrichCliActionApprovalContext({
        context: { surface: 'rpc' },
        fixedServerId: null,
        resolveServerFeaturesSnapshot: () => features.promise,
      });
      const registrationReadsWhileHomePending = vi.mocked(stat).mock.calls.length;
      features.resolve({
        status: 'ready',
        provenance: 'authenticated',
        features: FeaturesResponseSchema.parse({
          features: {},
          capabilities: { serverIdentity: { serverIdentityId: 'srv_approval_home' } },
        }),
      });
      await expect(pending).resolves.toEqual({
        surface: 'rpc',
        serverIdentityId: 'srv_approval_home',
        defaultSessionMachineId: 'machine-installed',
      });
      expect(registrationReadsWhileHomePending).toBe(1);
    } finally {
      env.restore();
      reloadConfiguration();
    }
  });
});
