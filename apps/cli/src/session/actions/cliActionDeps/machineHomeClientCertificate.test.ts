import { join } from 'node:path';
import { expect, it } from 'vitest';
import { MACHINE_HOME_CLIENT_CERTIFICATE_SET_ACTION_ID_V1 } from '@happier-dev/protocol/actions/specs/machineConnectionActionIdsV1';
import type { ActionExecutorContext } from '@happier-dev/protocol';

import { reloadConfiguration } from '@/configuration';
import { addServerProfile, getServerProfile } from '@/server/serverProfiles';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { withTempDir } from '@/testkit/fs/tempDir';
import { createCliMachineActionDeps } from './machine';
import { createCliMachineActionTransport } from './machineTransport';

it('updates only the receiving daemon profile with current custodian admission', async () => {
  await withTempDir('machine-home-certificate-action-', async homeDir => {
    const env = createEnvKeyScope(['HAPPIER_HOME_DIR', 'HAPPIER_SERVER_URL', 'HAPPIER_LOCAL_SERVER_URL',
      'HAPPIER_PUBLIC_SERVER_URL', 'HAPPIER_WEBAPP_URL', 'HAPPIER_ACTIVE_SERVER_ID']);
    env.patch({ HAPPIER_HOME_DIR: homeDir, HAPPIER_SERVER_URL: undefined,
      HAPPIER_LOCAL_SERVER_URL: undefined, HAPPIER_PUBLIC_SERVER_URL: undefined,
      HAPPIER_WEBAPP_URL: undefined, HAPPIER_ACTIVE_SERVER_ID: undefined });
    try {
      reloadConfiguration();
      const origin = 'https://home.example.test';
      const other = 'https://other.example.test';
      const profile = await addServerProfile({ name: 'Receiving Home', serverUrl: origin, webappUrl: origin, use: true,
        clientCertificate: { origin, certificatePath: join(homeDir, 'cert.pem'), keyPath: join(homeDir, 'key.pem') } });
      const unrelated = await addServerProfile({ name: 'Other Home', serverUrl: other, webappUrl: other,
        clientCertificate: { origin: other, certificatePath: join(homeDir, 'other-cert.pem'), keyPath: join(homeDir, 'other-key.pem') } });
      const token = `e30.${Buffer.from(JSON.stringify({ sub: 'custodian' })).toString('base64url')}.fixture`;
      const params = { token, serverId: profile.id, explicitMachineId: 'machine' };
      const deps = createCliMachineActionDeps(params, { ...createCliMachineActionTransport(params),
        resolveServerRequestHeaders: () => ({}) });
      const custody = { actorAccountId: 'custodian', custodianAccountId: 'custodian', machineId: 'machine',
        installationId: 'installation', role: 'manage', encryptionMode: 'plain' } as const;
      const context: ActionExecutorContext = { surface: 'agent', authority: 'account_automation',
        machineAdmission: custody, verifyMachineAdmissionCurrent: async () => true };
      const execute = (machineId: string, context: ActionExecutorContext) => deps.machinePageAction!({
        actionId: MACHINE_HOME_CLIENT_CERTIFICATE_SET_ACTION_ID_V1, input: { machineId, credential: null }, context,
      });
      await expect(execute('other-machine', context)).resolves.toMatchObject({ ok: false, errorCode: 'custodian_only' });
      await expect(execute('machine', { ...context, machineAdmission: { ...custody, actorAccountId: 'other' } }))
        .resolves.toMatchObject({ ok: false, errorCode: 'custodian_only' });
      await expect(execute('machine', { ...context, verifyMachineAdmissionCurrent: async () => false }))
        .resolves.toMatchObject({ ok: false, errorCode: 'credential_scope_changed' });
      expect((await getServerProfile(profile.id)).clientCertificate).toBeDefined();
      await expect(execute('machine', context)).resolves.toEqual({ status: 'removed' });
      expect((await getServerProfile(profile.id)).clientCertificate).toBeUndefined();
      expect((await getServerProfile(unrelated.id)).clientCertificate).toBeDefined();
    } finally {
      env.restore();
      reloadConfiguration();
    }
  });
});
