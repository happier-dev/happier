import { randomBytes } from 'node:crypto';
import fastify from 'fastify';
import { expect, it } from 'vitest';
import { deriveAccountMlDsa65PublicKey } from '@happier-dev/protocol/crypto/accountMlDsa65';
import { deriveAccountSigningSeedV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { signMachineInstallationBindingV1 } from '@happier-dev/protocol/machines/identity/machineInstallationBindingV1';
import { sealMachineInstallationDataKeyEnvelopeV1 } from '@happier-dev/protocol/machines/identity/machineInstallationDataKeyV1';
import { configuration, reloadConfiguration } from '@/configuration';
import { readOrCreateInstallationIdentity } from '@/daemon/identity/store';
import { readInstallationXWingPublicKey } from '@/daemon/identity/readInstallationXWingPublicKey';
import { recordPairedInstallationBinding } from '@/daemon/machineIdentity/pairedInstallationBinding';
import { updateMachineRegistration } from '@/daemon/machineIdentity/machineRegistrationStore';
import { writeStoredCredentialsForServerId, readStoredCredentialsForServerId } from '@/persistence';
import { withTempDir } from '@/testkit/fs/tempDir';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { ApiClient } from './api';
import { runWithServerHttpBaseUrl } from './client/serverHttpBaseUrl';
import { ensureMachineRegistered } from './machine/ensureMachineRegistered';
import { encodeBase64, encrypt } from './encryption';

it('starts an installed Restricted Machine from its own encrypted detail and installation key and refuses other Machines', async () => {
  await withTempDir('restricted-machine-startup-', async home => {
    const env = createEnvKeyScope(['HAPPIER_HOME_DIR', 'HAPPIER_SERVER_URL', 'HAPPIER_API_TOKEN']);
    const app = fastify();
    const paths: string[] = [];
    try {
      env.patch({ HAPPIER_HOME_DIR: home, HAPPIER_SERVER_URL: 'https://restricted-startup.test', HAPPIER_API_TOKEN: undefined });
      reloadConfiguration();
      const installation = await readOrCreateInstallationIdentity();
      const scope = { v: 1 as const, homeId: 'srv_cliFixture', machineId: 'installed-machine', installationId: installation.installationId };
      const accountId = 'installed-account';
      const payload = { sub: accountId, sid: 'installed-sign-in', restrictedMachine: scope,
        provenance: { v: 1, kind: 'restricted_machine', authority: 'account_automation' } };
      const token = `header.${Buffer.from(JSON.stringify(payload)).toString('base64url')}.signature`;
      const expected = { ...scope, accountId, installationEd25519Pk: installation.publicKey,
        installationXWingPk: await readInstallationXWingPublicKey(installation) };
      const recoverySecret = randomBytes(32);
      const accountMlDsa65PublicKey = await deriveAccountMlDsa65PublicKey(deriveAccountSigningSeedV2(recoverySecret));
      const accountMlDsa65Pk = Buffer.from(accountMlDsa65PublicKey).toString('base64url');
      const binding = await signMachineInstallationBindingV1({ payload: expected, recoverySecret, accountMlDsa65Pk, randomBytes });
      expect(await recordPairedInstallationBinding({ binding, token, homeServerIdentityId: scope.homeId, accountMlDsa65PublicKey })).toBe(true);
      await updateMachineRegistration(current => ({ ...current, accountId, machineId: scope.machineId, confirmedByServer: true }));
      await writeStoredCredentialsForServerId(configuration.activeServerId, { token, encryption: null });
      const credentials = await readStoredCredentialsForServerId(configuration.activeServerId);
      if (!credentials) throw new Error('Missing installed credential');
      const dataKey = new Uint8Array(randomBytes(32));
      const envelope = await sealMachineInstallationDataKeyEnvelopeV1({ dataKey, binding, expected, accountMlDsa65Pk,
        scope: { purpose: 'machine' }, randomBytes });
      if (!envelope) throw new Error('Missing installation envelope');
      const metadata = { host: 'registered-host', homeDir: '/home/guest', platform: 'linux', happyCliVersion: 'test', happyHomeDir: '/home/guest/.happier' };
      const daemonState = { status: 'running' as const };
      const detailPath = `/v1/machines/${scope.machineId}`;
      const keyPath = `${detailPath}/installation-data-key`;
      let returnedEnvelope = encodeBase64(envelope);
      app.addHook('onRequest', async (request, reply) => {
        expect(request.headers.authorization).toBe(`Bearer ${token}`);
        paths.push(`${request.method} ${request.url}`);
        if (request.method !== 'GET' || (request.url !== detailPath && request.url !== keyPath)) {
          return reply.code(403).send({ error: 'present_user_required' });
        }
      });
      app.get(detailPath, async () => ({ machine: {
        id: scope.machineId, managedMachineRef: null, installationId: installation.installationId,
        installationPublicKey: Buffer.from(installation.publicKey, 'base64url').toString('base64'), storageMode: 'e2ee',
        access: { custodian: { accountId, displayName: 'Account' }, role: 'manage', resourceMode: 'e2ee', accessState: 'ready' },
        metadata: encodeBase64(encrypt(dataKey, 'dataKey', metadata)), metadataVersion: 1,
        daemonState: encodeBase64(encrypt(dataKey, 'dataKey', daemonState)), daemonStateVersion: 1,
        dataEncryptionKey: null,
      } }));
      app.get(keyPath, async () => ({ installationDataEncryptionKey: returnedEnvelope }));
      const runtimeOrigin = await app.listen({ host: '127.0.0.1', port: 0 });
      await runWithServerHttpBaseUrl(runtimeOrigin, async () => {
        const api = await ApiClient.create(credentials);
        await expect(ensureMachineRegistered({ api, machineId: scope.machineId, metadata })).resolves.toMatchObject({
          machineId: scope.machineId, didRotateMachineId: false,
          machine: { metadata, daemonState, encryptionMode: 'e2ee', encryptionKey: dataKey },
        });
        expect(paths).toEqual([`GET ${detailPath}`, `GET ${keyPath}`]);
        await expect(api.getMachine('foreign-machine')).rejects.toMatchObject({ code: 'machine_content_key_unavailable' });
        expect(paths).toEqual([`GET ${detailPath}`, `GET ${keyPath}`]);
        const foreign = await fetch(`${runtimeOrigin}/v1/machines/foreign-machine`, { headers: { Authorization: `Bearer ${token}` } });
        expect(foreign.status).toBe(403);
        expect(await foreign.json()).toEqual({ error: 'present_user_required' });
        returnedEnvelope = 'invalid';
        await expect(api.getMachine(scope.machineId)).rejects.toMatchObject({ code: 'machine_content_key_unavailable' });
      });
    } finally {
      env.restore();
      reloadConfiguration();
      await app.close();
    }
  });
});
