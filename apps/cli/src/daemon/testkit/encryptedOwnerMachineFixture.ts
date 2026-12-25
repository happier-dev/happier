import { randomUUID } from 'node:crypto';
import { access } from 'node:fs/promises';
import { join } from 'node:path';
import axios from 'axios';
import nacl from 'tweetnacl';
import { vi } from 'vitest';
import { decodeBase64, encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { deriveAccountMachineKeyFromRecoverySecret } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { createFirstAccountPqEnrollmentFromRecoverySecretV1 } from '@happier-dev/protocol/crypto/accountPqEnrollment';
import { createAccountPqCurrentBindingSigningInput } from '@happier-dev/protocol/crypto/accountPqCurrentBinding';
import { signAccountContentKeyBindingV1 } from '@happier-dev/protocol/crypto/accountContentKeyBindingV1';
import { openEncryptedDataKeyEnvelopeV1, sealEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { deriveAccountContentRootV2, deriveAccountXWingSeedV1 } from '@happier-dev/protocol/crypto/keyDerivation';
import { createXWingDraft11Recipient } from '@happier-dev/protocol/crypto/xWingDraft11';
import { xWingDraft11Kem } from '@happier-dev/protocol/crypto/xWingDraft11Kem';
import { computeContentPublicKeyFingerprint } from '@happier-dev/protocol/machines/identity/contentPublicKeyFingerprint';
import { computeMachineOwnerEnvelopeFingerprintV1 } from '@happier-dev/protocol/machines/machineOwnerEnvelopeFingerprintV1';
import { MachineContentKeyTransitionInputV1Schema } from '@happier-dev/protocol/machines/machineContentKeyTransitionV1';
import { encodePlainMachineStoredContent, MACHINE_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol/machines/machineStoredContent';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { SOCKET_RPC_EVENTS } from '@happier-dev/protocol/socketRpc';
import { createSocketTransportAdapter, socketRpcCodec } from '@happier-dev/sync-client';
import * as syncClient from '@happier-dev/sync-client/socket/createHappierSocket';
import { createApiSessionSocketStub } from '@/testkit/backends/apiSessionSocketHarness';
import { createInstalledFilesystemMachineFixture } from './installedFilesystemMachineFixture';
import { writeStoredCredentialsForServerId } from '@/persistence';
import { decrypt, encrypt } from '@/api/encryption';
import { ApiClient } from '@/api/api';
import { recordInstalledMachineKey } from '@/api/machine/installedMachineKey';
import { configuration } from '@/configuration';
import { createMachineContentCodec } from '@/api/machine/machineStoredContent';

const homeId = 'srv_filesystem_held_owner';
export const machineContent = { host: 'host', platform: 'linux', happyCliVersion: '0.3', homeDir: '/home/owner', happyHomeDir: '/home/owner/.happier' };
export const codecFor = (key: Uint8Array) => createMachineContentCodec({ encryptionMode: 'e2ee', encryptionKey: key, encryptionVariant: 'dataKey' });

/** An encrypted Account's own computer without a share. Home HTTP is the only substituted boundary; the Machine client, RPC receiver and shell are real. */
export async function createEncryptedOwnerMachine(options: Readonly<{ wrapperless?: true;
  /** The daemon starts with this key on record, and the Home refuses the key change. */
  recordedKey?: Uint8Array }> = {}) {
  const recoverySecret = nacl.randomBytes(32), machineKey = options.wrapperless ? recoverySecret : nacl.randomBytes(32);
  const encryptionVariant = options.wrapperless ? 'legacy' as const : 'dataKey' as const;
  const contentRoot = deriveAccountContentRootV2(recoverySecret);
  const credentials = { token: `e30.${Buffer.from(JSON.stringify({ sub: 'owner',
    provenance: { v: 1, kind: 'terminal', authority: 'account_automation' } })).toString('base64url')}.signature`,
    encryption: { type: 'legacy' as const, secret: recoverySecret } };
  const guestSecret = nacl.randomBytes(32), guestSigning = nacl.sign.keyPair.fromSeed(guestSecret);
  const guestContent = nacl.box.keyPair();
  const guestProof = await createFirstAccountPqEnrollmentFromRecoverySecretV1({ accountId: 'other-person', homeId,
    recoverySecret: guestSecret, randomBytes: nacl.randomBytes });
  const guest = { recipientAccountId: 'other-person', signedXWingRecipient: guestProof, recipientEd25519Pk: guestProof.binding.ed25519Pk,
    contentKey: { status: 'available' as const, accountSigningPublicKey: Buffer.from(guestSigning.publicKey).toString('hex'),
      contentPublicKey: encodeBase64(guestContent.publicKey), contentPublicKeySignature: encodeBase64(signAccountContentKeyBindingV1({
        accountSigningSecretKey: guestSigning.secretKey, contentPublicKey: guestContent.publicKey })) },
    contentPublicKeyFingerprint: computeContentPublicKeyFingerprint(createAccountPqCurrentBindingSigningInput(guestProof.binding)),
    encryptedDataKey: null, recipientContentPublicKeyFingerprint: null };
  const seal = (key: Uint8Array) => encodeBase64(sealEncryptedDataKeyEnvelopeV1({ purpose: 'machine', suite: 'self',
    dataKey: key, contentRoot, randomBytes: nacl.randomBytes }));
  const home: { version: number; dataEncryptionKey: string | null; metadata: string } = { version: 1,
    dataEncryptionKey: options.wrapperless ? null : seal(machineKey),
    metadata: createMachineContentCodec({ encryptionMode: 'e2ee', encryptionKey: machineKey, encryptionVariant }).encodeStored(machineContent) };
  const keyChanges: string[] = [];
  const ownerProof = await createFirstAccountPqEnrollmentFromRecoverySecretV1({ accountId: 'owner', homeId, recoverySecret, randomBytes: nacl.randomBytes });
  /** The Home puts another key on the Machine row. */
  const publishOtherKey = (key: Uint8Array, dataEncryptionKey: string) => {
    Object.assign(home, { version: home.version + 1, dataEncryptionKey, metadata: codecFor(key).encodeStored(machineContent) });
  };
  let plainRow: 'other-owner' | 'without-access' | null = null;
  const delivered: Uint8Array[] = [];
  const row = () => ({ id: 'machine', metadata: home.metadata, metadataVersion: home.version, daemonState: null, daemonStateVersion: home.version,
    dataEncryptionKey: home.dataEncryptionKey,
    keyBasis: { dataEncryptionKey: home.dataEncryptionKey, metadataVersion: home.version, daemonStateVersion: home.version },
    access: { custodian: { accountId: 'owner', displayName: 'Owner' }, role: 'manage' as const, resourceMode: 'e2ee' as const, accessState: 'ready' as const } });
  const publishedRow = () => plainRow ? { ...row(), dataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER, keyBasis: undefined,
    metadata: encodePlainMachineStoredContent(machineContent), storageMode: 'plain' as const,
    access: plainRow === 'without-access' ? undefined : { ...row().access,
      custodian: { accountId: 'other-person', displayName: 'Other' }, resourceMode: 'plain' as const } } : row();
  const homeRequests: string[] = [];
  const f = await createInstalledFilesystemMachineFixture({ accountId: 'owner', credentials,
    machineRow: { encryptionMode: 'e2ee', encryptionKey: machineKey, encryptionVariant, metadata: machineContent, metadataVersion: home.version,
      daemonStateVersion: home.version, dataEncryptionKey: home.dataEncryptionKey },
    connectMachine: async (...args) => {
      // A Machine records its key before it registers; an older one without an envelope knows it from its sign-in.
      const recordedKey = options.recordedKey ?? (options.wrapperless ? undefined : machineKey);
      if (recordedKey) await recordInstalledMachineKey({ activeServerDir: configuration.activeServerDir, accountId: 'owner',
        machineId: 'machine', key: recordedKey });
      return (await ApiClient.create(credentials)).machineSyncClient(...args);
    },
    readAdditionalHttpResponse: async url => {
      const path = new URL(url).pathname;
      homeRequests.push(`GET ${path}`);
      if (path === '/v1/account/encryption') return { status: 200, data: { mode: 'e2ee', updatedAt: 1 } };
      if (path === '/v1/account/encryption/currentness') return { status: 200, data: { mode: 'e2ee', version: 1, updatedAt: 1,
        signingKeyFingerprint: 'signing', contentKeyFingerprint: 'content' } };
      if (path === '/v2/account/settings') return { status: 200, data: { content: null, version: 0 } };
      if (path === '/v1/auth/ping') return { status: 200, data: { ok: true } };
      if (path === '/v1/features') return { status: 200, data: { features: {}, capabilities: { serverIdentity: { serverIdentityId: homeId } } } };
      if (path === '/v2/changes') return { status: 200, data: { changes: [], nextCursor: 0 } };
      if (path === '/v1/machines/machine') return { status: 200, data: { machine: publishedRow() } };
      if (path === '/v1/machines/machine/content-key/transition') return { status: 200, data: { machine: row(),
        accountRecipient: { signedXWingRecipient: ownerProof, recipientEd25519Pk: ownerProof.binding.ed25519Pk } } };
      if (path === '/v1/machines/machine/content-root-upgrade') return { status: 404, data: null };
      if (path === '/v1/machines/machine/data-key-envelopes') return { status: 200, data: { machineId: 'machine',
        custodianAccountId: 'owner', encryptionMode: 'e2ee', nextCursor: null, callerDataEncryptionKey: home.dataEncryptionKey,
        machineOwnerEnvelopeFingerprint: home.dataEncryptionKey && computeMachineOwnerEnvelopeFingerprintV1(decodeBase64(home.dataEncryptionKey)),
        content: { metadata: home.metadata, metadataVersion: home.version, daemonState: null, daemonStateVersion: home.version },
        recipients: delivered.length > 0 ? [] : [guest] } };
      return undefined;
    } });
  await writeStoredCredentialsForServerId(f.serverId, credentials);
  const post = vi.mocked(axios.post).getMockImplementation()!;
  vi.spyOn(axios, 'post').mockImplementation(async (url, body, config) => {
    homeRequests.push(`POST ${new URL(String(url)).pathname}`);
    if (String(url).endsWith('/v1/machines/read-batch'))
      return { status: 200, data: { results: [{ status: 'found', machineId: 'machine', machine: row() }] } };
    if (!String(url).endsWith('/v1/machines/machine/content-key/transition')) return post(url, body, config);
    if (options.recordedKey) return { status: 200, data: { kind: 'refused', code: 'machine_unavailable' } };
    const { expected, next } = MachineContentKeyTransitionInputV1Schema.parse(body);
    if (expected.metadataVersion !== home.version || expected.dataEncryptionKey !== home.dataEncryptionKey)
      return { status: 200, data: { kind: 'conflict', current: row().keyBasis } };
    Object.assign(home, { version: home.version + 1, dataEncryptionKey: next.dataEncryptionKey, metadata: next.metadata });
    keyChanges.push(next.dataEncryptionKey);
    return { status: 200, data: { kind: 'committed', machine: row() } };
  });
  const guestRecipient = await createXWingDraft11Recipient(deriveAccountXWingSeedV1(deriveAccountContentRootV2(guestSecret)));
  vi.spyOn(axios, 'patch').mockImplementation(async (url, body) => {
    homeRequests.push(`PATCH ${new URL(String(url)).pathname}`);
    for (const entry of (body as { recipientKeyEnvelopes: { encryptedDataKey: string }[] }).recipientKeyEnvelopes) {
      const key = openEncryptedDataKeyEnvelopeV1({ envelope: decodeBase64(entry.encryptedDataKey), recipient: guestRecipient, kem: xWingDraft11Kem, purpose: 'machine' });
      if (key) delivered.push(key);
    }
    return { status: 200, data: { appliedRecipientAccountIds: ['other-person'], skippedRecipientAccountIds: [] } };
  });
  /** A raw shell call delivered over the Machine socket, sealed with `key`. */
  const shell = async (key: Uint8Array, actorAccountId: string, variant: 'dataKey' | 'legacy' = 'dataKey') => {
    const marker = join(f.directory, `shell-${randomUUID()}`);
    const method = `machine:${RPC_METHODS.BASH}`;
    const params = await socketRpcCodec.encodeParams({ mode: 'e2ee', cipher: {
      encryptRaw: async value => encodeBase64(encrypt(key, variant, value)),
      decryptRaw: async value => decrypt(key, variant, decodeBase64(value)) } }, { command: `printf ran > '${marker}'` }, { method, callId: randomUUID().replaceAll('-', '') });
    await f.rpcHandlerManager.handleRequest({ method, params, callerAuthority: 'present_user',
      machineAdmission: { actorAccountId, custodianAccountId: 'owner', machineId: 'machine',
        installationId: f.installation.installationId, role: 'manage', encryptionMode: 'e2ee' } }, undefined, 'authenticated_home_socket');
    return await access(marker).then(() => 'ran', () => 'refused');
  };
  /** The same call without encryption. */
  const plainShell = async () => {
    const marker = join(f.directory, `shell-${randomUUID()}`);
    await f.invoke(RPC_METHODS.BASH, { command: `printf ran > '${marker}'` });
    return await access(marker).then(() => 'ran', () => 'refused');
  };
  const call = async (name: 'prepareMachineRecipientEnvelopes' | 'refreshMachineFromServer', ...args: unknown[]) => {
    const step: unknown = Reflect.get(f.machine, name);
    if (typeof step !== 'function') throw new Error(`Missing Machine client step: ${name}`);
    await step.apply(f.machine, args);
  };
  /** The key the current row carries, opened as the owner's devices open it. */
  const readCurrentKey = async () => {
    const machine = await (await ApiClient.create(credentials)).getMachine('machine');
    if (machine?.encryptionMode !== 'e2ee') throw new Error('Expected an encrypted Machine');
    return machine.encryptionKey;
  };
  /** Connect the installed client; only the network socket is substituted, on this Machine's own channel. */
  const connect = async () => {
    const createHomeSocket = syncClient.createHappierSocket;
    let machineSocket: ReturnType<typeof createApiSessionSocketStub> | undefined;
    vi.spyOn(syncClient, 'createHappierSocket').mockImplementation(params => {
      if (params.clientType !== 'machine-scoped') return createHomeSocket(params);
      const socket = createApiSessionSocketStub({ emit(event, args, stub) {
        const registration = args[0];
        if (event === SOCKET_RPC_EVENTS.REGISTER && registration && typeof registration === 'object' && 'method' in registration)
          stub.trigger(SOCKET_RPC_EVENTS.REGISTERED, { method: registration.method });
      }, emitWithAck: () => ({ result: 'error' }) });
      machineSocket = socket;
      const boundary = socket as unknown as ReturnType<typeof createHomeSocket>['socket'];
      return { socket: boundary, transport: createSocketTransportAdapter(boundary, { connectTimeoutMs: params.connectTimeoutMs }) };
    });
    f.machine.connect();
    await vi.waitFor(() => { if (!machineSocket?.connected) throw new Error(`Machine socket is not connected: ${homeRequests.join(', ')}`); }, 20_000);
    const socket = machineSocket!;
    return {
      /** The Home announces its current row, as it does after any Machine change; the daemon reads the row itself. */
      announceRow: async () => {
        const reads = () => homeRequests.filter(entry => entry === 'GET /v1/machines/machine').length;
        const before = reads(), current = publishedRow();
        socket.trigger('update', { id: 'machine-change', seq: 2, createdAt: 2, body: { t: 'update-machine', machineId: 'machine',
          dataEncryptionKey: current.dataEncryptionKey, metadata: { version: current.metadataVersion, value: current.metadata } } });
        await vi.waitFor(() => { if (reads() <= before) throw new Error('The daemon did not read its row'); }, 20_000);
        // The read installs or refuses its row in the same task chain.
        await new Promise(resolve => setTimeout(resolve, 200));
      },
      /** An unencrypted shell call from the owner, over the connected Machine socket. */
      plainShell: async () => {
        const marker = join(f.directory, `shell-${randomUUID()}`);
        const answer = await new Promise<unknown>(resolve => socket.trigger(SOCKET_RPC_EVENTS.REQUEST, {
          method: `machine:${RPC_METHODS.BASH}`, params: { command: `printf ran > '${marker}'` }, callerAuthority: 'present_user',
          machineAdmission: { actorAccountId: 'owner', custodianAccountId: 'owner', machineId: 'machine',
            installationId: f.installation.installationId, role: 'manage', encryptionMode: 'plain' } }, resolve));
        return { shell: await access(marker).then(() => 'ran', () => 'refused'), answer };
      },
    };
  };
  return { homeRequests, connect, plainShell,
    /** The shared key change (`prepareMachineContentKeyV1`), as the App runs it before the first share of an older Machine. */
    changeKeyOnOwnerDevice: async () => { await (await ApiClient.create(credentials)).prepareMachineContentKey('machine'); },
    /** Any call from the owner over the Machine socket, with its raw answer. */
    callOwner: () => f.rpcHandlerManager.handleRequest({ method: `machine:${RPC_METHODS.BASH}`, params: 'sealed', callerAuthority: 'present_user' },
      undefined, 'authenticated_home_socket'),
    publishPlainRow: (kind: 'other-owner' | 'without-access') => { home.version += 1; plainRow = kind; }, keyChanges, publishOtherKey, readCurrentKey, machineKey, contentRoot, home, delivered, shell,
    ownerContentPublicKey: nacl.box.keyPair.fromSecretKey(deriveAccountMachineKeyFromRecoverySecret(recoverySecret)).publicKey,
    /** Runs at every daemon start and Machine change (`syncChangesOnConnect`). */
    prepareRecipients: () => call('prepareMachineRecipientEnvelopes', ['machine'], new AbortController().signal),
    /** Runs when the Home announces another Machine key. */
    refresh: () => call('refreshMachineFromServer') };
}
