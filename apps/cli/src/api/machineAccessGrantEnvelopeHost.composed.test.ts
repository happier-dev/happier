import { classifyServerEndpointError } from '@/api/client/classifyServerEndpointError';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions/actionExecutor';
import { ActionSurfaceSchema } from '@happier-dev/protocol/actions/metadata';
import { ActionsSettingsV1Schema } from '@happier-dev/protocol/actions/actionSettings';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import axios from 'axios';
import nacl from 'tweetnacl';
import { decodeBase64, encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { sealEncryptedDataKeyEnvelopeV1, openEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { computeContentPublicKeyFingerprint } from '@happier-dev/protocol/machines/identity/contentPublicKeyFingerprint';
import { computeMachineOwnerEnvelopeFingerprintV1 } from '@happier-dev/protocol/machines/machineOwnerEnvelopeFingerprintV1';
import type { MachineAccessRecipientCensusResponseV1 } from '@happier-dev/protocol/machines/machineAccessV1';
import { createFirstAccountPqEnrollmentFromRecoverySecretV1 } from '@happier-dev/protocol/crypto/accountPqEnrollment';
import { createAccountPqCurrentBindingSigningInput } from '@happier-dev/protocol/crypto/accountPqCurrentBinding';
import { deriveAccountContentRootV2, deriveAccountXWingSeedV1 } from '@happier-dev/protocol/crypto/keyDerivation';
import { createXWingDraft11Recipient, loadXWingDraft11 } from '@happier-dev/protocol/crypto/xWingDraft11';
import type { PrincipalRefV1 } from '@happier-dev/protocol/teams/principal';
import { updateMachineOwnerShareStatementV1 } from '@happier-dev/protocol/machines/machineOwnerShareStatementV1';
import { createMachineContentCodec } from './machine/machineStoredContent';
import { prepareMachineAccessKeyEnvelopes } from './machineAccessGrantEnvelopeHost';
import { ApiClient } from './api';
import { prepareCurrentMachineDataKeyEnvelopes } from '../../../ui/sources/sync/encryption/prepareCurrentMachineDataKeyEnvelopes';
import { deriveAccountMachineKeyFromRecoverySecret } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { createActionExecutor, type ActionExecutorDeps } from '@happier-dev/protocol';
import { createAccountServerActionDeps } from './accountServerActionDeps';
import { createRequesterCurrentnessSocketHarness } from '@/testkit/backends/requesterCurrentnessSocketHarness';
import { acquireRequesterAccountEncryptionCurrentness } from '@/api/client/accountEncryptionCurrentnessObservation';

vi.mock('axios', async importOriginal => {
  const actual = await importOriginal<typeof import('axios')>();
  // Replace HTTP dispatch only; the actual client construction and error predicates remain real.
  return { ...actual, default: { ...actual.default, get: vi.fn(), post: vi.fn(), patch: vi.fn(), request: vi.fn() } };
});

const homeId = 'srv_home';
const installationId = 'installation';
const ownerAccountId = 'offline-custodian';
const dataKey = new Uint8Array(32).fill(19);
/** The owner's recovery secret, which a paired device also holds as its content key. */
const manager = nacl.box.keyPair();
const contentRoot = deriveAccountContentRootV2(manager.secretKey);
const recipientSecret = nacl.randomBytes(32);
const team: PrincipalRefV1 = { kind: 'team', teamId: 'mixed-team' };
const callerDataEncryptionKey = encodeBase64(sealEncryptedDataKeyEnvelopeV1({ purpose: 'machine', suite: 'legacy', dataKey, recipientPublicKey: manager.publicKey, randomBytes: nacl.randomBytes }));
const replacementEnvelope = encodeBase64(sealEncryptedDataKeyEnvelopeV1({ purpose: 'machine', suite: 'legacy', dataKey: new Uint8Array(32).fill(20), recipientPublicKey: manager.publicKey, randomBytes: nacl.randomBytes }));
const machineMetadata = { host: 'host', platform: 'linux', happyCliVersion: '0.3', homeDir: '/home/owner', happyHomeDir: '/home/owner/.happier' };
const accountToken = (accountId: string) => `header.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature`;
const ownerCredentials = { token: accountToken(ownerAccountId),
  encryption: { type: 'dataKey' as const, publicKey: manager.publicKey, machineKey: manager.secretKey, contentRoot } };
const params = { credentials: ownerCredentials, serverHttpBaseUrl: 'https://home.test', serverId: 'home', serverIdentityId: homeId, machineId: 'machine' };

/** The computer's published metadata after its owner shared it with the Team. */
async function shareWithTeam(metadata: Record<string, unknown>): Promise<Record<string, unknown>> {
  let shared = metadata;
  expect(await updateMachineOwnerShareStatementV1({ contentRoot, randomBytes: nacl.randomBytes,
    identity: { homeId, accountId: ownerAccountId, machineId: 'machine', installationId },
    change: { principal: team, role: 'use' }, port: {
      read: async () => ({ status: 'ready', metadata: shared, metadataVersion: 0 }),
      compareAndSwap: async write => { shared = write.metadata; return { status: 'applied', metadata: shared, metadataVersion: 1 }; },
    } })).toBe('applied');
  return shared;
}

async function enroll(accountId: string, recoverySecret: Uint8Array) {
  const proof = await createFirstAccountPqEnrollmentFromRecoverySecretV1({ accountId, homeId, recoverySecret, randomBytes: nacl.randomBytes });
  return { signedXWingRecipient: proof, recipientEd25519Pk: proof.binding.ed25519Pk };
}

async function openMachineKey(encryptedDataKey: string, recoverySecret: Uint8Array) {
  const recipient = await createXWingDraft11Recipient(deriveAccountXWingSeedV1(deriveAccountContentRootV2(recoverySecret)));
  return openEncryptedDataKeyEnvelopeV1({ envelope: decodeBase64(encryptedDataKey), purpose: 'machine', recipient, kem: await loadXWingDraft11() });
}

let sharedMetadata: Record<string, unknown>;
let ownerRecipient: Awaited<ReturnType<typeof enroll>>;
let page: MachineAccessRecipientCensusResponseV1;
beforeAll(async () => {
  sharedMetadata = await shareWithTeam(machineMetadata);
  ownerRecipient = await enroll(ownerAccountId, manager.secretKey);
  const member = await enroll('team-member', recipientSecret);
  page = {
    machineId: 'machine', installationId, custodianAccountId: ownerAccountId, encryptionMode: 'e2ee',
    machineOwnerEnvelopeFingerprint: computeMachineOwnerEnvelopeFingerprintV1(decodeBase64(callerDataEncryptionKey)), callerDataEncryptionKey,
    nextCursor: null,
    content: { metadata: createMachineContentCodec({ encryptionMode: 'e2ee', encryptionKey: dataKey, encryptionVariant: 'dataKey' }).encodeStored(sharedMetadata),
      metadataVersion: 3, daemonState: null, daemonStateVersion: 4 },
    recipients: [{ recipientAccountId: 'team-member', teamIds: ['mixed-team'], ...member,
      contentKey: { status: 'unavailable', reason: 'encryption_setup_required' },
      contentPublicKeyFingerprint: computeContentPublicKeyFingerprint(createAccountPqCurrentBindingSigningInput(member.signedXWingRecipient.binding)),
      encryptedDataKey: null, recipientContentPublicKeyFingerprint: null }],
  };
});

describe('trusted Machine key envelope continuation', () => {
  beforeEach(() => vi.clearAllMocks());

  it('delivers the current Machine key of the owner to a person their share record names', async () => {
    vi.mocked(axios.get).mockResolvedValueOnce({ status: 200, data: page }).mockResolvedValue({ status: 200, data: { ...page, recipients: [] } });
    vi.mocked(axios.patch).mockResolvedValue({ status: 200, data: { appliedRecipientAccountIds: ['team-member'], skippedRecipientAccountIds: [] } });
    expect(await prepareMachineAccessKeyEnvelopes({ ...params, resolveTransferableMachineDataKey: async current =>
      openEncryptedDataKeyEnvelopeV1({ envelope: decodeBase64(current.callerDataEncryptionKey!), recipientSecretKeyOrSeed: manager.secretKey }),
    })).toEqual({ kind: 'prepared' });
    const request = vi.mocked(axios.patch).mock.calls[0]![1] as { recipientKeyEnvelopes: { encryptedDataKey: string }[]; expectedCallerDataEncryptionKey: string };
    expect(request.expectedCallerDataEncryptionKey).toBe(callerDataEncryptionKey);
    expect(await openMachineKey(request.recipientKeyEnvelopes[0]!.encryptedDataKey, recipientSecret)).toEqual(dataKey);
  });

  it('refuses stale recipient bindings returned by the commit owner', async () => {
    vi.mocked(axios.get).mockResolvedValue({ status: 200, data: page });
    vi.mocked(axios.patch).mockResolvedValue({ status: 409, data: { kind: 'refused', code: 'recipient_binding_changed' } });
    expect(await prepareMachineAccessKeyEnvelopes({ ...params, resolveTransferableMachineDataKey: async () => dataKey })).toEqual({ kind: 'unavailable', code: 'recipient_binding_changed' });
  });

  it.each([
    { holder: 'reads only its own copy of the key', resolver: {} },
    { holder: 'already opened the key', resolver: { resolveTransferableMachineDataKey: async () => dataKey } },
  ])('sends nothing from a Manage holder who is not the owner and $holder', async ({ resolver }) => {
    vi.mocked(axios.get).mockImplementation(async url => String(url).endsWith('/v1/machines/machine')
      ? { status: 200, data: { machine: { id: 'machine', installationId, ...page.content, dataEncryptionKey: callerDataEncryptionKey,
        access: { custodian: { accountId: ownerAccountId, displayName: 'Owner' }, role: 'manage', resourceMode: 'e2ee', accessState: 'ready' } } } }
      : { status: 200, data: page });
    // The same key material as the owner: only the Account decides.
    expect(await prepareMachineAccessKeyEnvelopes({ ...params, ...resolver,
      credentials: { ...ownerCredentials, token: accountToken('manager-account') } })).toEqual({ kind: 'pending_holder' });
    expect(axios.patch).not.toHaveBeenCalled();
    expect(axios.post).not.toHaveBeenCalled();
  });

  it('does not turn a readable owner envelope into transferability authority', async () => {
    vi.mocked(axios.get).mockResolvedValue({ status: 200, data: page });
    expect(await prepareMachineAccessKeyEnvelopes({ ...params, resolveTransferableMachineDataKey: async () => null })).toEqual({ kind: 'pending_holder' });
    expect(axios.patch).not.toHaveBeenCalled();
  });

  it('keeps Plain permission-only and uses signed request authority without client Account material', async () => {
    vi.mocked(axios.get).mockImplementation(async (_url, options) =>
      options?.headers?.['X-Action-Authority'] === 'signed' && options.headers.Authorization === undefined
        ? { status: 200, data: { ...page, encryptionMode: 'plain', callerDataEncryptionKey: null, recipients: [] } }
        : { status: 403, data: { error: 'credential_scope_denied' } });
    const requestHeaders = vi.fn(async () => ({ 'X-Action-Authority': 'signed' }));
    expect(await prepareMachineAccessKeyEnvelopes({ ...params, credentials: { token: 'manager-token', encryption: null }, requestHeaders })).toEqual({ kind: 'prepared' });
    expect(axios.patch).not.toHaveBeenCalled();
  });

  it('suppresses disclosure after async credential retirement during a signed request', async () => {
    let current = true;
    expect(await prepareMachineAccessKeyEnvelopes({ ...params,
      isCredentialCurrent: async () => current,
      requestHeaders: async () => { current = false; return {}; },
      resolveTransferableMachineDataKey: async () => dataKey,
    })).toEqual({ kind: 'unavailable', code: 'machine_key_changed' });
    expect(axios.get).not.toHaveBeenCalled();
    expect(axios.patch).not.toHaveBeenCalled();
  });

  it.each([
    { changed: 'owner key', tuple: { machineOwnerEnvelopeFingerprint: computeMachineOwnerEnvelopeFingerprintV1(decodeBase64(replacementEnvelope)) } },
    { changed: 'caller key', tuple: { callerDataEncryptionKey: replacementEnvelope } },
  ])('ends the pass when the $changed changed on the final worklist recheck', async ({ tuple }) => {
    // The person is still waiting, so a pass that went on would send a second time.
    vi.mocked(axios.get).mockResolvedValueOnce({ status: 200, data: page })
      .mockResolvedValue({ status: 200, data: { ...page, ...tuple } });
    vi.mocked(axios.patch).mockResolvedValue({ status: 200, data: { appliedRecipientAccountIds: ['team-member'], skippedRecipientAccountIds: [] } });
    expect(await prepareMachineAccessKeyEnvelopes({ ...params, resolveTransferableMachineDataKey: async () => dataKey }))
      .toEqual({ kind: 'unavailable', code: 'machine_key_changed' });
    expect(vi.mocked(axios.patch).mock.calls.map(([, body]) => body)).toEqual([
      expect.objectContaining({ expectedCallerDataEncryptionKey: callerDataEncryptionKey, expectedMachineOwnerEnvelopeFingerprint: page.machineOwnerEnvelopeFingerprint }),
    ]);
  });

  it('repairs a later Team join from a fresh worklist without another grant mutation', async () => {
    vi.mocked(axios.get).mockResolvedValue({ status: 200, data: { ...page, recipients: [] } });
    expect(await prepareMachineAccessKeyEnvelopes({ ...params, resolveTransferableMachineDataKey: async () => dataKey })).toEqual({ kind: 'prepared' });
    expect(axios.patch).not.toHaveBeenCalled();
    vi.mocked(axios.get).mockReset().mockResolvedValueOnce({ status: 200, data: page })
      .mockResolvedValue({ status: 200, data: { ...page, recipients: [] } });
    vi.mocked(axios.patch).mockResolvedValue({ status: 200, data: { appliedRecipientAccountIds: ['team-member'], skippedRecipientAccountIds: [] } });
    expect(await prepareMachineAccessKeyEnvelopes({ ...params, resolveTransferableMachineDataKey: async () => dataKey })).toEqual({ kind: 'prepared' });
    const body = vi.mocked(axios.patch).mock.calls[0]![1] as { recipientKeyEnvelopes: { encryptedDataKey: string }[] };
    expect(await openMachineKey(body.recipientKeyEnvelopes[0]!.encryptedDataKey, recipientSecret)).toEqual(dataKey);
  });

  it('keeps independently keyed retained unsafe ciphertext pending without an envelope PATCH', async () => {
    const unsafeMetadata = createMachineContentCodec({ encryptionMode: 'e2ee', encryptionKey: dataKey, encryptionVariant: 'dataKey' }).encodeStored({
      ...sharedMetadata,
      privateWorkspace: { projectPath: '/private/project', token: 'retained-private-content' },
    });
    vi.mocked(axios.get).mockResolvedValue({ status: 200, data: { ...page, content: { ...page.content, metadata: unsafeMetadata } } });
    expect(await prepareMachineAccessKeyEnvelopes({ ...params, resolveTransferableMachineDataKey: async () => dataKey }))
      .toEqual({ kind: 'pending_holder' });
    expect(axios.patch).not.toHaveBeenCalled();
  });

  it('custodian preparation uses the captured Home transport and refetches the exact prepared basis', async () => {
    let delivered = false;
    const { token } = ownerCredentials;
    vi.mocked(axios.get).mockImplementation(async url => {
      if (String(url).endsWith('/v1/account/encryption/currentness')) return { status: 200, data: {
        mode: 'e2ee', version: 1, updatedAt: 1, signingKeyFingerprint: 'signing', contentKeyFingerprint: 'content',
      } };
      if (String(url).endsWith('/v1/account/encryption')) return { status: 200, data: { mode: 'e2ee', updatedAt: 1 } };
      if (String(url).endsWith('/v1/machines/machine')) return { status: 200, data: { machine: {
        id: 'machine', installationId, ...page.content, dataEncryptionKey: callerDataEncryptionKey,
        keyBasis: { dataEncryptionKey: callerDataEncryptionKey, metadataVersion: 3, daemonStateVersion: 4 },
        access: { custodian: { accountId: ownerAccountId, displayName: 'Owner' }, role: 'manage', resourceMode: 'e2ee', accessState: 'ready' },
      } } };
      return { status: 200, data: { ...page, recipients: delivered ? [] : page.recipients } };
    });
    vi.mocked(axios.patch).mockImplementation(async () => {
      delivered = true;
      return { status: 200, data: { appliedRecipientAccountIds: ['team-member'], skippedRecipientAccountIds: [] } };
    });
    const owner = await ApiClient.create(ownerCredentials);
    const prepared = await owner.prepareMachineContentKey('machine', { request: async request =>
      axios.get<unknown>(`https://home.test${request.path}`, { headers: { 'X-Action-Authority': 'signed' } }),
    });
    expect(prepared.encryptionKey).toEqual(dataKey);
    const channel = await createRequesterCurrentnessSocketHarness();
    const observation = acquireRequesterAccountEncryptionCurrentness({ token, accountId: ownerAccountId, serverBaseUrl: 'https://home.test' });
    try {
      await observation.read();
      const initial = vi.mocked(axios.get).mock.calls.filter(([url]) => String(url).endsWith('/v1/account/encryption')).length;
      vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
      for (let tick = 0; tick < 3; tick++) {
        await vi.advanceTimersByTimeAsync(200_000);
        const result = await prepareMachineAccessKeyEnvelopes({ ...params, requestHeaders: async () => ({ 'X-Action-Authority': 'signed' }) });
        expect(result).toEqual({ kind: 'prepared' });
      }
      expect(vi.mocked(axios.get).mock.calls.filter(([url]) => String(url).endsWith('/v1/account/encryption')).length - initial).toBe(0);
      expect(delivered).toBe(true);
      for (const [url, config] of vi.mocked(axios.get).mock.calls) {
        expect(String(url).startsWith('https://home.test/')).toBe(true);
        if (!String(url).endsWith('/v1/account/encryption/currentness')) {
          expect(config?.headers).toMatchObject({ 'X-Action-Authority': 'signed' });
          expect(config?.headers?.Authorization === undefined).toBe(true);
        }
      }
      vi.useRealTimers();
      await channel.disconnect();
      expect(await prepareMachineAccessKeyEnvelopes(params)).toEqual({ kind: 'prepared' });
      expect(await prepareMachineAccessKeyEnvelopes({ ...params,
        isCredentialCurrent: () => false })).toEqual({ kind: 'unavailable', code: 'machine_key_changed' });
      expect(await prepareMachineAccessKeyEnvelopes({ ...params,
        signal: AbortSignal.abort() })).toEqual({ kind: 'unavailable', code: 'machine_key_changed' });
    } finally { vi.useRealTimers(); await observation.dispose(); await channel.close(); }
    expect(axios.post).not.toHaveBeenCalled();
  });

  it.each(['dataKey', 'legacy', 'mixed-legacy'] as const)('actual %s owner conversion preserves full raw content before deciding recipient delivery', async variant => {
    // ../0.2 f2dd8f01185784676b639cec5cf8a5ed79973301, client/encryptionKey.ts:
    // legacy Machines use the recovery secret and publish no owner envelope.
    const historicalKey = manager.secretKey;
    const ownerSecret = variant === 'dataKey' ? historicalKey : deriveAccountMachineKeyFromRecoverySecret(historicalKey);
    const historicalCodec = createMachineContentCodec({ encryptionMode: 'e2ee', encryptionKey: historicalKey, encryptionVariant: variant === 'dataKey' ? 'dataKey' : 'legacy' });
    let ownerEnvelope: string | null = variant === 'dataKey' ? encodeBase64(sealEncryptedDataKeyEnvelopeV1({ purpose: 'machine', suite: 'legacy', dataKey: historicalKey, recipientPublicKey: manager.publicKey, randomBytes: nacl.randomBytes })) : null;
    // The grant itself writes the first share record; the other computers are already shared.
    const editedMetadata = variant === 'mixed-legacy' ? { ...machineMetadata, displayName: 'Edited workstation' }
      : { ...sharedMetadata, displayName: 'Edited workstation', privateWorkspace: { token: 'retained-private-content' } };
    let metadata = historicalCodec.encodeStored(editedMetadata);
    let revision = 3;
    let converted = false;
    let deliveredKey: Uint8Array | null = null;
    const machine = () => ({ id: 'machine', installationId, metadata, metadataVersion: revision, daemonState: null, daemonStateVersion: revision,
      dataEncryptionKey: ownerEnvelope, keyBasis: { dataEncryptionKey: ownerEnvelope, metadataVersion: revision, daemonStateVersion: revision },
      access: { custodian: { accountId: ownerAccountId, displayName: 'Owner' }, role: 'manage', resourceMode: 'e2ee', accessState: 'ready' } });
    vi.mocked(axios.get).mockImplementation(async url => {
      if (String(url).endsWith('/v1/account/encryption')) return { status: 200, data: { mode: 'e2ee', updatedAt: 1 } };
      if (String(url).endsWith('/v1/machines/machine')) return { status: 200, data: { machine: machine() } };
      if (String(url).endsWith('/content-key/transition')) return { status: 200, data: { machine: machine(), accountRecipient: ownerRecipient } };
      if (!ownerEnvelope) return { status: 409, data: { kind: 'refused', code: 'encryption_material_unavailable' } };
      return { status: 200, data: { ...page, callerDataEncryptionKey: ownerEnvelope,
        recipients: [...(deliveredKey ? [] : page.recipients), ...(variant === 'mixed-legacy' ? [{ recipientAccountId: 'plain-member', teamIds: ['mixed-team'],
          contentKey: { status: 'unavailable' as const, reason: 'plain_account' as const }, contentPublicKeyFingerprint: null,
          encryptedDataKey: null, recipientContentPublicKeyFingerprint: null }] : [])],
        machineOwnerEnvelopeFingerprint: computeMachineOwnerEnvelopeFingerprintV1(decodeBase64(ownerEnvelope)),
        content: { metadata, metadataVersion: revision, daemonState: null, daemonStateVersion: revision } } };
    });
    vi.mocked(axios.post).mockImplementation(async (_url, body) => {
      const transition = body as { next: { dataEncryptionKey: string; metadata: string } };
      const raw = historicalCodec.decodeStored(metadata);
      ownerEnvelope = transition.next.dataEncryptionKey;
      metadata = transition.next.metadata;
      revision += 1;
      converted = true;
      const opened = await openMachineKey(ownerEnvelope, historicalKey);
      expect(opened).not.toEqual(historicalKey);
      expect(createMachineContentCodec({ encryptionMode: 'e2ee', encryptionKey: opened!, encryptionVariant: 'dataKey' }).decodeStored(metadata)).toEqual(raw);
      expect(raw).toMatchObject(editedMetadata);
      return { status: 200, data: { kind: 'committed', machine: machine() } };
    });
    const { token } = ownerCredentials;
    const credentials = variant === 'dataKey' ? ownerCredentials : { token, encryption: { type: 'legacy' as const, secret: historicalKey } };
    if (variant === 'mixed-legacy') {
      const channel = await createRequesterCurrentnessSocketHarness();
      channel.server.on('connection', socket => socket.on('machine-update-metadata', (write, ack) => {
        expect(write).toMatchObject({ machineId: 'machine', expectedVersion: revision, expectedDataEncryptionKey: null });
        metadata = write.metadata;
        revision += 1;
        ack({ result: 'success', version: revision, metadata });
      }));
      vi.mocked(axios.request).mockImplementation(async request => ({ status: 200, data: request.method === 'PUT'
        ? { kind: 'saved', grant: { machineId: 'machine', principal: team, level: 'view' }, readiness: 'refused', canPrepareKeys: true }
        : { malformed: true } }));
      vi.mocked(axios.patch).mockImplementation(async (_url, body) => {
        const input = body as { recipientKeyEnvelopes: { encryptedDataKey: string }[] };
        expect(input.recipientKeyEnvelopes).toHaveLength(1);
        deliveredKey = await openMachineKey(input.recipientKeyEnvelopes[0]!.encryptedDataKey, recipientSecret);
        return { status: 200, data: { appliedRecipientAccountIds: ['team-member'], skippedRecipientAccountIds: [] } };
      });
      const executor = createActionExecutor({
    readActionsSettings: (context: ActionExecutorContext) => ActionsSettingsV1Schema.parse({ v: 1, ...context.actionsSettings, approvalWaivedSurfaces: {"machines.access.grant.set": Object.keys(ActionSurfaceSchema.shape), ...context.actionsSettings?.approvalWaivedSurfaces} }), ...createAccountServerActionDeps({ token, credentials,
        serverId: 'home', serverIdentityId: homeId, serverHttpBaseUrl: params.serverHttpBaseUrl }),
      } as unknown as ActionExecutorDeps);
      try {
        expect(await executor.execute('machines.access.grant.set', { serverId: 'home', machineId: 'machine', principal: team, level: 'view' },
          { surface: 'cli', authority: 'present_user', serverId: 'home' })).toMatchObject({ ok: true, result: { kind: 'saved', readiness: 'refused', canPrepareKeys: true } });
      } finally { await channel.close(); }
      const currentKey = ownerEnvelope ? await openMachineKey(ownerEnvelope, historicalKey) : null;
      expect(deliveredKey).not.toBeNull();
      expect(deliveredKey).toEqual(currentKey);
      expect(deliveredKey).not.toEqual(historicalKey);
      expect(deliveredKey).not.toEqual(ownerSecret);
    } else {
      expect(await prepareMachineAccessKeyEnvelopes({ ...params, credentials })).toEqual({ kind: 'pending_holder' });
      expect(axios.patch).not.toHaveBeenCalled();
    }
    expect(converted).toBe(true);
  });

  it.each([
    { modeRecheckRefused: false, outcome: 'delivers the key' },
    { modeRecheckRefused: true, outcome: 'keeps the transport refusal' },
  ])('$outcome when the computer needs owner key preparation', async ({ modeRecheckRefused }) => {
    let row = { metadata: createMachineContentCodec({ encryptionMode: 'e2ee', encryptionKey: manager.secretKey, encryptionVariant: 'legacy' }).encodeStored(sharedMetadata),
      metadataVersion: 1, daemonState: null, daemonStateVersion: 1, dataEncryptionKey: null as string | null };
    const machine = () => ({ id: 'machine', installationId, managedMachineRef: null, ...row,
      keyBasis: { dataEncryptionKey: row.dataEncryptionKey, metadataVersion: row.metadataVersion, daemonStateVersion: row.daemonStateVersion },
      access: { custodian: { accountId: ownerAccountId, displayName: 'Owner' }, role: 'manage', resourceMode: 'e2ee', accessState: 'ready' } });
    let delivered = false;
    let modeReads = 0;
    vi.mocked(axios.get).mockImplementation(async url => {
      const path = new URL(String(url)).pathname;
      if (path === '/v1/account/encryption') {
        modeReads += 1;
        if (modeRecheckRefused && modeReads === 2) {
          return { status: 429, headers: { 'retry-after': '30' }, data: { error: 'rate_limited' } };
        }
        return { status: 200, data: { mode: 'e2ee', updatedAt: 1 } };
      }
      if (path === '/v1/machines/machine') return { status: 200, data: { machine: machine() } };
      if (path.endsWith('/content-key/transition')) return { status: 200, data: { machine: machine(), accountRecipient: ownerRecipient } };
      return { status: 200, data: { ...page, callerDataEncryptionKey: row.dataEncryptionKey,
        machineOwnerEnvelopeFingerprint: computeMachineOwnerEnvelopeFingerprintV1(decodeBase64(row.dataEncryptionKey!)),
        content: { metadata: row.metadata, metadataVersion: row.metadataVersion, daemonState: null, daemonStateVersion: row.daemonStateVersion },
        recipients: delivered ? [] : page.recipients } };
    });
    vi.mocked(axios.post).mockImplementation(async (_url, body) => {
      const { next } = body as { next: { dataEncryptionKey: string; metadata: string } };
      row = { ...row, dataEncryptionKey: next.dataEncryptionKey, metadata: next.metadata, metadataVersion: 2, daemonStateVersion: 2 };
      const committed = machine();
      row = { ...row, daemonStateVersion: 3 };
      return { status: 200, data: { kind: 'committed', machine: committed } };
    });
    vi.mocked(axios.patch).mockImplementation(async (_url, body) => {
      expect(body).toMatchObject({ expectedDaemonStateVersion: 3, recipientKeyEnvelopes: [{ recipientAccountId: 'team-member' }] });
      delivered = true;
      return { status: 200, data: { appliedRecipientAccountIds: ['team-member'], skippedRecipientAccountIds: [] } };
    });
    const failures: unknown[] = [];
    const result = await prepareMachineAccessKeyEnvelopes({ ...params,
      credentials: { token: ownerCredentials.token, encryption: { type: 'legacy', secret: manager.secretKey } },
      onRequestFailure: (error: unknown) => { failures.push(error); return true; },
    });
    if (modeRecheckRefused) {
      expect(failures.map(error => classifyServerEndpointError(error))).toEqual([
        expect.objectContaining({ statusCode: 429, retryAfterMs: 30_000 }),
      ]);
      expect(row.dataEncryptionKey).toBeNull();
      expect(delivered).toBe(false);
      return;
    }
    expect(result).toEqual({ kind: 'prepared' });
    expect(delivered).toBe(true);
  });

  it('the App of the owner uses the same current worklist and real recipient crypto', async () => {
    let committed = false;
    expect(await prepareCurrentMachineDataKeyEnvelopes({ serverId: 'home', homeId, machineId: 'machine',
      shareOwner: { accountId: ownerAccountId, contentRoot },
      isHostScopeCurrent: () => true,
      resolveTransferableMachineDataKey: async () => dataKey,
      transport: {
        fetchPage: async () => ({ ...page, recipients: committed ? [] : page.recipients }),
        patchPage: async request => {
          expect(await openMachineKey(request.recipientKeyEnvelopes[0]!.encryptedDataKey, recipientSecret)).toEqual(dataKey);
          committed = true;
          return { appliedRecipientAccountIds: ['team-member'], skippedRecipientAccountIds: [] };
        },
      },
    })).toEqual({ kind: 'prepared' });
    expect(committed).toBe(true);
  });
});
