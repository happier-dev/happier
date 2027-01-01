import { readInstallationMlDsa65PublicKey } from '@/daemon/identity/readInstallationMlDsa65PublicKey';
import { randomBytes, randomUUID } from 'node:crypto';
import fastify from 'fastify';
import { describe, expect, it, onTestFinished } from 'vitest';
import { deriveAccountMlDsa65PublicKey } from '@happier-dev/protocol/crypto/accountMlDsa65';
import { deriveAccountSigningSeedV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { signRestrictedArmingDelegationV1 } from '@happier-dev/protocol/deployments/machineSecretGrantV1';
import { signMachineInstallationBindingV1, signMachineInstallationBindingV2 } from '@happier-dev/protocol/machines/identity/machineInstallationBindingV1';
import { sealMachineInstallationDataKeyEnvelopeV1 } from '@happier-dev/protocol/machines/identity/machineInstallationDataKeyV1';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { socketRpcCodec } from '@happier-dev/sync-client';
import { configuration, reloadConfiguration } from '@/configuration';
import { readOrCreateInstallationIdentity } from '@/daemon/identity/store';
import { readInstallationXWingPublicKey } from '@/daemon/identity/readInstallationXWingPublicKey';
import { recordPairedInstallationBinding } from '@/daemon/machineIdentity/pairedInstallationBinding';
import { updateMachineRegistration } from '@/daemon/machineIdentity/machineRegistrationStore';
import { writeStoredCredentialsForServerId, readStoredCredentialsForServerId } from '@/persistence';
import { withRestrictedMachineStartupClient } from '@/daemon/testkit/restrictedMachineStartup.testkit';
import { withTempDir } from '@/testkit/fs/tempDir';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { ApiClient } from './api';
// Loaded here: `machineSyncClient` imports it on first use, and loading it inside a case uses up that case's time.
import './apiMachine';
import { runWithServerHttpBaseUrl } from './client/serverHttpBaseUrl';
import { ensureMachineRegistered } from './machine/ensureMachineRegistered';
import { decodeBase64, decrypt, encodeBase64, encrypt } from './encryption';
import { RpcHandlerManager } from './rpc/RpcHandlerManager';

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
      const expected = { ...scope, accountId, installationMlDsa65Pk: readInstallationMlDsa65PublicKey(installation),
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
        installationPublicKey: Buffer.from(installation.publicKey, 'base64url').toString('base64'), installationMlDsa65PublicKey: readInstallationMlDsa65PublicKey(installation), storageMode: 'e2ee',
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

describe("the key of a Restricted Machine's row", () => {
  it.each([
    { enrolled: 'direct', name: 'keeps the key this computer made across restarts and reloads' },
    { enrolled: 'hosted', name: 'keeps the key its Home made for a hosted computer' },
  ] as const)('$name', async ({ enrolled }) => {
    await withRestrictedRow(enrolled, async f => {
      for (const _start of ['first', 'restart']) {
        const computer = await f.start();
        expect(await computer.call(f.dataKey)).toMatchObject({ k: 'res' });
        await computer.reload();
        expect(await computer.call(f.dataKey)).toMatchObject({ k: 'res' });
      }
    });
  });

  it('refuses remote calls when the Home puts another key on the row of a computer that made its own', async () => {
    await withRestrictedRow('direct', async f => {
      const running = await f.start();
      const other = await f.publishOtherKey();
      await running.reload();
      expect(await running.call(other)).toMatchObject({ errorCode: 'machine_key_unconfirmed' });

      const restarted = await f.start();
      expect(await restarted.call(other)).toMatchObject({ errorCode: 'machine_key_unconfirmed' });
    });
  });
});

type RestrictedRow = Readonly<{
  dataKey: Uint8Array;
  publishOtherKey: () => Promise<Uint8Array>;
  start: () => Promise<Readonly<{ reload: () => Promise<void>; call: (key: Uint8Array) => Promise<unknown> }>>;
}>;

/** An enrolled Restricted computer and the row and key its Home serves. Home HTTP is the only substituted boundary. */
async function withRestrictedRow(enrolled: 'direct' | 'hosted', run: (row: RestrictedRow) => Promise<void>): Promise<void> {
  await withRestrictedMachineStartupClient(async cli => {
    const accountId = 'installed-account';
    const managedEnrollment = { managedId: 'managed-machine', requestId: 'enrollment-request' };
    const scope = { v: 1 as const, homeId: 'srv_cliFixture', machineId: 'installed-machine', installationId: cli.installationId, managedEnrollment };
    const token = `header.${Buffer.from(JSON.stringify({ sub: accountId, sid: 'installed-sign-in', restrictedMachine: scope,
      provenance: { v: 1, kind: 'restricted_machine', authority: 'account_automation' } })).toString('base64url')}.signature`;
    const { homeId, machineId } = scope;
    const installed = { homeId, machineId, installationId: cli.installationId, accountId,
      installationMlDsa65Pk: cli.installationMlDsa65Pk, installationXWingPk: cli.installationXWingPk };
    const expected = { v: 1 as const, ...installed };
    const recoverySecret = randomBytes(32);
    const accountMlDsa65PublicKey = await deriveAccountMlDsa65PublicKey(deriveAccountSigningSeedV2(recoverySecret));
    const accountMlDsa65Pk = Buffer.from(accountMlDsa65PublicKey).toString('base64url');
    const direct = await signMachineInstallationBindingV1({ payload: expected, recoverySecret, accountMlDsa65Pk, randomBytes });
    if (!direct) throw new Error('Expected the signed installation binding');
    const dataKey = new Uint8Array(randomBytes(32));
    await cli.install({ binding: direct, token, accountMlDsa65PublicKey, ...(enrolled === 'direct' ? { machineKey: dataKey } : {}) });
    if (enrolled === 'hosted') {
      const delegateSigningSeed = randomBytes(32), armingGrantId = randomUUID();
      const arming = { homeId, accountId, automationId: 'workflow', templateVersion: 1, armingGrantId };
      const delegation = await signRestrictedArmingDelegationV1({ accountMlDsa65Pk, recoverySecret, randomBytes, scope: { v: 1, ...arming,
        presetId: 'preset', resources: [], capability: 'restrictedEnrollmentAndFirstRun', delegate: { kind: 'home', keyId: armingGrantId,
          mlDsa65Pk: Buffer.from(await deriveAccountMlDsa65PublicKey(delegateSigningSeed)).toString('base64url') } } });
      const hosted = delegation && await signMachineInstallationBindingV2({ delegation, delegateSigningSeed, randomBytes,
        scope: { ...installed, ...arming, managedId: managedEnrollment.managedId,
          runId: managedEnrollment.requestId, automationRunId: managedEnrollment.requestId } });
      if (!hosted) throw new Error('Expected the hosted installation binding');
      await updateMachineRegistration(current => ({ ...current, accountMlDsa65PkByMachineId: {},
        installationBindingByMachineId: { [machineId]: hosted } }));
    }

    const metadata = { host: 'registered-host', homeDir: '/home/guest', platform: 'linux', happyCliVersion: 'test', happyHomeDir: '/home/guest/.happier' };
    let version = 0, row: Record<string, unknown> = {}, envelope = '';
    const publish = async (key: Uint8Array) => {
      version += 1;
      const sealed = await sealMachineInstallationDataKeyEnvelopeV1({ dataKey: key, binding: direct, expected, accountMlDsa65Pk,
        scope: { purpose: 'machine' }, randomBytes });
      if (!sealed) throw new Error('Expected the installation envelope');
      envelope = encodeBase64(sealed);
      row = { id: machineId, managedMachineRef: null, installationId: cli.installationId,
        installationMlDsa65PublicKey: cli.installationMlDsa65Pk, storageMode: 'e2ee',
        access: { custodian: { accountId, displayName: 'Account' }, role: 'manage', resourceMode: 'e2ee', accessState: 'ready' },
        metadata: encodeBase64(encrypt(key, 'dataKey', metadata)), metadataVersion: version,
        daemonState: null, daemonStateVersion: version, dataEncryptionKey: null };
    };
    await publish(dataKey);
    const app = fastify();
    app.get(`/v1/machines/${machineId}`, async () => ({ machine: row }));
    app.get(`/v1/machines/${machineId}/installation-data-key`, async () => ({ installationDataEncryptionKey: envelope }));
    app.post(`/v1/machines/${machineId}/admission/verify`, async () => ({ v: 1, ok: true }));
    const origin = await app.listen({ host: '127.0.0.1', port: 0 });
    try {
      await runWithServerHttpBaseUrl(origin, () => run({
        dataKey,
        publishOtherKey: async () => { const key = new Uint8Array(randomBytes(32)); await publish(key); return key; },
        start: async () => {
          const api = await ApiClient.create({ token, encryption: null });
          const { machine } = await ensureMachineRegistered({ api, machineId, metadata });
          const client = await api.machineSyncClient(machine);
          onTestFinished(() => client.shutdown());
          client.setRPCHandlers({ spawnSession: async () => { throw new Error('Unexpected Session spawn'); },
            stopSession: async () => false, requestShutdown() {} });
          const manager: unknown = Reflect.get(client, 'rpcHandlerManager');
          if (!(manager instanceof RpcHandlerManager)) throw new Error('Missing installed Machine RPC receiver');
          const method = `${machineId}:${RPC_METHODS.BASH}`;
          return {
            // Runs when the Home announces a Machine change.
            reload: async () => { await Reflect.get(client, 'refreshMachineFromServer').call(client); },
            /** What the owner reads back from a remote call sealed with `key`: an answer sealed with it, or the plain refusal. */
            call: async key => {
              const params = await socketRpcCodec.encodeParams({ mode: 'e2ee', cipher: {
                encryptRaw: async value => encodeBase64(encrypt(key, 'dataKey', value)),
                decryptRaw: async value => decrypt(key, 'dataKey', decodeBase64(value)) } },
              { command: 'true' }, { method, callId: randomUUID().replaceAll('-', '') });
              const answer: unknown = await manager.handleRequest({ method, params, callerAuthority: 'present_user',
                machineAdmission: { actorAccountId: accountId, custodianAccountId: accountId, machineId,
                  installationId: cli.installationId, role: 'manage', encryptionMode: 'e2ee' } }, undefined, 'authenticated_home_socket');
              return typeof answer === 'string' ? decrypt(key, 'dataKey', decodeBase64(answer)) : answer;
            },
          };
        },
      }));
    } finally {
      await app.close();
    }
  });
}
