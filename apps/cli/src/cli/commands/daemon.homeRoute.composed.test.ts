import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { getReleaseRingCatalogEntry } from '@happier-dev/release-runtime/releaseRings';

import { configuration, reloadConfiguration } from '@/configuration';
import { updateMachineRegistration } from '@/daemon/machineIdentity/machineRegistrationStore';
import {
  acquireDaemonLock,
  clearDaemonStateForLockOwner,
  releaseDaemonLock,
  writeDaemonStateForLockOwner,
  writeStoredCredentialsForServerId,
} from '@/persistence';
import { addServerProfile, adoptServerProfileHomeConnectionDescriptor } from '@/server/serverProfiles';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { withTempDir } from '@/testkit/fs/tempDir';
import { captureStdoutJsonOutput } from '@/testkit/logger/captureOutput';
import { createFileHomeConnectionDescriptorContinuityStore } from '../../../../server/sources/app/features/homeConnectionDescriptorContinuity';
import { readHomeConnectionDescriptor } from '../../../../server/sources/app/features/homeConnectionDescriptorPublication';
import { handleDaemonCliCommand } from './daemon';
import { handleDoctorCliCommand } from './doctor';

it.each([
  { carrier: null, certificateReason: 'missing' },
  { carrier: null, readinessRefusal: { status: 400, retryable: true } },
] as const)('reports a published Home refusal in daemon status and doctor (%j)', async homeRoute => {
  await withTempDir('happier-daemon-home-route-', async (homeDir) => {
    const env = createEnvKeyScope(['HAPPIER_HOME_DIR', 'HAPPIER_SERVER_URL', 'HAPPIER_PUBLIC_SERVER_URL',
      'HAPPIER_LOCAL_SERVER_URL', 'HAPPIER_WEBAPP_URL', 'HAPPIER_ACTIVE_SERVER_ID', 'HAPPIER_HOME_CARRIER_POLICY',
      'HAPPIER_DAEMON_SERVICE_USER_HOME_DIR', 'HAPPIER_DAEMON_LIFECYCLE_SCOPE_ID', 'NO_PROXY']);
    const origin = 'https://127.0.0.1:1';
    const output = captureStdoutJsonOutput<unknown>();
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation((code) => { throw new Error(`exit:${code}`); });
    try {
      env.patch({ HAPPIER_HOME_DIR: homeDir, HAPPIER_SERVER_URL: undefined, HAPPIER_PUBLIC_SERVER_URL: undefined,
        HAPPIER_LOCAL_SERVER_URL: undefined, HAPPIER_WEBAPP_URL: undefined, HAPPIER_ACTIVE_SERVER_ID: undefined,
        HAPPIER_HOME_CARRIER_POLICY: 'automatic', HAPPIER_DAEMON_SERVICE_USER_HOME_DIR: homeDir,
        HAPPIER_DAEMON_LIFECYCLE_SCOPE_ID: 'home-route-refusal', NO_PROXY: '127.0.0.1' });
      reloadConfiguration();
      const descriptor = await readHomeConnectionDescriptor({
        env: { HAPPIER_SERVER_IDENTITY_ID: 'srv_home_route_refusal', HAPPIER_CANONICAL_SERVER_URL: origin,
          HAPPIER_PUBLIC_SERVER_URL: origin },
        continuityStore: createFileHomeConnectionDescriptorContinuityStore(join(homeDir, 'home.descriptor.json')),
        visibility: 'authenticated',
        resolveIrohEndpointState: () => ({ status: 'not-composed', snapshot: null, failureReason: null }),
      });
      if (!descriptor) throw new Error('HTTPS-only Home descriptor was not published');
      const profile = await addServerProfile({ name: 'Protected Home', serverUrl: origin, webappUrl: origin,
        clientCertificate: { origin, certificatePath: join(homeDir, 'machine.crt'), keyPath: join(homeDir, 'machine.key') } });
      await adoptServerProfileHomeConnectionDescriptor({ descriptor, expectedProfileId: profile.id, observation: 'exact', use: true });
      reloadConfiguration();
      await writeStoredCredentialsForServerId(profile.id, { token: 'fixture-stored-token', encryption: null });
      await updateMachineRegistration(() => ({ machineId: 'fixture-machine', confirmedByServer: true }));

      const lock = await acquireDaemonLock();
      if (!lock) throw new Error('Could not acquire the fixture daemon lifecycle lock');
      const state = { pid: process.pid, httpPort: 0, startedAt: Date.now(), startedWithCliVersion: configuration.currentCliVersion,
        startedWithPublicReleaseChannel: getReleaseRingCatalogEntry(configuration.publicReleaseRing).publicLabel,
        startupSource: 'manual', machineControlReady: false, homeRoute } as const;
      try {
        expect(writeDaemonStateForLockOwner(lock, state)).toBe(true);

        await handleDoctorCliCommand({ args: ['doctor', '--json'], rawArgv: [], terminalRuntime: null });
        expect.soft(output.json()).toMatchObject({ daemonStatus: { daemon: { running: true, healthy: false, homeRoute } } });
        output.chunks.length = 0;
        await expect(handleDaemonCliCommand({ args: ['daemon', 'status', '--json'], rawArgv: [], terminalRuntime: null }))
          .rejects.toThrow('exit:0');
        expect(output.json()).toMatchObject({ daemon: { running: true, healthy: false, homeRoute },
          auth: { authenticated: false, credentialState: 'unknown', machineRegistrationState: 'server-confirmed' } });
      } finally {
        clearDaemonStateForLockOwner(lock, state);
        await releaseDaemonLock(lock);
      }
    } finally {
      exitSpy.mockRestore();
      output.restore();
      env.restore();
      reloadConfiguration();
    }
  });
});
