import { machineMetadataKeysFixture, installationKeyPairFixture } from '../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import axios from 'axios';
import { z } from 'zod/mini';
import tweetnacl from 'tweetnacl';
import { openEncryptedDataKeyEnvelopeV1, sealEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { signAccountContentKeyBindingV1 } from '@happier-dev/protocol/crypto/accountContentKeyBindingV1';
import { computeMachineOwnerEnvelopeFingerprintV1 } from '@happier-dev/protocol/machines/machineOwnerEnvelopeFingerprintV1';
import { buildProviderAccountUsageRefreshChangeV1, type ChangeEntry } from '@happier-dev/protocol/changes';
import { buildProviderAccountUsageMaterialChangesV1 } from '@happier-dev/protocol/changes/providerAccountUsage';
import { buildProviderAccountUsageRecordId } from '@happier-dev/protocol/connect/accountUsage';
import { MachineReadBatchRequestV1Schema } from '@happier-dev/protocol/machines/machineReadBatchV1';
import { MachineRecipientKeyEnvelopeCommitInputV1Schema } from '@happier-dev/protocol/machines/machineAccessV1';
import { createSessionOwnerMetadataV1, projectSessionSharedMetadataV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { sealSessionOwnerMetadataEnvelopeV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataEnvelopesV1';
import { socketRpcCodec, type SocketRpcContent } from '@happier-dev/sync-client';
import { RPC_ERROR_CODES } from '@happier-dev/protocol/rpc';
import { readMachineFinitePolicyV1 } from '@happier-dev/protocol/machines/machineFinitePolicyV1';
import { decodeBase64, decrypt, encodeBase64, encrypt, getRandomBytes } from './encryption';
import { createXWingDraft11Recipient, loadXWingDraft11 } from '@happier-dev/protocol/crypto/xWingDraft11';
import { deriveAccountContentRootV2, deriveAccountXWingSeedV1 } from '@happier-dev/protocol/crypto/keyDerivation';
import { createArtifactOwnerRecipientFixture } from './artifacts/accountArtifactStore.testkit';
import { resolveVerifiedResourceRecipientV1 } from '@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1';

import { bindApiSessionSocketMock, bindApiSessionSocketSequenceMock, createApiSessionSocketStub } from '@/testkit/backends/apiSessionSocketHarness';
import { createDeferred } from '@/testkit/async/deferred';
import { createDaemonAdmissionDrain } from '@/daemon/lifecycle/admissionDrain';
import { createProjectWorkerAdmission } from '@/workspaces/execution/projectWorkerAdmission';
import { MACHINE_UPDATE_OPERATION_PROTOCOL_CAPABILITIES_EVENT_V1 } from '@happier-dev/protocol/machines/operationProtocolCapabilitiesV1';
import { MachineUpdateMetadataRequestSchema, MachineUpdateStateRequestSchema } from '@happier-dev/protocol/machines/metadataUpdate';
import type { ConnectedServicesProjectionNotification } from './apiMachine';
import type { MachineAgentInventoryObservation } from '@/capabilities/snapshots/machineAgentInventory';

const ioMock = vi.hoisted(() => vi.fn());

vi.mock('socket.io-client', () => ({
  io: ioMock,
}));

// The retry scheduler imports native timers. Delegate to the test clock at call time.
vi.mock('node:timers', async (importOriginal) => {
  const timers = await importOriginal<typeof import('node:timers')>();
  return {
    ...timers,
    setTimeout: (...args: Parameters<typeof timers.setTimeout>) => globalThis.setTimeout(...args),
    clearTimeout: (...args: Parameters<typeof timers.clearTimeout>) => globalThis.clearTimeout(...args),
  };
});

// Cold source transformation belongs to collection, not a held-operation deadline.
await Promise.all([import('./api'), import('./apiMachine')]);

/** The Account feed consumes the active settings snapshot; this suite resets modules per case. */
async function seedActiveAccountSnapshot(token: string): Promise<void> {
  const [{ setActiveAccountSettingsSnapshot }, { accountSettingsParse }, { resolveAccountSettingsScopeKey }] = await Promise.all([
    import('@/settings/accountSettings/activeAccountSettingsSnapshot'),
    import('@happier-dev/protocol/account/settings/accountSettings'),
    import('@/settings/accountSettings/accountSettingsScopeKey'),
  ]);
  setActiveAccountSettingsSnapshot({ source: 'network', settings: accountSettingsParse({}), rawSettings: {}, settingsVersion: 1,
    loadedAtMs: 1, settingsSecretsReadKeys: [], scopeKey: resolveAccountSettingsScopeKey({ token: token }) });
}

type ServedSessionRow = Readonly<{ transferredKey: Uint8Array; metadata: string; metadataLayoutVersion: number }>;

function noPublishedMachines(body: unknown) {
  const { machineIds } = MachineReadBatchRequestV1Schema.parse(body);
  return { status: 200, data: { results: machineIds.map(machineId => ({ machineId, status: 'not_found' })) } };
}

const UPDATES_HOME_ID = 'srv_updates_fixture';

/** An enrolled recipient as the current Home serves it: a signed X-Wing current key, opened by its own Account. */
async function enrolledRecipient(accountId: string, secretByte: number) {
  const accountSecret = new Uint8Array(32).fill(secretByte);
  const signed = await createArtifactOwnerRecipientFixture({ homeId: UPDATES_HOME_ID, accountId, accountSecret });
  const xWing = await createXWingDraft11Recipient(deriveAccountXWingSeedV1(deriveAccountContentRootV2(accountSecret)));
  const kem = await loadXWingDraft11();
  const verified = await resolveVerifiedResourceRecipientV1({ ...signed, homeId: UPDATES_HOME_ID, accountId });
  if (!verified) throw new Error('Expected a verified recipient fixture');
  return { signed, fingerprint: verified.bindingFingerprint, open: (encryptedDataKey: string, purpose: 'session' | 'machine') =>
    openEncryptedDataKeyEnvelopeV1({ envelope: decodeBase64(encryptedDataKey), recipient: xWing, kem, purpose }) };
}

describe('ApiMachineClient updates', () => {
  beforeEach(() => {
    const post = axios.post.bind(axios);
    vi.spyOn(axios, 'post').mockImplementation(async (url: string, body: unknown, config?: Parameters<typeof axios.post>[2]) =>
      url.endsWith('/v1/machines/read-batch') ? noPublishedMachines(body) : post(url, body, config));
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    ioMock.mockReset();
    vi.resetModules();
  });

  it('publishes the installation key without rewriting a retained Setup source', async () => {
    const key = new Uint8Array(32).fill(19);
    const setup = { version: 1, revision: 2, exclusions: [], sources: [
      { kind: 'direct', setup: {} },
      { kind: 'accountPreset', presetId: 'saved-preset', presetRevision: 1, contentEncryptionMode: 'plain' as const, setup: {} },
    ] };
    const metadata = { host: 'worker', platform: 'linux', homeDir: '/home/worker', happyHomeDir: '/home/worker/.happier',
      happyCliVersion: 'test', setup };
    const keys = machineMetadataKeysFixture(installationKeyPairFixture(key).publicKey);
    const machine = { id: 'worker', encryptionKey: key, encryptionVariant: 'legacy' as const,
      metadata, metadataVersion: 34, daemonState: null, daemonStateVersion: 0 };
    const writes: unknown[] = [];
    const socket = createApiSessionSocketStub({ connected: true, emitWithAck: (event, payload) => {
      if (event !== 'machine-update-metadata') throw new Error(`Unexpected event: ${event}`);
      const write = MachineUpdateMetadataRequestSchema.parse(payload);
      writes.push(decrypt(key, 'legacy', decodeBase64(write.metadata)));
      return { result: 'success', version: write.expectedVersion + 1, metadata: write.metadata };
    } });
    const { ApiMachineClient } = await import('./apiMachine');
    const client = new ApiMachineClient('token', machine as unknown as ConstructorParameters<typeof ApiMachineClient>[1]);
    Reflect.set(client, 'socket', socket);
    const publishKey = () => client.updateMachineMetadata(current => ({ ...current!, ...keys }));
    try {
      await expect(publishKey()).resolves.toBe('published');
      expect(writes).toEqual([{ ...metadata, ...keys }]);
      await expect(publishKey()).resolves.toBe('unchanged');
      const { mutateMachineSetupDesiredV1 } = await import('@happier-dev/protocol/machines/setup/machineSetupSourcesV1');
      await expect(mutateMachineSetupDesiredV1({ expectedDesiredRevision: 2, sources: [
        { kind: 'direct', setup: {} },
        { kind: 'accountPreset', presetId: 'saved-preset', presetRevision: 1, setup: {}, contentEncryptionMode: 'e2ee' },
      ], exclusions: [] }, {
        read: async () => client.getMachineMetadataSnapshot(),
        compareAndSwap: input => client.compareAndSwapMachineMetadata(input),
      })).resolves.toMatchObject({ status: 'applied', policy: { revision: 3, sources: [
        { kind: 'direct' }, { kind: 'accountPreset', contentEncryptionMode: 'e2ee' },
      ] } });
    } finally { await client.shutdown(); }
  });

  it('publishes only changed Agent install facts while preserving newer equal-probe ordering', async () => {
    const key = new Uint8Array(32).fill(19);
    const machine = { id: 'machine-agent-publication', encryptionKey: key, encryptionVariant: 'legacy' as const,
      metadata: { host: 'worker', platform: 'linux', homeDir: '/home/worker', happyHomeDir: '/home/worker/.happier',
        happyCliVersion: 'test', agentInventory: { checkedAt: 10, installedAgentIds: ['codex'] } },
      metadataVersion: 1, daemonState: null, daemonStateVersion: 0 };
    const published: unknown[] = [];
    let failNextMetadataWrite = false;
    const socket = createApiSessionSocketStub({ connected: true, emitWithAck: (event, payload) => {
      if (event !== 'machine-update-metadata') throw new Error(`Unexpected event: ${event}`);
      if (failNextMetadataWrite) {
        failNextMetadataWrite = false;
        throw Object.assign(new Error('Metadata transport unavailable'), { retryable: false });
      }
      const write = MachineUpdateMetadataRequestSchema.parse(payload);
      published.push(decrypt(key, 'legacy', decodeBase64(write.metadata)));
      return { result: 'success', version: write.expectedVersion + 1, metadata: write.metadata };
    } });
    const { ApiMachineClient } = await import('./apiMachine');
    const client = new ApiMachineClient('token', machine);
    // The Socket is the real metadata publication boundary; reducers, codecs and CAS stay real.
    Reflect.set(client, 'socket', socket);
    const observation = (checkedAt: number, installed: boolean): MachineAgentInventoryObservation => ({ checkedAt,
      snapshot: { path: null, clis: { codex: { available: installed, installed } },
        tmux: { available: false }, windowsTerminal: { available: false } },
    });
    const observe = (checkedAt: number, installed: boolean) => client.updateMachineMetadata(
      current => { if (!current) throw new Error('Expected Machine metadata'); return current; },
      { agentInventoryObservation: observation(checkedAt, installed) },
    );
    try {
      await expect(observe(20, true)).resolves.toBe('unchanged');
      await expect(observe(15, false)).resolves.toBe('unchanged');
      expect(published).toEqual([]);
      expect(machine.metadataVersion).toBe(1);
      await expect(observe(30, false)).resolves.toBe('published');
      expect(machine.metadata.agentInventory).toEqual({ checkedAt: 30, installedAgentIds: [] });
      await expect(observe(40, false)).resolves.toBe('unchanged');
      await expect(observe(35, true)).resolves.toBe('unchanged');
      expect(published).toHaveLength(1);
      await expect(observe(50, true)).resolves.toBe('published');
      expect(machine.metadata.agentInventory).toEqual({ checkedAt: 50, installedAgentIds: ['codex'] });
      expect(published).toHaveLength(2);
      failNextMetadataWrite = true;
      await expect(observe(60, false)).rejects.toThrow('Metadata transport unavailable');
      expect(machine.metadata.agentInventory).toEqual({ checkedAt: 50, installedAgentIds: ['codex'] });
      await expect(observe(70, false)).resolves.toBe('published');
      expect(machine.metadata.agentInventory).toEqual({ checkedAt: 70, installedAgentIds: [] });
      await expect(observe(65, true)).resolves.toBe('unchanged');
      expect(published).toHaveLength(3);
    } finally { await client.shutdown(); }
  });

  it('settles best-effort Agent install facts at once while the Machine socket is down', async () => {
    const key = new Uint8Array(32).fill(19);
    const machine = { id: 'machine-agent-offline', encryptionKey: key, encryptionVariant: 'legacy' as const,
      metadata: { host: 'worker', platform: 'linux', homeDir: '/home/worker', happyHomeDir: '/home/worker/.happier',
        happyCliVersion: 'test', agentInventory: { checkedAt: 10, installedAgentIds: ['codex'] } },
      metadataVersion: 1, daemonState: null, daemonStateVersion: 0 };
    const { ApiMachineClient } = await import('./apiMachine');
    // No socket: the disconnect edge clears it, as a daemon that is offline holds it.
    const client = new ApiMachineClient('token', machine);
    let reducerRuns = 0;
    vi.useFakeTimers();
    try {
      let settled: unknown = 'pending';
      void client.updateMachineMetadata(current => { reducerRuns++; return current!; }, {
        agentInventoryObservation: { checkedAt: 20, snapshot: { path: null, clis: { codex: { available: true, installed: true } },
          tmux: { available: false }, windowsTerminal: { available: false } } },
        settleWhenDisconnected: true,
      }).then(outcome => { settled = outcome; }, error => { settled = error; });
      await vi.advanceTimersByTimeAsync(0);
      // One check, no retry timer, no write prepared.
      expect(settled).toBe('not_connected');
      expect(vi.getTimerCount()).toBe(0);
      expect(reducerRuns).toBe(0);
    } finally {
      await vi.runAllTimersAsync();
      vi.useRealTimers();
      await client.shutdown();
    }
  });

  it('adopts the authoritative child fact from an equal-version socket echo after a metadata acknowledgement', async () => {
    vi.stubEnv('HAPPY_ENABLE_V2_CHANGES', 'false');
    vi.stubGlobal('fetch', vi.fn<typeof fetch>(async () => Response.json({ features: {},
      capabilities: { serverIdentity: { serverIdentityId: 'fixture-home' } } })));
    const key = new Uint8Array(32).fill(83);
    const child = { relation: { managedMachineId: 'managed-child', managedMachineKind: 'devcontainer' as const,
      parentMachineId: 'physical-parent' }, observation: { nativeResourceId: 'old-native', user: 'custom-user',
      workspaceFolder: '/work/custom', storage: { kind: 'child' as const, childPath: '/work/custom' } } };
    const metadata = { host: 'child', platform: 'linux', homeDir: '/home/custom-user',
      happyHomeDir: '/home/custom-user/.happier', happyCliVersion: 'test' };
    vi.spyOn(axios, 'get').mockImplementation(async (url: string) => {
      if (url.endsWith('/v1/account/encryption')) return { status: 200, data: { mode: 'e2ee', updatedAt: 1 } };
      if (url.endsWith('/v1/account/profile')) return { status: 200, data: { id: 'owner' } };
      if (url.endsWith('/v1/machines/child-machine')) return { status: 200, data: { machine: {
        id: 'child-machine', metadata: encodeBase64(encrypt(key, 'legacy', metadata)), metadataVersion: 1,
        daemonState: null, daemonStateVersion: 0, storageMode: 'e2ee', dataEncryptionKey: null, devcontainerChild: child,
      } } };
      return { status: 404, data: { error: 'not_found' } };
    });
    let acknowledgedMetadata = '';
    const socket = createApiSessionSocketStub({ emitWithAck: (event, payload) => {
      if (event === MACHINE_UPDATE_OPERATION_PROTOCOL_CAPABILITIES_EVENT_V1) return { result: 'success', revision: 1 };
      if (event !== 'machine-update-metadata') return { result: 'success', version: 1 };
      const write = MachineUpdateMetadataRequestSchema.parse(payload);
      acknowledgedMetadata = write.metadata;
      return { result: 'success', version: write.expectedVersion + 1, metadata: write.metadata };
    } });
    bindApiSessionSocketSequenceMock(ioMock, [socket, createApiSessionSocketStub()]);
    const { ApiClient } = await import('./api');
    const token = `header.${Buffer.from(JSON.stringify({ sub: 'owner' })).toString('base64url')}.signature`;
    const api = await ApiClient.create({ token, encryption: { type: 'legacy', secret: key } });
    const machine = await api.getMachine('child-machine');
    if (!machine) throw new Error('Expected admitted child Machine');
    const client = await api.machineSyncClient(machine);
    try {
      client.connect();
      await vi.waitFor(() => expect(socket.connected).toBe(true));
      const callerClaim = { ...child, observation: { ...child.observation, nativeResourceId: 'caller-written-not-authority' } };
      await expect(client.updateMachineMetadata(value => ({ ...value!, displayName: 'Renamed', devcontainerChild: callerClaim })))
        .resolves.toBe('published');
      expect(machine.metadata?.devcontainerChild).toEqual(child);
      const replacement = { ...child, observation: { ...child.observation, nativeResourceId: 'replacement-native' } };
      socket.trigger('update', { id: 'child-current', seq: 2, createdAt: 2, body: { t: 'update-machine', machineId: machine.id,
        metadata: { value: acknowledgedMetadata, version: machine.metadataVersion }, devcontainerChild: replacement } });
      expect(machine.metadata).toMatchObject({ displayName: 'Renamed', devcontainerChild: replacement });
      socket.trigger('update', { id: 'child-retired', seq: 3, createdAt: 3, body: { t: 'update-machine', machineId: machine.id,
        devcontainerChild: null } });
      expect(machine.metadata?.devcontainerChild).toBeUndefined();
    } finally { await client.shutdown(); }
  });

  it.each(['machine', 'machineRecipientAccess'] as const)('keeps quota refresh out of Machine reads and delivers the key after the later %s change on another computer of the owner', async (changeKind) => {
    // afterEach resets the module graph; bind the filesystem boundary used by
    // this case's actual ApiMachine, not a retired top-level module instance.
    const persistence = await import('@/persistence');
    const { createDaemonManagedMachinePolicyRuntime, readManagedMachinePolicyCensus } = await import('@/daemon/startup/managedMachinePolicyRuntime');
    // The request-local Home context must belong to this same reset module
    // graph; a retired AsyncLocalStorage instance cannot scope ApiMachine.
    const { runWithServerHttpBaseUrl } = await import('./client/serverHttpBaseUrl');
    // Exercise the real first-feed preparation modules, but finish their cold
    // source transformation before starting the observable live-feed wait.
    await Promise.all([
      import('./machineAccessGrantEnvelopeHost'),
      import('@happier-dev/protocol/sessions/encryption/sessionDataKeyPreparationPass'),
    ]);
    const holder = tweetnacl.box.keyPair();
    const recipient = tweetnacl.box.keyPair();
    const signing = tweetnacl.sign.keyPair();
    const enrolled = await enrolledRecipient('later-team-member', 43);
    const key = new Uint8Array(32).fill(41);
    const token = `header.${Buffer.from(JSON.stringify({ sub: 'bob' })).toString('base64url')}.signature`;
    const contentRoot = new Uint8Array(32).fill(47);
    const credential = { token, encryption: { type: 'dataKey' as const, publicKey: holder.publicKey, machineKey: holder.secretKey, contentRoot } };
    const caller = encodeBase64(sealEncryptedDataKeyEnvelopeV1({ purpose: 'machine', suite: 'legacy', dataKey: key, recipientPublicKey: holder.publicKey, randomBytes: getRandomBytes }));
    // The owner's record on the shared computer names the Team that the recipient joins later.
    const { updateMachineOwnerShareStatementV1 } = await import('@happier-dev/protocol/machines/machineOwnerShareStatementV1');
    const sharedInstallationId = 'shared-installation';
    let sharedMetadata: Record<string, unknown> = { host: 'shared', platform: 'linux', happyCliVersion: '0.3', homeDir: '/home/bob', happyHomeDir: '/home/bob/.happier' };
    await updateMachineOwnerShareStatementV1({ contentRoot, randomBytes: getRandomBytes,
      identity: { homeId: UPDATES_HOME_ID, accountId: 'bob', machineId: 'shared-machine', installationId: sharedInstallationId },
      change: { principal: { kind: 'team', teamId: 'shared-team' }, role: 'use' },
      port: { read: async () => ({ status: 'ready', metadata: sharedMetadata, metadataVersion: 2 }),
        compareAndSwap: async input => { sharedMetadata = input.metadata; return { status: 'applied', metadata: sharedMetadata, metadataVersion: 3 }; } } });
    let delivered: Uint8Array | null = null;
    let teamJoined = false;
    const quietMachineIds = ['bob-desktop', 'bob-laptop', 'bob-workstation'];
    vi.stubGlobal('fetch', vi.fn<typeof fetch>(async () => Response.json({
      features: {}, capabilities: { serverIdentity: { serverIdentityId: UPDATES_HOME_ID } },
    })));
    vi.spyOn(persistence, 'readStoredCredentialsForServerId').mockResolvedValue(credential);
    let savedCursor = 0;
    vi.spyOn(persistence, 'readAccountChangesCursor').mockImplementation(async () => savedCursor);
    const initialCommitted = createDeferred();
    const refreshCommitted = createDeferred();
    const observationCommitted = createDeferred();
    const joinCommitted = createDeferred();
    vi.spyOn(persistence, 'writeAccountChangesCursor').mockImplementation(async (accountId, cursor) => {
      if (accountId !== 'bob') return;
      savedCursor = cursor;
      if (cursor === 1) initialCommitted.resolve();
      if (cursor === 2) refreshCommitted.resolve();
      if (cursor === 4) observationCommitted.resolve();
      if (cursor === 8) joinCommitted.resolve();
    });
    const publishedContent = {
      metadata: encodeBase64(encrypt(key, 'dataKey', sharedMetadata)),
      metadataVersion: 3, daemonState: null, daemonStateVersion: 4,
    };
    const quietMachine = (id: string) => ({
      id, ...publishedContent, managedMachineRef: null, dataEncryptionKey: caller, recipientWorkPending: false,
      keyBasis: { dataEncryptionKey: caller, metadataVersion: 3, daemonStateVersion: 4 },
      access: { custodian: { accountId: 'bob', displayName: 'Bob' }, role: 'manage',
        resourceMode: 'e2ee', accessState: 'ready' },
    });
    const sharedMachine = () => ({
      ...quietMachine('shared-machine'), installationId: sharedInstallationId, recipientWorkPending: teamJoined,
      access: { custodian: { accountId: 'bob', displayName: 'Bob' }, role: 'manage',
        resourceMode: 'e2ee', accessState: 'ready' },
    });
    vi.spyOn(axios, 'get').mockImplementation(async (url: string) => {
      if (url.endsWith('/v1/account/profile')) return { status: 200, data: { id: 'bob' } };
      if (url.endsWith('/v1/account/encryption')) return { status: 200, data: { mode: 'e2ee', updatedAt: 1 } };
      if (url.endsWith('/v1/account/encryption/currentness')) return { status: 200, data: {
        mode: 'e2ee', version: 1, settingsVersion: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 } };
      if (url.includes('/v2/changes?')) {
        // The Home selects by exact kind, so an unsubscribed producer never reaches this page.
        const query = new URL(url).searchParams;
        const subscribed = query.get('kinds')?.split(',').includes(changeKind);
        const cursor = teamJoined ? 8 : 1;
        return { status: 200, data: { changes: subscribed && Number(query.get('after')) < cursor
          ? [{ cursor, kind: changeKind, entityId: 'shared-machine', changedAt: cursor }] : [], nextCursor: cursor } };
      }
      if (url.endsWith('/v1/machines/shared-machine')) return { status: 200, data: { machine: sharedMachine() } };
      const quietId = quietMachineIds.find(id => new URL(url).pathname.startsWith(`/v1/machines/${id}`));
      if (quietId) return { status: 200, data: url.includes('/data-key-envelopes') ? {
        machineId: quietId, custodianAccountId: 'bob', encryptionMode: 'e2ee',
        machineOwnerEnvelopeFingerprint: computeMachineOwnerEnvelopeFingerprintV1(decodeBase64(caller)),
        callerDataEncryptionKey: caller, content: publishedContent, nextCursor: null, recipients: [],
      } : { machine: quietMachine(quietId) } };
      if (url.includes('/v1/machines/shared-machine/data-key-envelopes')) return { status: 200, data: {
        machineId: 'shared-machine', custodianAccountId: 'bob', installationId: sharedInstallationId, encryptionMode: 'e2ee',
        machineOwnerEnvelopeFingerprint: computeMachineOwnerEnvelopeFingerprintV1(decodeBase64(caller)), callerDataEncryptionKey: caller, nextCursor: null,
        content: publishedContent,
        recipients: !teamJoined || delivered ? [] : [{ recipientAccountId: 'later-team-member', teamIds: ['shared-team'], contentKey: { status: 'available',
          accountSigningPublicKey: Buffer.from(signing.publicKey).toString('hex'), contentPublicKey: encodeBase64(recipient.publicKey),
          contentPublicKeySignature: encodeBase64(signAccountContentKeyBindingV1({ accountSigningSecretKey: signing.secretKey, contentPublicKey: recipient.publicKey })) },
          contentPublicKeyFingerprint: enrolled.fingerprint, encryptedDataKey: null, recipientContentPublicKeyFingerprint: null,
          ...enrolled.signed }],
      } };
      return { status: 404, data: { error: 'not_found' } };
    });
    vi.spyOn(axios, 'patch').mockImplementation(async (url: string, body: unknown) => {
      expect(url).toBe('https://holder-home.test/v1/machines/shared-machine/data-key-envelopes');
      const input = MachineRecipientKeyEnvelopeCommitInputV1Schema.parse({ machineId: 'shared-machine', ...z.omit(MachineRecipientKeyEnvelopeCommitInputV1Schema, { machineId: true }).parse(body) });
      delivered = enrolled.open(input.recipientKeyEnvelopes[0]!.encryptedDataKey, 'machine');
      return { status: 200, data: { appliedRecipientAccountIds: ['later-team-member'], skippedRecipientAccountIds: [] } };
    });
    const policyPath = 'https://holder-home.test/v1/machines/managed/controller/policies';
    const post = vi.spyOn(axios, 'post').mockImplementation(async (url: string, body: unknown) => {
      if (url.endsWith('/v1/machines/read-batch')) {
        const { machineIds } = MachineReadBatchRequestV1Schema.parse(body);
        return { status: 200, data: { results: machineIds.map(machineId => {
          const machine = machineId === 'shared-machine' ? sharedMachine()
            : quietMachineIds.includes(machineId) ? quietMachine(machineId) : null;
          return machine ? { machineId, status: 'found', machine } : { machineId, status: 'not_found' };
        }) } };
      }
      expect(url).toBe(policyPath);
      return { status: 200, data: { machines: [], targets: [] } };
    });
    const socket = createApiSessionSocketStub();
    bindApiSessionSocketSequenceMock(ioMock, [socket, createApiSessionSocketStub()]);
    const { ApiMachineClient } = await import('./apiMachine');
    // The daemon supplies its current Home identity, which binds the recipient's signed key.
    const client = runWithServerHttpBaseUrl('https://holder-home.test', () => new ApiMachineClient(token, {
      id: 'bob-executor', encryptionMode: 'e2ee', encryptionKey: key, encryptionVariant: 'dataKey', dataEncryptionKey: caller,
      metadata: null, metadataVersion: 0, daemonState: null, daemonStateVersion: 0,
    }, undefined, { resolveCurrentServerIdentityId: () => UPDATES_HOME_ID }));
    const refreshedRecords: string[] = [];
    client.onConnectedServicesProjection(async change => { refreshedRecords.push(...(change.quotaRefreshRecordIds ?? [])); });
    const policy = createDaemonManagedMachinePolicyRuntime({
      apiMachine: client,
      readCensus: signal => readManagedMachinePolicyCensus({
        homeId: UPDATES_HOME_ID, controller: { machineId: 'bob-executor', installationId: 'installation' },
        custodianAccountId: 'bob', privateKey: signing.secretKey, token, serverUrl: 'https://holder-home.test', signal,
      }),
      executePolicy: async () => { throw new Error('No managed policy expected'); },
    });
    await seedActiveAccountSnapshot(token);
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    try {
      const worklistReads = () => vi.mocked(axios.get).mock.calls.filter(([url]) =>
        url === 'https://holder-home.test/v1/machines/shared-machine/data-key-envelopes?state=action_required',
      ).length;
      const home = 'https://holder-home.test';
      const publish = (id: string, after: number, nextCursor: number, changes: ChangeEntry[]) =>
        runWithServerHttpBaseUrl(home, () => socket.trigger('update', {
          id, seq: nextCursor, createdAt: nextCursor, body: { t: 'account-change',
            rows: { v: 1, after, page: { changes, nextCursor } },
          },
        }));
      runWithServerHttpBaseUrl(home, () => client.connect());
      await initialCommitted.promise;
      expect(delivered).toBeNull();
      expect(axios.patch).not.toHaveBeenCalled();

      const snapshotReads = () => vi.mocked(axios.get).mock.calls.filter(([url]) =>
        /^\/v1\/machines\/[^/]+$/.test(new URL(url).pathname),
      ).length;
      const allWorklistReads = () => vi.mocked(axios.get).mock.calls.filter(([url]) =>
        /^\/v1\/machines\/[^/]+\/data-key-envelopes$/.test(new URL(url).pathname),
      ).length;
      const batchReads = () => post.mock.calls.filter(([url]) => url.endsWith('/v1/machines/read-batch')).length;
      const snapshots = snapshotReads();
      const worklists = allWorklistReads();
      const initialBatchReads = batchReads();
      expect(initialBatchReads).toBe(1);
      expect(worklists).toBe(0);
      await policy.notifyChanged();
      const policyReads = () => post.mock.calls.filter(([url]) => url === policyPath).length;
      const initialPolicyReads = policyReads();
      expect(initialPolicyReads).toBeGreaterThan(0);
      await vi.advanceTimersByTimeAsync(600_000);
      expect(allWorklistReads()).toBe(0);
      expect(snapshotReads()).toBe(snapshots);
      expect(socket.emit.mock.calls.filter(([event]) => event === 'machine-alive')).toHaveLength(10);

      const recordId = buildProviderAccountUsageRecordId({ providerId: 'quota-provider', accountSubjectId: 'work',
        subjectKind: 'account', quotaScope: 'account' });
      publish('quota-refresh', 1, 2, [{ ...buildProviderAccountUsageRefreshChangeV1(recordId), cursor: 2, changedAt: 2 }]);
      await refreshCommitted.promise;
      expect(refreshedRecords).toEqual([recordId]);
      publish('quota-observation', 2, 4, buildProviderAccountUsageMaterialChangesV1(recordId)
        .map((change, index) => ({ ...change, cursor: 3 + index, changedAt: 3 + index })));
      await observationCommitted.promise;
      expect(snapshotReads()).toBe(snapshots);
      expect(allWorklistReads()).toBe(worklists);
      expect(policyReads()).toBe(initialPolicyReads);
      expect(batchReads()).toBe(initialBatchReads);

      teamJoined = true;
      publish('team-member-joined', 4, 8, [
        ...quietMachineIds.map((entityId, index): ChangeEntry => ({ cursor: 5 + index, kind: 'machine', entityId, changedAt: 5 + index })),
        { cursor: 8, kind: changeKind, entityId: 'shared-machine', changedAt: 8 },
      ]);
      await joinCommitted.promise;
      expect(delivered).toEqual(key);
      expect({
        snapshots: snapshotReads() - snapshots,
        batches: batchReads() - initialBatchReads,
        worklists: allWorklistReads() - worklists,
        sharedWorklists: worklistReads(),
        policies: policyReads() - initialPolicyReads,
        patches: vi.mocked(axios.patch).mock.calls.length,
      }).toEqual({ snapshots: 0, batches: 1, worklists: 2, sharedWorklists: 2, policies: 0, patches: 1 });
    } finally {
      await policy.stop();
      await client.shutdown();
      vi.useRealTimers();
    }
  });

  it('retries a failed Account feed for 600 seconds without rereading the Machine until a change arrives', async () => {
    const persistence = await import('@/persistence');
    const { runWithServerHttpBaseUrl } = await import('./client/serverHttpBaseUrl');
    const { ApiClient } = await import('./api');
    const token = 'legacy-token';
    const id = 'idle-executor';
    const key = new Uint8Array(32).fill(41);
    vi.stubEnv('HAPPY_ENABLE_V2_CHANGES', '1');
    vi.spyOn(persistence, 'readAccountChangesCursor').mockResolvedValue(0);
    vi.stubGlobal('fetch', vi.fn<typeof fetch>(async () => Response.json({
      features: {}, capabilities: { serverIdentity: { serverIdentityId: 'fixture-home' } },
    })));
    let markFeedConsumed!: () => void;
    const feedConsumed = new Promise<void>(resolve => { markFeedConsumed = resolve; });
    vi.spyOn(persistence, 'writeAccountChangesCursor').mockImplementation(async (_, cursor) => {
      if (cursor === 1) markFeedConsumed();
    });
    let feedAvailable = false;
    let feedReads = 0;
    let machineReads = 0;
    vi.spyOn(axios, 'get').mockImplementation(async (url: string) => {
      const { pathname } = new URL(url);
      if (pathname === '/v1/account/profile') return { status: 200, data: { id: 'legacy-holder' } };
      if (pathname === '/v1/account/encryption') return { status: 200, data: { mode: 'e2ee', updatedAt: 1 } };
      if (pathname === '/v2/changes') {
        feedReads++;
        return feedAvailable
          ? { status: 200, data: { changes: [{ cursor: 1, kind: 'machine', entityId: id, changedAt: 1 }], nextCursor: 1 } }
          : { status: 503, data: { error: 'busy' } };
      }
      if (pathname === `/v1/machines/${id}`) {
        machineReads++;
        return { status: 200, data: { machine: { id, metadata: null, metadataVersion: 0, daemonState: null, daemonStateVersion: 0 } } };
      }
      return { status: 404, data: { error: 'not_found' } };
    });
    const baseUrl = 'https://idle-home.test';
    const client = await runWithServerHttpBaseUrl(baseUrl, async () => {
      const api = await ApiClient.create({ token, encryption: { type: 'legacy', secret: key } });
      return api.machineSyncClient({ id, encryptionMode: 'e2ee', encryptionKey: key, encryptionVariant: 'legacy',
        metadata: null, metadataVersion: 0, daemonState: null, daemonStateVersion: 0 });
    });
    client.onConnectedServicesProjection(async () => {});
    await seedActiveAccountSnapshot(token);
    vi.useFakeTimers();
    try {
      runWithServerHttpBaseUrl(baseUrl, () => (client as unknown as {
        startChangesSyncWithRetry(input: { reason: 'live' }): void;
      }).startChangesSyncWithRetry({ reason: 'live' }));
      await vi.waitFor(() => expect(feedReads).toBe(1));
      await vi.advanceTimersByTimeAsync(600_000);
      expect(feedReads).toBeGreaterThan(1);
      expect(machineReads).toBe(0);

      feedAvailable = true;
      await vi.advanceTimersByTimeAsync(30_000);
      await feedConsumed;
      expect(machineReads).toBe(1);
    } finally {
      await client.shutdown();
      vi.useRealTimers();
    }
  });

  it('skips the recipient worklist when the daemon holds no encryption material', async () => {
    const persistence = await import('@/persistence');
    const { runWithServerHttpBaseUrl } = await import('./client/serverHttpBaseUrl');
    const { ApiMachineClient } = await import('./apiMachine');
    const token = `header.${Buffer.from(JSON.stringify({ sub: 'plain-holder' })).toString('base64url')}.signature`;
    vi.spyOn(persistence, 'readStoredCredentialsForServerId').mockResolvedValue({ token, encryption: null });
    const keyReads: string[] = [];
    vi.spyOn(axios, 'get').mockImplementation(async (url: string) => {
      const { pathname } = new URL(url);
      if (!pathname.endsWith('/data-key-envelopes')) return { status: 404, data: { error: 'not_found' } };
      keyReads.push(pathname);
      return { status: 200, data: {
        machineId: pathname.split('/')[3], custodianAccountId: 'plain-holder', encryptionMode: 'plain',
        machineOwnerEnvelopeFingerprint: null, callerDataEncryptionKey: null, nextCursor: null, recipients: [],
        content: { metadata: '{}', metadataVersion: 1, daemonState: null, daemonStateVersion: 0 },
      } };
    });
    const client = runWithServerHttpBaseUrl('https://plain-home.test', () => new ApiMachineClient(token, {
      id: 'plain-executor', encryptionMode: 'plain', metadata: null, metadataVersion: 0, daemonState: null, daemonStateVersion: 0,
    }));
    try {
      await (client as unknown as {
        prepareMachineRecipientEnvelopes(machineIds: readonly string[], signal: AbortSignal): Promise<void>;
      }).prepareMachineRecipientEnvelopes(['plain-executor', 'shared-machine'], new AbortController().signal);
      expect(keyReads).toEqual([]);
    } finally {
      await client.shutdown();
    }
  });

  it('prepares no recipient envelopes for its own Machine row when that row is its own held content write', async () => {
    const persistence = await import('@/persistence');
    const { runWithServerHttpBaseUrl } = await import('./client/serverHttpBaseUrl');
    await Promise.all([
      import('./machineAccessGrantEnvelopeHost'),
      import('@happier-dev/protocol/sessions/encryption/sessionDataKeyPreparationPass'),
    ]);
    const holder = tweetnacl.box.keyPair();
    const key = new Uint8Array(32).fill(43);
    const token = `header.${Buffer.from(JSON.stringify({ sub: 'bob' })).toString('base64url')}.signature`;
    const credential = { token, encryption: { type: 'dataKey' as const, publicKey: holder.publicKey, machineKey: holder.secretKey } };
    const caller = encodeBase64(sealEncryptedDataKeyEnvelopeV1({ purpose: 'machine', suite: 'legacy', dataKey: key, recipientPublicKey: holder.publicKey, randomBytes: getRandomBytes }));
    const metadata = encodeBase64(encrypt(key, 'dataKey', { host: 'bob', platform: 'linux', happyCliVersion: '0.3', homeDir: '/home/bob', happyHomeDir: '/home/bob/.happier' }));
    let ownWriteCommitted = false;
    const ownEnvelopeReads: string[] = [];
    vi.stubGlobal('fetch', vi.fn<typeof fetch>(async () => Response.json({
      features: {}, capabilities: { serverIdentity: { serverIdentityId: 'fixture-home' } },
    })));
    vi.spyOn(persistence, 'readStoredCredentialsForServerId').mockResolvedValue(credential);
    let cursor = 0;
    vi.spyOn(persistence, 'readAccountChangesCursor').mockImplementation(async () => cursor);
    let acknowledgeFeed!: () => void;
    const feedCommitted = new Promise<void>(resolve => { acknowledgeFeed = resolve; });
    vi.spyOn(persistence, 'writeAccountChangesCursor').mockImplementation(async (accountId, next) => {
      cursor = next;
      if (accountId === 'bob' && next === 1) acknowledgeFeed();
    });
    vi.spyOn(axios, 'get').mockImplementation(async (url: string) => {
      const { pathname } = new URL(url);
      if (pathname === '/v1/account/profile') return { status: 200, data: { id: 'bob' } };
      if (pathname === '/v1/account/encryption/currentness') return { status: 200, data: {
        mode: 'e2ee', version: 1, settingsVersion: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 } };
      if (pathname === '/v2/changes') return { status: 200, data: { changes: ownWriteCommitted
        ? [{ cursor: 1, kind: 'machine', entityId: 'bob-executor', changedAt: 1 }] : [], nextCursor: ownWriteCommitted ? 1 : 0 } };
      if (pathname.startsWith('/v1/machines/bob-executor')) {
        ownEnvelopeReads.push(pathname);
        if (pathname === '/v1/machines/bob-executor/data-key-envelopes') return { status: 200, data: {
          machineId: 'bob-executor', custodianAccountId: 'bob', encryptionMode: 'e2ee',
          machineOwnerEnvelopeFingerprint: computeMachineOwnerEnvelopeFingerprintV1(decodeBase64(caller)), callerDataEncryptionKey: caller,
          nextCursor: null, content: { metadata, metadataVersion: 1, daemonState: null, daemonStateVersion: 0 }, recipients: [] } };
      }
      return { status: 404, data: { error: 'not_found' } };
    });
    const socket = createApiSessionSocketStub();
    bindApiSessionSocketSequenceMock(ioMock, [socket, createApiSessionSocketStub()]);
    const { ApiMachineClient } = await import('./apiMachine');
    const client = runWithServerHttpBaseUrl('https://holder-home.test', () => new ApiMachineClient(token, {
      id: 'bob-executor', encryptionMode: 'e2ee', encryptionKey: key, encryptionVariant: 'dataKey', dataEncryptionKey: caller,
      metadata: null, metadataVersion: 0, daemonState: null, daemonStateVersion: 0,
    }));
    client.onConnectedServicesProjection(async () => {});
    await seedActiveAccountSnapshot(token);
    try {
      runWithServerHttpBaseUrl('https://holder-home.test', () => client.connect());
      const batchReads = () => vi.mocked(axios.post).mock.calls.filter(([url]) => url.endsWith('/v1/machines/read-batch'));
      await vi.waitFor(() => expect(batchReads()).toHaveLength(1));
      expect(batchReads()[0]?.[1]).toEqual({ machineIds: ['bob-executor'] });
      await vi.waitFor(() => expect(Reflect.get(client, 'pendingChangesSyncDemand')).toBeNull());
      const connectReads = ownEnvelopeReads.length;
      // The daemon's own content write: its echo carries only fields applied live, then a later
      // wake reads a page whose own Machine row is that held write.
      ownWriteCommitted = true;
      socket.trigger('update', { id: 'own-write', seq: 1, createdAt: 1, body: {
        t: 'update-machine', machineId: 'bob-executor', metadata: { value: metadata, version: 1 } } });
      socket.trigger('update', { id: 'session-wake', seq: 1, createdAt: 1, body: { t: 'account-change' } });
      await feedCommitted;
      expect(ownEnvelopeReads.length - connectReads).toBe(0);
      expect(batchReads()).toHaveLength(1);
    } finally { await client.shutdown(); }
  });

  it("applies a manager's share and recognizes a later Use to Manage approval before its push arrives", async () => {
    const persistence = await import('@/persistence');
    const { runWithServerHttpBaseUrl } = await import('./client/serverHttpBaseUrl');
    const installationStore = await import('@/daemon/identity/store');
    const { openMachineOwnerShareStatementV1, updateMachineOwnerShareStatementV1 } = await import('@happier-dev/protocol/machines/machineOwnerShareStatementV1');
    const identity = { homeId: 'fixture-home', accountId: 'olga', machineId: 'olga-computer', installationId: 'olga-installation' };
    const holder = tweetnacl.box.keyPair();
    const key = new Uint8Array(32).fill(53);
    const contentRoot = new Uint8Array(32).fill(59);
    const installationKey = installationKeyPairFixture();
    const token = `header.${Buffer.from(JSON.stringify({ sub: identity.accountId })).toString('base64url')}.signature`;
    const credential = { token, encryption: { type: 'dataKey' as const, publicKey: holder.publicKey, machineKey: holder.secretKey, contentRoot } };
    const caller = encodeBase64(sealEncryptedDataKeyEnvelopeV1({ purpose: 'machine', suite: 'legacy', dataKey: key, recipientPublicKey: holder.publicKey, randomBytes: getRandomBytes }));
    const base = { host: 'olga', platform: 'linux', happyCliVersion: '0.3', homeDir: '/home/olga', happyHomeDir: '/home/olga/.happier' };
    let metadata: Record<string, unknown> = base;
    let metadataVersion = 1;
    await updateMachineOwnerShareStatementV1({ identity, contentRoot, randomBytes: getRandomBytes, change: { principal: { kind: 'account', accountId: 'mona' }, role: 'manage' },
      port: { read: async () => ({ status: 'ready', metadata, metadataVersion }),
        compareAndSwap: async input => { metadata = input.metadata; return { status: 'applied', metadata, metadataVersion }; } } });
    vi.stubGlobal('fetch', vi.fn<typeof fetch>(async () => Response.json({
      features: {}, capabilities: { serverIdentity: { serverIdentityId: identity.homeId } } })));
    vi.spyOn(installationStore, 'readInstallationIdentityIfExistsSync').mockReturnValue({ version: 1, installationId: identity.installationId,
      publicKey: Buffer.from(installationKey.ed25519PublicKey).toString('base64url'),
      privateKey: Buffer.from(installationKey.secretKey).toString('base64url'), createdAt: 1 });
    vi.spyOn(persistence, 'readStoredCredentialsForServerId').mockResolvedValue(credential);
    let cursor = 0;
    vi.spyOn(persistence, 'readAccountChangesCursor').mockImplementation(async () => cursor);
    vi.spyOn(persistence, 'writeAccountChangesCursor').mockImplementation(async (_accountId, next) => { cursor = next; });
    const custodian = { accountId: identity.accountId, displayName: 'Olga' };
    const access = { custodian, role: 'manage' as const, resourceMode: 'e2ee' as const, accessState: 'ready' as const };
    const bob = { kind: 'account', accountId: 'bob' } as const;
    const encoded = encodeBase64(encrypt(key, 'dataKey', metadata));
    const row = { id: identity.machineId, storageMode: 'e2ee' as const, installationId: identity.installationId, metadata: encoded, metadataVersion: 1,
      daemonState: null, daemonStateVersion: 0, dataEncryptionKey: caller, keyBasis: { dataEncryptionKey: caller, metadataVersion: 1, daemonStateVersion: 0 }, managedMachineRef: null, active: true, activeAt: 1, revokedAt: null,
      replacedByMachineId: null, recipientWorkPending: true, access };
    vi.mocked(axios.post).mockImplementation(async (url: string) => url.endsWith('/v1/machines/read-batch')
      ? { status: 200, data: { results: [{ machineId: identity.machineId, status: 'found', machine: row }] } } : { status: 404, data: { error: 'not_found' } });
    const recordedAtWorklist: boolean[] = [];
    let granted = false;
    let bobLevel = 'view';
    let releaseEarlyPass: (() => void) | undefined;
    vi.spyOn(axios, 'get').mockImplementation(async (url: string) => {
      const { pathname } = new URL(url);
      if (pathname === '/v1/account/profile') return { status: 200, data: { id: identity.accountId } };
      if (pathname === '/v1/account/encryption') return { status: 200, data: { mode: 'e2ee', updatedAt: 1 } };
      if (pathname === '/v1/account/encryption/currentness') return { status: 200, data: {
        mode: 'e2ee', version: 1, settingsVersion: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 } };
      if (pathname === '/v2/changes') return { status: 200, data: { changes: granted && cursor === 0
        ? [{ cursor: 1, kind: 'machineRecipientAccess', entityId: identity.machineId, changedAt: 1 }] : [], nextCursor: granted ? 1 : 0 } };
      if (pathname === `/v1/machines/${identity.machineId}`) return { status: 200, data: { machine: row } };
      if (pathname === `/v1/machines/${identity.machineId}/access`) return { status: 200, data: { machineId: identity.machineId, custodian, access,
        canManage: true, ownDirectGrant: false, ownAccessSources: [], grants: [{ principal: bob, level: bobLevel }, { principal: { kind: 'account', accountId: 'mona' }, level: 'admin' }]
          .map(grant => ({ machineId: identity.machineId, ...grant, display: { name: 'Somebody' }, readiness: 'key_pending', audience: [], removal: { losesAccessAccountIds: [] } })) } };
      if (pathname === `/v1/machines/${identity.machineId}/data-key-envelopes`) {
        recordedAtWorklist.push(metadataVersion > 1);
        // The grant's own event is already reading its worklist when the manager's request arrives.
        if (granted && !releaseEarlyPass) await new Promise<void>(resolve => { releaseEarlyPass = resolve; });
        return { status: 200, data: { machineId: identity.machineId, custodianAccountId: identity.accountId, encryptionMode: 'e2ee',
          machineOwnerEnvelopeFingerprint: computeMachineOwnerEnvelopeFingerprintV1(decodeBase64(caller)), callerDataEncryptionKey: caller,
          nextCursor: null, content: { metadata: encoded, metadataVersion: 1, daemonState: null, daemonStateVersion: 0 }, recipients: [] } };
      }
      return { status: 404, data: { error: 'not_found' } };
    });
    const socket = createApiSessionSocketStub();
    socket.emitWithAck.mockImplementation(async (event: string, payload: unknown) => {
      if (event !== 'machine-update-metadata') return { result: 'success', version: 1 };
      const write = payload as { metadata: string };
      metadata = decrypt(key, 'dataKey', decodeBase64(write.metadata));
      return { result: 'success', version: ++metadataVersion, metadata: write.metadata };
    });
    bindApiSessionSocketSequenceMock(ioMock, [socket, createApiSessionSocketStub()]);
    const { ApiMachineClient } = await import('./apiMachine');
    const { RpcHandlerManager } = await import('./rpc/RpcHandlerManager');
    const loadMachine = vi.fn(async () => ({
      id: identity.machineId, encryptionMode: 'e2ee' as const, encryptionKey: key, encryptionVariant: 'dataKey' as const,
      dataEncryptionKey: caller, metadata: metadata as typeof base, metadataVersion, daemonState: null, daemonStateVersion: 0,
    }));
    const client = runWithServerHttpBaseUrl('https://owner-home.test', () => new ApiMachineClient(token, {
      id: identity.machineId, encryptionMode: 'e2ee', encryptionKey: key, encryptionVariant: 'dataKey', dataEncryptionKey: caller,
      metadata: metadata as typeof base, metadataVersion: 1, daemonState: null, daemonStateVersion: 0,
    }, undefined, { resolveCurrentServerIdentityId: () => identity.homeId, loadMachine }));
    client.onConnectedServicesProjection(async () => {});
    await seedActiveAccountSnapshot(token);
    try {
      runWithServerHttpBaseUrl('https://owner-home.test', () => client.connect());
      await vi.waitFor(() => expect(recordedAtWorklist.length).toBeGreaterThan(0));
      await vi.waitFor(() => expect(Reflect.get(client, 'pendingChangesSyncDemand')).toBeNull());
      granted = true;
      socket.trigger('update', { id: 'grant', seq: 1, createdAt: 1, body: { t: 'account-change' } });
      await vi.waitFor(() => expect(releaseEarlyPass).toBeDefined());
      const manager: unknown = Reflect.get(client, 'rpcHandlerManager');
      if (!(manager instanceof RpcHandlerManager)) throw new Error('Missing Machine RPC owner');
      const method = `${identity.machineId}:machines.ownerShare.change`;
      const content: SocketRpcContent = { mode: 'e2ee', cipher: {
        encryptRaw: async value => encodeBase64(encrypt(key, 'dataKey', value)),
        decryptRaw: async value => decrypt(key, 'dataKey', decodeBase64(value)),
      } };
      const callId = '0123456789abcdef0123456789abcdef';
      const answer = manager.handleRequest({ method, params: await socketRpcCodec.encodeParams(content,
        { machineId: identity.machineId, principal: bob, role: 'use' }, { method, callId }),
        machineAdmission: { machineId: identity.machineId, installationId: identity.installationId, custodianAccountId: identity.accountId,
          actorAccountId: 'mona', role: 'manage', encryptionMode: 'e2ee', metadataVersion: 1 } }, undefined, 'authenticated_home_socket');
      await vi.waitFor(() => expect(metadataVersion).toBe(2));
      releaseEarlyPass?.();
      expect(await socketRpcCodec.decodeResult(content, { ok: true, result: await answer }, callId)).toEqual({ status: 'applied' });
      expect((await openMachineOwnerShareStatementV1(metadata.ownerShareStatement, identity, contentRoot))?.use?.accountIds).toEqual(['bob']);
      expect(recordedAtWorklist.at(-1)).toBe(true);

      const mona = { kind: 'account', accountId: 'mona' } as const;
      const manageAsBob = async (role: 'use' | 'manage', version: number) => {
        const response = await manager.handleRequest({
          method, params: await socketRpcCodec.encodeParams(content,
            { machineId: identity.machineId, principal: mona, role: 'manage' }, { method, callId }),
          machineAdmission: { machineId: identity.machineId, installationId: identity.installationId,
            custodianAccountId: identity.accountId, actorAccountId: bob.accountId,
            role, encryptionMode: 'e2ee', metadataVersion: version },
        }, undefined, 'authenticated_home_socket');
        return typeof response === 'string'
          ? await socketRpcCodec.decodeResult(content, { ok: true, result: response }, callId)
          : response;
      };
      expect(await manageAsBob('use', metadataVersion)).toMatchObject({ errorCode: 'RPC_FORBIDDEN' });
      const readsBeforeApproval = loadMachine.mock.calls.length;
      bobLevel = 'admin';
      // The Home saves Manage before the owner's App publishes the signed statement.
      expect(await manageAsBob('manage', metadataVersion)).toMatchObject({ errorCode: 'machine_manage_required' });
      expect(loadMachine.mock.calls).toHaveLength(readsBeforeApproval);
      expect(await updateMachineOwnerShareStatementV1({
        identity, contentRoot, randomBytes: getRandomBytes, change: { principal: bob, role: 'manage' },
        port: {
          read: async () => ({ status: 'ready', metadata, metadataVersion }),
          compareAndSwap: async input => {
            metadata = input.metadata;
            return { status: 'applied', metadata, metadataVersion: ++metadataVersion };
          },
        },
      })).toBe('applied');
      // Keep this receiver connected but withhold the metadata push. The next admitted request
      // already carries the Home's version of the newly published statement.
      expect(await manageAsBob('manage', metadataVersion)).toMatchObject({ status: 'applied' });
      expect(loadMachine.mock.calls).toHaveLength(readsBeforeApproval + 1);
      expect(await manageAsBob('manage', metadataVersion)).toMatchObject({ status: 'applied' });
      expect(loadMachine.mock.calls).toHaveLength(readsBeforeApproval + 1);
    } finally { releaseEarlyPass?.(); await client.shutdown(); }
  });

  /**
   * The daemon on one Home: connect catch-up reads the feed once, then Account wakes carry the
   * page the server read for this socket. The HTTP feed is the boundary; the consumer stays real.
   */
  const startPushedChangesDaemon = async (
    servePage: (after: number) => Readonly<{ changes: unknown[]; nextCursor: number; full?: boolean; sessionAccessWitness?: unknown }>,
    reconcile: (notification: ConnectedServicesProjectionNotification) => Promise<void> = async () => {},
  ) => {
    const persistence = await import('@/persistence');
    const { runWithServerHttpBaseUrl } = await import('./client/serverHttpBaseUrl');
    await Promise.all([
      import('./machineAccessGrantEnvelopeHost'),
      import('@happier-dev/protocol/sessions/encryption/sessionDataKeyPreparationPass'),
    ]);
    const holder = tweetnacl.box.keyPair();
    const key = new Uint8Array(32).fill(47);
    const token = `header.${Buffer.from(JSON.stringify({ sub: 'carol' })).toString('base64url')}.signature`;
    const credential = { token, encryption: { type: 'dataKey' as const, publicKey: holder.publicKey, machineKey: holder.secretKey } };
    const caller = encodeBase64(sealEncryptedDataKeyEnvelopeV1({ purpose: 'machine', suite: 'legacy', dataKey: key, recipientPublicKey: holder.publicKey, randomBytes: getRandomBytes }));
    const metadata = encodeBase64(encrypt(key, 'dataKey', { host: 'carol', platform: 'linux', happyCliVersion: '0.3', homeDir: '/home/carol', happyHomeDir: '/home/carol/.happier' }));
    vi.stubGlobal('fetch', vi.fn<typeof fetch>(async () => Response.json({
      features: {}, capabilities: { serverIdentity: { serverIdentityId: 'fixture-home' } },
    })));
    vi.spyOn(persistence, 'readStoredCredentialsForServerId').mockResolvedValue(credential);
    const state = { cursor: 0, feedReads: [] as number[] };
    vi.spyOn(persistence, 'readAccountChangesCursor').mockImplementation(async () => state.cursor);
    vi.spyOn(persistence, 'writeAccountChangesCursor').mockImplementation(async (_accountId, next) => { state.cursor = next; });
    vi.spyOn(axios, 'get').mockImplementation(async (url: string) => {
      const { pathname, searchParams } = new URL(url);
      if (pathname === '/v1/account/profile') return { status: 200, data: { id: 'carol' } };
      if (pathname === '/v1/account/encryption/currentness') return { status: 200, data: {
        mode: 'e2ee', version: 1, settingsVersion: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 } };
      if (pathname === '/v2/changes') {
        const after = Number(searchParams.get('after') ?? 0);
        state.feedReads.push(after);
        return { status: 200, data: servePage(after) };
      }
      if (pathname === '/v1/machines/carol-executor/data-key-envelopes') return { status: 200, data: {
        machineId: 'carol-executor', custodianAccountId: 'carol', encryptionMode: 'e2ee',
        machineOwnerEnvelopeFingerprint: computeMachineOwnerEnvelopeFingerprintV1(decodeBase64(caller)), callerDataEncryptionKey: caller,
        nextCursor: null, content: { metadata, metadataVersion: 1, daemonState: null, daemonStateVersion: 0 }, recipients: [] } };
      return { status: 404, data: { error: 'not_found' } };
    });
    const socket = createApiSessionSocketStub();
    bindApiSessionSocketSequenceMock(ioMock, [socket, createApiSessionSocketStub()]);
    const { ApiMachineClient } = await import('./apiMachine');
    const client = runWithServerHttpBaseUrl('https://pushed-home.test', () => new ApiMachineClient(token, {
      id: 'carol-executor', encryptionMode: 'e2ee', encryptionKey: key, encryptionVariant: 'dataKey', dataEncryptionKey: caller,
      metadata: null, metadataVersion: 0, daemonState: null, daemonStateVersion: 0,
    }));
    client.onConnectedServicesProjection(reconcile);
    await seedActiveAccountSnapshot(token);
    const sessionChanges: Array<Readonly<{ sessionId: string; cursor: number; removed?: true }>> = [];
    client.onSessionChanged(change => { sessionChanges.push({ sessionId: change.sessionId, cursor: change.cursor,
      ...(change.removed ? { removed: true as const } : {}) }); });
    const revoked: string[] = [];
    client.onSessionAccessRevoked(change => { revoked.push(change.sessionId); });
    runWithServerHttpBaseUrl('https://pushed-home.test', () => client.connect());
    // Connect catch-up is the one read the daemon owes.
    await vi.waitFor(() => expect(state.feedReads).toEqual([0]));
    await vi.waitFor(() => expect(Reflect.get(client, 'pendingChangesSyncDemand')).toBeNull());
    const sessionRow = (cursor: number, sessionId = 'session-1') => ({ cursor, kind: 'session', entityId: sessionId, changedAt: cursor,
      hint: { lastMessageSeq: cursor, pendingExecutionRunIds: [] } });
    const wake = (seq: number, rows?: unknown, connectedAccountSignIns?: NonNullable<ConnectedServicesProjectionNotification['liveSignIn']>['accounts']) =>
      socket.trigger('update', { id: `wake-${seq}`, seq, createdAt: seq, connectedAccountSignIns,
      body: { t: 'account-change', changeKinds: ['session'], entityIds: ['session-1'], ...(rows ? { rows } : {}) } });
    return { client, state, sessionChanges, revoked, sessionRow, wake };
  };

  it('applies the pushed page of every turn after its catch-up without reading the changes feed again', async () => {
    const daemon = await startPushedChangesDaemon(() => ({ changes: [], nextCursor: 0 }));
    try {
      for (let turn = 1; turn <= 5; turn += 1) {
        daemon.wake(turn, { v: 1, after: turn - 1, page: { changes: [daemon.sessionRow(turn)], nextCursor: turn,
          sessionAccessWitness: { v: 1, throughCursor: turn, entries: [{ sessionId: 'session-1', cursor: turn, status: 'available' }] } } });
      }
      await vi.waitFor(() => expect(daemon.state.cursor).toBe(5));
      expect(daemon.state.feedReads).toEqual([0]);
      expect(daemon.sessionChanges.map(change => change.cursor)).toEqual([1, 2, 3, 4, 5]);
    } finally { await daemon.client.shutdown(); }
  });

  it('applies pushed Account changes and starts another sign-in repair while the first is waiting', async () => {
    const repairs: string[] = [];
    const firstRepair = createDeferred();
    let firstRepairAborted = false;
    const daemon = await startPushedChangesDaemon(() => ({ changes: [], nextCursor: 0 }), async ({ liveSignIn, signal }) => {
      if (!liveSignIn) return;
      const accountId = liveSignIn.accounts[0].accountId;
      repairs.push(accountId);
      if (accountId === 'b') throw new Error('Second Session read failed');
      signal.addEventListener('abort', () => {
        firstRepairAborted = true;
        firstRepair.resolve();
      }, { once: true });
      await firstRepair.promise;
    });
    const service = { pluginId: 'example.connected-accounts', localId: 'fixture' };
    const push = (cursor: number, accountId: string) => {
      const sessionId = `session-${accountId}`;
      daemon.wake(cursor, { v: 1, after: cursor - 1, page: { changes: [daemon.sessionRow(cursor, sessionId)], nextCursor: cursor,
        sessionAccessWitness: { v: 1, throughCursor: cursor, entries: [{ sessionId, cursor, status: 'available' }] } } },
      [{ service, accountId }]);
    };
    try {
      push(1, 'a');
      await vi.waitFor(() => expect(repairs).toEqual(['a']));
      push(2, 'b');
      await vi.waitFor(() => expect({ cursor: daemon.state.cursor, repairs }).toEqual({ cursor: 2, repairs: ['a', 'b'] }));
      expect(daemon.sessionChanges.map(change => change.sessionId)).toEqual(['session-a', 'session-b']);
      expect(daemon.state.feedReads).toEqual([0]);
      expect(firstRepairAborted).toBe(false);
      await daemon.client.shutdown();
      expect(firstRepairAborted).toBe(true);
    } finally {
      firstRepair.resolve();
      if (!firstRepairAborted) await daemon.client.shutdown();
    }
  });

  it('reads the changes feed exactly once to cover a gap, then applies pushed pages again', async () => {
    let reads = 0;
    const row = (cursor: number, sessionId: string) => ({ cursor, kind: 'session', entityId: sessionId, changedAt: cursor,
      hint: { lastMessageSeq: cursor, pendingExecutionRunIds: [] } });
    // The catch-up page is empty; the Home then commits cursors 1..3.
    const daemon = await startPushedChangesDaemon(after => (reads += 1) === 1 ? { changes: [], nextCursor: after }
      : { changes: [row(1, 'session-1'), row(3, 'session-2')], nextCursor: 3 });
    try {
      // Cursor 1 reached this socket in no pushed page (another wake it was excluded from).
      daemon.wake(3, { v: 1, after: 2, page: { changes: [daemon.sessionRow(3, 'session-2')], nextCursor: 3 } });
      await vi.waitFor(() => expect(daemon.state.cursor).toBe(3));
      daemon.wake(4, { v: 1, after: 3, page: { changes: [daemon.sessionRow(4)], nextCursor: 4 } });
      await vi.waitFor(() => expect(daemon.state.cursor).toBe(4));
      expect(daemon.state.feedReads).toEqual([0, 0]);
      expect(daemon.sessionChanges.map(change => [change.sessionId, change.cursor])).toEqual([
        ['session-1', 1], ['session-2', 3], ['session-1', 4]]);
    } finally { await daemon.client.shutdown(); }
  });

  it('reads on after a page the server marks full, even when its filtered rows are fewer than the limit', async () => {
    const row = (cursor: number) => ({ cursor, kind: 'session', entityId: 'session-1', changedAt: cursor,
      hint: { lastMessageSeq: cursor, pendingExecutionRunIds: [] } });
    // After the pushed page, the feed serves a filtered page (stored rows hidden from this peer) with more after it.
    const daemon = await startPushedChangesDaemon(after => after === 2 ? { changes: [row(3)], nextCursor: 4, full: true }
      : { changes: [], nextCursor: after, full: false });
    try {
      // A pushed page cut at the page bound is full: the daemon reads on from its end, and on again.
      daemon.wake(5, { v: 1, after: 0, page: { changes: [row(1)], nextCursor: 2, full: true } });
      await vi.waitFor(() => expect(daemon.state.cursor).toBe(4));
      expect(daemon.state.feedReads).toEqual([0, 2, 4]);
    } finally { await daemon.client.shutdown(); }
  });

  it('drops a Session whose access a pushed page revokes, without reading the changes feed', async () => {
    const daemon = await startPushedChangesDaemon(() => ({ changes: [], nextCursor: 0 }));
    try {
      daemon.wake(1, { v: 1, after: 0, page: { changes: [daemon.sessionRow(1)], nextCursor: 1,
        sessionAccessWitness: { v: 1, throughCursor: 1, entries: [{ sessionId: 'session-1', cursor: 1, status: 'available' }] } } });
      await vi.waitFor(() => expect(daemon.state.cursor).toBe(1));
      // The share/Team change that removed this credential's access: the row carries no Session facts.
      daemon.wake(2, { v: 1, after: 1, page: { changes: [{ cursor: 2, kind: 'session', entityId: 'session-1', changedAt: 2, hint: null }],
        nextCursor: 2, sessionAccessWitness: { v: 1, throughCursor: 2, entries: [{ sessionId: 'session-1', cursor: 2, status: 'unavailable' }] } } });
      await vi.waitFor(() => expect(daemon.state.cursor).toBe(2));
      expect(daemon.revoked).toEqual(['session-1']);
      expect(daemon.sessionChanges.at(-1)).toEqual({ sessionId: 'session-1', cursor: 2, removed: true });
      expect(daemon.state.feedReads).toEqual([0]);
    } finally { await daemon.client.shutdown(); }
  });

  it.each(['reconnect', 'cursor-gone'] as const)('advances settings and the cursor despite a refused own Machine probe with no row (%s)', async mode => {
    const persistence = await import('@/persistence');
    const { runWithServerHttpBaseUrl } = await import('./client/serverHttpBaseUrl');
    const holder = tweetnacl.box.keyPair();
    const token = `header.${Buffer.from(JSON.stringify({ sub: 'probe-owner' })).toString('base64url')}.signature`;
    const credentials = { token, encryption: { type: 'dataKey' as const, publicKey: holder.publicKey, machineKey: holder.secretKey } };
    vi.spyOn(persistence, 'readStoredCredentialsForServerId').mockResolvedValue(credentials);
    vi.spyOn(persistence, 'readAccountChangesCursor').mockResolvedValue(1);
    vi.stubGlobal('fetch', vi.fn<typeof fetch>(async () => Response.json({
      features: {}, capabilities: { serverIdentity: { serverIdentityId: UPDATES_HOME_ID } },
    })));
    const saveCursor = vi.spyOn(persistence, 'writeAccountChangesCursor').mockResolvedValue(undefined);
    vi.spyOn(axios, 'get').mockImplementation(async (url: string) => {
      const { pathname } = new URL(url);
      if (pathname === '/v1/account/profile') return { status: 200, data: { id: 'probe-owner' } };
      if (pathname === '/v1/account/saved-secrets/resources/materials') return { status: 200, data: { resources: [] } };
      if (pathname === '/v1/account/encryption/currentness') return { status: 200, data: {
        mode: 'e2ee', version: 1, settingsVersion: 9, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 } };
      if (pathname === '/v2/changes') return mode === 'cursor-gone'
        ? { status: 410, data: { error: 'cursor-gone', currentCursor: 9 } }
        : { status: 200, data: { changes: [{ cursor: 9, kind: 'account', entityId: 'self', changedAt: 1,
          hint: { settingsVersion: 9 } }], nextCursor: 9 } };
      if (pathname === '/v1/machines/probe-machine') return { status: 404, data: { error: 'not_found' } };
      throw new Error(`Unexpected HTTP route: ${pathname}`);
    });
    const readProbe = vi.spyOn(axios, 'post').mockImplementation(async (url: string, body: unknown) => {
      expect(new URL(url).pathname).toBe('/v1/machines/read-batch');
      expect(MachineReadBatchRequestV1Schema.parse(body).machineIds).toEqual(['probe-machine']);
      throw Object.assign(new Error('Home rate limit'), { response: { status: 429, headers: { 'retry-after': '30' } } });
    });
    const { ApiMachineClient } = await import('./apiMachine');
    const home = 'https://probe-home.test';
    const client = runWithServerHttpBaseUrl(home, () => new ApiMachineClient(token, {
      id: 'probe-machine', encryptionMode: 'e2ee', encryptionKey: holder.secretKey, encryptionVariant: 'dataKey',
      metadata: null, metadataVersion: 0, daemonState: null, daemonStateVersion: 0,
    }, undefined, { installedCredentials: credentials }));
    const settingsHint = vi.fn();
    client.onConnectedServicesProjection(async () => {});
    client.onAccountSettingsVersionHint(settingsHint);
    await seedActiveAccountSnapshot(token);
    try {
      const sync = (client as unknown as { syncChangesOnConnect(options: { reason: 'reconnect' }): Promise<void> });
      const attempt = await runWithServerHttpBaseUrl(home, () => sync.syncChangesOnConnect({ reason: 'reconnect' })).catch(error => error);
      expect(readProbe, String(attempt)).toHaveBeenCalledTimes(1);
      expect(saveCursor).toHaveBeenCalledWith('probe-owner', 9);
      expect(settingsHint).toHaveBeenCalled();
      expect(attempt).toBeUndefined();
    } finally { await client.shutdown(); }
  });

  /** One pushed `share` pass over real preparation modules; the Home serves the row the case names. */
  const runShareWakePass = async (serveSessionRow: (sessionKey: Uint8Array) => ServedSessionRow,
    options?: Readonly<{
      unreadyRecipient?: true;
      refusal?: 429 | 502 | 504;
      itemRefusal?: 'census' | 'key write' | 'Session detail';
    }>) => {
    const persistence = await import('@/persistence');
    const { runWithServerHttpBaseUrl } = await import('./client/serverHttpBaseUrl');
    await Promise.all([
      import('./sessionAccessGrantEnvelopeHost'),
      import('@happier-dev/protocol/sessions/encryption/sessionDataKeyPreparationPass'),
    ]);
    const owner = tweetnacl.box.keyPair();
    const recipient = tweetnacl.box.keyPair();
    const signing = tweetnacl.sign.keyPair();
    const key = new Uint8Array(32).fill(53);
    const token = `header.${Buffer.from(JSON.stringify({ sub: 'alice' })).toString('base64url')}.signature`;
    const credential = { token, encryption: { type: 'dataKey' as const, publicKey: owner.publicKey, machineKey: owner.secretKey } };
    const sealToOwner = (dataKey: Uint8Array) => encodeBase64(sealEncryptedDataKeyEnvelopeV1({ purpose: 'machine', suite: 'legacy', dataKey, recipientPublicKey: owner.publicKey, randomBytes: getRandomBytes }));
    const ownerEnvelope = sealToOwner(key);
    const servedRow = serveSessionRow(key);
    const openedOwnerMetadata = createSessionOwnerMetadataV1({ metadata: { path: '/work', host: 'alice' } });
    if (!openedOwnerMetadata.ok) throw new Error('Expected owner metadata fixture');
    const ownerMetadata = sealSessionOwnerMetadataEnvelopeV1({ writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), material: { type: 'dataKey', machineKey: owner.secretKey },
      ownerMetadata: openedOwnerMetadata.ownerMetadata, randomBytes: getRandomBytes });
    const classicalContentKey = { status: 'available',
      accountSigningPublicKey: Buffer.from(signing.publicKey).toString('hex'), contentPublicKey: encodeBase64(recipient.publicKey),
      contentPublicKeySignature: encodeBase64(signAccountContentKeyBindingV1({ accountSigningSecretKey: signing.secretKey, contentPublicKey: recipient.publicKey })) };
    const enrolled = await enrolledRecipient('later-team-member', 57);
    const owedItem = { recipientAccountId: 'later-team-member', envelopeState: 'missing', contentKey: classicalContentKey,
      currentRecipient: enrolled.signed };
    // A member whose Account has no signed current key yet stays owed; it must not hold the others.
    const unreadyItem = { recipientAccountId: 'unready-team-member', envelopeState: 'missing', contentKey: classicalContentKey };
    const summary = { prepared: 1, pending: 0, invalid: 0, recipientKeyUnavailable: 0 };
    let delivered: Uint8Array | null = null;
    let recipientEnvelope: string | null = null;
    const recipientToken = `header.${Buffer.from(JSON.stringify({ sub: 'later-team-member' })).toString('base64url')}.signature`;
    const feedReads: number[] = [];
    const commitTimes: number[] = [];
    const retryAfterMs = 30_000;
    let cursor = 0;
    let memberJoined = false;
    vi.stubGlobal('fetch', vi.fn<typeof fetch>(async () => Response.json({
      features: {}, capabilities: { serverIdentity: { serverIdentityId: UPDATES_HOME_ID } },
    })));
    vi.spyOn(persistence, 'readStoredCredentialsForServerId').mockResolvedValue(credential);
    vi.spyOn(persistence, 'readAccountChangesCursor').mockImplementation(async () => cursor);
    let acknowledgeFeed!: () => void;
    const feedCommitted = new Promise<void>(resolve => { acknowledgeFeed = resolve; });
    vi.spyOn(persistence, 'writeAccountChangesCursor').mockImplementation(async (accountId, nextCursor) => {
      if (accountId !== 'alice') return;
      if (nextCursor === 4) acknowledgeFeed();
      cursor = nextCursor;
    });
    const sessionIds = ['foreign-session', 'settled-session', 'plain-session', 'owed-session'];
    const envelopePage = (sessionId: string) => {
      if (sessionId === 'foreign-session') return { status: 403, data: { error: 'forbidden' } };
      if (sessionId === 'plain-session') return { status: 200, data: { status: 'not_required' } };
      if (sessionId === 'owed-session' && options?.itemRefusal === 'census') {
        return { status: 503, data: { error: 'session_access_authentication_unavailable' } };
      }
      const items = sessionId !== 'owed-session' ? [] : [
        ...(delivered ? [] : [owedItem]), ...(options?.unreadyRecipient ? [unreadyItem] : []),
      ];
      return { status: 200, data: { status: 'required', summary, items, nextCursor: null } };
    };
    vi.spyOn(axios, 'get').mockImplementation(async (url: string, config) => {
      const { pathname, searchParams } = new URL(url);
      if (pathname === '/v1/account/profile') return { status: 200, data: { id: 'alice' } };
      if (pathname === '/v1/account/encryption/currentness') return { status: 200, data: {
        mode: 'e2ee', version: 1, settingsVersion: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 } };
      if (pathname === '/v2/changes') {
        const subscribed = searchParams.get('kinds')?.split(',').includes('share');
        const after = Number(searchParams.get('after') ?? 0);
        feedReads.push(after);
        return { status: 200, data: { changes: memberJoined && subscribed
          ? sessionIds.map((entityId, index) => ({ cursor: index + 1, kind: 'share', entityId, changedAt: 1 }))
            .filter(row => row.cursor > after) : [], nextCursor: memberJoined ? 4 : 0 } };
      }
      const envelopes = pathname.match(/^\/v2\/sessions\/([^/]+)\/data-key\/envelopes$/);
      if (envelopes) return envelopePage(envelopes[1]!);
      if (pathname === '/v2/sessions/owed-session' && options?.itemRefusal === 'Session detail') {
        return { status: 503, data: { error: 'team_authentication_unavailable' } };
      }
      if (pathname === '/v2/sessions/owed-session') return { status: 200, data: { session: {
        id: 'owed-session', seq: 1, createdAt: 1, updatedAt: 1, active: true, activeAt: 1, encryptionMode: 'e2ee',
        metadata: servedRow.metadata, metadataLayoutVersion: servedRow.metadataLayoutVersion, metadataVersion: 1,
        ...(servedRow.metadataLayoutVersion === 1 ? { share: null, ownerMetadata } : {}),
        agentState: null, agentStateVersion: 0, dataEncryptionKey: config?.headers?.Authorization === `Bearer ${recipientToken}`
          ? recipientEnvelope : sealToOwner(servedRow.transferredKey) } } };
      return { status: 404, data: { error: 'not_found' } };
    });
    // The key holder's statement is the whole proof; the pass reads no Home audience.
    vi.spyOn(axios, 'post').mockImplementation(async (url: string, body: unknown) =>
      url.endsWith('/v1/machines/read-batch') ? noPublishedMachines(body) : { status: 500, data: {} });
    const patch = vi.spyOn(axios, 'patch').mockImplementation(async (url: string, body: unknown) => {
      expect(url).toBe('https://owner-home.test/v2/sessions/owed-session/data-key/envelopes');
      // The Home only ever sees sealed bytes for the census's own recipient.
      expect(JSON.stringify(body)).not.toContain(encodeBase64(key));
      const { entries } = body as { entries: Array<{ recipientAccountId: string; encryptedDataKey: string }> };
      expect(entries.map(entry => entry.recipientAccountId)).toEqual(['later-team-member']);
      if (options?.refusal) {
        commitTimes.push(Date.now());
        if (Date.now() - commitTimes[0]! < retryAfterMs) {
          return { status: options.refusal, headers: { 'retry-after': '30' },
            data: options.refusal === 429 ? { error: 'rate_limited' } : '<html>Gateway unavailable</html>' };
        }
      }
      if (options?.itemRefusal === 'key write') {
        return { status: 503, data: { error: 'session_access_authentication_unavailable' } };
      }
      recipientEnvelope = entries[0]!.encryptedDataKey;
      delivered = enrolled.open(recipientEnvelope, 'session');
      return { status: 200, data: { appliedCount: 1 } };
    });
    const { ApiMachineClient } = await import('./apiMachine');
    const { fetchSessionById } = await import('@/session/transport/http/sessionsHttp');
    const home = 'https://owner-home.test';
    const makeClient = () => {
      const socket = createApiSessionSocketStub({ disconnectReason: 'transport close' });
      bindApiSessionSocketSequenceMock(ioMock, [socket, createApiSessionSocketStub()]);
      const client = runWithServerHttpBaseUrl(home, () => new ApiMachineClient(token, {
        id: 'alice-executor', encryptionMode: 'e2ee', encryptionKey: key, encryptionVariant: 'dataKey', dataEncryptionKey: ownerEnvelope,
        metadata: null, metadataVersion: 0, daemonState: null, daemonStateVersion: 0,
      }));
      client.onConnectedServicesProjection(async () => {});
      return { client, socket };
    };
    const openAsRecipient = async () => {
      const row = await fetchSessionById({ reason: 'session-control', token: recipientToken, serverUrl: home, sessionId: 'owed-session' });
      return row?.dataEncryptionKey ? enrolled.open(row.dataEncryptionKey, 'session') : null;
    };
    let { client, socket } = makeClient();
    await seedActiveAccountSnapshot(token);
    if (options?.refusal) vi.useFakeTimers();
    try {
      runWithServerHttpBaseUrl(home, () => client.connect({ onConnect: () => {
        if (memberJoined) return;
        memberJoined = true;
        socket.trigger('update', { id: 'team-member-joined', seq: 4, createdAt: 1, body: { t: 'account-change' } });
      } }));
      if (!options?.refusal) {
        await feedCommitted;
        return { key, delivered, patch };
      }

      // Let the first pass acknowledge its prefix and inspect B's actual served row.
      await vi.waitFor(() => expect(cursor).toBeGreaterThan(0));
      const firstCursor = cursor;
      const beforeRetry = await openAsRecipient();
      await vi.advanceTimersByTimeAsync(retryAfterMs - (Date.now() - commitTimes[0]!) - 1);
      const commitsBeforeDeadline = commitTimes.length;
      await vi.advanceTimersByTimeAsync(1);
      await vi.waitFor(() => expect(cursor).toBe(4));

      const reconnectReads = feedReads.length;
      socket.disconnect();
      socket.connect();
      await vi.waitFor(() => expect(feedReads.length).toBeGreaterThan(reconnectReads));
      const afterReconnect = await openAsRecipient();

      await client.shutdown();
      ({ client, socket } = makeClient());
      const restartReads = feedReads.length;
      runWithServerHttpBaseUrl(home, () => client.connect());
      await vi.waitFor(() => expect(feedReads.length).toBeGreaterThan(restartReads));
      const afterRestart = await openAsRecipient();
      return { key, delivered, patch, firstCursor, beforeRetry, commitsBeforeDeadline, afterReconnect, afterRestart };
    } finally {
      await client.shutdown();
      if (options?.refusal) vi.useRealTimers();
    }
  };

  it('delivers Session keys from the owner daemon on the pushed share change, without a foreign or settled Session blocking it', async () => {
    const { key, delivered, patch } = await runShareWakePass(sessionKey => ({
      transferredKey: sessionKey, metadataLayoutVersion: 1,
      metadata: encodeBase64(encrypt(sessionKey, 'dataKey', projectSessionSharedMetadataV1({ metadata: {
        summary: { text: 'Shared work', updatedAt: 1 }, teamShareStatementV1: { v: 1, teamIds: ['session-team'] },
      } }))),
    }));
    expect(delivered).toEqual(key);
    expect(patch).toHaveBeenCalledTimes(1);
    const sessionPosts = vi.mocked(axios.post).mock.calls.filter(([url]) => !url.endsWith('/v1/machines/read-batch'));
    expect(sessionPosts).toEqual([]);
    // Nothing owed, nothing opened: the key is read only for real work.
    expect(axios.get).not.toHaveBeenCalledWith('https://owner-home.test/v2/sessions/settled-session', expect.anything());
  });

  it.each([429, 502, 504] as const)('replays a Team share after Home status %s so the member can open it after reconnect and restart', async refusal => {
    const outcome = await runShareWakePass(sessionKey => ({
      transferredKey: sessionKey, metadataLayoutVersion: 1,
      metadata: encodeBase64(encrypt(sessionKey, 'dataKey', projectSessionSharedMetadataV1({ metadata: {
        teamShareStatementV1: { v: 1, teamIds: ['session-team'] },
      } }))),
    }), { refusal });
    expect({
      cursorAfterRefusal: outcome.firstCursor,
      beforeRetry: outcome.beforeRetry,
      commitsBeforeDeadline: outcome.commitsBeforeDeadline,
      afterReconnect: outcome.afterReconnect,
      afterRestart: outcome.afterRestart,
    }).toEqual({
      cursorAfterRefusal: 3, beforeRetry: null, commitsBeforeDeadline: 1,
      afterReconnect: outcome.key, afterRestart: outcome.key,
    });
    expect(outcome.patch).toHaveBeenCalledTimes(2);
  });

  it.each(['census', 'key write', 'Session detail'] as const)('passes an item-specific 503 from the %s and leaves the key owed', async itemRefusal => {
    const { delivered, patch } = await runShareWakePass(sessionKey => ({
      transferredKey: sessionKey, metadataLayoutVersion: 1,
      metadata: encodeBase64(encrypt(sessionKey, 'dataKey', projectSessionSharedMetadataV1({ metadata: {
        teamShareStatementV1: { v: 1, teamIds: ['session-team'] },
      } }))),
    }), { itemRefusal });
    expect(delivered).toBeNull();
    expect(patch).toHaveBeenCalledTimes(itemRefusal === 'key write' ? 1 : 0);
  });

  it('delivers to an enrolled member and leaves a member without a signed current key owed, without either blocking the other', async () => {
    const { key, delivered, patch } = await runShareWakePass(sessionKey => ({
      transferredKey: sessionKey, metadataLayoutVersion: 1,
      metadata: encodeBase64(encrypt(sessionKey, 'dataKey', projectSessionSharedMetadataV1({ metadata: {
        summary: { text: 'Shared work', updatedAt: 1 }, teamShareStatementV1: { v: 1, teamIds: ['session-team'] },
      } }))),
    }), { unreadyRecipient: true });
    // The PATCH carries only the enrolled member (asserted inside the boundary); the unready one stays owed at the Home.
    expect(delivered).toEqual(key);
    expect(patch).toHaveBeenCalledTimes(1);
  });

  it('delivers an owed Session key from the owner daemon to the named Account on a pushed share change', async () => {
    const { key, delivered } = await runShareWakePass(sessionKey => ({
      transferredKey: sessionKey, metadataLayoutVersion: 1,
      metadata: encodeBase64(encrypt(sessionKey, 'dataKey', projectSessionSharedMetadataV1({ metadata: {
        teamShareStatementV1: { v: 1, teamIds: [], accountIds: ['later-team-member'] },
      } }))),
    }));
    expect(delivered).toEqual(key);
  });

  const otherResourceKey = new Uint8Array(32).fill(67);
  const machineContent = { host: 'alice', platform: 'linux', happyCliVersion: '0.3', homeDir: '/home/alice', happyHomeDir: '/home/alice/.happier' };
  const sealedTo = (key: Uint8Array, value: unknown) => encodeBase64(encrypt(key, 'dataKey', value));
  it.each<[string, (sessionKey: Uint8Array) => ServedSessionRow]>([
    ['a Machine key with its own content under the tolerant legacy layout', () => ({
      transferredKey: otherResourceKey, metadataLayoutVersion: 0, metadata: sealedTo(otherResourceKey, machineContent) })],
    ['a Machine key with its own content under the shared layout', () => ({
      transferredKey: otherResourceKey, metadataLayoutVersion: 1, metadata: sealedTo(otherResourceKey, machineContent) })],
    ['a key that cannot open the Session metadata', sessionKey => ({
      transferredKey: otherResourceKey, metadataLayoutVersion: 1, metadata: sealedTo(sessionKey, { v: 1 }) })],
    ['a Session no key holder shared with a Team', sessionKey => ({
      transferredKey: sessionKey, metadataLayoutVersion: 1, metadata: sealedTo(sessionKey, { v: 1 }) })],
    ['a Session shared with a different Account', sessionKey => ({
      transferredKey: sessionKey, metadataLayoutVersion: 1,
      metadata: sealedTo(sessionKey, { v: 1, teamShareStatementV1: { v: 1, teamIds: [], accountIds: ['someone-else'] } }) })],
  ])('leaves recipients pending and seals nothing when the Home serves %s as the Session key', async (_case, serveSessionRow) => {
    const { delivered, patch } = await runShareWakePass(serveSessionRow);
    expect(patch).not.toHaveBeenCalled();
    expect(delivered).toBeNull();
  });

  it.each(['http503', 'network', 'unopenable-key'] as const)('keeps RPC authority across snapshot refresh failure only without contrary key evidence (%s)', async (failure) => {
    vi.stubEnv('HAPPY_ENABLE_V2_CHANGES', 'false');
    vi.stubGlobal('fetch', vi.fn<typeof fetch>(async () => Response.json({ features: {},
      capabilities: { serverIdentity: { serverIdentityId: 'fixture-home' } } })));
    const accountKey = new Uint8Array(32).fill(11);
    const key = new Uint8Array(32).fill(19);
    const publicKey = tweetnacl.box.keyPair.fromSecretKey(accountKey).publicKey;
    const row = { id: 'machine-1', storageMode: 'e2ee',
      dataEncryptionKey: encodeBase64(sealEncryptedDataKeyEnvelopeV1({ purpose: 'machine', suite: 'legacy', dataKey: key,
        recipientPublicKey: publicKey, randomBytes: getRandomBytes })),
      metadata: null, metadataVersion: 1, daemonState: null, daemonStateVersion: 0 };
    let readFailure: typeof failure | null = null;
    vi.spyOn(axios, 'get').mockImplementation(async (url: string) => {
      if (url.endsWith('/v1/account/encryption')) return { status: 200, data: { mode: 'e2ee', updatedAt: 1 } };
      if (url.endsWith('/v1/account/profile')) return { status: 200, data: { id: 'fixture-owner' } };
      if (url.endsWith('/v1/machines/machine-1')) {
        if (readFailure === 'http503') throw new axios.AxiosError('Snapshot busy', 'ERR_BAD_RESPONSE', undefined, undefined,
          { status: 503, statusText: 'Service Unavailable', data: {}, headers: {}, config: { headers: new axios.AxiosHeaders() } });
        if (readFailure === 'network') throw new axios.AxiosError('Connection reset', 'ECONNRESET');
        return { status: 200, data: { machine: readFailure === 'unopenable-key' ? { ...row,
          dataEncryptionKey: encodeBase64(sealEncryptedDataKeyEnvelopeV1({ purpose: 'machine', suite: 'legacy', dataKey: new Uint8Array(32).fill(29),
            recipientPublicKey: tweetnacl.box.keyPair().publicKey, randomBytes: getRandomBytes })),
          metadataVersion: 2 } : row } };
      }
      return { status: 404, data: { error: 'not_found' } };
    });
    const { ApiClient } = await import('./api');
    const { RpcHandlerManager } = await import('./rpc/RpcHandlerManager');
    const api = await ApiClient.create({ token: 'token', encryption: { type: 'dataKey', machineKey: accountKey, publicKey } });
    const initial = await api.getMachine(row.id);
    if (!initial) throw new Error('Expected admitted Machine');
    const client = await api.machineSyncClient(initial);
    const manager: unknown = Reflect.get(client, 'rpcHandlerManager');
    const refresh: unknown = Reflect.get(client, 'refreshMachineFromServer');
    if (!(manager instanceof RpcHandlerManager) || typeof refresh !== 'function') throw new Error('Missing Machine RPC owner');
    manager.registerHandler('context.read', () => ({ current: true }));
    const content: SocketRpcContent = { mode: 'e2ee', cipher: {
      encryptRaw: async value => encodeBase64(encrypt(key, 'dataKey', value)),
      decryptRaw: async value => decrypt(key, 'dataKey', decodeBase64(value)),
    } };
    const callId = '0123456789abcdef0123456789abcdef';
    const request = async () => manager.handleRequest({ method: 'machine-1:context.read',
      params: await socketRpcCodec.encodeParams(content, {}, { method: 'machine-1:context.read', callId }) });
    const decode = async (result: unknown) => socketRpcCodec.decodeResult(content, { ok: true, result }, callId);
    try {
      expect(await decode(await request())).toEqual({ current: true });
      readFailure = failure;
      await Reflect.apply(refresh, client, []);
      const afterFailure = await request();
      if (failure === 'unopenable-key') {
        expect(afterFailure).toMatchObject({ errorCode: RPC_ERROR_CODES.UPDATE_REQUIRED });
        // A failed read cannot restore authority that a proven key change retired.
        readFailure = 'http503';
        await Reflect.apply(refresh, client, []);
        expect(await request()).toMatchObject({ errorCode: RPC_ERROR_CODES.UPDATE_REQUIRED });
      } else expect(await decode(afterFailure)).toEqual({ current: true });
      readFailure = null;
      await Reflect.apply(refresh, client, []);
      expect(await decode(await request())).toEqual({ current: true });
    } finally { await client.shutdown(); }
  });

  it.each(['hint', 'held-ack', 'key-mismatch', 'stale-refresh'] as const)('adopts a committed Machine context for subsequent RPC and versioned writes (%s)', async (admission) => {
    // The real connection supervisor probes Home with fetch, independently of Axios.
    vi.stubGlobal('fetch', vi.fn<typeof fetch>(async () => new Response(JSON.stringify({
      features: {}, capabilities: { serverIdentity: { serverIdentityId: 'fixture-home' } },
    }), { status: 200, headers: { 'content-type': 'application/json' } })));
    const accountKey = new Uint8Array(32).fill(11);
    const oldKey = new Uint8Array(32).fill(19);
    const currentKey = new Uint8Array(32).fill(29);
    const publicKey = tweetnacl.box.keyPair.fromSecretKey(accountKey).publicKey;
    const envelope = (key: Uint8Array) => encodeBase64(sealEncryptedDataKeyEnvelopeV1({ purpose: 'machine', suite: 'legacy', dataKey: key,
      recipientPublicKey: publicKey, randomBytes: getRandomBytes }));
    const metadata = { host: 'old', homeDir: '/home/owner', platform: 'linux', happyCliVersion: 'test', happyHomeDir: '/home/owner/.happier' };
    let row = { id: 'machine-1', storageMode: 'e2ee', dataEncryptionKey: envelope(oldKey),
      metadata: encodeBase64(encrypt(oldKey, 'dataKey', metadata)), metadataVersion: 1,
      daemonState: null, daemonStateVersion: 0 };
    const respondToHomeRead = (url: string) => {
      if (url.endsWith('/v1/machines/machine-1')) return { status: 200, data: { machine: row } };
      if (url.endsWith('/v1/account/profile')) return { status: 200, data: { id: 'fixture-owner' } };
      if (url.endsWith('/v2/changes')) return { status: 200, data: { changes: [], nextCursor: 0 } };
      if (url.endsWith('/v1/auth/ping')) return { status: 200, data: {} };
      if (url.endsWith('/v1/account/encryption')) return { status: 200, data: { mode: 'e2ee', updatedAt: 1 } };
      return { status: 404, data: { error: 'not_found' } };
    };
    const get = vi.spyOn(axios, 'get').mockImplementation(async (url: string) => respondToHomeRead(url));
    const machineSocket = createApiSessionSocketStub();
    bindApiSessionSocketMock(ioMock, machineSocket);
    const { ApiClient } = await import('./api');
    const { RpcHandlerManager } = await import('./rpc/RpcHandlerManager');
    const api = await ApiClient.create({ token: 'token', encryption: { type: 'dataKey', machineKey: accountKey, publicKey } });
    const initial = await api.getMachine(row.id);
    if (!initial) throw new Error('Expected Machine');
    const client = await api.machineSyncClient(initial);
    client.connect();
    let releaseOldReply: (() => void) | undefined;
    let releaseOldRead: (() => void) | undefined;
    let releaseCurrentRead: (() => void) | undefined;
    try {
      await vi.waitFor(() => expect(machineSocket.connected).toBe(true));
      let pendingPublication: Promise<unknown> | undefined;
      let pendingOldRefresh: Promise<unknown> | undefined;
      let observedReads = 0;
      if (admission === 'stale-refresh') {
        const oldRow = row;
        get.mockImplementation(async (url: string) => {
          if (!url.endsWith('/v1/machines/machine-1')) return respondToHomeRead(url);
          observedReads += 1;
          if (observedReads === 1) {
            await new Promise<void>(resolve => { releaseOldRead = resolve; });
            return { status: 200, data: { machine: oldRow } };
          }
          await new Promise<void>(resolve => { releaseCurrentRead = resolve; });
          return { status: 200, data: { machine: row } };
        });
        const refresh: unknown = Reflect.get(client, 'refreshMachineFromServer');
        if (typeof refresh !== 'function') throw new Error('Missing current-context owner');
        pendingOldRefresh = Reflect.apply(refresh, client, []);
        await vi.waitFor(() => expect(releaseOldRead).toBeDefined());
      }
      if (admission === 'held-ack') {
        machineSocket.emitWithAck.mockImplementation(async (event: string, payload: unknown) => {
          if (event !== 'machine-update-metadata') return { result: 'success', version: 1 };
          const write = payload as { metadata: string; expectedDataEncryptionKey: string | null };
          expect(write.expectedDataEncryptionKey).toBe(row.dataEncryptionKey);
          await new Promise<void>(resolve => { releaseOldReply = resolve; });
          return { result: 'success', version: 2, metadata: write.metadata };
        });
        pendingPublication = client.updateMachineMetadata(value => ({ ...value!, displayName: 'Owner edit' }));
        await vi.waitFor(() => expect(releaseOldReply).toBeDefined());
      }
      row = { ...row, dataEncryptionKey: envelope(currentKey), metadata: encodeBase64(encrypt(currentKey, 'dataKey', { ...metadata, host: 'current',
        ...(admission === 'held-ack' ? { displayName: 'Later user edit' } : {}) })),
        metadataVersion: 2, daemonStateVersion: 1 };
      if (admission === 'key-mismatch') {
        machineSocket.emitWithAck.mockImplementation(async (event: string, payload: unknown) => {
          if (event !== 'machine-update-metadata') return { result: 'success', version: 1 };
          const write = payload as { metadata: string; expectedDataEncryptionKey: string | null };
          expect(write.expectedDataEncryptionKey).toBe(initial.dataEncryptionKey);
          expect(decrypt(oldKey, 'dataKey', decodeBase64(write.metadata))).toEqual({ ...metadata, displayName: 'Owner edit' });
          return { result: 'key-mismatch' };
        });
        pendingPublication = client.updateMachineMetadata(value => ({ ...value!, displayName: 'Owner edit' }));
      } else machineSocket.trigger('update', { id: 'changed', seq: 1, createdAt: 1, body: {
        t: 'update-machine', machineId: row.id, dataEncryptionKey: row.dataEncryptionKey,
        metadata: { value: row.metadata, version: row.metadataVersion },
      } });
      if (admission === 'stale-refresh') {
        await vi.waitFor(() => expect(releaseCurrentRead).toBeDefined());
        releaseOldRead?.();
        await pendingOldRefresh;
        releaseCurrentRead?.();
      }
      const manager: unknown = Reflect.get(client, 'rpcHandlerManager');
      if (!(manager instanceof RpcHandlerManager)) throw new Error('Missing RPC owner');
      manager.registerHandler('context.read', () => ({ current: true }));
      const content: SocketRpcContent = { mode: 'e2ee', cipher: {
        encryptRaw: async value => encodeBase64(encrypt(currentKey, 'dataKey', value)),
        decryptRaw: async value => decrypt(currentKey, 'dataKey', decodeBase64(value)),
      } };
      const callId = '0123456789abcdef0123456789abcdef';
      await vi.waitFor(async () => {
        const params = await socketRpcCodec.encodeParams(content, {}, { method: 'machine-1:context.read', callId });
        const response = await manager.handleRequest({ method: 'machine-1:context.read', params });
        expect(await socketRpcCodec.decodeResult(content, { ok: true, result: response }, callId)).toEqual({ current: true });
      });
      if (admission === 'held-ack') {
        machineSocket.emitWithAck.mockImplementation(async (event: string, payload: unknown) => {
          if (event !== 'machine-update-metadata') return { result: 'success', version: 1 };
          const write = payload as { metadata: string };
          // A replay would overwrite the newer committed owner edit.
          row = { ...row, metadata: write.metadata, metadataVersion: row.metadataVersion + 1 };
          return { result: 'success', version: row.metadataVersion, metadata: row.metadata };
        });
        const settlement = expect(pendingPublication).rejects.toMatchObject({ retryable: false });
        releaseOldReply?.();
        await settlement;
        expect(decrypt(currentKey, 'dataKey', decodeBase64(row.metadata))).toEqual({ ...metadata, host: 'current', displayName: 'Later user edit' });
      }
      machineSocket.emitWithAck.mockImplementation(async (event: string, payload: unknown) => {
        if (event !== 'machine-update-metadata') return { result: 'success', version: 1 };
        const write = payload as { metadata: string; expectedVersion: number; expectedDataEncryptionKey: string | null };
        expect(write.expectedDataEncryptionKey).toBe(row.dataEncryptionKey);
        expect(write.expectedVersion).toBe(2);
        expect(decrypt(currentKey, 'dataKey', decodeBase64(write.metadata))).toEqual(admission === 'held-ack'
          ? { ...metadata, host: 'next host', displayName: 'Later user edit' }
          : { ...metadata, host: 'current', displayName: 'Owner edit' });
        return { result: 'success', version: 3, metadata: write.metadata };
      });
      releaseOldReply?.();
      await expect(admission === 'held-ack' ? client.updateMachineMetadata(value => ({ ...value!, host: 'next host' }))
        : pendingPublication ?? client.updateMachineMetadata(value => ({ ...value!, displayName: 'Owner edit' }))).resolves.toBe('published');
    } finally { releaseOldReply?.(); releaseOldRead?.(); releaseCurrentRead?.(); await client.shutdown(); }
  });

  it('settles concurrent startup publications across a same-key snapshot refresh without replaying committed writes', async () => {
    vi.stubEnv('HAPPY_ENABLE_V2_CHANGES', 'false');
    vi.stubGlobal('fetch', vi.fn<typeof fetch>(async () => Response.json({
      features: {}, capabilities: { serverIdentity: { serverIdentityId: 'fixture-home' } },
    })));
    const accountKey = new Uint8Array(32).fill(51);
    const key = new Uint8Array(32).fill(61);
    const publicKey = tweetnacl.box.keyPair.fromSecretKey(accountKey).publicKey;
    const envelope = encodeBase64(sealEncryptedDataKeyEnvelopeV1({
      purpose: 'machine',
      suite: 'legacy',
      dataKey: key, recipientPublicKey: publicKey, randomBytes: getRandomBytes,
    }));
    const metadata = { host: 'startup', homeDir: '/home/owner', platform: 'linux',
      happyCliVersion: 'test', happyHomeDir: '/home/owner/.happier' };
    let row = { id: 'machine-1', storageMode: 'e2ee', dataEncryptionKey: envelope,
      metadata: encodeBase64(encrypt(key, 'dataKey', metadata)), metadataVersion: 1,
      daemonState: null as string | null, daemonStateVersion: 0 };
    vi.spyOn(axios, 'get').mockImplementation(async (url: string) => {
      if (url.endsWith('/v1/machines/machine-1')) return { status: 200, data: { machine: row } };
      if (url.endsWith('/v1/account/profile')) return { status: 200, data: { id: 'owner' } };
      if (url.endsWith('/v1/account/encryption')) return { status: 200, data: { mode: 'e2ee', updatedAt: 1 } };
      return { status: 404, data: { error: 'not_found' } };
    });
    let release!: () => void;
    const heldAcknowledgements = new Promise<void>(resolve => { release = resolve; });
    let publications = 0;
    let metadataCommits = 0;
    const socket = createApiSessionSocketStub({ emitWithAck: async (event, payload) => {
      if (event === MACHINE_UPDATE_OPERATION_PROTOCOL_CAPABILITIES_EVENT_V1) return { result: 'success', revision: 1 };
      if (event === 'machine-update-metadata') {
        const write = MachineUpdateMetadataRequestSchema.parse(payload);
        expect(write.expectedDataEncryptionKey).toBe(envelope);
        publications += 1;
        metadataCommits += 1;
        row = { ...row, metadata: write.metadata, metadataVersion: row.metadataVersion + 1 };
        const answer = { result: 'success', version: row.metadataVersion, metadata: row.metadata };
        await heldAcknowledgements;
        return answer;
      }
      if (event === 'machine-update-state') {
        const write = MachineUpdateStateRequestSchema.parse(payload);
        expect(write.expectedDataEncryptionKey).toBe(envelope);
        publications += 1;
        const result = write.expectedVersion === row.daemonStateVersion ? 'success' : 'version-mismatch';
        if (result === 'success') row = { ...row, daemonState: write.daemonState, daemonStateVersion: row.daemonStateVersion + 1 };
        const answer = { result, version: row.daemonStateVersion, daemonState: row.daemonState };
        await heldAcknowledgements;
        return answer;
      }
      return { result: 'success', version: 1 };
    } });
    bindApiSessionSocketMock(ioMock, socket);
    const { ApiClient } = await import('./api');
    const api = await ApiClient.create({ token: 'token', encryption: { type: 'dataKey', machineKey: accountKey, publicKey } });
    const initial = await api.getMachine(row.id);
    if (!initial) throw new Error('Expected admitted E2EE Machine');
    const client = await api.machineSyncClient(initial);
    let summary = { v: 1 as const, state: 'ready' as const, runningCount: 1 };
    const readiness = { status: 'running' as const, pid: 4242, httpPort: 4321, startedAt: 100,
      contributionRegistryProjectionRevision: 0 };
    try {
      client.connect();
      await vi.waitFor(() => expect(socket.connected).toBe(true));
      const pending = Promise.allSettled([
        client.updateMachineMetadata(value => ({ ...value!, displayName: 'Ready host' })),
        client.updateDaemonState(state => ({ ...state, ...readiness })),
        client.updateDaemonState(state => ({ ...state, status: 'running', localServices: summary })),
        client.updateDaemonState(state => ({ ...state, status: 'running',
          contributionRegistryProjectionRevision: (state?.contributionRegistryProjectionRevision ?? 0) + 1 })),
      ]);
      await vi.waitFor(() => expect(publications).toBe(2));
      // A later owner edit and service scan win while the earlier ACKs are held.
      // Retries must merge into this snapshot and read the current summary.
      summary = { ...summary, runningCount: 2 };
      row = { ...row, metadata: encodeBase64(encrypt(key, 'dataKey', { ...metadata, displayName: 'Later owner edit' })),
        metadataVersion: row.metadataVersion + 1,
        daemonState: encodeBase64(encrypt(key, 'dataKey', { ...readiness, localServices: summary })),
        daemonStateVersion: row.daemonStateVersion + 1 };
      // Real authenticated snapshot opening races network ACKs after the Home
      // committed startup writes; this read does not establish another key.
      const refresh: unknown = Reflect.get(client, 'refreshMachineFromServer');
      if (typeof refresh !== 'function') throw new Error('Missing snapshot owner');
      await Reflect.apply(refresh, client, []);
      release();
      // The refreshed snapshot already contains the current service summary;
      // that publication settles without another versioned write.
      expect(await pending).toEqual(['published', 'published', 'unchanged', 'published']
        .map(value => ({ status: 'fulfilled', value })));
      expect(metadataCommits).toBe(1);
      expect(decrypt(key, 'dataKey', decodeBase64(row.metadata))).toMatchObject({ displayName: 'Later owner edit' });
      expect(decrypt(key, 'dataKey', decodeBase64(row.daemonState!))).toMatchObject({
        ...readiness, contributionRegistryProjectionRevision: 1, localServices: summary,
      });
      const installed: unknown = Reflect.get(client, 'machine');
      expect(installed).toMatchObject({ metadata: { displayName: 'Later owner edit' },
        daemonState: { ...readiness, contributionRegistryProjectionRevision: 1, localServices: summary } });
    } finally { release(); await client.shutdown(); }
  });

  it('dispatches non-machine updates to subscribers', async () => {
    const machineSocket = createApiSessionSocketStub();
    bindApiSessionSocketMock(ioMock, machineSocket);

    const { ApiMachineClient } = await import('./apiMachine');
    const client = new ApiMachineClient('token', {
      id: 'machine-1',
      encryptionKey: new Uint8Array(32).fill(1),
      encryptionVariant: 'legacy',
      metadata: null,
      metadataVersion: 0,
      daemonState: null,
      daemonStateVersion: 0,
    });

    const handler = vi.fn(() => true);
    client.onUpdate(handler);

    client.connect();

    const updateHandler = machineSocket.getHandler('update');
    expect(updateHandler).toBeDefined();

    updateHandler?.({
      id: 'u-1',
      seq: 123,
      createdAt: Date.now(),
      body: {
        t: 'automation-assignment-updated',
        machineId: 'machine-1',
        automationId: 'automation-1',
        enabled: true,
        updatedAt: Date.now(),
      },
    });

    expect(handler).toHaveBeenCalledTimes(1);
    await client.shutdown();
  });

  it('notifies policy consumers after installing current metadata and ignores stale publications', async () => {
    const socket = createApiSessionSocketStub();
    bindApiSessionSocketMock(ioMock, socket);
    const { ApiMachineClient } = await import('./apiMachine');
    const key = new Uint8Array(32).fill(21);
    const metadata = { host: 'owner', platform: 'linux', homeDir: '/home/owner', happyHomeDir: '/home/owner/.happier',
      happyCliVersion: 'test', finitePolicyV1: { accepting: true, runAtMost: 1 } };
    const machine = { id: 'machine-1', encryptionKey: key, encryptionVariant: 'dataKey' as const,
      metadata, metadataVersion: 1, daemonState: null, daemonStateVersion: 0 };
    const observations: ReturnType<typeof readMachineFinitePolicyV1>[] = [];
    const client = new ApiMachineClient('token', machine, undefined, {
      onMachineMetadataChanged: () => { observations.push(readMachineFinitePolicyV1(machine.metadata)); },
    });
    client.connect();
    try {
      const current = { ...metadata, finitePolicyV1: { accepting: true, runAtMost: 2 } };
      socket.trigger('update', { id: 'policy-current', seq: 2, createdAt: 2, body: {
        t: 'update-machine', machineId: machine.id,
        metadata: { value: encodeBase64(encrypt(key, 'dataKey', current)), version: 2 },
      } });
      expect(observations).toEqual([{ status: 'ready', source: 'stored', policy: { accepting: true, runAtMost: 2 } }]);
      socket.trigger('update', { id: 'policy-stale', seq: 1, createdAt: 1, body: {
        t: 'update-machine', machineId: machine.id,
        metadata: { value: encodeBase64(encrypt(key, 'dataKey', metadata)), version: 1 },
      } });
      expect(observations).toEqual([{ status: 'ready', source: 'stored', policy: { accepting: true, runAtMost: 2 } }]);
      socket.emitWithAck.mockImplementation(async (event: string, payload: unknown) => {
        if (event !== 'machine-update-metadata') return { result: 'success', version: 1 };
        const write = payload as { metadata: string };
        return { result: 'success', version: 3, metadata: write.metadata };
      });
      await expect(client.updateMachineMetadata(value => ({ ...value!, finitePolicyV1: { accepting: false, runAtMost: 2 } })))
        .resolves.toBe('published');
      expect(observations).toEqual([
        { status: 'ready', source: 'stored', policy: { accepting: true, runAtMost: 2 } },
        { status: 'ready', source: 'stored', policy: { accepting: false, runAtMost: 2 } },
      ]);
    } finally { await client.shutdown(); }
  });

  it.each(['policy push', 'policy push during admission', 'context recovery', 'admission closes during policy read'] as const)(
    'applies Machine policy to the waiting Project worker after %s', async (wake) => {
      vi.stubEnv('HAPPY_ENABLE_V2_CHANGES', 'false');
      vi.stubGlobal('fetch', vi.fn<typeof fetch>(async () => Response.json({
        features: {}, capabilities: { serverIdentity: { serverIdentityId: 'fixture-home' } },
      })));
      const accountKey = new Uint8Array(32).fill(11);
      const oldKey = new Uint8Array(32).fill(19);
      const rotatesKey = wake === 'context recovery';
      const accepting = wake !== 'admission closes during policy read';
      const currentKey = rotatesKey ? new Uint8Array(32).fill(29) : oldKey;
      const publicKey = tweetnacl.box.keyPair.fromSecretKey(accountKey).publicKey;
      const envelope = (key: Uint8Array) => encodeBase64(sealEncryptedDataKeyEnvelopeV1({
        purpose: 'machine', suite: 'legacy', dataKey: key, recipientPublicKey: publicKey, randomBytes: getRandomBytes,
      }));
      const machineId = 'machine-1';
      const metadata = { host: 'worker', platform: 'linux', homeDir: '/home/worker', happyHomeDir: '/home/worker/.happier',
        happyCliVersion: 'test', finitePolicyV1: { accepting: true, runAtMost: 1 } };
      const initialRow = { id: machineId, storageMode: 'e2ee', dataEncryptionKey: envelope(oldKey),
        metadata: encodeBase64(encrypt(oldKey, 'dataKey', metadata)), metadataVersion: 1, daemonState: null, daemonStateVersion: 0 };
      const nextRow = { ...initialRow, metadataVersion: 2,
        dataEncryptionKey: rotatesKey ? envelope(currentKey) : initialRow.dataEncryptionKey,
        metadata: encodeBase64(encrypt(currentKey, 'dataKey', {
          ...metadata, finitePolicyV1: { accepting, runAtMost: 2 },
        })),
      };
      const refresh = createDeferred<void>();
      let refreshing = false;
      vi.spyOn(axios, 'get').mockImplementation(async (url: string) => {
        if (url.endsWith('/v1/machines/machine-1')) {
          if (refreshing) await refresh.promise;
          return { status: 200, data: { machine: refreshing ? nextRow : initialRow } };
        }
        if (url.endsWith('/v1/account/encryption')) return { status: 200, data: { mode: 'e2ee', updatedAt: 1 } };
        if (url.endsWith('/v1/account/profile')) return { status: 200, data: { id: 'fixture-owner' } };
        if (url.endsWith('/v1/auth/ping')) return { status: 200, data: {} };
        return { status: 404, data: { error: 'not_found' } };
      });
      const socket = createApiSessionSocketStub();
      bindApiSessionSocketMock(ioMock, socket);
      const { ApiClient } = await import('./api');
      const api = await ApiClient.create({ token: 'token', encryption: { type: 'dataKey', machineKey: accountKey, publicKey } });
      const machine = await api.getMachine(machineId);
      if (!machine) throw new Error('Expected admitted Machine');
      const client = await api.machineSyncClient(machine, undefined, {
        onMachineMetadataChanged: change => { if (change.finitePolicyChanged) void admission.notifyChanged(); },
      });
      const capturedPolicy = createDeferred<void>();
      const finishPolicyRead = createDeferred<void>();
      let holdArrivalRead = false;
      const admission = createProjectWorkerAdmission({
        machineId, admissionDrain: createDaemonAdmissionDrain(),
        readPolicy: async () => {
          const hold = holdArrivalRead;
          holdArrivalRead = false;
          const policy = await client.readProjectFinitePolicy(machineId);
          if (hold) {
            capturedPolicy.resolve();
            await finishPolicyRead.promise;
          }
          return policy;
        },
      });
      const cancel = new AbortController();
      const release = createDeferred<void>();
      const started: string[] = [];
      const accepted: string[] = [];
      let queued = false;
      const enqueue = (operationId: string) => admission.execute({
        operationId, workspaceRefId: 'worker-copy', signal: cancel.signal, accept: () => { accepted.push(operationId); },
        onQueue: () => { if (operationId === 'waiting') queued = true; },
        run: async () => {
          started.push(operationId);
          if (operationId === 'holder') await release.promise;
          return { kind: 'process_settled', result: { ok: true, result: {} } };
        },
      });
      client.connect();
      try {
        await vi.waitFor(() => expect(socket.connected).toBe(true));
        const holder = enqueue('holder');
        await vi.waitFor(() => expect(started).toEqual(['holder']));
        const pushDuringAdmission = wake === 'policy push during admission' || !accepting;
        holdArrivalRead = pushDuringAdmission;
        const waiting = enqueue('waiting');
        if (pushDuringAdmission) await capturedPolicy.promise;
        else await vi.waitFor(() => expect(queued).toBe(true));
        expect(started).toEqual(['holder']);

        refreshing = rotatesKey;
        socket.trigger('update', { id: 'worker-policy', seq: 2, createdAt: 2, body: {
          t: 'update-machine', machineId,
          ...(refreshing ? { dataEncryptionKey: nextRow.dataEncryptionKey } : {}),
          metadata: { value: nextRow.metadata, version: 2 },
        } });
        if (refreshing) {
          await expect(client.readProjectFinitePolicy(machineId)).resolves.toEqual({ status: 'locked' });
          release.resolve();
          await holder;
          expect(started).toEqual(['holder']);
          refresh.resolve();
        } else {
          await expect(client.readProjectFinitePolicy(machineId)).resolves.toMatchObject({
            status: 'ready', policy: { accepting, runAtMost: 2 },
          });
          finishPolicyRead.resolve();
        }
        if (accepting) {
          await expect(waiting).resolves.toMatchObject({ ok: true });
          expect(started).toEqual(['holder', 'waiting']);
        } else {
          await expect(waiting).resolves.toMatchObject({
            ok: true, result: { kind: 'not_accepted', reason: 'not_accepting' },
          });
          expect(accepted).toEqual(['holder']);
          expect(started).toEqual(['holder']);
        }
        release.resolve();
        await holder;
      } finally {
        cancel.abort();
        release.resolve();
        refresh.resolve();
        finishPolicyRead.resolve();
        await client.shutdown();
      }
    },
  );

  it('does not overwrite a newer same-key update with a delayed publication acknowledgement', async () => {
    const socket = createApiSessionSocketStub();
    bindApiSessionSocketMock(ioMock, socket);
    const metadata = { host: 'old', platform: 'linux', homeDir: '/home/owner', happyHomeDir: '/home/owner/.happier', happyCliVersion: 'test' };
    const key = new Uint8Array(32).fill(21);
    const accountKey = new Uint8Array(32).fill(11);
    const publicKey = tweetnacl.box.keyPair.fromSecretKey(accountKey).publicKey;
    const row = { id: 'machine-1', storageMode: 'e2ee',
      dataEncryptionKey: encodeBase64(sealEncryptedDataKeyEnvelopeV1({ purpose: 'machine', suite: 'legacy', dataKey: key,
        recipientPublicKey: publicKey, randomBytes: getRandomBytes })),
      metadata: encodeBase64(encrypt(key, 'dataKey', metadata)), metadataVersion: 1,
      daemonState: null, daemonStateVersion: 0 };
    // Exercise real owner-envelope opening before the held publication ACK.
    vi.spyOn(axios, 'get').mockImplementation(async (url: string) => {
      if (url.endsWith('/v1/machines/machine-1')) return { status: 200, data: { machine: row } };
      if (url.endsWith('/v1/account/profile')) return { status: 200, data: { id: 'fixture-owner' } };
      if (url.endsWith('/v2/changes')) return { status: 200, data: { changes: [], nextCursor: 0 } };
      if (url.endsWith('/v1/account/encryption')) return { status: 200, data: { mode: 'e2ee', updatedAt: 1 } };
      return { status: 404, data: { error: 'not_found' } };
    });
    vi.stubGlobal('fetch', vi.fn<typeof fetch>(async () => Response.json({
      features: {}, capabilities: { serverIdentity: { serverIdentityId: 'fixture-home' } },
    })));
    const { ApiClient } = await import('./api');
    const api = await ApiClient.create({ token: 'token', encryption: { type: 'dataKey', machineKey: accountKey, publicKey } });
    const opened = await api.getMachine(row.id);
    if (!opened) throw new Error('Expected opened Machine');
    const client = await api.machineSyncClient(opened);
    client.connect();
    let release: (() => void) | undefined;
    socket.emitWithAck.mockImplementation(async (event: string, payload: unknown) => {
      if (event !== 'machine-update-metadata') return { result: 'success', version: 1 };
      const write = payload as { metadata: string };
      await new Promise<void>(resolve => { release = resolve; });
      return { result: 'success', version: 2, metadata: write.metadata };
    });
    try {
      await vi.waitFor(() => expect(socket.connected).toBe(true));
      const pending = client.updateMachineMetadata(value => ({ ...value!, displayName: 'first edit' }));
      await vi.waitFor(() => expect(release).toBeDefined());
      const newer = { ...metadata, displayName: 'newer edit' };
      socket.trigger('update', { id: 'newer', seq: 3, createdAt: 3, body: { t: 'update-machine', machineId: 'machine-1',
        metadata: { value: encodeBase64(encrypt(key, 'dataKey', newer)), version: 3 } } });
      release?.();
      await expect(pending).resolves.toBe('published');
      socket.emitWithAck.mockImplementation(async (event: string, payload: unknown) => {
        if (event !== 'machine-update-metadata') return { result: 'success', version: 1 };
        const write = payload as { metadata: string; expectedVersion: number };
        expect(write.expectedVersion).toBe(3);
        expect(decrypt(key, 'dataKey', decodeBase64(write.metadata))).toEqual({ ...newer, host: 'new-host' });
        return { result: 'success', version: 4, metadata: write.metadata };
      });
      await expect(client.updateMachineMetadata(value => ({ ...value!, host: 'new-host' }))).resolves.toBe('published');
    } finally { release?.(); await client.shutdown(); }
  });
});
