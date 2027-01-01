import { deriveAccountContentRootV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { createArtifactOwnerRecipientFixture } from './artifacts/accountArtifactStore.testkit';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import axios from 'axios';
import tweetnacl from 'tweetnacl';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { openEncryptedDataKeyEnvelopeV1, sealEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { createAccountRecoveryRotationPossessionSigningInputV1 } from '@happier-dev/protocol/auth/accountRecoveryRotation';
import { deriveAccountMlDsa65PublicKey, signAccountMlDsa65 } from '@happier-dev/protocol/crypto/accountMlDsa65';
import { createXWingDraft11Recipient, loadXWingDraft11 } from '@happier-dev/protocol/crypto/xWingDraft11';
import { deriveAccountXWingSeedV1 } from '@happier-dev/protocol/crypto/keyDerivation';
import { computeContentPublicKeyFingerprint } from '@happier-dev/protocol/machines/identity/contentPublicKeyFingerprint';
import { nameSessionInOwnerMetadataV1, sealSessionOwnerMetadataEnvelopeV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataEnvelopesV1';
import { createSessionOwnerMetadataV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';

import { decodeBase64, decrypt, encodeBase64, encrypt, getRandomBytes } from './encryption';
import { materializeSessionPublicLinkCreateBody } from './sessionPublicLinkEnvelopeHost';
import { materializeSessionAccessGrantEnvelope, prepareSessionRecipientEnvelopes, updateSessionShareStatement } from './sessionAccessGrantEnvelopeHost';

const homeUrl = 'https://share-home.test';
const homeIdentity = 'srv_share_home';
const contentRoot = new Uint8Array(32).fill(45);
const sessionKey = new Uint8Array(32).fill(71);
const holder = tweetnacl.box.keyPair();
const credentials = { token: 'token', encryption: { type: 'dataKey' as const, publicKey: holder.publicKey, machineKey: holder.secretKey, contentRoot } };
const teamGrant = { sessionId: 'shared-session', subject: { kind: 'team', teamId: 'team-1' }, accessLevel: 'view', canApprovePermissions: false };
const directGrant = { sessionId: 'shared-session', subject: { kind: 'account', accountId: 'recipient' }, accessLevel: 'view', canApprovePermissions: false };
const recipientSigning = tweetnacl.sign.keyPair();
/** Another resource's key (a Saved Secret, Workflow or Machine) the Home can name as this Session's. */
const foreignResourceKey = new Uint8Array(32).fill(0x5a);
const unrelatedCiphertext = encodeBase64(encrypt(new Uint8Array(32).fill(1), 'dataKey', { v: 1 }));

/** The Home's HTTP surface is the boundary; the metadata tuple owner stays real beneath it. */
function serveSession(overrides: Readonly<{
  encryptionMode?: 'e2ee' | 'plain'; envelopeRecipient?: Uint8Array; patchStatus?: number;
  /** The key the Home names in the caller's envelope, and the metadata it serves with it. */
  servedKey?: Uint8Array; metadata?: string; metadataLayoutVersion?: 0 | 1 | null; protectedEnvelope?: Uint8Array;
  namedOwnerKey?: Uint8Array;
  ownerRecord?: 'missing' | 'unreadable';
  effectiveAccess?: unknown;
}> = {}) {
  const opened = createSessionOwnerMetadataV1({ metadata: { path: '/work', host: 'holder' } });
  if (!opened.ok) throw new Error('Expected owner metadata fixture');
  const metadataLayoutVersion = overrides.metadataLayoutVersion === null ? undefined : overrides.metadataLayoutVersion ?? 1;
  const session = { id: 'shared-session', seq: 1, createdAt: 1, updatedAt: 1, active: true, activeAt: 1,
    encryptionMode: overrides.encryptionMode ?? 'e2ee',
    ...(metadataLayoutVersion === undefined ? {} : { metadataLayoutVersion }), metadataVersion: 1,
    ...(overrides.effectiveAccess ? { effectiveAccess: overrides.effectiveAccess } : {}),
    share: overrides.ownerRecord === 'missing' ? { accessLevel: 'edit', canApprovePermissions: false } : null,
    metadata: overrides.metadata ?? encodeBase64(encrypt(sessionKey, 'dataKey', { v: 1 })), agentState: null, agentStateVersion: 0,
    // Layout-0 and shared-recipient rows omit the owner field.
    ...(metadataLayoutVersion === 1 && overrides.ownerRecord !== 'missing' ? { ownerMetadata: sealSessionOwnerMetadataEnvelopeV1({
      writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
      material: { type: 'dataKey', machineKey: overrides.ownerRecord === 'unreadable' ? foreignResourceKey : holder.secretKey },
      ownerMetadata: { ...opened.ownerMetadata, ...(overrides.namedOwnerKey
        ? nameSessionInOwnerMetadataV1('shared-session', overrides.namedOwnerKey) : {}) },
      randomBytes: getRandomBytes }) } : {}),
    dataEncryptionKey: encodeBase64(overrides.protectedEnvelope ?? sealEncryptedDataKeyEnvelopeV1({
      purpose: 'session', suite: 'legacy',
      dataKey: overrides.servedKey ?? sessionKey, recipientPublicKey: overrides.envelopeRecipient ?? holder.publicKey,
      randomBytes: getRandomBytes,
    })) };
  vi.spyOn(axios, 'get').mockImplementation(async (url: string) => {
    const { pathname } = new URL(url);
    if (pathname === '/v2/sessions/shared-session') return { status: 200, data: { session } };
    if (pathname === '/v1/account/encryption/currentness') return { status: 200, data: {
      mode: 'e2ee', version: 1, settingsVersion: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 } };
    return { status: 404, data: {} };
  });
  vi.spyOn(axios, 'post').mockResolvedValue({ status: 200, data: {
    kind: 'unavailable', recipientAccountId: 'recipient', reason: 'encryption_setup_required',
  } });
  return vi.spyOn(axios, 'patch').mockImplementation(async () => ({
    status: overrides.patchStatus ?? 200,
    data: { success: true, metadataLayoutVersion: 1, sharedMetadata: { version: 2 }, agentState: { version: 0 } },
  }));
}

const materializeTeamGrant = () => materializeSessionAccessGrantEnvelope({
  token: 'token', credentials, serverHttpBaseUrl: homeUrl, input: teamGrant,
});
const materializeDirectGrant = () => materializeSessionAccessGrantEnvelope({
  token: 'token', credentials, serverHttpBaseUrl: homeUrl, serverIdentityId: homeIdentity, input: directGrant,
});
const openedStatement = (patch: ReturnType<typeof serveSession>) => {
  const body = patch.mock.calls.at(-1)![1] as Readonly<{ sharedMetadata: Readonly<{ ciphertext: string }> }>;
  return (decrypt(sessionKey, 'dataKey', decodeBase64(body.sharedMetadata.ciphertext)) as { teamShareStatementV1?: unknown }).teamShareStatementV1;
};

describe('materializeSessionAccessGrantEnvelope direct grant key binding', () => {
  afterEach(() => { vi.restoreAllMocks(); });

  it('names the person in the Session\'s share statement, then seals its key to them', async () => {
    const accountSecret = new Uint8Array(32).fill(52);
    const recipient = await createArtifactOwnerRecipientFixture({ homeId: homeIdentity, accountId: 'recipient', accountSecret });
    const recipientKey = await createXWingDraft11Recipient(deriveAccountXWingSeedV1(deriveAccountContentRootV2(accountSecret)));
    const patch = serveSession();
    vi.mocked(axios.post).mockResolvedValue({ status: 200, data: {
      kind: 'other', recipientAccountId: 'recipient',
      recipientEd25519Pk: recipient.recipientEd25519Pk, pqEnrollment: recipient.signedXWingRecipient,
    } });
    const result = await materializeDirectGrant();
    expect(openedStatement(patch)).toEqual({ v: 1, teamIds: [], accountIds: ['recipient'] });
    expect(result.retainedEnvelopeFallback).toBe(false);
    const envelope = result.input.accountEnvelopeInput;
    if (!envelope) throw new Error('Expected the direct recipient envelope');
    expect(openEncryptedDataKeyEnvelopeV1({
      envelope: decodeBase64(envelope.encryptedDataKey), recipient: recipientKey, kem: await loadXWingDraft11(), purpose: 'session',
    })).toEqual(sessionKey);
  });

  it.each(['owner', 'manager', 'foreign Home', 'legacy owner'] as const)('uses the exact rotated recipient proof for a grant from %s', async role => {
    const kem = await loadXWingDraft11();
    const protectedEnvelope = role === 'legacy owner' ? undefined : role === 'manager'
      ? sealEncryptedDataKeyEnvelopeV1({
        suite: 'other', purpose: 'session', dataKey: sessionKey, kem, randomBytes: getRandomBytes,
        recipientPublicKey: (await createXWingDraft11Recipient(deriveAccountXWingSeedV1(contentRoot))).publicKey,
      })
      : sealEncryptedDataKeyEnvelopeV1({
        suite: 'self', purpose: 'session', contentRoot, dataKey: sessionKey, randomBytes: getRandomBytes,
      });
    serveSession({ protectedEnvelope, namedOwnerKey: role === 'owner' || role === 'foreign Home' ? sessionKey : undefined });
    const rotated = await createXWingDraft11Recipient(new Uint8Array(32).fill(63));
    const signingSeed = new Uint8Array(32).fill(64);
    const binding = {
      v: 2 as const, homeId: role === 'foreign Home' ? 'srv_foreign_home' : homeIdentity, accountId: 'recipient',
      ed25519Pk: encodeBase64(recipientSigning.publicKey, 'base64url'),
      mlDsa65Pk: encodeBase64(await deriveAccountMlDsa65PublicKey(signingSeed), 'base64url'),
      xWingDraft11Pk: encodeBase64(rotated.publicKey, 'base64url'),
      previousBindingDigest: encodeBase64(new Uint8Array(32).fill(65), 'base64url'),
      historyDigest: encodeBase64(new Uint8Array(32).fill(66), 'base64url'),
      expectedPasswordRevision: null, passwordEnvelopeDigest: null,
    };
    const signingInput = createAccountRecoveryRotationPossessionSigningInputV1(binding);
    const pqEnrollment = {
      binding,
      possessionSignature: encodeBase64(await signAccountMlDsa65(signingInput, signingSeed, getRandomBytes), 'base64url'),
    };
    const post = vi.spyOn(axios, 'post').mockResolvedValue({
      status: 200, data: { kind: 'other',
        recipientAccountId: 'recipient', recipientEd25519Pk: binding.ed25519Pk, pqEnrollment },
    });

    const grant = materializeDirectGrant();
    if (role === 'foreign Home') {
      await expect(grant).rejects.toMatchObject({ code: 'session_access_invalid_recipient_envelope' });
      return;
    }
    const result = await grant;
    expect(post).toHaveBeenCalledWith(`${homeUrl}/v2/sessions/access-grants/list`, {
      sessionId: 'shared-session', recipientAccountId: 'recipient', prepareRecipientEnvelope: true,
    }, expect.any(Object));
    const envelope = result.input.accountEnvelopeInput;
    if (!envelope || !('recipientContentPublicKeyFingerprint' in envelope)) {
      throw new Error('Expected the protected recipient envelope and its binding fingerprint');
    }
    expect(envelope.recipientContentPublicKeyFingerprint).toBe(computeContentPublicKeyFingerprint(signingInput));
    expect(openEncryptedDataKeyEnvelopeV1({
      envelope: decodeBase64(envelope.encryptedDataKey), recipient: rotated, kem, purpose: 'session',
    })).toEqual(sessionKey);
  });

  it('does not fall back to the predecessor key when Home refuses protected preparation', async () => {
    serveSession({ namedOwnerKey: sessionKey, protectedEnvelope: sealEncryptedDataKeyEnvelopeV1({
      suite: 'self', purpose: 'session', contentRoot, dataKey: sessionKey, randomBytes: getRandomBytes,
    }) });
    vi.spyOn(axios, 'post').mockResolvedValue({ status: 409, data: { error: 'recipient_key_unavailable' } });
    await expect(materializeDirectGrant()).rejects.toMatchObject({ code: 'recipient_key_unavailable' });
  });

  it.each([
    ['another resource\'s key with metadata it cannot open', { servedKey: foreignResourceKey, metadata: unrelatedCiphertext }],
    ['another resource\'s key with its own non-Session content', { servedKey: foreignResourceKey,
      metadata: encodeBase64(encrypt(foreignResourceKey, 'dataKey', { host: 'alice', platform: 'linux' })) }],
    ['the Session key under the legacy layout, which proves nothing', { metadataLayoutVersion: 0 as const }],
  ])('seals no key to the recipient when the Home serves %s', async (_case, overrides) => {
    serveSession(overrides);
    const result = await materializeDirectGrant();
    expect(result.input).not.toHaveProperty('accountEnvelopeInput');
    expect(result.retainedEnvelopeFallback).toBe(true);
  });

  it.each([
    ['no owner record', { ownerRecord: 'missing' }],
    ['an unreadable owner record', { ownerRecord: 'unreadable' }],
    ['no layout version', { metadataLayoutVersion: null }],
  ] as const)('does not prepare a share or public link with an Account-authored key and %s', async (_case, overrides) => {
    serveSession({
      ...overrides,
      protectedEnvelope: sealEncryptedDataKeyEnvelopeV1({
        suite: 'self', purpose: 'session', contentRoot, dataKey: sessionKey, randomBytes: getRandomBytes,
      }),
    });

    const grant = await materializeDirectGrant();
    expect(grant.input).not.toHaveProperty('accountEnvelopeInput');
    expect(grant.retainedEnvelopeFallback).toBe(true);
    await expect(materializeSessionPublicLinkCreateBody({
      token: 'token', credentials, serverHttpBaseUrl: homeUrl, input: { sessionId: 'shared-session' },
    })).rejects.toMatchObject({ code: 'session_data_key_unavailable' });
  });

  it('names the layout update as the repair for a legacy-layout Session', async () => {
    serveSession({ metadataLayoutVersion: 0 });
    await expect(materializeDirectGrant()).resolves.toMatchObject({ repairActionId: 'session.access.layout.update' });
  });
});

describe('materializeSessionAccessGrantEnvelope Team share statement', () => {
  afterEach(() => { vi.restoreAllMocks(); });

  it('seals the statement into the Session metadata with the Session key before the grant is sent', async () => {
    const patch = serveSession();
    await expect(materializeTeamGrant()).resolves.toMatchObject({ input: teamGrant, retainedEnvelopeFallback: false });
    expect(patch).toHaveBeenCalledTimes(1);
    expect(patch.mock.calls[0]![0]).toBe(`${homeUrl}/v2/sessions/shared-session`);
    const body = patch.mock.calls[0]![1] as Readonly<{ sharedMetadata: Readonly<{ ciphertext: string }> }>;
    expect(decrypt(sessionKey, 'dataKey', decodeBase64(body.sharedMetadata.ciphertext)))
      .toMatchObject({ teamShareStatementV1: { v: 1, teamIds: ['team-1'] } });
  });

  it.each([
    ['a Plain Session', { encryptionMode: 'plain' as const }],
    ['a manager whose device cannot open the Session key', { envelopeRecipient: tweetnacl.box.keyPair().publicKey }],
    ['another resource\'s key the Home names as the Session key', { servedKey: foreignResourceKey,
      metadata: encodeBase64(encrypt(foreignResourceKey, 'dataKey', { host: 'alice', platform: 'linux' })) }],
  ])('writes nothing for %s and keeps the key-free share', async (_case, overrides) => {
    const patch = serveSession(overrides);
    await expect(materializeTeamGrant()).resolves.toMatchObject({ input: teamGrant, retainedEnvelopeFallback: false });
    expect(patch).not.toHaveBeenCalled();
  });

  it.each([materializeTeamGrant, materializeDirectGrant])('refuses to materialize an add when the share statement cannot be written', async materialize => {
    serveSession({ patchStatus: 400 });
    await expect(materialize()).rejects.toMatchObject({ code: 'metadata_privacy_upgrade_required' });
  });
});

describe('sharing onward without the right to manage access', () => {
  afterEach(() => { vi.restoreAllMocks(); });

  it.each([materializeTeamGrant, materializeDirectGrant])('names the missing right and writes nothing', async materialize => {
    const patch = serveSession({ ownerRecord: 'missing', patchStatus: 403, effectiveAccess: {
      v: 1, level: 'edit', sources: [{ kind: 'direct', shareId: 'share-1' }],
      capabilities: { readTranscript: true, submitAgentInput: true, editSessionRecords: true, approveRuntimePermissions: false,
        manageAccess: false, managePermissionDelegation: false, managePublicLink: false, archiveSession: false, renameSession: false,
        assignResponsibility: false, stopSession: true, deleteSession: false },
    } });
    await expect(materialize()).rejects.toMatchObject({ code: 'session_access_forbidden' });
    expect(patch).not.toHaveBeenCalled();
  });
});

describe('removed direct access', () => {
  afterEach(() => { vi.restoreAllMocks(); });

  it('withdraws the person from the statement and keeps the Team', async () => {
    const patch = serveSession({ metadata: encodeBase64(encrypt(sessionKey, 'dataKey', { v: 1,
      teamShareStatementV1: { v: 1, teamIds: ['team-1'], accountIds: ['recipient'] } })) });
    await updateSessionShareStatement({ token: 'token', credentials, serverHttpBaseUrl: homeUrl,
      sessionId: 'shared-session', change: { kind: 'withdrawAccount', accountId: 'recipient' } });
    expect(openedStatement(patch)).toEqual({ v: 1, teamIds: ['team-1'] });
  });
});

describe('automatic Session recipient preparation', () => {
  afterEach(() => { vi.restoreAllMocks(); });

  it('makes exactly one census request when nothing is owed', async () => {
    const get = vi.spyOn(axios, 'get').mockResolvedValue({
      status: 200,
      data: { status: 'required', items: [], nextCursor: null, summary: null },
    });
    const patch = vi.spyOn(axios, 'patch').mockImplementation(async () => {
      throw new Error('The empty census must not result in a write');
    });
    await prepareSessionRecipientEnvelopes({
      credentials, sessionId: 'shared-session', serverHttpBaseUrl: homeUrl,
      signal: new AbortController().signal, isScopeCurrent: () => true,
    });
    expect(get.mock.calls.map(([url]) => new URL(url).pathname)).toEqual(['/v2/sessions/shared-session/data-key/envelopes']);
    expect(patch).not.toHaveBeenCalled();
  });
});
