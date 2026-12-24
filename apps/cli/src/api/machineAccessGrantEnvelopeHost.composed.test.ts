import type { ActionExecutorContext } from '@happier-dev/protocol/actions/actionExecutor';
import { ActionSurfaceSchema } from '@happier-dev/protocol/actions/metadata';
import { ActionsSettingsV1Schema } from '@happier-dev/protocol/actions/actionSettings';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import axios from 'axios';
import nacl from 'tweetnacl';
import { decodeBase64, encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { sealEncryptedDataKeyEnvelopeV1, openEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { signAccountContentKeyBindingV1 } from '@happier-dev/protocol/crypto/accountContentKeyBindingV1';
import { computeContentPublicKeyFingerprint } from '@happier-dev/protocol/machines/identity/contentPublicKeyFingerprint';
import { computeMachineOwnerEnvelopeFingerprintV1 } from '@happier-dev/protocol/machines/machineOwnerEnvelopeFingerprintV1';
import type { MachineAccessRecipientCensusResponseV1 } from '@happier-dev/protocol/machines/machineAccessV1';
import { createFirstAccountPqEnrollmentFromRecoverySecretV1 } from '@happier-dev/protocol/crypto/accountPqEnrollment';
import { createAccountPqCurrentBindingSigningInput } from '@happier-dev/protocol/crypto/accountPqCurrentBinding';
import { deriveAccountContentRootV2 } from '@happier-dev/protocol/crypto/keyDerivation';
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

const dataKey = new Uint8Array(32).fill(19);
const manager = nacl.box.keyPair();
const recipient = nacl.box.keyPair();
const signing = nacl.sign.keyPair();
const callerDataEncryptionKey = encodeBase64(sealEncryptedDataKeyEnvelopeV1({ purpose: 'machine', suite: 'legacy', dataKey, recipientPublicKey: manager.publicKey, randomBytes: nacl.randomBytes }));
const recipientFingerprint = computeContentPublicKeyFingerprint(recipient.publicKey);
const page: MachineAccessRecipientCensusResponseV1 = {
  machineId: 'machine', custodianAccountId: 'offline-custodian', encryptionMode: 'e2ee',
  machineOwnerEnvelopeFingerprint: computeMachineOwnerEnvelopeFingerprintV1(decodeBase64(callerDataEncryptionKey)), callerDataEncryptionKey,
  nextCursor: null,
  content: { metadata: createMachineContentCodec({ encryptionMode: 'e2ee', encryptionKey: dataKey, encryptionVariant: 'dataKey' }).encodeStored({
    host: 'host', platform: 'linux', happyCliVersion: '0.3', homeDir: '/home/owner', happyHomeDir: '/home/owner/.happier',
  }), metadataVersion: 3, daemonState: null, daemonStateVersion: 4 },
  recipients: [{ recipientAccountId: 'team-member', contentKey: {
    status: 'available', accountSigningPublicKey: Buffer.from(signing.publicKey).toString('hex'),
    contentPublicKey: encodeBase64(recipient.publicKey), contentPublicKeySignature: encodeBase64(signAccountContentKeyBindingV1({ accountSigningSecretKey: signing.secretKey, contentPublicKey: recipient.publicKey })),
  }, contentPublicKeyFingerprint: recipientFingerprint, encryptedDataKey: null, recipientContentPublicKeyFingerprint: null }],
};
const params = { credentials: { token: 'manager-token', encryption: null }, serverHttpBaseUrl: 'https://home.test', serverId: 'home', machineId: 'machine' };

describe('trusted Machine key envelope continuation', () => {
  beforeEach(() => vi.clearAllMocks());

  it('delivers a current Machine key from Manage custody using the authenticated HTTP worklist', async () => {
    vi.mocked(axios.get).mockResolvedValueOnce({ status: 200, data: page }).mockResolvedValue({ status: 200, data: { ...page, recipients: [] } });
    vi.mocked(axios.patch).mockResolvedValue({ status: 200, data: { appliedRecipientAccountIds: ['team-member'], skippedRecipientAccountIds: [] } });
    expect(await prepareMachineAccessKeyEnvelopes({ ...params, resolveTransferableMachineDataKey: async current =>
      openEncryptedDataKeyEnvelopeV1({ envelope: decodeBase64(current.callerDataEncryptionKey!), recipientSecretKeyOrSeed: manager.secretKey }),
    })).toEqual({ kind: 'prepared' });
    const request = vi.mocked(axios.patch).mock.calls[0]![1] as { recipientKeyEnvelopes: { encryptedDataKey: string }[]; expectedCallerDataEncryptionKey: string };
    expect(request.expectedCallerDataEncryptionKey).toBe(callerDataEncryptionKey);
    expect(openEncryptedDataKeyEnvelopeV1({ envelope: decodeBase64(request.recipientKeyEnvelopes[0]!.encryptedDataKey), recipientSecretKeyOrSeed: recipient.secretKey })).toEqual(dataKey);
  });

  it('refuses stale recipient bindings returned by the commit owner', async () => {
    vi.mocked(axios.get).mockResolvedValue({ status: 200, data: page });
    vi.mocked(axios.patch).mockResolvedValue({ status: 409, data: { kind: 'refused', code: 'recipient_binding_changed' } });
    expect(await prepareMachineAccessKeyEnvelopes({ ...params, resolveTransferableMachineDataKey: async () => dataKey })).toEqual({ kind: 'unavailable', code: 'recipient_binding_changed' });
  });

  it('a current foreign Manage holder opens only its delivered recipient tuple', async () => {
    let delivered = false;
    vi.mocked(axios.get).mockImplementation(async url => String(url).endsWith('/v1/machines/machine')
      ? { status: 200, data: { machine: { id: 'machine', ...page.content, dataEncryptionKey: callerDataEncryptionKey,
        access: { custodian: { accountId: 'offline-custodian', displayName: 'Owner' }, role: 'manage', resourceMode: 'e2ee', accessState: 'ready' } } } }
      : { status: 200, data: { ...page, recipients: delivered ? [] : page.recipients } });
    vi.mocked(axios.patch).mockImplementation(async () => {
      delivered = true;
      return { status: 200, data: { appliedRecipientAccountIds: ['team-member'], skippedRecipientAccountIds: [] } };
    });
    const token = `header.${Buffer.from(JSON.stringify({ sub: 'manager-account' })).toString('base64url')}.signature`;
    expect(await prepareMachineAccessKeyEnvelopes({ ...params, credentials: { token,
      encryption: { type: 'dataKey', publicKey: manager.publicKey, machineKey: manager.secretKey },
    } })).toEqual({ kind: 'prepared' });
    const body = vi.mocked(axios.patch).mock.calls[0]![1] as { recipientKeyEnvelopes: { encryptedDataKey: string }[] };
    expect(openEncryptedDataKeyEnvelopeV1({ envelope: decodeBase64(body.recipientKeyEnvelopes[0]!.encryptedDataKey), recipientSecretKeyOrSeed: recipient.secretKey })).toEqual(dataKey);
    expect(axios.post).not.toHaveBeenCalled();
  });

  it('does not turn a readable owner envelope into transferability authority', async () => {
    vi.mocked(axios.get).mockResolvedValue({ status: 200, data: page });
    expect(await prepareMachineAccessKeyEnvelopes(params)).toEqual({ kind: 'pending_holder' });
    expect(axios.patch).not.toHaveBeenCalled();
  });

  it('keeps Plain permission-only and uses signed request authority without client Account material', async () => {
    vi.mocked(axios.get).mockImplementation(async (_url, options) =>
      options?.headers?.['X-Action-Authority'] === 'signed' && options.headers.Authorization === undefined
        ? { status: 200, data: { ...page, encryptionMode: 'plain', callerDataEncryptionKey: null, recipients: [] } }
        : { status: 403, data: { error: 'credential_scope_denied' } });
    const requestHeaders = vi.fn(async () => ({ 'X-Action-Authority': 'signed' }));
    expect(await prepareMachineAccessKeyEnvelopes({ ...params, requestHeaders })).toEqual({ kind: 'prepared' });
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

  it('refuses a changed owner/caller/content tuple on the final worklist recheck', async () => {
    vi.mocked(axios.get).mockResolvedValueOnce({ status: 200, data: page })
      .mockResolvedValue({ status: 200, data: { ...page, content: { ...page.content, metadataVersion: 4 }, recipients: [] } });
    vi.mocked(axios.patch).mockResolvedValue({ status: 200, data: { appliedRecipientAccountIds: ['team-member'], skippedRecipientAccountIds: [] } });
    expect(await prepareMachineAccessKeyEnvelopes({ ...params, resolveTransferableMachineDataKey: async () => dataKey }))
      .toEqual({ kind: 'unavailable', code: 'machine_key_changed' });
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
    expect(openEncryptedDataKeyEnvelopeV1({ envelope: decodeBase64(body.recipientKeyEnvelopes[0]!.encryptedDataKey), recipientSecretKeyOrSeed: recipient.secretKey })).toEqual(dataKey);
  });

  it('keeps independently keyed retained unsafe ciphertext pending without an envelope PATCH', async () => {
    const unsafeMetadata = createMachineContentCodec({ encryptionMode: 'e2ee', encryptionKey: dataKey, encryptionVariant: 'dataKey' }).encodeStored({
      host: 'host', platform: 'linux', happyCliVersion: '0.3', homeDir: '/home/owner', happyHomeDir: '/home/owner/.happier',
      privateWorkspace: { projectPath: '/private/project', token: 'retained-private-content' },
    });
    vi.mocked(axios.get).mockResolvedValue({ status: 200, data: { ...page, content: { ...page.content, metadata: unsafeMetadata } } });
    expect(await prepareMachineAccessKeyEnvelopes({ ...params, resolveTransferableMachineDataKey: async () => dataKey }))
      .toEqual({ kind: 'pending_holder' });
    expect(axios.patch).not.toHaveBeenCalled();
  });

  it('custodian preparation uses the captured Home transport and refetches the exact prepared basis', async () => {
    let delivered = false;
    const token = `header.${Buffer.from(JSON.stringify({ sub: 'offline-custodian' })).toString('base64url')}.signature`;
    vi.mocked(axios.get).mockImplementation(async url => {
      if (String(url).endsWith('/v1/account/encryption/currentness')) return { status: 200, data: {
        mode: 'e2ee', version: 1, updatedAt: 1, signingKeyFingerprint: 'signing', contentKeyFingerprint: 'content',
      } };
      if (String(url).endsWith('/v1/account/encryption')) return { status: 200, data: { mode: 'e2ee', updatedAt: 1 } };
      if (String(url).endsWith('/v1/machines/machine')) return { status: 200, data: { machine: {
        id: 'machine', ...page.content, dataEncryptionKey: callerDataEncryptionKey,
        keyBasis: { dataEncryptionKey: callerDataEncryptionKey, metadataVersion: 3, daemonStateVersion: 4 },
        access: { custodian: { accountId: 'offline-custodian', displayName: 'Owner' }, role: 'manage', resourceMode: 'e2ee', accessState: 'ready' },
      } } };
      return { status: 200, data: { ...page, recipients: delivered ? [] : page.recipients } };
    });
    vi.mocked(axios.patch).mockImplementation(async () => {
      delivered = true;
      return { status: 200, data: { appliedRecipientAccountIds: ['team-member'], skippedRecipientAccountIds: [] } };
    });
    const credentials = { token, encryption: { type: 'dataKey' as const, publicKey: manager.publicKey, machineKey: manager.secretKey } };
    const owner = await ApiClient.create(credentials);
    const prepared = await owner.prepareMachineContentKey('machine', { request: async request =>
      axios.get<unknown>(`https://home.test${request.path}`, { headers: { 'X-Action-Authority': 'signed' } }),
    });
    expect(prepared.encryptionKey).toEqual(dataKey);
    const channel = await createRequesterCurrentnessSocketHarness();
    const observation = acquireRequesterAccountEncryptionCurrentness({ token, accountId: 'offline-custodian', serverBaseUrl: 'https://home.test' });
    try {
      await observation.read();
      const initial = vi.mocked(axios.get).mock.calls.filter(([url]) => String(url).endsWith('/v1/account/encryption')).length;
      vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
      for (let tick = 0; tick < 3; tick++) {
        await vi.advanceTimersByTimeAsync(200_000);
        const result = await prepareMachineAccessKeyEnvelopes({ ...params, credentials, requestHeaders: async () => ({ 'X-Action-Authority': 'signed' }) });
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
      expect(await prepareMachineAccessKeyEnvelopes({ ...params, credentials })).toEqual({ kind: 'prepared' });
      expect(await prepareMachineAccessKeyEnvelopes({ ...params, credentials,
        isCredentialCurrent: () => false })).toEqual({ kind: 'unavailable', code: 'machine_key_changed' });
      expect(await prepareMachineAccessKeyEnvelopes({ ...params, credentials,
        signal: AbortSignal.abort() })).toEqual({ kind: 'unavailable', code: 'machine_key_changed' });
    } finally { vi.useRealTimers(); await observation.dispose(); await channel.close(); }
    expect(axios.post).not.toHaveBeenCalled();
  });

  it.each(['dataKey', 'legacy', 'mixed-legacy'] as const)('actual %s owner conversion preserves full raw content before deciding recipient delivery', async variant => {
    // ../0.2 f2dd8f01185784676b639cec5cf8a5ed79973301, client/encryptionKey.ts:
    // legacy Machines use the recovery secret and publish no owner envelope.
    const historicalKey = manager.secretKey;
    const ownerSecret = variant === 'dataKey' ? historicalKey : deriveAccountMachineKeyFromRecoverySecret(historicalKey);
    const ownerPublic = nacl.box.keyPair.fromSecretKey(ownerSecret).publicKey;
    const historicalCodec = createMachineContentCodec({ encryptionMode: 'e2ee', encryptionKey: historicalKey, encryptionVariant: variant === 'dataKey' ? 'dataKey' : 'legacy' });
    let ownerEnvelope: string | null = variant === 'dataKey' ? encodeBase64(sealEncryptedDataKeyEnvelopeV1({ purpose: 'machine', suite: 'legacy', dataKey: historicalKey, recipientPublicKey: ownerPublic, randomBytes: nacl.randomBytes })) : null;
    const editedMetadata = { host: 'host', platform: 'linux', happyCliVersion: '0.3', homeDir: '/home/owner', happyHomeDir: '/home/owner/.happier', displayName: 'Edited workstation',
      ...(variant === 'mixed-legacy' ? {} : { privateWorkspace: { token: 'retained-private-content' } }) };
    let metadata = historicalCodec.encodeStored(editedMetadata);
    let revision = 3;
    let converted = false;
    let deliveredKey: Uint8Array | null = null;
    const machine = () => ({ id: 'machine', metadata, metadataVersion: revision, daemonState: null, daemonStateVersion: revision,
      dataEncryptionKey: ownerEnvelope, keyBasis: { dataEncryptionKey: ownerEnvelope, metadataVersion: revision, daemonStateVersion: revision },
      access: { custodian: { accountId: 'offline-custodian', displayName: 'Owner' }, role: 'manage', resourceMode: 'e2ee', accessState: 'ready' } });
    vi.mocked(axios.get).mockImplementation(async url => {
      if (String(url).endsWith('/v1/account/encryption')) return { status: 200, data: { mode: 'e2ee', updatedAt: 1 } };
      if (String(url).endsWith('/v1/machines/machine')) return { status: 200, data: { machine: machine() } };
      if (!ownerEnvelope) return { status: 409, data: { kind: 'refused', code: 'encryption_material_unavailable' } };
      return { status: 200, data: { ...page, callerDataEncryptionKey: ownerEnvelope,
        recipients: [...(deliveredKey ? [] : page.recipients), ...(variant === 'mixed-legacy' ? [{ recipientAccountId: 'plain-member',
          contentKey: { status: 'unavailable' as const, reason: 'plain_account' as const }, contentPublicKeyFingerprint: null,
          encryptedDataKey: null, recipientContentPublicKeyFingerprint: null }] : [])],
        machineOwnerEnvelopeFingerprint: computeMachineOwnerEnvelopeFingerprintV1(decodeBase64(ownerEnvelope)),
        content: { metadata, metadataVersion: revision, daemonState: null, daemonStateVersion: revision } } };
    });
    vi.mocked(axios.post).mockImplementation(async (_url, body) => {
      const transition = body as { next: { dataEncryptionKey: string; metadata: string } };
      ownerEnvelope = transition.next.dataEncryptionKey;
      metadata = transition.next.metadata;
      revision += 1;
      converted = true;
      const opened = openEncryptedDataKeyEnvelopeV1({ envelope: decodeBase64(ownerEnvelope), recipientSecretKeyOrSeed: ownerSecret });
      expect(opened).not.toEqual(historicalKey);
      expect(createMachineContentCodec({ encryptionMode: 'e2ee', encryptionKey: opened!, encryptionVariant: 'dataKey' }).decodeStored(metadata)).toEqual(editedMetadata);
      return { status: 200, data: { kind: 'committed', machine: machine() } };
    });
    const token = `header.${Buffer.from(JSON.stringify({ sub: 'offline-custodian' })).toString('base64url')}.signature`;
    const credentials = { token,
      encryption: variant !== 'dataKey' ? { type: 'legacy' as const, secret: historicalKey }
        : { type: 'dataKey' as const, publicKey: ownerPublic, machineKey: ownerSecret },
    };
    if (variant === 'mixed-legacy') {
      const principal = { kind: 'team', teamId: 'mixed-team' } as const;
      vi.mocked(axios.request).mockImplementation(async request => ({ status: 200, data: request.method === 'PUT'
        ? { kind: 'saved', grant: { machineId: 'machine', principal, level: 'view' }, readiness: 'refused', canPrepareKeys: true }
        : { malformed: true } }));
      vi.mocked(axios.patch).mockImplementation(async (_url, body) => {
        const input = body as { recipientKeyEnvelopes: { encryptedDataKey: string }[] };
        deliveredKey = openEncryptedDataKeyEnvelopeV1({ envelope: decodeBase64(input.recipientKeyEnvelopes[0]!.encryptedDataKey), recipientSecretKeyOrSeed: recipient.secretKey });
        return { status: 200, data: { appliedRecipientAccountIds: ['team-member'], skippedRecipientAccountIds: [] } };
      });
      const executor = createActionExecutor({
    readActionsSettings: (context: ActionExecutorContext) => ActionsSettingsV1Schema.parse({ v: 1, ...context.actionsSettings, approvalWaivedSurfaces: {"machines.access.grant.set": Object.keys(ActionSurfaceSchema.shape), ...context.actionsSettings?.approvalWaivedSurfaces} }), ...createAccountServerActionDeps({ token, credentials,
        serverId: 'home', serverHttpBaseUrl: params.serverHttpBaseUrl }),
      } as unknown as ActionExecutorDeps);
      expect(await executor.execute('machines.access.grant.set', { serverId: 'home', machineId: 'machine', principal, level: 'view' },
        { surface: 'cli', authority: 'present_user', serverId: 'home' })).toMatchObject({ ok: true, result: { kind: 'saved', readiness: 'refused', canPrepareKeys: true } });
      const currentKey = ownerEnvelope ? openEncryptedDataKeyEnvelopeV1({ envelope: decodeBase64(ownerEnvelope), recipientSecretKeyOrSeed: ownerSecret }) : null;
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

  it('delivers the key when the computer reported its state after the owner opened it', async () => {
    const homeId = 'srv_home';
    const recoverySecret = nacl.randomBytes(32);
    const token = `header.${Buffer.from(JSON.stringify({ sub: 'offline-custodian' })).toString('base64url')}.signature`;
    const enroll = async (accountId: string, secret: Uint8Array) => {
      const proof = await createFirstAccountPqEnrollmentFromRecoverySecretV1({ accountId, homeId, recoverySecret: secret, randomBytes: nacl.randomBytes });
      return { signedXWingRecipient: proof, recipientEd25519Pk: proof.binding.ed25519Pk };
    };
    let published: Record<string, unknown> = { host: 'host', platform: 'linux', happyCliVersion: '0.3', homeDir: '/home/owner', happyHomeDir: '/home/owner/.happier' };
    expect(await updateMachineOwnerShareStatementV1({ contentRoot: deriveAccountContentRootV2(recoverySecret), randomBytes: nacl.randomBytes,
      identity: { homeId, accountId: 'offline-custodian', machineId: 'machine', installationId: 'installation' },
      change: { principal: { kind: 'account', accountId: 'guest' }, role: 'use' }, port: {
        read: async () => ({ status: 'ready', metadata: published, metadataVersion: 0 }),
        compareAndSwap: async write => { published = write.metadata; return { status: 'applied', metadata: published, metadataVersion: 1 }; },
      } })).toBe('applied');
    const owner = await enroll('offline-custodian', recoverySecret);
    const guest = await enroll('guest', nacl.randomBytes(32));
    let row = { metadata: createMachineContentCodec({ encryptionMode: 'e2ee', encryptionKey: recoverySecret, encryptionVariant: 'legacy' }).encodeStored(published),
      metadataVersion: 1, daemonState: null, daemonStateVersion: 1, dataEncryptionKey: null as string | null };
    const machine = () => ({ id: 'machine', managedMachineRef: null, ...row,
      keyBasis: { dataEncryptionKey: row.dataEncryptionKey, metadataVersion: row.metadataVersion, daemonStateVersion: row.daemonStateVersion },
      access: { custodian: { accountId: 'offline-custodian', displayName: 'Owner' }, role: 'manage', resourceMode: 'e2ee', accessState: 'ready' } });
    let delivered = false;
    vi.mocked(axios.get).mockImplementation(async url => {
      const path = new URL(String(url)).pathname;
      if (path === '/v1/account/encryption') return { status: 200, data: { mode: 'e2ee', updatedAt: 1 } };
      if (path === '/v1/machines/machine') return { status: 200, data: { machine: machine() } };
      if (path.endsWith('/content-key/transition')) return { status: 200, data: { machine: machine(), accountRecipient: owner } };
      return { status: 200, data: { ...page, installationId: 'installation', callerDataEncryptionKey: row.dataEncryptionKey,
        machineOwnerEnvelopeFingerprint: computeMachineOwnerEnvelopeFingerprintV1(decodeBase64(row.dataEncryptionKey!)),
        content: { metadata: row.metadata, metadataVersion: row.metadataVersion, daemonState: null, daemonStateVersion: row.daemonStateVersion },
        recipients: delivered ? [] : [{ recipientAccountId: 'guest', ...guest, contentKey: { status: 'unavailable', reason: 'encryption_setup_required' },
          contentPublicKeyFingerprint: computeContentPublicKeyFingerprint(createAccountPqCurrentBindingSigningInput(guest.signedXWingRecipient.binding)),
          encryptedDataKey: null, recipientContentPublicKeyFingerprint: null }] } };
    });
    vi.mocked(axios.post).mockImplementation(async (_url, body) => {
      const { next } = body as { next: { dataEncryptionKey: string; metadata: string } };
      row = { ...row, dataEncryptionKey: next.dataEncryptionKey, metadata: next.metadata, metadataVersion: 2, daemonStateVersion: 2 };
      const committed = machine();
      row = { ...row, daemonStateVersion: 3 };
      return { status: 200, data: { kind: 'committed', machine: committed } };
    });
    vi.mocked(axios.patch).mockImplementation(async (_url, body) => {
      expect(body).toMatchObject({ expectedDaemonStateVersion: 3, recipientKeyEnvelopes: [{ recipientAccountId: 'guest' }] });
      delivered = true;
      return { status: 200, data: { appliedRecipientAccountIds: ['guest'], skippedRecipientAccountIds: [] } };
    });
    expect(await prepareMachineAccessKeyEnvelopes({ ...params, serverIdentityId: homeId,
      credentials: { token, encryption: { type: 'legacy', secret: recoverySecret } } })).toEqual({ kind: 'prepared' });
    expect(delivered).toBe(true);
  });

  it('the UI holder uses the same current worklist and real recipient crypto', async () => {
    let committed = false;
    expect(await prepareCurrentMachineDataKeyEnvelopes({ serverId: 'home', machineId: 'machine',
      isHostScopeCurrent: () => true,
      resolveTransferableMachineDataKey: async () => dataKey,
      transport: {
        fetchPage: async () => ({ ...page, recipients: committed ? [] : page.recipients }),
        patchPage: async request => {
          expect(openEncryptedDataKeyEnvelopeV1({ envelope: decodeBase64(request.recipientKeyEnvelopes[0]!.encryptedDataKey), recipientSecretKeyOrSeed: recipient.secretKey })).toEqual(dataKey);
          committed = true;
          return { appliedRecipientAccountIds: ['team-member'], skippedRecipientAccountIds: [] };
        },
      },
    })).toEqual({ kind: 'prepared' });
    expect(committed).toBe(true);
  });
});
